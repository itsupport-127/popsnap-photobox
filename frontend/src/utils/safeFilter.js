// ==========================================================
// safeFilter — filter warna "jaga detail": hasilnya mirip filter CSS biasa (brightness / contrast / saturate / grayscale / sepia / hue),
// tapi TIDAK memotong (clip) bayangan dan highlight jadi hitam / putih rata.
//
// Masalah (Des 2026): filter CSS memotong nilai tiap langkah. Mis. Filter 3 (brightness 90, contrast 125, saturate 120) membuat 59% piksel
// kanal biru jadi hitam pekat -> panel kayu, piringan hitam, baju gelap kehilangan detail, terlihat "blur / kurang jernih" padahal tajam.
//
// Cara kerja (per piksel, nilai 0..1, urutan sama dengan CSS):
//   - contrast > 100 : kurva-S halus (sigmoid) yang kemiringan tengahnya = contrast, ujungnya TIDAK terpotong
//   - saturate > 100 : dibatasi per piksel sampai tidak ada kanal yang keluar dari 0..1 (warna pekat tetap pekat, tidak "pecah")
//   - brightness > 100: bahu lembut di highlight
//   - nilai < 100    : linear seperti CSS
// Murni (tanpa DOM) supaya bisa diuji: backend/test/safe-filter.js
// ==========================================================

const NEUTRAL = { brightness: 100, contrast: 100, saturate: 100, grayscale: 0, sepia: 0, hue: 0, blur: 0 };
const LR = 0.2126, LG = 0.7152, LB = 0.0722; // luma (sama dengan matriks saturate CSS)

/** Apakah parameter ini perlu proses piksel? (blur & semua-netral dikerjakan jalur CSS biasa) */
export function canUseSafe(p) {
  const v = { ...NEUTRAL, ...p };
  return !(v.blur > 0);
}

// Kurva S: f(v) = sigmoid(g*(v-.5)) dinormalkan ke 0..1; g dicari supaya kemiringan di v=.5 sama dengan c.
const sigCache = new Map();
function sigmoidFor(c) {
  const key = Math.round(c * 1000);
  let e = sigCache.get(key);
  if (e) return e;
  const norm = (g) => { const lo = 1 / (1 + Math.exp(g / 2)), hi = 1 / (1 + Math.exp(-g / 2)); return [lo, hi - lo]; };
  const slope = (g) => { const [, d] = norm(g); const s = 1 / (1 + Math.exp(0)); return (g * s * (1 - s)) / d; }; // turunan di v=.5
  let lo = 0.01, hi = 40; // slope naik terhadap g
  for (let i = 0; i < 50; i++) { const mid = (lo + hi) / 2; if (slope(mid) < c) lo = mid; else hi = mid; }
  const g = (lo + hi) / 2, [l0, d] = norm(g);
  const lut = new Float32Array(1025);
  for (let i = 0; i <= 1024; i++) lut[i] = (1 / (1 + Math.exp(-g * (i / 1024 - 0.5))) - l0) / d;
  sigCache.set(key, (e = lut));
  return e;
}
const sample = (lut, v) => { const x = v * 1024, i = x | 0; return i >= 1024 ? lut[1024] : lut[i] + (lut[i + 1] - lut[i]) * (x - i); };

function hueMatrix(deg) {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return [
    0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
    0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.140, 0.072 - c * 0.072 - s * 0.283,
    0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072,
  ];
}

/**
 * Pasang filter ke data piksel RGBA (Uint8ClampedArray) di tempat.
 * @param {Uint8ClampedArray} d
 * @param {object} p parameter filter (sama dengan filter admin)
 */
export function applySafeFilter(d, p = {}) {
  const v = { ...NEUTRAL, ...p };
  const gray = Math.min(1, Math.max(0, v.grayscale / 100)), sep = Math.min(1, Math.max(0, v.sepia / 100));
  const b = v.brightness / 100, c = v.contrast / 100, s = v.saturate / 100;
  const hue = v.hue ? hueMatrix(v.hue) : null;
  const sig = c > 1.001 ? sigmoidFor(c) : null;
  // bahu lembut di highlight bila brightness > 100: di atas 0.8 dilunakkan, tidak terpotong
  const knee = 0.8;
  const hi = (x) => (x <= knee ? x : knee + (1 - knee) * (1 - Math.exp(-(x - knee) / (1 - knee))));
  if (gray === 0 && sep === 0 && b === 1 && c === 1 && s === 1 && !hue) return d;

  for (let i = 0; i < d.length; i += 4) {
    let r = d[i] / 255, g = d[i + 1] / 255, bl = d[i + 2] / 255;
    if (gray) { // sama dengan grayscale() CSS
      const y = LR * r + LG * g + LB * bl;
      r += (y - r) * gray; g += (y - g) * gray; bl += (y - bl) * gray;
    }
    if (sep) { // sama dengan sepia() CSS
      const r2 = 0.393 * r + 0.769 * g + 0.189 * bl, g2 = 0.349 * r + 0.686 * g + 0.168 * bl, b2 = 0.272 * r + 0.534 * g + 0.131 * bl;
      r += (r2 - r) * sep; g += (g2 - g) * sep; bl += (b2 - bl) * sep;
      r = Math.min(1, r); g = Math.min(1, g); bl = Math.min(1, bl);
    }
    if (b !== 1) {
      r *= b; g *= b; bl *= b;
      if (b > 1) { r = hi(r); g = hi(g); bl = hi(bl); }
    }
    if (c !== 1) {
      if (sig) { r = sample(sig, Math.min(1, Math.max(0, r))); g = sample(sig, Math.min(1, Math.max(0, g))); bl = sample(sig, Math.min(1, Math.max(0, bl))); }
      else { r = (r - 0.5) * c + 0.5; g = (g - 0.5) * c + 0.5; bl = (bl - 0.5) * c + 0.5; }
    }
    if (s !== 1) {
      const y = LR * r + LG * g + LB * bl, dr = r - y, dg = g - y, db = bl - y;
      let k = s;
      if (s > 1) { // batasi supaya tidak ada kanal yang keluar dari 0..1
        const lim = (dv) => (dv < -1e-6 ? Math.max(0, y - 0.02) / -dv : dv > 1e-6 ? Math.max(0, 0.99 - y) / dv : Infinity); // sisakan margin supaya kanal tidak menempel 0/1
        k = Math.max(1, Math.min(s, lim(dr), lim(dg), lim(db)));
      }
      r = y + dr * k; g = y + dg * k; bl = y + db * k;
    }
    if (hue) {
      const r2 = hue[0] * r + hue[1] * g + hue[2] * bl, g2 = hue[3] * r + hue[4] * g + hue[5] * bl, b2 = hue[6] * r + hue[7] * g + hue[8] * bl;
      r = r2; g = g2; bl = b2;
    }
    d[i] = r * 255; d[i + 1] = g * 255; d[i + 2] = bl * 255; // Uint8ClampedArray membulatkan & membatasi 0..255
  }
  return d;
}

/**
 * Pertajam tipis (unsharp mask 3x3 pada luma saja, jadi tidak ada pinggiran warna). amount 0..100 (0 = mati).
 * Dipakai SETELAH foto diperkecil ke ukuran slot.
 */
export function sharpenLuma(d, w, h, amount) {
  const k = Math.max(0, Math.min(100, Number(amount) || 0)) / 100 * 0.9;
  if (!k || w < 3 || h < 3) return d;
  const n = w * h, Y = new Float32Array(n);
  for (let i = 0, j = 0; j < n; i += 4, j++) Y[j] = LR * d[i] + LG * d[i + 1] + LB * d[i + 2];
  const out = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - 1) * w, y1 = y * w, y2 = Math.min(h - 1, y + 1) * w;
    for (let x = 0; x < w; x++) {
      const xl = Math.max(0, x - 1), xr = Math.min(w - 1, x + 1);
      const blur = (Y[y0 + xl] + Y[y0 + x] + Y[y0 + xr] + Y[y1 + xl] + Y[y1 + x] + Y[y1 + xr] + Y[y2 + xl] + Y[y2 + x] + Y[y2 + xr]) / 9;
      let delta = (Y[y1 + x] - blur) * k;
      if (delta > 24) delta = 24; else if (delta < -24) delta = -24; // batasi supaya tepi tajam tidak jadi "halo"
      out[y1 + x] = delta;
    }
  }
  for (let i = 0, j = 0; j < n; i += 4, j++) { const dl = out[j]; d[i] += dl; d[i + 1] += dl; d[i + 2] += dl; }
  return d;
}

/** Terapkan filter aman + pertajam ke canvas (di tempat). Mengembalikan canvas yang sama. */
export function filterCanvasSafe(canvas, p, sharpen = 0) {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  applySafeFilter(img.data, p);
  if (sharpen > 0) sharpenLuma(img.data, canvas.width, canvas.height, sharpen);
  ctx.putImageData(img, 0, 0);
  return canvas;
}
