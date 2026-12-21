// Bahasa layar tamu (kiosk): Indonesia / Inggris, ditentukan admin (Pengaturan > Tampilan > Bahasa Layar Tamu).
//   const tr = useTr();   tr("BACK", { id: "KEMBALI", en: "BACK" })
// Argumen pertama = teks ASLI di kode (dipakai saat mode "legacy" = tampilan lama tidak berubah).
import appConfig from "./config/appConfig";

export function currentLang() {
  const m = appConfig.settings?.display?.language;
  return m === "id" || m === "en" ? m : "legacy";
}
/** Terjemah: tr(teksAsli, {id, en}, vars?) — {nama} diisi dari vars. */
export function tr(legacy, dict, vars) {
  const l = currentLang();
  let s = l === "legacy" ? legacy : (dict?.[l] ?? legacy);
  if (vars) s = s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ""));
  return s;
}
/** Hook (bahasa hanya berubah saat pengaturan dimuat ulang, jadi tidak perlu langganan). */
export function useLang() { return currentLang(); }
export function useTr() { return tr; }
