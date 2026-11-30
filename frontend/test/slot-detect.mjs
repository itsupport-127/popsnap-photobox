// node test/slot-detect.mjs : uji deteksi lubang foto pada gambar template sintetis
import assert from "node:assert";
import { detectHoles, mapToCanvas, growBox, twinNumbers, slotInsertIndex, placeNewLayers } from "../src/admin/slotDetect.js";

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
