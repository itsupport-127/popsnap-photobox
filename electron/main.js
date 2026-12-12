// ==========================================================
// Electron Main Process
//
// Tugasnya:
// 1. Buka window kiosk (fullscreen, tanpa menu bar) yang load frontend
// 2. Sediakan IPC handler untuk DSLR bridge (dipanggil dari frontend
//    lewat preload.js)
// 3. (Opsional) mulai backend Express secara otomatis kalau mau
//    dijadikan 1 aplikasi utuh, bukan 2 proses terpisah
// ==========================================================

const { app, BrowserWindow, ipcMain, Menu, dialog, Tray, nativeImage, session, clipboard } = require("electron");
const BACKEND_URL = "http://127.0.0.1:4000";
const path = require("path");
const fs = require("fs");
const os = require("os");
const { spawn } = require("child_process");
const dslrBridge = require("./dslrBridge");
const printer = require("./printer");

const isDev = !app.isPackaged;
// Saat development: load dari Vite dev server (npm run dev di folder frontend)
// Saat production (packaged): load dari file hasil build (frontend/dist)
const FRONTEND_DEV_URL = "http://localhost:5173";
// Packaged: hasil build frontend disalin electron-builder ke resources/frontend (lihat "extraResources").
const FRONTEND_BUILD_PATH = isDev
  ? path.join(__dirname, "../frontend/dist/index.html")
  : path.join(process.resourcesPath, "frontend", "index.html");
// Dev: backend ada di folder sebelah (../backend). Production (packaged):
// backend di-copy ke folder "resources" oleh electron-builder (lihat
// "extraResources" di package.json), lokasinya beda dari struktur dev.
const BACKEND_DIR = isDev
  ? path.join(__dirname, "../backend")
  : path.join(process.resourcesPath, "backend");

let mainWindow;
let backendProcess = null;

/**
 * Nyalain backend (Node server.js) sebagai proses anak, SUPAYA versi .exe
 * hasil build beneran "sekali klik" — gak perlu buka terminal terpisah buat
 * backend sama sekali. Cuma jalan di mode PRODUCTION (packaged); saat dev,
 * kamu tetap jalanin backend manual (npm start di folder backend) seperti biasa,
 * supaya log-nya gampang dipantau di terminal sendiri.
 */
let quitting = false;
let backendRestarts = 0;
let backendStartedAt = 0;

// ---- Pemantau otomatis ----
// Log kejadian aplikasi (selain backend.log): <AppData>/POPSNAP/app.log. Dikirim ke IT kalau booth bermasalah.
function appLog(line) {
  try {
    const f = path.join(app.getPath("userData"), "app.log");
    try { if (fs.statSync(f).size > 1024 * 1024) fs.renameSync(f, f + ".old"); } catch { /* belum ada */ }
    fs.appendFileSync(f, `${new Date().toISOString()} ${line}\n`);
  } catch { /* abaikan */ }
}
// Error tak terduga di proses utama: catat saja, jangan biarkan dialog error Electron menahan layar booth.
process.on("uncaughtException", (e) => appLog(`uncaughtException: ${(e && e.stack) || e}`));
process.on("unhandledRejection", (e) => appLog(`unhandledRejection: ${(e && e.stack) || e}`));

function startBackend() {
  if (isDev) return; // dev mode: backend dijalanin manual, biar gampang debug

  // Pakai Node bawaan Electron (ELECTRON_RUN_AS_NODE) — PC booth TIDAK perlu memasang Node.js.
  // Data (database, upload, kunci login, arsip foto) disimpan di AppData pengguna, bukan di folder program.
  const dataDir = app.getPath("userData");
  fs.mkdirSync(dataDir, { recursive: true });
  const logFile = path.join(dataDir, "backend.log");
  const log = (line) => { try { fs.appendFileSync(logFile, line); } catch { /* abaikan */ } };

  backendProcess = spawn(process.execPath, ["server.js"], {
    cwd: BACKEND_DIR,
    windowsHide: true,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      POPSNAP_DATA: dataDir,
      OUTPUT_DIR: process.env.OUTPUT_DIR || path.join(app.getPath("documents"), "POPSNAP-Photos"),
      POPSNAP_LIBRARY: process.env.POPSNAP_LIBRARY || path.join(app.getPath("pictures"), "POPSNAP"), // folder Settings + Templates (seperti dslrBooth)
    },
  });

  log(`\n=== ${new Date().toISOString()} backend start (${BACKEND_DIR}) ===\n`);
  let lastErr = "";
  const startedAt = Date.now();
  backendStartedAt = startedAt;
  backendProcess.stdout.on("data", (data) => { console.log(`[backend] ${data}`); log(String(data)); });
  backendProcess.stderr.on("data", (data) => { console.error(`[backend] ${data}`); log(String(data)); lastErr = (lastErr + data).slice(-1500); });
  backendProcess.on("error", (err) => { log(`spawn error: ${err.message}\n`); dialog.showErrorBox("POPSNAP: backend gagal dijalankan", `${err.message}\n\nLog: ${logFile}`); });
  backendProcess.on("exit", (code) => {
    log(`Proses berhenti, kode: ${code}\n`);
    if (quitting) return;
    if (Date.now() - startedAt < 20000) {
      dialog.showErrorBox("POPSNAP: backend berhenti saat dinyalakan", `${lastErr.trim() || "Tidak ada pesan error."}\n\nLog lengkap: ${logFile}`);
      return;
    }
    // Backend mati di tengah jalan (mis. error tak terduga): nyalakan lagi otomatis supaya booth tidak "mati" (maks 5x berturut-turut;
    // kalau sempat berjalan stabil > 10 menit, hitungan dimulai dari nol lagi)
    if (Date.now() - startedAt > 10 * 60 * 1000) backendRestarts = 0;
    appLog(`backend berhenti (kode ${code}) setelah ${Math.round((Date.now() - startedAt) / 1000)} dtk`);
    if (backendRestarts < 5) { backendRestarts++; log(`Menyalakan ulang backend (#${backendRestarts})\n`); setTimeout(startBackend, 2000); }
  });
}

// <waitForBackend>
// Saat Windows baru login, backend (database, kamera, dll.) butuh waktu lebih lama dari beberapa detik. Kalau jendela dibuka sebelum backend siap,
// layar pertama gagal memuat logo / pengaturan / template dan tampil logo bawaan. Jadi jendela baru dibuka setelah backend menjawab
// (maks. maxMs; lewat itu tetap dibuka supaya petugas melihat pesan error dari aplikasi, bukan layar kosong).
async function waitForBackend({ url, maxMs = 60000, intervalMs = 500, shouldStop = () => false, fetchFn = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {}) {
  const t0 = now();
  while (now() - t0 < maxMs) {
    if (shouldStop()) return { ready: false, ms: now() - t0, stopped: true };
    try {
      const r = await fetchFn(url, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return { ready: true, ms: now() - t0 };
    } catch { /* belum siap */ }
    await sleep(intervalMs);
  }
  return { ready: false, ms: now() - t0 };
}
// </waitForBackend>

function stopBackend() {
  quitting = true;
  if (backendProcess) {
    backendProcess.removeAllListeners("exit"); // sengaja dimatikan: jangan tampilkan peringatan
    backendProcess.kill();
    backendProcess = null;
  }
}

let allowClose = false;
let tray = null;
let trayHintShown = false;
let pinBusy = false;

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// ---- PIN: jendela PIN asli Electron (dipakai close/Alt+F4 & menu tray) ----
let pinResolve = null;
let pinWin = null;
async function pinIsSet() {
  try { const r = await fetch(`${BACKEND_URL}/api/settings/public`, { signal: AbortSignal.timeout(6000) }); const j = await r.json(); return !!j?.general?.pinSet; }
  catch { return true; } // backend tidak terjawab: anggap PIN ada (aman)
}
/** true = boleh lanjut. Tanpa PIN terpasang -> langsung boleh (admin diperingatkan di pengaturan untuk membuat PIN). */
async function guard(title) {
  if (pinBusy) return false;
  if (!(await pinIsSet())) return true;
  pinBusy = true;
  const ok = await new Promise((resolve) => {
    pinResolve = resolve;
    pinWin = new BrowserWindow({
      width: 400, height: 560, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      alwaysOnTop: true, autoHideMenuBar: true, title: "PIN", skipTaskbar: true,
      webPreferences: { preload: path.join(__dirname, "pinPreload.js"), contextIsolation: true, nodeIntegration: false },
    });
    pinWin.setAlwaysOnTop(true, "screen-saver");
    pinWin.setMenu(null);
    pinWin.on("closed", () => { pinWin = null; if (pinResolve) { pinResolve(false); pinResolve = null; } });
    pinWin.loadFile(path.join(__dirname, "pinWindow.html"), { query: { title } });
    pinWin.once("ready-to-show", () => { pinWin?.show(); pinWin?.focus(); });
  });
  pinBusy = false;
  return ok;
}
ipcMain.handle("pin:submit", async (_e, pin) => {
  const t0 = Date.now();
  try {
    // Batas waktu 10 dtk: backend yang sibuk / menggantung tidak boleh membuat jendela PIN "Memeriksa…" tanpa akhir
    const r = await fetch(`${BACKEND_URL}/api/kiosk/verify-pin`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin: String(pin ?? "").slice(0, 12) }), signal: AbortSignal.timeout(10000) });
    if (Date.now() - t0 > 2000) appLog(`PIN: backend menjawab lambat (${((Date.now() - t0) / 1000).toFixed(1)} dtk)`);
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.ok) { const done = pinResolve; pinResolve = null; done?.(true); pinWin?.close(); return { ok: true }; }
    return { ok: false, error: j.error || "PIN salah." };
  } catch (e) { appLog(`PIN: gagal menghubungi backend setelah ${((Date.now() - t0) / 1000).toFixed(1)} dtk: ${e?.name || e}`); return { ok: false, error: e?.name === "TimeoutError" ? "Aplikasi sedang sibuk (tidak menjawab 10 detik). Coba lagi sebentar lagi." : "Tidak bisa menghubungi backend." }; }
});
ipcMain.on("pin:cancel", () => pinWin?.close());

// Ikon di system tray (dekat jam Windows): klik = buka, klik kanan = menu.
function createTray() {
  if (tray) return;
  const iconPath = isDev ? path.join(__dirname, "build", "icon.png") : path.join(process.resourcesPath, "icon.png");
  let img = nativeImage.createFromPath(iconPath);
  if (!img.isEmpty()) img = img.resize({ width: 32, height: 32 });
  tray = new Tray(img);
  tray.setToolTip("POPSNAP Photobox");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Tampilkan POPSNAP", click: showWindow },
    { type: "separator" },
    // Keluar sungguhan dari tray: tanpa PIN (PIN sudah dilalui saat menyembunyikan dari mode booth)
    { label: "Keluar", click: () => { allowClose = true; app.quit(); } },
  ]));
  tray.on("click", showWindow);
}

// Backend masih hidup tapi tidak menjawab (macet): periksa tiap 30 detik; 3x gagal berturut-turut -> matikan, lalu handler "exit" menyalakannya lagi.
let healthFails = 0;
function startBackendWatch() {
  if (isDev) return;
  setInterval(async () => {
    if (quitting || !backendProcess || Date.now() - backendStartedAt < 90000) { healthFails = 0; return; }
    try {
      const r = await fetch(`${BACKEND_URL}/api/settings/public`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      healthFails = 0;
    } catch (e) {
      healthFails++;
      appLog(`backend tidak menjawab (${healthFails}/3): ${e.message}`);
      if (healthFails >= 3 && backendProcess) { healthFails = 0; appLog("backend macet: dimatikan agar dinyalakan ulang"); try { backendProcess.kill(); } catch { /* sudah mati */ } }
    }
  }, 30000).unref?.();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 1920, // default portrait, gampang diubah sesuai orientasi booth
    fullscreen: !isDev, // fullscreen kiosk mode di production, windowed saat dev
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      // Pemeriksa ejaan Windows memuat kamus saat kolom teks pertama kali diklik -> terasa macet beberapa detik. Booth tidak butuh ejaan.
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  // ---- Kunci kiosk (production) ----
  // Menu bawaan Electron membawa pintasan F11 (layar penuh), Ctrl+W (tutup), Ctrl+R (muat ulang), Ctrl+Shift+I (DevTools).
  // Di booth, semuanya dimatikan: F11 diteruskan ke aplikasi (yang meminta PIN), dan jendela hanya bisa ditutup
  // setelah admin sengaja memilih keluar (allowClose).
  if (!isDev) {
    Menu.setApplicationMenu(null);
    mainWindow.webContents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown") return;
      const ctrl = input.control || input.meta;
      if (input.key === "F11") {
        event.preventDefault();
        mainWindow.webContents.send("kiosk:f11");
      } else if (input.key === "F5" || input.key === "F12" || (ctrl && ["r", "w", "q"].includes(input.key.toLowerCase())) || (ctrl && input.shift && input.key.toLowerCase() === "i")) {
        event.preventDefault();
      }
    });
    // Tombol close / Alt+F4: minta PIN dulu (jendela PIN asli Electron). PIN benar -> jendela disembunyikan ke system tray
    // (seperti dslrBooth); dari tray petugas bisa membuka lagi atau memilih Keluar (juga minta PIN).
    // Tamu tidak pernah bisa menutup / menyembunyikan booth, jadi tidak bisa menjangkau desktop maupun pengaturan.
    // PIN HANYA diminta saat mode booth (layar penuh / maximize). Saat jendela biasa (tidak penuh), tombol close langsung
    // menyembunyikan ke tray tanpa PIN, dan "Keluar" di tray juga tanpa PIN.
    const hideToTray = () => {
      if (!tray) { mainWindow.minimize(); return; } // tanpa ikon tray jendela tidak boleh hilang
      mainWindow.hide();
      if (!trayHintShown) {
        trayHintShown = true;
        try { tray.displayBalloon({ title: "POPSNAP masih berjalan", content: "Klik ikon POPSNAP di dekat jam untuk membuka lagi, atau klik kanan > Keluar." }); } catch { /* bukan Windows */ }
      }
    };
    mainWindow.on("close", (e) => {
      if (allowClose) return;
      e.preventDefault();
      const locked = mainWindow.isFullScreen(); // PIN hanya di mode booth (layar penuh); jendela biasa / maximize biasa = langsung ke tray
      if (!locked) { hideToTray(); return; }
      guard("PIN untuk menyembunyikan POPSNAP ke tray").then((ok) => { if (ok) hideToTray(); });
    });
    // Keamanan: halaman tidak boleh pindah ke alamat luar / membuka jendela baru
    mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    mainWindow.webContents.on("will-navigate", (e, url) => { if (!url.startsWith("file://")) e.preventDefault(); });
  }
  // Halaman booth crash / membeku -> muat ulang otomatis (maks 5x per 10 menit supaya tidak berputar tanpa henti)
  let reloads = [], frozen = false;
  const recover = (why) => {
    appLog(`halaman bermasalah: ${why}`);
    const now = Date.now();
    reloads = reloads.filter((t) => now - t < 10 * 60 * 1000);
    if (reloads.length >= 5) { appLog("terlalu sering dimuat ulang: berhenti memuat ulang otomatis"); return; }
    reloads.push(now);
    setTimeout(() => {
      try { if (mainWindow && !mainWindow.isDestroyed()) { if (isDev) mainWindow.loadURL(FRONTEND_DEV_URL); else mainWindow.loadFile(FRONTEND_BUILD_PATH); } } catch (e) { appLog(`gagal memuat ulang: ${e.message}`); }
    }, 1500);
  };
  mainWindow.webContents.on("render-process-gone", (_e, d) => { if (d.reason !== "clean-exit") recover(`proses halaman berhenti (${d.reason})`); });
  mainWindow.on("unresponsive", () => { frozen = true; setTimeout(() => { if (frozen) recover("halaman tidak merespons 20 detik"); }, 20000); });
  mainWindow.on("responsive", () => { frozen = false; });
  // Saat layar penuh (mode booth) jendela selalu di paling atas, supaya jendela/notifikasi lain tidak menutupi layar tamu
  const syncTop = () => { if (!isDev) mainWindow.setAlwaysOnTop(mainWindow.isFullScreen(), "screen-saver"); };
  mainWindow.on("enter-full-screen", () => { syncTop(); mainWindow.webContents.send("kiosk:fullscreen-changed"); });
  mainWindow.on("leave-full-screen", () => { syncTop(); mainWindow.webContents.send("kiosk:fullscreen-changed"); });
  mainWindow.once("ready-to-show", syncTop);
  mainWindow.on("minimize", () => setTimeout(kioskKeepFront, 50)); // ter-minimize oleh jendela lain -> langsung dipulihkan
  mainWindow.on("blur", () => setTimeout(kioskKeepFront, 150));  // kehilangan fokus -> dibawa kembali ke depan
  kioskGuardInit();

  if (isDev) {
    mainWindow.loadURL(FRONTEND_DEV_URL);
    mainWindow.webContents.openDevTools({ mode: "detach" });
  } else {
    mainWindow.loadFile(FRONTEND_BUILD_PATH);
  }
}

// Hanya satu POPSNAP yang boleh jalan (dua backend akan berebut port 4000 & kamera)
// Windows: jangan anggap jendela "tertutup" (throttle) & matikan pemeriksa ejaan bawaan Windows (penyebab macet saat klik kolom teks)
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion,WinUseBrowserSpellChecker");
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else app.on("second-instance", () => showWindow());

if (gotLock) app.whenReady().then(() => {
  // Izin browser: hanya kamera/mikrofon & layar penuh (selain itu ditolak)
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(["media", "fullscreen", "clipboard-read", "clipboard-sanitized-write"].includes(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => ["media", "fullscreen", "clipboard-read", "clipboard-sanitized-write"].includes(permission));
  if (!isDev) createTray();
  startBackend();
  startBackendWatch();
  appLog(`POPSNAP mulai (v${app.getVersion()})`);
  // Tunggu backend benar-benar menjawab sebelum window dibuka (bukan sekadar jeda tetap), supaya
  // konsumen gak lihat error "gagal konek backend" / logo bawaan di detik-detik pertama (terutama saat autostart Windows).
  if (isDev) createWindow();
  else waitForBackend({ url: `${BACKEND_URL}/api/settings/public`, shouldStop: () => quitting }).then((r) => {
    if (quitting) return;
    appLog(r.ready ? `backend siap setelah ${r.ms} ms: jendela dibuka` : `backend belum menjawab setelah ${Math.round(r.ms / 1000)} dtk: jendela tetap dibuka`);
    createWindow();
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  dslrBridge.stopPreviewLoop();
  stopBackend();
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", stopBackend);

// ---------- IPC: Kiosk (layar penuh) ----------
// PIN diperiksa oleh frontend ke backend SEBELUM memanggil setFullscreen(false) / quit().
ipcMain.handle("kiosk:is-fullscreen", () => !!mainWindow?.isFullScreen());
ipcMain.handle("kiosk:set-fullscreen", (_e, on) => {
  boothMode = !!on; // petugas keluar dari layar penuh (lewat PIN) = jendela biasa, tidak dipaksa ke depan; masuk layar penuh = dijaga lagi
  if (mainWindow) mainWindow.setFullScreen(!!on);
  return !!mainWindow?.isFullScreen();
});
// Keyboard sentuh Windows (TabTip.exe). Hanya Windows; di OS lain tidak melakukan apa-apa.
// Tombol "Tempel" di layar voucher: baca clipboard lewat proses utama (navigator.clipboard.readText ditolak Chromium di kiosk, tanpa izin).
ipcMain.handle("kiosk:read-clipboard", () => { try { return String(clipboard.readText() || "").slice(0, 500); } catch { return ""; } });
ipcMain.handle("kiosk:show-touch-keyboard", () => {
  if (process.platform !== "win32") return false;
  try {
    const exe = path.join(process.env.ProgramFiles || "C:\\Program Files", "Common Files", "microsoft shared", "ink", "TabTip.exe");
    require("child_process").spawn(exe, [], { detached: true, stdio: "ignore" }).unref();
    return true;
  } catch {
    return false;
  }
});
// Jalan otomatis saat Windows menyala / login (hanya di aplikasi terpasang; saat dev akan mendaftarkan electron.exe, jadi dimatikan).
ipcMain.handle("app:get-autostart", () => {
  if (isDev || process.platform !== "win32") return { supported: false, enabled: false };
  try { return { supported: true, enabled: !!app.getLoginItemSettings().openAtLogin }; } catch { return { supported: false, enabled: false }; }
});
ipcMain.handle("app:set-autostart", (_e, on) => {
  if (isDev || process.platform !== "win32") return { supported: false, enabled: false };
  try { app.setLoginItemSettings({ openAtLogin: !!on, path: process.execPath }); return { supported: true, enabled: !!app.getLoginItemSettings().openAtLogin }; }
  catch (e) { return { supported: true, enabled: false, error: String(e.message || e) }; }
});
ipcMain.handle("kiosk:quit", () => {
  allowClose = true;
  app.quit();
});
// Pilih BEBERAPA folder template sekaligus lewat dialog folder bawaan Windows, lalu baca isinya (xml + gambar).
ipcMain.handle("kiosk:pick-template-folders", async () => {
  const r = await modalDlg("showOpenDialog", mainWindow, { title: "Pilih folder template (boleh lebih dari satu)", buttonLabel: "Pilih Folder", properties: ["openDirectory", "multiSelections"] });
  if (r.canceled || !r.filePaths.length) return { ok: true, files: [] };
  try { return { ok: true, files: require("./templateFolders").readFolders(r.filePaths).map((f) => ({ path: f.path, data: new Uint8Array(f.data) })) }; }
  catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle("kiosk:pick-folder", async () => {
  const r = await modalDlg("showOpenDialog", mainWindow, { properties: ["openDirectory", "createDirectory"] });
  return r.canceled ? null : r.filePaths[0];
});

// ---------- IPC: Cetak ----------
ipcMain.handle("print:list", async () => { try { return { ok: true, printers: await printer.list(mainWindow) }; } catch (e) { return { ok: false, error: e.message, printers: [] }; } });
ipcMain.handle("print:add-share", async (_e, unc) => printer.addShare(String(unc || "").trim()));
// Booth SELALU di depan & layar penuh (mode booth): aplikasi lain boleh terbuka di belakang, tapi bila ada jendela lain merebut fokus
// (jendela progres cetak Windows / driver printer, notifikasi, aplikasi lain) booth langsung dibawa ke depan dan dikembalikan ke layar penuh.
// Tidak dijaga (supaya petugas tetap bisa bekerja): saat petugas keluar dari layar penuh lewat PIN (jendela biasa), saat disembunyikan ke tray,
// saat jendela PIN atau dialog pilih folder / simpan file sedang terbuka, dan saat mode pengembangan.
let boothMode = true, dialogDepth = 0, kioskGuardTimer = null, kioskBoostUntil = 0;
const modalDlg = (name, ...args) => { dialogDepth++; return dialog[name](...args).finally(() => { dialogDepth--; }); };
function kioskKeepFront() {
  const w = mainWindow;
  if (isDev || !boothMode || dialogDepth > 0 || !w || w.isDestroyed()) return;
  if (pinWin && !pinWin.isDestroyed()) return;               // jendela PIN sedang tampil
  if (!w.isEnabled()) return;                                // ada dialog modal (mis. pilih berkas) yang menonaktifkan jendela induk
  if (!w.isVisible() && !w.isMinimized()) return;            // disembunyikan petugas ke tray
  try {
    if (w.isMinimized()) w.restore();
    if (!w.isFullScreen()) w.setFullScreen(true);
    if (w.isFocused() && Date.now() > kioskBoostUntil) return; // sudah di depan & fokus: tidak perlu apa-apa
    w.setAlwaysOnTop(true, "screen-saver");
    w.moveTop();
    if (!w.isFocused()) w.focus();
  } catch { /* abaikan */ }
}
function kioskGuardInit() { if (!kioskGuardTimer && !isDev) kioskGuardTimer = setInterval(kioskKeepFront, 700); }
let printChain = Promise.resolve();                          // antrean: satu pekerjaan cetak dikirim sekali, berurutan (tidak saling tabrak)
async function printGuarded(fn, o) {
  const run = async () => {
    kioskBoostUntil = Date.now() + 60000;                    // selama mencetak: dorong ke depan setiap saat, tidak menunggu kehilangan fokus
    try { return await fn(o || {}); }
    finally { kioskBoostUntil = Date.now() + 25000; }        // popup progres sering muncul SESUDAH pekerjaan dikirim ke spooler
  };
  const job = printChain.then(run, run);
  printChain = job.catch(() => {});
  return job;
}
ipcMain.handle("print:image", async (_e, o) => printGuarded(printer.print, o));
ipcMain.handle("print:test", async (_e, o) => printGuarded(printer.testPage, o));

// ---------- IPC: Simpan sebagai (dialog Windows) ----------
// Renderer hanya boleh menulis ke path yang BARU SAJA dipilih pengguna lewat dialog (sekali pakai) —
// jadi halaman yang disusupi tidak bisa menulis ke sembarang lokasi.
const approvedSavePaths = new Set();
const lastDirs = new Map(); // idKey -> folder terakhir
ipcMain.handle("files:choose-save-path", async (_e, { defaultName, description, ext, idKey } = {}) => {
  const safeName = path.basename(String(defaultName || "file"));
  const startDir = lastDirs.get(idKey) || app.getPath("documents");
  const e = String(ext || "").replace(/^\./, "");
  const r = await modalDlg("showSaveDialog", mainWindow, {
    defaultPath: path.join(startDir, safeName),
    filters: e ? [{ name: description || e.toUpperCase(), extensions: [e] }, { name: "Semua file", extensions: ["*"] }] : undefined,
  });
  if (r.canceled || !r.filePath) return null;
  lastDirs.set(idKey, path.dirname(r.filePath));
  approvedSavePaths.add(r.filePath);
  return r.filePath;
});
ipcMain.handle("files:write-chosen", async (_e, filePath, bytes) => {
  if (!approvedSavePaths.delete(filePath)) throw new Error("Lokasi simpan belum dipilih lewat dialog.");
  await fs.promises.writeFile(filePath, Buffer.from(bytes));
  return true;
});

// ---------- IPC: DSLR Bridge ----------
// Frontend manggil ini lewat window.electronAPI (lihat preload.js)

const tempDir = path.join(os.tmpdir(), "popsnap-dslr");
if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });

ipcMain.handle("dslr:check-connection", async () => {
  return dslrBridge.checkCameraConnected();
});

ipcMain.handle("dslr:capture", async () => {
  const outputPath = path.join(tempDir, `shot-${Date.now()}.jpg`);
  await dslrBridge.capturePhoto(outputPath);
  const base64 = fs.readFileSync(outputPath, { encoding: "base64" });
  return `data:image/jpeg;base64,${base64}`;
});

ipcMain.handle("dslr:start-preview", (event) => {
  const previewPath = path.join(tempDir, "preview.jpg");
  dslrBridge.startPreviewLoop(previewPath, (framePath) => {
    try {
      const base64 = fs.readFileSync(framePath, { encoding: "base64" });
      event.sender.send("dslr:preview-frame", `data:image/jpeg;base64,${base64}`);
    } catch {
      // frame belum siap ditulis — lewati, tunggu tick berikutnya
    }
  });
  return true;
});

ipcMain.handle("dslr:stop-preview", () => {
  dslrBridge.stopPreviewLoop();
  return true;
});
