(function () {
  'use strict';
  var W = window.damlaWallet, L = window.damlaI18n;
  var T = function (k, vars) { return L.t(k, vars); };
  var list = document.getElementById('plans-list'), more = document.getElementById('plans-more');
  var notice = document.getElementById('plans-notice');
  var plans = [], total = 0, version = 0, busy = false, error = '', displayed = null;
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function date(t) { return t ? new Date(t * 1000).toLocaleString(L.locale) : '—'; }
  function renderList(markup) {
    if (displayed === markup) return;
    var open = Array.from(list.querySelectorAll('details[open]'), function (el) { return el.dataset.planHistory; });
    var focus = list.contains(document.activeElement) && document.activeElement.dataset.planFocus;
    list.innerHTML = markup;
    displayed = markup;
    open.forEach(function (id) {
      var details = document.getElementById('history-' + id);
      if (details) details.open = true;
    });
    if (focus) {
      var current = document.getElementById(focus);
      if (current) current.focus({ preventScroll: true });
    }
  }

  function transactionLink(p, t, row) {
    if (t.status !== 'success' && t.status !== 'failed') return '';
    var hash = t.explorerHash || (/outer hash ([a-f0-9]{64})\b/.exec(t.note || '') || [])[1] || t.hash;
    if (!/^[a-f0-9]{64}$/.test(hash || '')) return '';
    var explorer = 'https://stellar.expert/explorer/' + (p.network === 'mainnet' ? 'public' : 'testnet');
    return '<a id="tx-' + row + '" data-plan-focus="tx-' + row + '" href="' + explorer + '/tx/' + hash + '" target="_blank" rel="noopener">' + esc(T('plans.transaction')) + '</a>';
  }

  function spendChart(buys, amount) {
    var settled = buys.filter(function (tx) {
      return ['success', 'failed', 'expired', 'superseded', 'skipped'].includes(tx.status);
    }).sort(function (a, b) { return a.idx - b.idx; });
    var total = settled.filter(function (tx) { return tx.status === 'success'; }).length;
    if (!total || !Number.isFinite(Number(amount))) return '';
    var paid = 0;
    var bars = settled.map(function (tx) {
      if (tx.status === 'success') paid++;
      var label = '#' + tx.idx + ' · ' + (paid * Number(amount)).toLocaleString(L.locale, { maximumFractionDigits: 7 }) + ' USDC';
      return '<button type="button" aria-label="' + esc(label) + '"><span style="height:' + (100 * paid / total) + '%"><i></i></span></button>';
    });
    return '<div class="spend"><small>' + esc(T('pd.spent')) + ' · ' + esc((total * Number(amount)).toLocaleString(L.locale, {maximumFractionDigits:7})) + ' USDC</small><div class="tower">' + bars.join('') + '</div></div>';
  }
  function render() {
    document.getElementById('plans-wallet').textContent = W.address || '';
    var message = error ? T(error) : busy && !plans.length ? T('plans.loading') : '';
    if (notice) { notice.textContent = message; notice.hidden = !message; }
    more.disabled = busy;
    more.hidden = !plans.length || plans.length >= total;
    if (!W.address || !plans.length) {
      if (displayed !== null) { list.innerHTML = ''; displayed = null; }
      list.textContent = !W.address ? T('app.connect.prompt') : message ? (notice ? '' : message) : T('plans.empty');
      return;
    }
    renderList(plans.map(function (p) {
      if (!/^[a-f0-9]{32}$/.test(p.id)) return '';
      var asset = p.destinationAsset || { code: 'XLM', issuer: null };
      var buys = p.txs.filter(function (t) { return t.kind === 'buy'; });
      var history = buys.map(function (t) {
        var transaction = transactionLink(p, t, p.id + '-' + esc(t.idx));
        var reason = t.status === 'success' ? '' : esc(t.note || (t.status === 'pending' ? T('plans.scheduled') : ''));
        var result = [reason, transaction].filter(Boolean).join('<br>') || '—';
        return '<tr><td>' + esc(t.idx) + '</td><td>' + esc(T('plan.status.' + (t.status === 'superseded' ? 'expired' : t.status))) + '</td><td>' + esc(date(t.executedAt || t.minTime)) + '</td><td>' + result + '</td></tr>';
      }).join('');
      return '<article class="card wallet-plan"><div class="wallet-plan-head"><h2><a id="plan-' + p.id + '" data-plan-focus="plan-' + p.id + '" href="plan.html?id=' + p.id + '">' + esc(p.amount) + ' USDC → ' + esc(p.basket ? p.basket.map(l => l.percent + '% ' + l.destinationAsset.code).join(' + ') : asset.code) + '</a></h2><span class="pill">' + esc(T('plan.status.' + p.status)) + '</span></div>'
        + (p.basket ? p.basket.map(l => '<p class="mono asset-issuer">' + esc(l.destinationAsset.code + ' · ' + (l.destinationAsset.issuer || T('asset.native'))) + '</p>').join('') : asset.issuer ? '<p class="mono asset-issuer">' + esc(asset.issuer) + '</p>' : '')
        + spendChart(buys, p.amount)
        + '<div class="summary"><div class="row"><span>' + esc(T('plan.next')) + '</span><b>' + esc(date(p.nextPurchaseAt)) + '</b></div><div class="row"><span>' + esc(T('plans.progress')) + '</span><b>' + esc(T('plans.counts', { completed: p.completedCount, skipped: p.skippedCount, failed: p.failedCount })) + '</b></div></div>'
        + '<details id="history-' + p.id + '" data-plan-history="' + p.id + '"><summary id="summary-' + p.id + '" data-plan-focus="summary-' + p.id + '">' + esc(T('plans.history')) + '</summary><div class="table-scroll"><table class="txs"><thead><tr><th scope="col">#</th><th scope="col">' + esc(T('plan.col.status')) + '</th><th scope="col">' + esc(T('plan.col.window')) + '</th><th scope="col">' + esc(T('plan.col.result')) + '</th></tr></thead><tbody>' + history + '</tbody></table></div></details></article>';
    }).join(''));
  }
  async function load(append) {
    var address = W.address, network = W.network, request = version;
    if (!address || busy) return;
    busy = true; error = ''; render();
    var wanted = append ? plans.length + 20 : Math.max(20, plans.length);
    var loaded = new Map(), offset = 0, available = 0;
    try {
      do {
        var limit = Math.min(50, wanted - loaded.size);
        var r = await fetch(W.apiBase + '/api/plans?network=' + network + '&user=' + address + '&limit=' + limit + '&offset=' + offset);
        var data = await r.json();
        if (request !== version || address !== W.address || network !== W.network) return;
        if (!r.ok) {
          if (r.status === 503 && data.error === 'network not enabled on this server') error = 'app.net.closed';
          throw new Error(data.error);
        }
        available = data.total;
        offset += data.plans.length;
        data.plans.forEach(function (p) { loaded.set(p.id, p); });
        if (!data.plans.length) break;
      } while (loaded.size < wanted && offset < available);
      total = available;
      plans = Array.from(loaded.values());
    } catch (e) {
      if (request === version && !error) error = 'dyn.api.unavailable';
    } finally {
      if (request === version) { busy = false; render(); }
    }
  }
  more.addEventListener('click', function () { load(true); });
  ['damla:connected', 'damla:network'].forEach(function (event) {
    document.addEventListener(event, function () { ++version; plans = []; total = 0; busy = false; error = ''; render(); load(false); });
  });
  document.addEventListener('damla:language', render);
  setInterval(function () { if (!document.hidden) load(false); }, 15000);
  render(); load(false);
})();
