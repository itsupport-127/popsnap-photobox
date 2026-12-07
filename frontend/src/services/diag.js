// Kirim catatan diagnostik dari layar kiosk ke log aplikasi (/api/kiosk/diag). Tidak pernah melempar error.
import { API_BASE } from "./settingsService";
export const diag = (tag, data) => {
  try { fetch(`${API_BASE}/api/kiosk/diag`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tag, data }) }).catch(() => {}); } catch { /* abaikan */ }
};
