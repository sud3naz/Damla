import { amountUnits, assetId, storedAsset } from './assets.js'

const scale = 10000000n
function decimal(n) {
  const abs = n < 0n ? -n : n
  return (n < 0n ? '-' : '') + (abs / scale) + '.' + String(abs % scale).padStart(7, '0')
}

// The cost basis is gross Damla purchases, independent of transfers or sales elsewhere.
export function holdings(db, net, user) {
  const rows = db.prepare(`SELECT p.amount,p.destination_code,p.destination_issuer,p.basket,t.received_xlm,t.receipts
    FROM plans p JOIN txs t ON p.id=t.plan_id
    WHERE p.user=? AND p.network=? AND p.finalized_at IS NOT NULL
    AND t.kind='buy' AND t.status='success' ORDER BY t.executed_at,p.id,t.idx`)
  const positions = new Map()
  for (const row of rows.iterate(user, net.key)) {
    const legs = row.basket ? JSON.parse(row.basket) : [{ destinationAsset: storedAsset(row), amount: row.amount }]
    const amounts = row.basket ? JSON.parse(row.receipts || 'null') : [row.received_xlm]
    legs.forEach(({ destinationAsset: asset, amount }, i) => {
      const key = assetId(asset)
      const p = positions.get(key) || { asset, cost: 0n, quantity: 0n }
      p.cost += amountUnits(amount)
      if (p.quantity !== null && amounts?.[i] && amountUnits(amounts[i]) > 0n) p.quantity += amountUnits(amounts[i])
      else p.quantity = null
      positions.set(key, p)
    })
  }
  return [...positions.values()]
}

// Value the entire acquired quantity in the reverse direction. A buy quote is
// not a liquidation quote. Coalesce identical reads and bound Horizon fanout.
const cache = new Map()
let running = 0
export async function marketValue(net, asset, quantity) {
  const key = [net.horizon, assetId(net.usdc), assetId(asset), quantity].join('|')
  const prior = cache.get(key)
  if (prior?.expires > Date.now()) return prior.promise
  if (running >= 8 || quantity > 9223372036854775807n) return null
  const url = new URL('/paths/strict-send', net.horizon)
  const q = url.searchParams
  q.set('source_amount', decimal(quantity))
  q.set('destination_assets', assetId(net.usdc))
  q.set('source_asset_type', asset.issuer ? (asset.code.length <= 4 ? 'credit_alphanum4' : 'credit_alphanum12') : 'native')
  if (asset.issuer) {
    q.set('source_asset_code', asset.code)
    q.set('source_asset_issuer', asset.issuer)
  }
  const at = Date.now()
  running++
  const promise = (async () => {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(4500), redirect: 'error' })
      if (!res.ok) return null
      let best = 0n
      for (const r of (await res.json())._embedded.records) {
        if (r.destination_asset_code !== net.usdc.code || r.destination_asset_issuer !== net.usdc.issuer ||
            r.source_asset_type !== q.get('source_asset_type') || (asset.issuer &&
            (r.source_asset_code !== asset.code || r.source_asset_issuer !== asset.issuer)) ||
            amountUnits(r.source_amount) !== quantity) continue
        const value = amountUnits(r.destination_amount)
        if (value > best) best = value
      }
      return best ? { value: best, at } : null
    } catch { return null } finally { running-- }
  })()
  if (cache.size >= 512) cache.delete(cache.keys().next().value)
  cache.set(key, { expires: at + 60000, promise })
  return promise
}

export async function portfolio(db, net, user, quote = marketValue) {
  const positions = holdings(db, net, user)
  const cost = positions.reduce((s, p) => s + p.cost, 0n)
  let value = 0n, complete = true
  const assets = []
  const deadline = Date.now() + 9000
  for (let i = 0; i < positions.length; i += 4) {
    assets.push(...await Promise.all(positions.slice(i, i + 4).map(async p => {
      const price = p.quantity && Date.now() < deadline ? await quote(net, p.asset, p.quantity) : null
      if (price) value += price.value
      else complete = false
      return { asset: p.asset, cost: decimal(p.cost), quantity: p.quantity ? decimal(p.quantity) : null,
        average: p.quantity ? decimal((p.cost * scale + p.quantity / 2n) / p.quantity) : null,
        costPercent: Number((10000n * p.cost + cost / 2n) / cost) / 100,
        value: price ? decimal(price.value) : null, asOf: price?.at ?? null,
        profit: price ? decimal(price.value - p.cost) : null }
    })))
  }
  return { user, network: net.key, assets, cost: decimal(cost), value: complete ? decimal(value) : null,
    profit: complete ? decimal(value - cost) : null }
}
