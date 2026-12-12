import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import * as sdk from '@stellar/stellar-sdk'
import { NETWORKS } from '../src/config.js'
import { buildSingleSetup, buildTransactions } from '../src/plan.js'

const context = { StellarSdk: sdk, URL }
vm.runInNewContext(readFileSync(new URL('../review.js', import.meta.url), 'utf8'), context)
const { verifyDraft, allocateBasket } = context.damlaReview
const native = { code: 'XLM', issuer: null }
const token = { code: 'DMLA', issuer: sdk.Keypair.random().publicKey() }
const third = { code: 'DMLA', issuer: sdk.Keypair.random().publicKey() }

function fixture(changeSignedLegs = () => {}) {
  const net = NETWORKS.testnet
  const user = sdk.Keypair.random().publicKey()
  const channel = sdk.Keypair.random()
  const now = 2000000000
  const intent = {
    network: 'testnet', user, amount: '10.0000001', count: 2, every: 1, unit: 'minutes', ceiling: 25,
    basket: [native, token, third].map((destinationAsset, i) => ({ destinationAsset, percent: [50, 25, 25][i] })),
  }
  const basket = intent.basket.map((leg, i) => ({
    ...leg, amount: ['5', '2.5', '2.5000001'][i], path: i === 1 ? [native] : [], quoteAmount: '10', destMin: '8',
  }))
  const signedLegs = structuredClone(basket)
  changeSignedLegs(signedLegs)
  const built = buildTransactions({
    net, user, channelPub: channel.publicKey(), startSeq: '1000', amount: intent.amount, destMin: '8',
    t0: now + 60, periodSeconds: 60, count: 2, mode: 'single', basket: signedLegs,
  })
  for (const entry of [...built.txs, built.merge]) entry.tx.sign(channel)
  const setup = buildSingleSetup({ net, user, userSeq: '2000', hashes: [...built.txs, built.merge].map(t => t.hash), weight: 1, now })
  const draft = {
    ...intent, basket, channel: channel.publicKey(), mode: 'single', destinationAsset: native,
    periodSeconds: 60, t0: now + 60, startSeq: '1000', destMin: '8',
    txs: built.txs.map(({ tx, ...t }) => ({ ...t, xdr: tx.toXDR() })),
    cleanup: { hash: built.merge.hash, xdr: built.merge.tx.toXDR() },
    authorization: { hash: setup.hash, xdr: setup.tx.toXDR() },
  }
  const options = { now, signerWeight: 1, basketQuotes: basket.map(l => ({ amount: '10', routeAmount: '10', path: l.path })) }
  return { draft, intent, options, verify: () => verifyDraft(draft, intent, options) }
}

test('browser checks distinct issuer identities, exact fractions and each signed route', () => {
  const f = fixture()
  const reviewed = f.verify()
  assert.equal(reviewed.basket[2].amount, '2.5000001')
  assert.equal(reviewed.basket[1].path[0].issuer, null)
  assert.equal(reviewed.basket[2].destinationAsset.issuer, third.issuer)
  assert.equal(reviewed.setupFee, '300')
})

test('browser rejects incomplete, duplicate and payment-asset baskets', () => {
  const legs = [{ destinationAsset: native, percent: 50 }, { destinationAsset: token, percent: 50 }]
  for (const bad of [{ percent: 49 }, { percent: 50.1 }, { destinationAsset: native }, { destinationAsset: NETWORKS.testnet.usdc }]) {
    assert.throws(() => allocateBasket([legs[0], { ...legs[1], ...bad }], '10'))
  }
  const f = fixture()
  f.draft.basket = null
  assert.throws(f.verify, /basket mode/)
})

test('browser rejects even internally consistent channel signatures and preauthorizations for changed basket legs', () => {
  for (const alter of [
    legs => { legs[2].destinationAsset = token },
    legs => { legs[1].path = [] },
    legs => { legs[2].amount = '2.5000002' },
    legs => { legs[1].destMin = '7' },
    legs => { legs.pop() },
  ]) assert.throws(fixture(alter).verify, /payment asset|payment amount|unexpected purchase/)
})

test('every leg must meet its own independent market floor and exact route quote', () => {
  const f = fixture()
  f.options.basketQuotes[2].amount = '11'
  assert.throws(f.verify, /independent Horizon quote/)
  f.options.basketQuotes[2].amount = '10'
  f.options.basketQuotes[2].routeAmount = '7'
  assert.throws(f.verify, /approved route/)
  f.options.basketQuotes.pop()
  assert.throws(f.verify, /independent basket quote/)
})

test('planner shows all allocations, requires all quotes, and sends only the verified setup to the wallet', async () => {
  const { draft, intent } = fixture()
  const fields = {
    'asset-choice': 'native', 'basket-size': '3', 'asset-2': 'DMLA:' + token.issuer,
    'asset-3': 'DMLA:' + third.issuer, 'share-1': '50', 'share-2': '25', 'share-3': '25',
    amount: intent.amount, every: '1', unit: 'minutes', count: '2',
  }
  const elements = {}, storage = new Map(), location = {}
  const document = {
    getElementById(id) {
      return elements[id] ||= {
        value: fields[id] || '', classList: { toggle() {} }, setAttribute() {}, removeAttribute() {},
        querySelector() { return null }, querySelectorAll() { return [] },
        addEventListener(name, fn) { this[name] = fn },
      }
    },
    addEventListener() {}, querySelector() { return null },
  }
  const prompts = [], reviews = []
  const net = NETWORKS.testnet
  let timer, blocked = true, credentials
  const window = {
    crypto: globalThis.crypto, addEventListener() {}, StellarSdk: sdk,
    damlaI18n: { locale: 'en', t: (key, vars) => key + JSON.stringify(vars || {}) },
    confirm(message) { reviews.push(message); return true },
    damlaWallet: {
      apiBase: '', address: intent.user, network: 'testnet', passphrase: () => net.passphrase, refresh: async () => intent.user,
      api: {
        getNetwork: async () => ({ networkPassphrase: net.passphrase }),
        signTransaction: async (xdr) => { prompts.push(xdr); return { signerAddress: intent.user, signedTxXdr: 'signed' } },
      },
    },
  }
  const fetch = async (url, options) => {
    if (url === '/api/health') return Response.json({ networks: ['testnet'] })
    if (url === '/api/plans') {
      credentials = JSON.parse(options.body)
      return Response.json({ ...draft, id: credentials.draftId, cancelToken: credentials.cancelToken })
    }
    if (url.endsWith('/authorize')) return Response.json({ id: credentials.draftId, network: intent.network, user: intent.user, finalizedAt: 1 })
    if (url.includes('/accounts/')) return Response.json({ signers: [{ key: intent.user, weight: 1 }] })
    const q = new URL(url, 'https://app.example').searchParams
    const leg = draft.basket.find(l => Number(l.amount) === Number(q.get('amount') || q.get('source_amount')))
    if (url.startsWith('/api/quote?')) {
      const eligible = !blocked || leg.percent === 50
      return Response.json({ ...leg, eligible, reason: eligible ? null : 'missing_trustline', floorAmount: leg.destMin })
    }
    return Response.json({ _embedded: { records: [{
      destination_amount: leg.quoteAmount, path: leg.path.map(() => ({ asset_type: 'native' })),
    }] } }, { headers: { Date: new Date(2000000000 * 1000).toUTCString() } })
  }
  const scope = vm.createContext({
    window, document, URL, fetch, location, setTimeout(fn) { timer = fn }, clearTimeout() {},
    localStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
  })
  for (const name of ['review', 'app']) vm.runInContext(readFileSync(new URL('../' + name + '.js', import.meta.url), 'utf8'), scope)
  await timer()
  assert.equal(elements.sign.disabled, true)
  blocked = false
  elements['asset-2'].input()
  await timer()
  assert.equal(elements.sign.disabled, false)
  assert.match(elements['asset-preview'].innerHTML, /2\.5000001 USDC/)
  await elements.sign.click()
  assert.deepEqual(credentials.basket, intent.basket)
  assert.equal(reviews.length, 1, elements['wallet-note'].textContent)
  assert.ok(reviews[0].includes(token.issuer) && reviews[0].includes(third.issuer))
  assert.deepEqual(prompts, [draft.authorization.xdr])
  assert.equal(location.href, 'plan.html?id=' + credentials.draftId)
})
