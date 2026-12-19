// Ringkasan penyimpanan (uploads, arsip foto, cadangan) + hapus arsip lama. Hanya untuk admin (izin "tools.maintenance").
import { authHeader, handleAuthError } from "./authService";

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:4000";

export async function getStorage(fresh = false) {
  const res = await fetch(`${API_BASE}/api/storage${fresh ? "?fresh=1" : ""}`, { headers: authHeader() });
  if (handleAuthError(res.status)) return null;
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Gagal membaca penyimpanan.");
  return res.json();
}

export async function cleanArchive(olderThanDays) {
  const res = await fetch(`${API_BASE}/api/storage/archive-cleanup`, { method: "POST", headers: { "Content-Type": "application/json", ...authHeader() }, body: JSON.stringify({ olderThanDays }) });
  if (handleAuthError(res.status)) return null;
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Gagal membersihkan arsip.");
  return res.json(); // { ok, removedDays, freedBytes, failed, cutoff }
}

export const fmtBytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${n || 0} B`);

// ---- Sesi belum selesai (foto ada, final.png tidak jadi): daftar + buat ulang hasil ----
export async function listArchiveDates() {
  const res = await fetch(`${API_BASE}/api/session/archive-dates`, { headers: authHeader() });
  if (!res.ok) return [];
  return (await res.json()).dates || [];
}
export async function listUnfinished(days = 14, date = null) {
  const res = await fetch(`${API_BASE}/api/session/unfinished?days=${days}${date ? `&date=${encodeURIComponent(date)}` : ""}`, { headers: authHeader() });
  if (handleAuthError(res.status)) return { sessions: [], more: false };
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Gagal membaca daftar sesi.");
  return res.json(); // { sessions:[{date,id,templateId,shots:[{n,file}],at}], more }
}
export async function fetchUnfinishedPhoto(date, id, file) { // -> data URL
  const res = await fetch(`${API_BASE}/api/session/unfinished/photo?date=${encodeURIComponent(date)}&id=${encodeURIComponent(id)}&file=${encodeURIComponent(file)}`, { headers: authHeader() });
  if (!res.ok) throw new Error("Foto sesi tidak bisa dibaca.");
  const blob = await res.blob();
  return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(blob); });
}
export async function fetchUnfinishedBlobUrl(date, id, file) { // -> blob URL (untuk GIF / video di pratinjau)
  const res = await fetch(`${API_BASE}/api/session/unfinished/photo?date=${encodeURIComponent(date)}&id=${encodeURIComponent(id)}&file=${encodeURIComponent(file)}`, { headers: authHeader() });
  if (!res.ok) return null;
  return URL.createObjectURL(await res.blob());
}
export async function fetchUnfinishedClip(date, id, n) { // -> { frames:[{t,blob}], shutterT, fps } | null
  const base = `${API_BASE}/api/session/unfinished/photo?date=${encodeURIComponent(date)}&id=${encodeURIComponent(id)}&file=`;
  const mr = await fetch(base + encodeURIComponent(`tangkapan/klip-${n}/meta.json`), { headers: authHeader() });
  if (!mr.ok) return null;
  const meta = await mr.json();
  const ts = Array.isArray(meta.ts) ? meta.ts : [];
  const frames = [];
  for (let i = 0; i < ts.length; i++) {
    const r = await fetch(base + encodeURIComponent(`tangkapan/klip-${n}/f-${String(i + 1).padStart(4, "0")}.jpg`), { headers: authHeader() });
    if (!r.ok) return null;
    frames.push({ t: ts[i], blob: await r.blob() });
  }
  return frames.length >= 2 ? { frames, shutterT: meta.shutterT, fps: meta.fps } : null;
}
export async function restoreOriginal(date, id) {
  const res = await fetch(`${API_BASE}/api/session/restore-original`, { method: "POST", headers: { "Content-Type": "application/json", ...authHeader() }, body: JSON.stringify({ date, id }) });
  if (handleAuthError(res.status)) return null;
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Gagal mengembalikan template awal.");
  return res.json();
}
export async function saveRebuilt(date, id, templateId, image, extra = {}) {
  const res = await fetch(`${API_BASE}/api/session/rebuild`, { method: "POST", headers: { "Content-Type": "application/json", ...authHeader() }, body: JSON.stringify({ date, id, templateId, image, ...extra }) });
  if (handleAuthError(res.status)) return null;
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Gagal menyimpan hasil.");
  return res.json(); // { ok, folder, made:[nama file yang dibuat] }
}

// ---- Ekspor / impor banyak sesi (ZIP) ----
async function jsonOrThrow(res, fallback) {
  if (handleAuthError(res.status)) return null;
  const b = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(b.error || fallback);
  return b;
}
export async function listArchive(filters = {}) {
  const q = new URLSearchParams();
  for (const k of ["from", "to", "date", "event"]) if (filters[k]) q.set(k, filters[k]);
  return jsonOrThrow(await fetch(`${API_BASE}/api/archive/list?${q}`, { headers: authHeader() }), "Gagal membaca daftar arsip.");
}
export async function prepareArchiveExport(sessions, include) {
  return jsonOrThrow(await fetch(`${API_BASE}/api/archive/export/prepare`, { method: "POST", headers: { "Content-Type": "application/json", ...authHeader() }, body: JSON.stringify({ sessions, include }) }), "Gagal menyiapkan ekspor.");
}
/** Hapus sesi pilihan dari arsip. confirm=false: hanya hitung (tidak menghapus). */
export async function deleteArchiveSessions(sessions, confirm) {
  return jsonOrThrow(await fetch(`${API_BASE}/api/archive/delete`, { method: "POST", headers: { "Content-Type": "application/json", ...authHeader() }, body: JSON.stringify({ sessions, confirm: !!confirm }) }), "Gagal menghapus sesi.");
}
export const archiveDownloadUrl = (token) => `${API_BASE}/api/archive/export/download?token=${encodeURIComponent(token)}`;
export async function importArchiveZip(file) {
  const fd = new FormData(); fd.append("file", file);
  return jsonOrThrow(await fetch(`${API_BASE}/api/archive/import`, { method: "POST", headers: authHeader(), body: fd }), "Gagal mengimpor ZIP.");
}
