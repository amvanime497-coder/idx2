// Modul analisis teknikal — dipakai bersama oleh server.js (screener) dan index.html (halaman saham)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.IDXA = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const fmt = (n, d = 0) => n == null || isNaN(n) ? '–' : n.toLocaleString('id-ID', { maximumFractionDigits: d, minimumFractionDigits: d });

  // Fraksi harga BEI
  const tick = p => p < 200 ? 1 : p < 500 ? 2 : p < 2000 ? 5 : p < 5000 ? 10 : 25;
  const tUp = p => Math.ceil(p / tick(p) - 1e-9) * tick(p);
  const tDn = p => Math.floor(p / tick(p) + 1e-9) * tick(p);

  const sma = (a, n) => a.map((_, i) => i < n - 1 ? null : a.slice(i - n + 1, i + 1).reduce((s, x) => s + x, 0) / n);
  const ema = (a, n) => { const k = 2 / (n + 1); let e = a[0]; return a.map((x, i) => i ? (e = x * k + e * (1 - k)) : e); };
  function rsi(c, n = 14) {
    let g = 0, l = 0; const o = Array(c.length).fill(null);
    for (let i = 1; i < c.length; i++) {
      const d = c[i] - c[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
      if (i <= n) { g += up; l += dn; if (i === n) { g /= n; l /= n; o[i] = 100 - 100 / (1 + g / (l || 1e-9)); } }
      else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; o[i] = 100 - 100 / (1 + g / (l || 1e-9)); }
    }
    return o;
  }
  function atr(cs, n = 14) {
    const tr = cs.map((x, i) => i ? Math.max(x.h - x.l, Math.abs(x.h - cs[i - 1].c), Math.abs(x.l - cs[i - 1].c)) : x.h - x.l);
    let a = tr.slice(0, n).reduce((s, x) => s + x, 0) / n;
    for (let i = n; i < tr.length; i++) a = (a * (n - 1) + tr[i]) / n;
    return a;
  }

  // cs: [{t,o,h,l,c,v}], newsSum: jumlah sentimen berita (boleh 0)
  // Skor memakai tren sebagai filter utama agar oversold tidak otomatis menjadi BUY.
  function analyze(cs, newsSum) {
    if (!Array.isArray(cs) || cs.length < 60) return null;
    const c = cs.map(x => Number(x.c)), n = c.length - 1, P = c[n];
    if (!Number.isFinite(P) || P <= 0) return null;
    const S20 = sma(c, 20), S50 = sma(c, 50), s20 = S20[n], s50 = S50[n];
    const s200 = c.length >= 200 ? sma(c, 200)[n] : null;
    const e12 = ema(c, 12), e26 = ema(c, 26), macd = e12.map((x, i) => x - e26[i]), sg = ema(macd, 9), hist = macd[n] - sg[n];
    const R = rsi(c)[n], A = atr(cs);
    if (![s20, s50, R, A].every(Number.isFinite) || A <= 0) return null;
    const recent = cs.slice(-21, -1);
    const sup = Math.min(...recent.map(x => Number(x.l)).filter(Number.isFinite));
    const res = Math.max(...recent.map(x => Number(x.h)).filter(Number.isFinite));
    const sd = Math.sqrt(c.slice(-20).reduce((sum, x) => sum + (x - s20) ** 2, 0) / 20);
    const bu = s20 + 2 * sd, bl = s20 - 2 * sd;
    const vols20 = cs.slice(-20).map(x => Number(x.v) || 0);
    const volsPrev20 = cs.slice(-40, -20).map(x => Number(x.v) || 0);
    const avgVol20 = vols20.reduce((a, b) => a + b, 0) / Math.max(1, vols20.length);
    const avgVolPrev20 = volsPrev20.reduce((a, b) => a + b, 0) / Math.max(1, volsPrev20.length);
    const volRatio = avgVol20 / (avgVolPrev20 || 1);
    const avgValue20 = cs.slice(-20).reduce((sum, x) => sum + (Number(x.c) || 0) * (Number(x.v) || 0), 0) / Math.min(20, cs.length);
    const upTrend = P > s20 && s20 > s50;
    const downTrend = P < s20 && s20 < s50;
    let sc = 0; const why = [];
    if (upTrend) { sc += 2; why.push('Tren naik: harga > MA20 > MA50 (+2)'); }
    else if (downTrend) { sc -= 2; why.push('Tren turun: harga < MA20 < MA50 (−2)'); }
    else why.push('Tren campuran/sideways (0)');
    if (hist > 0) { sc += 1; why.push('MACD histogram positif (+1)'); }
    else { sc -= 1; why.push('MACD histogram negatif (−1)'); }
    if (R > 70) { sc -= 1; why.push(`RSI ${fmt(R, 0)} overbought (−1)`); }
    else if (R >= 50) { sc += .5; why.push(`RSI ${fmt(R, 0)} momentum positif (+0,5)`); }
    else if (R < 30 && upTrend && hist > 0) { sc += .5; why.push(`RSI ${fmt(R, 0)} oversold dalam tren naik (+0,5)`); }
    else if (R < 30) { sc -= .5; why.push(`RSI ${fmt(R, 0)} oversold tetapi tren belum mendukung (−0,5)`); }
    else why.push(`RSI ${fmt(R, 0)} momentum lemah (0)`);
    if (P <= bl && upTrend && hist > 0) { sc += .5; why.push('Dekat Bollinger bawah dengan tren/momentum positif (+0,5)'); }
    else if (P >= bu) { sc -= .5; why.push('Mendekati Bollinger atas, risiko mengejar harga (−0,5)'); }
    if (s200 != null) {
      if (P > s200) { sc += 1; why.push('Harga di atas MA200 (+1)'); }
      else { sc -= 1; why.push('Harga di bawah MA200 (−1)'); }
    }
    if (volRatio >= 1.2) { sc += .5; why.push(`Volume meningkat ${fmt(volRatio, 1)}x (+0,5)`); }
    else if (volRatio < .7) { sc -= .5; why.push(`Volume melemah ${fmt(volRatio, 1)}x (−0,5)`); }
    else why.push(`Volume relatif normal ${fmt(volRatio, 1)}x (0)`);
    const ns = Math.max(-1, Math.min(1, (newsSum || 0) * .5));
    if (ns) { sc += ns; why.push(`Sentimen berita ${ns > 0 ? 'positif' : 'negatif'} (${ns > 0 ? '+' : ''}${fmt(ns, 1)})`); }

    // Filter tren: sinyal BUY/SELL tidak boleh hanya muncul dari RSI/Bollinger.
    let sig = 'HOLD';
    if (upTrend && P > (s200 == null ? 0 : s200) && hist > 0 && sc >= 3) sig = 'BUY';
    else if (downTrend && (s200 == null || P < s200) && hist < 0 && sc <= -3) sig = 'SELL';

    const L = [];
    let short;
    let plan = null;
    if (sig === 'BUY' || sig === 'HOLD') {
      const lo = sig === 'BUY' ? tDn(P - .3 * A) : tUp(sup);
      const hi = sig === 'BUY' ? tDn(P) : tUp(sup + .5 * A);
      // SL diletakkan di bawah support dan tetap memiliki jarak minimum berbasis ATR.
      const stop = tDn(Math.min(lo - 1.2 * A, sup - .2 * A));
      const entry = hi;
      const risk = entry - stop;
      const t1 = tUp(entry + 1.5 * A), t2 = tUp(entry + 3 * A);
      const rr1 = risk > 0 ? (t1 - entry) / risk : 0;
      const rr2 = risk > 0 ? (t2 - entry) / risk : 0;
      // Sinyal BUY diturunkan menjadi HOLD jika potensi reward sampai T2 belum mencapai 2x risiko.
      if (sig === 'BUY' && rr2 < 2) {
        sig = 'HOLD';
        why.push(`RR Target 2 hanya 1:${fmt(rr2, 2)}; belum memenuhi minimum 1:2, sinyal menjadi HOLD`);
      }
      const resistance = tUp(res);
      const resistanceWarning = t1 > resistance && entry < resistance;
      plan = { lo, hi, entry, stop, t1, t2, rr1, rr2, resistance, resistanceWarning, risk, atr: A, volRatio, avgValue20 };
      L.push([sig === 'BUY' ? 'Area BUY' : 'Tunggu BUY di', `${fmt(lo)} – ${fmt(hi)}`], ['Stop loss', fmt(stop)],
        ['Target 1', `${fmt(t1)} (+${fmt((t1 - entry) / entry * 100, 1)}%)`], ['Target 2', `${fmt(t2)} (+${fmt((t2 - entry) / entry * 100, 1)}%)`],
        ['Risk : Reward T1', `1 : ${fmt(rr1, 2)}`], ['Risk : Reward T2', `1 : ${fmt(rr2, 2)}`],
        ['Resistance 20 hari', fmt(resistance)], ['Peringatan resistance', resistanceWarning ? 'T1 di atas resistance; tunggu breakout' : 'Tidak ada resistance terdekat di bawah T1']);
      short = [['Area', `${fmt(lo)}–${fmt(hi)}`], ['SL', fmt(stop)], ['T1', fmt(t1)]];
    } else {
      L.push(['Area JUAL', `${fmt(tUp(P))} – ${fmt(tUp(P + .5 * A))}`], ['Potensi turun 1', fmt(tDn(P - 1.5 * A))],
        ['Potensi turun 2', fmt(tDn(P - 3 * A))], ['Batal jika tutup di atas', fmt(tUp(res))], ['Support 20 hari', fmt(tDn(sup))]);
      short = [['Jual', `${fmt(tUp(P))}–${fmt(tUp(P + .5 * A))}`], ['Turun 1', fmt(tDn(P - 1.5 * A))], ['Turun 2', fmt(tDn(P - 3 * A))]];
    }
    L.push(['RSI(14)', fmt(R, 0)], ['ATR(14)', fmt(A, 1)], ['MA20 / MA50', `${fmt(s20)} / ${fmt(s50)}`],
      ['Volume 20 hari / 20 hari sebelumnya', `${fmt(volRatio, 2)}x`], ['Nilai transaksi rata-rata 20 hari', `Rp${fmt(avgValue20, 0)}`]);
    return { sig, sc, L, why, short, rsi: R, s20: S20, s50: S50, s200, hist, atr: A, sup, res, volRatio, avgValue20, plan };
  }

  // Sentimen judul berita (kata kunci sederhana, bukan AI): +1 / 0 / -1
  const POS = ['laba naik', 'laba melonjak', 'tumbuh', 'dividen', 'rekor', 'akuisisi', 'buyback', 'melesat', 'menguat', 'naik', 'upgrade', 'target harga', 'net buy', 'ekspansi', 'kontrak baru', 'rekomendasi beli', 'cuan',
    'surge', 'rally', 'soar', 'jump', 'gain', 'record high', 'beat', 'upbeat', 'ceasefire', 'gencatan senjata', 'damai', 'rate cut', 'pangkas suku bunga'];
  const NEG = ['rugi', 'anjlok', 'turun', 'melemah', 'suspensi', 'gugatan', 'korupsi', 'downgrade', 'tekanan', 'net sell', 'jual bersih', 'gagal bayar', 'pkpu', 'denda', 'merosot', 'ambles', 'resesi', 'koreksi',
    'plunge', 'tumble', 'slump', 'crash', 'selloff', 'sell-off', 'fall', 'drop', 'recession', 'default', 'attack', 'serangan', 'perang', 'rudal', 'missile', 'strike', 'sanctions', 'sanksi', 'gempa', 'banjir', 'tsunami', 'erupsi'];
  function senti(t) { t = String(t || '').toLowerCase(); let s = 0; POS.forEach(w => t.includes(w) && s++); NEG.forEach(w => t.includes(w) && s--); return Math.sign(s); }

  return { senti, fmt, tick, tUp, tDn, sma, ema, rsi, atr, analyze };
});