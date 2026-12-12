import { Asset, StrKey } from '@stellar/stellar-sdk'

export class AssetError extends Error {
  constructor(message) { super(message); this.status = 400 }
}

export const NATIVE = Object.freeze({ code: 'XLM', issuer: null })

/** A classic Stellar asset is code + issuer; a name or issuer alone is ambiguous. */
export function parseAsset(value) {
  if (value == null || value === 'native' || value === 'XLM') return { ...NATIVE }
  if (typeof value === 'string') {
    const parts = value.trim().split(':')
    if (parts.length !== 2) throw new AssetError('Enter CODE:ISSUER; an issuer or contract address alone does not identify a supported DEX asset')
    value = { code: parts[0], issuer: parts[1] }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AssetError('invalid asset identity')
  if (value.code === 'XLM' && value.issuer === null) return { ...NATIVE }
  if (typeof value.code !== 'string' || !/^[a-zA-Z0-9]{1,12}$/.test(value.code) || !StrKey.isValidEd25519PublicKey(value.issuer || ''))
    throw new AssetError('Asset needs a 1–12 character code and a valid Stellar G-address issuer')
  return { code: value.code, issuer: value.issuer }
}

export function assetId(value) {
  const a = parseAsset(value)
  return a.issuer ? `${a.code}:${a.issuer}` : 'native'
}
export function sdkAsset(value) {
  const a = parseAsset(value)
  return a.issuer ? new Asset(a.code, a.issuer) : Asset.native()
}
export function storedAsset(plan) {
  return parseAsset({ code: plan.destination_code || 'XLM', issuer: plan.destination_issuer || null })
}
export function storedPath(plan) { return JSON.parse(plan.purchase_path || '[]').map(parseAsset) }

export function amountUnits(value) {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(String(value))
  if (!m) throw new AssetError('invalid asset amount')
  return BigInt(m[1]) * 10000000n + BigInt((m[2] || '').padEnd(7, '0'))
}

/** Return a user-facing blocker without signing or creating a trustline. */
export function receiveCheck(account, value, estimate = '0') {
  const asset = parseAsset(value)
  if (!account) return { receivable: false, reason: 'account_missing' }
  if (!asset.issuer) return { receivable: true, reason: null }
  if (account.account_id === asset.issuer || account.id === asset.issuer) return { receivable: false, reason: 'issuer_wallet' }
  const line = account.balances.find(b => b.asset_code === asset.code && b.asset_issuer === asset.issuer)
  if (!line) return { receivable: false, reason: 'missing_trustline' }
  if (line.is_authorized === false || (line.is_authorized_to_maintain_liabilities === true && line.is_authorized !== true))
    return { receivable: false, reason: 'not_authorized' }
  const capacity = amountUnits(line.limit) - amountUnits(line.balance) - amountUnits(line.buying_liabilities || '0')
  if (capacity < amountUnits(estimate)) return { receivable: false, reason: 'trustline_full' }
  return { receivable: true, reason: null }
}

export function requireReceivable(account, asset, estimate) {
  const check = receiveCheck(account, asset, estimate)
  if (!check.receivable) throw new AssetError(`wallet cannot receive selected asset: ${check.reason}`)
  return check
}

/** Only genuinely spendable, authorized USDC can fund the next purchase. */
export function spendCheck(account, net, amount) {
  if (!account) return { spendable: false, reason: 'account_missing' }
  const line = account.balances.find(b => b.asset_code === net.usdc.code && b.asset_issuer === net.usdc.issuer)
  if (!line) return { spendable: false, reason: 'missing_usdc_trustline' }
  if (line.is_authorized === false || (line.is_authorized_to_maintain_liabilities === true && line.is_authorized !== true))
    return { spendable: false, reason: 'usdc_not_authorized' }
  if (amountUnits(line.balance) - amountUnits(line.selling_liabilities || '0') < amountUnits(amount))
    return { spendable: false, reason: 'insufficient_usdc' }
  return { spendable: true, reason: null }
}

export function stroopsToAmount(stroops) {
  const s = BigInt(stroops)
  const whole = s / 10000000n
  const frac = (s % 10000000n).toString().padStart(7, '0')
  return `${whole}.${frac}`
}
