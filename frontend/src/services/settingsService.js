import appConfig from "../config/appConfig";
import { setFilters } from "../utils/filters";
import { applyLegacyColors, setTheme, refreshTheme } from "../state/theme";
import { authHeader, handleAuthError, setPayUnlock } from "./authService";
import { setBrand, refreshBrand } from "../state/brand";

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:4000";

async function request(path, { method = "GET", body, auth = true } = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(auth ? authHeader() : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (auth && handleAuthError(res.status)) return null;
  if (res.status === 423) { setPayUnlock(""); window.dispatchEvent(new Event("payment-locked")); } // menu Pembayaran terkunci lagi (kunci habis / dicabut)
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || data.reason || `Permintaan gagal (${res.status})`);
  return data;
}

// ---------- Layar booth (publik) ----------

/** Ambil pengaturan publik & TERAPKAN ke appConfig (timer, jumlah foto, mode kamera) dan tema warna. */
export async function loadRuntimeConfig() {
  const s = await request("/api/settings/public", { auth: false });
  appConfig.timers = { ...appConfig.timers, ...s.session.timers };
  appConfig.photoSession = { totalShots: s.session.totalShots, maxRetakes: s.session.maxRetakes };
  appConfig.cameraMode = s.camera.mode;
  appConfig.settings = s; // dibaca langsung oleh mesin state & hook kamera (bukan lewat React)
  setFilters(s.editor?.filters, s.editor);
  applyLegacyColors(s.display?.colors);
  setTheme(s.display?.theme);
  setBrand(s.display?.brand);
  return s;
}

export const getPublicSettings = () => request("/api/settings/public", { auth: false });

// ---------- Admin ----------

export const getAdminSettings = () => request("/api/settings");
export const saveAdminSettings = (patch) => request("/api/settings", { method: "PUT", body: patch }).then((r) => { refreshBrand(); refreshTheme(); return r; }); // logo / nama baru langsung dipakai
// ---------- PIN khusus menu Pembayaran ----------
export const getPaymentPinStatus = () => request("/api/payment-pin/status");
export const verifyPaymentPin = (pin) => request("/api/payment-pin/verify", { method: "POST", body: { pin } }).then((r) => { if (r) setPayUnlock(r.token || ""); return r; });
export const lockPaymentMenu = () => request("/api/payment-pin/lock", { method: "POST", body: {} }).finally(() => setPayUnlock(""));
export const setPaymentPin = ({ pin, current }) => request("/api/payment-pin/set", { method: "POST", body: { pin, current } }).then((r) => { setPayUnlock(""); return r; });
export const clearPaymentPin = ({ current }) => request("/api/payment-pin/clear", { method: "POST", body: { current } }).then((r) => { setPayUnlock(""); return r; });
export const setPaymentMode = (mode) => request("/api/settings/payment-mode", { method: "PUT", body: { mode } });
export const regeneratePosApiKey = () => request("/api/settings/pos-api-key/regenerate", { method: "POST" });
export const getCloudStatus = () => request("/api/cloud/status");
export const recheckQris = (orderNo) => request(`/api/cloud/transactions/${encodeURIComponent(orderNo)}/recheck`, { method: "POST" });
export const getCloudTransactions = (limit = 30) => request(`/api/cloud/transactions?limit=${limit}`);
export const testCloud = () => request("/api/cloud/test", { method: "POST" });
export const syncCloudNow = () => request("/api/cloud/sync", { method: "POST" });
export const testDoku = () => request("/api/payment/doku/test", { method: "POST" });
export const getEvents = (all = false) => request(`/api/events${all ? "?all=1" : ""}`);
export const renameEvent = (id, name) => request(`/api/events/${encodeURIComponent(id)}`, { method: "PUT", body: { name } });
export const deleteEvent = (id) => request(`/api/events/${encodeURIComponent(id)}`, { method: "DELETE" });
export const startEvent = (name, stopVouchers) => request("/api/events/start", { method: "POST", body: { name, stopVouchers: !!stopVouchers } });
export const endEvent = () => request("/api/events/end", { method: "POST", body: {} });
export const getCameraExposure = () => request("/api/camera/exposure");
export const setCameraExposure = (prop, value) => request("/api/camera/exposure", { method: "POST", body: { prop, value } });
export const getGalleryStatus = () => request("/api/gallery/status");
export const testGallery = () => request("/api/gallery/test", { method: "POST" });
export const getGalleryArchive = (days = 14) => request(`/api/gallery/archive?days=${days}`);
export const uploadGalleryArchive = (date, id, redo = false) => request("/api/gallery/archive/upload", { method: "POST", body: { date, id, redo } });
export const syncGalleryNow = () => request("/api/gallery/sync", { method: "POST" });
export const getPrintStats = () => request("/api/print/quota");
export const resetPrintCount = () => request("/api/print/reset", { method: "POST" });
export const getOverview = () => request("/api/admin/overview");

export const listVouchers = () => request("/api/voucher/list");
/** Daftar dengan filter: { status, q, limit } -> { items, total } */
export const listVouchersFiltered = ({ status = "", q = "", limit = 100 } = {}) => request(`/api/voucher/list?${new URLSearchParams({ meta: "1", status, q, limit: String(limit) })}`);
export const voidVouchers = (codes) => request("/api/voucher/void-many", { method: "POST", body: { codes } });
export const updateVoucher = (code, body) => request(`/api/voucher/${encodeURIComponent(code)}`, { method: "PUT", body });
// expiryDays: 0 = selamanya | maxUses: 0 = tak terbatas (kosongkan/undefined = ikut default server)
export const generateVouchers = ({ count = 1, note = "", expiryDays, maxUses } = {}) => request("/api/voucher/generate", { method: "POST", body: { count, note, expiryDays, maxUses } });
/** Unduh semua voucher sebagai berkas CSV. */
export async function downloadVoucherCsv() {
  const res = await fetch(`${API_BASE}/api/voucher/export`, { headers: authHeader() });
  if (handleAuthError(res.status)) return;
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Gagal mengekspor (${res.status})`);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a"); a.href = url; a.download = `popsnap-voucher-${new Date().toISOString().slice(0, 10)}.csv`; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
/** dryRun true = hanya cek isi CSV (tidak menyimpan); false = simpan. */
export const importVoucherCsv = (csv, dryRun) => request("/api/voucher/import", { method: "POST", body: { csv, dryRun } });
export const voidVoucher = (code) => request(`/api/voucher/${encodeURIComponent(code)}/void`, { method: "POST" });

export const getActivityMeta = () => request("/api/admin/activity/meta");
export const getActivity = (params = {}) => {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== "" && v !== null)).toString();
  return request(`/api/admin/activity${qs ? `?${qs}` : ""}`);
};

export async function uploadSettingsAsset(file) {
  const form = new FormData();
  form.append("image", file);
  const res = await fetch(`${API_BASE}/api/settings/upload-asset`, { method: "POST", headers: authHeader(), body: form });
  if (handleAuthError(res.status)) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Gagal mengunggah gambar.");
  return data; // { url, fullUrl }
}
/** Bersihkan sisa berkas aset tema yang tidak dipakai (aman: hanya yang tidak dirujuk & lebih tua 30 menit). */
export const cleanupAssets = () => fetch(`${API_BASE}/api/settings/cleanup-assets`, { method: "POST", headers: authHeader() }).catch(() => {});
export const testExportDir = (dir) => request("/api/settings/test-export-dir", { method: "POST", body: { dir } });
export async function verifyKioskPin(pin) {
  // Batas 10 dtk + tangkap error: dulu backend yang sibuk membuat tombol "Buka" menggantung (busy) tanpa akhir
  try {
    const res = await fetch(`${API_BASE}/api/kiosk/verify-pin`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin }), signal: AbortSignal.timeout(10000) });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && data.ok, error: data.error };
  } catch (e) {
    return { ok: false, error: e?.name === "TimeoutError" ? "Aplikasi sedang sibuk (tidak menjawab 10 detik). Coba lagi sebentar lagi." : "Tidak bisa menghubungi backend." };
  }
}

export const getStoreSettings = () => request("/api/store/settings");
export const saveStoreSettings = (data) => request("/api/store/settings", { method: "PUT", body: data });

export { API_BASE };

// ---------- Pemilih folder (dibaca backend di PC booth) ----------
export const browseFolders = (dir = "") => request(`/api/system/browse?path=${encodeURIComponent(dir)}`);
export const makeFolder = (parent, name) => request("/api/system/mkdir", { method: "POST", body: { parent, name } });
export const pickFolderNative = (start = "") => request("/api/system/pick-folder", { method: "POST", body: { start } });

// ---------- Preset pengaturan (mis. "1 slot" / "4 slot" untuk event) ----------
export async function listPresets() { return (await request("/api/presets"))?.presets ?? []; }
export async function getPreset(name) { return (await request(`/api/presets/${encodeURIComponent(name)}`))?.data ?? null; }
export async function savePreset(name, data) { return request(`/api/presets/${encodeURIComponent(name)}`, { method: "PUT", body: { data } }); }
export async function deletePreset(name) { return request(`/api/presets/${encodeURIComponent(name)}`, { method: "DELETE" }); }
