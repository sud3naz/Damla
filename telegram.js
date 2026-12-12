// Optional, testnet-only alerts. An off-chain message signature never signs a plan.
(function () {
  'use strict';
  const W = window.damlaWallet, root = document.getElementById('telegram');
  if (!W || !root) return;
  const labels = {
    en: ['Telegram alerts','Get updates on purchases, skipped windows, insufficient funds and plan completion.','Connect Telegram','Press Start in Telegram, then return here and check the reference in Freighter.','Open Telegram','Disconnect Telegram','Connected','Disconnected','Link expired or not approved. Try again.','Alerts unavailable','Maybe later','Cancel','Confirm in Freighter','Testnet only'],
    tr: ['Telegram bildirimleri','Alımlardan, atlanan işlemlerden, yetersiz bakiyeden ve planın tamamlanmasından haberdar ol.','Telegram’a bağlan','Telegram’da Başlat’a bas, buraya dön ve Freighter’da eşleştirme numarasını kontrol et.','Telegram’ı aç','Bağlantıyı kes','Bağlandı','Bağlantı kesildi','Bağlantının süresi doldu veya onay verilmedi. Tekrar dene.','Bildirimler kullanılamıyor','Daha sonra','Vazgeç','Freighter’da onayla','Yalnızca test ağı'],
    fr: ['Alertes Telegram','Suivez les achats, les achats ignorés, les fonds insuffisants et la fin du plan.','Connecter Telegram','Appuyez sur Démarrer dans Telegram, revenez ici et vérifiez la référence dans Freighter.','Ouvrir Telegram','Déconnecter Telegram','Connecté','Déconnecté','Lien expiré ou refusé. Réessayez.','Alertes indisponibles','Plus tard','Annuler','Confirmer dans Freighter','Testnet uniquement'],
    es: ['Avisos de Telegram','Recibe avisos de compras, compras omitidas, fondos insuficientes y fin del plan.','Conectar Telegram','Pulsa Iniciar en Telegram, vuelve aquí y comprueba la referencia en Freighter.','Abrir Telegram','Desconectar Telegram','Conectado','Desconectado','Enlace caducado o rechazado. Inténtalo de nuevo.','Avisos no disponibles','Más tarde','Cancelar','Confirmar en Freighter','Solo testnet'],
    de: ['Telegram-Benachrichtigungen','Erhalte Meldungen zu Käufen, ausgelassenen Käufen, fehlendem Guthaben und dem Planende.','Telegram verbinden','Drücke Start in Telegram, kehre hierher zurück und prüfe die Referenz in Freighter.','Telegram öffnen','Telegram trennen','Verbunden','Getrennt','Link abgelaufen oder abgelehnt. Erneut versuchen.','Benachrichtigungen nicht verfügbar','Später','Abbrechen','In Freighter bestätigen','Nur Testnet']
  };
  let owner, timer, dismissed = false;
  const onPlan = root.dataset?.plan === 'yes';
  const valid = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{24}$/.test(value);
  let version = 0;
  async function request(body) {
    const response = await fetch(W.apiBase + '/api/telegram', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ network: 'testnet', ...body }), signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error('unavailable');
    return response.json();
  }
  async function render() {
    clearTimeout(timer);
    const view = ++version, user = W.address;
    root.replaceChildren();
    if (!user || W.network !== 'testnet' || (onPlan && (dismissed || owner !== user))) return;
    const t = labels[window.damlaI18n.language] || labels.en;
    const key = 'damla-tg-testnet-' + user;
    let config, receipt, linked = false;
    try { receipt = localStorage.getItem(key); } catch {}
    try {
      config = await request({ action: 'config' });
      if (valid(receipt)) linked = (await request({ action: 'status', user, receipt })).enabled;
    } catch { config = null; }
    if (version !== view || (onPlan && (!config || linked))) return;
    const panel = document.createElement('section');
    panel.className = 'card wallet-plan tg-panel';
    root.append(panel);
    function add(tag, text, parent = panel) {
      const el = document.createElement(tag);
      el.textContent = text;
      parent.append(el);
      return el;
    }
    add('h2', t[0]);
    if (!/^[a-z0-9_]{2,29}bot$/i.test(config?.bot || '')) { add('p', t[9]); return; }
    add('p', t[1]);
    add('small', t[13] + ' · @' + config.bot);
    const status = add('p', '');
    status.setAttribute('role', 'status');
    const actions = add('div','');
    actions.className = 'actions';
    const on = add('button', t[2], actions), off = add('button', t[5], actions);
    on.className = 'btn';
    off.className = 'mini';
    const later = add('button', t[10], actions);
    later.className = 'mini';
    later.onclick = () => { dismissed = true; version++; root.replaceChildren(); };
    const link = add('a', t[4], actions);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const cancel = add('button', t[11], actions);
    cancel.className = 'mini';
    cancel.onclick = render;
    function show(enabled, note) {
      linked = enabled;
      status.textContent = note;
      on.disabled = off.disabled = false;
      on.hidden = enabled;
      later.hidden = !onPlan || enabled;
      off.hidden = onPlan && !enabled;
      link.hidden = cancel.hidden = true;
      link.removeAttribute('href');
    }
    show(linked, linked ? t[6] : '');
    async function checkWallet() {
      if (view !== version || await W.refresh() !== user || W.network !== 'testnet' || W.address !== user || view !== version) throw new Error('wallet changed');
    }
    async function update(choice, code) {
      on.disabled = off.disabled = true;
      status.textContent = '…';
      try {
        await checkWallet();
        const c = await request({ action: 'challenge', user, choice, code });
        if (!/^[a-zA-Z0-9_-]{24}$/.test(c.challenge) || !Number.isSafeInteger(c.expires) ||
            !(choice === 'enable' ? /^[A-F0-9]{10}$/.test(c.reference) : c.reference === '-')) throw new Error('invalid challenge');
        // Only sign the exact locally reconstructed off-chain intent.
        const expected = ['damla.website', 'Stellar testnet', user, choice + ' Telegram notifications', c.reference, c.challenge, c.expires].join('\n');
        if (expected !== c.message) throw new Error('invalid intent');
        await checkWallet();
        const result = await W.api.signMessage(expected, { address: user, networkPassphrase: W.passphrase('testnet') });
        if (result.error || !result.signedMessage || result.signerAddress !== user) throw new Error('declined');
        await checkWallet();
        const signature = typeof result.signedMessage === 'string' ? result.signedMessage : btoa(String.fromCharCode(...result.signedMessage));
        const done = await request({ action: 'verify', user, signature, challenge: c.challenge });
        if (done.enabled !== (choice === 'enable') || (done.enabled && !valid(done.receipt))) throw Error();
        try {
          if (done.enabled) localStorage.setItem(key, done.receipt);
          else localStorage.removeItem(key);
        } catch {}
        if (view === version) show(done.enabled, t[done.enabled ? 6 : 7]);
      } catch { if (view === version) show(linked, t[8]); }
    }
    off.onclick = () => update('disable');
    on.onclick = async () => {
      on.hidden = off.hidden = later.hidden = true;
      cancel.hidden = false;
      status.textContent = '…';
      const popup = window.open('about:blank', '_blank');
      if (popup) popup.opener = null;
      try {
        await checkWallet();
        const pair = await request({ action: 'begin', user });
        if (version !== view || !valid(pair.start) || !valid(pair.secret)) throw Error();
        link.href = 'https://t.me/' + config.bot + '?start=' + pair.start;
        link.hidden = false;
        status.textContent = t[3];
        if (popup && !popup.closed) popup.location.replace(link.href);
        const until = Date.now() + 300000;
        async function poll() {
          if (version !== view) return;
          try {
            if (Date.now() >= until) throw Error();
            if (!document.hidden && (await request({ action: 'wait', user, code: pair.secret })).ready) {
              if (version !== view) return;
              cancel.hidden = link.hidden = true;
              status.textContent = t[12];
              await update('enable', pair.secret);
            } else if (version === view) timer = setTimeout(poll, 2500);
          } catch { if (version === view) show(linked, t[8]); }
        }
        await poll();
      } catch {
        if (popup && !popup.closed) popup.close();
        if (version === view) show(linked, t[8]);
      }
    };
  }
  document.addEventListener('damla:plan-owner', e => { owner = e.detail; render(); });
  for (const event of ['damla:connected', 'damla:network', 'damla:language']) document.addEventListener(event, render);
  render();
})();
