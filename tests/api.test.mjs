import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { Keypair } from '@stellar/stellar-sdk'
import { NETWORKS } from '../src/config.js'
import { openDb } from '../src/db.js'
import { server as horizon } from '../src/horizon.js'
import { PlanError, hashToken, newCancelToken, newPlanId } from '../src/plan.js'
import { createServer } from '../src/server.js'

const db = openDb(':memory:')
const app = createServer(db)
await new Promise((r) => app.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${app.address().port}`
after(() => { app.close(); db.close() })

test('health lists enabled networks', async () => {
  const r = await fetch(`${base}/api/health`).then((x) => x.json())
  assert.equal(r.ok, true)
  assert.ok(r.networks.includes('testnet'))
})

test('unknown plan is 404, bad ids do not match', async () => {
  assert.equal((await fetch(`${base}/api/plans/${'a'.repeat(32)}`)).status, 404)
  assert.equal((await fetch(`${base}/api/plans/zzz`)).status, 404)
})

test('unsigned cleanup cannot stop a plan that became active', async () => {
  const id = newPlanId(), token = newCancelToken(), wallet = Keypair.random().publicKey()
  const now = Math.floor(Date.now() / 1000)
  db.prepare(`INSERT INTO plans (id, network, user, channel, cancel_hash, amount, period,
    period_seconds, count, ceiling, quote_xlm, start_seq, t0, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, 'testnet', wallet, Keypair.random().publicKey(), hashToken(token), '1', '1 hours', 3600, 2, 10, '4', '1', now, 'active', now)
  const response = await fetch(`${base}/api/plans/${id}/cancel`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, unsignedOnly: true }),
  })
  assert.equal(response.status, 409)
  assert.match((await response.json()).error, /no longer an unsigned draft/)
  assert.equal(db.prepare('SELECT status FROM plans WHERE id = ?').get(id).status, 'active')
})

test('a lost draft response can be distinguished from a request still building', async () => {
  const net = NETWORKS.testnet, api = horizon(net), oldLoad = api.loadAccount
  const draftId = newPlanId(), user = Keypair.random().publicKey()
  let started, release
  const entered = new Promise((resolve) => { started = resolve })
  const blocked = new Promise((resolve) => { release = resolve })
  api.loadAccount = async () => { started(); await blocked; throw new PlanError('mock account failure', 503) }
  try {
    const pending = fetch(`${base}/api/plans`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ network: 'testnet', user, amount: '1', every: 1, unit: 'hours', count: 2, ceiling: 10, mode: 'single', draftId, cancelToken: 'b'.repeat(48) }) })
    await entered
    const building = await fetch(`${base}/api/plans/${draftId}`)
    assert.equal(building.status, 202)
    assert.equal((await building.json()).status, 'building')
    release()
    assert.equal((await pending).status, 503)
    assert.equal((await fetch(`${base}/api/plans/${draftId}`)).status, 404)
  } finally { release(); api.loadAccount = oldLoad }
})

test('cors: unknown origins get no allow header, known ones do', async () => {
  const a = await fetch(`${base}/api/health`, { headers: { origin: 'https://evil.example' } })
  assert.equal(a.headers.get('access-control-allow-origin'), null)
  const b = await fetch(`${base}/api/health`, { headers: { origin: 'https://damla-lake.vercel.app' } })
  assert.equal(b.headers.get('access-control-allow-origin'), 'https://damla-lake.vercel.app')
  const c = await fetch(`${base}/api/health`, { headers: { origin: 'https://damla.website' } })
  assert.equal(c.headers.get('access-control-allow-origin'), 'https://damla.website')
})

test('plan creation validates before touching the network', async () => {
  const r = await fetch(`${base}/api/plans`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ network: 'testnet', user: 'nope', amount: '1', every: 1, unit: 'weeks', count: 4, ceiling: 25 }) })
  assert.equal(r.status, 400)
  assert.match((await r.json()).error, /invalid user/)
})

test('asset quote exposes identity, route and receiving blockers without preparing a transaction', async () => {
  const net = NETWORKS.testnet, api = horizon(net), oldLoad = api.loadAccount, oldFetch = globalThis.fetch
  const issuer = Keypair.random().publicKey(), wallet = Keypair.random().publicKey()
  let balances = [], records = [{ path: [{ asset_type: 'native' }], destination_amount: '4.0000000' }]
  api.loadAccount = async address => ({ account_id: address, balances: address === wallet ? balances : [] })
  globalThis.fetch = async (url, ...args) => String(url).startsWith(net.horizon)
    ? Response.json({ _embedded: { records } }) : oldFetch(url, ...args)
  try {
    const endpoint = `${base}/api/quote?network=testnet&amount=2&asset=${encodeURIComponent(`TEST:${issuer}`)}&address=${wallet}`
    let response = await oldFetch(endpoint).then(r => r.json())
    assert.equal(response.destinationAsset.issuer, issuer)
    assert.equal(response.quoteAmount, '4.0000000')
    assert.equal(response.reason, 'missing_trustline')
    assert.equal(response.eligible, false)
    balances = [{ asset_code: 'TEST', asset_issuer: issuer, balance: '0', limit: '100', is_authorized: true }, { asset_code: net.usdc.code, asset_issuer: net.usdc.issuer, balance: '100', is_authorized: true }]
    response = await oldFetch(endpoint).then(r => r.json())
    assert.equal(response.eligible, true)
    assert.deepEqual(response.path, [{ code: 'XLM', issuer: null }])
    assert.equal(response.xlm, null)
    records = []
    response = await oldFetch(endpoint).then(r => r.json())
    assert.equal(response.eligible, false)
    assert.equal(response.path, null)
    assert.equal((await oldFetch(`${base}/api/quote?network=testnet&asset=${issuer}`)).status, 400)
    assert.equal((await oldFetch(`${base}/api/plans?network=testnet&user=${wallet}&limit=51`)).status, 400)
  } finally { api.loadAccount = oldLoad; globalThis.fetch = oldFetch }
})

test('invalid drafts cannot consume the shared funding budget', async () => {
  const endpoint = `${base}/api/plans`
  const body = { network: 'testnet', user: 'nope', amount: '1', every: 1, unit: 'weeks', count: 2, ceiling: 25 }
  for (let i = 0; i < 60; i++) {
    const r = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${1 + Math.floor(i / 6)}` }, body: JSON.stringify(body) })
    assert.equal(r.status, 400)
  }
  const netServer = horizon(NETWORKS.testnet)
  const original = netServer.loadAccount
  netServer.loadAccount = async () => { throw { response: { status: 404 } } }
  try {
    const r = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.250' }, body: JSON.stringify({ ...body, user: Keypair.random().publicKey(), mode: 'single' }) })
    assert.equal(r.status, 400)
    assert.match((await r.json()).error, /user account does not exist/)
  } finally { netServer.loadAccount = original }
})
