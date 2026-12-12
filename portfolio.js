// Read-only summary, independent of plan-list pagination.
(function () {
  'use strict'
  const box = document.getElementById('portfolio')
  const wallet = window.damlaWallet, lang = window.damlaI18n
  const labels = {
    en: ['Damla portfolio','Spent','Estimated value','Estimated P/L','Received','Average cost','Cost allocation','Unavailable','Damla purchases only. Excludes external sales, transfers and network fees.','Testnet · No monetary value'],
    tr: ['Damla portföyü','Harcanan','Tahmini değer','Tahmini kâr/zarar','Alınan','Ortalama maliyet','Maliyet dağılımı','Veri yok','Yalnızca Damla alımları. Harici satışlar, transferler ve ağ ücretleri hariç.','Testnet · Parasal değeri yoktur'],
    fr: ['Portefeuille Damla','Dépensé','Valeur estimée','Gain/perte estimé','Reçu','Coût moyen','Répartition des coûts','Indisponible','Achats Damla uniquement. Hors ventes externes, transferts et frais réseau.','Testnet · Sans valeur monétaire'],
    es: ['Cartera Damla','Gastado','Valor estimado','Ganancia/pérdida estimada','Recibido','Coste medio','Distribución del coste','No disponible','Solo compras de Damla. Excluye ventas externas, transferencias y comisiones de red.','Testnet · Sin valor monetario'],
    de: ['Damla-Portfolio','Ausgaben','Geschätzter Wert','Geschätzter Gewinn/Verlust','Erhalten','Durchschnittskosten','Kostenanteil','Nicht verfügbar','Nur Damla-Käufe. Ohne externe Verkäufe, Überweisungen und Netzwerkgebühren.','Testnet · Kein Geldwert']
  }
  let serial = 0, data, error, controller
  function render() {
    box.replaceChildren()
    box.hidden = !data?.assets.length && !error
    if (box.hidden) return
    const l = labels[lang.language] || labels.en
    function add(parent, tag, text, cls) {
      const node = document.createElement(tag)
      node.textContent = text
      if (cls) node.className = cls
      parent.append(node)
      return node
    }
    const panel = add(box, 'section', '', 'card wallet-plan')
    add(panel, 'h2', l[0])
    if (error) return add(panel,'p', lang.t('dyn.api.unavailable'))
    add(panel, 'p', (data.network === 'testnet' ? l[9] + ' · ' : '') + l[8], 'small dim')
    const fmt = n => n == null ? l[7] : Number(n).toLocaleString(lang.locale,{maximumFractionDigits:7})
    const cash = n => n == null ? l[7] : fmt(n) + ' USDC'
    const summary = add(panel, 'div', '', 'summary')
    function metric(parent, name, value) {
      const row = add(parent, 'div', '', 'row')
      add(row, 'span', name)
      add(row, 'b', value)
    }
    metric(summary,l[1],cash(data.cost))
    metric(summary,l[2],cash(data.value))
    metric(summary,l[3],cash(data.profit))
    if (data.assets.length && data.cost > 0) {
      const colors = ['#5486ff','#6ce9fc','#ffbe76','#74efbd','#b3baf9']
      const breakdown = add(panel, 'div', '', 'cost-mix')
      let offset = 0
      const gradient = data.assets.map((asset,i) => {
        const start = offset
        offset += Number(asset.costPercent)
        return colors[i % colors.length] + ' ' + start + '% ' + offset + '%'
      })
      const ring = add(breakdown,'div','USDC','cost-ring')
      ring.style.setProperty('--mix','conic-gradient(' + gradient.join(',') + ')')
      const legend = add(breakdown, 'div', '', 'cost-legend')
      add(legend, 'small', l[6])
      data.assets.forEach((asset, i) => {
        const item = add(legend, 'div', '', 'row')
        add(item, 'span', asset.asset.code).style.borderLeft = '4px solid ' + colors[i % colors.length]
        add(item, 'b', fmt(asset.costPercent) + '%')
      })
    }
    const grid = add(panel,'div','','positions')
    for (const p of data.assets) {
      const card = add(grid,'article','','summary')
      add(card,'h3',p.asset.code)
      add(card,'p',p.asset.issuer || lang.t('asset.native'),'mono small asset-issuer')
      metric(card,l[6],fmt(p.costPercent) + '%')
      const bar = add(card,'progress','')
      bar.max = 100
      bar.value = p.costPercent
      bar.setAttribute('aria-label', l[6])
      metric(card,l[1],cash(p.cost))
      metric(card,l[4],fmt(p.quantity))
      metric(card,l[5],p.average && Number(p.average) === 0 ? '< 0.0000001 USDC' : cash(p.average))
      metric(card,l[2],cash(p.value))
      metric(card,l[3],cash(p.profit))
      if (p.asOf) add(card,'small',new Date(p.asOf).toLocaleString(lang.locale),'dim')
    }
  }
  async function load(reset) {
    const user = wallet.address, network = wallet.network, request = ++serial
    controller?.abort()
    if (reset) { data = null; error = false; render() }
    if (!user) return
    controller = new AbortController()
    const timer = setTimeout(() => { if (request === serial) controller.abort() }, 18000)
    try {
      const response = await fetch(wallet.apiBase + '/api/portfolio?' + new URLSearchParams({network,user}), {signal:controller.signal})
      const result = await response.json()
      if (request !== serial || wallet.address !== user || wallet.network !== network) return
      if (!response.ok || result.user !== user || result.network !== network || !Array.isArray(result.assets)) throw Error()
      data = result
      error = false
    } catch {
      if (request !== serial) return
      data = null
      error = true
    } finally { clearTimeout(timer) }
    render()
  }
  for (const name of ['damla:connected','damla:network']) document.addEventListener(name, () => load(true))
  document.addEventListener('damla:language',render)
  setInterval(() => { if (!document.hidden) load(false) }, 60000)
  load(true)
})()
