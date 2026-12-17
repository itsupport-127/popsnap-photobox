// Ekspor/impor pengaturan DENGAN gambarnya (logo, latar layar, dll) dalam satu ZIP.
// Isi pengaturan tetap sama seperti ekspor JSON biasa (tanpa PIN, kunci API, token, folder & perangkat PC ini): lihat settingsTransfer.js.
// Gambar di server dialamatkan "/uploads/nama.ext" -> di PC lain alamat itu tidak ada, jadi gambar ikut dibungkus lalu diunggah ulang saat impor.
import { buildExport } from "./settingsTransfer";
import { readZip, writeZip } from "./zip";
import { uploadSettingsAsset } from "../services/settingsService";

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:4000";
const UP = /^\/uploads\/[\w.\-]{1,120}$/;
const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
const MAX_ASSET = 15 * 1024 * 1024;

/** Daftar alamat gambar (/uploads/...) yang dipakai di pengaturan hasil ekspor. */
export function collectAssets(exported) {
  const found = new Set();
  (function walk(v) {
    if (typeof v === "string") { if (UP.test(v)) found.add(v); }
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  })(exported?.settings);
  return [...found];
}

const rewrite = (v, map) => {
  if (typeof v === "string") return map.get(v) ?? v;
  if (Array.isArray(v)) return v.map((x) => rewrite(x, map));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rewrite(x, map)]));
  return v;
};

/** Pengaturan -> { exported, assets } (belum mengambil isi gambar). */
export function prepareExport(s) {
  const exported = buildExport(s);
  return { exported, assets: collectAssets(exported) };
}

/** Bungkus jadi ZIP. Gambar yang gagal diambil dilaporkan di `missing` (alamatnya dikosongkan agar tidak menunjuk gambar yang tidak ada). */
export async function buildBundle(exported, assets, onProgress) {
  const entries = [], missing = [];
  const present = new Set();
  for (const [i, url] of assets.entries()) {
    onProgress?.(i + 1, assets.length);
    try {
      const res = await fetch(`${API_BASE}${url}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = new Uint8Array(await res.arrayBuffer());
      if (!data.length || data.length > MAX_ASSET) throw new Error("ukuran tidak wajar");
      entries.push({ name: `gambar/${url.split("/").pop()}`, data });
      present.add(url);
    } catch { missing.push(url); }
  }
  const blank = new Map(missing.map((u) => [u, ""]));
  const doc = missing.length ? { ...exported, settings: rewrite(exported.settings, blank) } : exported;
  entries.unshift({ name: "pengaturan.json", data: new TextEncoder().encode(JSON.stringify(doc, null, 2)) });
  return { blob: writeZip(entries), missing };
}

/** Baca berkas impor (.json atau .zip). Gambar di ZIP diunggah ke server ini, alamatnya diganti. Mengembalikan { parsed, uploaded, failed }. */
export async function readImportFile(file, onProgress) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const isZip = buf.length > 3 && buf[0] === 0x50 && buf[1] === 0x4b;
  if (!isZip) return { parsed: JSON.parse(new TextDecoder().decode(buf)), uploaded: 0, failed: 0 };
  const files = await readZip(buf);
  const jsonName = [...files.keys()].find((n) => /(^|\/)pengaturan\.json$/.test(n));
  if (!jsonName) throw new Error("ZIP ini bukan ekspor pengaturan POPSNAP (tidak ada pengaturan.json).");
  const parsed = JSON.parse(new TextDecoder().decode(files.get(jsonName)));
  if (!parsed || typeof parsed.settings !== "object") throw new Error("Isi pengaturan.json tidak dikenali.");
  const used = collectAssets(parsed);
  const map = new Map();
  let failed = 0;
  for (const [i, url] of used.entries()) {
    onProgress?.(i + 1, used.length);
    const base = url.split("/").pop();
    const key = [...files.keys()].find((n) => n === `gambar/${base}` || n.endsWith(`/gambar/${base}`));
    const ext = base.split(".").pop().toLowerCase();
    if (!key || !MIME[ext]) { map.set(url, ""); failed++; continue; }
    try {
      const r = await uploadSettingsAsset(new File([files.get(key)], base, { type: MIME[ext] }));
      if (!r?.url) throw new Error("gagal");
      map.set(url, r.url);
    } catch { map.set(url, ""); failed++; }
  }
  return { parsed: { ...parsed, settings: rewrite(parsed.settings, map) }, uploaded: used.length - failed, failed };
}
