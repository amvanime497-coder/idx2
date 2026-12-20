// Dijalankan GitHub Actions: pindai semua saham BEI lalu simpan ke scan.json (dan universe.json)
const idx = require('./idx.js');
(async () => {
  await idx.getUniverse(true);
  await idx.runScan();
  const n = idx.scan.results.length;
  console.log('Selesai:', n, 'saham');
  process.exit(n > 100 ? 0 : 1);   // gagal kalau hasil terlalu sedikit, supaya scan.json lama tidak ditimpa
})();
