// Optional, testnet-only alerts. An off-chain message signature never signs a plan.
(function () {
  'use strict';
  const W = window.damlaWallet, root = document.getElementById('telegram');
  if (!W || !root) return;
  const labels = {
    en: ['Telegram alerts', 'Open the bot and send /start. Enter the private code and verify the chat ID in Freighter. Linking replaces any previous connection. Send /stop to disconnect.', 'Open bot', 'Private code', 'Enable', 'Disable', 'Alerts enabled', 'Alerts disabled', 'Check your code, wallet and network. Please try again.', 'Alerts unavailable'],
    tr: ['Telegram bildirimleri', 'Bota /start gönder. Özel kodu gir ve Freighter’da sohbet kimliğini doğrula. Eski bağlantının yerini alır. Bağlantıyı kesmek için /stop gönder.', 'Botu aç', 'Özel kod', 'Etkinleştir', 'Kapat', 'Bildirimler açık', 'Bildirimler kapalı', 'Kodu, cüzdanı ve ağı kontrol edip tekrar dene.', 'Bildirimlere erişilemiyor'],
    fr: ['Alertes Telegram', 'Envoyez /start au bot. Saisissez le code privé et vérifiez l’identifiant du chat dans Freighter. Cela remplace tout lien précédent. Envoyez /stop pour vous déconnecter.', 'Ouvrir le bot', 'Code privé', 'Activer', 'Désactiver', 'Alertes activées', 'Alertes désactivées', 'Vérifiez le code, le portefeuille et le réseau puis réessayez.', 'Alertes indisponibles'],
    es: ['Alertas de Telegram', 'Envía /start al bot. Introduce el código privado y verifica el ID del chat en Freighter. Se sustituye la conexión anterior. Envía /stop para desconectar.', 'Abrir bot', 'Código privado', 'Activar', 'Desactivar', 'Alertas activadas', 'Alertas desactivadas', 'Comprueba el código, la cartera y la red e inténtalo de nuevo.', 'Alertas no disponibles'],
    de: ['Telegram-Benachrichtigungen', 'Sende /start an den Bot. Gib den privaten Code ein und prüfe die Chat-ID in Freighter. Die bisherige Verbindung wird ersetzt. Sende /stop zum Trennen.', 'Bot öffnen', 'Privater Code', 'Aktivieren', 'Deaktivieren', 'Benachrichtigungen aktiviert', 'Benachrichtigungen deaktiviert', 'Prüfe Code, Wallet und Netzwerk und versuche es erneut.', 'Benachrichtigungen nicht verfügbar']
  };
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
    const view = ++version, user = W.address;
    root.replaceChildren();
    if (!user || W.network !== 'testnet') return;
    const t = labels[window.damlaI18n.language] || labels.en;
    const panel = document.createElement('details');
    panel.className = 'card wallet-plan';
    root.append(panel);
    function add(tag, text) {
      const el = document.createElement(tag);
      el.textContent = text;
      panel.append(el);
      return el;
    }
    add('summary', t[0] + ' · Testnet');
    let config;
    try { config = await request({ action: 'config' }); } catch {}
    if (version !== view) return;
    if (!/^[a-z0-9_]{2,29}bot$/i.test(config?.bot || '')) { add('p', t[9]); return; }
    add('p', t[1]);
    const link = add('a', t[2] + ' @' + config.bot);
    link.href = 'https://t.me/' + config.bot;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const field = add('p', '');
    const input = document.createElement('input');
    field.append(input);
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.maxLength = 24;
    input.placeholder = t[3];
    input.setAttribute('aria-label', t[3]);
    const on = add('button', t[4]), off = add('button', t[5]);
    on.className = off.className = 'mini';
    const status = add('p', '');
    status.setAttribute('role', 'status');
    async function checkWallet() {
      if (view !== version || await W.refresh() !== user || W.network !== 'testnet' || W.address !== user || view !== version) throw new Error('wallet changed');
    }
    async function update(choice) {
      on.disabled = off.disabled = true;
      status.textContent = '…';
      try {
        await checkWallet();
        const c = await request({ action: 'challenge', user, choice, code: choice === 'enable' ? input.value.trim() : '' });
        if (!/^[a-zA-Z0-9_-]{24}$/.test(c.challenge) || !Number.isSafeInteger(c.expires) ||
            !(choice === 'enable' ? /^[1-9]\d{0,15}$/.test(c.chat) : c.chat === '-')) throw new Error('invalid challenge');
        // Only sign the exact locally reconstructed off-chain intent.
        const expected = ['damla.website', 'Stellar testnet', user, choice + ' Telegram notifications', c.chat, c.challenge, c.expires].join('\n');
        if (expected !== c.message) throw new Error('invalid intent');
        await checkWallet();
        const result = await W.api.signMessage(expected, { address: user, networkPassphrase: W.passphrase('testnet') });
        if (result.error || !result.signedMessage || result.signerAddress !== user) throw new Error('declined');
        await checkWallet();
        const signature = typeof result.signedMessage === 'string' ? result.signedMessage : btoa(String.fromCharCode(...result.signedMessage));
        const done = await request({ action: 'verify', user, signature, challenge: c.challenge });
        status.textContent = t[done.enabled ? 6 : 7];
      } catch { status.textContent = t[8]; }
      finally { input.value = ''; on.disabled = off.disabled = false; }
    }
    on.onclick = () => update('enable');
    off.onclick = () => update('disable');
  }
  for (const event of ['damla:connected', 'damla:network', 'damla:language']) document.addEventListener(event, render);
  render();
})();
