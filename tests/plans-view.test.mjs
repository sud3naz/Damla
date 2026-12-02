import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'

function page(fetcher, address = 'wallet-a') {
  const elements = Object.fromEntries(['plans-list', 'plans-more', 'plans-wallet'].map(id => [id, { innerHTML: '', textContent: '', hidden: false, disabled: false, addEventListener(type, fn) { this[type] = fn } }]))
  elements['plans-list'].querySelectorAll = () => []
  elements['plans-list'].contains = () => false
  const events = {}, wallet = { address, network: 'testnet', apiBase: '' }
  let timer
  const translations = { window: {} }
  vm.runInNewContext(readFileSync(new URL('../i18n-data.js', import.meta.url), 'utf8'), translations)
  const context = { window: { damlaWallet: wallet, damlaI18n: { locale: 'en-GB', t: (k, vars = {}) => (translations.window.DAMLA_TRANSLATIONS.en[k] || k).replace(/\{(\w+)\}/g, (_, f) => vars[f] ?? '') } },
    document: { hidden: false, getElementById: id => elements[id], addEventListener: (name, fn) => { events[name] = fn } },
    fetch: fetcher, setInterval: fn => { timer = fn } }
  vm.runInNewContext(readFileSync(new URL('../plans-view.js', import.meta.url), 'utf8'), context)
  return { elements, events, wallet, refresh: () => timer() }
}
const settle = () => new Promise(resolve => setImmediate(resolve))
function plan(i = 1) {
  return { id: i.toString(16).padStart(32, '0'), network: 'testnet', status: 'active', amount: '5',
    destinationAsset: { code: 'DMLA', issuer: 'target-issuer' }, completedCount: 1, skippedCount: 1, failedCount: 0, nextPurchaseAt: 2000000060,
    txs: [{ kind: 'buy', idx: 1, status: 'success', hash: 'a'.repeat(64), executedAt: 2000000000 },
      { kind: 'buy', idx: 2, status: 'expired', note: 'window closed (price above ceiling)', minTime: 2000000060 }] }
}

test('wallet list renders selected asset, history, skip reason and the correct explorer network', async () => {
  let requested
  const p = page(async url => { requested = url; return Response.json({ total: 1, plans: [plan()] }) })
  await settle()
  assert.match(requested, /network=testnet&user=wallet-a/)
  const html = p.elements['plans-list'].innerHTML
  assert.match(html, /5 USDC → DMLA/)
  assert.match(html, /target-issuer/)
  assert.match(html, /1 completed · 1 skipped · 0 failed/)
  assert.match(html, /price above ceiling/)
  assert.match(html, /stellar.expert\/explorer\/testnet\/tx/)
})

test('an old wallet response cannot overwrite the newly connected wallet', async () => {
  let release
  const old = new Promise(resolve => { release = resolve })
  const p = page(url => String(url).includes('wallet-a') ? old : Promise.resolve(Response.json({ total: 0, plans: [] })))
  p.wallet.address = 'wallet-b'
  p.events['damla:connected']()
  await settle()
  release(Response.json({ total: 1, plans: [plan()] }))
  await settle()
  assert.equal(p.elements['plans-wallet'].textContent, 'wallet-b')
  assert.match(p.elements['plans-list'].textContent, /No plans found/)
  assert.equal(p.elements['plans-list'].innerHTML, '')
})

test('periodic refresh retains all loaded pages beyond the API page size', async () => {
  const rows = Array.from({ length: 60 }, (_, i) => plan(i + 1))
  const p = page(async url => {
    const q = new URL(url, 'http://localhost').searchParams
    const offset = Number(q.get('offset')), limit = Number(q.get('limit'))
    return Response.json({ total: rows.length, plans: rows.slice(offset, offset + limit) })
  })
  await settle()
  p.elements['plans-more'].click(); await settle()
  p.elements['plans-more'].click(); await settle()
  assert.equal((p.elements['plans-list'].innerHTML.match(/<article/g) || []).length, 60)
  p.refresh(); await settle()
  assert.equal((p.elements['plans-list'].innerHTML.match(/<article/g) || []).length, 60)
  assert.equal(p.elements['plans-more'].hidden, true)
})

test('polling cannot discard an in-flight load more request', async () => {
  const rows = Array.from({ length: 40 }, (_, i) => plan(i + 1))
  let release, calls = 0
  const p = page(async url => {
    ++calls
    const q = new URL(url, 'http://localhost').searchParams
    const limit = Number(q.get('limit'))
    if (limit > 20) await new Promise(resolve => { release = resolve })
    return Response.json({ total: rows.length, plans: rows.slice(0, limit) })
  })
  await settle()
  p.elements['plans-more'].click()
  p.refresh()
  assert.equal(calls, 2)
  release()
  await settle()
  assert.equal((p.elements['plans-list'].innerHTML.match(/<article/g) || []).length, 40)
})

test('explorer links use the actual fee-bump hash', async () => {
  const row = plan()
  row.txs[0].note = 'fee bumped by the treasury (1000 stroops/op), outer hash ' + 'b'.repeat(64)
  const p = page(async () => Response.json({ total: 1, plans: [row] }))
  await settle()
  assert.match(p.elements['plans-list'].innerHTML, new RegExp('/tx/' + 'b'.repeat(64)))
  assert.doesNotMatch(p.elements['plans-list'].innerHTML, new RegExp('/tx/' + 'a'.repeat(64)))
})
