import { createHash, randomBytes } from 'node:crypto'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { NETWORKS } from './config.js'
import { loadAccountOrNull } from './horizon.js'
import { PlanError, publicPlan } from './plan.js'

const digest = value => createHash('sha256').update(value).digest('hex')
const nonce = () => randomBytes(18).toString('base64url')
const denied = () => { throw new PlanError('Invalid or expired Telegram verification', 403) }

// Never forward raw server errors, envelopes, control tokens or free-form notes.
function reason(tx) {
  const note = tx.note || ''
  if (/user has .* USDC|underfunded/.test(note)) return 'insufficient available USDC'
  if (/ceiling|under_destmin/.test(note)) return 'price limit'
  if (/liquidity|too_few_offers/.test(note)) return 'no liquidity'
  if (/selected asset|trust/.test(note)) return 'receiving conditions'
  if (/user account missing/.test(note)) return 'wallet unavailable'
  if (tx.status === 'superseded') return 'a later purchase ran'
  if (tx.status === 'failed') return /^op_[a-z_]{1,60}$/.test(tx.resultCode) ? tx.resultCode : 'operation failed'
  return 'purchase window closed'
}

function events(plan) {
  const result = new Map()
  const prefix = 'Damla TESTNET · ' + plan.id.slice(0, 8)
  for (const tx of plan.txs) {
    if (tx.kind !== 'buy') continue
    const id = plan.id + '/' + tx.idx
    const label = prefix + ' #' + tx.idx
    if (tx.status === 'success') {
      const amounts = plan.basket
        ? plan.basket.map((leg, i) => [tx.receipts?.[i], leg.destinationAsset])
        : [[tx.receivedAmount, plan.destinationAsset]]
      const receipt = amounts.map(([value, asset]) => (value || 'amount unavailable') + ' ' + asset.code + (asset.issuer ? ' (' + asset.issuer + ')' : '')).join('\n')
      const hash = /outer hash ([a-f0-9]{64})\b/.exec(tx.note || '')?.[1] || tx.hash
      result.set(id, label + ' completed\n' + receipt + '\nhttps://stellar.expert/explorer/testnet/tx/' + hash)
    } else if (['expired', 'superseded', 'failed'].includes(tx.status)) {
      result.set(id, label + (tx.status === 'failed' ? ' failed — ' : ' skipped — ') + reason(tx))
    } else if (tx.status === 'pending' && /^waiting: user has .* USDC/.test(tx.note) && plan.status === 'active') {
      result.set(id + '/funds', label + ' waiting — insufficient available USDC. Check your balance and trustline.')
    }
  }
  if (['completed', 'done'].includes(plan.status)) result.set(plan.id + '/end', prefix + ' · Plan completed.')
  return result
}

// Single API process, one dedicated bot. No notification I/O in the purchase worker.
export function createTelegram(db, {
  token = process.env.DAMLA_TELEGRAM_TOKEN, bot = process.env.DAMLA_TELEGRAM_BOT,
  now = () => Math.floor(Date.now() / 1000), loadAccount = loadAccountOrNull,
  transport = async (method, body) => {
    const response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(6500), redirect: 'error',
    })
    return response.json()
  },
} = {}) {
  if (!token || !/^[a-z0-9_]{2,29}bot$/i.test(bot || '')) {
    return { start() {}, stop() {}, async handle() { throw new PlanError('Telegram unavailable', 503) } }
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS tg_links(wallet TEXT PRIMARY KEY, chat TEXT UNIQUE NOT NULL);
    CREATE TABLE IF NOT EXISTS tg_receipts(
      wallet TEXT PRIMARY KEY REFERENCES tg_links(wallet) ON DELETE CASCADE,
      digest TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tg_outbox(
      wallet TEXT REFERENCES tg_links(wallet) ON DELETE CASCADE,
      event TEXT NOT NULL, attempts INTEGER DEFAULT 0, due INTEGER,
      PRIMARY KEY(wallet,event)
    );
    CREATE INDEX IF NOT EXISTS tg_due ON tg_outbox(due);
    CREATE TABLE IF NOT EXISTS tg_cursor(id INTEGER PRIMARY KEY, offset INTEGER NOT NULL);
    INSERT OR IGNORE INTO tg_cursor VALUES(1,0);
  `)
  const codes = new Map(), challenges = new Map()
  const remove = db.prepare('DELETE FROM tg_links WHERE wallet=?')
  const enqueue = db.prepare('INSERT OR IGNORE INTO tg_outbox(wallet,event,due) VALUES(?,?,?)')
  const current = db.prepare('SELECT * FROM tg_links WHERE wallet=?')
  // Only rescan plans with new outcomes. Do not read signed XDRs on idle ticks.
  const plans = db.prepare(`
    SELECT p.id FROM plans p WHERE p.user=? AND p.network='testnet' AND p.finalized_at IS NOT NULL
    AND ((p.status IN ('completed','done') AND NOT EXISTS (
      SELECT 1 FROM tg_outbox WHERE wallet=p.user AND event=p.id||'/end'
    )) OR EXISTS (
      SELECT 1 FROM txs t WHERE t.plan_id=p.id AND t.kind='buy'
      AND (t.status IN ('success','expired','superseded','failed')
        OR (p.status='active' AND t.status='pending' AND t.note LIKE 'waiting: user has % USDC%'))
      AND NOT EXISTS (SELECT 1 FROM tg_outbox WHERE wallet=p.user
        AND event=p.id||'/'||t.idx||CASE WHEN t.status='pending' THEN '/funds' ELSE '' END)
    ))
  `)
  function scan(wallet, baseline = false) {
    for (const { id } of plans.all(wallet)) {
      for (const key of events(publicPlan(db, id)).keys()) enqueue.run(wallet, key, baseline ? null : now())
    }
  }
  function prune() {
    for (const cache of [codes, challenges]) for (const [id, item] of cache) if (item.expires <= now()) cache.delete(id)
  }
  async function handle(body) {
    prune()
    if (body?.network !== 'testnet') denied()
    if (body.action === 'config') return { bot }
    const { action, user, choice, code, signature, challenge } = body
    if (typeof user !== 'string' || !StrKey.isValidEd25519PublicKey(user)) denied()
    if (action === 'status') {
      const receipt = db.prepare('SELECT digest FROM tg_receipts WHERE wallet=?').get(user)
      return { enabled: !!receipt && typeof body.receipt === 'string' && digest(body.receipt) === receipt.digest }
    }
    if (action === 'begin') {
      if (codes.size >= 2048) throw new PlanError('Try again later', 429)
      const start = nonce(), secret = nonce()
      codes.set(secret, { user, start, expires: now() + 300 })
      return { start, secret }
    }
    if (action === 'wait') {
      const pair = codes.get(code)
      if (!pair || pair.user !== user) denied()
      return { ready: !!pair.chat }
    }
    if (action === 'challenge') {
      if (!['enable', 'disable'].includes(choice)) denied()
      if (challenges.size >= 2048) throw new PlanError('Try again later', 429)
      const pair = choice === 'enable' ? codes.get(code) : null
      if (choice === 'enable' && (!pair?.chat || pair.user !== user)) denied()
      const id = nonce(), expires = now() + 180
      const message = ['damla.website', 'Stellar testnet', user, choice + ' Telegram notifications', pair?.reference || '-', id, expires].join('\n')
      challenges.set(id, { user, expires, message, pair, code })
      return { challenge: id, expires, reference: pair?.reference || '-', message }
    }
    const item = challenges.get(challenge)
    if (action !== 'verify' || !item || item.verifying || user !== item.user || typeof signature !== 'string') denied()
    const bytes = Buffer.from(signature, 'base64')
    if (bytes.length !== 64 || !Keypair.fromPublicKey(user).verifyMessage(item.message, bytes)) denied()
    item.verifying = true
    const account = await loadAccount(NETWORKS.testnet, user)
    const master = account?.signers?.find(s => s.key === user)
    if (!master || !(Number(master.weight) >= Math.max(1, Number(account.thresholds?.high_threshold)))) denied()
    prune()
    if (challenges.get(challenge) !== item || item.expires <= now() || (item.pair && codes.get(item.code) !== item.pair)) denied()
    // Invalidate sibling requests, including proofs waiting on Horizon.
    for (const [id, pending] of challenges) if (pending.user === user) challenges.delete(id)
    if (!item.pair) {
      for (const [key, row] of codes) if (row.user === user) codes.delete(key)
      remove.run(user)
      return { enabled: false }
    }
    const chat = item.pair.chat
    const existing = db.prepare('SELECT wallet FROM tg_links WHERE chat=?').get(chat)
    if (existing && existing.wallet !== user) denied()
    const receipt = nonce()
    for (const [key, row] of codes) if (row.user === user || row.chat === chat) codes.delete(key)
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('DELETE FROM tg_links WHERE wallet=? OR chat=?').run(user, chat)
      db.prepare('INSERT INTO tg_links VALUES(?,?)').run(user, chat)
      db.prepare('INSERT INTO tg_receipts VALUES(?,?)').run(user, digest(receipt))
      scan(user, true) // never send past purchases to a newly linked chat
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    return { enabled: true, receipt }
  }

  const send = (chat, text) => transport('sendMessage', { chat_id: chat, text, link_preview_options: { is_disabled: true } })
  async function poll() {
    const { offset } = db.prepare('SELECT offset FROM tg_cursor WHERE id=1').get()
    const updates = await transport('getUpdates', { offset, limit: 10, timeout: 0, allowed_updates: ['message'] })
    if (!updates?.ok) return
    for (const update of updates.result) {
      db.prepare('UPDATE tg_cursor SET offset=? WHERE id=1').run(update.update_id + 1)
      const msg = update.message
      if (msg?.chat?.type !== 'private' || !Number.isSafeInteger(msg.from?.id) || msg.from.id !== msg.chat.id || msg.from.is_bot) continue
      if (!Number.isSafeInteger(msg.date) || (msg.text !== '/stop' && msg.date < now() - 300) || typeof msg.text !== 'string') continue
      const chat = String(msg.chat.id)
      if (msg.text === '/stop') {
        for (const [key, row] of codes) if (row.chat === chat) codes.delete(key)
        db.prepare('DELETE FROM tg_links WHERE chat=?').run(chat)
        await send(chat, 'Damla testnet alerts disabled.')
      } else if (['/plans', '/start', '/help'].includes(msg.text)) {
        await send(chat, 'Open My Plans and select Connect Telegram. Use only a link you generated yourself. Send /stop to disconnect.\nhttps://damla.website/plans.html')
      } else {
        const start = /^\/start ([A-Za-z0-9_-]{24})$/.exec(msg.text)?.[1]
        if (!start) continue
        prune()
        const pair = [...codes.values()].find(row => row.start === start)
        if (!pair) {
          await send(chat, 'Link invalid or already used. Restart from My Plans on damla.website.')
          continue
        }
        delete pair.start
        const old = db.prepare('SELECT wallet FROM tg_links WHERE chat=?').get(chat)
        if (old && old.wallet !== pair.user) {
          await send(chat, 'Already linked to another wallet. Send /stop before starting again.')
          continue
        }
        for (const [key, row] of codes) if (row.chat === chat) codes.delete(key)
        // A forwarded start link must never disclose the recipient's Telegram ID to its creator.
        pair.reference = randomBytes(5).toString('hex').toUpperCase()
        const result = await send(chat, 'Damla TESTNET · ' + pair.reference + '\nWallet ' + pair.user.slice(0,6) + '…' + pair.user.slice(-6) + '\nReturn to your Damla tab and compare this reference in Freighter. If you did not request this, send /stop.')
        if (result?.ok) pair.chat = chat
      }
    }
  }

  async function deliver() {
    for (const { wallet } of db.prepare('SELECT wallet FROM tg_links').all()) scan(wallet)
    for (let i = 0; i < 10; i++) {
      const job = db.prepare('SELECT rowid,* FROM tg_outbox WHERE due<=? ORDER BY due,rowid LIMIT 1').get(now())
      if (!job) break
      const { wallet, event, attempts } = job
      const { chat } = current.get(wallet)
      const plan = publicPlan(db, event.split('/')[0])
      const message = plan && plan.user === wallet && plan.network === 'testnet' && events(plan).get(event)
      const update = db.prepare('UPDATE tg_outbox SET due=?, attempts=? WHERE rowid=? AND wallet=? AND event=?')
      const save = due => update.run(due, attempts + 1, job.rowid, wallet, event)
      save(message && attempts < 7 ? now() + Math.min(3600, 15 * 2 ** attempts) : null)
      if (!message) continue
      const result = await send(chat, message)
      if (current.get(wallet)?.chat !== chat) continue
      if (result?.ok || [400,403].includes(result?.error_code)) save(null)
      else if (result?.error_code === 429) {
        if (attempts < 7) save(now() + Math.max(15, Number(result.parameters?.retry_after) || 60))
        break
      }
    }
  }
  let timer, running = false, busy = false
  async function tick() {
    if (busy) return
    busy = true
    prune()
    try {
      try { await poll() } catch { console.warn('Telegram polling unavailable') }
      try { await deliver() } catch { console.warn('Telegram delivery unavailable') }
    } finally { busy = false }
  }
  async function loop() { await tick(); if (running) timer = setTimeout(loop, 5000) }
  return { handle, tick, start() { if (!running) { running = true; void loop() } }, stop() { running = false; clearTimeout(timer) } }
}
