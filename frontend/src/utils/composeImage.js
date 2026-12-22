import { photoSlotPlan } from "./templatePhotos";
import { ADJ_MAX } from "./photoAdjust";
import { filterCss, getLutFilter, getSafeParams, getQualityCfg } from "./filters";
import { filterCanvasSafe, canUseSafe } from "./safeFilter";
import { applyLut, loadLut } from "./lut";

// ==========================================================
// composeImage — merender SEMUA layer template (gambar, slot foto,
// teks, shape) jadi satu gambar akhir, sesuai urutan depan-belakang
// yang diatur admin di Template Editor.
//
// Layer array: index 0 = PALING BELAKANG, index terakhir = PALING DEPAN
// (persis konsep layer di Photoshop/dslrBooth).
//
// Tipe layer yang didukung:
//   "image"      -> gambar statis (background/foreground/dekorasi)
//   "photo-slot" -> foto hasil sesi, dipotong sesuai shapeKind
//   "text"       -> teks custom (nama event, tanggal, dst)
//   "shape"      -> bentuk solid (kotak/rounded/lingkaran) buat dekorasi
//
// Posisi semua layer disimpan dalam PERSEN (0-100) terhadap ukuran
// template asli, supaya tetap akurat di ukuran render berapa pun.
// ==========================================================

/**
 * @param {object} params
 * @param {number} params.canvasWidth
 * @param {number} params.canvasHeight
 * @param {Array} params.layers - array layer, urutan index = urutan depan-belakang
 * @param {Array<string>} params.photos - dataURL foto terpilih. Foto ke-n mengisi slot dengan NOMOR foto terkecil ke-n
 *        (slot hasil Copy yang bernomor sama menampilkan foto yang sama) — lihat utils/templatePhotos.js
 * @param {boolean} [params.strictImages=true] - true: gambar template/bingkai yang gagal dimuat menggagalkan render (supaya dicoba ulang).
 *        false: gambar itu DILEWATI dan dicatat sebagai peringatan (consumeComposeWarnings) — dipakai sebagai upaya terakhir supaya tamu tetap dapat hasil.
 * @param {object} params.editorState - { filter, mirror } — cuma berlaku ke layer "photo-slot"
 * @returns {Promise<string>} dataURL hasil akhir (PNG)
 */
let composeWarnings = [];
/** Peringatan dari composeImage terakhir (mis. filter gagal dimuat); dibaca sekali lalu dikosongkan. */
export function consumeComposeWarnings() { const w = composeWarnings; composeWarnings = []; return w; }

export async function composeImage({ canvasWidth, canvasHeight, layers = [], photos = [], editorState = { filter: "none", mirror: false }, backgroundColor = "#ffffff", scale = 1, strictImages = true }) {
  // scale = kelipatan resolusi hasil (2 -> 2400x3600 untuk template 1200x1800). Semua layer tetap digambar dalam satuan template
  // (posisi, ukuran, huruf, garis tepi ikut membesar), tapi FOTO diperkecil ke ukuran slot yang sebenarnya -> foto jauh lebih tajam.
  const sc = Math.max(1, Math.min(4, Number(scale) || 1), 1);
  const k = Math.min(sc, 8000 / Math.max(canvasWidth, canvasHeight)); // batas aman ukuran kanvas browser
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(canvasWidth * k);
  canvas.height = Math.round(canvasHeight * k);
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = backgroundColor || "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(canvas.width / canvasWidth, canvas.height / canvasHeight);
  const px = canvas.width / canvasWidth; // piksel nyata per satuan template

  const plan = photoSlotPlan(layers);
  const photoFor = async (layer) => {
    const photo = photos[plan.indexByLayer.get(layer.id)];
    return photo ? loadImage(photo) : null;
  };
  const adjFor = (layer) => editorState.adjust?.[plan.indexByLayer.get(layer.id)];
  for (const layer of layers) await drawLayer(ctx, layer, canvasWidth, canvasHeight, editorState, photoFor, adjFor, px, strictImages);
  await drawStickers(ctx, editorState, canvasWidth, canvasHeight);

  return canvas.toDataURL("image/png");
}


/** Render SATU layer (gambar / slot foto / shape / teks) ke ctx. `photoFor(layer)` -> gambar/canvas untuk slot foto (atau null). */
async function drawLayer(ctx, layer, canvasWidth, canvasHeight, editorState, photoFor, adjFor, px = 1, strictImages = true) {
  if (layer.visible === false) return; // layer disembunyikan (ikon mata) di Template Editor
  const x = (layer.xPct / 100) * canvasWidth;
  const y = (layer.yPct / 100) * canvasHeight;
  const w = (layer.widthPct / 100) * canvasWidth;
  const h = (layer.heightPct / 100) * canvasHeight;
  const sw = Math.max(0, Number(layer.strokeWidth) || 0);
  const shadow = layer.shadow?.enabled ? layer.shadow : null;

  ctx.save();
  ctx.globalAlpha = layer.opacity ?? 1;
  ctx.translate(x + w / 2, y + h / 2);
  if (layer.rotation) ctx.rotate((layer.rotation * Math.PI) / 180);

  try {
    if (layer.type === "image" && layer.imageUrl) {
      const img = await loadImage(layer.imageUrl);
      // Gambar memenuhi seluruh kotak layer (melar bila kotak tidak proporsional) — SAMA dengan object-fit: fill di preview
      if (shadow) setShadow(ctx, shadow, px);
      ctx.drawImage(img, -w / 2, -h / 2, w, h);
      clearShadow(ctx);
      if (sw > 0) strokeInside(ctx, "rectangle", w, h, sw, layer.strokeColor);
    } else if (layer.type === "photo-slot") {
      let img = photoFor ? await photoFor(layer) : null;
      if (img) {
        const lutF = getLutFilter(editorState.filter);
        if (lutF) { // filter LUT (.cube): diproses penuh resolusi sebelum digambar
          let lutErr = null;
          for (let attempt = 0; attempt < 2; attempt++) { // gagal sesaat (jaringan / berkas sibuk): coba sekali lagi sebelum menyerah
            try { img = applyLut(img, await loadLut(lutF.url, lutF.size), lutF.intensity ?? 100); lutErr = null; break; } catch (e) { lutErr = e; }
          }
          if (lutErr) composeWarnings.push(`Filter "${editorState.filter}" gagal dimuat, foto tercetak tanpa filter.`);
          if (lutErr) console.error(`[filter] LUT "${editorState.filter}" gagal dimuat (${lutErr.message}); foto ini dicetak TANPA filter.`);
        }
        // Bayangan digambar dulu dari bentuk slot (tidak bisa dari foto yang di-clip, karena bayangan ikut terpotong)
        if (shadow) {
          ctx.save();
          setShadow(ctx, shadow, px);
          ctx.fillStyle = "#000000";
          buildShapePath(ctx, layer.shapeKind, -w / 2, -h / 2, w, h);
          ctx.fill();
          ctx.restore();
        }
        // Kualitas: foto diperkecil BERTAHAP ke ukuran slot, lalu filter "jaga detail" (tanpa memotong bayangan) + pertajam tipis
        // diterapkan pada piksel slot (utils/safeFilter.js). Filter LUT / blur / nama lama tetap lewat jalur CSS.
        const q = getQualityCfg();
        let sp = getSafeParams(editorState.filter);
        if (sp && !canUseSafe(sp)) sp = null;
        if (sp || q.sharpen > 0) {
          const w2 = Math.max(1, Math.round(w * px)), h2 = Math.max(1, Math.round(h * px)); // piksel nyata slot
          const tc = document.createElement("canvas");
          tc.width = w2; tc.height = h2;
          const tctx = tc.getContext("2d", { willReadFrequently: true });
          if (editorState.mirror) { tctx.translate(w2, 0); tctx.scale(-1, 1); }
          if (!sp && !lutF && editorState.filter && editorState.filter !== "none") tctx.filter = filterCss(editorState.filter);
          drawImageCover(tctx, img, 0, 0, w2, h2, adjFor ? adjFor(layer) : null, !!editorState.mirror);
          tctx.filter = "none";
          filterCanvasSafe(tc, sp || {}, q.sharpen);
          buildShapePath(ctx, layer.shapeKind, -w / 2, -h / 2, w, h);
          ctx.clip();
          ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
          ctx.drawImage(tc, -w / 2, -h / 2, w, h);
          tc.width = tc.height = 0;
        } else {
          if (editorState.mirror) ctx.scale(-1, 1);
          if (editorState.filter && editorState.filter !== "none") ctx.filter = filterCss(editorState.filter);
          buildShapePath(ctx, layer.shapeKind, -w / 2, -h / 2, w, h);
          ctx.clip();
          drawImageCover(ctx, img, -w / 2, -h / 2, w, h, adjFor ? adjFor(layer) : null, !!editorState.mirror);
        }
        ctx.filter = "none"; // filter foto tidak boleh ikut mewarnai garis tepi
        if (sw > 0) strokeInside(ctx, layer.shapeKind, w, h, sw, layer.strokeColor);
      }
    } else if (layer.type === "shape") {
      buildShapePath(ctx, layer.shapeKind, -w / 2, -h / 2, w, h);
      if (layer.fillColor && layer.fillColor !== "transparent") {
        if (shadow) setShadow(ctx, shadow, px);
        ctx.fillStyle = layer.fillColor;
        ctx.fill();
        clearShadow(ctx);
      }
      if (sw > 0) strokeInside(ctx, layer.shapeKind, w, h, sw, layer.strokeColor, shadow);
    } else if (layer.type === "text") {
      if (shadow) setShadow(ctx, shadow, px);
      ctx.fillStyle = layer.color || "#000000";
      const weight = layer.bold ? "bold" : "normal";
      ctx.font = `${layer.italic ? "italic " : ""}${weight} ${layer.fontSize || 48}px ${layer.fontFamily || "sans-serif"}`;
      ctx.textAlign = layer.align || "center";
      ctx.textBaseline = "middle";
      // Origin (0,0) di sini itu TITIK TENGAH kotak layer (karena translate di atas), bukan pojok kiri atas
      const textX = layer.align === "left" ? -w / 2 : layer.align === "right" ? w / 2 : 0;
      ctx.fillText(layer.text || "", textX, 0);
    }
  } catch (err) {
    console.error(`[composeImage] Gagal render layer ${layer.type} (${layer.id}):`, err.message);
    // Gambar template (bingkai / latar) yang gagal dimuat TIDAK boleh diam-diam hilang dari hasil: gagalkan render supaya dicoba lagi,
    // bukan mencetak foto tanpa bingkai. Layer lain (teks, foto, dll.) tetap dilewati seperti semula.
    if (layer.type === "image" && layer.imageUrl) {
      if (strictImages) { ctx.restore(); err.templateImage = true; throw err; }
      composeWarnings.push(`Gambar template "${layer.name || layer.id || "tanpa nama"}" tidak bisa dimuat (file hilang?), hasil tercetak TANPA gambar itu. Periksa template di Admin.`);
    }
  }

  ctx.restore();
}

/** Stiker (Editor > Add sticker) selalu paling atas. Posisi & ukuran dalam % kanvas, sama dengan pratinjau. */
async function drawStickers(ctx, editorState, canvasWidth, canvasHeight) {
  // Stiker (Editor > Add sticker) selalu paling atas. Posisi & ukuran dalam % kanvas, sama dengan pratinjau.
  for (const st of editorState.stickers ?? []) {
    if (!st || !st.src) continue; // data lama (emoji teks) dilewati
    try {
      const img = await loadImage(st.src);
      const w = ((Number(st.w) || 18) / 100) * canvasWidth;
      const ar = Number(st.ar) || img.width / img.height || 1;
      const h = w / ar;
      ctx.save();
      ctx.translate(((Number(st.x) || 0) / 100) * canvasWidth, ((Number(st.y) || 0) / 100) * canvasHeight);
      if (st.rot) ctx.rotate((st.rot * Math.PI) / 180);
      ctx.drawImage(img, -w / 2, -h / 2, w, h);
      ctx.restore();
    } catch (err) {
      console.error("[composeImage] Gagal menggambar stiker:", err?.message || err);
    }
  }
}

/**
 * Pembuat frame untuk TEMPLATE ANIMASI. Bagian statis (gambar, shape, teks, stiker) digambar SEKALI ke kanvas bantu,
 * lalu tiap frame hanya slot foto yang digambar ulang dengan frame klipnya (mirror + filter + LUT ikut pilihan tamu).
 * @returns {{ canvas, width, height, render(slotFrames: Array<drawable|null>) }}  slotFrames[n] = frame untuk foto ke-n
 */
export async function createAnimatedComposer({ canvasWidth, canvasHeight, layers = [], editorState = { filter: "none", mirror: false }, backgroundColor = "#ffffff", outWidth = 480 }) {
  const scale = outWidth / canvasWidth;
  const W = Math.max(2, Math.round(canvasWidth * scale) & ~1);
  const H = Math.max(2, Math.round(canvasHeight * scale) & ~1);
  const sx = W / canvasWidth, sy = H / canvasHeight;
  const plan = photoSlotPlan(layers);
  const visible = layers.filter((l) => l.visible !== false);

  const makeCanvas = () => { const c = document.createElement("canvas"); c.width = W; c.height = H; return c; };
  // Pecah layer jadi urutan: [bagian statis][slot][bagian statis][slot]...[stiker]
  const parts = [];
  let cur = null;
  const flush = () => { if (cur) { parts.push(cur); cur = null; } };
  for (const l of visible) {
    if (l.type === "photo-slot") { flush(); parts.push({ slot: l }); }
    else (cur ??= { layers: [] }).layers.push(l);
  }
  flush();
  for (const p of parts) {
    if (p.slot) continue;
    p.canvas = makeCanvas();
    const c = p.canvas.getContext("2d");
    c.scale(sx, sy);
    for (const l of p.layers) await drawLayer(c, l, canvasWidth, canvasHeight, editorState, null);
  }
  const stickers = makeCanvas();
  {
    const c = stickers.getContext("2d");
    c.scale(sx, sy);
    await drawStickers(c, editorState, canvasWidth, canvasHeight);
  }
  // Bagian paling bawah: warna latar
  const out = makeCanvas();
  const octx = out.getContext("2d");

  let lut = null;
  const lutF = getLutFilter(editorState.filter);
  if (lutF) { try { lut = await loadLut(lutF.url, lutF.size); } catch { lut = null; } }

  const adjFor = (layer) => editorState.adjust?.[plan.indexByLayer.get(layer.id)];
  async function render(slotFrames) {
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.globalAlpha = 1;
    octx.fillStyle = backgroundColor || "#ffffff";
    octx.fillRect(0, 0, W, H);
    // Tiap frame sumber diberi filter LUT sekali per slot-nomor (slot bernomor sama berbagi hasil)
    const lutCache = new Map();
    const photoFor = async (layer) => {
      const n = plan.indexByLayer.get(layer.id);
      let f = slotFrames[n];
      if (!f) return null;
      if (lut) {
        if (!lutCache.has(n)) { try { lutCache.set(n, applyLut(f, lut, lutF.intensity ?? 100, 640)); } catch { lutCache.set(n, f); } }
        f = lutCache.get(n);
      }
      return f;
    };
    for (const p of parts) {
      if (p.canvas) { octx.drawImage(p.canvas, 0, 0); continue; }
      octx.save();
      octx.scale(sx, sy);
      await drawLayer(octx, p.slot, canvasWidth, canvasHeight, editorState, photoFor, adjFor);
      octx.restore();
    }
    octx.drawImage(stickers, 0, 0);
    return out;
  }
  return { canvas: out, width: W, height: H, render };
}

/** Bayangan: offset kanvas TIDAK ikut rotasi layer, jadi arahnya tetap (sama dengan preview CSS). */
function setShadow(ctx, sh, px = 1) { // offset & blur bayangan canvas dihitung dalam piksel nyata (tidak ikut ctx.scale)
  const rad = ((sh.angle ?? -45) * Math.PI) / 180;
  const d = sh.distance ?? 10;
  ctx.shadowColor = sh.color || "#000000";
  ctx.shadowOffsetX = Math.cos(rad) * d * px;
  ctx.shadowOffsetY = -Math.sin(rad) * d * px;
  ctx.shadowBlur = (sh.spread ?? 20) * px;
}
function clearShadow(ctx) {
  ctx.shadowColor = "transparent";
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  ctx.shadowBlur = 0;
}

/** Garis tepi di DALAM kotak layer (sama dengan border-box di preview CSS). */
function strokeInside(ctx, shapeKind, w, h, sw, color, shadow) {
  const i = sw / 2;
  buildShapePath(ctx, shapeKind, -w / 2 + i, -h / 2 + i, w - sw, h - sw, shapeKind === "rounded" ? Math.max(0, Math.min(w, h) * 0.15 - i) : undefined);
  ctx.strokeStyle = color || "#000000";
  ctx.lineWidth = sw;
  if (shadow) setShadow(ctx, shadow, px);
  ctx.stroke();
  clearShadow(ctx);
}

/**
 * Bangun path shape (dipakai untuk clip foto ATAU fill/stroke shape dekorasi).
 */
/** Titik bintang 5 sudut (0..1 dalam kotak): jari-jari luar 0,5 dan dalam 0,5 x 0,382, lalu diregangkan memenuhi kotak. */
export const STAR_POINTS = (() => {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5, r = i % 2 === 0 ? 1 : 0.382;
    pts.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  return pts.map(([px, py]) => [(px - x0) / (x1 - x0), (py - y0) / (y1 - y0)]);
})();

function buildShapePath(ctx, shapeKind, x, y, w, h, radiusOverride) {
  ctx.beginPath();
  if (shapeKind === "circle") {
    ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  } else if (shapeKind === "star") {
    // Bintang 5 sudut yang memenuhi kotak (sama dengan preview CSS: starPoints)
    STAR_POINTS.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(x + px * w, y + py * h) : ctx.lineTo(x + px * w, y + py * h)));
  } else if (shapeKind === "rounded") {
    const radius = radiusOverride ?? Math.min(w, h) * 0.15;
    roundedRectPath(ctx, x, y, w, h, radius);
  } else {
    ctx.rect(x, y, w, h);
  }
  ctx.closePath();
}

function roundedRectPath(ctx, x, y, w, h, r) {
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
}

function loadImageOnce(src, timeoutMs) {
  // Tanpa timeout, gambar yang tidak pernah selesai dimuat membuat render menggantung selamanya.
  return new Promise((resolve, reject) => {
    const img = new Image();
    const t = setTimeout(() => { img.onload = img.onerror = null; reject(new Error("Gambar terlalu lama dimuat (timeout)")); }, timeoutMs);
    img.crossOrigin = "anonymous";
    img.onload = () => { clearTimeout(t); resolve(img); };
    img.onerror = () => { clearTimeout(t); reject(new Error("Gambar gagal dimuat: " + String(src).slice(0, 60))); };
    img.src = src;
  });
}
// Coba sampai 3x (jeda singkat; percobaan ulang menambah ?_r= agar tidak memakai respons gagal yang tersimpan). Gangguan sesaat jangan sampai membuat gambar template hilang dari hasil.
async function loadImage(src, timeoutMs = 30000) {
  let lastErr;
  for (let i = 0; i < 3; i++) {
    try {
      const u = i === 0 || /^(data|blob):/.test(src) || !src.includes("/uploads/") ? src : src + (src.includes("?") ? "&" : "?") + "_r=" + i;
      return await loadImageOnce(u, i === 0 ? timeoutMs : Math.min(timeoutMs, 15000));
    } catch (e) { lastErr = e; if (i < 2) await new Promise((r) => setTimeout(r, 400 * (i + 1))); }
  }
  throw lastErr;
}
function drawImageCover(ctx, img, x, y, w, h, adj = null, mirror = false) {
  const imgRatio = img.width / img.height;
  const boxRatio = w / h;
  let sx, sy, sw, sh;

  if (imgRatio > boxRatio) {
    sh = img.height;
    sw = sh * boxRatio;
    sx = (img.width - sw) / 2;
    sy = 0;
  } else {
    sw = img.width;
    sh = sw / boxRatio;
    sx = 0;
    sy = (img.height - sh) / 2;
  }
  // Zoom & geser pilihan tamu (utils/photoAdjust.js): jendela sumber mengecil sebesar zoom, lalu digeser berlawanan arah dengan foto.
  // Kanvas sudah dicerminkan (ctx.scale(-1,1)) bila "Mirror" aktif, jadi pergeseran horizontal dibalik supaya tetap searah yang dilihat tamu.
  if (adj && (adj.z > 1.001 || Math.abs(adj.tx) > 0.001 || Math.abs(adj.ty) > 0.001)) {
    const z = Math.min(ADJ_MAX, Math.max(1, Number(adj.z) || 1));
    const cx = sx + sw / 2, cy = sy + sh / 2, zw = sw / z, zh = sh / z;
    const tx = (mirror ? -1 : 1) * (Number(adj.tx) || 0), ty = Number(adj.ty) || 0;
    const nx = Math.min(img.width - zw, Math.max(0, cx - zw / 2 - tx * zw));
    const ny = Math.min(img.height - zh, Math.max(0, cy - zh / 2 - ty * zh));
    sx = nx; sy = ny; sw = zw; sh = zh;
  }
  drawStepped(ctx, img, sx, sy, sw, sh, x, y, w, h);
}

/**
 * drawImage dengan pengecilan BERTAHAP (dibagi dua berulang sampai mendekati ukuran tujuan, kualitas "high").
 * Sekali jalan dari 2576 px ke ~520 px membuang banyak piksel (bergerigi / detail halus hilang); bertahap jauh lebih halus & tajam.
 */
function drawStepped(ctx, src, sx, sy, sw, sh, dx, dy, dw, dh) {
  const tw = Math.max(1, Math.round(Math.abs(dw))), th = Math.max(1, Math.round(Math.abs(dh)));
  const made = [];
  let cur = src, cx = sx, cy = sy, cw = sw, ch = sh;
  while (cw / 2 >= tw && ch / 2 >= th) {
    const nw = Math.max(tw, Math.ceil(cw / 2)), nh = Math.max(th, Math.ceil(ch / 2));
    const c = document.createElement("canvas");
    c.width = nw; c.height = nh;
    const t = c.getContext("2d");
    t.imageSmoothingEnabled = true; t.imageSmoothingQuality = "high";
    t.drawImage(cur, cx, cy, cw, ch, 0, 0, nw, nh);
    made.push(c);
    cur = c; cx = 0; cy = 0; cw = nw; ch = nh;
  }
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
  ctx.drawImage(cur, cx, cy, cw, ch, dx, dy, dw, dh);
  for (const c of made) c.width = c.height = 0; // bebaskan memori
}

