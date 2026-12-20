// Fungsi data saham (dipakai fungsi API Vercel dan scripts/scan.js)
const http = require('http'), fs = require('fs'), path = require('path');
const A = require('./analysis.js');
const DATA = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : __dirname;
const PORT = process.env.PORT || 3000;
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36' };
const cache = new Map();

const get = (u, opt = {}) => fetch(u, { ...opt, headers: { ...UA, ...(opt.headers || {}) }, signal: AbortSignal.timeout(15000) });
async function cached(key, ttl, fn) {
  const c = cache.get(key);
  if (c && Date.now() - c.t < ttl) return c.v;
  const v = await fn();
  cache.set(key, { t: Date.now(), v });
  if (cache.size > 400) cache.delete(cache.keys().next().value);
  return v;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
function readJson(f, d) { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')); } catch (e) { return d; } }
function writeJson(f, v) { try { fs.writeFileSync(path.join(DATA, f), JSON.stringify(v)); } catch (e) { console.log('Gagal simpan', f, e.message); } }

// ---------- Data harga ----------
async function getChart(sym, range, interval) {
  const yf = sym.startsWith('^') ? sym : sym + '.JK';
  const u = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yf)}?range=${range}&interval=${interval}`;
  const r = await get(u);
  if (!r.ok) { const e = new Error('Data harga tidak tersedia (kode salah?) [' + r.status + ']'); e.status = r.status; throw e; }
  const j = await r.json();
  const x = j.chart && j.chart.result && j.chart.result[0];
  if (!x || !x.timestamp) throw new Error('Kode saham tidak ditemukan');
  const q = x.indicators.quote[0], candles = [];
  x.timestamp.forEach((t, i) => {
    if (q.close[i] == null) return;
    candles.push({ t, o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i], v: q.volume[i] || 0 });
  });
  const m = x.meta, n = candles.length;
  const prev = interval === '1d' && n > 1 ? candles[n - 2].c : (m.previousClose || m.chartPreviousClose);
  return { symbol: sym, name: m.longName || m.shortName || sym, price: m.regularMarketPrice, prev, time: m.regularMarketTime, candles };
}
async function getChartRetry(sym, range, interval) {
  for (let i = 0; ; i++) {
    try { return await getChart(sym, range, interval); }
    catch (e) {
      const retry = (e.status === 429 || e.status >= 500 || e.name === 'TimeoutError' || e.name === 'TypeError') && i < 3;
      if (!retry) throw e;
      await sleep(1500 * (i + 1));
    }
  }
}

// ---------- Berita ----------
const dec = s => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
function parseRss(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 15).map(m => {
    const g = t => { const r = m[1].match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)); return r ? dec(r[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim()) : ''; };
    return { title: g('title'), link: g('link'), source: g('source'), date: g('pubDate') };
  });
}
async function getNews(q) {
  const u = `https://news.google.com/rss/search?q=${encodeURIComponent(q + ' when:7d')}&hl=id&gl=ID&ceid=ID:id`;
  const r = await get(u);
  if (!r.ok) throw new Error('Berita gagal dimuat [' + r.status + ']');
  return parseRss(await r.text());
}
async function searchSym(q) {
  const r = await get(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=20&newsCount=0`);
  if (!r.ok) throw new Error('Pencarian gagal [' + r.status + ']');
  const j = await r.json();
  return (j.quotes || []).filter(x => /\.JK$/.test(x.symbol || '')).map(x => ({ s: x.symbol.replace('.JK', ''), n: x.shortname || x.longname || '' }));
}

// ---------- Daftar SEMUA saham BEI ----------
// Urutan sumber: (1) Yahoo Finance screener, (2) situs resmi IDX, (3) tickers.txt, (4) daftar bawaan ±90 saham.
// Hasil digabung dengan tickers.txt (kalau ada) + saham IPO di ipo.json, lalu disimpan di universe.json selama 24 jam.
const DEFAULT = ('BBCA BBRI BMRI BBNI BRIS BBTN BNGA BDMN MEGA PNBN ARTO BTPS TLKM ISAT EXCL TOWR TBIG MTEL ASII AUTO UNTR UNVR ICBP INDF MYOR KLBF SIDO CPIN JPFA MAIN ' +
  'GOTO BUKA EMTK ANTM INCO MDKA TINS PTBA ADRO ITMG BYAN HRUM AADI ADMR MEDC PGAS AKRA ELSA ESSA SMGR INTP BSDE CTRA SMRA PWON ACES MAPI ERAA AMRT ' +
  'AMMN BRPT TPIA BREN CUAN DSSA PGEO NCKL MBMA INKP TKIM JSMR HEAL MIKA SILO SRTG MNCN SCMA CMRY HMSP GGRM ISSP BUMI ENRG TAPG AALI LSIP SSMS WIFI').split(' ');
const okCode = x => /^[A-Z0-9]{4}$/.test(x);

async function srcYahoo() {
  const r1 = await get('https://fc.yahoo.com', { redirect: 'manual' });
  const cookie = (r1.headers.getSetCookie ? r1.headers.getSetCookie() : []).map(c => c.split(';')[0]).join('; ');
  const r2 = await get('https://query1.finance.yahoo.com/v1/test/getcrumb', { headers: { cookie } });
  const crumb = (await r2.text()).trim();
  if (!r2.ok || !crumb || crumb.includes('<') || crumb.includes(' ')) throw new Error('crumb Yahoo gagal [' + r2.status + ']');
  const names = {}; let total = Infinity;
  for (let off = 0; off < Math.min(total, 3000); off += 250) {
    const body = { offset: off, size: 250, sortField: 'intradaymarketcap', sortType: 'DESC', quoteType: 'EQUITY',
      query: { operator: 'AND', operands: [{ operator: 'EQ', operands: ['exchange', 'JKT'] }] }, userId: '', userIdType: 'guid' };
    const r = await get(`https://query1.finance.yahoo.com/v1/finance/screener?corsDomain=finance.yahoo.com&formatted=false&lang=en-US&region=US&crumb=${encodeURIComponent(crumb)}`,
      { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error('screener Yahoo [' + r.status + ']');
    const j = await r.json(), res = j.finance && j.finance.result && j.finance.result[0];
    if (!res || !res.quotes || !res.quotes.length) break;
    total = res.total || total;
    res.quotes.forEach(q => { if (/\.JK$/.test(q.symbol || '')) names[q.symbol.replace('.JK', '')] = q.shortName || q.longName || ''; });
  }
  if (Object.keys(names).length < 300) throw new Error('daftar Yahoo terlalu sedikit (' + Object.keys(names).length + ')');
  return { names, source: 'Yahoo Finance' };
}
async function srcIdx() {
  const r = await get('https://www.idx.co.id/primary/StockData/GetSecuritiesStock?start=0&length=3000&code=&sector=&board=&language=id',
    { headers: { Referer: 'https://www.idx.co.id/id/data-pasar/data-saham/daftar-saham/', Accept: 'application/json' } });
  if (!r.ok) throw new Error('IDX [' + r.status + ']');
  const j = await r.json(), names = {};
  (j.data || []).forEach(x => { if (x.Code) names[String(x.Code).toUpperCase()] = x.Name || ''; });
  if (Object.keys(names).length < 300) throw new Error('daftar IDX terlalu sedikit');
  return { names, source: 'situs IDX' };
}
function localTickers() {
  try { return fs.readFileSync(path.join(DATA, 'tickers.txt'), 'utf8').toUpperCase().split(/[\s,;]+/).filter(okCode); } catch (e) { return []; }
}
function ipoCodes() {
  const d = readJson('ipo.json', []), l = Array.isArray(d) ? d : (d.daftar || []);
  return l.map(x => String(x.kode || '').toUpperCase()).filter(okCode);
}
let uni = null, uniLoading = null;
async function getUniverse(force) {
  if (!force) {
    if (!uni) uni = readJson('universe.json', null);
    if (uni && Date.now() - uni.t < 86400000 && uni.list.length) return uni;
  }
  if (uniLoading) return uniLoading;
  uniLoading = (async () => {
    let names = {}, source = '', fallback = false;
    for (const [nm, fn] of [['Yahoo', srcYahoo], ['IDX', srcIdx]]) {
      try { const r = await fn(); names = r.names; source = r.source; break; }
      catch (e) { console.log('Sumber daftar saham', nm, 'gagal:', e.message); }
    }
    const extra = localTickers();
    if (!source) {
      fallback = true;
      source = extra.length ? 'tickers.txt' : 'daftar bawaan (±90 saham likuid)';
      if (!extra.length) DEFAULT.forEach(s => names[s] = '');
      // pakai daftar lama dari disk jika ada (lebih lengkap dari bawaan)
      if (uni && uni.list && uni.list.length > 200) { uni.list.forEach(s => names[s] = (uni.names || {})[s] || ''); source = uni.source + ' (cache lama)'; fallback = false; }
    }
    extra.forEach(s => { if (!(s in names)) names[s] = ''; });
    ipoCodes().forEach(s => { if (!(s in names)) names[s] = ''; });
    const list = Object.keys(names).filter(okCode).sort();
    uni = { t: Date.now(), list, names, source, fallback };
    writeJson('universe.json', uni);
    console.log(`Daftar saham: ${list.length} kode dari ${source}`);
    return uni;
  })().finally(() => { uniLoading = null; });
  return uniLoading;
}

// ---------- Screener (dipindai di server, hasil disimpan) ----------
const scan = { status: 'idle', done: 0, total: 0, failed: 0, startedAt: 0, finishedAt: 0, source: '', fallback: false, results: [], partial: [] };
const avg = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0;
function summarize(s, d, name) {
  const cs = d.candles, n = cs.length, last = cs[n - 1];
  const price = d.price != null ? d.price : last.c;
  const prev = n > 1 ? cs[n - 2].c : d.prev;
  const ch = prev ? (price / prev - 1) * 100 : 0;
  const val = avg(cs.slice(-20).map(x => x.c * x.v));                 // rata-rata nilai transaksi harian (Rp), 20 hari
  const r1m = n > 21 ? (price / cs[n - 22].c - 1) * 100 : null;
  const vr = n >= 40 ? avg(cs.slice(-20).map(x => x.v)) / (avg(cs.slice(-100).map(x => x.v)) || 1) : null;
  const age = (Date.now() / 1000 - last.t) / 86400;
  const a = A.analyze(cs, 0);
  const tags = [];
  if (age > 7) tags.push('nonaktif');
  if (n < 60) tags.push('baru');
  if (price <= 50) tags.push('gocap');
  if (val < 5e8) tags.push('sepi');
  if ((vr != null && vr >= 3) || (r1m != null && Math.abs(r1m) >= 40)) tags.push('volatil');
  if (a && a.volRatio < .7) tags.push('volume-lemah');
  const sig = age > 7 ? 'NA' : a ? a.sig : 'NEW';
  const plan = a && a.plan ? a.plan : null;
  return { s, n: name || d.name || '', p: price, ch, sig, sc: a ? a.sc : 0, sh: a ? a.short : null,
    rsi: a ? a.rsi : null, val, r1m, bars: n, tags,
    rr1: plan ? plan.rr1 : null, rr2: plan ? plan.rr2 : null,
    entry: plan ? plan.entry : null, stop: plan ? plan.stop : null,
    target1: plan ? plan.t1 : null, target2: plan ? plan.t2 : null,
    resistance: plan ? plan.resistance : null, resistanceWarning: plan ? plan.resistanceWarning : false,
    volRatio: a ? a.volRatio : null, avgValue20: a ? a.avgValue20 : val };
}
async function runScan() {
  if (scan.status === 'running') return;
  scan.status = 'running'; scan.done = 0; scan.failed = 0; scan.startedAt = Date.now(); scan.partial = [];
  try {
    const u = await getUniverse();
    scan.source = u.source; scan.fallback = u.fallback; scan.total = u.list.length;
    const q = [...u.list], out = scan.partial;
    const worker = async () => {
      while (q.length) {
        const s = q.shift();
        try { const d = await getChartRetry(s, '1y', '1d'); if (d.candles.length) out.push(summarize(s, d, u.names[s])); else scan.failed++; }
        catch (e) { scan.failed++; }
        scan.done++;
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    scan.results = out; scan.finishedAt = Date.now(); scan.status = 'done';
    writeJson('scan.json', { finishedAt: scan.finishedAt, source: scan.source, fallback: scan.fallback, total: scan.total, failed: scan.failed, results: scan.results });
    console.log(`Scan selesai: ${out.length} saham, ${scan.failed} gagal`);
  } catch (e) { console.log('Scan gagal:', e.message); scan.status = scan.results.length ? 'done' : 'error'; scan.error = e.message; }
}
(function loadScan() {
  const d = readJson('scan.json', null);
  if (d && d.results) Object.assign(scan, { results: d.results, finishedAt: d.finishedAt, source: d.source, fallback: !!d.fallback, total: d.total, failed: d.failed || 0, done: d.results.length, status: 'done' });
})();
function scanState() {
     // basi > 30 menit → pindai ulang otomatis
  return { status: scan.status, done: scan.done, total: scan.total, failed: scan.failed, startedAt: scan.startedAt, finishedAt: scan.finishedAt,
    source: scan.source, fallback: scan.fallback, error: scan.error || null, results: scan.status === 'running' ? scan.partial : scan.results };
}


module.exports = { getChart, getChartRetry, getNews, searchSym, getUniverse, runScan, scan };
