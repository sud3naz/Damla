// Plan builder: one Freighter approval installs exact-hash purchase authorizations.
(function () {
  var W = window.damlaWallet;
  var L = window.damlaI18n;
  var T = function (key, vars) { return L.t(key, vars); };
  var API = W.apiBase;
  var state = { ceiling: 25, account: null, busy: false, enabled: null, mainnetPilot: false, signing: 0, assetPreview: null };
  var UNIT_S = { minutes: 60, hours: 3600, days: 86400, weeks: 7 * 86400 };
  var MIN_PERIOD = { testnet: 60, mainnet: 3600 };
  var MAX_PERIOD = 90 * 86400;
  var $ = function (id) { return document.getElementById(id); };

  var PLANS_KEY = 'damla-plans';
  var PENDING_KEY = 'damla-pending-authorization';
  var UNSIGNED_KEY = 'damla-unsigned-draft';
  var memory = Object.create(null);

  function savedPlans() { try { return JSON.parse(localStorage.getItem(PLANS_KEY) || '[]'); } catch (e) { return []; } }
  function savePlan(p) {
    var all = savedPlans().filter(function (x) { return x.id !== p.id; });
    all.unshift(p);
    try { localStorage.setItem(PLANS_KEY, JSON.stringify(all.slice(0, 50))); return true; } catch (e) { return false; }
  }
  function scopedKey(key, user, network) { return key + ':' + network + ':' + user; }
  function readRecord(key) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; } }
  function readScoped(key, user, network) {
    if (!user) return null;
    var scoped = scopedKey(key, user, network);
    var record = memory[scoped] || readRecord(scoped) || readRecord(key);
    return record && record.user === user && record.network === network ? record : null;
  }
  function saveScoped(key, record) {
    var scoped = scopedKey(key, record.user, record.network);
    try { localStorage.setItem(scoped, JSON.stringify(record)); return true; }
    catch (e) {
      if (key === PENDING_KEY) memory[scoped] = record;
      return false;
    }
  }
  function clearScoped(key, record) {
    var scoped = scopedKey(key, record.user, record.network);
    if (memory[scoped] && memory[scoped].id === record.id) delete memory[scoped];
    [scoped, key].forEach(function (name) {
      var stored = readRecord(name);
      if (stored && stored.id === record.id && stored.user === record.user && stored.network === record.network)
        try { localStorage.removeItem(name); } catch (e) {}
    });
  }
  function randomHex(bytes) {
    var data = new Uint8Array(bytes);
    window.crypto.getRandomValues(data);
    return Array.prototype.map.call(data, function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  async function cancelUnsignedDraft(p) {
    if (!p) return;
    if (!/^[a-f0-9]{32}$/.test(p.id) || !p.cancelToken) { clearScoped(UNSIGNED_KEY, p); return; }
    var url = API + '/api/plans/' + p.id;
    var statusResponse = await fetch(url);
    var status = await statusResponse.json();
    if (statusResponse.status === 404) { clearScoped(UNSIGNED_KEY, p); return; }
    if (!statusResponse.ok) throw new Error(status.error || 'Could not check the previous draft');
    if (status.finalizedAt) { finishAuthorization(status, p); return true; }
    if (['building', 'funding', 'authorizing'].indexOf(status.status) >= 0) throw new Error(T('dyn.action.pending'));
    if (['draft', 'cleanup'].indexOf(status.status) < 0) { clearScoped(UNSIGNED_KEY, p); return; }
    var response = await fetch(url + '/cancel', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: p.cancelToken, unsignedOnly: true })
    });
    var result = await response.json();
    if (!response.ok || result.status !== 'abandoned') throw new Error(result.error || 'Draft cleanup is still pending; retry shortly');
    clearScoped(UNSIGNED_KEY, p);
  }

  async function activateAuthorization(p) {
    if (!/^[a-f0-9]{32}$/.test(p.id)) { clearScoped(PENDING_KEY, p); throw new Error(T('dyn.action.badresponse')); }
    var response = await fetch(API + '/api/plans/' + p.id + '/authorize', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ signedXdr: p.signedXdr })
    });
    var plan = await response.json();
    if (!response.ok || plan.error) {
      if (response.status === 404) clearScoped(PENDING_KEY, p);
      else if (response.status === 400) {
        var current = await fetch(API + '/api/plans/' + p.id).then(function (r) { return r.json(); }).catch(function () { return null; });
        if (current && !current.finalizedAt && ['cleanup', 'abandoned'].indexOf(current.status) >= 0) clearScoped(PENDING_KEY, p);
      }
      throw new Error(plan.error || T('dyn.api.unavailable'));
    }
    finishAuthorization(plan, p);
  }

  function finishAuthorization(plan, p) {
    if (plan.id !== p.id || plan.network !== p.network || plan.user !== p.user || !plan.finalizedAt) throw new Error(T('dyn.action.badresponse'));
    if (!savePlan({ id: plan.id, network: plan.network, user: plan.user, cancelToken: p.cancelToken, createdAt: plan.createdAt }))
      throw new Error(T('dyn.action.storage'));
    clearScoped(PENDING_KEY, p);
    clearScoped(UNSIGNED_KEY, p);
    if (W.address === p.user && W.network === p.network) location.href = 'plan.html?id=' + plan.id;
    else setNote(T('dyn.action.done'));
  }

  function destinationAsset() {
    if ($('asset-choice').value === 'native') return { code: 'XLM', issuer: null };
    return parseIdentity($('asset-identity').value);
  }
  function parseIdentity(value) {
    var parts = value.trim().split(':');
    if (parts.length !== 2 || !/^[a-zA-Z0-9]{1,12}$/.test(parts[0]) || !window.StellarSdk.StrKey.isValidEd25519PublicKey(parts[1] || '')) throw new Error(T('asset.invalid'));
    return { code: parts[0], issuer: parts[1] };
  }
  function basketSize() {
    return W.network === 'testnet' ? Number($('basket-size').value) || 1 : 1;
  }
  function basketInput() {
    if (basketSize() === 1) return null;
    var legs = [];
    for (var i = 1; i <= basketSize(); i++) {
      var raw = i > 1 ? $('asset-' + i).value.trim() : '';
      var destination = i === 1 ? destinationAsset() : raw === 'XLM' ? { code: 'XLM', issuer: null } : parseIdentity(raw);
      legs.push({ destinationAsset: destination, percent: Number($('share-' + i).value) });
    }
    try { return window.damlaReview.allocateBasket(legs, String(amount())); }
    catch (e) { throw new Error(T('basket.invalid')); }
  }
  function targetCode() {
    try {
      var legs = basketInput();
      return legs ? legs.map(function (l) { return l.destinationAsset.code; }).join(' + ') : destinationAsset().code;
    } catch (e) { return '?'; }
  }
  function basketCost(n, size) {
    return T('basket.cost', { fee: ((n + 1) / 100000).toFixed(7), reserve: (n + 1) / 2, channel: (size / 100000).toFixed(7) });
  }
  function basketReview(checked) {
    var lines = [T('basket.review', { count: checked.count, amount: checked.amount, minutes: checked.periodSeconds / 60,
      first: new Date(checked.firstTime * 1000).toLocaleString(L.locale) }), checked.user, T('basket.hint')];
    checked.basket.forEach(function (leg) {
      var destination = leg.destinationAsset;
      lines.push('', leg.percent + '% · ' + leg.amount + ' USDC → ' + destination.code, destination.issuer || T('asset.native'),
        T('asset.quote', { amount: leg.quoteAmount, code: destination.code, floor: leg.floorAmount }),
        T('asset.route') + ' · ' + ['USDC'].concat(leg.path.map(assetKey), [destination.code]).join(' → '));
    });
    lines.push('', basketCost(checked.count, checked.basket.length));
    return lines.join('\n');
  }
  function assetKey(a) { return a.issuer ? a.code + ':' + a.issuer : 'native'; }
  function invalidateAsset() { quoteKey = null; state.assetPreview = null; ++quoteVersion; clearTimeout(quoteTimer); }
  function previewAsset(r) {
    var box = $('asset-preview');
    if (!r) { box.textContent = T('asset.checking'); return; }
    if (r.legs) {
      box.innerHTML = r.legs.map(function (leg) {
        var a = leg.destinationAsset;
        return '<p><b>' + esc(leg.percent + '% · ' + leg.amount + ' USDC → ' + a.code) + '</b></p>' +
          '<div class="mono asset-issuer">' + esc(a.issuer || T('asset.native')) + '</div>' +
          (leg.quoteAmount ? '<p>' + esc(T('asset.quote', { amount: leg.quoteAmount, code: a.code, floor: leg.floorAmount })) +
            '</p><p>' + esc(T('asset.route') + ' · ' + ['USDC'].concat(leg.path.map(function (item) { return item.code; }), [a.code]).join(' → ')) + '</p>' : '') +
          '<p class="' + (leg.eligible ? 'ok' : 'warn') + '">' + esc(leg.eligible ? T('asset.ready') : T('asset.reason.' + leg.reason)) + '</p>';
      }).join('<hr>');
      if (r.insufficient) box.innerHTML += '<p class="warn">' + esc(T('asset.reason.insufficient_usdc')) + '</p>';
      return;
    }
    var asset = r.destinationAsset;
    box.innerHTML = asset ? '<b>' + esc(asset.code) + '</b><div class="mono asset-issuer">' + esc(asset.issuer || T('asset.native')) + '</div>' : '';
    var reason = r.reason || (!r.issuerExists ? 'issuer_missing' : 'no_path');
    if (r.error) box.textContent = r.error;
    else {
      if (r.quoteAmount) {
        var route = ['USDC'].concat((r.path || []).map(function (a) { return a.code; }), [asset.code]);
        box.innerHTML += '<p>' + esc(T('asset.estimate', { amount: r.quoteAmount, code: asset.code })) + '</p><p>' + esc(T('asset.route')) + ': ' + esc(route.join(' → ')) + '</p>';
      }
      box.innerHTML += '<p class="' + (r.eligible ? 'ok' : 'warn') + '">' + esc(r.eligible ? T('asset.ready') : T('asset.reason.' + reason)) + '</p>';
    }
  }
  function amount() { return Number($('amount').value) || 0; }
  function every() { return Math.max(0, Math.floor(Number($('every').value) || 0)); }
  function unit() { return $('unit').value; }
  function count() { return Math.max(0, Math.floor(Number($('count').value) || 0)); }
  function periodS() { return every() * (UNIT_S[unit()] || 0); }
  function label() {
    var e = every(), u = unit();
    if (!e) return T('dyn.cadence.pick');
    return e === 1 ? T('dyn.cadence.' + u) : T('dyn.cadence.many', { count: e, unit: T('app.unit.' + u) });
  }
  function startTs() {
    var v = $('start').value;
    if (!v) return null;
    var t = Math.floor(new Date(v).getTime() / 1000);
    return isFinite(t) ? t : null;
  }
  function firstTs() {
    var soon = Math.floor(Date.now() / 1000) + 60;
    var s = startTs();
    return s && s > soon ? s : soon;
  }
  function problem() {
    var P = periodS(), n = count(), amt = amount();
    try { destinationAsset(); basketInput(); } catch (e) { return e.message; }
    if (!amt || amt < 1) return T('dyn.amount.min');
    if (W.network === 'mainnet' && state.mainnetPilot && amt > 1) return T('dyn.amount.pilot');
    if (!every()) return T('dyn.cadence.integer');
    var minP = MIN_PERIOD[W.network] || 3600;
    if (P < minP) return T('dyn.cadence.min', { network: W.network, count: minP >= 3600 ? minP / 3600 : minP / 60, unit: minP >= 3600 ? T('dyn.hour') : T('dyn.minute') });
    if (P > MAX_PERIOD) return T('dyn.cadence.max');
    if (n < 2 || n > 18) return T('dyn.count.range');
    var s = startTs();
    if (s && s > Math.floor(Date.now() / 1000) + 60 * 86400) return T('dyn.start.max');
    return null;
  }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  function refresh() {
    var amt = amount(), n = count();
    $('basket-selector').hidden = W.network !== 'testnet';
    $('basket-options').hidden = basketSize() === 1;
    $('basket-third').hidden = basketSize() !== 3;
    if (basketSize() > 1) {
      try { $('first-asset-label').textContent = '#1 · ' + destinationAsset().code; }
      catch (e) { $('first-asset-label').textContent = '#1'; }
      $('basket-cost').textContent = basketCost(n, basketSize());
    }
    $('total').textContent = (amt * n).toLocaleString(L.locale) + ' USDC';
    $('cadence').textContent = label();
    $('unit').querySelectorAll('option').forEach(function (option) {
      option.textContent = T('app.unit.' + option.value + (every() === 1 ? '.one' : ''));
    });
    var minuteOpt = $('unit').querySelector('[value="minutes"]');
    if (minuteOpt) minuteOpt.hidden = W.network !== 'testnet';
    if (W.network !== 'testnet' && unit() === 'minutes') $('unit').value = 'days';
    var pr = problem();
    var cadenceError = !every() || periodS() < (MIN_PERIOD[W.network] || 3600) || periodS() > MAX_PERIOD;
    $('every-hint').textContent = pr && cadenceError ? pr : (periodS() ? T('dyn.cadence.hint', { cadence: label() }) : '');
    $('every-hint').classList.toggle('err', Boolean(pr && cadenceError));
    var countError = n < 2 || n > 18;
    $('count-hint').textContent = countError ? T('dyn.count.range') : '';
    $('count-hint').classList.toggle('err', countError);
    $('count').setAttribute('aria-invalid', String(countError));
    var ceilingExplain = $('ceiling-explain');
    if (ceilingExplain) ceilingExplain.textContent = T('asset.ceiling.hint', { percent: state.ceiling, code: targetCode() });
    renderPreview();
    updateQuote();
    renderQuote();
    renderNetwork();
  }

  function pilotDefaults() {
    if (W.network !== 'mainnet' || !state.mainnetPilot) return;
    $('amount').value = '1';
    $('every').value = '1';
    $('unit').value = 'hours';
    $('count').value = '2';
    state.ceiling = 10;
    $('ceiling').querySelectorAll('.opt').forEach(function (o) { o.classList.toggle('on', o.dataset.s === '10'); });
    $('ceil-label').textContent = '10%';
  }

  function netEnabled() { return !state.enabled || state.enabled.indexOf(W.network) >= 0; }

  function renderNetwork() {
    var b = $('net-banner');
    if (!b) return;
    var sign = $('sign');
    var pending = readScoped(PENDING_KEY, W.address, W.network);
    sign.removeAttribute('data-i18n');
    sign.textContent = T(pending ? 'asset.resume' : 'app.sign');
    if (netEnabled()) {
      b.hidden = !(W.network === 'mainnet' && state.mainnetPilot);
      if (!b.hidden) b.textContent = T('app.net.pilot');
      sign.disabled = state.busy || (!pending && (Boolean(problem()) || !state.assetPreview || !state.assetPreview.eligible));
      return;
    }
    b.hidden = false;
    b.textContent = T('app.net.closed');
    sign.disabled = state.busy || !pending;
    var mainnetButton = document.querySelector('#net-switch [data-net="mainnet"]');
    if (mainnetButton) mainnetButton.title = T('app.net.closed');
  }

  function fmtDate(t) {
    var d = new Date(t * 1000);
    var P = periodS();
    if (P < 86400) return d.toLocaleDateString(L.locale, { day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString(L.locale, { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleDateString(L.locale, { weekday: 'short', day: 'numeric', month: 'short', year: (P * count() > 300 * 86400) ? 'numeric' : undefined });
  }

  function renderPreview() {
    var pv = $('preview'), sc = $('schedule');
    if (!pv || !sc) return;
    var n = count(), P = periodS();
    var connected = Boolean(W.address);
    pv.innerHTML = [
      '<li class="' + (connected ? 'done' : '') + '"><span class="k">1</span><div>' + esc(T('dyn.preview.connect')) + '</div></li>',
      '<li><span class="k">2</span><div>' + esc(T('dyn.preview.approve', { count: n })) + '<br>' + esc(T('dyn.preview.reserve', { reserve: ((n + 1) * 0.5).toFixed(1) })) + '</div></li>',
      '<li><span class="k">3</span><div>' + esc(T('asset.run', { code: targetCode() })) + '</div></li>'
    ].join('');
    var t0 = firstTs();
    if (window.damlaProjection) window.damlaProjection({
      amount: amount(), count: n, start: t0, period: P, legs: basketSize(),
      invalid: Boolean(problem()), pilot: W.network === 'mainnet' && state.mainnetPilot, format: fmtDate
    });
    var rows = [];
    if (!P || n < 2) { sc.innerHTML = '<li class="more">' + esc(problem() || '') + '</li>'; renderStepper(); return; }
    var show = Math.min(n, 5);
    for (var i = 0; i < show; i++) {
      var t = t0 + i * P;
      rows.push('<li><span>#' + (i + 1) + (i === 0 && !startTs() ? ' · ' + esc(T('dyn.schedule.soon')) : '') + '</span><b>' + esc(fmtDate(t)) + '</b></li>');
    }
    if (n > show) rows.push('<li class="more">' + esc(T('dyn.schedule.more', { count: n - show, date: fmtDate(t0 + (n - 1) * P) })) + '</li>');
    sc.innerHTML = rows.join('');
    renderStepper();
  }

  function renderStepper() {
    var st = $('stepper');
    if (!st) return;
    var items = st.querySelectorAll('li');
    var step = state.signing ? 3 : (W.address ? 2 : 1);
    items.forEach(function (li, i) {
      li.classList.toggle('done', i + 1 < step);
      li.classList.toggle('on', i + 1 === step);
    });
  }

  function select(boxId, attr, value) {
    $(boxId).querySelectorAll('.opt').forEach(function (o) { o.classList.toggle('on', o.dataset[attr] === value); });
  }

  function bindOpts(id, cb) {
    $(id).addEventListener('click', function (e) {
      var el = e.target.closest('.opt');
      if (!el) return;
      $(id).querySelectorAll('.opt').forEach(function (o) { o.classList.remove('on'); });
      el.classList.add('on');
      cb(el);
    });
  }

  var quoteTimer = null;
  var quoteVersion = 0;
  var quoteKey = null;
  function renderQuote() {
    var amt = amount(), r = state.assetPreview;
    try { destinationAsset(); basketInput(); previewAsset(r); } catch (e) { $('asset-preview').textContent = e.message; }
    var error = amt < 1 ? T('dyn.amount.min') : W.network === 'mainnet' && state.mainnetPilot && amt > 1 ? T('dyn.amount.pilot') : '';
    if (error) $('asset-preview').textContent = error;
    $('quote').textContent = error || (r && r.quoteAmount && r.floorAmount ? T('asset.quote', {
      amount: r.quoteAmount, code: r.destinationAsset.code, floor: r.floorAmount
    }) : '');
  }

  function updateQuote() {
    var destination, amt = amount(), network = W.network, address = W.address, ceiling = state.ceiling;
    var legs;
    try { destination = destinationAsset(); legs = basketInput(); } catch (e) { invalidateAsset(); return; }
    if (amt < 1 || (network === 'mainnet' && state.mainnetPilot && amt > 1)) { invalidateAsset(); return; }
    var asset = assetKey(destination);
    var key = JSON.stringify([network, address, amt, asset, ceiling, legs]);
    if (key === quoteKey) return;
    quoteKey = key;
    state.assetPreview = null;
    clearTimeout(quoteTimer);
    var version = ++quoteVersion;
    quoteTimer = setTimeout(async function () {
      try {
        var quotes = await Promise.all((legs || [{ destinationAsset: destination, amount: amt }]).map(async function (leg) {
          var response = await fetch(API + '/api/quote?network=' + network + '&amount=' + leg.amount + '&asset=' + encodeURIComponent(assetKey(leg.destinationAsset)) + '&ceiling=' + ceiling + (address ? '&address=' + address : ''));
          var result = await response.json();
          if (!response.ok || !result.destinationAsset || assetKey(result.destinationAsset) !== assetKey(leg.destinationAsset))
            throw new Error(T('dyn.api.unavailable'));
          return Object.assign({}, result, leg);
        }));
        if (version !== quoteVersion || network !== W.network || address !== W.address) return;
        var insufficient = Boolean(state.account && Number(state.account.usdc) < amt);
        state.assetPreview = legs ? { legs: quotes, insufficient: insufficient,
          eligible: !insufficient && quotes.every(function (q) { return q.eligible; }) } : quotes[0];
      } catch (e) {
        if (version !== quoteVersion) return;
        state.assetPreview = { error: T('dyn.api.unavailable') };
      }
      renderQuote();
      renderNetwork();
    }, 250);
  }

  var accountVersion = 0;
  async function loadAccount() {
    var version = ++accountVersion;
    if (!W.address) { state.account = null; renderAccount(); return; }
    var address = W.address, network = W.network;
    var account;
    try {
      account = await fetch(API + '/api/account?network=' + network + '&address=' + address).then(function (x) { return x.json(); });
    } catch (e) { account = { error: true }; }
    if (version !== accountVersion || address !== W.address || network !== W.network) return;
    state.account = account;
    if (state.assetPreview && state.assetPreview.legs) {
      state.assetPreview.insufficient = Number(account.usdc) < amount();
      state.assetPreview.eligible = !state.assetPreview.insufficient && state.assetPreview.legs.every(function (leg) { return leg.eligible; });
      renderQuote(); renderNetwork();
    }
    renderAccount();
  }

  function renderAccount() {
    var box = $('acct');
    var a = state.account;
    var who = $('who');
    if (!W.address) { box.innerHTML = ''; if (who) who.textContent = T('app.connect.prompt'); return; }
    if (who) who.innerHTML = esc(T('dyn.connected')) + '<b>' + esc(W.address) + '</b>';
    if (!a || a.error) { box.innerHTML = '<span class="warn">' + esc(T('dyn.account.unavailable')) + '</span>'; return; }
    if (!a.exists) {
      box.innerHTML = '<span class="warn">' + esc(T('dyn.account.missing', { network: W.network })) + '</span>'
        + (W.network === 'testnet' ? ' <a href="https://lab.stellar.org/account/fund?$=network$id=testnet" target="_blank" rel="noopener">' + esc(T('dyn.account.fund')) + '</a>' : '');
      return;
    }
    var html = esc(T('dyn.account.balance', { usdc: (Number(a.usdc) || 0).toFixed(2), xlm: (Number(a.xlm) || 0).toFixed(2) }));
    if (!a.usdcTrustline) html += '<br><span class="warn">' + esc(T('dyn.account.trustline')) + '</span> <button class="mini" id="btn-trust">' + esc(T('dyn.account.addtrust')) + '</button>';
    else if (W.network === 'testnet' && Number(a.usdc) < amount()) html += '<br><button class="mini" id="btn-usdc">' + esc(T('dyn.account.gettest')) + '</button> <span class="dim">(' + esc(T('dyn.account.testnote')) + ')</span>';
    box.innerHTML = html;
    var t = $('btn-trust'); if (t) t.addEventListener('click', function () { helper('trustline'); });
    var u = $('btn-usdc'); if (u) u.addEventListener('click', function () { helper('test-usdc'); });
  }

  async function helper(kind) {
    var user = W.address, network = W.network;
    setNote(T('dyn.action.preparing'));
    try {
      await loadAccount();
      if (W.address !== user || W.network !== network) throw new Error(T('asset.walletchanged'));
      if (!state.account || state.account.error) throw new Error(T('dyn.account.unavailable'));
      if (kind === 'test-usdc' && Number(state.account.usdc) >= amount()) {
        setNote(T('dyn.account.enough'));
        return;
      }
      var r = await fetch(API + '/api/helper/' + kind + '?network=' + network + '&address=' + user).then(function (x) { return x.json(); });
      if (r.error) throw new Error(r.error);
      await checkFreighterNetwork(user, network);
      if (r.networkPassphrase !== W.passphrase(network)) throw new Error(T('dyn.action.badresponse'));
      var s = await W.api.signTransaction(r.xdr, { networkPassphrase: r.networkPassphrase, address: user });
      if (s.error || !s.signedTxXdr) throw new Error(s.error ? (s.error.message || T('dyn.sign.declined')) : T('dyn.sign.noresponse'));
      if (s.signerAddress && s.signerAddress !== user) throw new Error(T('asset.walletchanged'));
      setNote(T('dyn.action.submitting'));
      var sub = await fetch(API + '/api/helper/submit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ network: network, xdr: s.signedTxXdr }) }).then(function (x) { return x.json(); });
      if (sub.error) throw new Error(sub.error + ' ' + (sub.tx || '') + ' ' + (sub.ops || []).join(','));
      setNote(T('dyn.action.done'));
      await loadAccount();
      invalidateAsset(); refresh();
    } catch (e) { setNote(e.message || String(e), true); }
  }

  function setNote(msg, isErr) {
    var n = $('wallet-note');
    n.textContent = msg;
    n.classList.toggle('err', Boolean(isErr));
  }

  async function checkFreighterNetwork(user, network) {
    if (await W.refresh() !== user || W.address !== user || W.network !== network) throw new Error(T('asset.walletchanged'));
    var r = await W.api.getNetwork();
    var want = network === 'mainnet' ? 'PUBLIC' : 'TESTNET';
    if (!r || r.error || r.networkPassphrase !== W.passphrase(network))
      throw new Error(T('dyn.freighter.network', { current: r && r.network || '—', wanted: want }));
    if (W.address !== user || W.network !== network) throw new Error(T('asset.walletchanged'));
  }

  async function signPlan() {
    if (state.busy) return;
    var user = W.address, network = W.network;
    if (!user) { setNote(T('dyn.action.connect'), true); return; }
    var btn = $('sign');
    state.busy = true; btn.disabled = true; state.signing = 1; renderStepper();
    var credentials = null;
    var signed = false;
    try {
      var pending = readScoped(PENDING_KEY, user, network);
      if (pending) {
        if (await W.refresh() !== user || W.address !== user || W.network !== network) throw new Error(T('asset.walletchanged'));
        setNote(T('dyn.action.recover'));
        await activateAuthorization(pending);
        return;
      }
      await checkFreighterNetwork(user, network);
      var previous = readScoped(UNSIGNED_KEY, user, network);
      if (previous) {
        setNote(T('dyn.action.recoverDraft'));
        if (await cancelUnsignedDraft(previous)) return;
      }
      if (W.address !== user || W.network !== network) throw new Error(T('asset.walletchanged'));
      setNote(T('dyn.action.build'));
      var pr = problem();
      if (pr) throw new Error(pr);
      if (!state.assetPreview || !state.assetPreview.eligible) throw new Error(T('asset.notready'));
      credentials = { id: randomHex(16), cancelToken: randomHex(24), network: network, user: user, createdAt: Date.now() };
      if (!saveScoped(UNSIGNED_KEY, credentials)) throw new Error(T('dyn.action.storage'));
      var body = { destinationAsset: destinationAsset(), network: network, user: user, amount: String(amount()), every: every(), unit: unit(), count: count(), ceiling: state.ceiling, start: startTs(), mode: 'single', draftId: credentials.id, cancelToken: credentials.cancelToken };
      var legs = basketInput();
      if (legs) body.basket = legs.map(function (leg) { return { destinationAsset: leg.destinationAsset, percent: leg.percent }; });
      var formSnapshot = function () {
        return JSON.stringify([amount(), every(), unit(), count(), state.ceiling, startTs(), destinationAsset(), basketInput()]);
      };
      var reviewedInputs = formSnapshot();
      var response = await fetch(API + '/api/plans', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      var draft = await response.json();
      if (!response.ok || draft.error) {
        if (response.status < 500) clearScoped(UNSIGNED_KEY, credentials);
        throw new Error(draft.error || T('dyn.api.unavailable'));
      }
      if (draft.id !== credentials.id || draft.cancelToken !== credentials.cancelToken) throw new Error(T('dyn.action.badresponse'));
      if (!draft.authorization) throw new Error(T('dyn.action.noauth'));
      setNote(T('dyn.action.check'));
      var checked;
      if (legs) {
        var basketQuotes = await Promise.all(legs.map(function (leg, i) {
          return window.damlaReview.trustedQuote(network, leg.amount, leg.destinationAsset, draft.basket[i].path, i === 0 ? user : null);
        }));
        checked = window.damlaReview.verifyDraft(draft, body, { basketQuotes: basketQuotes,
          signerWeight: basketQuotes[0].signerWeight, now: basketQuotes[0].now });
      } else {
        var trustedQuote = await window.damlaReview.trustedQuote(body.network, body.amount, body.destinationAsset, draft.path || [], body.user);
        checked = window.damlaReview.verifyDraft(draft, body, { quoteAmount: trustedQuote.amount, routeAmount: trustedQuote.routeAmount, path: trustedQuote.path, signerWeight: trustedQuote.signerWeight, now: trustedQuote.now });
      }
      if (W.address !== body.user || W.network !== body.network) throw new Error(T('asset.walletchanged'));
      if (formSnapshot() !== reviewedInputs) throw new Error(T('dyn.action.cancelled'));
      var approved = window.confirm(legs ? basketReview(checked) : T('asset.review', {
        count: checked.count, amount: checked.amount, wallet: checked.user,
        code: checked.destinationAsset.code, issuer: checked.destinationAsset.issuer || T('asset.native'), route: ['USDC'].concat(checked.path.map(function (a) { return a.code; }), [checked.destinationAsset.code]).join(' → '), floor: checked.floorAmount, first: new Date(checked.firstTime * 1000).toLocaleString(L.locale),
        minutes: checked.periodSeconds / 60, reserve: checked.reserveXlm
      }));
      if (!approved) throw new Error(T('dyn.action.cancelled'));
      await checkFreighterNetwork(body.user, body.network);
      if (formSnapshot() !== reviewedInputs) throw new Error(T('dyn.action.cancelled'));
      setNote(T('dyn.action.sign'));
      var s = await W.api.signTransaction(draft.authorization.xdr, { networkPassphrase: W.passphrase(body.network), address: body.user });
      if (s.error || !s.signedTxXdr) throw new Error(s.error ? (s.error.message || T('dyn.sign.declined')) : T('dyn.sign.noresponse'));
      if (s.signerAddress && s.signerAddress !== body.user) throw new Error(T('asset.walletchanged'));
      signed = true;
      setNote(T('dyn.action.activate'));
      var authorization = { id: draft.id, network: body.network, user: body.user, signedXdr: s.signedTxXdr, cancelToken: credentials.cancelToken };
      saveScoped(PENDING_KEY, authorization);
      await activateAuthorization(authorization);
    } catch (e) {
      var message = e.message || String(e);
      if (!signed && credentials && readScoped(UNSIGNED_KEY, user, network)?.id === credentials.id) {
        try { await cancelUnsignedDraft(credentials); }
        catch (cleanupError) { message += ' · ' + (cleanupError.message || String(cleanupError)); }
      }
      setNote(message, true);
    } finally { state.busy = false; renderNetwork(); state.signing = 0; renderStepper(); }
  }

  function renderMyPlans() {
    var box = $('my-plans');
    box.hidden = false;
    box.innerHTML = '<a class="plan-link" href="plans.html">' + esc(T('app.myplans')) + '</a>';
  }

  if (window.damlaProjection) $('reset-plan').addEventListener('click', function () {
    if (state.busy) return;
    ['amount', 'every', 'count', 'start', 'asset-identity', 'asset-2', 'asset-3'].forEach(function (id) {
      $(id).value = $(id).defaultValue;
    });
    $('unit').value = 'weeks';
    $('asset-choice').value = 'native';
    $('custom-asset').hidden = true;
    $('basket-size').value = '1';
    state.ceiling = 25;
    select('ceiling', 's', 25);
    $('ceil-label').textContent = '25%';
    pilotDefaults();
    invalidateAsset(); refresh(); renderAccount();
  });
  $('basket-size').addEventListener('change', function () {
    $('share-1').value = '50';
    $('share-2').value = basketSize() === 3 ? '30' : '50';
    $('share-3').value = '20';
    invalidateAsset(); refresh();
  });
  ['asset-2', 'asset-3', 'share-1', 'share-2', 'share-3'].forEach(function (id) {
    $(id).addEventListener('input', function () { invalidateAsset(); refresh(); });
  });
  $('asset-choice').addEventListener('change', function () { $('custom-asset').hidden = this.value !== 'custom'; invalidateAsset(); refresh(); });
  $('asset-identity').addEventListener('input', function () { invalidateAsset(); refresh(); });
  ['every', 'count', 'start'].forEach(function (id) { $(id).addEventListener('input', refresh); $(id).addEventListener('change', refresh); });
  $('unit').addEventListener('change', refresh);
  bindOpts('ceiling', function (el) { state.ceiling = Number(el.dataset.s); var l = $('ceil-label'); if (l) l.textContent = state.ceiling + '%'; refresh(); });
  $('amount').addEventListener('input', function () { invalidateAsset(); refresh(); renderAccount(); });
  $('sign').addEventListener('click', signPlan);
  document.addEventListener('damla:connected', function () { state.account = null; renderAccount(); invalidateAsset(); refresh(); setNote(''); loadAccount(); });
  document.addEventListener('damla:network', function () { state.account = null; renderAccount(); invalidateAsset(); pilotDefaults(); refresh(); loadAccount(); });
  function refreshWalletChecks() { invalidateAsset(); refresh(); loadAccount(); }
  window.addEventListener('focus', refreshWalletChecks);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refreshWalletChecks(); });
  window.addEventListener('storage', function (e) { if (!e.key || e.key.indexOf(PENDING_KEY) === 0) renderNetwork(); });
  document.addEventListener('damla:language', function () {
    var mainnetButton = document.querySelector('#net-switch [data-net="mainnet"]');
    if (mainnetButton && mainnetButton.classList.contains('off')) mainnetButton.title = T('app.net.closed');
    refresh(); renderAccount(); renderMyPlans();
  });

  fetch(API + '/api/health').then(function (x) { return x.json(); }).then(function (h) {
    state.enabled = h.networks || [];
    state.mainnetPilot = Boolean(h.mainnetPilot);
    pilotDefaults();
    var ms = document.querySelector('#net-switch [data-net="mainnet"]');
    if (ms && state.enabled.indexOf('mainnet') < 0) { ms.title = T('app.net.closed'); ms.classList.add('off'); }
    refresh();
  }).catch(function () { setNote(T('dyn.api.unavailable'), true); });

  refresh();
  renderMyPlans();
})();
