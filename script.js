// shared header behavior: network toggle + wallet connect (Freighter)
(function () {
  var NET_KEY = 'damla-net';
  var API = window.DAMLA_API || '';

  var netSwitch = document.getElementById('net-switch');
  var net = 'testnet';
  try { net = localStorage.getItem(NET_KEY) || 'testnet'; } catch (e) {}
  if (net !== 'testnet' && net !== 'mainnet') net = 'testnet';

  function renderNet() {
    if (!netSwitch) return;
    netSwitch.querySelectorAll('button').forEach(function (b) {
      b.classList.toggle('on', b.dataset.net === net);
    });
    document.dispatchEvent(new CustomEvent('damla:network', { detail: { network: net } }));
  }

  if (netSwitch) {
    netSwitch.addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b || b.dataset.net === net) return;
      net = b.dataset.net;
      try { localStorage.setItem(NET_KEY, net); } catch (e2) {}
      renderNet();
    });
    renderNet();
  }

  var walletBtn = document.getElementById('wallet-connect');
  var connectedAddr = null;
  var api = window.freighterApi || null;
  var connection = null;
  var backgroundCheck = null;
  var revision = 0;

  window.damlaWallet = {
    get address() { return connectedAddr; },
    get network() { return net; },
    get api() { return api; },
    apiBase: API,
    connect: connect,
    refresh: refreshAddress,
    passphrase: function (n) {
      return (n || net) === 'mainnet'
        ? 'Public Global Stellar Network ; September 2015'
        : 'Test SDF Network ; September 2015';
    }
  };

  function shortAddr(a) { return a.slice(0, 4) + '…' + a.slice(-4); }

  function renderWallet() {
    if (!walletBtn) return;
    var L = window.damlaI18n;
    walletBtn.textContent = connectedAddr ? shortAddr(connectedAddr) : (L ? L.t('app.connect.button') : 'Connect wallet');
    walletBtn.classList.toggle('connected', Boolean(connectedAddr));
    walletBtn.title = connectedAddr || '';
    walletBtn.disabled = Boolean(connectedAddr);
  }

  function setAddress(address) {
    if (connectedAddr === address) return;
    connectedAddr = address;
    renderWallet();
    document.dispatchEvent(new CustomEvent('damla:connected', { detail: { address: address } }));
  }

  async function refreshAddress() {
    if (connection) return connection;
    if (!api || !walletBtn) return null;
    var check = ++revision, address = null;
    try {
      var allowed = await api.isAllowed();
      var result = allowed && allowed.isAllowed && !allowed.error ? await api.getAddress() : null;
      if (result && !result.error && result.address) address = result.address;
    } catch (e) {}
    if (check === revision) setAddress(address);
    return address;
  }

  async function requestWalletAccess() {
    if (!api) { window.open('https://freighter.app', '_blank', 'noopener'); return null; }
    try {
      var c = await api.isConnected();
      if (!c || !c.isConnected) { window.open('https://freighter.app', '_blank', 'noopener'); return null; }
      var access = await api.requestAccess();
      if (access && access.error) throw new Error(access.error.message || 'declined');
      var addr = access && access.address;
      if (!addr) return null;
      setAddress(addr);
      return addr;
    } catch (e) { return null; }
  }

  function connect() {
    if (connection) return connection;
    if (connectedAddr) return Promise.resolve(connectedAddr);
    ++revision;
    connection = requestWalletAccess().finally(function () { connection = null; });
    return connection;
  }

  function refreshInBackground() {
    if (!document.hidden && !backgroundCheck)
      backgroundCheck = refreshAddress().finally(function () { backgroundCheck = null; });
  }

  if (walletBtn) walletBtn.addEventListener('click', connect);
  if (api && walletBtn) {
    document.addEventListener('damla:language', renderWallet);
    document.addEventListener('visibilitychange', refreshInBackground);
    window.addEventListener('focus', refreshInBackground);
    setInterval(refreshInBackground, 3000);
    refreshInBackground();
  }
})();
