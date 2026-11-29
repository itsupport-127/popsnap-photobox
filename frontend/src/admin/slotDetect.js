// Deteksi otomatis "lubang foto" pada gambar template: area TRANSPARAN yang tertutup di dalam gambar (PNG berlubang).
// Murni (tanpa DOM) supaya bisa diuji. Masukan: piksel RGBA (Uint8ClampedArray / Uint8Array), lebar, tinggi.
// Keluaran: kotak dalam persen gambar [0..100], terurut baris demi baris (kiri ke kanan), beserta "fill" = seberapa penuh kotak itu.

const ALPHA_MAX = 40;        // alpha <= ini dianggap transparan
const MIN_SIDE = 0.04;       // sisi terpendek lubang minimal 4% sisi pendek gambar (membuang noda / lubang kecil)
const MIN_AREA = 0.006;      // luas lubang minimal 0,6% luas gambar

export function detectHoles(data, w, h, opts = {}) {
  const alphaMax = opts.alphaMax ?? ALPHA_MAX;
  const n = w * h;
  const seen = new Uint8Array(n);
  const stack = new Int32Array(n);
  const holes = [];
  for (let start = 0; start < n; start++) {
    if (seen[start] || data[start * 4 + 3] > alphaMax) continue;
    // isi area transparan yang saling bersambung (4 arah)
    let sp = 0, area = 0, x0 = w, y0 = h, x1 = -1, y1 = -1, touchesEdge = false;
    stack[sp++] = start; seen[start] = 1;
    while (sp) {
      const p = stack[--sp], x = p % w, y = (p - x) / w;
      area++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touchesEdge = true;
      if (x > 0) { const q = p - 1; if (!seen[q] && data[q * 4 + 3] <= alphaMax) { seen[q] = 1; stack[sp++] = q; } }
      if (x < w - 1) { const q = p + 1; if (!seen[q] && data[q * 4 + 3] <= alphaMax) { seen[q] = 1; stack[sp++] = q; } }
      if (y > 0) { const q = p - w; if (!seen[q] && data[q * 4 + 3] <= alphaMax) { seen[q] = 1; stack[sp++] = q; } }
      if (y < h - 1) { const q = p + w; if (!seen[q] && data[q * 4 + 3] <= alphaMax) { seen[q] = 1; stack[sp++] = q; } }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    // Transparan yang menyentuh tepi gambar: biasanya ruang kosong di luar bingkai (bentuk cincin / tidak penuh) -> bukan lubang.
    // Tapi lubang yang memang mentok di tepi (mis. 2 strip berdampingan tanpa margin) berbentuk persegi PENUH dan bukan seluruh gambar -> tetap lubang.
    if (touchesEdge && (area / (bw * bh) < 0.92 || bw * bh > n * 0.7)) continue;
    if (Math.min(bw, bh) < Math.min(w, h) * MIN_SIDE || area < n * MIN_AREA) continue;
    holes.push({ x: x0, y: y0, w: bw, h: bh, fill: area / (bw * bh) });
  }
  // urut: baris demi baris. Lubang dianggap satu baris kalau pusat vertikalnya berdekatan.
  holes.sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2));
  const rows = [];
  for (const hole of holes) {
    const cy = hole.y + hole.h / 2;
    const row = rows.find((r) => Math.abs(r.cy - cy) < Math.max(hole.h, r.hh) * 0.4);
    if (row) { row.items.push(hole); row.cy = (row.cy * (row.items.length - 1) + cy) / row.items.length; row.hh = Math.max(row.hh, hole.h); } else rows.push({ cy, hh: hole.h, items: [hole] });
  }
  return rows.flatMap((r) => r.items.sort((a, b) => a.x - b.x)).map((r) => ({
    xPct: (r.x / w) * 100, yPct: (r.y / h) * 100, widthPct: (r.w / w) * 100, heightPct: (r.h / h) * 100,
    fill: Math.round(r.fill * 100) / 100,
  }));
}

/** Petakan kotak (persen gambar) ke persen kanvas, menurut posisi layer gambar di kanvas. */
export function mapToCanvas(box, layer) {
  return {
    xPct: layer.xPct + (box.xPct / 100) * layer.widthPct,
    yPct: layer.yPct + (box.yPct / 100) * layer.heightPct,
    widthPct: (box.widthPct / 100) * layer.widthPct,
    heightPct: (box.heightPct / 100) * layer.heightPct,
  };
}

/** Lebarkan kotak (persen kanvas) sebesar `bleedPx` piksel ke tiap sisi supaya foto sedikit masuk ke bawah bingkai
 *  dan tidak ada celah tipis dari latar transparan. Tetap di dalam kanvas. */
export function growBox(box, bleedPx, canvasW, canvasH) {
  const bx = (bleedPx / canvasW) * 100, by = (bleedPx / canvasH) * 100;
  const x0 = Math.max(0, box.xPct - bx), y0 = Math.max(0, box.yPct - by);
  const x1 = Math.min(100, box.xPct + box.widthPct + bx), y1 = Math.min(100, box.yPct + box.heightPct + by);
  return { xPct: x0, yPct: y0, widthPct: x1 - x0, heightPct: y1 - y0 };
}

/** Cari "kembaran": tiap baris berisi jumlah lubang sama (>= 2) yang sejajar dan sama ukuran, mis. 2 strip kembar berdampingan.
 *  Mengembalikan nomor foto per lubang (lubang kembar -> nomor sama), atau null kalau bukan pola kembar. `holes` sudah terurut baris demi baris. */
export function twinNumbers(holes, tol = 2) {
  if (holes.length < 4) return null;
  const rows = [];
  for (const h of holes) {
    const r = rows.find((x) => Math.abs(x[0].yPct + x[0].heightPct / 2 - (h.yPct + h.heightPct / 2)) < x[0].heightPct * 0.4);
    if (r) r.push(h); else rows.push([h]);
  }
  const k = rows[0].length;
  if (k < 2 || rows.length < 2 || rows.some((r) => r.length !== k)) return null;
  const near = (a, b, tol) => Math.abs(a - b) <= tol;
  const first = rows[0];
  for (const r of rows) for (let i = 0; i < k; i++) {
    if (!near(r[i].xPct, first[i].xPct, tol) || !near(r[i].widthPct, first[i].widthPct, tol) || !near(r[i].heightPct, first[0].heightPct, tol)) return null;
  }
  const out = [];
  rows.forEach((r, ri) => r.forEach(() => out.push(ri + 1)));
  return out;
}

/** Tempat menyisipkan slot foto baru: tepat di bawah gambar template yang DIKUNCI (bingkai / "Background"), supaya foto selalu
 *  berada di belakang bingkai. Kalau belum ada gambar terkunci, di paling atas seperti biasa. */
export function slotInsertIndex(layers) {
  const i = layers.findIndex((l) => l.type === "image" && l.locked);
  return i < 0 ? layers.length : i;
}
/** Sisipkan layer baru: slot foto di bawah bingkai terkunci, layer lain di paling atas. */
export function placeNewLayers(layers, items) {
  const slots = items.filter((l) => l.type === "photo-slot"), rest = items.filter((l) => l.type !== "photo-slot");
  const at = slotInsertIndex(layers);
  return [...layers.slice(0, at), ...slots, ...layers.slice(at), ...rest];
}
