// Agregator berita untuk Vercel: banyak sumber RSS -> digabung, dibuang duplikatnya, diberi kategori. Dipanggil per permintaan (tanpa SSE).
const crypto = require('crypto');
const A = require('./analysis.js');
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' };

const BASE_EVERY = +process.env.FEED_INTERVAL || 30;      // detik antar cek tiap sumber langsung
const GN_EVERY = Math.max(BASE_EVERY, 90);                // Google News dicek lebih jarang agar tidak diblok
const TICK = +process.env.FEED_TICK || 5000;              // ms, seberapa sering penjadwal memeriksa sumber yang jatuh tempo
const KEEP_MS = 48 * 3600e3, MAX_ITEMS = 800;

const gn = (q, lang) => lang === 'en'
  ? `https://news.google.com/rss/search?q=${encodeURIComponent(q + ' when:1d')}&hl=en-US&gl=US&ceid=US:en`
  : `https://news.google.com/rss/search?q=${encodeURIComponent(q + ' when:1d')}&hl=id&gl=ID&ceid=ID:id`;

// r: 'id' = berita Indonesia, 'dunia' = internasional. Semua URL adalah RSS publik; sumber yang gagal otomatis ditandai di layar.
const SRC = [
  // --- Indonesia (langsung dari media) ---
  { n: 'CNBC Indonesia', u: 'https://www.cnbcindonesia.com/market/rss', r: 'id' },
  { n: 'CNBC Indonesia', u: 'https://www.cnbcindonesia.com/news/rss', r: 'id' },
  { n: 'Antara', u: 'https://www.antaranews.com/rss/ekonomi.xml', r: 'id' },
  { n: 'Antara', u: 'https://www.antaranews.com/rss/terkini.xml', r: 'id' },
  { n: 'Antara', u: 'https://www.antaranews.com/rss/dunia.xml', r: 'id' },
  { n: 'CNN Indonesia', u: 'https://www.cnnindonesia.com/ekonomi/rss', r: 'id' },
  { n: 'CNN Indonesia', u: 'https://www.cnnindonesia.com/internasional/rss', r: 'id' },
  { n: 'Detik Finance', u: 'https://rss.detik.com/index.php/finance', r: 'id' },
  { n: 'Tempo', u: 'https://rss.tempo.co/bisnis', r: 'id' },
  { n: 'Tempo', u: 'https://rss.tempo.co/dunia', r: 'id' },
  { n: 'Bisnis.com', u: 'https://market.bisnis.com/rss', r: 'id' },
  { n: 'Kontan', u: 'https://investasi.kontan.co.id/rss', r: 'id' },
  { n: 'Republika', u: 'https://www.republika.co.id/rss/ekonomi', r: 'id' },
  { n: 'Liputan6', u: 'https://feed.liputan6.com/rss/bisnis', r: 'id' },
  // --- Internasional ---
  { n: 'BBC World', u: 'https://feeds.bbci.co.uk/news/world/rss.xml', r: 'dunia' },
  { n: 'BBC Business', u: 'https://feeds.bbci.co.uk/news/business/rss.xml', r: 'dunia' },
  { n: 'Al Jazeera', u: 'https://www.aljazeera.com/xml/rss/all.xml', r: 'dunia' },
  { n: 'The Guardian', u: 'https://www.theguardian.com/world/rss', r: 'dunia' },
  { n: 'NY Times', u: 'https://rss.nytimes.com/services/xml/rss/nyt/World.xml', r: 'dunia' },
  { n: 'CNBC Intl', u: 'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100727362', r: 'dunia' },
  { n: 'CNBC Intl', u: 'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664', r: 'dunia' },
  { n: 'France 24', u: 'https://www.france24.com/en/rss', r: 'dunia' },
  { n: 'DW', u: 'https://rss.dw.com/rdf/rss-en-all', r: 'dunia' },
  { n: 'Sky News', u: 'https://feeds.skynews.com/feeds/rss/world.xml', r: 'dunia' },
  { n: 'Yahoo Finance', u: 'https://finance.yahoo.com/news/rssindex', r: 'dunia' },
  // --- Google News: gabungan ratusan media, dicari per topik ---
  { n: 'Google News', u: gn('perang OR rudal OR serangan OR "gencatan senjata" OR geopolitik'), r: 'dunia', gn: 1 },
  { n: 'Google News', u: gn('war OR missile OR ceasefire OR airstrike OR sanctions', 'en'), r: 'dunia', gn: 1 },
  { n: 'Google News', u: gn('IHSG OR saham OR emiten OR OJK OR BEI'), r: 'id', gn: 1 },
  { n: 'Google News', u: gn('"The Fed" OR inflasi OR "suku bunga" OR resesi OR tarif OR "Bank Indonesia" OR rupiah'), r: 'id', gn: 1 },
  { n: 'Google News', u: gn('"harga minyak" OR "batu bara" OR "harga emas" OR nikel OR CPO OR komoditas'), r: 'id', gn: 1 },
  { n: 'Google News', u: gn('oil prices OR gold prices OR copper OR "stock market" OR "Federal Reserve"', 'en'), r: 'dunia', gn: 1 },
  { n: 'Google News', u: gn('Prabowo OR DPR OR "menteri keuangan" OR Danantara OR APBN OR regulasi'), r: 'id', gn: 1 },
  { n: 'Google News', u: gn('gempa OR banjir OR erupsi OR tsunami OR "cuaca ekstrem"'), r: 'id', gn: 1 },
  { n: 'Google News', u: gn('IPO BEI OR "penawaran umum perdana" OR "rights issue" OR "buyback saham"'), r: 'id', gn: 1 }
];
SRC.forEach((s, i) => { s.id = i; s.every = s.gn ? GN_EVERY : BASE_EVERY; s.h = null; s.last = 0; });

// ---------- kategori (satu berita bisa punya beberapa) ----------
const CAT = {
  perang: /\b(perang|peperangan|konflik (?:timur tengah|geopolitik|rusia|israel|bersenjata|iran)|geopolitik|rudal|militer|gencatan senjata|invasi|pasukan|gaza|hamas|hizbullah|houthi|israel|iran|ukraina|ukraine|rusia|russia|korea utara|laut china selatan|selat taiwan|nato|ceasefire|airstrike|missile|invasion|war|troops|drone strike|battlefield|serangan (?:udara|rudal|drone))\b/i,
  ekonomi: /\b(the fed|federal reserve|fomc|suku bunga|bi rate|inflasi|deflasi|resesi|stagflasi|pdb|gdp|pertumbuhan ekonomi|tarif|tariff|perang dagang|trade war|rupiah|dolar|dollar|yuan|yen|kurs|bank indonesia|apbn|defisit|neraca dagang|ekspor|impor|obligasi|yield|interest rates?|inflation|recession|jobs report|payrolls|cpi|sanksi|sanctions|economy|ekonomi|cadangan devisa|imf|world bank|bank dunia)\b/i,
  komoditas: /\b(minyak|crude|brent|wti|opec|batu ?bara|coal|emas|gold|nikel|nickel|cpo|sawit|palm oil|timah|tembaga|copper|bauksit|gas alam|lng|komoditas|commodit(?:y|ies)|silver|perak|lithium|litium|uranium|gula|beras|kopi|kakao|cocoa|coffee|wheat|gandum|jagung)\b/i,
  saham: /\b(ihsg|saham|bursa|emiten|bei|ojk|dividen|ipo|rights issue|buyback|suspensi|laba bersih|laporan keuangan|investor asing|net buy|net sell|stocks?|shares|equities|nasdaq|dow jones|s&p 500|wall street|nikkei|hang seng|reksa dana|danantara|msci|ftse)\b/i,
  kebijakan: /\b(presiden|prabowo|jokowi|dpr|mpr|menteri|menkeu|kabinet|pemerintah|regulasi|undang-undang|perppu|pajak|ppn|subsidi|danantara|bumn|pilkada|pemilu|reshuffle|kpk|kejaksaan|korupsi|kebijakan|president|congress|senate|parliament|election|white house|trump|biden|xi jinping|putin|prime minister)\b/i,
  bencana: /\b(gempa|tsunami|banjir|longsor|erupsi|gunung meletus|kebakaran hutan|badai|topan|cuaca ekstrem|kekeringan|el nino|la nina|earthquake|flood|wildfire|hurricane|typhoon|volcano|drought)\b/i
};
function categorize(text) {
  const c = Object.keys(CAT).filter(k => CAT[k].test(text));
  return c.length ? c : ['umum'];
}

// ---------- parser RSS / Atom ----------
const ent = s => s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const clean = s => ent(String(s || '').replace(/<!\[CDATA\[|\]\]>/g, '')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
function parseFeed(xml) {
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  return blocks.slice(0, 60).map(b => {
    const g = t => { const m = b.match(new RegExp('<' + t + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + t + '>', 'i')); return m ? m[1] : ''; };
    let link = clean(g('link')); if (!link) { const m = b.match(/<link[^>]*href="([^"]+)"/i); link = m ? ent(m[1]) : ''; }
    return { title: clean(g('title')), link, date: clean(g('pubDate') || g('published') || g('updated') || g('dc:date')), desc: clean(g('description') || g('summary')).slice(0, 240), gsrc: clean(g('source')) };
  }).filter(x => x.title && /^https?:/.test(x.link));
}

// ---------- state ----------
const items = new Map();   // key -> item
let tickers = null, running = null;
const STOP = new Set(['BUMN', 'OPEC', 'NATO', 'IHSG', 'APBN', 'FOMC', 'BRICS', 'ASEAN', 'EURO', 'YANG', 'DARI', 'JUGA', 'BANK', 'DATA', 'NEWS', 'LIVE', 'BREAKING']);
const norm = t => t.toLowerCase().replace(/[^a-z0-9\u00c0-\uffff ]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 70);

function findTickers(title) {
  if (!tickers) return [];
  const letters = title.replace(/[^A-Za-z]/g, ''); if (!letters.length) return [];
  if (letters.replace(/[^A-Z]/g, '').length / letters.length > .6) return [];  // judul KAPITAL semua: terlalu banyak salah deteksi
  const out = [];
  for (const m of title.match(/\b[A-Z]{4}\b/g) || []) if (tickers.has(m) && !STOP.has(m) && !out.includes(m)) out.push(m);
  return out.slice(0, 4);
}
function ingest(list, src, fresh) {
  const now = Date.now();
  for (const x of list) {
    let pub = Date.parse(x.date); if (!pub || isNaN(pub)) pub = now; if (pub > now + 3600e3) pub = now;
    if (pub < now - KEEP_MS) continue;
    const name = src.gn && x.gsrc ? x.gsrc : src.n;
    let title = x.title; if (src.gn && x.gsrc && title.endsWith(' - ' + x.gsrc)) title = title.slice(0, -(x.gsrc.length + 3));
    const key = norm(title); if (key.length < 12) continue;
    const ex = items.get(key);
    if (ex) { if (name !== ex.src && !ex.also.includes(name)) ex.also.push(name); continue; }
    const text = title + ' ' + x.desc;
    const it = { id: crypto.createHash('md5').update(key).digest('hex').slice(0, 10), title, link: x.link, src: name, region: src.r, pub, seen: now,
      desc: x.desc, cats: categorize(text), sent: A.senti(text), tk: findTickers(title), also: [] };
    items.set(key, it); fresh.push(it);
  }
}
function prune() {
  const lim = Date.now() - KEEP_MS;
  for (const [k, v] of items) if (v.pub < lim) items.delete(k);
  if (items.size > MAX_ITEMS) [...items.entries()].sort((a, b) => a[1].pub - b[1].pub).slice(0, items.size - MAX_ITEMS).forEach(([k]) => items.delete(k));
}
async function fetchSrc(s) {
  const t0 = Date.now();
  try {
    const r = await fetch(s.u, { headers: UA, signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const list = parseFeed(await r.text());
    if (!list.length) throw new Error('kosong / format tak dikenali');
    s.h = { ok: true, n: list.length, t: Date.now(), ms: Date.now() - t0 };
    return list;
  } catch (e) { s.h = { ok: false, err: e.name === 'TimeoutError' ? 'timeout' : e.message, t: Date.now() }; return []; }
}
const status = () => ({ updated: Date.now(), sources: SRC.map(s => ({ n: s.n, gn: !!s.gn, r: s.r, ok: s.h ? s.h.ok : null, items: s.h && s.h.n || 0, err: s.h && s.h.err || null, t: s.h ? s.h.t : null, host: s.u.replace(/^https?:\/\//, '').split('/')[0] })) });
async function cycle() {
  try {
    const due = SRC.filter(s => Date.now() - s.last >= s.every * 1000 - 500);
    if (!due.length) return;
    const fresh = [], q = [...due];
    await Promise.all(Array.from({ length: 17 }, async () => {
      while (q.length) { const s = q.shift(); s.last = Date.now(); ingest(await fetchSrc(s), s, fresh); }
    }));
    prune();
    if (fresh.length) console.log(`Berita: +${fresh.length} baru (total ${items.size}), sumber aktif ${SRC.filter(s => s.h && s.h.ok).length}/${SRC.length}`);
  } catch (e) { console.log('cycle gagal', e.message); }
}
function refresh() { if (!running) running = cycle().finally(() => { running = null; }); return running; }
function snapshot(limit = 400) {
  return { ...status(), items: [...items.values()].sort((a, b) => b.pub - a.pub).slice(0, limit) };
}

try { tickers = new Set(require('./universe.json').list); } catch (e) {}
module.exports = { refresh, snapshot, parseFeed, categorize };
