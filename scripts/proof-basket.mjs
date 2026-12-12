/** Reproducible testnet-only proof. All keys are throwaway and remain in memory. */
import { appendFileSync, writeFileSync } from 'node:fs'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import * as sdk from '@stellar/stellar-sdk'
import { NETWORKS } from '../src/config.js'
import { openDb } from '../src/db.js'
import { friendbot, quoteStrictReceive, server, usdcAsset } from '../src/horizon.js'
import { createDraft, publicPlan } from '../src/plan.js'
import { authorizeSingle } from '../src/single.js'
import assert from 'node:assert/strict'

const net = NETWORKS.testnet
net.treasurySecret = null // Never use an existing treasury or mainnet account in this proof.
const db = openDb(':memory:'), api = server(net)
const issuer = sdk.Keypair.random(), maker = sdk.Keypair.random(), user = sdk.Keypair.random()
const asset = new sdk.Asset('DMLA', issuer.publicKey()), destinationAsset = { code: asset.code, issuer: asset.issuer }
const lines = []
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
  say(`${label}: [${result.hash}](${txLink(result.hash)})`)
  return result
}
say(`# Damla atomic basket testnet proof\n\nRun: ${new Date().toISOString()}\n\nDestination: DMLA:${issuer.publicKey()}\n\nSynthetic DMLA has no monetary value. The test uses the configured Circle test USDC issuer; neither token is mainnet money.\n`)
for (const [purpose, key] of [['issuer', issuer], ['market maker', maker], ['user', user]]) {
  await friendbot(net, key.publicKey())
  say(`${purpose}: ${key.publicKey()}`)
  if (process.env.DAMLA_WALLET_LEDGER) appendFileSync(process.env.DAMLA_WALLET_LEDGER, `\n- Damla month-three non-XLM proof — ${purpose}; Stellar TESTNET; ${key.publicKey()}; ${new Date().toISOString().slice(0, 10)}; Friendbot confirmed; throwaway key in memory only, not a prize or mainnet wallet.\n`)
}
const cost = await quoteStrictReceive(net, '100')
if (!cost) throw Error('Testnet USDC liquidity unavailable; cannot run proof')
const sendMax = (Number(cost) * 1.2).toFixed(7)
await send(maker, [sdk.Operation.changeTrust({ asset: usdcAsset(net) }), sdk.Operation.changeTrust({ asset })], 'Maker trustlines')
await send(issuer, [sdk.Operation.payment({ destination: maker.publicKey(), asset, amount: '10000' })], 'Issue synthetic test asset')
await send(maker, [sdk.Operation.manageSellOffer({ selling: asset, buying: usdcAsset(net), amount: '10000', price: '0.5' })], 'Direct DMLA/USDC offer')
await send(user, [sdk.Operation.changeTrust({ asset: usdcAsset(net) }), sdk.Operation.changeTrust({ asset }), sdk.Operation.pathPaymentStrictReceive({ sendAsset: sdk.Asset.native(), sendMax, destination: user.publicKey(), destAsset: usdcAsset(net), destAmount: '100', path: [] })], 'User receives 100 test USDC')

const intent = { network: 'testnet', user: user.publicKey(), destinationAsset: {code:'XLM',issuer:null},
  basket: [{destinationAsset:'native',percent:50},{destinationAsset,percent:50}],
  amount: '2', every: 1, unit: 'minutes', count: 4, ceiling: 25, mode: 'single' }
const draft = await createDraft(db, intent)
const context = { StellarSdk: sdk, URL, fetch }
vm.runInNewContext(readFileSync(new URL('../review.js', import.meta.url), 'utf8'), context)
const basketQuotes = await Promise.all(draft.basket.map(leg =>
  context.damlaReview.trustedQuote('testnet', leg.amount, leg.destinationAsset, leg.path, user.publicKey())))
context.damlaReview.verifyDraft(draft, intent, { basketQuotes, signerWeight: basketQuotes[0].signerWeight })
const setup = new sdk.Transaction(draft.authorization.xdr, net.passphrase)
setup.sign(user)
const active = await authorizeSingle(db, draft.id, setup.toXDR())
assert.ok(active.channelKeyDestroyed)
say('One setup signed by an ephemeral SDK key after browser verifier checks. This run uses a local scheduler and live Testnet, without a Freighter UI session.')
say('Setup: ' + txLink(draft.authorization.hash))
say('Each window spends 2 test USDC split equally between XLM and DMLA.')
// Force the second leg to fail after approval. Submit the exact first envelope
// directly to test ledger atomicity independently of the scheduler preflight.
const offers = await api.offers().forAccount(maker.publicKey()).call()
const offerId = offers.records[0].id
const offer = amount => sdk.Operation.manageSellOffer({ selling: asset, buying: usdcAsset(net), amount, price:'0.5', ...(amount === '0' ? {offerId} : {}) })
await send(maker, [offer('0')], 'Withdraw synthetic liquidity')
const snapshot = async () => (await api.loadAccount(user.publicKey())).balances.map(b => [b.asset_code || 'native', b.balance]).sort()
const before = await snapshot()
await sleep(Math.max(0,(draft.t0 + 9 - now()) * 1000))
await assert.rejects(api.submitTransaction(new sdk.Transaction(draft.txs[0].xdr,net.passphrase)),
  e => e.response?.data?.extras?.result_codes?.operations?.[1] === 'op_too_few_offers')
assert.deepEqual(await snapshot(),before)
say('Window 1 failed on the second leg (op_too_few_offers). All three user balances matched before and after.')
await send(maker,[offer('10000')],'Restore synthetic liquidity')
const {createTrigger} = await import('../src/trigger.js')
const trigger = createTrigger(db,{log:console.log})
while (now() < draft.t0 + 450) {
  await trigger.tick()
  if (publicPlan(db,draft.id).status === 'done') break
  await sleep(5000)
}
const final = publicPlan(db,draft.id)
const buys = final.txs.filter(t=>t.kind==='buy')
assert.deepEqual(buys.map(t=>t.status),['failed','success','success','success'])
for (const t of buys) {
  if (t.status === 'success') assert.ok(t.receipts.length===2 && t.receipts.every(x=>Number(x)>0))
  say('\nWindow ' + t.idx + ' ' + t.status + ' · ' + (t.receipts?.join(' XLM + ') ? t.receipts.join(' XLM + ')+' DMLA' : 'no assets received') + ' · ' + txLink(t.hash))
}
const cleanup = final.txs.find(t=>t.kind==='merge')
assert.equal(cleanup.status,'success')
assert.equal((await api.loadAccount(user.publicKey())).signers.filter(s=>s.type==='preauth_tx').length,0)
say('\nCleanup confirmed, zero remaining pre-authorizations. ' + txLink(cleanup.hash))
const {portfolio} = await import('../src/portfolio.js')
const report = await portfolio(db,net,user.publicKey())
assert.equal(report.cost,'6.0000000')
say('\nPortfolio snapshot (test assets only, no monetary value). Missing reverse quotes are null.\n\n```json\n'+JSON.stringify(report,null,2)+'\n```')
writeFileSync(new URL('../docs/PROOF-basket-testnet.md',import.meta.url),lines.join('\n')+'\n')
db.close()
