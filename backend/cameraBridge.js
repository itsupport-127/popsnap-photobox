// ==========================================================
// cameraBridge — jembatan kamera DSLR / mirrorless (Canon, Nikon, Sony, dll) lewat digiCamControl (gratis).
//
// Kenapa lewat backend: browser (Chrome/Edge/Firefox) TIDAK bisa membuka DSLR — di Windows DSLR muncul di
// "Portable Devices" (PTP), bukan webcam. digiCamControl yang bicara ke kamera lewat USB, lalu menyediakan
// web server lokal (default http://localhost:5513). Backend POPSNAP meneruskan live view & jepretan ke layar booth,
// jadi jalan sama persis di Chrome maupun aplikasi .exe.
//
//   GET  /api/camera/dslr/status        -> { online, cameras:[nama], raw, error? }
//   GET  /api/camera/dslr/liveview.jpg  -> satu frame live view (JPEG)
//   POST /api/camera/dslr/liveview/stop -> matikan live view
//   POST /api/camera/dslr/capture       -> { image: "data:image/jpeg;base64,..." }  (resolusi penuh)
// ==========================================================
const net = require("net");
const sdkBridge = require("./sdkBridge");
const { createRestartGuard, shouldIdleOff, shouldSleepStream } = require("./lvGuard");
const { requirePerm } = require("./auth");
const DEFAULT_HOST = "http://localhost:5513";

// Web server digiCamControl (HttpListener .NET) mengirim header yang tidak rapi (mis. Content-Length ganda).
// Chrome mentolerirnya, tapi parser HTTP Node menolak (HPE_UNEXPECTED_CONTENT_LENGTH). Jadi bicara HTTP/1.0 lewat
// socket mentah dan baca jawabannya sendiri secara longgar.
function httpGet(urlStr, timeout) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(urlStr); } catch (e) { return reject(e); }
    const host = u.hostname.replace(/^\[|\]$/g, "");
    const chunks = [];
    let settled = false;
    const sock = net.connect({ host, port: Number(u.port) || 80 });
    const finish = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); sock.destroy(); fn(v); } };
    const timer = setTimeout(() => { const e = new Error("timeout"); e.name = "AbortError"; finish(reject, e); }, timeout);
    function parse(final) {
      const buf = Buffer.concat(chunks);
      const i = buf.indexOf("\r\n\r\n");
      if (i < 0) return null;
      const head = buf.slice(0, i).toString("latin1").split("\r\n");
      const status = Number(/^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(head[0])?.[1] || 0);
      if (!status) return { error: new Error("balasan bukan HTTP") };
      let body = buf.slice(i + 4);
      const hv = (n) => head.slice(1).map((l) => l.split(/:\s*/)).filter((p) => p[0].toLowerCase() === n).map((p) => p.slice(1).join(":").trim());
      if (/chunked/i.test(hv("transfer-encoding").join(","))) {
        const out = []; let o = 0;
        while (o < body.length) {
          const e = body.indexOf("\r\n", o); if (e < 0) break;
          const n = parseInt(body.slice(o, e).toString("latin1"), 16); if (!n) { return { status, body: Buffer.concat(out) }; }
          if (e + 2 + n > body.length && !final) return null;
          out.push(body.slice(e + 2, e + 2 + n)); o = e + 2 + n + 2;
        }
        return final || !out.length ? { status, body: Buffer.concat(out) } : null;
      }
      const cl = hv("content-length").map(Number).find((n) => Number.isFinite(n) && n >= 0);
      if (cl !== undefined) { if (body.length >= cl) return { status, body: body.slice(0, cl) }; if (!final) return null; }
      return final ? { status, body } : null;
    }
    sock.on("connect", () => sock.write(`GET ${u.pathname}${u.search} HTTP/1.0\r\nHost: ${u.host}\r\nConnection: close\r\n\r\n`));
    sock.on("data", (c) => { chunks.push(c); const r = parse(false); if (r) r.error ? finish(reject, r.error) : finish(resolve, r); });
    sock.on("end", () => { const r = parse(true); r ? (r.error ? finish(reject, r.error) : finish(resolve, r)) : finish(reject, new Error("balasan kosong")); });
    sock.on("error", (e) => { const r = chunks.length && parse(true); r && !r.error ? finish(resolve, r) : finish(reject, e); });
  });
}

function mount(app, { settingsStore, remoteTools, sessionActive, frontIdle }) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // Penghubung "auto": merek/model diambil dari hasil deteksi USB (cameraDetect). Kalau tidak ada kamera Canon/Nikon/Sony terdeteksi -> jalur digiCamControl
  // (supaya studio yang memakai digiCamControl tetap jalan). Pilihan manual (digicam/canon/nikon/sony) tidak terpengaruh sama sekali.
  const cameraDetect = require("./cameraDetect");
  const cfg = () => {
    const d = settingsStore.load().camera?.dslr ?? {};
    if (d.driver === "auto") {
      const p = cameraDetect.last()?.pick;
      return { host: String(d.host || DEFAULT_HOST).replace(/\/+$/, ""), camera: String(d.camera || ""), driver: p ? p.driver : "digicam", model: p ? p.model : "", zModel: p ? p.zModel : "", auto: true, autoNone: !p };
    }
    return { host: String(d.host || DEFAULT_HOST).replace(/\/+$/, ""), camera: String(d.camera || ""), driver: ["canon", "nikon", "sony"].includes(d.driver) ? d.driver : "digicam", model: String(d.model || ""), zModel: String(d.zModel || "") };
  };
  const q = (s) => encodeURIComponent(s);

  // Profil eksposur terpisah Live vs Foto (hanya Canon/Nikon langsung): kirim ke kamera hanya properti yang berbeda dari yang terakhir diterapkan.
  // Gagal menerapkan tidak boleh menggagalkan live / jepret: cukup dicatat.
  // Satu jalur antrean: pergantian profil dari live view dan dari jepret tidak boleh berjalan bersamaan (balasan kamera bisa tertukar).
  let expQ = Promise.resolve();
  // Jadwal otomatis: kalau aktif & jam sekarang masuk satu periode (boleh melewati tengah malam), profil periode itu dipakai menggantikan profil dasar.
  function activePeriod() {
    const sch = settingsStore.load().camera?.exposureSchedule;
    if (!sch?.enabled || !Array.isArray(sch.periods)) return null;
    const d = new Date(), m = d.getHours() * 60 + d.getMinutes();
    const mins = (t) => { const [h, mm] = String(t).split(":").map(Number); return h * 60 + mm; };
    return sch.periods.find((p) => { const a = mins(p.from), z = mins(p.to); return a === z ? false : a < z ? m >= a && m < z : m >= a || m < z; }) || null;
  }
  function activeExposure() {
    const base = settingsStore.load().camera?.exposure;
    const p = activePeriod();
    return p ? { split: true, live: { ...(base?.live || {}), ...(p.live || {}) }, photo: { ...(base?.photo || {}), ...(p.photo || {}) } } : base;
  }
  function applyExposure(b, which) {
    const job = expQ.then(async () => {
      try {
        if (!b || !b.native) return;
        const ex = activeExposure();
        if (!ex?.split) { b.profile = ""; return; }
        const prof = ex[which] || {};
        b.expApplied = b.expApplied || {}; b.expErrors = b.expErrors || {};
        const c = cfg();
        for (const prop of ["tv", "av", "iso", "wb"]) {
          const v = prof[prop];
          if (v == null || v === "" || b.expApplied[prop] === String(v)) continue;
          if (b.expSkip?.has(prop)) continue; // kamera sudah menjawab 'tidak didukung' untuk setelan ini: jangan diulang tiap foto
          const r = await b.camSet(c.model, prop, String(v), { quiet: true });
          if (r.ok) { b.expApplied[prop] = String(v); delete b.expErrors[`${which}.${prop}`]; }
          else {
            b.expErrors[`${which}.${prop}`] = r.error || "ditolak kamera"; log(`profil ${which}: ${prop} ditolak:`, r.error);
            if (/NotSupported|tidak mengizinkan pengaturan ini lewat USB/i.test(r.error || "")) { (b.expSkip = b.expSkip || new Set()).add(prop); log(`profil: ${prop} tidak didukung kamera ini, dilewati sampai kamera tersambung ulang`); }
          }
        }
        b.profile = which; // profil yang sedang aktif di kamera
      } catch (e) { log(`profil ${which} gagal:`, e.message); }
    });
    expQ = job.catch(() => {});
    return job;
  }

  // Alamat bisa 127.0.0.1 (IPv4) atau localhost / [::1] (IPv6) tergantung digiCamControl -> coba semuanya, ingat yang berhasil
  let goodHost = "";
  function hostCandidates() {
    const h = cfg().host;
    const m = h.match(/^(https?:\/\/)([^:/]+|\[[^\]]+\])(:\d+)?$/);
    const list = [h];
    if (m) for (const alt of ["127.0.0.1", "localhost", "[::1]"]) { const u = `${m[1]}${alt}${m[3] || ""}`; if (!list.includes(u)) list.push(u); }
    return goodHost && list.includes(goodHost) ? [goodHost, ...list.filter((x) => x !== goodHost)] : list;
  }

  // digiCamControl memakai HttpListener yang hanya menerima Host yang cocok dengan alamat yang didaftarkannya
  // (biasanya "localhost"); permintaan ke 127.0.0.1 bisa ditolak (HTTP 400). Jadi coba beberapa bentuk alamat
  // dan ingat yang berhasil.
  let goodBase = null, goodFor = "";
  function bases() {
    const h = cfg().host;
    const list = [h, h.replace(/\/\/127\.0\.0\.1/, "//localhost"), h.replace(/\/\/localhost/, "//127.0.0.1"), h.replace(/\/\/(127\.0\.0\.1|localhost)/, "//[::1]")];
    const uniq = [...new Set(list)];
    if (goodBase && goodFor === h) return [goodBase, ...uniq.filter((x) => x !== goodBase)];
    return uniq;
  }
  async function dcc(path, { timeout = 4000, binary = false } = {}) {
    let firstErr = null;
    for (const base of bases()) {
      try {
        const res = await httpGet(`${base}${path}`, timeout);
        if (res.status < 200 || res.status >= 300) throw new Error(`digiCamControl membalas ${res.status}`);
        goodBase = base; goodFor = cfg().host;
        return binary ? res.body : res.body.toString("utf8").trim();
      } catch (err) {
        firstErr = firstErr || err;
        if (err.name === "AbortError" && goodBase === base) break; // server ada tapi lambat: jangan berputar ke alamat lain
      }
    }
    throw firstErr || new Error("digiCamControl tidak menjawab");
  }

  // Daftar kamera: format balasan digiCamControl bisa beda antar versi -> parse longgar (baris / koma / JSON).
  function parseCameras(raw) {
    if (!raw) return [];
    try {
      const j = JSON.parse(raw);
      const arr = Array.isArray(j) ? j : j.cameras ?? j.devices ?? [];
      return arr.map((x) => (typeof x === "string" ? x : x.name ?? x.Name ?? x.deviceName ?? x.DeviceName ?? "")).map((x) => String(x).trim()).filter(Boolean);
    } catch { /* bukan JSON */ }
    return raw.split(/\r?\n|,|;/).map((x) => x.replace(/^[\s\-*\d.)]+/, "").trim()).filter((x) => x && !/^(ok|error|-)$/i.test(x) && !/^<.*>$/.test(x));
  }

  // "digiCamControl Virtual Webcam" / perangkat DirectShow software (@device:sw:...) BUKAN kamera fisik — jangan dihitung sebagai kamera
  const isVirtual = (n) => /@device:sw|virtual\s*webcam|digicamcontrol\s*virtual/i.test(n);

  // Untuk halaman Pengaturan: hasil percobaan tiap bentuk alamat (membantu mencari kenapa tidak terhubung)
  async function probeAll() {
    const out = [];
    for (const base of bases()) {
      try {
        const r = await httpGet(`${base}/?slc=get&param1=lastcaptured&param2=`, 2500);
        out.push(`${base} -> HTTP ${r.status}`);
      } catch (e) { out.push(`${base} -> ${e.name === "AbortError" ? "timeout" : (e.code || e.message)}`); }
    }
    return out;
  }

  // ---- Deteksi otomatis kamera (USB) ----
  const dslrMode = () => (settingsStore.load().camera?.mode ?? "webcam") === "dslr";
  let appliedKey = null;
  async function autoTick() {
    try {
      if (settingsStore.load().camera?.dslr?.driver !== "auto" || !dslrMode()) { appliedKey = null; return; }
      if (sessionActive?.()) return; // jangan ganti kamera di tengah sesi tamu
      const r = await cameraDetect.detect({ maxAgeMs: appliedKey ? 30000 : 5000 });
      const key = r.pick ? `${r.pick.driver}/${r.pick.model}/${r.pick.zModel}` : "";
      if (key !== appliedKey) {
        console.log(`[kamera] deteksi otomatis: ${r.pick ? r.pick.name + " -> " + key : "tidak ada kamera (" + (r.note || "") + ")"}`);
        if (appliedKey !== null) sdkBridge.stopAll(); // kamera berganti / dicabut: program perantara lama dilepas, yang baru dijalankan saat dipakai
        appliedKey = key;
      }
    } catch (e) { console.log("[kamera] deteksi otomatis gagal:", e.message); }
  }
  setTimeout(autoTick, 1500).unref?.();
  setInterval(autoTick, 6000).unref?.();
  app.get("/api/camera/detect", async (req, res) => {
    const r = await cameraDetect.detect({ force: true });
    appliedKey = null; // biar tick berikut menerapkan hasil terbaru
    const c = cfg();
    res.json({ ...r, auto: c.auto === true, using: { driver: c.driver, model: c.model, zModel: c.zModel } });
  });

  app.get("/api/camera/dslr/status", async (req, res) => {
    const c = cfg();
    if (c.driver !== "digicam") {
      const b = sdkBridge.get(c.driver, c.model);
      try { await b.ensure(c.model, c.zModel, 4000); } catch (e) { return res.json({ online: !!sdkBridge.findDir(c.driver, c.model), driver: c.driver, cameras: [], sdkError: e.message, sdk: b.status() }); }
      return res.json({ online: true, driver: c.driver, auto: c.auto ? { name: cameraDetect.last()?.pick?.name || null, model: c.model } : undefined, cameras: b.camera ? [b.camera] : ["(kamera)"], sdk: b.status(), fps: Date.now() - fpsT < 4000 ? fps : 0, stream: streamHealth() });
    }
    sdkBridge.stopAll(); // mode digiCamControl: pastikan program SDK tidak ikut memegang kamera
    try {
      let raw = "";
      for (const p of ["/?slc=list&param1=cameras&param2=", "/?slc=get&param1=cameras&param2="]) {
        try { raw = await dcc(p); if (raw && !/^error/i.test(raw)) break; } catch { /* coba perintah lain */ }
      }
      // server menjawab = online (walau daftar kosong)
      if (!raw) await dcc("/?slc=get&param1=lastcaptured&param2=");
      const all = parseCameras(raw);
      const cameras = all.filter((n) => !isVirtual(n));
      res.json({ online: true, host: goodHost || c.host, auto: c.auto ? { none: true, note: cameraDetect.last()?.note || null } : undefined, stream: streamHealth(), cameras, virtualOnly: all.length > 0 && cameras.length === 0, raw: raw.slice(0, 500) });
    } catch (err) {
      res.json({ online: false, host: c.host, cameras: [], tried: await probeAll(), error: err.name === "AbortError" ? "Tidak ada jawaban dari digiCamControl (timeout)." : `Tidak bisa terhubung ke ${c.host} (sudah dicoba 127.0.0.1, localhost, [::1]): ${err.cause?.code || err.message}` });
    }
  });

  // ---- Live view ----
  let lvOn = false, lvTry = 0;
  async function startLiveView() {
    if (Date.now() - lvTry < 2500) return;
    lvTry = Date.now();
    const c = cfg();
    if (c.camera) await dcc(`/?slc=set&param1=camera&param2=${q(c.camera)}`).catch(() => {});
    await dcc("/?CMD=LiveViewWnd_Show").catch(() => {});
  }
  app.get("/api/camera/dslr/liveview.jpg", async (req, res) => {
    const c0 = cfg();
    if (c0.driver !== "digicam") {
      try { const buf = await sdkBridge.get(c0.driver, c0.model).liveFrame(c0.model, c0.zModel); return res.set({ "Content-Type": "image/jpeg", "Cache-Control": "no-store" }).send(buf); }
      catch (err) { return res.status(503).json({ error: err.message }); }
    }
    try {
      if (!lvOn) { await startLiveView(); lvOn = true; }
      const buf = await dcc("/liveview.jpg", { binary: true, timeout: 3000 });
      if (buf.length < 500 || buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error("live view belum siap");
      res.set({ "Content-Type": "image/jpeg", "Cache-Control": "no-store" }).send(buf);
    } catch (err) {
      lvOn = false; // coba nyalakan lagi di permintaan berikutnya
      res.status(503).json({ error: err.message });
    }
  });
  // Aliran video MJPEG: satu koneksi panjang, frame didorong secepat kamera menghasilkannya (jauh lebih mulus daripada
  // meminta gambar satu per satu). Browser/Electron menampilkannya langsung lewat <img src=...>.
  //  - 1 tulisan per frame (header+gambar+penutup digabung) -> tidak ada frame setengah terkirim
  //  - maks ~30 frame/detik: lebih dari itu hanya membuang CPU browser untuk menguraikan JPEG yang tak sempat tampil
  //  - klien lambat: frame dilewati (tampilan tetap "live"), tidak menumpuk
  //  - pemantau macet: kalau tidak ada frame baru beberapa detik padahal tidak sedang jepret, live view kamera dihidupkan ulang
  let fps = 0, fpsN = 0, fpsT = Date.now(); // frame/detik yang benar-benar dikirim ke layar (untuk diagnosa)
  const MIN_GAP_MS = 1000 / 30;
  const STALL_MS = 3500;
  let clients = 0, lastPutAt = 0, capturing = 0, captureEndedAt = 0, lastRecover = 0, recoveries = 0;
  // Hemat kamera (lihat lvGuard.js): restart otomatis dibatasi, live view mati sendiri saat menganggur, dan "dipanaskan" sebelum layar foto.
  // Dulu pemantau menghidupkan ulang tiap 3,5 dtk TANPA BATAS (log 26-27 Nov: ribuan kali) dan tiap layar yang membuka aliran
  // menjalankan pemantau sendiri -> STOP/START ganda. Tiap start/stop live view di Canon menggerakkan cermin ("cekrek").
  const lvCfg = () => settingsStore.load().camera?.liveView ?? {};
  const guard = createRestartGuard({ max: lvCfg().restartMax ?? 3 });
  let lastActivityAt = Date.now(), warmUntil = 0, lastWarmAt = 0, loopSeq = 0, gaveUpLogged = false;
  const loops = new Set(); // aliran yang sedang berjalan; hanya yang pertama (pemimpin) boleh menyalakan / menghidupkan ulang live view
  const touch = () => { lastActivityAt = Date.now(); };
  // Tidur: booth di layar Start tanpa tamu -> live view dimatikan walau ada aliran terbuka (lihat shouldSleepStream). Otomatis 'bangun' begitu layar bukan Start.
  let sleepingFlag = false, sleepStopAt = 0, wakeAt = 0;
  const isFrontIdle = () => { try { return !!(frontIdle && frontIdle()); } catch { return false; } };
  const isSleeping = () => {
    // Layar sudah bukan Start -> bangun SEKARANG (log CCM 7 Des: pemantau macet jalan 3 dtk sebelum timer idle sempat bangun -> 'macet 5877 dtk' + restart sia-sia)
    if (sleepingFlag && !isFrontIdle()) { sleepingFlag = false; wakeAt = Date.now(); log("live view bangun (layar booth bukan Start lagi)"); }
    return sleepingFlag;
  };
  const streamHealth = () => ({ clients, frameAgeMs: lastPutAt ? Date.now() - lastPutAt : null, recoveries, gaveUp: guard.state().gaveUp, capturing: capturing > 0, stalled: clients > 0 && capturing === 0 && !isSleeping() && (!lastPutAt || Date.now() - lastPutAt > 6000) });
  const TAIL = Buffer.from("\r\n");
  const streamConns = new Map(); // id -> { res, gone }: batas aliran serentak (browser hanya ~6 koneksi per alamat; aliran nyangkut membuat permintaan lain antre)
  const MAX_STREAMS = 4;
  app.get("/api/camera/dslr/stream", async (req, res) => {
    const c = cfg();
    let alive = true;
    const myId = ++loopSeq;
    const gone = () => { streamConns.delete(myId); if (alive) { alive = false; clients = Math.max(0, clients - 1); loops.delete(myId); touch(); } };
    clients++; loops.add(myId); touch();
    streamConns.set(myId, { res, gone });
    while (streamConns.size > MAX_STREAMS) { const [oid, o] = streamConns.entries().next().value; streamConns.delete(oid); log(`aliran live view terlalu banyak (>${MAX_STREAMS}): aliran paling lama ditutup`); try { o.res.destroy(); } catch { /* sudah mati */ } o.gone(); }
    guard.configure({ max: lvCfg().restartMax ?? 3 });
    req.on("close", gone);
    res.on("close", gone); // log CCM 7 Des: 'N aliran terbuka' naik 1 tiap sesi (1..5) -> aliran yang sudah ditinggal browser tidak terhitung putus. Dengarkan juga res/socket.
    res.on("error", gone);
    req.socket?.on("close", gone);
    let b = null;
    try { if (c.driver !== "digicam") { b = sdkBridge.get(c.driver, c.model); await b.ensure(c.model, c.zModel); } }
    catch (err) { gone(); return res.status(503).json({ error: err.message }); }
    res.writeHead(200, { "Content-Type": "multipart/x-mixed-replace; boundary=popsnapframe", "Cache-Control": "no-store", Connection: "keep-alive" });
    try { res.socket?.setNoDelay(true); } catch { /* abaikan */ }
    const startedAt = Date.now();
    guard.retry(); // layar baru: boleh mencoba lagi hanya kalau sudah menyerah cukup lama (cegah loop lewat layar yang buka-ulang aliran)
    let startsNoFrame = 0, wasConn = true; // START yang sudah dikirim tanpa frame; status tersambung sebelumnya
    // Status "live view menyala" bisa basi (kamera sempat dimatikan layar lain / setelah Setelan Kamera): paksa kirim START
    if (b && Date.now() - (b.lastFrameAt || 0) > 2000) b.lvOn = false;
    // Frame HITAM padahal frame terus datang (kamera kembali ke mode tanpa live view / eksposur gelap setelah jepret): JPEG hitam sangat kecil.
    // Pemantau "macet" di bawah tidak menangkapnya karena frame tetap masuk. Kecil terus > BLACK_MS -> hidupkan ulang live view.
    // Setelah 3 kali berturut-turut tanpa hasil (ruangan memang gelap) berhenti mencoba 30 detik supaya tidak berkedip terus.
    const BLACK_ABS = 4000, BLACK_MS = 4500;
    let sizeMax = 0, smallSince = 0, blackRuns = 0, blackPause = 0;
    const isSmall = (n) => n < BLACK_ABS || (sizeMax > 15000 && n < 8000 && n < sizeMax * 0.25);
    let lastSent = 0;
    const put = (buf) => {
      const now = Date.now();
      if (now - lastSent < MIN_GAP_MS - 2) return;        // batas ~30 fps
      if (res.writableNeedDrain) return;                    // klien lambat: lewati frame ini
      lastSent = now; lastPutAt = now;
      fpsN++; if (now - fpsT >= 1000) { fps = Math.round((fpsN * 1000) / (now - fpsT) * 10) / 10; fpsN = 0; fpsT = now; }
      res.write(Buffer.concat([Buffer.from(`--popsnapframe\r\nContent-Type: image/jpeg\r\nContent-Length: ${buf.length}\r\n\r\n`), buf, TAIL]));
    };
    let lastStart = 0, lastProfile = 0, viewBump = 0; // viewBump: kapan terakhir kali booth sendiri sibuk mengatur kamera / menyalakan live view (bukan kamera macet)
    while (alive) {
      if (res.destroyed || res.writableEnded || req.socket?.destroyed) { gone(); break; } // sambungan sudah mati tapi event close terlewat
      try {
        const now = Date.now();
        if (b) {
          // Nikon / Canon: setelah jepret, program perantara menyalakan live view sendiri. Mengganti ISO / mengirim LIVEVIEW_START tepat saat itu membuat kamera 'DeviceBusy' dan live view mati berulang-ulang (macet di tengah sesi). Tunggu live view jalan lagi (maks 2,5 dtk) dulu.
          const nikonSettle = !!b.native && capturing === 0 && captureEndedAt > 0; // Nikon & Canon: keduanya menyalakan live view sendiri setelah jepret
          if (nikonSettle && !b.lvOn && !isSleeping() && (b.lastFrameAt || 0) > Math.max(captureEndedAt, sleepStopAt)) b.lvOn = true; // frame LAMA sebelum tidur bukan tanda live view menyala (dulu: setelah bangun lvOn dianggap menyala -> tak ada START, baru pulih lewat 'macet')
          const settling = nikonSettle && !b.lvOn && now - captureEndedAt < 2500;
          // Jadwal: ganti periode (mis. masuk jam malam) -> terapkan setelan baru di sela sesi, tidak pernah saat jepret
          const sk = activePeriod()?.id || "";
          if (b.schedKey === undefined) b.schedKey = sk;
          else if (sk !== b.schedKey && capturing === 0 && !settling && b.lvOn) { b.schedKey = sk; log("jadwal kamera: periode", sk || "(dasar)"); await applyExposure(b, b.profile || "live"); viewBump = Date.now(); if (!alive) break; }
          if (b.profile === "photo" && capturing === 0 && !settling && now - lastProfile > 1500) { lastProfile = now; await applyExposure(b, "live"); viewBump = Date.now(); if (!alive) break; }
          const lead = loops.values().next().value === myId;     // hanya pemimpin yang menyentuh kamera
          const conn = b.connected !== false;                    // kamera hilang (NO_CAMERA / dicabut): jangan menyalakan live view terus
          if (conn && !wasConn) guard.ok();                      // baru tersambung kembali: mulai bersih
          wasConn = conn;
          if (!b.lvOn && lead && conn && now - lastStart > 2000 && capturing === 0 && !settling && !isSleeping()) {
            // START pertama gratis (mulai sesi / panaskan); START berikutnya tanpa ada frame sama saja dengan restart -> kena batas
            const fresh = startsNoFrame === 0 && guard.state().fails === 0; // belum pernah gagal sejak frame terakhir (layar yang buka-ulang aliran bukan START "baru")
            if (fresh || guard.allow(now)) {
              if (!fresh) { const r = guard.attempt(now); log(`live view belum ada frame -> nyalakan lagi (percobaan ${r.fails}/${guard.state().max})`); }
              lastStart = now; await applyExposure(b, "live"); if (!alive) break; b.send("LIVEVIEW_START"); startsNoFrame++; viewBump = Date.now();
            }
          }
          const f = b.readFrameIfNew();
          if (f) {
            guard.ok(); startsNoFrame = 0; gaveUpLogged = false;     // ada gambar: kamera sehat
            put(f);
            if (!isSmall(f.length)) { sizeMax = Math.max(sizeMax * 0.995, f.length); smallSince = 0; blackRuns = 0; }
            else if (!smallSince) smallSince = Date.now();
          }
          if (capturing > 0) smallSince = 0;
          // WAJIB selalu ada await bila tidak ada frame baru. (Bug: saat jepret, `capturing > 0` melewati semua await -> loop sinkron tanpa henti
          // memblokir seluruh backend, jepretan tidak pernah selesai dan layar "macet" di foto/kilatan.)
          if (!f) { if (typeof b.waitFrame === "function") await b.waitFrame(100); else await wait(6); }
          else await wait(0);
          // Pemantau macet (mis. Nikon menolak live view lagi setelah jepret, atau kabel/driver tersendat sesaat)
          // Waktu pengaturan profil (ISO / shutter / aperture, tiap properti bisa 0,5-1 dtk) dan LIVEVIEW_START tidak dihitung sebagai 'macet': dulu pemantau menghitungnya dan menyalakan ulang live view berulang-ulang (sampai 10x), layar tampak beku
          isSleeping(); // bangun lebih dulu (mengisi wakeAt) SEBELUM waktu referensi 'macet' dihitung
          const ref = Math.max(b.lastFrameAt || 0, startedAt, captureEndedAt, lastRecover, viewBump, wakeAt);
          const stallMs = ref === viewBump || ref === wakeAt || (ref === captureEndedAt && b.native) ? STALL_MS + 3000 : STALL_MS; // baru saja LIVEVIEW_START: Canon butuh beberapa detik untuk mengirim frame pertama
          if (capturing === 0 && lead && conn && !isSleeping() && Date.now() - ref > stallMs && Date.now() - lastRecover > STALL_MS) {
            if (guard.allow()) {
              lastRecover = Date.now(); recoveries++;
              const r = guard.attempt();
              log(`live view macet ${Math.round((Date.now() - ref) / 100) / 10} dtk tanpa frame -> hidupkan ulang (#${recoveries}, percobaan ${r.fails}/${guard.state().max}${r.gaveUp ? ", batas tercapai" : r.waitMs ? ", berikutnya paling cepat " + Math.round(r.waitMs / 1000) + " dtk lagi" : ""})`);
              b.send("LIVEVIEW_STOP"); await wait(500); if (!alive) break; b.send("LIVEVIEW_START");
            } else if (!gaveUpLogged && guard.state().gaveUp) {
              gaveUpLogged = true; // satu baris saja; kamera dibiarkan tenang sampai ada frame / kamera tersambung ulang / layar baru setelah jeda
              log("live view: berhenti menghidupkan ulang (batas restart tercapai). Cek kabel USB / baterai / kamera tidur. Kamera tidak diganggu lagi sampai pulih.");
            }
          }
          if (smallSince && capturing === 0 && lead && conn && !isSleeping() && Date.now() - smallSince > BLACK_MS && Date.now() > blackPause) {
            blackRuns++; recoveries++;
            log(`live view hitam ${Math.round((Date.now() - smallSince) / 100) / 10} dtk (frame ${b.frame ? b.frame.length : "?"} byte) -> hidupkan ulang (#${recoveries}, percobaan ${blackRuns}/3)`);
            smallSince = Date.now();
            if (blackRuns >= 3) { blackPause = Date.now() + 30000; blackRuns = 0; }
            b.send("LIVEVIEW_STOP"); await wait(500); if (!alive) break; b.send("LIVEVIEW_START");
          }
        } else if (isSleeping()) {
          await wait(300); // booth di layar Start tanpa tamu: jangan menyalakan live view (bangun otomatis saat layar pindah)
        } else {
          if (!lvOn) { await startLiveView(); lvOn = true; }
          const f = await dcc("/liveview.jpg", { binary: true, timeout: 3000 });
          if (f.length > 500 && f[0] === 0xff && f[1] === 0xd8) put(f);
          await wait(15);
        }
      } catch { lvOn = false; await wait(500); }
    }
    res.end();
  });

  app.post("/api/camera/dslr/liveview/stop", async (req, res) => {
    const c0 = cfg();
    // Antar sesi live view tidak langsung dimatikan: layar berikutnya biasanya membukanya lagi dalam hitungan detik, dan siklus
    // mati-hidup kamera (terutama Nikon / Canon setelah jepret) adalah penyebab layar hitam. ?keep=<detik> (maks 10 menit) = lama menunggu;
    // kalau tidak ada aliran baru sampai waktunya, baru dimatikan (kamera tidak terus menyala).
    const holdMs = Math.max(1500, Math.min(600, Number(req.query.keep) || 0) * 1000);
    // Mati otomatis saat menganggur diatur Admin (Kamera > Live view): "stop" dari layar hanya mencatat aktivitas, pemantau menganggur
    // (di bawah) yang mematikan setelah jeda yang diatur. 0 = fitur mati -> cara lama (tunda sesuai ?keep).
    if ((lvCfg().idleOffSeconds ?? 30) > 0) { touch(); return res.json({ ok: true, idleOff: lvCfg().idleOffSeconds ?? 30 }); }
    if (c0.driver === "digicam") {
      // Sama seperti jalur SDK: "stop" dari Pengaturan Kamera bisa tiba SESUDAH layar booth membuka live view -> layar hitam.
      // Tunda; matikan hanya bila tak ada aliran yang dipakai dan tidak sedang jepret.
      setTimeout(() => { if (clients === 0 && capturing === 0) { lvOn = false; dcc("/?CMD=LiveViewWnd_Hide").catch(() => {}); } }, holdMs);
      return res.json({ ok: true });
    }
    lvOn = false;
    if (c0.driver !== "digicam") {
      // Keluar dari Setelan Kamera / layar sesi mengirim "stop" yang bisa tiba SESUDAH layar lain membuka live view -> kamera
      // dimatikan dan layar hitam. Tunda sebentar; jalankan hanya bila tak ada aliran lain yang sedang dipakai dan tidak sedang jepret.
      const b0 = sdkBridge.get(c0.driver, c0.model);
      setTimeout(() => { if (clients === 0 && capturing === 0) b0.send("LIVEVIEW_STOP"); }, holdMs);
      return res.json({ ok: true });
    }
    await dcc("/?CMD=LiveViewWnd_Hide").catch(() => {});
    res.json({ ok: true });
  });

  // Panaskan live view: dipanggil layar booth beberapa detik SEBELUM layar foto (mis. saat tamu di layar bayar), supaya kamera sudah
  // menyala dan gambarnya langsung tampil begitu sesi mulai. Tidak membuka aliran; live view ditahan menyala selama `warmSeconds`.
  app.post("/api/camera/dslr/liveview/warm", async (req, res) => {
    const lv = lvCfg(), c0 = cfg();
    if (lv.warmup === false || lv.enabled === false) return res.json({ ok: true, skipped: "mati" });
    if (c0.driver === "digicam" || (settingsStore.load().camera?.liveSource ?? "camera") === "webcam") return res.json({ ok: true, skipped: "tidak perlu" });
    const now = Date.now();
    if (now - lastWarmAt < 2000) return res.json({ ok: true, skipped: "baru saja" }); // layar yang memanggil beruntun tidak menyentuh kamera berulang
    lastWarmAt = now; touch(); if (sleepingFlag) wakeAt = now; sleepingFlag = false; warmUntil = now + (lv.warmSeconds ?? 240) * 1000;
    try {
      const b = sdkBridge.get(c0.driver, c0.model);
      await b.ensure(c0.model, c0.zModel);
      guard.configure({ max: lv.restartMax ?? 3 }); guard.retry();
      if (!b.lvOn && capturing === 0 && clients === 0 && guard.state().fails === 0) { await applyExposure(b, "live"); b.send("LIVEVIEW_START"); log("live view dipanaskan sebelum sesi"); }
      res.json({ ok: true });
    } catch (err) { res.json({ ok: false, error: err.message }); }
  });

  // Pemantau menganggur: live view dimatikan kalau tidak ada layar yang menonton, tidak sedang jepret, tidak sedang dipanaskan,
  // dan sudah lewat `idleOffSeconds` sejak aktivitas terakhir. Menyala lagi otomatis saat sesi foto dimulai (atau saat dipanaskan).
  const idleTimer = setInterval(() => {
    try {
      const lv = lvCfg(), c0 = cfg();
      const st = { now: Date.now(), idleOffSeconds: lv.idleOffSeconds ?? 30, clients, capturing, warmUntil, lastActivityAt };
      const dig = c0.driver === "digicam";
      const b = dig ? null : sdkBridge.get(c0.driver, c0.model);
      const fi = isFrontIdle();
      const lvNow = dig ? lvOn : !!(b.proc && b.lvOn);
      const stopLV = () => { if (dig) { lvOn = false; dcc("/?CMD=LiveViewWnd_Hide").catch(() => {}); } else b.send("LIVEVIEW_STOP"); };
      if (sleepingFlag && !fi) { sleepingFlag = false; wakeAt = Date.now(); log("live view bangun (layar booth bukan Start lagi)"); }
      else if (!sleepingFlag && shouldSleepStream({ ...st, frontIdle: fi })) {
        sleepingFlag = true; log(`live view ditidurkan (booth di layar Start, tanpa tamu${clients ? `, ${clients} aliran terbuka tidak menahan lagi` : ""})`);
        sleepStopAt = Date.now(); if (lvNow) stopLV();
      } else if (sleepingFlag && lvNow && (dig || (b.lastFrameAt || 0) > sleepStopAt)) { sleepStopAt = Date.now(); stopLV(); } // ada frame BARU setelah STOP (menyala sendiri, mis. setelah sambung ulang): tidurkan lagi. Cukup sekali per kejadian, bukan tiap 3 dtk
      if (dig) {
        if (!sleepingFlag && shouldIdleOff({ ...st, lvOn })) { lvOn = false; log("live view dimatikan (booth menganggur)"); dcc("/?CMD=LiveViewWnd_Hide").catch(() => {}); }
        return;
      }
      if (b.proc && !sleepingFlag && shouldIdleOff({ ...st, lvOn: !!b.lvOn })) { log("live view dimatikan (booth menganggur), menyala lagi saat sesi mulai"); b.send("LIVEVIEW_STOP"); }
    } catch { /* abaikan */ }
  }, 3000);
  idleTimer.unref?.();

  // ---- Jepret (satu per satu) ----
  const log = (...a) => console.log("[dslr]", ...a);
  const lastCaptured = () => dcc("/?slc=get&param1=lastcaptured&param2=").catch(() => "");

  // Satu kali percobaan jepret: perintah capture -> tunggu nama file baru -> unduh JPEG
  async function shoot(waitMs) {
    const c = cfg();
    const before = await lastCaptured();
    // sama seperti tombol Capture di halaman web digiCamControl; kalau nama kamera diisi di pengaturan, pakai perintah per-kamera
    const cmd = c.camera ? `/?slc=capture&camera=${q(c.camera)}&param1=&param2=` : "/?CMD=Capture";
    const ans = await dcc(cmd, { timeout: 15000 });
    log("capture ->", JSON.stringify(ans).slice(0, 120), "| sebelumnya:", before);
    if (/^error/i.test(ans)) throw new Error(ans);
    const t0 = Date.now();
    let name = "";
    while (Date.now() - t0 < waitMs) {
      await wait(400);
      const now = await lastCaptured();
      if (now && now !== "-" && now !== before && !/^error/i.test(now)) { name = now; break; }
    }
    if (!name) throw new Error("Foto tidak muncul dari kamera (timeout). Cek kamera menyala, mode M/foto, dan fokus berhasil.");
    log("file baru:", name);
    if (!/\.(jpe?g)$/i.test(name)) throw new Error(`Kamera menyimpan ${name} — atur kualitas foto ke JPEG (bukan RAW saja).`);
    for (let i = 0; i < 8; i++) {
      try { const b = await dcc(`/image/${q(name)}`, { binary: true, timeout: 15000 }); if (b.length > 1000) return b; } catch (e) { log("unduh gagal:", e.message); }
      await wait(500);
    }
    throw new Error("Gagal mengambil file foto dari digiCamControl.");
  }

  // Setelan kamera (menu Tools > Setelan Kamera): baca / ubah ISO, shutter, aperture, white balance lewat program perantara Canon/Nikon
  const nativeFor = () => {
    const c = cfg();
    if (c.driver === "digicam") return { err: "Setelan kamera hanya untuk mode Canon / Nikon langsung (bukan digiCamControl)." };
    const b = sdkBridge.get(c.driver, c.model);
    if (!b.native) return { err: "Setelan kamera butuh program perantara popsnap_canon_bridge.exe / popsnap_nikon_bridge.exe terbaru (belum ada di backend\\sdk)." };
    return { b, c };
  };
  app.get("/api/camera/exposure", requirePerm("settings.manage"), async (req, res) => {
    const n = nativeFor(); if (n.err) return res.status(400).json({ error: n.err });
    try { const info = await n.b.camInfo(n.c.model); if (info?.error) return res.status(502).json({ error: info.error }); res.json({ ...info, profileErrors: n.b.expErrors || {} }); }
    catch (e) { res.status(502).json({ error: e.message }); }
  });
  app.post("/api/camera/exposure", requirePerm("settings.manage"), async (req, res) => {
    const n = nativeFor(); if (n.err) return res.status(400).json({ error: n.err });
    const { prop, value } = req.body || {};
    try {
      const r = await n.b.camSet(n.c.model, String(prop || ""), String(value ?? ""));
      if (r.ok && n.b.expApplied) delete n.b.expApplied[String(prop)];
      if (!r.ok) return res.status(502).json({ error: r.error || "Ditolak kamera", info: r.info || null });
      res.json({ ok: true, info: r.info });
    } catch (e) { res.status(502).json({ error: e.message }); }
  });

  // Alat Remote Booth: status kamera + baca/ubah ISO, shutter, aperture, WB (hanya Canon/Nikon langsung)
  if (remoteTools) {
    remoteTools("camera.status", () => { const c = cfg(); return { ok: true, message: "Kamera dibaca", data: { driver: c.driver, model: c.model || null, live: !!lvOn, capturing: capturing > 0 } }; });
    remoteTools("camera.exposure.get", async () => {
      const n = nativeFor(); if (n.err) return { ok: false, error: n.err };
      if (capturing > 0 || (sessionActive && sessionActive())) return { ok: false, error: "Ada sesi foto yang sedang berjalan; membaca kamera ditunda sampai sesi selesai." };
      const info = await n.b.camInfo(n.c.model); if (info?.error) return { ok: false, error: info.error };
      return { ok: true, message: "Setelan kamera dibaca", data: info };
    });
    remoteTools("camera.exposure.set", async (p) => {
      const n = nativeFor(); if (n.err) return { ok: false, error: n.err };
      // Mengganti ISO saat tamu berfoto membuat kamera 'DeviceBusy' / live view mati: tolak, dan jalankan lewat antrean yang sama dengan profil jadwal
      if (capturing > 0 || (sessionActive && sessionActive())) return { ok: false, error: "Ada sesi foto yang sedang berjalan. Ubah setelan kamera setelah sesi selesai (booth di layar awal)." };
      const job = expQ.then(() => n.b.camSet(n.c.model, p.prop, p.value));
      expQ = job.catch(() => {});
      const r = await job;
      if (r.ok && n.b.expApplied) delete n.b.expApplied[p.prop];
      return r.ok ? { ok: true, message: "Setelan kamera diubah", data: r.info || null } : { ok: false, error: r.error || "Ditolak kamera" };
    });
  }

  let busy = Promise.resolve();
  app.post("/api/camera/dslr/capture", (req, res) => {
    capturing++; touch(); if (sleepingFlag) wakeAt = Date.now(); sleepingFlag = false; const capT0 = Date.now(); log(`jepret: permintaan masuk (antrean ${capturing})`);
    // selama jepret live view memang berhenti: pemantau macet jangan ikut campur
    const job = busy.then(async () => {
      let buf;
      const c0 = cfg();
      if (c0.driver !== "digicam") {
        const bc = sdkBridge.get(c0.driver, c0.model);
        await Promise.race([applyExposure(bc, "photo"), wait(10000)]); // setelan kamera yang macet tidak boleh menahan jepret
        buf = await bc.capture(c0.model, c0.zModel);
        return `data:image/jpeg;base64,${buf.toString("base64")}`;
      }
      try {
        buf = await shoot(12000);
      } catch (err) {
        // Beberapa kamera (mis. Canon seri lama) menolak jepret saat jendela live view terbuka: tutup live view, coba sekali lagi
        log("percobaan 1 gagal:", err.message, "-> coba lagi tanpa live view");
        await dcc("/?CMD=LiveViewWnd_Hide").catch(() => {});
        await wait(1200);
        buf = await shoot(20000);
      }
      lvOn = false; // live view berhenti saat jepret -> nyalakan lagi otomatis
      return `data:image/jpeg;base64,${buf.toString("base64")}`;
    });
    busy = job.catch(() => {});
    job.finally(() => { capturing = Math.max(0, capturing - 1); captureEndedAt = Date.now(); touch(); }).catch(() => {});
    job.then((image) => { log(`jepret: selesai ${((Date.now() - capT0) / 1000).toFixed(1)} dtk`); res.json({ image }); }).catch((err) => { log(`jepret gagal setelah ${((Date.now() - capT0) / 1000).toFixed(1)} dtk:`, err.message); res.status(502).json({ error: err.message || "Gagal jepret." }); });
  });
}

module.exports = { mount };
