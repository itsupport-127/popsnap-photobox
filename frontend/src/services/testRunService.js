// Uji coba alur penuh: komunikasi dengan backend booth (lokal) dan serah-terima dari halaman admin ke layar kiosk.
import { authHeader } from "./authService";

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:4000";
const PENDING_KEY = "popsnap_testrun_pending";

async function call(path, { method = "GET", body, auth } = {}) {
  const r = await fetch(`${API_BASE}${path}`, { method, headers: { "Content-Type": "application/json", ...(auth ? authHeader() : {}) }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || `HTTP ${r.status}`), { status: r.status });
  return d;
}

export const getTestInfo = () => call("/api/test-run/info", { auth: true });
export const startTestRun = (options) => call("/api/test-run/start", { method: "POST", body: { options }, auth: true });
export const getLastTestRun = () => call("/api/test-run/last", { auth: true });
/** Layar kiosk melapor satu langkah. Kegagalan jaringan diabaikan (laporan lokal tetap tampil di layar). */
export const reportStep = (id, step) => call(`/api/test-run/${id}/report`, { method: "POST", body: { step } }).catch(() => null);
export const finishTestRun = (id, how) => call(`/api/test-run/${id}/report`, { method: "POST", body: { finish: how } }).catch(() => null);

/** Admin menekan "Mulai": simpan sebentar, layar kiosk (rute "/") mengambilnya saat terbuka. Kedaluwarsa 2 menit. */
export function setPendingRun(run) { try { localStorage.setItem(PENDING_KEY, JSON.stringify({ id: run.id, options: run.options, at: Date.now() })); } catch { /* penyimpanan diblokir */ } }
export function takePendingRun() {
  try {
    const v = JSON.parse(localStorage.getItem(PENDING_KEY) || "null");
    localStorage.removeItem(PENDING_KEY);
    return v && Date.now() - v.at < 120000 && /^[0-9a-f]{10}$/.test(v.id) ? { id: v.id, options: v.options } : null;
  } catch { return null; }
}
