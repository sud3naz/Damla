// Independent browser check before the single Freighter authorization.
// The static site pins network and asset identities and decodes every XDR.
(function (root) {
  'use strict';
  var NETS = {
    testnet: { passphrase: 'Test SDF Network ; September 2015', horizon: 'https://horizon-testnet.stellar.org', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
    mainnet: { passphrase: 'Public Global Stellar Network ; September 2015', horizon: 'https://horizon.stellar.org', issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' }
  };
  var UNITS = { minutes: 60, hours: 3600, days: 86400, weeks: 604800 };
  function insist(ok, message) { if (!ok) throw new Error('Plan verification failed: ' + message); }
  function stroops(value) {
    var s = String(value);
    insist(/^\d+(\.\d{1,7})?$/.test(s), 'invalid amount');
    var p = s.split('.');
    return BigInt(p[0]) * 10000000n + BigInt((p[1] || '').padEnd(7, '0'));
  }
  function hex(bytes) { return Array.from(bytes, function (v) { return v.toString(16).padStart(2, '0'); }).join(''); }
  function signatureBytes(sig) {
    var s = typeof sig.signature === 'function' ? sig.signature() : sig.signature;
    return s instanceof Uint8Array ? s : (typeof s.toBytes === 'function' ? s.toBytes() : s.value);
  }
  function isPlainSignerOp(op, source, hash, weight) {
    if (op.type !== 'setOptions' || (op.source || source) !== source || !op.signer ||
        hex(op.signer.preAuthTx || []) !== hash || op.signer.weight !== weight) return false;
    return Object.keys(op).every(function (key) {
      return key === 'type' || key === 'source' || key === 'signer' || op[key] == null;
    });
  }
  function cleanPreconditions(tx) {
    return !tx.ledgerBounds && !tx.minAccountSequenceLedgerGap && !(tx.extraSigners || []).length;
  }
  function txFromXdr(sdk, xdr, net) { return new sdk.Transaction(xdr, net.passphrase); }
  function asset(value, sdk) {
    if (value == null || value === 'native' || value === 'XLM') return { code: 'XLM', issuer: null };
    if (typeof value === 'string') { var parts = value.split(':'); insist(parts.length === 2, 'ambiguous asset'); value = { code: parts[0], issuer: parts[1] }; }
    insist(value && typeof value === 'object', 'invalid asset');
    if (value.code === 'XLM' && value.issuer === null) return { code: 'XLM', issuer: null };
    insist(/^[a-zA-Z0-9]{1,12}$/.test(value.code) && sdk.StrKey.isValidEd25519PublicKey(value.issuer || ''), 'invalid asset code or issuer');
    return { code: value.code, issuer: value.issuer };
  }
  function assetKey(a) { return a.issuer ? a.code + ':' + a.issuer : 'native'; }
  function sameAsset(a, b) { return a.isNative() ? !b.issuer : a.code === b.code && a.issuer === b.issuer; }
  // Derive each amount from the user's inputs, independently of the server.
  // The last asset absorbs any fraction of a stroop lost to rounding.
  function allocateBasket(basket, amount, sdk) {
    insist(Array.isArray(basket) && [2, 3].includes(basket.length), 'invalid basket size');
    var total = stroops(amount), remaining = total, sum = 0;
    var seen = new Set();
    var legs = basket.map(function (input, index) {
      insist(input && input.destinationAsset && Number.isInteger(input.percent) && input.percent > 0 && input.percent < 100, 'invalid basket allocation');
      var destination = asset(input.destinationAsset, sdk || root.StellarSdk);
      var key = assetKey(destination);
      insist(!seen.has(key) && key !== 'USDC:' + NETS.testnet.issuer, 'duplicate asset or payment token');
      seen.add(key);
      sum += input.percent;
      var units = index === basket.length - 1 ? remaining : total * BigInt(input.percent) / 100n;
      insist(units > 0n, 'empty basket allocation');
      remaining -= units;
      return { destinationAsset: destination, percent: input.percent, amount: String(units / 10000000n) + '.' + String(units % 10000000n).padStart(7, '0') };
    });
    insist(sum === 100, 'allocations must total 100%');
    return legs;
  }

  function verifyLegs(draft, intent, options, sdk) {
    var basket = intent.basket != null;
    insist(basket === (draft.basket != null), 'basket mode changed');
    var inputs = basket ? allocateBasket(intent.basket, intent.amount, sdk) : [intent];
    var legs = basket ? draft.basket : [draft];
    var quotes = basket ? options.basketQuotes : [options];
    if (basket) {
      insist(intent.network === 'testnet', 'basket is testnet only');
      insist(Array.isArray(legs) && legs.length === inputs.length, 'basket size changed');
      insist(Array.isArray(quotes) && quotes.length === inputs.length, 'missing independent basket quote');
    }
    return inputs.map(function (input, index) {
      var leg = legs[index], independent = quotes[index];
      var destination = asset(input.destinationAsset, sdk);
      var path = (leg.path || []).map(function (a) { return asset(a, sdk); });
      insist(path.length <= 5, 'invalid purchase path');
      insist(assetKey(asset(leg.destinationAsset, sdk)) === assetKey(destination), 'destination asset changed');
      if (basket) {
        insist(leg.destinationAsset && leg.percent === input.percent && stroops(leg.amount) === stroops(input.amount), 'basket allocation changed');
        insist(independent.routeAmount && Array.isArray(independent.path), 'missing independent basket route');
      }
      if (independent.path) insist(independent.path.length === path.length && independent.path.every(function (a, i) { return assetKey(asset(a, sdk)) === assetKey(path[i]); }), 'independent path differs');
      var quote = basket ? independent.amount : independent.quoteAmount || independent.quoteXlm;
      var floor = stroops(leg.destMin);
      var expectedFloor = stroops(quote) * 100n / BigInt(100 + Number(intent.ceiling));
      insist(stroops(quote) > 0n && floor > 0n && floor >= expectedFloor, 'price floor is lower than the independent Horizon quote allows; retry if the market moved');
      if (independent.routeAmount != null) insist(stroops(independent.routeAmount) >= floor, 'approved route cannot satisfy the reviewed price floor');
      return { destinationAsset: destination, path: path, amount: input.amount, percent: input.percent, floorAmount: String(leg.destMin), quoteAmount: String(independent.routeAmount || quote) };
    });
  }
  function verifyDraft(draft, intent, options) {
    options = options || {};
    var sdk = options.sdk || root.StellarSdk;
    insist(sdk && sdk.Transaction && sdk.Keypair, 'Stellar verifier unavailable');
    var net = NETS[intent.network];
    insist(net && draft.network === intent.network, 'wrong network');
    insist(draft.mode === 'single' && draft.user === intent.user, 'wrong plan owner or mode');
    insist(sdk.StrKey.isValidEd25519PublicKey(draft.channel), 'invalid channel');
    var count = Number(intent.count), period = Number(intent.every) * UNITS[intent.unit];
    insist(Number.isInteger(count) && count >= 2 && count <= 18, 'invalid purchase count');
    insist(Number.isSafeInteger(period) && period >= (intent.network === 'testnet' ? 60 : 3600), 'invalid cadence');
    insist(Number(draft.count) === count && Number(draft.periodSeconds) === period && Number(draft.ceiling) === Number(intent.ceiling), 'plan terms changed');
    insist(stroops(draft.amount) === stroops(intent.amount), 'purchase amount changed');
    var t0 = Number(draft.t0), now = Number(options.now || Math.floor(Date.now() / 1000));
    var intendedFirst = intent.start ? Math.max(now, Number(intent.start)) : now;
    insist(Number.isSafeInteger(t0) && t0 >= intendedFirst - 120 && t0 <= intendedFirst + 180, 'first purchase time changed');
    insist(Array.isArray(draft.txs) && draft.txs.length === count && draft.cleanup && draft.authorization, 'incomplete transaction set');
    var legs = verifyLegs(draft, intent, options, sdk);
    var startSeq = BigInt(draft.startSeq);
    var channel = sdk.Keypair.fromPublicKey(draft.channel);
    var hashes = [];
    draft.txs.forEach(function (item, i) {
      var tx = txFromXdr(sdk, item.xdr, net);
      var hash = hex(tx.hash());
      var min = t0 + i * period, max = t0 + (i + 2) * period;
      insist(item.idx === i + 1 && item.hash === hash && tx.source === draft.channel, 'purchase source or hash changed');
      insist(BigInt(tx.sequence) === startSeq + BigInt(i + 1) && BigInt(item.seq) === BigInt(tx.sequence), 'purchase sequence changed');
      insist(BigInt(tx.minAccountSequence || -1) === startSeq && BigInt(tx.minAccountSequenceAge || 0) === BigInt(i === 0 ? 0 : period) && cleanPreconditions(tx), 'purchase preconditions changed');
      insist(Number(tx.timeBounds.minTime) === min && Number(tx.timeBounds.maxTime) === max && Number(item.minTime) === min && Number(item.maxTime) === max && Number(item.minSeqAge) === (i === 0 ? 0 : period), 'purchase window changed');
      insist(tx.operations.length === legs.length, 'unexpected purchase operation');
      if (intent.basket) insist(BigInt(tx.fee) === 100n * BigInt(legs.length), 'unexpected basket fee');
      legs.forEach(function (leg, index) {
        var op = tx.operations[index];
        insist(op.type === 'pathPaymentStrictSend' && op.source === intent.user && op.destination === intent.user, 'payment direction changed');
        insist(op.sendAsset.code === 'USDC' && op.sendAsset.issuer === net.issuer && sameAsset(op.destAsset, leg.destinationAsset) && op.path.length === leg.path.length && op.path.every(function (a, i) { return sameAsset(a, leg.path[i]); }), 'payment asset or route changed');
        insist(stroops(op.sendAmount) === stroops(leg.amount) && stroops(op.destMin) === stroops(leg.floorAmount), 'payment amount or floor changed');
      });
      insist(tx.signatures.length === 1 && channel.verify(tx.hash(), signatureBytes(tx.signatures[0])), 'channel signature missing');
      hashes.push(hash);
    });
    var cleanup = txFromXdr(sdk, draft.cleanup.xdr, net);
    var cleanupHash = hex(cleanup.hash());
    insist(draft.cleanup.hash === cleanupHash && cleanup.source === draft.channel, 'cleanup source or hash changed');
    insist(BigInt(cleanup.sequence) === startSeq + BigInt(count + 1) && BigInt(cleanup.minAccountSequence || -1) === startSeq && !cleanup.minAccountSequenceAge && cleanPreconditions(cleanup), 'cleanup preconditions changed');
    insist(Number(cleanup.timeBounds.minTime) === 0 && Number(cleanup.timeBounds.maxTime) === 0, 'cleanup cannot run immediately');
    insist(cleanup.operations.length === count || cleanup.operations.length === count + 1, 'unexpected cleanup operation');
    hashes.forEach(function (hash, i) { insist(cleanup.operations[i].source === intent.user && isPlainSignerOp(cleanup.operations[i], intent.user, hash, 0), 'cleanup does not remove an exact purchase signer'); });
    if (cleanup.operations.length === count + 1) {
      var merge = cleanup.operations[count];
      insist(merge.type === 'accountMerge' && (!merge.source || merge.source === draft.channel) && sdk.StrKey.isValidEd25519PublicKey(merge.destination), 'unexpected cleanup operation');
    }
    insist(cleanup.signatures.length === 1 && channel.verify(cleanup.hash(), signatureBytes(cleanup.signatures[0])), 'cleanup channel signature missing');
    hashes.push(cleanupHash);
    var setup = txFromXdr(sdk, draft.authorization.xdr, net);
    insist(setup.source === intent.user && draft.authorization.hash === hex(setup.hash()), 'setup hash or source changed');
    insist(setup.operations.length === count + 1 && setup.signatures.length === 0 && !setup.minAccountSequence && !setup.minAccountSequenceAge && cleanPreconditions(setup), 'unexpected setup authorization');
    insist(BigInt(setup.fee) === BigInt(count + 1) * BigInt(intent.network === 'testnet' ? 100 : 1000), 'unexpected wallet setup fee');
    insist(Number(setup.timeBounds.minTime) === 0 && Number(setup.timeBounds.maxTime) <= now + 1200 && Number(setup.timeBounds.maxTime) > now, 'unexpected setup expiry');
    var weight = setup.operations[0].signer && setup.operations[0].signer.weight;
    insist(Number.isInteger(weight) && weight >= 1 && weight <= 255, 'invalid signer weight');
    if (options.signerWeight != null) insist(weight >= options.signerWeight, 'authorization signer weight is below independent account thresholds');
    hashes.forEach(function (hash, i) { insist(isPlainSignerOp(setup.operations[i], intent.user, hash, weight), 'setup does not authorize an exact reviewed transaction'); });
    return { network: intent.network, user: intent.user, count: count, amount: String(intent.amount), firstTime: t0, periodSeconds: period, basket: intent.basket ? legs : null, setupFee: String(setup.fee), destinationAsset: legs[0].destinationAsset, path: legs[0].path, floorAmount: legs[0].floorAmount, quoteAmount: legs[0].quoteAmount, floorXlm: legs[0].floorAmount, quoteXlm: legs[0].quoteAmount, reserveXlm: (count + 1) * 0.5, setupHash: hex(setup.hash()) };
  }
  async function trustedQuote(network, amount, destinationValue, fixedPath, user) {
    var sdk = root.StellarSdk;
    var destination = asset(destinationValue, sdk);
    var net = NETS[network];
    insist(net, 'wrong network');
    var u = new URL('/paths/strict-send', net.horizon);
    u.searchParams.set('source_asset_type', 'credit_alphanum4');
    u.searchParams.set('source_asset_code', 'USDC');
    u.searchParams.set('source_asset_issuer', net.issuer);
    u.searchParams.set('source_amount', String(amount));
    u.searchParams.set('destination_assets', assetKey(destination));
    var response = await fetch(u.toString());
    insist(response.ok, 'independent Horizon quote unavailable');
    var data = await response.json();
    var routes = data._embedded.records.filter(function (r) {
      if (!Array.isArray(r.path) || r.path.length > 5) return false;
      if (r.destination_asset_type && (destination.issuer ? r.destination_asset_code !== destination.code || r.destination_asset_issuer !== destination.issuer : r.destination_asset_type !== 'native')) return false;
      return /^\d+(\.\d{1,7})?$/.test(r.destination_amount) && stroops(r.destination_amount) > 0n;
    });
    routes.sort(function (a, b) { var x = stroops(a.destination_amount), y = stroops(b.destination_amount); return x === y ? 0 : x > y ? -1 : 1; });
    // Older callers omitted a destination and only ever approved a direct XLM route.
    var path = fixedPath || (destinationValue == null ? [] : null);
    var route = routes.find(function (r) {
      return !path || r.path.length === path.length && r.path.every(function (a, i) {
        return assetKey(asset(a.asset_type === 'native' ? 'native' : { code: a.asset_code, issuer: a.asset_issuer }, sdk)) === assetKey(asset(path[i], sdk));
      });
    });
    insist(route, 'approved USDC purchase path unavailable');
    // A server must not lower the market reference by choosing a poor route.
    var best = destinationValue == null ? route : routes[0];

    var signerWeight = null;
    if (user) {
      insist(sdk.StrKey.isValidEd25519PublicKey(user), 'invalid wallet');
      var accountResponse = await fetch(new URL('/accounts/' + encodeURIComponent(user), net.horizon).toString());
      insist(accountResponse.ok, 'independent wallet thresholds unavailable');
      var account = await accountResponse.json();
      var high = Number(account.thresholds && account.thresholds.high_threshold || 0);
      var medium = Number(account.thresholds && account.thresholds.med_threshold || 0);
      var master = (account.signers || []).find(function (signer) { return signer.key === user; });
      insist(master && Number(master.weight) >= high, 'wallet cannot approve this setup alone');
      signerWeight = Math.max(1, high, medium);
    }
    var networkTime = Date.parse(response.headers.get('Date') || '');
    return { signerWeight: signerWeight, amount: best.destination_amount, routeAmount: route.destination_amount, path: route.path.map(function (a) { return asset(a.asset_type === 'native' ? 'native' : { code: a.asset_code, issuer: a.asset_issuer }, sdk); }), now: Number.isFinite(networkTime) ? Math.floor(networkTime / 1000) : Math.floor(Date.now() / 1000) };
  }
  root.damlaReview = { allocateBasket: allocateBasket, verifyDraft: verifyDraft, trustedQuote: trustedQuote };
})(typeof window !== 'undefined' ? window : globalThis);
