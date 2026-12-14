// ==========================================================
// cameraDetect — deteksi kamera yang tercolok di USB (Windows) supaya "Penghubung DSLR = Otomatis" tidak perlu memilih merek/model.
// Cara: tanya Windows daftar perangkat USB yang sedang tersambung (PowerShell Get-PnpDevice) lalu cocokkan nama/ID vendor:
//   VID_04A9 = Canon, VID_04B0 = Nikon, VID_054C = Sony.
// Model Nikon dicari dari nama perangkat (mis. "Nikon DSC D7100") dan dicocokkan dengan folder SDK yang terpasang (backend/sdk/nikon/<MODEL>).
// [belum teruji dengan kamera asli] nama perangkat bisa berbeda per versi Windows/driver; tombol "Cek kamera" di Admin menampilkan
// daftar mentah perangkat supaya bisa dicocokkan kalau model tidak terbaca.
// ==========================================================
const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");

const VENDORS = { "04A9": "canon", "04B0": "nikon", "054C": "sony" };

/** Daftar model Nikon yang SDK-nya ikut terpasang (nama folder di backend/sdk/nikon). */
function nikonModels(sdkRoot = path.join(__dirname, "sdk", "nikon")) {
  try { return fs.readdirSync(sdkRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; }
}

/**
 * Murni (mudah dites): dari daftar perangkat [{name, id}] pilih satu kamera.
 * Mengembalikan { cameras:[{brand,name,id,model?,zModel?}], pick:{driver,model,zModel,name}|null, note }
 */
function classify(devices, models = nikonModels()) {
  const cameras = [];
  for (const d of devices || []) {
    const id = String(d.id || ""), name = String(d.name || "").trim();
    const m = /VID_([0-9A-F]{4})/i.exec(id);
    const brand = m ? VENDORS[m[1].toUpperCase()] : /^(nikon|canon|sony)\b/i.test(name) ? name.split(/\s/)[0].toLowerCase() : null;
    if (!brand) continue;
    if (cameras.some((c) => c.id === id)) continue;
    const cam = { brand, name: name || id, id };
    if (brand === "nikon") {
      const dm = /\b(D\s?-?\d{3,4}[A-Z]?)\b/i.exec(name);
      const zm = /\b(Z\s?-?\d{1,2}(?:\s?(?:II|III|f|fc))?)\b/i.exec(name);
      if (dm) { const k = dm[1].toUpperCase().replace(/[\s-]/g, ""); const hit = models.find((x) => x.toUpperCase() === k); if (hit) cam.model = hit; else cam.unknownModel = k; }
      else if (zm && models.includes("Z_SERIES")) { cam.model = "Z_SERIES"; cam.zModel = zm[1].toUpperCase().replace(/[\s-]/g, ""); }
    }
    cameras.push(cam);
  }
  // Perangkat yang sama sering muncul beberapa kali (antarmuka WPD + driver): utamakan yang model-nya terbaca.
  const best = cameras.find((c) => c.brand === "nikon" && c.model) || cameras.find((c) => c.brand === "canon") || cameras.find((c) => c.brand === "nikon") || cameras.find((c) => c.brand === "sony") || null;
  if (!best) return { cameras, pick: null, note: "Tidak ada kamera Canon / Nikon / Sony di USB. Cek: kabel USB (data, bukan hanya pengisi daya) tersambung langsung ke PC, kamera menyala, dan bukan mode tidur." };
  if (best.brand === "nikon" && !best.model) {
    return { cameras, pick: null, note: best.unknownModel ? `Nikon ${best.unknownModel} terdeteksi, tapi SDK untuk model ini belum terpasang. Pilih manual atau hubungi pengembang.` : `Kamera Nikon terdeteksi (${best.name}), tapi modelnya tidak terbaca dari nama perangkat. Pilih model Nikon manual di Pengaturan > Kamera.` };
  }
  return { cameras, pick: { driver: best.brand, model: best.model || "", zModel: best.zModel || "", name: best.name }, note: `Terdeteksi: ${best.name}` };
}

const PS = "Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -match 'VID_(04A9|04B0|054C)' -or $_.FriendlyName -match '^(Nikon|Canon|Sony)' } | Select-Object FriendlyName,InstanceId | ConvertTo-Json -Compress";

function listUsbCameras(timeoutMs = 9000) {
  return new Promise((resolve) => {
    if (process.platform !== "win32") return resolve({ devices: [], unsupported: true });
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", PS], { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (err && !stdout) return resolve({ devices: [], error: err.killed ? "Windows tidak menjawab (timeout)." : err.message });
      let arr = [];
      try { const j = JSON.parse(String(stdout || "").trim() || "[]"); arr = Array.isArray(j) ? j : [j]; } catch { /* kosong / bukan JSON */ }
      resolve({ devices: arr.map((x) => ({ name: x.FriendlyName || "", id: x.InstanceId || "" })) });
    });
  });
}

let cache = { at: 0, result: null, running: null };
/** Deteksi dengan cache singkat (default 4 dtk) supaya banyak pemanggil tidak menjalankan PowerShell berkali-kali. */
async function detect({ maxAgeMs = 4000, force = false } = {}) {
  if (!force && cache.result && Date.now() - cache.at < maxAgeMs) return cache.result;
  if (cache.running) return cache.running;
  cache.running = (async () => {
    const raw = await listUsbCameras();
    const result = { at: new Date().toISOString(), unsupported: !!raw.unsupported, error: raw.error || null, devices: raw.devices, ...classify(raw.devices) };
    if (raw.unsupported) result.note = "Deteksi otomatis hanya jalan di Windows.";
    if (raw.error) result.note = `Deteksi gagal: ${raw.error}`;
    cache = { at: Date.now(), result, running: null };
    return result;
  })().finally(() => { cache.running = null; });
  return cache.running;
}
const last = () => cache.result;

module.exports = { classify, detect, last, nikonModels, VENDORS };
