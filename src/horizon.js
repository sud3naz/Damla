import { Asset, Horizon, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk'

import { amountUnits, assetId, parseAsset } from './assets.js'

const servers = new Map()

// Only bound idempotent reads here. Never replay a submission on a read timeout.
function readHorizon(url) {
  return fetch(url, { signal: AbortSignal.timeout(6500), redirect: 'error' })
}

export function server(net) {
  if (!servers.has(net.key)) servers.set(net.key, new Horizon.Server(net.horizon))
  return servers.get(net.key)
}

export function usdcAsset(net) {
  return new Asset(net.usdc.code, net.usdc.issuer)
}

/** One retry after a short pause when Horizon answers 429 (the VPS shares its Horizon budget with other services). */
export async function withRetry(fn) {
  try { return await fn() } catch (err) {
    if (err?.response?.status !== 429) throw err
    await new Promise((r) => setTimeout(r, 2500))
    return fn()
  }
}

export async function loadAccountOrNull(net, publicKey) {
  try {
    return await withRetry(() => server(net).loadAccount(publicKey))
  } catch (err) {
    if (err?.response?.status === 404) return null
    throw err
  }
}

/** Resolve a submitted inner transaction hash, including fee-bumped envelopes. */
export async function transactionOrNull(net, hash) {
  return withRetry(async () => {
    const response = await readHorizon(new URL(`/transactions/${encodeURIComponent(hash)}`, net.horizon))
    if (response.status === 404) return null
    if (!response.ok) {
      const error = new Error(`horizon transaction lookup ${response.status}`)
      error.response = { status: response.status }
      throw error
    }
    return response.json()
  })
}

export function balances(account, net) {
  const xlm = account.balances.find((b) => b.asset_type === 'native')
  const usdc = account.balances.find(
    (b) => b.asset_code === net.usdc.code && b.asset_issuer === net.usdc.issuer,
  )
  return {
    xlm: xlm ? xlm.balance : '0',
    usdcTrustline: Boolean(usdc),
    usdc: usdc ? usdc.balance : '0',
  }
}

export async function friendbot(net, publicKey) {
  const res = await fetch(`${net.friendbot}?addr=${encodeURIComponent(publicKey)}`)
  if (!res.ok) throw new Error(`friendbot ${res.status}: ${await res.text()}`)
}

/** Quote an eligible classic asset. The chosen intermediate assets are locked in the XDR. */
export async function quotePurchase(net, amount, destination = 'native', fixedPath = null) {
  const asset = parseAsset(destination)
  const u = new URL('/paths/strict-send', net.horizon)
  u.searchParams.set('source_asset_type', 'credit_alphanum4')
  u.searchParams.set('source_asset_code', net.usdc.code)
  u.searchParams.set('source_asset_issuer', net.usdc.issuer)
  u.searchParams.set('source_amount', amount)
  u.searchParams.set('destination_assets', assetId(asset))
  let res = await readHorizon(u)
  if (res.status === 429) { await new Promise((r) => setTimeout(r, 2500)); res = await readHorizon(u) }
  if (!res.ok) { const e = new Error(`horizon paths ${res.status}`); e.response = { status: res.status }; throw e }
  const data = await res.json()
  const routes = []
  for (const r of data._embedded.records) {
    if (!Array.isArray(r.path) || r.path.length > 5 || !/^\d+(\.\d{1,7})?$/.test(r.destination_amount) || Number(r.destination_amount) <= 0) continue
    if (r.destination_asset_type && (asset.issuer ? r.destination_asset_code !== asset.code || r.destination_asset_issuer !== asset.issuer : r.destination_asset_type !== 'native')) continue
    const path = r.path.map(a => parseAsset(a.asset_type === 'native' ? 'native' : { code: a.asset_code, issuer: a.asset_issuer }))
    if (fixedPath && (path.length !== fixedPath.length || path.some((a, i) => assetId(a) !== assetId(fixedPath[i])))) continue
    routes.push({ amount: r.destination_amount, path })
  }
  routes.sort((a, b) => amountUnits(a.amount) === amountUnits(b.amount) ? 0 : amountUnits(a.amount) > amountUnits(b.amount) ? -1 : 1)
  return routes[0] || null
}

/** Legacy callers deliberately request the direct USDC/XLM pair only. */
export async function quoteStrictSend(net, amount) {
  return (await quotePurchase(net, amount, 'native', []))?.amount || null
}

/** Direct XLM cost for receiving exactly `amount` USDC, with no intermediate assets. */
export async function quoteStrictReceive(net, amount) {
  const u = new URL('/paths/strict-receive', net.horizon)
  u.searchParams.set('source_assets', 'native')
  u.searchParams.set('destination_asset_type', 'credit_alphanum4')
  u.searchParams.set('destination_asset_code', net.usdc.code)
  u.searchParams.set('destination_asset_issuer', net.usdc.issuer)
  u.searchParams.set('destination_amount', amount)
  let res = await readHorizon(u)
  if (res.status === 429) { await new Promise((r) => setTimeout(r, 2500)); res = await readHorizon(u) }
  if (!res.ok) { const e = new Error(`horizon paths ${res.status}`); e.response = { status: res.status }; throw e }
  const data = await res.json()
  const direct = data._embedded.records.find((r) => r.path.length === 0)
  return direct ? direct.source_amount : null
}

export function resultCodes(err) {
  const extras = err?.response?.data?.extras
  return {
    tx: extras?.result_codes?.transaction || null,
    ops: extras?.result_codes?.operations || [],
    status: err?.response?.status || null,
    message: err?.message || String(err),
  }
}

export async function submitXdr(net, xdr) {
  const tx = TransactionBuilder.fromXDR(xdr, net.passphrase)
  return server(net).submitTransaction(tx)
}

/** Mainnet: create and fund a channel account from the treasury. */
export async function fundFromTreasury(net, destination) {
  const treasury = Keypair.fromSecret(net.treasurySecret)
  const acct = await withRetry(() => server(net).loadAccount(treasury.publicKey()))
  const tx = new TransactionBuilder(acct, { fee: String(net.baseFee * 10), networkPassphrase: net.passphrase })
    .addOperation(Operation.createAccount({ destination, startingBalance: net.channelFunding }))
    .setTimeout(120)
    .build()
  tx.sign(treasury)
  return server(net).submitTransaction(tx)
}

export function treasuryPublic(net) {
  return net.treasurySecret ? Keypair.fromSecret(net.treasurySecret).publicKey() : null
}
