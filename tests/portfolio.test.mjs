import test from 'node:test'
import assert from 'node:assert/strict'
import {Keypair} from '@stellar/stellar-sdk'
import {openDb} from '../src/db.js'
import {NETWORKS} from '../src/config.js'
import {portfolio, marketValue} from '../src/portfolio.js'
import {createServer} from '../src/server.js'

const net = NETWORKS.testnet
const wallet = Keypair.random().publicKey()
const target = {code:'DMLA',issuer:Keypair.random().publicKey()}
function fixture(t) {
  const db = openDb(':memory:')
  t.after(()=>db.close())
  const legs = [{destinationAsset:{code:'XLM',issuer:null},amount:'1.0000001'},{destinationAsset:target,amount:'2'}]
  const plan = db.prepare(`INSERT INTO plans (id,network,user,channel,cancel_hash,amount,period,period_seconds,count,ceiling,quote_xlm,start_seq,t0,status,created_at,finalized_at,basket)
    VALUES (?,?,?,'channel','hash',?,'1 minutes',60,4,25,'2','1000',100,'done',10,?,?)`)
  const buy = db.prepare(`INSERT INTO txs(plan_id,idx,kind,hash,seq,min_time,max_time,min_seq_age,xdr,status,received_xlm,receipts)
    VALUES(?,?,'buy','hash','1',1,2,0,'private',?,?,?)`)
  plan.run('one','testnet',wallet,'3.0000001',100,JSON.stringify(legs))
  for (const [i,status] of ['success','expired','failed','cancelled'].entries()) buy.run('one',i,status,null,'["2","4"]')
  for (const [i,user,network,finalized] of [[2,wallet,'testnet',100],[3,'other','testnet',100],[4,wallet,'mainnet',100],[5,wallet,'testnet',null]]) {
    plan.run(String(i),network,user,'2',finalized,null)
    buy.run(String(i),1,'success','1',null)
  }
  return db
}
test('basket and legacy acquisitions combine across finalized plans for one wallet and one network',async t=>{
  const db=fixture(t)
  const report=await portfolio(db,net,wallet,async (_,asset,n)=>({value:n*2n,at:123}))
  assert.equal(report.cost,'5.0000001')
  assert.equal(report.value,'14.0000000')
  assert.equal(report.profit,'8.9999999')
  const xlm=report.assets.find(a=>!a.asset.issuer)
  assert.equal(xlm.average,'1.0000000')
  assert.equal(xlm.costPercent,60)
  assert.equal(xlm.quantity,'3.0000000')
  assert.equal(xlm.asOf,123)
  assert.equal(report.assets.find(a=>a.asset.issuer).average,'0.5000000')
})
test('missing prices suppress portfolio totals and do not erase confirmed cost or negative P/L',async t=>{
  const db=fixture(t)
  const report=await portfolio(db,net,wallet,async (_,a)=>a.issuer ? null : {value:20000000n,at:1})
  assert.equal(report.value,null)
  assert.equal(report.profit,null)
  assert.equal(report.assets.find(a=>!a.asset.issuer).profit,'-1.0000001')
  db.exec("UPDATE txs SET receipts=NULL WHERE plan_id='one'")
  const missing=await portfolio(db,net,wallet,()=>assert.fail('no fabricated receipt'))
  assert.equal(missing.cost,'5.0000001')
  assert.ok(missing.assets.every(a=>a.quantity===null && a.average===null))
})
test('reverse quote rejects the wrong issuer and amount, then picks highest eligible offer',async t=>{
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url.searchParams.get('source_asset_issuer'),target.issuer)
    assert.equal(url.searchParams.get('destination_assets'),'USDC:'+net.usdc.issuer)
    const row={source_asset_code:target.code,source_asset_type:'credit_alphanum4',source_asset_issuer:target.issuer,
      source_amount:'4',destination_asset_code:'USDC',destination_asset_issuer:net.usdc.issuer,destination_amount:'2'}
    return Response.json({_embedded:{records:[row,{...row,destination_amount:'3'},{...row,destination_amount:'9',destination_asset_issuer:'wrong'},{...row,source_amount:'7',destination_amount:'5'}]}})
  })
  assert.equal((await marketValue(net,target,40000000n)).value,30000000n)
})
test('portfolio endpoint validates the wallet and Telegram is unavailable without configuration', async t=>{
  const db=fixture(t)
  const server=createServer(db)
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const base='http://127.0.0.1:'+server.address().port+'/api/'
  assert.equal((await fetch(base+'portfolio?network=testnet&user=x')).status,400)
  const response=await fetch(base+'portfolio?network=testnet&user='+Keypair.random().publicKey())
  assert.deepEqual((await response.json()).assets,[])
  assert.equal((await fetch(base+'telegram',{method:'POST',body:'{}'})).status,503)
})

test('portfolio UI drops late data after reconnect and distinguishes missing quotes in every locale', async t => {
  const { readFileSync } = await import('node:fs')
  const { runInNewContext } = await import('node:vm')
  const handlers = {}, requests = []
  const nodes = []
  const root = { replaceChildren() { nodes.length = 0 }, append() {} }
  const document = {
    getElementById: () => root,
    addEventListener(name, fn) { handlers[name] = fn },
    createElement(tag) {
      const node = { tag, append() {}, setAttribute() {}, style: { setProperty(k, v) { this[k] = v } } }
      nodes.push(node)
      return node
    }
  }
  const account = { address: wallet, network: 'testnet', apiBase: '' }
  const language = { language: 'en', locale: 'en', t: key => key }
  const window = { damlaWallet: account, damlaI18n: language }
  const fetch = () => new Promise(resolve => requests.push(data => resolve({ ok: true, json: async () => data })))
  runInNewContext(readFileSync(new URL('../portfolio.js', import.meta.url), 'utf8'),
    { window, document, fetch, AbortController, URLSearchParams, setTimeout, clearTimeout, setInterval() {} })
  const report = await portfolio(fixture(t), net, wallet, async () => null)
  account.address = Keypair.random().publicKey()
  const reload = handlers['damla:connected']()
  requests[1]({ ...report, user: account.address })
  await reload
  requests[0]({ user: wallet, network: 'testnet', assets: [] })
  await new Promise(resolve => setImmediate(resolve))
  for (const [code, missing] of Object.entries({ en:'Unavailable', tr:'Veri yok', fr:'Indisponible', es:'No disponible', de:'Nicht verfügbar' })) {
    language.language = language.locale = code
    handlers['damla:language']()
    assert.equal(root.hidden, false)
    const mix = nodes.find(n => n.className === 'cost-ring').style['--mix']
    assert.match(mix, /^conic-gradient/)
    assert.doesNotMatch(mix, /NaN|undefined/)
    assert.ok(nodes.some(n => n.textContent === target.issuer))
    assert.ok(nodes.some(n => n.textContent === missing))
  }
  account.address = null
  await handlers['damla:connected']()
  assert.equal(root.hidden, true)
  assert.equal(nodes.length, 0)
})
