import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import * as sdk from '@stellar/stellar-sdk'
import { NETWORKS } from '../src/config.js'
import { openDb } from '../src/db.js'
import { buildTransactions, buildSingleSetup, listPlans, nextPurchaseTime } from '../src/plan.js'

function fixture() {
  const net = NETWORKS.testnet, user = sdk.Keypair.random(), channel = sdk.Keypair.random()
  const intent = { network: 'testnet', user: user.publicKey(), amount: '10', count: 2, every: 1, unit: 'minutes', ceiling: 25, destinationAsset: { code: 'XLM', issuer: null } }
  const built = buildTransactions({ net, user: intent.user, channelPub: channel.publicKey(), startSeq: '1000', amount: '10', destMin: '1', t0: 2000000000, periodSeconds: 60, count: 2, mode: 'single' })
  for (const entry of [...built.txs, built.merge]) entry.tx.sign(channel)
  const setup = buildSingleSetup({ net, user: intent.user, userSeq: '2000', hashes: [...built.txs, built.merge].map(t => t.hash), weight: 1, now: 1999999900 })
  const draft = { network: 'testnet', user: intent.user, channel: channel.publicKey(), mode: 'single', amount: '10', count: 2, periodSeconds: 60, ceiling: 25, t0: 2000000000, startSeq: '1000', destMin: '1', destinationAsset: intent.destinationAsset, path: [],
    txs: built.txs.map(t => ({ ...t, xdr: t.tx.toXDR() })), cleanup: { hash: built.merge.hash, xdr: built.merge.tx.toXDR() }, authorization: { hash: setup.hash, xdr: setup.tx.toXDR() } }
  const context = { StellarSdk: sdk, URL }
  vm.runInNewContext(readFileSync(new URL('../review.js', import.meta.url), 'utf8'), context)
  return { net, intent, draft, user, channel, context, verify: context.damlaReview.verifyDraft }
}

test('independent price baseline cannot be lowered by the API selecting an inferior route', async () => {
  const f = fixture()
  f.context.fetch = async () => Response.json({ _embedded: { records: [
    { path: [], destination_amount: '1.2000000' },
    { path: [{ asset_type: 'credit_alphanum4', asset_code: 'HOP', asset_issuer: sdk.Keypair.random().publicKey() }], destination_amount: '12.0000000' },
  ] } })
  const quote = await f.context.damlaReview.trustedQuote('testnet', '10', f.intent.destinationAsset, [])
  assert.equal(quote.amount, '12.0000000')
  assert.equal(quote.routeAmount, '1.2000000')
  assert.equal(quote.path.length, 0)
  assert.throws(() => f.verify(f.draft, f.intent, { quoteAmount: quote.amount, routeAmount: quote.routeAmount, path: quote.path, now: 1999999900 }), /price floor/)
})

test('the signed route must still support the independently reviewed floor', () => {
  const f = fixture()
  assert.throws(() => f.verify(f.draft, f.intent, { quoteAmount: '1.2', routeAmount: '0.9', now: 1999999900 }), /approved route cannot satisfy/)
})

test('independently loaded wallet thresholds reject insufficient pre-authorization weights', async () => {
  const f = fixture()
  f.context.fetch = async url => String(url).includes('/accounts/')
    ? Response.json({ thresholds: { high_threshold: 2, med_threshold: 1 }, signers: [{ key: f.user.publicKey(), weight: 2 }] })
    : Response.json({ _embedded: { records: [{ path: [], destination_amount: '1.2' }] } })
  const quote = await f.context.damlaReview.trustedQuote('testnet', '10', f.intent.destinationAsset, [], f.user.publicKey())
  assert.equal(quote.signerWeight, 2)
  assert.throws(() => f.verify(f.draft, f.intent, { quoteAmount: quote.amount, routeAmount: quote.routeAmount, signerWeight: quote.signerWeight, now: 1999999900 }), /weight is below/)
})

test('cleanup signer removal must explicitly source the wallet, not inherit the channel', () => {
  const f = fixture()
  const bad = new sdk.TransactionBuilder(new sdk.Account(f.channel.publicKey(), '1002'), { fee: '100', networkPassphrase: f.net.passphrase })
    .setMinAccountSequence('1000').setTimebounds(0, 0)
  for (const t of f.draft.txs) bad.addOperation(sdk.Operation.setOptions({ signer: { preAuthTx: t.hash, weight: 0 } }))
  const cleanup = bad.build(); cleanup.sign(f.channel)
  f.draft.cleanup = { hash: Buffer.from(cleanup.hash()).toString('hex'), xdr: cleanup.toXDR() }
  assert.throws(() => f.verify(f.draft, f.intent, { quoteAmount: '1.2', now: 1999999900 }), /cleanup does not remove/)
})

test('wallet discovery excludes unsigned third-party drafts from both rows and total', () => {
  const db = openDb(':memory:'), wallet = sdk.Keypair.random().publicKey()
  const ins = db.prepare(`INSERT INTO plans (id,network,user,channel,cancel_hash,amount,period,period_seconds,count,ceiling,quote_xlm,start_seq,t0,status,created_at,finalized_at)
    VALUES (?, 'testnet', ?, ?, 'token-hash', '1', '1 minutes', 60, 2, 25, '2', '1000', 100, ?, 10, ?)`)
  try {
    for (const [i, state] of ['funding', 'draft', 'cleanup', 'abandoned', 'active', 'done', 'cancelled'].entries())
      ins.run(String(i).padStart(32, '0'), wallet, sdk.Keypair.random().publicKey(), state, i < 4 ? null : 100)
    const result = listPlans(db, wallet, 'testnet', { limit: 2 })
    assert.equal(result.total, 3)
    assert.equal(result.plans.length, 2)
    assert.ok(result.plans.every(p => ['active', 'done', 'cancelled'].includes(p.status)))
    assert.equal(listPlans(db, wallet, 'testnet', { offset: 2 }).plans.length, 1)
  } finally { db.close() }
})

test('next purchase estimate fits a valid active window, including delayed sequence age', () => {
  const p = { status: 'active', next_check_at: 120 }
  const txs = [{ kind: 'buy', status: 'pending', min_time: 90, max_time: 110, min_seq_age: 0 }, { kind: 'buy', status: 'pending', min_time: 130, max_time: 190, min_seq_age: 60 }]
  assert.equal(nextPurchaseTime(p, txs, 100), 130)
  assert.equal(nextPurchaseTime(p, txs.slice(0, 1), 100), null)
  assert.equal(nextPurchaseTime({ ...p, status: 'cancelled' }, txs, 100), null)
})
