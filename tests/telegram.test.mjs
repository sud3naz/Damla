import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Keypair } from '@stellar/stellar-sdk'
import { openDb } from '../src/db.js'
import { createTelegram } from '../src/telegram.js'

const network = 'testnet'
function fixture(t) {
  const db = openDb(':memory:')
  t.after(() => db.close())
  const key = Keypair.random(), user = key.publicKey()
  const messages = [], updates = [], outcomes = []
  let time = 1777000000, weight = 1
  const config = {
    bot: 'DamlaTestBot', token: 'dummy', now: () => time,
    loadAccount: async () => ({ signers: [{ key: user, weight }], thresholds: { high_threshold: 1 } }),
    transport: async (method, body) => {
      if (method === 'getUpdates') return { ok: true, result: updates.splice(0) }
      messages.push(body)
      return outcomes.shift() || { ok: true }
    }
  }
  const tg = createTelegram(db, config)
  function command(text, type = 'private') {
    updates.push({ update_id: 42, message: { date: time, chat: { id: 457, type }, from: { id: 457 }, text } })
  }
  async function pair() {
    const {start, secret} = await tg.handle({ network, user, action: 'begin' })
    command('/start ' + start)
    await tg.tick()
    assert.match(messages.pop().text, /Freighter/)
    return secret
  }
  const challenge = (code, choice = 'enable') => tg.handle({ network, user, action: 'challenge', code, choice })
  function verify(c, signer = key) {
    const hash = createHash('sha256').update('Stellar Signed Message:\n' + c.message).digest()
    return tg.handle({ network, user, action: 'verify', challenge: c.challenge, signature: Buffer.from(signer.sign(hash)).toString('base64') })
  }
  function plan(id, net = network, status = 'pending') {
    db.prepare(`INSERT INTO plans(id,network,user,channel,cancel_hash,amount,period,period_seconds,count,ceiling,quote_xlm,start_seq,t0,status,created_at,finalized_at,basket)
       VALUES(?,?,?,'channel','HIDDEN','4','1 day',86400,2,25,'1','1',1,'active',1,1,?)`)
      .run(id, net, user, JSON.stringify([{ destinationAsset: {code:'XLM'} },{ destinationAsset: {code:'DMLA', issuer:'issuer'} }]))
    db.prepare(`INSERT INTO txs(plan_id,idx,kind,hash,seq,min_time,max_time,min_seq_age,xdr,status,receipts)
        VALUES(?,1,'buy',?,'2',1,2,0,'SECRET',?,'["1.7","2.1"]')`).run(id, 'a'.repeat(64), status)
  }
  const sign = message => Buffer.from(key.signMessage(message)).toString('base64')
  return { sign, tg, db, plan, config, user, messages, outcomes, command, pair, challenge, verify, advance: s => { time += s }, revoke: () => { weight = 0 } }
}

test('Telegram stays off without credentials and rejects mainnet, groups, invalid proofs and replays', async t => {
  const f = fixture(t)
  await assert.rejects(createTelegram(f.db,{ token:'' }).handle({}), /unavailable/)
  await assert.rejects(f.tg.handle({network:'mainnet',action:'config'}), /verification/)
  f.command('/start','group')
  await f.tg.tick()
  assert.equal(f.messages.length,0)
  const code = await f.pair()
  const c = await f.challenge(code)
  await assert.rejects(f.verify(c, Keypair.random()), /verification/)
  await assert.rejects(f.verify({...c,message:c.message.replace('enable','disable')}), /verification/)
  assert.equal((await f.verify(c)).enabled,true)
  await assert.rejects(f.verify(c), /verification/)
  await assert.rejects(f.challenge(code), /verification/)
  assert.equal((await f.verify(await f.challenge('', 'disable'))).enabled,false)
  assert.equal(f.db.prepare('SELECT * FROM tg_links').get(),undefined)
})

test('Telegram rejects expired codes, expired proofs, revoked keys and /stop during pairing', async t => {
  const f = fixture(t), code = await f.pair(), c = await f.challenge(code)
  f.advance(181)
  await assert.rejects(f.verify(c), /verification/)
  f.advance(120)
  await assert.rejects(f.challenge(code), /verification/)
  const next = await f.challenge(await f.pair())
  f.command('/stop')
  await f.tg.tick()
  await assert.rejects(f.verify(next), /verification/)
  f.revoke()
  await assert.rejects(f.verify(await f.challenge(await f.pair())), /verification/)
})

test('Telegram delivers only new testnet outcomes and persists retry and duplicate suppression across restarts', async t => {
  const f = fixture(t)
  f.plan('old', network, 'success')
  await f.verify(await f.challenge(await f.pair()))
  f.plan('main','mainnet','success')
  f.plan('current',network,'success')
  f.outcomes.push({ok:false,error_code:429,parameters:{retry_after:60}})
  await f.tg.tick()
  assert.equal(f.messages.length,1)
  assert.match(f.messages[0].text,/1.7 XLM\n2.1 DMLA/)
  assert.match(f.messages[0].text,/stellar.expert\/explorer\/testnet\/tx\/a{64}/)
  assert.doesNotMatch(f.messages[0].text,/SECRET|HIDDEN/)
  const next = createTelegram(f.db, f.config)
  await next.tick()
  assert.equal(f.messages.length,1)
  f.advance(60)
  await next.tick()
  await next.tick()
  assert.equal(f.messages.length,2)
  assert.deepEqual(f.messages[0],f.messages[1])
  f.plan('waiting')
  f.db.exec("UPDATE txs SET note='waiting: user has 0 USDC, needs 4 SECRET' WHERE plan_id='waiting'")
  await next.tick()
  assert.match(f.messages[2].text,/insufficient/)
  f.db.exec("UPDATE txs SET status='expired' WHERE plan_id='waiting'")
  f.db.exec("UPDATE plans SET status='completed' WHERE id='waiting'")
  await next.tick()
  assert.match(f.messages[3].text,/skipped.*insufficient/)
  assert.doesNotMatch(f.messages[3].text,/SECRET/)
  assert.match(f.messages[4].text,/Plan completed/)
  f.command('/stop')
  await next.tick()
  f.plan('after',network,'success')
  await next.tick()
  assert.equal(f.messages.length,6)
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM tg_outbox').get().n,0)
})

test('a signed opt-out invalidates outstanding link prompts for this wallet',async t=>{
  const f = fixture(t)
  const old = await f.challenge(await f.pair())
  await f.verify(await f.challenge('', 'disable'))
  await assert.rejects(f.verify(old), /verification/)
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM tg_links').get().n,0)
})

test('simultaneous verifications consume a Telegram pairing code only once', async t => {
  const f = fixture(t)
  const code = await f.pair()
  const first = await f.challenge(code)
  const sibling = await f.challenge(code)
  const results = await Promise.allSettled([f.verify(first), f.verify(first), f.verify(sibling)])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM tg_links').get().n, 1)
  await assert.rejects(f.challenge(code), /verification/)
})

test('Telegram UI checks intent before asking the wallet and connects through the real handler', async t => {
  const { readFileSync } = await import('node:fs')
  const { runInNewContext } = await import('node:vm')
  const f = fixture(t)
  const nodes = []
  function element(tag) {
    const el = { tag, append() {}, replaceChildren() {}, setAttribute() {}, removeAttribute() {} }
    nodes.push(el)
    return el
  }
  const document = { getElementById: () => element('root'), createElement: element, addEventListener() {} }
  let altered = true, signatures = 0
  const wallet = {
    address: f.user, network, apiBase: '', refresh: async () => f.user, passphrase: () => 'testnet',
    api: { async signMessage(message) {
      signatures++
      return { signedMessage: f.sign(message), signerAddress: f.user }
    } }
  }
  async function fetch(url, options) {
    assert.equal(url, '/api/telegram')
    const body = JSON.parse(options.body)
    if (body.action === 'wait') {
      const url = new URL(opened)
      assert.equal(url.origin + url.pathname, 'https://t.me/DamlaTestBot')
      assert.ok(!opened.includes(body.code) && !opened.includes(f.user))
      f.command('/start ' + url.searchParams.get('start'))
      await f.tg.tick()
    }
    const result = await f.tg.handle(body)
    if (altered && result.message) result.message += ' altered'
    return { ok: true, json: async () => result }
  }
  let opened
  const window = { open: () => ({ location: { replace(url) { opened = url } } }), damlaWallet: wallet, damlaI18n: { language: 'en' } }
  runInNewContext(readFileSync(new URL('../telegram.js', import.meta.url), 'utf8'), { document, window, fetch, AbortSignal, clearTimeout, setTimeout })
  await new Promise(resolve => setImmediate(resolve))
  const enable = nodes.find(el => el.textContent === 'Connect Telegram')
  assert.ok(!nodes.some(el => el.tag === 'input'))
  await enable.onclick()
  assert.equal(signatures, 0)
  altered = false
  await enable.onclick()
  assert.equal(signatures, 1)
  assert.equal(f.db.prepare('SELECT wallet FROM tg_links').get().wallet, f.user)
  assert.ok(nodes.some(el => el.textContent === 'Connected'))
  await nodes.find(el => el.textContent === 'Disconnect Telegram').onclick()
  assert.equal(f.db.prepare('SELECT wallet FROM tg_links').get(), undefined)
})

test('deep link and browser secret are separate, single use, wallet-bound and time limited', async t => {
  const f = fixture(t)
  const call = (action, body = {}) => f.tg.handle({ network, user: f.user, action, ...body })
  const {start, secret} = await call('begin')
  assert.notEqual(start, secret)
  assert.deepEqual(await call('wait', {code:secret}), {ready:false})
  await assert.rejects(f.challenge(secret), /verification/)
  f.command('/start ' + start, 'group')
  await f.tg.tick()
  assert.equal(f.messages.length, 0)
  f.command('/start ' + start)
  await f.tg.tick()
  assert.equal((await call('wait', {code:secret})).ready, true)
  await assert.rejects(call('wait',{code:start}), /verification/)
  await assert.rejects(call('wait',{code:secret,user:Keypair.random().publicKey()}), /verification/)
  f.command('/start ' + start)
  await f.tg.tick()
  assert.match(f.messages.at(-1).text,/already used/)
  const { receipt } = await f.verify(await f.challenge(secret))
  await assert.rejects(call('wait', {code:secret}), /verification/)
  assert.deepEqual(await call('status', {receipt}), {enabled:true})
  assert.deepEqual(await call('status', {receipt:start}), {enabled:false})
  f.command('/stop')
  await f.tg.tick()
  assert.deepEqual(await call('status', {receipt}), {enabled:false})
  const stale = await call('begin')
  f.advance(301)
  f.command('/start ' + stale.start)
  await f.tg.tick()
  await assert.rejects(f.challenge(stale.secret), /verification/)
})

test('the bot and signature share a pairing reference without disclosing the Telegram ID', async t => {
  const f = fixture(t)
  const { start, secret } = await f.tg.handle({ network, user: f.user, action: 'begin' })
  f.command('/start ' + start)
  await f.tg.tick()
  const c = await f.challenge(secret)
  assert.match(c.reference, /^[A-F0-9]{10}$/)
  assert.ok(f.messages.at(-1).text.includes(c.reference))
  assert.ok(c.message.split('\n').includes(c.reference))
  assert.ok(!c.message.split('\n').includes('457'))
  assert.equal(c.chat, undefined)
})

test('the post-plan prompt is optional and only appears for the matching testnet wallet', async t => {
  const { readFileSync } = await import('node:fs')
  const { runInNewContext } = await import('node:vm')
  const f = fixture(t)
  const handlers = {}, nodes = []
  const root = { dataset: {plan:'yes'}, append() {}, replaceChildren() { nodes.length = 0 } }
  const document = {
    getElementById: () => root,
    createElement(tag) {
      const el = { tag, append() {}, setAttribute() {}, removeAttribute() {} }
      nodes.push(el)
      return el
    },
    addEventListener(name, fn) { handlers[name] = fn }
  }
  const wallet = { address: f.user, network, apiBase: '' }
  const window = { damlaWallet: wallet, damlaI18n: {language:'tr'} }
  const fetch = async (_, options) => ({ ok:true, json: () => f.tg.handle(JSON.parse(options.body)) })
  runInNewContext(readFileSync(new URL('../telegram.js', import.meta.url), 'utf8'), { document, window, fetch, AbortSignal, clearTimeout, setTimeout })
  handlers['damla:plan-owner']({detail:Keypair.random().publicKey()})
  assert.equal(nodes.length, 0)
  handlers['damla:plan-owner']({detail:f.user})
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(nodes.some(el => el.textContent === 'Telegram’a bağlan'))
  nodes.find(el => el.textContent === 'Daha sonra').onclick()
  await handlers['damla:language']()
  assert.equal(nodes.length, 0)
})

test('a delayed stop still clears the subscription before queued notifications run', async t => {
  const f = fixture(t)
  await f.verify(await f.challenge(await f.pair()))
  f.command('/stop')
  f.advance(600)
  f.plan('delayed', network, 'success')
  await f.tg.tick()
  assert.equal(f.messages.length, 1)
  assert.match(f.messages[0].text, /disabled/)
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM tg_links').get().n, 0)
})
