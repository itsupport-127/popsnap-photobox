// Tes filter "jaga detail" (frontend/src/utils/safeFilter.js): tidak memotong bayangan, tetap mirip filter CSS.
// Jalankan: node backend/test/safe-filter.js
const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");

(async () => {
  const { applySafeFilter, sharpenLuma, canUseSafe } = await import(pathToFileURL(path.join(__dirname, "../../frontend/src/utils/safeFilter.js")).href);
  let n = 0; const ok = (c, m) => { assert(c, m); n++; };

  // gambar uji: gradasi gelap -> terang + nada hangat gelap (seperti kayu / piringan hitam)
  const W = 256, mk = () => { const d = new Uint8ClampedArray(W * 4); for (let i = 0; i < W; i++) { d[i * 4] = i; d[i * 4 + 1] = Math.round(i * 0.7); d[i * 4 + 2] = Math.round(i * 0.35); d[i * 4 + 3] = 255; } return d; };
  const crushed = (d) => { let c = 0; for (let i = 0; i < W; i++) if (d[i * 4 + 2] <= 2 && i * 0.35 > 8) c++; return c; };

  // 1. netral = tidak berubah
  const a = mk(), a0 = Uint8ClampedArray.from(a); applySafeFilter(a, {});
  ok(a.every((v, i) => v === a0[i]), "filter netral mengubah piksel");

  // 2. Filter 3 bawaan (brightness 90, contrast 125, saturate 120): gradasi tetap TERPISAH di bayangan
  const f3 = { brightness: 90, contrast: 125, saturate: 120 };
  const b = mk(); applySafeFilter(b, f3);
  ok(crushed(b) === 0, "bayangan biru terpotong jadi 0");
  // dengan CSS biasa (clamp tiap langkah) ada yang terpotong -> bandingkan
  const css = (v) => Math.min(1, Math.max(0, (Math.min(1, v * 0.9) - 0.5) * 1.25 + 0.5));
  let cssCrush = 0; for (let i = 0; i < W; i++) if (css(i * 0.35 / 255) === 0 && i * 0.35 > 8) cssCrush++;
  ok(cssCrush > 20, "tes tidak valid: CSS seharusnya memotong");
  // urutan gelap -> terang tetap naik (monoton) di kanal merah
  let mono = true; for (let i = 1; i < W; i++) if (b[i * 4] < b[(i - 1) * 4]) mono = false;
  ok(mono, "kurva tidak monoton");
  // kontras tetap terasa: selisih terang-gelap tidak mengecil jauh dibanding aslinya
  const mid = (d) => d[128 * 4];
  ok(Math.abs(mid(b) - 128 * 0.9) < 30, "titik tengah bergeser terlalu jauh");

  // 3. saturate besar tidak membuat kanal terpotong
  const c = new Uint8ClampedArray([200, 30, 10, 255, 20, 10, 5, 255]); applySafeFilter(c, { saturate: 250 });
  ok(c[2] >= 3 && c[6] >= 1, "saturate memotong kanal biru");

  // 4. grayscale 100 -> R=G=B
  const g = mk(); applySafeFilter(g, { grayscale: 100, contrast: 105 });
  ok(g.every((v, i) => i % 4 === 3 || v === g[i - (i % 4)] || Math.abs(v - g[i - (i % 4)]) <= 1), "grayscale tidak abu-abu");

  // 5. contrast < 100 linear (sama dengan CSS)
  const l = new Uint8ClampedArray([0, 128, 255, 255]); applySafeFilter(l, { contrast: 90 });
  ok(Math.abs(l[0] - 12.75) <= 1 && Math.abs(l[2] - 242) <= 1, "contrast<100 harus linear");

  // 6. blur -> jalur CSS biasa
  ok(canUseSafe({ blur: 0 }) && !canUseSafe({ blur: 2 }), "canUseSafe");

  // 7. pertajam: tepi menjadi lebih tegas, area rata tidak berubah, 0 = tidak berubah
  const w = 8, h = 4, e = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = x < 4 ? 80 : 160, i = (y * w + x) * 4; e[i] = e[i + 1] = e[i + 2] = v; e[i + 3] = 255; }
  const e0 = Uint8ClampedArray.from(e);
  sharpenLuma(e, w, h, 0); ok(e.every((v, i) => v === e0[i]), "sharpen 0 mengubah piksel");
  sharpenLuma(e, w, h, 50);
  ok(e[3 * 4] < 80 && e[4 * 4] > 160, "tepi tidak mengeras");
  ok(e[0] === 80 && e[7 * 4] === 160, "area rata berubah");

  console.log(`safe-filter: ${n} cek lulus`);
})().catch((e) => { console.error(e); process.exit(1); });
