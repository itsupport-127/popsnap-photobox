// Deteksi otomatis "lubang foto" pada gambar template: area TRANSPARAN yang tertutup di dalam gambar (PNG berlubang).
// Murni (tanpa DOM) supaya bisa diuji. Masukan: piksel RGBA (Uint8ClampedArray / Uint8Array), lebar, tinggi.
// Keluaran: kotak dalam persen gambar [0..100], terurut baris demi baris (kiri ke kanan), beserta "fill" = seberapa penuh kotak itu.

const ALPHA_MAX = 40;        // alpha <= ini dianggap transparan
const MIN_SIDE = 0.04;       // sisi terpendek lubang minimal 4% sisi pendek gambar (membuang noda / lubang kecil)
const MIN_AREA = 0.006;      // luas lubang minimal 0,6% luas gambar

/** Persegi panjang terkecil (boleh miring) yang membungkus titik tepi lubang. Hanya dipakai kalau MIRING nyata (>= 1,5 derajat) dan lubangnya memang
 *  mirip persegi panjang (area lubang >= 90% persegi miring itu, dan persegi miring jauh lebih rapat dari kotak biasa, > 4%). Selain itu null (pakai kotak biasa). */
function fitRect(pts, area) {
  if (pts.length < 8) return null;
  const evalAt = (deg) => {
    const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      const u = pts[i] * c + pts[i + 1] * s, v = -pts[i] * s + pts[i + 1] * c;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    const w = u1 - u0 + 1, h = v1 - v0 + 1;
    return { deg, w, h, a: w * h, cu: (u0 + u1) / 2, cv: (v0 + v1) / 2 };
  };
  const base = evalAt(0);
  let best = base;
  for (let d = -45; d <= 45; d += 1) { const r = evalAt(d); if (r.a < best.a) best = r; }
  for (let d = best.deg - 1; d <= best.deg + 1; d += 0.1) { const r = evalAt(d); if (r.a < best.a) best = r; }
  if (Math.abs(best.deg) < 1.5 || best.a > base.a / 1.04 || area / best.a < 0.9) return null;
  const t = (best.deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  // pusat di koordinat gambar: balikkan proyeksi (u,v) -> (x,y)
  return { cx: best.cu * c - best.cv * s, cy: best.cu * s + best.cv * c, w: best.w, h: best.h, rotation: Math.round(best.deg * 10) / 10, fill: area / best.a };
}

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
    const edge = []; // titik tepi lubang (pasangan x,y), dipakai mencari persegi panjang miring
    stack[sp++] = start; seen[start] = 1;
    while (sp) {
      const p = stack[--sp], x = p % w, y = (p - x) / w;
      area++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touchesEdge = true;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || data[(p - 1) * 4 + 3] > alphaMax || data[(p + 1) * 4 + 3] > alphaMax || data[(p - w) * 4 + 3] > alphaMax || data[(p + w) * 4 + 3] > alphaMax) edge.push(x, y);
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
    holes.push({ x: x0, y: y0, w: bw, h: bh, fill: area / (bw * bh), rect: opts.rotate === false ? null : fitRect(edge, area) });
  }
  // urut: baris demi baris. Lubang dianggap satu baris kalau pusat vertikalnya berdekatan.
  holes.sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2));
  const rows = [];
  for (const hole of holes) {
    const cy = hole.y + hole.h / 2;
    const row = rows.find((r) => Math.abs(r.cy - cy) < Math.max(hole.h, r.hh) * 0.4);
    if (row) { row.items.push(hole); row.cy = (row.cy * (row.items.length - 1) + cy) / row.items.length; row.hh = Math.max(row.hh, hole.h); } else rows.push({ cy, hh: hole.h, items: [hole] });
  }
  let ordered = rows.flatMap((r) => r.items.sort((a, b) => a.x - b.x));
  // Satu lubang "sendirian" (mis. 1 foto besar di sisi kanan, 4 foto kolase di sisi kiri): tingginya melintasi beberapa baris lubang lain dan
  // lubang lain seluruhnya ada di satu sisinya. Jangan disisipkan di tengah urutan: nomor PERTAMA kalau di kiri, TERAKHIR kalau di kanan.
  const lone = ordered.length >= 4 ? ordered.find((a) => {
    const others = ordered.filter((o) => o !== a);
    const left = others.every((o) => o.x + o.w <= a.x), right = others.every((o) => o.x >= a.x + a.w);
    if (!left && !right) return false;
    const spanned = new Set(others.filter((o) => o.y < a.y + a.h && o.y + o.h > a.y).map((o) => Math.round((o.y + o.h / 2) / Math.max(1, o.h))));
    return spanned.size >= 2;
  }) : null;
  if (lone) { const rest = ordered.filter((o) => o !== lone); ordered = rest.every((o) => o.x + o.w <= lone.x) ? [...rest, lone] : [lone, ...rest]; }
  return ordered.map((r) => {
    // Lubang miring: kotak = persegi panjang TANPA rotasi di pusat yang sama, lalu diputar `rotation` derajat (searah jarum jam, seperti CSS).
    const m = r.rect;
    const box = m ? { x: m.cx - m.w / 2, y: m.cy - m.h / 2, w: m.w, h: m.h } : r;
    return {
      xPct: (box.x / w) * 100, yPct: (box.y / h) * 100, widthPct: (box.w / w) * 100, heightPct: (box.h / h) * 100,
      fill: Math.round((m ? m.fill : r.fill) * 100) / 100, rotation: m ? m.rotation : 0,
    };
  });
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
export function growBox(box, bleedPx, canvasW, canvasH, rotated = false) {
  const bx = (bleedPx / canvasW) * 100, by = (bleedPx / canvasH) * 100;
  if (rotated) { // lubang miring: lebarkan di sekitar pusat tanpa dipotong ke tepi kanvas (kotaknya belum diputar, jadi bisa melewati tepi tanpa masalah)
    return { xPct: box.xPct - bx, yPct: box.yPct - by, widthPct: box.widthPct + 2 * bx, heightPct: box.heightPct + 2 * by };
  }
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

/** Kembar atas-bawah untuk strip yang posisinya BERGESER (mis. baris bawah geser ke kiri/kanan sehingga kolomnya tidak lurus):
 *  tiap baris berisi jumlah lubang sama dengan ukuran sama; lubang ke-n (dari kiri) di tiap baris memakai foto yang sama. -> [1,2,3,4,1,2,3,4]. */
function twinByRowOrder(holes) {
  const rows = [];
  for (const h of holes) {
    const r = rows.find((x) => Math.abs(x[0].yPct + x[0].heightPct / 2 - (h.yPct + h.heightPct / 2)) < x[0].heightPct * 0.4);
    if (r) r.push(h); else rows.push([h]);
  }
  const k = rows[0].length;
  if (k < 2 || rows.length < 2 || rows.some((r) => r.length !== k)) return null;
  const ref = rows[0][0];
  const same = (a, b) => Math.abs(a - b) <= b * 0.1; // ukuran harus sama (selisih maks 10%), terlepas dari toleransi posisi
  if (holes.some((h) => !same(h.widthPct, ref.widthPct) || !same(h.heightPct, ref.heightPct))) return null;
  rows.forEach((r) => r.sort((a, b) => a.xPct - b.xPct));
  const idx = new Map(); rows.forEach((r) => r.forEach((h, i) => idx.set(h, i + 1)));
  return holes.map((h) => idx.get(h));
}

/** Kembar ATAS-BAWAH: dua strip (atau lebih) bertumpuk, tiap kolom berisi foto yang sama. Mis. 2 strip landscape (3 lubang
 *  berjajar) di atas & di bawah -> [1,2,3,1,2,3]. Kebalikan twinNumbers (kembar kiri-kanan, bernomor per BARIS). */
export function twinNumbersTB(holes, tol = 2) {
  if (holes.length < 4) return null;
  const cols = [];
  for (const h of holes) {
    const c = cols.find((x) => Math.abs(x[0].xPct + x[0].widthPct / 2 - (h.xPct + h.widthPct / 2)) < x[0].widthPct * 0.4);
    if (c) c.push(h); else cols.push([h]);
  }
  const m = cols[0].length;
  if (m < 2 || cols.length < 2 || cols.some((c) => c.length !== m)) return twinByRowOrder(holes);
  cols.sort((a, b) => a[0].xPct - b[0].xPct);
  cols.forEach((c) => c.sort((a, b) => a.yPct - b.yPct));
  const near = (a, b) => Math.abs(a - b) <= tol;
  const first = cols[0];
  for (const c of cols) for (let i = 0; i < m; i++) {
    if (!near(c[i].yPct, first[i].yPct) || !near(c[i].heightPct, first[i].heightPct) || !near(c[i].widthPct, first[0].widthPct)) return twinByRowOrder(holes);
  }
  const idx = new Map(); cols.forEach((c, ci) => c.forEach((h) => idx.set(h, ci + 1)));
  return holes.map((h) => idx.get(h));
}

/** Pilihan nomor foto untuk lubang kembar: { lr, tb, prefer }. prefer = yang paling masuk akal ("lr" | "tb" | null):
 *  jumlah salinan 2 (2 strip) menang; kalau sama-sama 2 (grid 2x2) atau tidak ada yang 2, ikut bentuk kanvas
 *  (landscape -> atas-bawah, portrait -> kiri-kanan). Admin tetap ditanya, ini cuma urutan/rekomendasi. */
export function twinChoices(holes, tol = 2, landscape = false) {
  const lr = twinNumbers(holes, tol), tb = twinNumbersTB(holes, tol);
  const copies = (t) => (t ? holes.length / new Set(t).size : 0);
  let prefer = null;
  if (lr && tb) {
    const cl = copies(lr), ct = copies(tb);
    prefer = cl === 2 && ct !== 2 ? "lr" : ct === 2 && cl !== 2 ? "tb" : landscape ? "tb" : "lr";
  } else if (lr) prefer = "lr"; else if (tb) prefer = "tb";
  return { lr, tb, prefer };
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

/** Lebar bleed per sisi untuk tiap kotak (persen kanvas): bleed penuh, tapi kalau ada kotak lain di dekatnya (celah sempit, mis. kolase 2x2 hanya
 *  beda beberapa piksel) dibatasi setengah celah supaya foto tetangga tidak saling menumpuk. Mengembalikan [{l,r,t,b}] sejajar `boxes`. */
export function bleedSides(boxes, bx, by) {
  return boxes.map((a, i) => {
    let l = bx, r = bx, t = by, b = by;
    boxes.forEach((o, j) => {
      if (i === j) return;
      const vOver = o.yPct < a.yPct + a.heightPct && o.yPct + o.heightPct > a.yPct;
      const hOver = o.xPct < a.xPct + a.widthPct && o.xPct + o.widthPct > a.xPct;
      if (vOver) {
        const gr = o.xPct - (a.xPct + a.widthPct); if (gr >= 0) r = Math.min(r, gr / 2);
        const gl = a.xPct - (o.xPct + o.widthPct); if (gl >= 0) l = Math.min(l, gl / 2);
      }
      if (hOver) {
        const gb = o.yPct - (a.yPct + a.heightPct); if (gb >= 0) b = Math.min(b, gb / 2);
        const gt = a.yPct - (o.yPct + o.heightPct); if (gt >= 0) t = Math.min(t, gt / 2);
      }
    });
    return { l, r, t, b };
  });
}

/** Seperti growBox, tapi bleed per sisi (dari bleedSides). Tetap di dalam kanvas (kecuali kotak miring). */
export function growBoxSides(box, sd, rotated = false) {
  if (rotated) { const bx = (sd.l + sd.r) / 2, by = (sd.t + sd.b) / 2; return { xPct: box.xPct - bx, yPct: box.yPct - by, widthPct: box.widthPct + 2 * bx, heightPct: box.heightPct + 2 * by }; }
  const x0 = Math.max(0, box.xPct - sd.l), y0 = Math.max(0, box.yPct - sd.t);
  const x1 = Math.min(100, box.xPct + box.widthPct + sd.r), y1 = Math.min(100, box.yPct + box.heightPct + sd.b);
  return { xPct: x0, yPct: y0, widthPct: x1 - x0, heightPct: y1 - y0 };
}
