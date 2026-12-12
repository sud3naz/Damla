import test from 'node:test'
import assert from 'node:assert/strict'
import { Account, Keypair, Transaction } from '@stellar/stellar-sdk'
import { NETWORKS } from '../src/config.js'
import { openDb } from '../src/db.js'
import { server } from '../src/horizon.js'
import { createDraft, publicPlan, receivedAmounts, validateParams } from '../src/plan.js'
import { authorizeSingle } from '../src/single.js'
import { createTrigger } from '../src/trigger.js'

const net = NETWORKS.testnet
const wallet = Keypair.random()
const token = { code: 'DMLA', issuer: Keypair.random().publicKey() }
const basket = [{ destinationAsset: 'native', percent: 60 }, { destinationAsset: token, percent: 40 }]
const intent = { network: 'testnet', mode: 'single', user: wallet.publicKey(), every: 1,
  unit: 'minutes', count: 4, amount: '5.0000001', ceiling: 25, basket }

test('three legs conserve the entire budget down to the last stroop', () => {
  const legs = validateParams({ ...intent, basket: [
    { destinationAsset: 'native', percent: 33, amount: '300' },
    { destinationAsset: token, percent: 33 },
    { destinationAsset: { ...token, issuer: Keypair.random().publicKey() }, percent: 34 },
  ] }).allocations
  assert.deepEqual(legs.map(l => l.amount), ['1.6500000', '1.6500000', '1.7000001'])
})

test('basket validation rejects invalid identities and proportions, mainnet and individual approvals', () => {
  for (const invalid of [null, [], [basket[0]], [...basket, ...basket],
    ...[0, -1, 40.1, 41, '40'].map(percent => [basket[0], { ...basket[1], percent }]),
    ...[null, 'XLM', net.usdc, 'DMLA'].map(destinationAsset => [basket[0], { destinationAsset, percent: 40 }])])
    assert.throws(() => validateParams({ ...intent, basket: invalid }))
  assert.throws(() => validateParams({ ...intent, network: 'mainnet', amount: '1', unit: 'hours' }), /testnet/)
  assert.throws(() => validateParams({ ...intent, mode: 'individual' }), /single/)
  assert.throws(() => validateParams({ ...intent, destinationAsset: token }), /inconsistent/)
})

// Encode the Stellar TransactionResult wire layout for two successful strict sends.
// Each result has zero offers, an Ed25519 destination, a native asset and a uint-sized amount.
function resultXdr(bumped = false) {
  const success = [0, 200, 0, 2, ...[31000000, 22999999].flatMap(amount =>
    [0, 13, 0, 0, 0, ...Array(8).fill(0), 0, 0, amount]), 0]
  const words = bumped ? [0, 300, 1, ...Array(8).fill(0), ...success, 0] : success
  const data = Buffer.alloc(words.length * 4)
  words.forEach((word, i) => data.writeUInt32BE(word, i * 4))
  return data.toString('base64')
}

test('both normal and fee-bump receipts use actual amounts and reject partial or corrupt results', () => {
  for (const bumped of [false, true]) {
    assert.deepEqual(receivedAmounts(resultXdr(bumped), 2), ['3.1000000', '2.2999999'])
    assert.equal(receivedAmounts(resultXdr(bumped), 3), null)
  }
  assert.equal(receivedAmounts('broken', 2), null)
})

test('one approval, blocked second leg, expired window, atomic execution, later failure, continuation and cleanup', async t => {
  const db = openDb(':memory:')
  const api = server(net)
  const oldTreasury = net.treasurySecret
  t.after(() => { net.treasurySecret = oldTreasury; db.close() })
  net.treasurySecret = null
  const account = new Account(intent.user, '500')
  account.signers = [{ key: intent.user, weight: 1 }]
  account.balances = [
    { asset_type: 'native', balance: '100' },
    { asset_code: net.usdc.code, asset_issuer: net.usdc.issuer, balance: '100' },
    { asset_code: token.code, asset_issuer: token.issuer, balance: '0', limit: '100' },
  ]
  let secondQuote = null, funded = 0, unavailable = false
  t.mock.method(api, 'loadAccount', async address => address === intent.user ? account : new Account(address, '1000'))
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    if (url.hostname === 'friendbot.stellar.org') { funded++; return new Response('ok') }
    if (url.pathname.startsWith('/transactions/')) return new Response(null, { status: 404 })
    assert.equal(url.pathname, '/paths/strict-send')
    assert.ok(options.signal instanceof AbortSignal)
    if (unavailable) throw new DOMException('timed out', 'TimeoutError')
    const native = url.searchParams.get('destination_assets') === 'native'
    assert.equal(url.searchParams.get('source_amount'), native ? '3.0000000' : '2.0000001')
    const value = native ? '3' : secondQuote
    return Response.json({ _embedded: { records: value ? [{ destination_amount: value, path: [] }] : [] } })
  })
  await assert.rejects(createDraft(db, intent), /no viable/)
  assert.equal(funded, 0)
  secondQuote = '2'
  const draft = await createDraft(db, intent)
  assert.equal(funded, 1)
  const setup = new Transaction(draft.authorization.xdr, net.passphrase)
  assert.deepEqual(setup.operations.map(op => Buffer.from(op.signer.preAuthTx).toString('hex')),
    [...draft.txs, draft.cleanup].map(tx => tx.hash))
  const submissions = []
  t.mock.method(api, 'submitTransaction', async tx => {
    const hash = Buffer.from(tx.hash()).toString('hex')
    submissions.push(hash)
    if (hash === draft.txs[2].hash)
      throw { response: { data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_success', 'op_under_destmin'] } } } } }
    return { hash, ledger: 123, result_xdr: resultXdr() }
  })
  setup.sign(wallet)
  await authorizeSingle(db, draft.id, setup.toXDR())
  let now = draft.t0 + 7
  const trigger = createTrigger(db, { now: () => now, log() {} })
  unavailable = true
  await trigger.tick()
  assert.equal(submissions.length, 1)
  assert.equal(publicPlan(db, draft.id).txs[0].status, 'pending')
  unavailable = false
  now += 10
  secondQuote = '1'
  await trigger.tick()
  assert.equal(submissions.length, 1)
  assert.match(publicPlan(db, draft.id).txs[0].note, /DMLA.*ceiling/)
  secondQuote = '2'
  for (const elapsed of [121, 188, 249]) {
    now = draft.t0 + elapsed
    await trigger.tick()
  }
  const plan = publicPlan(db, draft.id)
  assert.deepEqual(plan.basket, draft.basket)
  assert.equal(plan.status, 'done')
  assert.deepEqual(plan.txs.map(tx => tx.status), ['expired', 'success', 'failed', 'success', 'success'])
  assert.deepEqual(plan.txs[1].receipts, ['3.1000000', '2.2999999'])
  assert.equal(plan.txs[2].resultCode, 'op_under_destmin')
  assert.equal(plan.txs[2].receipts, null)
  assert.deepEqual(submissions, [draft.authorization.hash, ...draft.txs.slice(1).map(tx => tx.hash), draft.cleanup.hash])
  for (const { xdr } of draft.txs) {
    const tx = new Transaction(xdr, net.passphrase)
    assert.equal(tx.fee, '200')
    assert.deepEqual(tx.operations.map(op => op.destAsset.code), ['XLM', 'DMLA'])
    assert.deepEqual(tx.operations.map(op => op.sendAmount), ['3.0000000', '2.0000001'])
    assert.deepEqual(tx.operations.map(op => op.destMin), ['2.4000000', '1.6000000'])
  }
})
