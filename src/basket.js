import { AssetError, amountUnits, assetId, parseAsset, stroopsToAmount } from './assets.js'

/** Round down in stroops and assign the remaining dust to the last leg. */
export function allocateBasket(basket, total, net, mode) {
  if (net.key !== 'testnet' || mode !== 'single') throw new AssetError('baskets require testnet single approval')
  if (!Array.isArray(basket) || basket.length < 2 || basket.length > 3)
    throw new AssetError('a basket needs two or three assets')
  if (basket.some(leg => !Number.isInteger(leg?.percent) || leg.percent < 1 || leg.percent > 99) ||
      basket.reduce((sum, leg) => sum + leg.percent, 0) !== 100)
    throw new AssetError('basket percentages must be positive integers totaling 100')

  const budget = amountUnits(total)
  let remainder = budget
  const seen = new Set([assetId(net.usdc)])
  return basket.map((leg, i) => {
    if (leg.destinationAsset == null) throw new AssetError('missing basket asset')
    const destinationAsset = parseAsset(leg.destinationAsset)
    const key = assetId(destinationAsset)
    if (seen.has(key)) throw new AssetError('choose distinct assets different from the USDC payment asset')
    seen.add(key)
    const units = i === basket.length - 1 ? remainder : budget * BigInt(leg.percent) / 100n
    if (units <= 0n) throw new AssetError('allocation rounds to zero')
    remainder -= units
    return { destinationAsset, percent: leg.percent, amount: stroopsToAmount(units) }
  })
}
