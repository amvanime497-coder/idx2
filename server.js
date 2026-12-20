// Satu file untuk semuanya.
//  - Lokal  : node server.js  -> buka http://localhost:3000
//  - Vercel : file ini diekspor sebagai fungsi (lihat vercel.json), semua alamat masuk ke sini.
const http = require('http'), fs = require('fs'), path = require('path');
const idx = require('./idx.js');
const feed = require('./feed.js');

const send = (res, code, body, cache, type = 'application/json') => {
  res.statusCode = code;
  res.setHeader('Content-Type', type + '; charset=utf-8');
  res.setHeader('Cache-Control', cache || 'no-store');
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, f), 'utf8')); } catch (e) { return d; } };
const STATIC = { '/': ['index.html', 'text/html'], '/index.html': ['index.html', 'text/html'], '/analysis.js': ['analysis.js', 'application/javascript'] };

async function handler(req, res) {
  const u = new URL(req.url, 'http://x'), p = u.searchParams;
  try {
    if (u.pathname === '/api/feed') {
      await feed.refresh();   // CDN menyimpan 15 dtk dan dipakai bersama semua pengunjung
      return send(res, 200, feed.snapshot(+p.get('limit') || 400), 'public, s-maxage=15, stale-while-revalidate=60');
    }
    if (u.pathname === '/api/chart') {
      const s = (p.get('symbol') || '').toUpperCase();
      if (!/^[\^A-Z0-9.]{1,10}$/.test(s)) throw new Error('Kode tidak valid');
      const range = p.get('range') || '1y', interval = p.get('interval') || '1d';
      if (!/^[a-z0-9]{1,5}$/.test(range) || !/^[a-z0-9]{1,5}$/.test(interval)) throw new Error('Parameter tidak valid');
      return send(res, 200, await idx.getChartRetry(s, range, interval), 'public, s-maxage=8, stale-while-revalidate=30');
    }
    if (u.pathname === '/api/news') return send(res, 200, await idx.getNews((p.get('q') || '').slice(0, 120)), 'public, s-maxage=300, stale-while-revalidate=600');
    if (u.pathname === '/api/search') return send(res, 200, await idx.searchSym((p.get('q') || '').slice(0, 40)), 'public, s-maxage=600');
    if (u.pathname === '/api/ipo') return send(res, 200, readJson('ipo.json', []), 'public, s-maxage=300');
    if (u.pathname === '/api/universe') return send(res, 200, (readJson('universe.json', {}).list) || [], 'public, s-maxage=3600');
    if (u.pathname === '/api/scan') {
      // Hasil dipindai GitHub Actions (scan.js) dan disimpan di scan.json
      const d = readJson('scan.json', null);
      if (!d || !d.results) return send(res, 200, { status: 'error', error: 'Belum ada hasil scan. Jalankan GitHub Actions "scan" sekali.', results: [] });
      return send(res, 200, { status: 'done', done: d.results.length, total: d.total || d.results.length, failed: d.failed || 0, startedAt: d.finishedAt, finishedAt: d.finishedAt,
        source: d.source || '', fallback: !!d.fallback, error: null, results: d.results }, 'public, s-maxage=60, stale-while-revalidate=300');
    }
    if (STATIC[u.pathname]) return send(res, 200, fs.readFileSync(path.join(__dirname, STATIC[u.pathname][0]), 'utf8'), 'public, max-age=0, s-maxage=60', STATIC[u.pathname][1]);
    send(res, 404, { error: 'not found' });
  } catch (e) { send(res, 500, { error: e.message }); }
}

module.exports = handler;
if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  http.createServer(handler).listen(PORT, () => console.log('Buka http://localhost:' + PORT));
}
