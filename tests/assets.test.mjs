import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import * as sdk from '@stellar/stellar-sdk'
import { NETWORKS } from '../src/config.js'
import { assetId, parseAsset, receiveCheck } from '../src/assets.js'
import { openDb } from '../src/db.js'
import { quotePurchase, server } from '../src/horizon.js'
import { buildSingleSetup, buildTransactions, createDraft, floorFromQuote, listPlans, publicPlan } from '../src/plan.js'
import { createTrigger } from '../src/trigger.js'

const net = NETWORKS.testnet
const target = { code: 'DMLA', issuer: sdk.Keypair.random().publicKey() }
const line = { asset_code: target.code, asset_issuer: target.issuer, balance: '10', limit: '100', buying_liabilities: '0', is_authorized: true }

test('asset identity rejects ambiguous names, bare issuers and contract addresses', () => {
  assert.deepEqual(parseAsset(), { code: 'XLM', issuer: null })
  assert.deepEqual(parseAsset(assetId(target)), target)
  for (const bad of [target.issuer, 'C'.repeat(56), 'DMLA', { code: 'XLM' }, { code: 'bad<>', issuer: target.issuer }, 'native:wrong']) assert.throws(() => parseAsset(bad))
  assert.equal(floorFromQuote('922337203685.4775807', 25), '737869762948.3820645')
})

test('receiving check blocks missing, frozen and full trustlines, including buying liabilities', () => {
  assert.equal(receiveCheck({ balances: [] }, target).reason, 'missing_trustline')
  assert.equal(receiveCheck({ balances: [{ ...line, is_authorized: false }] }, target).reason, 'not_authorized')
  assert.equal(receiveCheck({ balances: [{ ...line, buying_liabilities: '89' }] }, target, '2').reason, 'trustline_full')
  assert.equal(receiveCheck({ balances: [line] }, target, '20').receivable, true)
})

test('non-XLM draft, independent verifier, persistence and trigger retain exact asset and route', async () => {
  const db = openDb(':memory:'), user = sdk.Keypair.random(), api = server(net)
  const old = { fetch: globalThis.fetch, load: api.loadAccount, submit: api.submitTransaction, treasury: net.treasurySecret }
  const userAccount = new sdk.Account(user.publicKey(), '1000')
  Object.assign(userAccount, { balances: [{ asset_type: 'native', balance: '100' }, { asset_code: net.usdc.code, asset_issuer: net.usdc.issuer, balance: '100' }, line], signers: [{ key: user.publicKey(), weight: 1 }], thresholds: {}, subentry_count: 2 })
  const context = { StellarSdk: sdk, URL }
  vm.runInNewContext(readFileSync(new URL('../review.js', import.meta.url), 'utf8'), context)
  const fixedPath = [{ code: 'XLM', issuer: null }]
  let published = 0
  globalThis.fetch = async url => {
    const u = new URL(url)
    if (u.pathname === '/paths/strict-send') {
      assert.equal(u.searchParams.get('destination_assets'), assetId(target))
      return Response.json({ _embedded: { records: [{ destination_asset_type: 'credit_alphanum4', destination_asset_code: target.code, destination_asset_issuer: target.issuer, destination_amount: '5.0000000', path: [{ asset_type: 'native' }] }] } })
    }
    if (String(url).includes('friendbot')) return new Response('ok')
    throw Error(`unexpected URL: ${u}`)
  }
  net.treasurySecret = null
  api.loadAccount = async address => address === user.publicKey() ? userAccount : new sdk.Account(address, '2000')
  api.submitTransaction = async tx => { published++; assert.equal(tx.operations[0].destAsset.issuer, target.issuer); return { hash: 'confirmed', ledger: 1 } }
  try {
    const t0 = 2000000000
    const intent = { network: 'testnet', user: user.publicKey(), destinationAsset: target, amount: '5', count: 2, ceiling: 25, every: 1, unit: 'minutes', mode: 'single' }
    const draft = await createDraft(db, intent, t0 - 60)
    assert.deepEqual(draft.destinationAsset, target)
    assert.deepEqual(draft.path, fixedPath)
    assert.equal(draft.quoteXlm, null)
    const checked = context.damlaReview.verifyDraft(draft, intent, { sdk, quoteAmount: '5', path: fixedPath, now: t0 - 60 })
    assert.equal(checked.destinationAsset.issuer, target.issuer)
    const substituted = { ...intent, destinationAsset: { ...target, issuer: sdk.Keypair.random().publicKey() } }
    assert.throws(() => context.damlaReview.verifyDraft(draft, substituted, { sdk, quoteAmount: '5', now: t0 - 60 }), /destination asset changed/)
    assert.throws(() => context.damlaReview.verifyDraft({ ...draft, path: [] }, intent, { sdk, quoteAmount: '5', now: t0 - 60 }), /asset or route changed/)
    const stored = publicPlan(db, draft.id)
    assert.deepEqual(stored.destinationAsset, target)
    assert.deepEqual(stored.path, fixedPath)
    db.prepare("UPDATE plans SET status = 'active', finalized_at = 1999999940 WHERE id = ?").run(draft.id)
    const trigger = createTrigger(db, { now: () => t0 + 7, log: () => {} })
    await trigger.tick()
    assert.equal(published, 1)
    assert.equal(publicPlan(db, draft.id).txs[0].status, 'success')
    const summary = listPlans(db, user.publicKey(), 'testnet', { now: t0 + 7 })
    assert.equal(summary.plans[0].completedCount, 1)
    assert.equal(summary.plans[0].nextPurchaseAt, t0 + 67)
    assert.equal(JSON.stringify(summary).includes(draft.cancelToken), false)
    assert.equal(listPlans(db, user.publicKey(), 'mainnet').total, 0)
  } finally { globalThis.fetch = old.fetch; api.loadAccount = old.load; api.submitTransaction = old.submit; net.treasurySecret = old.treasury; db.close() }
})

test('quote honors the signed path rather than switching to a more profitable new route', async () => {
  const old = globalThis.fetch
  globalThis.fetch = async () => Response.json({ _embedded: { records: [
    { path: [], destination_amount: '50' },
    { path: [{ asset_type: 'native' }], destination_amount: '40' },
  ] } })
  try {
    assert.equal((await quotePurchase(net, '5', target)).amount, '50')
    assert.equal((await quotePurchase(net, '5', target, [{ code: 'XLM', issuer: null }])).amount, '40')
    assert.equal(await quotePurchase(net, '5', target, [{ code: 'OTHER', issuer: target.issuer }]), null)
  } finally { globalThis.fetch = old }
})

test('no liquidity or receiving eligibility fails before channel funding', async () => {
  const db = openDb(':memory:'), api = server(net), user = sdk.Keypair.random()
  const old = { fetch: globalThis.fetch, load: api.loadAccount }
  const account = new sdk.Account(user.publicKey(), '1000')
  account.balances = [{ asset_code: net.usdc.code, asset_issuer: net.usdc.issuer, balance: '100' }]
  api.loadAccount = async a => a === user.publicKey() ? account : new sdk.Account(a, '1000')
  let funded = false, records = []
  globalThis.fetch = async u => {
    if (String(u).includes('friendbot')) { funded = true; return new Response('ok') }
    return Response.json({ _embedded: { records } })
  }
  const p = { network: 'testnet', user: user.publicKey(), destinationAsset: target, amount: '5', count: 2, ceiling: 25, every: 1, unit: 'minutes' }
  try {
    await assert.rejects(createDraft(db, p), /no viable USDC purchase path/)
    records = [{ path: [], destination_amount: '5' }]
    await assert.rejects(createDraft(db, p), /missing_trustline/)
    assert.equal(funded, false)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM plans').get().n, 0)
  } finally { globalThis.fetch = old.fetch; api.loadAccount = old.load; db.close() }
})
