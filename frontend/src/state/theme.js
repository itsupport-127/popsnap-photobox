// Tema aplikasi (warna, font, gambar) per event. Sumber: Pengaturan > display.theme (+ 4 warna lama di display.colors).
// Disimpan juga di localStorage supaya tampilan langsung benar saat aplikasi dibuka (tanpa berkedip ke tema bawaan).
// Prinsip: tema HANYA mengganti tampilan. Posisi & ukuran elemen tetap di kode.
import { useSyncExternalStore } from "react";
import { THEME_COLORS, THEME_FONTS, THEME_SLOTS } from "../theme/slotMeta";

const KEY = "popsnap.theme";
const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:4000";
const EXTRA_COLORS = THEME_COLORS.filter((c) => !c.legacy); // warna yang HANYA ada di tema (4 warna lama tetap di display.colors)

const clean = (t) => {
  const o = { name: typeof t?.name === "string" ? t.name : "", colors: {}, fonts: {}, images: {} };
  for (const c of EXTRA_COLORS) if (/^#[0-9a-fA-F]{6}$/.test(t?.colors?.[c.id] || "")) o.colors[c.id] = t.colors[c.id];
  for (const f of THEME_FONTS) if (typeof t?.fonts?.[f.id] === "string" && t.fonts[f.id].startsWith("/uploads/")) o.fonts[f.id] = t.fonts[f.id];
  for (const s of THEME_SLOTS) if (!s.brand && typeof t?.images?.[s.id] === "string" && t.images[s.id].startsWith("/uploads/")) o.images[s.id] = t.images[s.id];
  return o;
};

let state = (() => { try { return clean(JSON.parse(localStorage.getItem(KEY) || "{}")); } catch { return clean({}); } })();
let images = {};   // id -> alamat penuh
let version = 0;
const subs = new Set();
const subscribe = (f) => { subs.add(f); return () => subs.delete(f); };
export const getTheme = () => state;

const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`; };
/** Terapkan 4 warna lama (display.colors) ke CSS variable. */
export function applyLegacyColors(colors) {
  if (!colors) return;
  const root = document.documentElement.style;
  for (const c of THEME_COLORS) if (c.legacy && /^#[0-9a-fA-F]{6}$/.test(colors[c.legacy] || "")) root.setProperty(c.css, rgb(colors[c.legacy]));
}

let fontStyleEl = null;
function apply() {
  const root = document.documentElement.style;
  for (const c of EXTRA_COLORS) {
    const v = state.colors[c.id];
    if (v) root.setProperty(c.css, rgb(v)); else root.removeProperty(c.css);
  }
  // Font: @font-face dibuat dinamis, dengan nama unik per berkas; font bawaan tetap jadi cadangan.
  let css = "";
  for (const f of THEME_FONTS) {
    const url = state.fonts[f.id];
    if (url) {
      const fam = `PopTheme-${f.id}`;
      const fmt = /\.woff2$/i.test(url) ? "woff2" : /\.woff$/i.test(url) ? "woff" : /\.otf$/i.test(url) ? "opentype" : "truetype";
      css += `@font-face{font-family:"${fam}";font-style:normal;font-weight:100 900;font-display:swap;src:url("${API_BASE}${url}") format("${fmt}");}\n`;
      root.setProperty(f.css, `"${fam}", ${f.stack}`);
    } else root.removeProperty(f.css);
  }
  if (!fontStyleEl) { fontStyleEl = document.createElement("style"); fontStyleEl.id = "pop-theme-fonts"; document.head.appendChild(fontStyleEl); }
  fontStyleEl.textContent = css;
  images = {};
  for (const s of THEME_SLOTS) if (!s.brand && state.images[s.id]) images[s.id] = `${API_BASE}${state.images[s.id]}`;
}
apply();

const notify = () => { version++; subs.forEach((f) => f()); };

/** Pasang tema dari pengaturan (display.theme). Hanya memberi tahu pelanggan kalau ada yang berubah. */
export function setTheme(t) {
  const next = clean(t);
  const same = JSON.stringify(next) === JSON.stringify(state);
  state = next;
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* abaikan */ } // selalu tulis: pratinjau admin tidak menyimpan, jadi kiosk tidak berkedip ke tema lama
  if (same) return;
  apply(); notify();
}

/** Pratinjau sementara dari halaman admin (tidak disimpan ke localStorage). `legacyColors` = display.colors yang sedang diedit. */
export function previewTheme(t, legacyColors) { state = clean(t); applyLegacyColors(legacyColors); apply(); notify(); }

export async function refreshTheme() {
  try {
    const r = await fetch(`${API_BASE}/api/settings/public`);
    if (r.ok) { const s = await r.json(); applyLegacyColors(s?.display?.colors); setTheme(s?.display?.theme); }
  } catch { /* backend belum siap: pakai tema tersimpan */ }
}

/** Hook: alamat gambar tema untuk sebuah slot, atau null kalau tidak diisi (komponen lalu memakai gambar vektor bawaan). */
export function useThemeImg(id) {
  useSyncExternalStore(subscribe, () => version);
  return (id && images[id]) || null;
}
