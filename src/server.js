import { portfolio } from './portfolio.js'
import http from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import { Asset, Operation, StrKey, Transaction, TransactionBuilder } from '@stellar/stellar-sdk'
import { LIMITS, NETWORKS, UNITS, SERVER, enabledNetworks } from './config.js'
import { PlanError, abandonDraft, cancelPlan, createDraft, exportPlan, finalize, listPlans, publicPlan, floorFromQuote } from './plan.js'
import { authorizeSingle, recoverAuthorization } from './single.js'
import { balances, loadAccountOrNull, quoteStrictReceive, quotePurchase, resultCodes, server as horizon, submitXdr, usdcAsset } from './horizon.js'

import { AssetError, amountUnits, assetId, parseAsset, receiveCheck, spendCheck } from './assets.js'

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
}
const MIME = { '.woff2': 'font/woff2', '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.md': 'text/plain; charset=utf-8' }

function json(res, status, body, origin) {
  const h = { 'content-type': 'application/json', 'cache-control': 'no-store', ...SECURITY_HEADERS }
  if (origin) Object.assign(h, cors(origin))
  res.writeHead(status, h)
  res.end(JSON.stringify(body))
}

function cors(origin) {
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '600',
    vary: 'origin',
  }
}

function allowedOrigin(req) {
  const o = req.headers.origin
  if (!o) return null
  return SERVER.corsOrigins.includes(o) ? o : null
}

async function readJson(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > limit) { chunks.length = 0; req.removeAllListeners('data'); req.resume(); reject(new PlanError('body too large', 413)) }
      else chunks.push(c)
    })
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}) }
      catch { reject(new PlanError('invalid JSON')) }
    })
    req.on('error', reject)
  })
}

// tiny fixed-window rate limiter per IP
const buckets = new Map()
function rateLimited(ip, limit = 120, windowMs = 60_000) {
  const t = Date.now()
  const b = buckets.get(ip) || { n: 0, reset: t + windowMs }
  if (t > b.reset) { b.n = 0; b.reset = t + windowMs }
  b.n += 1
  buckets.set(ip, b)
  if (buckets.size > 10000) buckets.clear()
  return b.n > limit
}

// draft creation funds a channel account: keep it scarce per IP and globally
const DRAFT_LIMITS = { perIpPerHour: 6, globalPerHour: 60 }
const draftLog = []
function draftBudget(ip) {
  const t = Date.now()
  while (draftLog.length && draftLog[0].t < t - 3600_000) draftLog.shift()
  if (draftLog.length >= DRAFT_LIMITS.globalPerHour) return 'the service is at its hourly plan-creation budget, try again later'
  if (draftLog.filter((d) => d.ip === ip).length >= DRAFT_LIMITS.perIpPerHour) return 'too many plans created from this address, try again later'
  draftLog.push({ t, ip })
  return null
}

function netFrom(q) {
  const key = q.get('network') || ''
  const net = Object.hasOwn(NETWORKS, key) ? NETWORKS[key] : null
  if (!net) throw new PlanError('unknown network')
  if (!enabledNetworks().includes(net.key)) throw new PlanError('network not enabled on this server', 503)
  return net
}

function toStroops(amount) {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(String(amount))
  if (!match) throw new PlanError('invalid testnet market quote', 503)
  return BigInt(match[1]) * 10_000_000n + BigInt((match[2] || '').padEnd(7, '0'))
}

function fromStroops(amount) {
  return `${amount / 10_000_000n}.${(amount % 10_000_000n).toString().padStart(7, '0')}`
}

/** Cap a testnet helper swap at the live direct quote and the account's spendable XLM. */
export function testUsdcSendMax(account, quotedXlm, feeStroops) {
  const native = account.balances.find((balance) => balance.asset_type === 'native')
  if (!native) throw new PlanError('not enough test XLM for 100 test USDC')
  const baseReserve = 5_000_000n // Stellar's 0.5 XLM base reserve
  const entries = 2 + Number(account.subentry_count || 0) + Number(account.num_sponsoring || 0) - Number(account.num_sponsored || 0)
  const minimum = BigInt(Math.max(0, entries)) * baseReserve
  const available = toStroops(native.balance) - toStroops(native.selling_liabilities || '0') - minimum - BigInt(feeStroops) - 10_000_000n // 1 XLM cushion
  const quote = toStroops(quotedXlm)
  if (quote <= 0n || available < quote) throw new PlanError(`not enough test XLM for 100 test USDC; market quote is ${quotedXlm} XLM`)
  const withSlippage = (quote * 110n + 99n) / 100n // at most 10% above the current quote
  return fromStroops(withSlippage < available ? withSlippage : available)
}

export function createServer(db, { webRoot, telegram, isSubmitting = () => false } = {}) {
  let mainnetDraftInFlight = false
  const inFlightDrafts = new Set()
  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost')
    const origin = allowedOrigin(req)
    const ip = req.headers['x-forwarded-for']?.split(',').pop().trim() || req.socket.remoteAddress

    if (req.method === 'OPTIONS') {
      res.writeHead(origin ? 204 : 403, origin ? cors(origin) : {})
      return res.end()
    }

    if (url.pathname.startsWith('/api/')) {
      if (rateLimited(ip)) return json(res, 429, { error: 'slow down' }, origin)
      try {
        return await api(req, res, url, origin, ip)
      } catch (err) {
        if (err instanceof PlanError || err instanceof AssetError) return json(res, err.status, { error: err.message }, origin)
        if (err?.response?.status === 429) return json(res, 503, { error: 'Horizon is rate-limiting this server, try again in a minute' }, origin)
        console.error('api error', req.method, url.pathname, err?.stack || err)
        return json(res, 500, { error: 'internal error' }, origin)
      }
    }

    if (webRoot && req.method === 'GET') return serveStatic(res, url.pathname)
    res.writeHead(404); res.end('not found')
  }

  async function api(req, res, url, origin, ip) {
    const p = url.pathname
    const q = url.searchParams

    if (req.method === 'GET' && p === '/api/health') return json(res, 200, {
      ok: true, networks: enabledNetworks(), mainnetPilot: !NETWORKS.mainnet.pilotUsers.includes('*'), now: Math.floor(Date.now() / 1000),
    }, origin)

    if (req.method === 'GET' && p === '/api/config') {
      return json(res, 200, {
        networks: enabledNetworks(),
        mainnetPilot: !NETWORKS.mainnet.pilotUsers.includes('*'),
        units: UNITS,
        limits: LIMITS,
        maxAmount: Object.fromEntries(Object.entries(NETWORKS).map(([k, v]) => [k, Math.min(LIMITS.maxAmount, v.maxAmount || LIMITS.maxAmount)])),
        usdc: Object.fromEntries(Object.entries(NETWORKS).map(([k, v]) => [k, v.usdc])),
      }, origin)
    }

    if (req.method === 'GET' && p === '/api/quote') {
      const net = netFrom(q)
      const amount = q.get('amount') || '1'
      if (!/^\d+(\.\d{1,7})?$/.test(amount) || Number(amount) <= 0) throw new PlanError('bad amount')
      const ceiling = Number(q.get('ceiling') || 25)
      if (!LIMITS.ceilings.includes(ceiling)) throw new PlanError('invalid price ceiling')
      const destinationAsset = parseAsset(q.get('asset') || 'native')
      if (assetId(destinationAsset) === assetId(net.usdc)) throw new PlanError('choose an asset different from USDC')
      const issuerExists = !destinationAsset.issuer || Boolean(await loadAccountOrNull(net, destinationAsset.issuer))
      const route = issuerExists ? await quotePurchase(net, amount, destinationAsset, q.has('asset') ? null : []) : null
      const address = q.get('address')
      if (address && !StrKey.isValidEd25519PublicKey(address)) throw new PlanError('bad address')
      const account = address ? await loadAccountOrNull(net, address) : null
      const check = address ? receiveCheck(account, destinationAsset, route?.amount || '0') : { receivable: false, reason: 'connect_wallet' }
      const floorAmount = route ? floorFromQuote(route.amount, ceiling) : null
      const spending = address ? spendCheck(account, net, amount) : { spendable: false, reason: 'connect_wallet' }
      const reason = !issuerExists ? 'issuer_missing' : !route ? 'no_path' : amountUnits(floorAmount) === 0n ? 'zero_floor' : !check.receivable ? check.reason : !spending.spendable ? spending.reason : null
      return json(res, 200, { network: net.key, amount, destinationAsset, issuerExists, floorAmount, ceiling,
        quoteAmount: route?.amount || null, path: route?.path || null, receivable: check.receivable, spendable: spending.spendable, reason,
        eligible: reason === null,
        xlm: destinationAsset.issuer ? null : route?.amount || null,
        priceUsdcPerXlm: !destinationAsset.issuer && route ? (Number(amount) / Number(route.amount)).toFixed(7) : null }, origin)
    }

    if (req.method === 'GET' && p === '/api/account') {
      const net = netFrom(q)
      const address = q.get('address') || ''
      if (!StrKey.isValidEd25519PublicKey(address)) throw new PlanError('bad address')
      const acct = await loadAccountOrNull(net, address)
      if (!acct) return json(res, 200, { exists: false }, origin)
      return json(res, 200, { exists: true, ...balances(acct, net) }, origin)
    }

    // helper transactions the user signs and submits themselves (fees paid by the user)
    if (req.method === 'GET' && p === '/api/helper/trustline') {
      const net = netFrom(q)
      const address = q.get('address') || ''
      if (!StrKey.isValidEd25519PublicKey(address)) throw new PlanError('bad address')
      const acct = await horizon(net).loadAccount(address)
      const tx = new TransactionBuilder(acct, { fee: String(net.baseFee * 10), networkPassphrase: net.passphrase })
        .addOperation(Operation.changeTrust({ asset: usdcAsset(net) }))
        .setTimeout(300).build()
      return json(res, 200, { xdr: tx.toXDR(), networkPassphrase: net.passphrase }, origin)
    }
    if (req.method === 'GET' && p === '/api/helper/test-usdc') {
      const net = netFrom(q)
      if (net.key !== 'testnet') throw new PlanError('testnet only')
      const address = q.get('address') || ''
      if (!StrKey.isValidEd25519PublicKey(address)) throw new PlanError('bad address')
      const acct = await horizon(net).loadAccount(address)
      if (!balances(acct, net).usdcTrustline) throw new PlanError('set up the test USDC trustline first')
      const quotedXlm = await quoteStrictReceive(net, '100')
      if (!quotedXlm) throw new PlanError('no direct testnet XLM/USDC liquidity right now', 503)
      const sendMax = testUsdcSendMax(acct, quotedXlm, net.baseFee * 10)
      const tx = new TransactionBuilder(acct, { fee: String(net.baseFee * 10), networkPassphrase: net.passphrase })
        .addOperation(Operation.pathPaymentStrictReceive({
          sendAsset: Asset.native(), sendMax, destination: address, destAsset: usdcAsset(net), destAmount: '100', path: [],
        }))
        .setTimeout(300).build()
      return json(res, 200, { xdr: tx.toXDR(), networkPassphrase: net.passphrase, note: `buys 100 test USDC on the testnet DEX; current quote ${quotedXlm} XLM, maximum ${sendMax} XLM` }, origin)
    }
    if (req.method === 'POST' && p === '/api/helper/submit') {
      const body = await readJson(req)
      const net = netFrom(new URLSearchParams({ network: body.network || '' }))
      if (typeof body.xdr !== 'string' || body.xdr.length > 20000) throw new PlanError('bad xdr')
      let helperTx
      try { helperTx = new Transaction(body.xdr, net.passphrase) } catch { throw new PlanError('bad xdr') }
      const allowed = new Set(['changeTrust', 'pathPaymentStrictReceive'])
      if (helperTx.operations.length < 1 || helperTx.operations.length > 2 || !helperTx.operations.every((o) => allowed.has(o.type) && !o.source))
        throw new PlanError('this relay only submits the trustline and test-USDC helper transactions')
      try {
        const r = await submitXdr(net, body.xdr)
        return json(res, 200, { hash: r.hash, ledger: r.ledger }, origin)
      } catch (err) {
        const rc = resultCodes(err)
        return json(res, 400, { error: 'submit failed', tx: rc.tx, ops: rc.ops }, origin)
      }
    }

    if (req.method === 'POST' && p === '/api/telegram') {
      if (!telegram) throw new PlanError('Telegram unavailable', 503)
      return json(res, 200, await telegram.handle(await readJson(req, 4096)), origin)
    }

    if (req.method === 'GET' && (p === '/api/plans' || p === '/api/portfolio')) {
      const net = netFrom(q)
      const user = q.get('user') || ''
      if (!StrKey.isValidEd25519PublicKey(user)) throw new PlanError('bad address')
      if (p === '/api/portfolio') return json(res, 200, await portfolio(db, net, user), origin)
      const limit = Number(q.get('limit') || 20), offset = Number(q.get('offset') || 0)
      if (!Number.isInteger(limit) || limit < 1 || limit > 50 || !Number.isSafeInteger(offset) || offset < 0) throw new PlanError('invalid pagination')
      return json(res, 200, listPlans(db, user, net.key, { limit, offset }), origin)
    }

    if (req.method === 'POST' && p === '/api/plans') {
      const body = await readJson(req)
      const net = netFrom(new URLSearchParams({ network: body.network || '' }))
      if (net.key === 'mainnet' && mainnetDraftInFlight)
        throw new PlanError('mainnet draft creation is still in progress; retry shortly', 429)
      const trackingId = /^[a-f0-9]{32}$/.test(body.draftId || '') ? body.draftId : null
      if (net.key === 'mainnet') mainnetDraftInFlight = true
      if (trackingId) inFlightDrafts.add(trackingId)
      try {
        const draft = await createDraft(db, body, undefined, () => {
          const busy = draftBudget(ip)
          if (busy) throw new PlanError(busy, 429)
        })
        return json(res, 201, draft, origin)
      } finally {
        if (trackingId) inFlightDrafts.delete(trackingId)
        if (net.key === 'mainnet') mainnetDraftInFlight = false
      }
    }

    const m = p.match(/^\/api\/plans\/([a-f0-9]{32})(?:\/(finalize|authorize|export|cancel))?$/)
    if (m) {
      const [, id, action] = m
      if (req.method === 'GET' && !action) {
        const plan = publicPlan(db, id)
        if (!plan && inFlightDrafts.has(id)) return json(res, 202, { status: 'building' }, origin)
        if (!plan) throw new PlanError('plan not found', 404)
        return json(res, 200, plan, origin)
      }
      if (req.method === 'POST' && action === 'export') {
        const body = await readJson(req)
        const ex = exportPlan(db, id, body.token)
        if (!ex) throw new PlanError('plan not found', 404)
        return json(res, 200, ex, origin)
      }
      if (req.method === 'POST' && action === 'finalize') {
        const body = await readJson(req, 1024 * 1024)
        return json(res, 200, finalize(db, id, body.signed), origin)
      }
      if (req.method === 'POST' && action === 'authorize') {
        const body = await readJson(req, 1024 * 1024)
        return json(res, 200, await authorizeSingle(db, id, body.signedXdr), origin)
      }
      if (req.method === 'POST' && action === 'cancel') {
        const body = await readJson(req)
        const before = publicPlan(db, id)
        if (before?.status === 'authorizing') await recoverAuthorization(db, id, { submit: false })
        const plan = cancelPlan(db, id, body.token, { isSubmitting, unsignedOnly: body.unsignedOnly === true })
        if (plan.status === 'cleanup') await abandonDraft(db, id)
        return json(res, 200, publicPlan(db, id), origin)
      }
    }

    throw new PlanError('not found', 404)
  }

  async function serveStatic(res, pathname) {
    let file = normalize(pathname === '/' ? '/index.html' : pathname).replace(/^(\.\.[/\\])+/, '')
    // only the public site: top-level pages/assets and vendor/, never dotfiles, src/, scripts/, tests/, db files
    if (!/^\/vendor\/[a-z0-9-]+\.woff2$/.test(file) && !/^\/(vendor\/)?[A-Za-z0-9_][A-Za-z0-9_.-]*\.(html|css|js|svg|png|md)$/.test(file)) { res.writeHead(404); return res.end('not found') }
    const full = join(webRoot, file)
    if (!full.startsWith(webRoot)) { res.writeHead(403); return res.end() }
    try {
      const st = await stat(full)
      if (!st.isFile()) throw new Error('nf')
      const body = await readFile(full)
      res.writeHead(200, { 'content-type': MIME[extname(full)] || 'application/octet-stream', 'x-content-type-options': 'nosniff' })
      res.end(body)
    } catch {
      res.writeHead(404); res.end('not found')
    }
  }

  return http.createServer((req, res) => { handle(req, res).catch((e) => { console.error(e); try { res.writeHead(500); res.end() } catch {} }) })
}
