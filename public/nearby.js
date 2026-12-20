/* MileZero: hospitals near ANY place in Tamil Nadu.
   Data: OpenStreetMap (Nominatim for places and addresses, Overpass for hospitals).
   Drive time: OSRM public router (no live traffic). Map: Leaflet + OSM tiles.
   Results are grouped by drive time: within 5 min, 5-10, 10-20, then farther (hidden until asked). */
(function () {
  const TN = { s: 8.0, w: 76.2, n: 13.6, e: 80.4 };
  const GR = [
    { id: 1, max: 5, label: 'Within 5 min', c: '#0C8A58' },
    { id: 2, max: 10, label: '5 to 10 min', c: '#2F6FDE' },
    { id: 3, max: 20, label: '10 to 20 min', c: '#A96F00' },
    { id: 4, max: 1e9, label: 'Farther than 20 min', c: '#6B747C' }
  ];
  const grpOf = m => GR.find(g => m <= g.max);
  const ALIAS = {
    'kuniamuthur': 'Kuniyamuthur', 'kuniamuthoor': 'Kuniyamuthur', 'kuniyamuthoor': 'Kuniyamuthur',
    'kuniyamuthur': 'Kuniyamuthur', 'kuniamuthur coimbatore': 'Kuniyamuthur, Coimbatore'
  };
  const OPS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
  const q$ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const hav = (a, b, c, d) => { const r = Math.PI / 180, x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
  const inTN = (la, lo) => la >= TN.s && la <= TN.n && lo >= TN.w && lo <= TN.e;
  const mins = m => Math.max(1, Math.round(m));

  async function jget(url, opt, ms) {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms || 20000);
    try {
      const r = await fetch(url, Object.assign({}, opt, { signal: ac.signal }));
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }

  /* ---------- 1. place -> coordinates (Tamil Nadu only) ---------- */
  async function geocode(text) {
    text = text.trim();
    const ll = text.match(/^(-?\d{1,2}\.\d+)\s*[, ]\s*(-?\d{2,3}\.\d+)$/);
    if (ll) return [{ lat: +ll[1], lng: +ll[2], name: 'Pinned point', full: text }];
    const key = text.toLowerCase().replace(/\s+/g, ' ');
    const base = ALIAS[key] || text;
    const tries = [/tamil\s*nadu/i.test(base) ? base : base + ', Tamil Nadu', base];
    for (const t of tries) {
      const u = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&addressdetails=1&accept-language=en,ta&countrycodes=in&bounded=1&viewbox='
        + TN.w + ',' + TN.n + ',' + TN.e + ',' + TN.s + '&q=' + encodeURIComponent(t);
      const r = await jget(u);
      const ok = r.map(x => {
        const parts = (x.display_name || '').split(',').map(s => s.trim());
        return { lat: +x.lat, lng: +x.lon, name: x.name || parts[0], full: parts.slice(0, 4).join(', '), key: (x.name || parts[0]) + '|' + (+x.lat).toFixed(2) + (+x.lon).toFixed(2) };
      }).filter(x => inTN(x.lat, x.lng));
      const seen = new Set(), out = [];
      for (const x of ok) { if (!seen.has(x.key)) { seen.add(x.key); out.push(x); } }
      if (out.length) return out;
    }
    return [];
  }

  /* ---------- 2. hospitals around a point ---------- */
  async function overpass(lat, lng, R) {
    const q = '[out:json][timeout:25];(nwr["amenity"="hospital"](around:' + R + ',' + lat + ',' + lng + ');nwr["healthcare"="hospital"](around:' + R + ',' + lat + ',' + lng + '););out center tags 150;';
    let err;
    for (const ep of OPS) {
      try { const j = await jget(ep + '?data=' + encodeURIComponent(q), {}, 30000); return j.elements || []; } catch (e) { err = e; }
    }
    throw err || new Error('overpass');
  }
  function normalise(els, lat, lng) {
    const arr = [];
    for (const e of els) {
      const t = e.tags || {};
      const la = e.lat != null ? e.lat : e.center && e.center.lat, lo = e.lon != null ? e.lon : e.center && e.center.lon;
      if (la == null || lo == null) continue;
      const name = (t['name:en'] || t.name || '').trim();
      if (/veterinar|animal|\bpet\b|\bvet\b/i.test(name + ' ' + (t.healthcare || '') + ' ' + (t['healthcare:speciality'] || ''))) continue;
      arr.push({ id: e.type + e.id, name: name || 'Hospital (name not on map)', lat: la, lng: lo, t: t, km: hav(lat, lng, la, lo) });
    }
    arr.sort((a, b) => a.km - b.km);
    const out = [];
    for (const h of arr) {
      const k = h.name.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (out.some(o => hav(o.lat, o.lng, h.lat, h.lng) < (k && k === o.name.toLowerCase().replace(/[^a-z0-9]/g, '') ? .3 : .04))) continue;
      out.push(h);
    }
    return out;
  }

  /* ---------- 3. real road drive time (OSRM) with an honest fallback ---------- */
  async function driveTimes(lat, lng, hs) {
    try {
      const coords = [lng + ',' + lat].concat(hs.map(h => h.lng + ',' + h.lat)).join(';');
      const j = await jget('https://router.project-osrm.org/table/v1/driving/' + coords + '?sources=0&annotations=duration,distance', {}, 20000);
      if (j.code !== 'Ok') throw new Error(j.code);
      hs.forEach((h, i) => {
        const d = j.durations[0][i + 1], k = j.distances && j.distances[0][i + 1];
        if (d == null) { h.min = h.km * 1.4 / 28 * 60; h.road = h.km * 1.4; h.approx = true; }
        else { h.min = d / 60; h.road = k != null ? k / 1000 : h.km * 1.4; h.approx = false; }
      });
      return true;
    } catch (e) {
      hs.forEach(h => { h.min = h.km * 1.4 / 28 * 60; h.road = h.km * 1.4; h.approx = true; });
      return false;
    }
  }

  /* ---------- 4. addresses: map tags first, else reverse geocode (1 request per second) ---------- */
  function tagAddr(t) {
    if (t['addr:full']) return { text: t['addr:full'], good: true };
    const street = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ');
    const loc = t['addr:suburb'] || t['addr:neighbourhood'] || t['addr:place'] || t['addr:quarter'];
    const city = t['addr:city'] || t['addr:town'] || t['addr:village'] || t['addr:subdistrict'] || t['addr:district'];
    const text = [street, loc, city, t['addr:postcode']].filter(Boolean).join(', ');
    return { text: text, good: !!(street || loc) && !!(city || t['addr:postcode']) };
  }
  function fmtRev(j) {
    const a = (j && j.address) || {};
    const road = a.road || a.pedestrian || a.path, area = a.neighbourhood || a.suburb || a.residential || a.hamlet || a.village;
    const city = a.city || a.town || a.municipality || a.county;
    const parts = [a.house_number && road ? a.house_number + ' ' + road : road, area, city, a.state_district, a.postcode].filter(Boolean);
    const seen = new Set();
    return parts.filter(p => { const k = p.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }).join(', ');
  }
  let tok = 0;
  const rq = []; let rbusy = false; const rcache = new Map();
  function revAddr(h) { return new Promise(res => { rq.push({ h: h, res: res, tk: tok }); pump(); }); }
  async function pump() {
    if (rbusy) return; rbusy = true;
    while (rq.length) {
      const it = rq.shift(); const h = it.h;
      if (it.tk !== tok) { it.res(null); continue; }
      const k = h.lat.toFixed(5) + ',' + h.lng.toFixed(5);
      try {
        if (!rcache.has(k)) {
          const j = await jget('https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&accept-language=en&lat=' + h.lat + '&lon=' + h.lng);
          rcache.set(k, fmtRev(j)); await sleep(1100);
        }
        it.res(rcache.get(k));
      } catch (e) { it.res(null); await sleep(1100); }
    }
    rbusy = false;
  }
  function ensureAddr(h) {
    if (h.addrP) return h.addrP;
    const ta = tagAddr(h.t);
    h.addr = ta.text; h.addrSrc = 'tags';
    if (ta.good) { h.addrP = Promise.resolve(h.addr); return h.addrP; }
    h.addrP = revAddr(h).then(r => { if (r) { h.addr = r; h.addrSrc = 'reverse'; } return h.addr; });
    return h.addrP;
  }

  /* ---------- 5. the search ---------- */
  let S = null;            // current state {origin, hs, showFar}
  let alts = [];
  function setStat(s, bad) { const e = q$('#nbStat'); if (e) { e.textContent = s; e.style.color = bad ? 'var(--no)' : ''; } }

  async function run(origin) {
    const my = ++tok;
    setStat('Finding hospitals near ' + origin.name + '…');
    const steps = [10000, 20000, 35000];
    let list = [];
    for (const R of steps) {
      const els = await overpass(origin.lat, origin.lng, R);
      if (my !== tok) return null;
      list = normalise(els, origin.lat, origin.lng);
      if (list.length >= 4) break;
    }
    if (!list.length) { S = { origin: origin, hs: [], showFar: false }; render(); setStat('No hospitals are mapped within 35 km of ' + origin.name + '. Call 108 or 112.', true); return S; }
    const cand = list.slice(0, 24);
    setStat('Checking drive times…');
    const routed = await driveTimes(origin.lat, origin.lng, cand);
    if (my !== tok) return null;
    cand.sort((a, b) => a.min - b.min);
    cand.forEach((h, i) => { h.i = i + 1; h.g = grpOf(h.min); });
    S = { origin: origin, hs: cand, showFar: false, routed: routed };
    render();
    const n5 = cand.filter(h => h.min <= 5).length, n10 = cand.filter(h => h.min <= 10).length, n20 = cand.filter(h => h.min <= 20).length;
    setStat(n5 + ' within 5 min · ' + n10 + ' within 10 min · ' + n20 + ' within 20 min' + (routed ? '' : ' · drive times approximate (routing service unavailable)'));
    // fill addresses for the nearest visible ones, nearest first
    visible().slice(0, 10).forEach(h => ensureAddr(h).then(() => { if (my === tok) paintAddr(h); }));
    return S;
  }

  function visible() {
    if (!S) return [];
    const near = S.hs.filter(h => h.min <= 20);
    if (S.showFar) return S.hs.filter(h => h.min <= 60).slice(0, 14);
    return near.length ? near : S.hs.slice(0, 3);   // never default to the far ones
  }

  /* ---------- rendering ---------- */
  const dirUrl = (o, h) => 'https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=' + o.lat + ',' + o.lng + '&destination=' + h.lat + ',' + h.lng;
  const phoneOf = h => ((h.t.phone || h.t['contact:phone'] || '').split(/[;,]/)[0] || '').trim();
  function card(h) {
    const g = h.g, ph = phoneOf(h), chips = [];
    if (h.t.emergency === 'yes') chips.push('Emergency listed');
    if (/government|public/i.test(h.t['operator:type'] || '')) chips.push('Government');
    const addr = h.addr ? esc(h.addr) : '<i>Looking up address…</i>';
    return '<article class="nb-card" id="nbc' + h.i + '" data-i="' + h.i + '"><div class="nb-n" style="background:' + g.c + '">' + h.i + '</div><div class="nb-b">'
      + '<strong>' + esc(h.name) + '</strong>'
      + '<div class="nb-t"><b style="color:' + g.c + '">' + (h.approx ? '~' : '') + mins(h.min) + ' min</b> by road · ' + h.road.toFixed(1) + ' km' + (h.approx ? ' <small>(approx.)</small>' : '') + '</div>'
      + '<div class="nb-a" id="nba' + h.i + '">' + addr + '</div>'
      + (chips.length ? '<div class="nb-chips">' + chips.map(c => '<span>' + c + '</span>').join('') + '</div>' : '')
      + '<div class="nb-btns"><button data-act="dir" data-i="' + h.i + '">Directions</button>'
      + (ph ? '<button data-act="call" data-i="' + h.i + '">Call ' + esc(ph) + '</button>' : '<button disabled title="No phone number on the map. Call 108.">No phone listed</button>')
      + '<button data-act="copy" data-i="' + h.i + '">Copy address</button></div></div></article>';
  }
  function paintAddr(h) {
    const e = q$('#nba' + h.i); if (!e) return;
    e.innerHTML = h.addr ? esc(h.addr) : '<i>Address not on the map. Use Directions (exact pin).</i>';
  }
  function render() {
    const box = q$('#nbList'); if (!box) return;
    if (!S) { box.innerHTML = ''; return; }
    if (!S.hs.length) { box.innerHTML = '<p class="mut">No hospitals found. Call 108 or 112.</p>'; draw(); return; }
    const vis = visible(), far = S.hs.length - S.hs.filter(h => h.min <= 20).length;
    let html = '<p class="nb-from">Showing hospitals near <b>' + esc(S.origin.name) + '</b>' + (S.origin.full && S.origin.full !== S.origin.name ? ' <span class="mut">(' + esc(S.origin.full) + ')</span>' : '') + '</p>';
    if (!S.hs.some(h => h.min <= 20)) html += '<p class="note">No hospital is mapped within 20 minutes. These are the 3 nearest.</p>';
    for (const g of GR) {
      const items = vis.filter(h => h.g === g);
      if (!items.length) continue;
      html += '<section class="nb-grp"><h4><span class="nb-dot" style="background:' + g.c + '"></span>' + g.label + ' <small>' + items.length + '</small></h4>' + items.map(card).join('') + '</section>';
    }
    if (far > 0 && S.hs.some(h => h.min <= 20)) html += '<button class="hbtn nb-far" id="nbFar">' + (S.showFar ? 'Hide farther hospitals' : 'Show ' + far + ' farther hospital' + (far > 1 ? 's' : '') + ' (20+ min)') + '</button>';
    box.innerHTML = html;
    draw();
  }

  /* ---------- map ---------- */
  let map = null, layer = null, pending = false;
  const consoleOn = () => !!q$('#v-console') && q$('#v-console').classList.contains('on');
  function ensureMap() {
    if (map || !window.L) return !!map;
    map = L.map('nbMap', { scrollWheelZoom: false }).setView([11.1, 78.6], 7);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
    layer = L.layerGroup().addTo(map);
    map.on('click', () => map.scrollWheelZoom.enable());
    return true;
  }
  const pin = (n, c, you) => L.divIcon({ className: '', iconSize: you ? [22, 22] : [30, 30], iconAnchor: you ? [11, 11] : [15, 15], html: you ? '<div class="nb-you"></div>' : '<div class="nb-pin" style="background:' + c + '">' + n + '</div>' });
  function draw() {
    if (!S) return;
    if (!consoleOn()) { pending = true; return; }
    if (!ensureMap()) return;
    pending = false;
    map.invalidateSize();
    layer.clearLayers();
    const o = S.origin, pts = [[o.lat, o.lng]];
    L.marker([o.lat, o.lng], { icon: pin('', '', true), zIndexOffset: 1000, title: o.name }).addTo(layer);
    visible().forEach(h => {
      L.marker([h.lat, h.lng], { icon: pin(h.i, h.g.c), title: h.name }).addTo(layer).on('click', () => {
        const el = q$('#nbc' + h.i); if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.classList.add('hi'); setTimeout(() => el.classList.remove('hi'), 1600); }
      });
      pts.push([h.lat, h.lng]);
    });
    // fit only the hospitals actually shown (nearest cluster), never the far ones unless the user asked
    map.fitBounds(L.latLngBounds(pts), { padding: [36, 36], maxZoom: 15 });
  }

  /* ---------- UI wiring ---------- */
  async function search(text) {
    text = (text || '').trim(); if (!text) return null;
    q$('#nbAlts').innerHTML = '';
    setStat('Looking for “' + text + '” in Tamil Nadu…');
    try {
      const found = await geocode(text);
      if (!found.length) { setStat('Could not find “' + text + '” in Tamil Nadu. Try the nearest town, a landmark, or tap “Use my location”.', true); return null; }
      alts = found;
      if (found.length > 1) q$('#nbAlts').innerHTML = '<span class="mut">Did you mean:</span> ' + found.slice(0, 5).map((f, i) => '<button class="hbtn" data-alt="' + i + '">' + esc(f.full) + '</button>').join('');
      return await run(found[0]);
    } catch (e) { setStat('Could not reach the map services. Check your internet, or call 108/112.', true); return null; }
  }
  function useGps() {
    if (!navigator.geolocation) { setStat('This device cannot share its location. Type a place instead.', true); return Promise.resolve(null); }
    setStat('Getting your location…');
    return new Promise(res => navigator.geolocation.getCurrentPosition(
      async p => {
        try { q$('#nbAlts').innerHTML = ''; res(await run({ lat: p.coords.latitude, lng: p.coords.longitude, name: 'your location', full: '' })); }
        catch (e) { setStat('Could not reach the map services. Call 108/112.', true); res(null); }
      },
      () => { setStat('Location permission was blocked. Type a place instead.', true); res(null); },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 }));
  }
  function wire() {
    const f = q$('#nbForm'); if (!f) return;
    f.onsubmit = e => { e.preventDefault(); search(q$('#nbQ').value); };
    q$('#nbGps').onclick = useGps;
    q$('#nbAlts').onclick = e => { const b = e.target.closest('[data-alt]'); if (!b) return; const o = alts[+b.dataset.alt]; q$('#nbQ').value = o.name; run(o).catch(() => setStat('Could not reach the map services.', true)); };
    q$('#nbList').onclick = async e => {
      if (e.target.closest('#nbFar')) { S.showFar = !S.showFar; render(); visible().slice(0, 14).forEach(h => ensureAddr(h).then(() => paintAddr(h))); return; }
      const b = e.target.closest('button[data-act]'); if (!b || !S) return;
      const h = S.hs.find(x => x.i === +b.dataset.i); if (!h) return;
      if (b.dataset.act === 'dir') { const u = dirUrl(S.origin, h); const w = window.open(u, '_blank', 'noopener'); if (!w) location.href = u; }
      else if (b.dataset.act === 'call') { const p = phoneOf(h); if (window.openDial) openDial(p, 'Call ' + h.name + '?', false); else location.href = 'tel:' + p.replace(/[^\d+]/g, ''); }
      else if (b.dataset.act === 'copy') {
        await ensureAddr(h); paintAddr(h);
        const txt = h.name + (h.addr ? ', ' + h.addr : '') + ' (' + h.lat.toFixed(5) + ', ' + h.lng.toFixed(5) + ')';
        try { await navigator.clipboard.writeText(txt); toast('Address copied'); } catch (err) { toast(txt, 6000); }
      }
    };
  }

  /* ---------- Mile (voice guide) hook ---------- */
  const W = {
    en: { wait: 'Looking for hospitals nearby…', fail: 'I could not load hospital data right now. Call 108 or 112, or try again.', nf: 'I could not find that place in Tamil Nadu. Try a nearby town or landmark.', none: 'No hospital is mapped near there. Call 108 or 112.' },
    ta: { wait: 'அருகிலுள்ள மருத்துவமனைகளைத் தேடுகிறேன்…', fail: 'இப்போது மருத்துவமனைத் தரவை ஏற்ற முடியவில்லை. 108 அல்லது 112 அழையுங்கள்.', nf: 'அந்த இடத்தைத் தமிழ்நாட்டில் கண்டுபிடிக்க முடியவில்லை. அருகிலுள்ள நகரம் அல்லது அடையாளத்தைச் சொல்லுங்கள்.', none: 'அங்கு அருகில் மருத்துவமனை பதிவு இல்லை. 108 அல்லது 112 அழையுங்கள்.' },
    hi: { wait: 'पास के अस्पताल खोज रहा हूँ…', fail: 'अभी अस्पताल का डेटा नहीं मिल सका। 108 या 112 पर कॉल करें।', nf: 'तमिलनाडु में वह जगह नहीं मिली। पास का शहर या कोई पहचान बताइए।', none: 'वहाँ पास कोई अस्पताल दर्ज नहीं है। 108 या 112 पर कॉल करें।' }
  };
  function parse(q, kmNum) {
    if (kmNum || /\bkm\b|kilomet|கிலோமீட்டர்|किलोमीटर/i.test(q)) return null;
    if (!/hospital|clinic|medical|emergency|மருத்துவமனை|அஸ்பத்திரி|अस्पताल|हॉस्पिटल/i.test(q)) return null;
    let m, place = null;
    if (/[\u0B80-\u0BFF]/.test(q)) { m = q.match(/^(.+?)\s*(?:அருகில்|அருகே|பக்கத்தில்|அருகிலுள்ள|பகுதியில்)\s/); if (m) place = m[1]; if (!place && /என் அருகில்|எனது அருகில்|இங்கே/.test(q)) place = ''; }
    else if (/[\u0900-\u097F]/.test(q)) { m = q.match(/^(.+?)\s*(?:के पास|के नज़दीक|के नजदीक|के आसपास|के करीब|में)\s/); if (m) place = m[1]; if (!place && /मेरे पास|यहाँ|आसपास/.test(q)) place = ''; }
    else {
      m = q.match(/\b(?:near(?:by| to)?|around|close to|in|at)\s+(.+?)[\s?.!]*$/i);
      if (m) place = m[1];
      else if (/\bnear me\b|\bnearby\b|\baround me\b|\bmy location\b|\bnearest hospital\b/i.test(q)) place = '';
    }
    if (place == null) return null;
    place = place.replace(/\b(the|a|any|hospital|hospitals|clinic|emergency|please)\b/gi, ' ').replace(/மருத்துவமனை|अस्पताल/g, ' ').replace(/\s+/g, ' ').trim();
    if (/^(me|my location|here|my place|my area)$/i.test(place)) place = '';
    if (/^(km|kilomet)/i.test(place) || /^\d{1,2}$/.test(place)) return null;
    return { place: place };
  }
  function say(lang, key) { return (W[lang] || W.en)[key]; }
  async function mile(np, lang) {
    let st;
    if (np.place) {
      const found = await geocode(np.place);
      if (!found.length) return { text: say(lang, 'nf') };
      q$('#nbQ') && (q$('#nbQ').value = np.place);
      st = await run(found[0]);
    } else { st = await useGps(); }
    if (!st) return { text: say(lang, 'fail') };
    if (!st.hs.length) return { text: say(lang, 'none') };
    const top = visible().slice(0, 3), a = top[0];
    await Promise.race([ensureAddr(a), sleep(3500)]); paintAddr(a);
    const o = st.origin.name, ad = a.addr || '';
    const km1 = a.road.toFixed(1), m1 = mins(a.min);
    const rest = top.slice(1);
    let t;
    if (lang === 'ta') t = o + ' அருகில் உள்ள மருத்துவமனை: ' + a.name + ', சுமார் ' + m1 + ' நிமிடம், ' + km1 + ' கி.மீ.' + (ad ? ' முகவரி: ' + ad + '.' : '') + (rest.length ? ' அடுத்து: ' + rest.map(h => h.name + ', ' + mins(h.min) + ' நிமிடம்').join('; ') + '.' : '') + ' முதலில் 108 அல்லது 112 அழையுங்கள்.';
    else if (lang === 'hi') t = o + ' के पास का अस्पताल: ' + a.name + ', लगभग ' + m1 + ' मिनट, ' + km1 + ' किमी।' + (ad ? ' पता: ' + ad + '।' : '') + (rest.length ? ' आगे: ' + rest.map(h => h.name + ', ' + mins(h.min) + ' मिनट').join('; ') + '।' : '') + ' पहले 108 या 112 पर कॉल करें।';
    else t = 'Nearest to ' + o + ': ' + a.name + ', about ' + m1 + ' minutes by road (' + km1 + ' km).' + (ad ? ' Address: ' + ad + '.' : '') + (rest.length ? ' Next: ' + rest.map(h => h.name + ', ' + mins(h.min) + ' min').join('; ') + '.' : '') + ' Call 108 or 112 first in an emergency.';
    return { text: t };
  }

  window.NEAR = {
    parse: parse, say: say, mile: mile, search: search,
    onShow: function () { if (!consoleOn()) return; setTimeout(() => { if (map) map.invalidateSize(); if (pending || (S && !map)) draw(); }, 80); },
    focus: function () { const s = q$('#c-near'); if (s) s.scrollIntoView({ behavior: 'smooth' }); }
  };
  document.addEventListener('DOMContentLoaded', wire);
  if (document.readyState !== 'loading') wire();
  if (consoleOn()) NEAR.onShow();
})();
