/** Reproducible testnet-only proof. All keys are throwaway and remain in memory. */
import { appendFileSync, writeFileSync } from 'node:fs'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import * as sdk from '@stellar/stellar-sdk'
import { NETWORKS } from '../src/config.js'
import { openDb } from '../src/db.js'
import { friendbot, quoteStrictReceive, server, usdcAsset } from '../src/horizon.js'
import { createDraft, listPlans, publicPlan } from '../src/plan.js'
import { authorizeSingle } from '../src/single.js'
import { createTrigger } from '../src/trigger.js'

const net = NETWORKS.testnet
net.treasurySecret = null // Never use an existing treasury or mainnet account in this proof.
const apiBase = process.env.DAMLA_PROOF_API || null
if (apiBase && apiBase !== 'https://api.damla.website') throw Error('Public proof target must be the existing Damla API')
const db = apiBase ? null : openDb(':memory:'), api = server(net)
async function request(method, path, body) {
  const response = await fetch(apiBase + path, { method, signal: AbortSignal.timeout(20000),
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined })
  const data = await response.json()
  if (!response.ok) throw Error(`Public API ${response.status}: ${data.error || 'request failed'}`)
  return data
}
const issuer = sdk.Keypair.random(), maker = sdk.Keypair.random(), user = sdk.Keypair.random()
const asset = new sdk.Asset('DMLA', issuer.publicKey()), destinationAsset = { code: asset.code, issuer: asset.issuer }
const lines = [], links = []
const say = s => { console.log(s); lines.push(s) }
const txLink = hash => `${net.explorer}/tx/${hash}`
const now = () => Math.floor(Date.now() / 1000)
const sleep = ms => new Promise(r => setTimeout(r, ms))
async function send(key, operations, label) {
  const account = await api.loadAccount(key.publicKey())
  const b = new sdk.TransactionBuilder(account, { fee: '10000', networkPassphrase: net.passphrase }).setTimeout(180)
  operations.forEach(o => b.addOperation(o))
  const tx = b.build(); tx.sign(key)
  const result = await api.submitTransaction(tx)
  links.push(result.hash)
  say(`${label}: [${result.hash}](${txLink(result.hash)})`)
  return result
}
say(`# Damla non-XLM testnet proof\n\nRun: ${new Date().toISOString()}\n\nDestination: DMLA:${issuer.publicKey()}\n\nSynthetic DMLA has no monetary value. The test uses the configured Circle test USDC issuer; neither token is mainnet money.\n`)
if (apiBase) say(`Public API: ${apiBase}. The deployed service builds, stores and executes this plan.\n`)
for (const [purpose, key] of [['issuer', issuer], ['market maker', maker], ['user', user]]) {
  await friendbot(net, key.publicKey())
  say(`${purpose}: ${key.publicKey()}`)
  if (process.env.DAMLA_WALLET_LEDGER) appendFileSync(process.env.DAMLA_WALLET_LEDGER, `\n- Damla month-two non-XLM proof — ${purpose}; Stellar TESTNET; ${key.publicKey()}; ${new Date().toISOString().slice(0, 10)}; Friendbot confirmed; throwaway key in memory only, not a prize or mainnet wallet.\n`)
}
const cost = await quoteStrictReceive(net, '100')
if (!cost) throw Error('Testnet USDC liquidity unavailable; cannot run proof')
const sendMax = (Number(cost) * 1.2).toFixed(7)
await send(maker, [sdk.Operation.changeTrust({ asset: usdcAsset(net) }), sdk.Operation.changeTrust({ asset })], 'Maker trustlines')
await send(issuer, [sdk.Operation.payment({ destination: maker.publicKey(), asset, amount: '10000' })], 'Issue synthetic test asset')
await send(maker, [sdk.Operation.manageSellOffer({ selling: asset, buying: usdcAsset(net), amount: '10000', price: '0.5' })], 'Direct DMLA/USDC offer')
await send(user, [sdk.Operation.changeTrust({ asset: usdcAsset(net) }), sdk.Operation.changeTrust({ asset }), sdk.Operation.pathPaymentStrictReceive({ sendAsset: sdk.Asset.native(), sendMax, destination: user.publicKey(), destAsset: usdcAsset(net), destAmount: '100', path: [] })], 'User receives 100 test USDC')

const intent = { network: 'testnet', user: user.publicKey(), destinationAsset, amount: '1', every: 1, unit: 'minutes', count: 4, ceiling: 25, mode: 'single' }
const draft = apiBase ? await request('POST', '/api/plans', intent) : await createDraft(db, intent)
if (process.env.DAMLA_WALLET_LEDGER) appendFileSync(process.env.DAMLA_WALLET_LEDGER, `\n- Damla month-two proof — channel; Stellar TESTNET; ${draft.channel}; ${new Date().toISOString().slice(0, 10)}; funded by Friendbot; key cleared from in-memory DB after authorization.\n`)
const context = { StellarSdk: sdk, URL, fetch }
vm.runInNewContext(readFileSync(new URL('../review.js', import.meta.url), 'utf8'), context)
const quote = await context.damlaReview.trustedQuote('testnet', '1', destinationAsset, draft.path, user.publicKey())
context.damlaReview.verifyDraft(draft, intent, { quoteAmount: quote.amount, routeAmount: quote.routeAmount, path: quote.path, signerWeight: quote.signerWeight, now: quote.now })
say(`\nIndependent browser verifier accepted the asset, route and all hashes.\n\nChannel: ${draft.channel}\n\nPlan: ${draft.id}\n\nFloor: ${draft.destMin} DMLA per purchase.\n`)
const setup = new sdk.Transaction(draft.authorization.xdr, net.passphrase)
setup.sign(user) // One simulated wallet approval. No further user signatures below.
const active = apiBase ? await request('POST', `/api/plans/${draft.id}/authorize`, { signedXdr: setup.toXDR() }) : await authorizeSingle(db, draft.id, setup.toXDR())
if (!active.channelKeyDestroyed) throw Error('Channel key not cleared')
say(`One wallet authorization: [${draft.authorization.hash}](${txLink(draft.authorization.hash)})`)
const trigger = apiBase ? null : createTrigger(db, { log: console.log })
const getPlan = () => apiBase ? request('GET', `/api/plans/${draft.id}`) : publicPlan(db, draft.id)
const deadline = now() + 8 * 60
while (now() < deadline) {
  if (trigger) await trigger.tick()
  if ((await getPlan()).status === 'done') break
  await sleep(5000)
}
const final = await getPlan()
say('\n| Purchase | Status | Received DMLA | Transaction |\n|---|---|---|---|')
for (const t of final.txs.filter(t => t.kind === 'buy')) say(`| ${t.idx} | ${t.status} | ${t.receivedAmount || '—'} | [${t.hash}](${txLink(t.hash)}) |`)
const cleanup = final.txs.find(t => t.kind === 'merge')
say(`\nCleanup: ${cleanup.status}, [${cleanup.hash}](${txLink(cleanup.hash)})`)
const remaining = (await api.loadAccount(user.publicKey())).signers.filter(s => s.type === 'preauth_tx')
say(`\nRemaining pre-authorized signers: ${remaining.length}.`)
const summary = (apiBase ? await request('GET', `/api/plans?network=testnet&user=${user.publicKey()}`) : listPlans(db, user.publicKey(), 'testnet')).plans.find(p => p.id === draft.id)
say(`\nWallet list: ${summary.completedCount} completed, ${summary.skippedCount} skipped, next purchase ${summary.nextPurchaseAt ?? 'none'}.`)
if (final.txs.some(t => t.status !== 'success') || remaining.length || summary.completedCount !== 4) throw Error('Incomplete proof; no success document generated')
say('\nThis verifies the SDK/browser verifier and automatic trigger on the real testnet. The wallet approval was simulated with a throwaway key; it is not a recorded Freighter UI session.')
const evidenceName = apiBase ? 'api-asset-testnet' : 'asset-testnet'
writeFileSync(new URL(`../docs/PROOF-${evidenceName}.md`, import.meta.url), lines.join('\n') + '\n')
writeFileSync(new URL(`../docs/proof-${evidenceName}.json`, import.meta.url), JSON.stringify({ generatedAt: new Date().toISOString(), apiBase, ...final }, null, 2))
if (db) db.close()
