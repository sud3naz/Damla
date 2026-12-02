import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'

const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8')
const header = readFileSync(new URL('../script.js', import.meta.url), 'utf8')
const tick = () => new Promise(resolve => setImmediate(resolve))

function element(value = '') {
  return {
    value, disabled: false, textContent: '', classList: { toggle() {} },
    setAttribute() {}, removeAttribute() {}, querySelector() { return null }, querySelectorAll() { return [] },
    addEventListener(name, handler) { this[name] = handler },
  }
}

function builder(records, fetcher) {
  const values = { 'asset-choice': 'native', amount: '1', every: '1', unit: 'hours', count: '2' }
  const elements = Object.create(null), handlers = Object.create(null)
  const document = {
    getElementById(id) { return elements[id] ||= element(values[id]) },
    querySelector() { return null },
    addEventListener(name, handler) { handlers[name] = handler },
  }
  const wallet = { address: 'wallet-a', network: 'testnet', apiBase: '', refresh: async () => wallet.address, passphrase: () => 'Test Network' }
  const location = { href: '' }
  const localStorage = { getItem: k => records.get(k), setItem: (k, v) => records.set(k, v), removeItem: k => records.delete(k) }
  const window = { damlaWallet: wallet, damlaI18n: { t: key => key, locale: 'en-GB' }, crypto: globalThis.crypto, addEventListener() {} }
  let quote
  vm.runInNewContext(app, { window, document, location, localStorage, fetch: fetcher, setTimeout(fn) { quote = fn }, clearTimeout() { quote = null } })
  return { elements, handlers, wallet, location, window, loadQuote: () => quote() }
}

test('a legacy pending authorization can resume without a current eligible quote or wallet prompt', async () => {
  const id = 'a'.repeat(32), key = 'damla-pending-authorization'
  const pending = { id, user: 'wallet-a', network: 'testnet', signedXdr: 'signed', cancelToken: 'cancel' }
  const records = new Map([[key, JSON.stringify(pending)]])
  const calls = []
  const page = builder(records, async (url, options) => {
    calls.push(url)
    if (options?.method === 'POST') {
      assert.equal(url, '/api/plans/' + id + '/authorize')
      assert.deepEqual(JSON.parse(options.body), { signedXdr: 'signed' })
      return Response.json({ id, network: 'testnet', user: 'wallet-a', finalizedAt: 10 })
    }
    return Response.json({ networks: ['testnet'] })
  })
  await tick()
  assert.equal(page.elements.sign.textContent, 'asset.resume')
  assert.equal(page.elements.sign.disabled, false)
  await page.elements.sign.click()
  assert.equal(page.location.href, 'plan.html?id=' + id)
  assert.equal(records.has(key), false)
  assert.equal(JSON.parse(records.get('damla-plans'))[0].cancelToken, 'cancel')
  assert.deepEqual(calls, ['/api/health', '/api/plans/' + id + '/authorize'])
})

test('ambiguous recovery stays scoped to the original wallet and never drafts another plan', async () => {
  const id = 'b'.repeat(32), key = 'damla-pending-authorization:testnet:wallet-a'
  const records = new Map([[key, JSON.stringify({ id, user: 'wallet-a', network: 'testnet', signedXdr: 'signed' })]])
  const calls = []
  const page = builder(records, async (url, options) => {
    if (options?.method === 'POST') {
      calls.push(url)
      return Response.json({ error: 'authorization not yet confirmed' }, { status: 503 })
    }
    return Response.json({ networks: ['testnet'] })
  })
  await tick()
  await page.elements.sign.click()
  assert.deepEqual(calls, ['/api/plans/' + id + '/authorize'])
  assert.equal(records.has(key), true)
  page.wallet.address = 'wallet-b'
  page.handlers['damla:connected']()
  assert.equal(page.elements.sign.textContent, 'app.sign')
  assert.equal(page.elements.sign.disabled, true)
  page.wallet.address = 'wallet-a'
  page.handlers['damla:connected']()
  assert.equal(page.elements.sign.textContent, 'asset.resume')
  assert.equal(page.elements.sign.disabled, false)
})

test('a wallet switch after review blocks the Freighter prompt and cleans up the original draft', async () => {
  const records = new Map()
  let draft, cancelled = false, prompts = 0, activeWallet = 'wallet-a'
  const page = builder(records, async (url, options) => {
    if (url === '/api/health') return Response.json({ networks: ['testnet'] })
    if (url.startsWith('/api/quote?')) {
      assert.match(url, /ceiling=25/)
      return Response.json({ eligible: true, destinationAsset: { code: 'XLM' }, issuerExists: true, quoteAmount: '7', floorAmount: '5.6000000' })
    }
    if (url === '/api/plans') {
      draft = JSON.parse(options.body)
      return Response.json({ id: draft.draftId, cancelToken: draft.cancelToken, authorization: { xdr: 'unsigned' } })
    }
    if (url === '/api/plans/' + draft.draftId) return Response.json({ status: 'draft' })
    assert.equal(url, '/api/plans/' + draft.draftId + '/cancel')
    assert.equal(JSON.parse(options.body).token, draft.cancelToken)
    cancelled = true
    return Response.json({ status: 'abandoned' })
  })
  page.wallet.refresh = async () => activeWallet
  page.wallet.api = {
    getNetwork: async () => ({ network: 'TESTNET', networkPassphrase: 'Test Network' }),
    signTransaction: async () => { ++prompts; return { signedTxXdr: 'signed' } },
  }
  page.window.damlaReview = {
    trustedQuote: async () => ({}),
    verifyDraft: () => ({ destinationAsset: { code: 'XLM' }, path: [] }),
  }
  page.window.confirm = () => { activeWallet = 'wallet-b'; return true }
  await tick()
  await page.loadQuote()
  assert.equal(page.elements.sign.disabled, false)
  await page.elements.sign.click()
  assert.equal(prompts, 0)
  assert.equal(cancelled, true)
  assert.equal(draft.user, 'wallet-a')
  assert.equal(page.elements['wallet-note'].textContent, 'asset.walletchanged')
  assert.equal(records.size, 0)
})

test('the shared wallet header follows Freighter account switches and revoked access', async () => {
  const walletButton = element()
  const document = new EventTarget()
  document.getElementById = id => id === 'wallet-connect' ? walletButton : null
  const changes = []
  document.addEventListener('damla:connected', event => changes.push(event.detail.address))
  let address = 'wallet-a', allowed = true, poll
  const window = { freighterApi: { isAllowed: async () => ({ isAllowed: allowed }), getAddress: async () => ({ address }) }, addEventListener() {} }
  vm.runInNewContext(header, { window, document, CustomEvent, localStorage: { getItem() {} }, setInterval(fn) { poll = fn } })
  await tick()
  address = 'wallet-b'
  poll()
  await tick()
  assert.equal(window.damlaWallet.address, 'wallet-b')
  allowed = false
  poll()
  await tick()
  assert.equal(window.damlaWallet.address, null)
  assert.equal(walletButton.disabled, false)
  assert.deepEqual(changes, ['wallet-a', 'wallet-b', null])
})
