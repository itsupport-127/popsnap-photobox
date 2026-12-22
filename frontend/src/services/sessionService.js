// ==========================================================
// Session Service — SEMUA lewat backend lokal.
//
// Sebelumnya ada mode "simulasi" yang tidak mengunggah apa pun dan mengembalikan link download palsu
// kalau VITE_SIMULATE_PAYMENT tidak diisi "false" — akibatnya arsip & QR download tidak pernah benar-benar jalan.
// Simulasi dihapus: unggah selalu ke backend.
// ==========================================================

import appConfig from "../config/appConfig";
import { getLutFilter, filterCss, getSafeParams } from "../utils/filters";
import { filterCanvasSafe, canUseSafe } from "../utils/safeFilter";
import { applyLut, loadLut } from "../utils/lut";

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:4000";

/** Balik horizontal satu foto (dataURL/alamat) -> dataURL JPEG. Gagal -> kembalikan aslinya. */
async function flipShot(src) {
  try {
    const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = src; });
    const c = document.createElement("canvas");
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext("2d");
    ctx.translate(c.width, 0); ctx.scale(-1, 1); ctx.drawImage(img, 0, 0);
    return c.toDataURL("image/jpeg", 0.95);
  } catch { return src; }
}

/** Pasang filter pilihan tamu (CSS atau LUT) ke satu foto mentah -> dataURL JPEG. Gagal -> kembalikan aslinya (mentah tidak boleh hilang). */
async function filterShot(src, filterId) {
  try {
    const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = src; });
    const lutF = getLutFilter(filterId);
    if (lutF) return applyLut(img, await loadLut(lutF.url, lutF.size), lutF.intensity ?? 100).toDataURL("image/jpeg", 0.95);
    const c = document.createElement("canvas");
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext("2d");
    const sp = getSafeParams(filterId);
    if (sp && canUseSafe(sp)) { // filter "jaga detail": bayangan tidak terpotong jadi hitam rata
      ctx.drawImage(img, 0, 0);
      filterCanvasSafe(c, sp, 0);
      return c.toDataURL("image/jpeg", 0.95);
    }
    ctx.filter = filterCss(filterId);
    ctx.drawImage(img, 0, 0);
    return c.toDataURL("image/jpeg", 0.95);
  } catch { return src; }
}

/** Hasil akhir (PNG) -> JPEG berkualitas tinggi (latar putih). Dipakai untuk salinan "Prints" di folder ekspor: program cetak seperti Epson Photo+ hanya menampilkan Color Adjust / Auto Correction untuk JPEG, tidak untuk PNG (seperti file dari dslrBooth). Gagal -> undefined. */
async function finalToJpeg(src) {
  try {
    const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = src; });
    const c = document.createElement("canvas");
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0);
    return c.toDataURL("image/jpeg", 0.97);
  } catch { return undefined; }
}

/** Simpan SALINAN foto begitu dijepret (sebelum render) ke folder sesi di PC booth: ...\<tanggal>\<id sesi>\tangkapan\. Tidak pernah melempar / menghambat jepret. */
export function backupShot(sessionId, n, photo, templateId, shotIdx) {
  try {
    if (!sessionId || !String(photo || "").startsWith("data:image")) return;
    const body = JSON.stringify({ sessionId, n, photo, templateId: templateId || undefined, shotIdx });
    const send = (left) => fetch(`${API_BASE}/api/session/capture-backup`, { method: "POST", headers: { "Content-Type": "application/json" }, body })
      .then((r) => { if (!r.ok && left > 0) setTimeout(() => send(left - 1), 1500); }).catch(() => { if (left > 0) setTimeout(() => send(left - 1), 1500); });
    send(2);
  } catch { /* abaikan */ }
}

// Klip live per foto → disk (antrean berurutan supaya PC lemah tidak kewalahan). Gagal = diam saja.
let clipQ = Promise.resolve();
export function backupClip(sessionId, shotIdx, clip) {
  try {
    const frames = (clip?.frames ?? []).filter((f) => f?.blob);
    if (!sessionId || frames.length < 2 || frames.length > 200) return;
    clipQ = clipQ.then(async () => {
      try {
        const bufs = await Promise.all(frames.map((f) => f.blob.arrayBuffer()));
        const head = new TextEncoder().encode(JSON.stringify({ fps: clip.fps, shutterT: clip.shutterT, ts: frames.map((f) => f.t), sizes: bufs.map((b) => b.byteLength) }));
        const len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, head.length);
        const body = new Blob([len, head, ...bufs]);
        await fetch(`${API_BASE}/api/session/clip-backup?sessionId=${encodeURIComponent(sessionId)}&n=${shotIdx}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body });
      } catch { /* abaikan */ }
    });
  } catch { /* abaikan */ }
}

/** Kirim hasil sesi FOTO (gambar akhir + semua foto mentah). Mengembalikan { downloadUrl, sessionId, uploadKey }. */
function retryRawLater(bodies, sessionId, attempt = 1) {
  if (attempt > 8) { console.error(`[upload] foto mentah sesi ${sessionId} tetap gagal setelah 8 percobaan ulang.`); return; }
  setTimeout(async () => {
    const left = [];
    for (const body of bodies) {
      try { const r = await fetch(`${API_BASE}/api/session/shots`, { method: "POST", headers: { "Content-Type": "application/json" }, body: body.replace(/,"done":(true|false)\}$/, ',"done":false}') }); if (!r.ok) left.push(body); }
      catch { left.push(body); }
    }
    if (left.length) retryRawLater(left, sessionId, attempt + 1);
    else console.info(`[upload] foto mentah sesi ${sessionId} akhirnya terkirim (percobaan ulang ${attempt}).`);
  }, 15000);
}

export async function uploadSession(session) {
  // Foto mentah ikut pilihan tamu: kalau memilih Mirror, file mentah yang diunduh juga terbalik seperti yang mereka lihat
  let shots = session.editorState?.mirror ? await Promise.all(session.shots.map(flipShot)) : session.shots;
  // Pengaturan Umum > "Filter pada foto mentah" (bawaan mati): kalau hidup, filter pilihan tamu ikut dipasang ke file mentah
  const fid = session.editorState?.filter;
  if (appConfig.settings?.general?.rawFilter && fid && fid !== "none") shots = await Promise.all(shots.map((x) => filterShot(x, fid)));
  // 1) Hasil akhir SAJA (kecil) -> sesi, folder hasil dan QR pasti jadi. 2) Foto mentah menyusul bertahap (lihat /api/session/shots),
  //    sehingga ukuran total tidak pernah membuat satu permintaan ditolak.
  const finalJpeg = session.finalImage ? await finalToJpeg(session.finalImage) : undefined;
  let res;
  try {
    res = await fetch(`${API_BASE}/api/session/finish`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: session.sessionId,
        templateId: session.selectedTemplate?.id,
        paymentMethod: session.paymentMethod,
        finalImage: session.finalImage,
        finalJpeg,
        socialConsent: Number.isInteger(session.socialConsent) ? session.socialConsent : undefined, // izin foto (layar Izin Foto): 1 sosmed, 2 mading, 3 keduanya, 0 tidak
        shots: [],
      }),
    });
  } catch (e) { throw new Error("Gagal mengunggah hasil sesi: server booth tidak terjangkau."); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Gagal mengunggah hasil sesi (HTTP ${res.status}).`);

  const CHUNK = 12 * 1024 * 1024; // ~12 MB data URL per permintaan
  let batch = [], size = 0, offset = 0, rawFailed = 0; const failedBodies = [];
  const flush = async (last = false) => {
    if (!batch.length) return;
    const body = JSON.stringify({ sessionId: data.sessionId, key: data.uploadKey, offset, shots: batch, done: last && rawFailed === 0 });
    let sent = false;
    for (let attempt = 0; attempt < 5 && !sent; attempt++) {
      try { const r = await fetch(`${API_BASE}/api/session/shots`, { method: "POST", headers: { "Content-Type": "application/json" }, body }); sent = r.ok; } catch { /* coba lagi */ }
      if (!sent) await new Promise((ok) => setTimeout(ok, 500 * (attempt + 1)));
    }
    if (!sent) { rawFailed += batch.length; failedBodies.push(body); console.error(`[upload] ${batch.length} foto mentah GAGAL terkirim ke backend booth (sesi ${data.sessionId}). Hasil akhir tetap aman.`); }
    offset += batch.length; batch = []; size = 0;
  };
  for (const shot of shots || []) {
    if (batch.length && size + String(shot).length > CHUNK) await flush();
    batch.push(shot); size += String(shot).length;
  }
  await flush(true);
  // Foto mentah yang gagal terkirim: dicoba lagi di latar (tiap 15 dtk, maks 8x) selama kunci unggah sesi masih berlaku. "done" dimatikan supaya salinan pengaman tetap ada.
  if (failedBodies.length) retryRawLater(failedBodies, data.sessionId);
  // done=true hanya dikirim bila TIDAK ada kiriman yang gagal sebelumnya
  return rawFailed ? { ...data, rawFailed } : data; // rawFailed = jumlah foto mentah yang tidak sampai (hasil akhir tetap tersimpan)
}

/**
 * Unggah GIF / boomerang / video (isi mentah). Tanpa `sessionId` = sesi baru (mode GIF/Boomerang/Video).
 * Dengan sessionId + uploadKey = tambahan GIF untuk sesi foto.
 */
/** Unggahan ke backend booth: ulangi sampai 3x (jeda 1 dtk, 2 dtk) kalau gagal sesaat (backend sibuk / jaringan lokal). */
async function withRetry(fn, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) { last = e; if (i < tries - 1) await new Promise((ok) => setTimeout(ok, 1000 * (i + 1))); }
  }
  throw last;
}

// Tanpa sessionId = membuat sesi BARU (mode GIF/Boomerang/Video): jangan diulang otomatis (bisa membuat sesi ganda kalau jawaban hilang)
export function uploadMedia(...a) { return a[2]?.sessionId ? withRetry(() => uploadMediaOnce(...a)) : uploadMediaOnce(...a); }
async function uploadMediaOnce(blob, kind, { sessionId, uploadKey, paymentMethod, orderNo, social } = {}) {
  const qs = new URLSearchParams({ kind });
  if (sessionId) { qs.set("sessionId", sessionId); qs.set("key", uploadKey ?? ""); }
  if (paymentMethod) qs.set("paymentMethod", paymentMethod);
  if (Number.isInteger(social)) qs.set("social", String(social));
  if (orderNo) qs.set("orderNo", orderNo); // nomor transaksi (QRIS/voucher) supaya sesi ini terhubung ke riwayat kasir
  const res = await fetch(`${API_BASE}/api/session/media?${qs}`, {
    method: "POST",
    headers: { "Content-Type": blob.type.split(";")[0] },
    body: blob,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Gagal mengunggah media.");
  return data;
}

/** Unggah klip mentah satu foto (Template Animasi). n = nomor foto mulai 1. */
export function uploadClip(...a) { return withRetry(() => uploadClipOnce(...a)); }
async function uploadClipOnce(blob, { sessionId, uploadKey, n }) {
  const qs = new URLSearchParams({ sessionId, key: uploadKey ?? "", n: String(n) });
  const res = await fetch(`${API_BASE}/api/session/clip?${qs}`, {
    method: "POST",
    headers: { "Content-Type": blob.type.split(";")[0] },
    body: blob,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Gagal mengunggah klip.");
  return data;
}

/** Unggah video "Live" template (MP4 tidak didukung browser -> GIF bergerak). Disimpan sebagai klip nomor 0. */
export function uploadLive(...a) { return withRetry(() => uploadLiveOnce(...a)); }
async function uploadLiveOnce(blob, { sessionId, uploadKey }, extra = null) {
  const qs = new URLSearchParams({ sessionId, key: uploadKey ?? "", ...(extra ? { extra } : { live: "1" }) });
  const res = await fetch(`${API_BASE}/api/session/clip?${qs}`, { method: "POST", headers: { "Content-Type": blob.type.split(";")[0] }, body: blob });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Gagal mengunggah video Live.");
  return data;
}
