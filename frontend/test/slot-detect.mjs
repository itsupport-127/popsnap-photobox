// node test/slot-detect.mjs : uji deteksi lubang foto pada gambar template sintetis
import assert from "node:assert";
import { bleedSides, growBoxSides, detectHoles, mapToCanvas, growBox, twinNumbers, twinNumbersTB, twinChoices, slotInsertIndex, placeNewLayers } from "../src/admin/slotDetect.js";

function img(w, h, fn) { const d = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[(y * w + x) * 4 + 3] = fn(x, y) ? 0 : 255; return d; }
const inRect = (r) => (x, y) => x >= r[0] && x < r[0] + r[2] && y >= r[1] && y < r[1] + r[3];

// 1) strip 4 foto vertikal (600x1800), lubang transparan, urutan dari atas
const W = 600, H = 1800, rects = [[50, 60, 500, 360], [50, 460, 500, 360], [50, 860, 500, 360], [50, 1260, 500, 360]];
let r = detectHoles(img(W, H, (x, y) => rects.some((q) => inRect(q)(x, y))), W, H);
assert.strictEqual(r.length, 4); r.forEach((b, i) => { assert(Math.abs(b.xPct - (rects[i][0] / W) * 100) < 0.5 && Math.abs(b.yPct - (rects[i][1] / H) * 100) < 0.5 && Math.abs(b.widthPct - (rects[i][2] / W) * 100) < 0.5, "lubang " + i); assert(b.fill > 0.99); });

// 2) kotak 2x2: urutan baris atas kiri-kanan, lalu baris bawah
const q2 = [[40, 40, 200, 250], [360, 40, 200, 250], [40, 340, 200, 250], [360, 340, 200, 250]];
r = detectHoles(img(600, 640, (x, y) => q2.some((q) => inRect(q)(x, y))), 600, 640);
assert.deepStrictEqual(r.map((b) => [Math.round(b.xPct), Math.round(b.yPct)]), [[7, 6], [60, 6], [7, 53], [60, 53]], "urutan 2x2");

// 3) tepi transparan (di luar bingkai) bukan lubang; noda kecil dibuang
r = detectHoles(img(600, 600, (x, y) => x < 20 || inRect([100, 100, 300, 300])(x, y) || inRect([500, 500, 5, 5])(x, y)), 600, 600);
assert.strictEqual(r.length, 1); assert(Math.abs(r[0].widthPct - 50) < 0.5);

// 4) lubang bulat: terdeteksi sebagai kotak pembungkus dengan fill ~0.785
r = detectHoles(img(600, 600, (x, y) => (x - 300) ** 2 + (y - 300) ** 2 < 200 * 200), 600, 600);
assert.strictEqual(r.length, 1); assert(r[0].fill > 0.75 && r[0].fill < 0.82, "fill bulat " + r[0].fill);

// 5) gambar tanpa transparansi: tidak ada lubang
assert.strictEqual(detectHoles(img(300, 300, () => false), 300, 300).length, 0);

// 6) pemetaan ke kanvas: gambar menutupi 10%..90% kanvas
const m = mapToCanvas({ xPct: 10, yPct: 20, widthPct: 50, heightPct: 25 }, { xPct: 10, yPct: 10, widthPct: 80, heightPct: 80 });
assert.deepStrictEqual([m.xPct, m.yPct, m.widthPct, m.heightPct].map((v) => Math.round(v * 100) / 100), [18, 26, 40, 20]);
// 7) melebar sedikit ke tiap sisi, tidak keluar kanvas
const g = growBox({ xPct: 10, yPct: 5, widthPct: 80, heightPct: 20 }, 6, 600, 1800);
assert.deepStrictEqual([g.xPct, g.yPct, g.widthPct, g.heightPct].map((v) => Math.round(v * 100) / 100), [9, 4.67, 82, 20.67]);
const e = growBox({ xPct: 0, yPct: 0, widthPct: 100, heightPct: 50 }, 6, 600, 1800);
assert(e.xPct === 0 && e.yPct === 0 && e.widthPct === 100, "tidak keluar kanvas");
// 8) KASUS NYATA (Template papyrus music room, 1205x1796): 2 strip berdampingan, 3 lubang per strip, lubang mentok di tepi kiri/kanan/ garis tengah 4px
{
  const Wp = 1205, Hp = 1796, cols = [[0, 601], [604, 601]], rowsY = [[58, 424], [509, 424], [960, 424]];
  const rr = []; for (const [cx, cw] of cols) for (const [ry, rh] of rowsY) rr.push([cx, ry, cw, rh]);
  const hs = detectHoles(img(Wp, Hp, (x, y) => rr.some((q) => inRect(q)(x, y))), Wp, Hp);
  assert.strictEqual(hs.length, 6, "6 lubang walau menyentuh tepi gambar");
  assert.deepStrictEqual(hs.map((b) => [Math.round(b.xPct), Math.round(b.yPct)]), [[0, 3], [50, 3], [0, 28], [50, 28], [0, 53], [50, 53]], "urutan baris demi baris");
  assert.deepStrictEqual(twinNumbers(hs), [1, 1, 2, 2, 3, 3], "strip kembar -> nomor foto sama (pelanggan cukup 3 foto)");
}
// 9) cincin transparan di tepi (margin kosong di luar bingkai) tetap bukan lubang; grid 2x2 tanpa pola kembar
{
  const ring = detectHoles(img(600, 600, (x, y) => x < 30 || y < 30 || x >= 570 || y >= 570 || inRect([100, 100, 300, 300])(x, y)), 600, 600);
  assert.strictEqual(ring.length, 1, "hanya lubang di dalam");
  assert.strictEqual(twinNumbers(detectHoles(img(600, 600, (x, y) => x < 200 || (x > 220 && x < 300)), 600, 600)) , null);
  assert.strictEqual(twinNumbers(r), null, "strip tunggal bukan kembar");
}
// 10) urutan layer: slot foto baru di bawah gambar terkunci (bingkai), gambar / teks baru tetap di atas
{
  const L = (id, type, locked = false) => ({ id, type, locked });
  const base = [L("bg", "image", true), L("s1", "photo-slot")];
  assert.strictEqual(slotInsertIndex(base), 0);
  assert.deepStrictEqual(placeNewLayers(base, [L("s2", "photo-slot")]).map((l) => l.id), ["s2", "bg", "s1"].slice(0, 0).concat(["s2", "bg", "s1"]), "slot masuk di bawah bingkai");
  assert.deepStrictEqual(placeNewLayers(base, [L("im", "image")]).map((l) => l.id), ["bg", "s1", "im"], "gambar baru tetap di atas");
  assert.deepStrictEqual(placeNewLayers(base, [L("s3", "photo-slot"), L("t", "text")]).map((l) => l.id), ["s3", "bg", "s1", "t"], "campuran: slot bawah, lainnya atas");
  assert.deepStrictEqual(placeNewLayers([L("a", "image"), L("s", "photo-slot")], [L("n", "photo-slot")]).map((l) => l.id), ["a", "s", "n"], "tanpa gambar terkunci: seperti biasa di atas");
}
console.log("ok  deteksi lubang foto: strip 4, grid 2x2 berurutan, tepi & noda diabaikan, bulat -> kotak, tanpa transparansi, pemetaan kanvas, pelebaran slot, urutan layer");

// strip hampir kembar: kolom kanan bergeser 4% -> ketat gagal, longgar (6%) berhasil
{
  const h = (x, y) => ({ xPct: x, yPct: y, widthPct: 20, heightPct: 20, fill: 1 });
  const holes = [h(5, 5), h(55, 5), h(5, 40), h(59, 40), h(5, 70)].slice(0, 4);
  const near = [h(5, 5), h(55, 5), h(5, 40), h(58, 40)];
  if (twinNumbers(near) !== null) throw new Error("ketat seharusnya menolak");
  const t = twinNumbers(near, 6);
  if (!t || t.join() !== "1,1,2,2") throw new Error("longgar seharusnya menerima: " + t);
  console.log("ok  strip hampir kembar diterima dengan toleransi longgar");
}

// 9) lubang MIRING (stempel): persegi panjang 300x200 diputar 12 derajat di gambar 1000x1000
{
  const cx = 500, cy = 500, a = (12 * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a);
  const rot = (x, y) => { const dx = x - cx, dy = y - cy, u = dx * cs + dy * sn, v = -dx * sn + dy * cs; return Math.abs(u) <= 150 && Math.abs(v) <= 100; };
  const r9 = detectHoles(img(1000, 1000, rot), 1000, 1000);
  assert.strictEqual(r9.length, 1);
  const b = r9[0];
  assert(Math.abs(b.rotation - 12) < 1, "rotasi " + b.rotation);
  assert(Math.abs(b.widthPct - 30) < 0.8 && Math.abs(b.heightPct - 20) < 0.8, `ukuran ${b.widthPct}x${b.heightPct}`);
  assert(Math.abs(b.xPct + b.widthPct / 2 - 50) < 0.5 && Math.abs(b.yPct + b.heightPct / 2 - 50) < 0.5, "pusat tetap");
  // dimatikan: kotak pembungkus biasa
  const flat = detectHoles(img(1000, 1000, rot), 1000, 1000, { rotate: false })[0];
  assert(flat.rotation === 0 && flat.widthPct > 33, "tanpa rotasi = bbox");
  // 10) lubang lurus & bulat TIDAK diberi rotasi
  const s1 = detectHoles(img(600, 600, inRect([100, 100, 300, 200])), 600, 600)[0];
  assert.strictEqual(s1.rotation, 0);
  const c1 = detectHoles(img(600, 600, (x, y) => (x - 300) ** 2 + (y - 300) ** 2 < 200 * 200), 600, 600)[0];
  assert.strictEqual(c1.rotation, 0, "bulat tidak diputar");
  console.log("ok  lubang miring terdeteksi dengan sudut + ukuran benar; lurus/bulat tetap tanpa rotasi");
}

// kembar ATAS-BAWAH: 2 strip landscape bertumpuk (tiap strip 3 lubang berjajar) -> kolom sama = foto sama (permintaan 9 Des)
{
  const Wl = 1796, Hl = 1205, rowsL = [[40, 60, 300, 520], [40, 640, 300, 520]], xsL = [40, 620, 1200];
  const rr = []; for (const [, ry, , rh] of rowsL) for (const cx of xsL) rr.push([cx, ry, 556, rh]);
  const hs = detectHoles(img(Wl, Hl, (x, y) => rr.some((q) => inRect(q)(x, y))), Wl, Hl);
  assert.strictEqual(hs.length, 6, "6 lubang landscape");
  assert.deepStrictEqual(twinNumbersTB(hs), [1, 2, 3, 1, 2, 3], "atas-bawah: kolom sama = foto sama");
  assert.deepStrictEqual(twinNumbers(hs), [1, 1, 1, 2, 2, 2], "kiri-kanan (per baris) tetap ada, tapi bukan yang dimaksud di sini");
  const c = twinChoices(hs, 2, true);
  assert.strictEqual(c.prefer, "tb", "2 strip bertumpuk -> rekomendasi atas-bawah (juga di kanvas portrait)");
  assert.strictEqual(twinChoices(hs, 2, false).prefer, "tb", "jumlah salinan 2 mengalahkan bentuk kanvas");
}
// portrait 2 strip berdampingan x 3 baris: tetap kiri-kanan (perilaku lama tidak berubah)
{
  const rr = []; for (const cx of [0, 604]) for (const ry of [58, 509, 960]) rr.push([cx, ry, 601, 424]);
  const hs = detectHoles(img(1205, 1796, (x, y) => rr.some((q) => inRect(q)(x, y))), 1205, 1796);
  assert.deepStrictEqual(twinNumbers(hs), [1, 1, 2, 2, 3, 3]);
  assert.strictEqual(twinChoices(hs, 2, false).prefer, "lr", "2 kolom -> kiri-kanan");
}
// grid 2x2 ambigu: ikut bentuk kanvas, dan KEDUA pilihan tersedia untuk ditanyakan
{
  const hs = detectHoles(img(600, 640, (x, y) => [[40, 40, 200, 250], [360, 40, 200, 250], [40, 340, 200, 250], [360, 340, 200, 250]].some((q) => inRect(q)(x, y))), 600, 640);
  const l = twinChoices(hs, 2, true), p = twinChoices(hs, 2, false);
  assert(l.lr && l.tb && p.lr && p.tb, "2x2: dua-duanya valid");
  assert.strictEqual(l.prefer, "tb"); assert.strictEqual(p.prefer, "lr");
  assert.deepStrictEqual(twinNumbersTB(hs), [1, 2, 1, 2]);
}
// 1 strip vertikal 4 lubang: bukan kembar (tidak ada tawaran twin)
{
  const hs = detectHoles(img(600, 1800, (x, y) => [[50, 60, 500, 360], [50, 460, 500, 360], [50, 860, 500, 360], [50, 1260, 500, 360]].some((q) => inRect(q)(x, y))), 600, 1800);
  assert.strictEqual(twinChoices(hs, 2, false).prefer, null);
}
console.log("ok  kembar atas-bawah (landscape bertumpuk), kiri-kanan tetap, 2x2 ambigu, 1 strip bukan kembar");

// 7) dua baris oval, baris bawah GESER ke kiri (kolom tidak lurus) -> tetap ditawarkan "atas & bawah sama" urut kiri-kanan
{
  const W7 = 1157, H7 = 775, ov = (cx, cy, rx, ry) => (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 < 1;
  const top = [322, 543, 764, 985].map((cx) => ov(cx, 210, 100, 136)), bot = [212, 433, 654, 875].map((cx) => ov(cx, 575, 100, 136));
  const hs = detectHoles(img(W7, H7, (x, y) => [...top, ...bot].some((f) => f(x, y))), W7, H7);
  assert.strictEqual(hs.length, 8, "8 oval terdeteksi");
  const ch = twinChoices(hs, 2, true);
  assert.deepStrictEqual(ch.tb, [1, 2, 3, 4, 1, 2, 3, 4], "atas-bawah sama walau bergeser");
  assert.strictEqual(ch.lr, null); assert.strictEqual(ch.prefer, "tb");
  // ukuran beda -> bukan kembar
  const odd = hs.map((h, i) => (i === 5 ? { ...h, widthPct: h.widthPct * 0.5 } : h));
  assert.strictEqual(twinNumbersTB(odd, 15), null, "ukuran beda bukan kembar");
}
console.log("ok  slot-detect: baris bergeser (test 7)");

// 8) kolase 2x2 di kiri + 1 lubang tunggal di kanan (tinggi melintasi 2 baris): lubang tunggal = nomor TERAKHIR; di kiri = nomor PERTAMA
{
  const W8 = 1800, H8 = 1200;
  const q = [[0, 0, 413, 600], [416, 0, 413, 600], [0, 602, 413, 598], [416, 602, 413, 598]], lone = [1120, 364, 380, 476];
  let r8 = detectHoles(img(W8, H8, (x, y) => q.some((b) => inRect(b)(x, y)) || inRect(lone)(x, y)), W8, H8, { rotate: false });
  assert.strictEqual(r8.length, 5);
  assert(r8[4].xPct > 60 && r8[0].xPct < 1 && r8[3].xPct > 20 && r8[3].xPct < 30, "tunggal kanan = terakhir");
  const lq = q.map(([x, y, w, h]) => [x + 1000, y, w, h]), lone2 = [100, 364, 380, 476];
  r8 = detectHoles(img(W8 + 600, H8, (x, y) => lq.some((b) => inRect(b)(x, y)) || inRect(lone2)(x, y)), W8 + 600, H8, { rotate: false });
  assert(r8[0].xPct < 10 && r8[1].xPct > 30, "tunggal kiri = pertama");
  // bleed: celah sempit antar kotak dibatasi setengah celah; sisi bebas dapat bleed penuh
  const bs = r8.slice(1).map((b) => ({ xPct: b.xPct, yPct: b.yPct, widthPct: b.widthPct, heightPct: b.heightPct }));
  const sd = bleedSides(bs, 0.8, 0.8), g = growBoxSides(bs[0], sd[0]);
  assert(g.xPct + g.widthPct <= bs[1].xPct + bs[1].widthPct, "tidak menumpuk");
  assert(g.xPct + g.widthPct < bs[1].xPct + 0.01, "tidak menembus tetangga");
}
console.log("ok  slot-detect: lubang tunggal + bleed celah sempit (test 8)");
