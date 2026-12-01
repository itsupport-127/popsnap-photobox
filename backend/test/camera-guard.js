// Uji integrasi: kamera Canon palsu yang TIDAK pernah mengirim frame (seperti log 26-27 Nov) -> pemantau live view
// hanya mencoba beberapa kali lalu berhenti, tidak ribuan kali. Juga: pulih saat frame datang, dipanaskan (warm), satu pemantau
// walau banyak layar, kamera hilang -> tidak diganggu.
//   node test/camera-guard.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert"), http = require("http");
process.env.POPSNAP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "camg-"));

// jam palsu: maju hanya saat pemantau menunggu frame (supaya 30 menit "berjalan" dalam hitungan detik)
let T = 1_800_000_000_000;
const realNow = Date.now;
Date.now = () => T;

const sent = [];
let sendFrames = false;
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(20000, 7), Buffer.from([0xff, 0xd9])]);
const fake = {
  connected: true, lvOn: false, lastFrameAt: 0, native: true, camera: "Canon EOS 1100D", error: "", frame: null,
  async ensure() { if (!this.connected) throw new Error("NO_CAMERA"); if (this.dropNext) { this.dropNext = false; this.connected = false; } }, // dropNext: kamera hilang tepat setelah aliran terbuka
  send(c) { sent.push(c); },
  readFrameIfNew() { if (!sendFrames) return null; this.lastFrameAt = T; this.lvOn = true; return JPEG; },
  waitFrame(ms) { T += ms; return new Promise((r) => setImmediate(r)); },
  status() { return { running: true, connected: this.connected, camera: this.camera, error: this.error, lines: [] }; },
  syncBoost() {}, proc: {},
};
const resolved = require.resolve("../sdkBridge");
require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { get: () => fake, findDir: () => true, stopAll() {} } };

const express = require("express");
const settingsStore = require("../settings");
settingsStore.update({ camera: { mode: "dslr", dslr: { driver: "canon" }, liveView: { restartMax: 3, idleOffSeconds: 30, warmup: true } } });
// pengaturan Admin: bawaan hemat kamera + batas wajar (angka di luar batas dipotong)
{
  const lv = settingsStore.load().camera.liveView;
  assert.strictEqual(lv.warmup, true); assert.strictEqual(lv.idleOffSeconds, 30); assert.strictEqual(lv.warmSeconds, 240); assert.strictEqual(lv.restartMax, 3);
  settingsStore.update({ camera: { liveView: { idleOffSeconds: 99999, warmSeconds: 1, restartMax: 99 } } });
  const c = settingsStore.load().camera.liveView;
  assert.strictEqual(c.idleOffSeconds, 3600); assert.strictEqual(c.warmSeconds, 10); assert.strictEqual(c.restartMax, 20);
  settingsStore.update({ camera: { liveView: { idleOffSeconds: 30, warmSeconds: 240, restartMax: 3 } } });
}
const app = express(); app.use(express.json());
require("../cameraBridge").mount(app, { settingsStore, remoteTools: () => {}, sessionActive: () => false });
const srv = http.createServer(app);
const count = (c) => sent.filter((x) => x === c).length;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (p) => new Promise((res, rej) => http.get({ port: srv.address().port, path: p }, (r) => { let b = ""; r.on("data", (d) => (b += d)); r.on("end", () => res(JSON.parse(b))); }).on("error", rej));
const post = (p) => new Promise((res, rej) => { const q = http.request({ port: srv.address().port, path: p, method: "POST" }, (r) => { let b = ""; r.on("data", (d) => (b += d)); r.on("end", () => res(JSON.parse(b))); }); q.on("error", rej); q.end(); });
// header baru terkirim saat frame pertama; kamera tanpa frame = tanpa respons, jadi cukup tunggu koneksi tersambung
const openStream = () => new Promise((res) => { const q = http.get({ port: srv.address().port, path: "/api/camera/dslr/stream" }, (r) => r.on("data", () => {})); q.on("error", () => {}); setTimeout(() => res(q), 80); });

(async () => {
  await new Promise((r) => srv.listen(0, r));

  // 1) Kamera ada tapi tidak mengirim frame: 30 menit "waktu palsu" dengan DUA layar membuka aliran
  const s1 = await openStream(), s2 = await openStream();
  // tunggu (waktu nyata) sampai pemantau menyerah; jam palsu terus berjalan di belakang
  for (let i = 0; i < 600 && !(await get("/api/camera/dslr/status")).stream.gaveUp; i++) await sleep(25);
  const h = (await get("/api/camera/dslr/status")).stream;
  assert.strictEqual(h.gaveUp, true, "harus menyerah dan melapor");
  // lalu biarkan 30 menit waktu-palsu lewat: tidak boleh ada perintah live view baru
  const t0 = T, s0 = count("LIVEVIEW_START"), p0 = count("LIVEVIEW_STOP");
  for (let i = 0; i < 400 && T - t0 < 30 * 60 * 1000; i++) await sleep(12);
  assert.ok(T - t0 >= 30 * 60 * 1000, "waktu palsu belum maju 30 menit");
  const starts = count("LIVEVIEW_START"), stops = count("LIVEVIEW_STOP");
  console.log(`   tanpa frame (2 layar): START=${starts} STOP=${stops}; 30 menit sesudah menyerah: tambahan START=${starts - s0} STOP=${stops - p0}`);
  assert.ok(starts <= 4, "START maks 1 awal + 3 percobaan, bukan ratusan (dapat " + starts + ")");
  assert.ok(stops <= 3, "STOP maks 3 (dapat " + stops + ")");
  assert.strictEqual(starts - s0, 0, "sesudah menyerah tidak ada START lagi");
  assert.strictEqual(stops - p0, 0, "sesudah menyerah tidak ada STOP lagi");

  // 2) Frame datang kembali -> pulih
  sendFrames = true;
  for (let i = 0; i < 100 && (await get("/api/camera/dslr/status")).stream.gaveUp; i++) await sleep(15);
  assert.strictEqual((await get("/api/camera/dslr/status")).stream.gaveUp, false, "ada frame -> pulih");
  s1.destroy(); s2.destroy(); sendFrames = false;
  await sleep(200); // biar loop aliran yang ditutup benar-benar berhenti sebelum skenario berikutnya

  // 3) Kamera hilang (NO_CAMERA) saat aliran berjalan: tidak ada START/STOP baru
  fake.lvOn = false; fake.lastFrameAt = 0;
  const before = sent.length;
  fake.dropNext = true;
  const s3 = await openStream();
  const t1 = T;
  for (let i = 0; i < 300 && T - t1 < 10 * 60 * 1000; i++) await sleep(12);
  const extra = sent.slice(before).filter((c) => c === "LIVEVIEW_START" || c === "LIVEVIEW_STOP").length;
  console.log(`   kamera hilang 10 menit: perintah live view tambahan=${extra}`);
  assert.strictEqual(extra, 0, "kamera hilang: tidak boleh menyalakan / mematikan live view (dapat " + extra + ")");
  s3.destroy(); await sleep(200); fake.connected = true;

  // 4) Dipanaskan sebelum layar foto: START sekali, tanpa aliran
  sent.length = 0; fake.lvOn = false; fake.lastFrameAt = 0;
  await sleep(50);
  T += 5000;
  const w = await post("/api/camera/dslr/liveview/warm");
  assert.strictEqual(w.ok, true);
  assert.strictEqual(count("LIVEVIEW_START"), 1, "warm menyalakan live view satu kali");
  const w2 = await post("/api/camera/dslr/liveview/warm");
  assert.ok(w2.skipped, "panggilan beruntun diabaikan");
  assert.strictEqual(count("LIVEVIEW_START"), 1);

  // 5) warmup dimatikan admin -> warm tidak menyentuh kamera
  settingsStore.update({ camera: { liveView: { warmup: false } } });
  sent.length = 0; T += 5000;
  const w3 = await post("/api/camera/dslr/liveview/warm");
  assert.strictEqual(w3.skipped, "mati");
  assert.strictEqual(sent.length, 0);

  // 6) stop dari layar dengan mati-otomatis aktif: hanya mencatat aktivitas (tidak langsung STOP)
  sent.length = 0;
  const st = await post("/api/camera/dslr/liveview/stop?keep=120");
  assert.strictEqual(st.idleOff, 30);
  await sleep(100);
  assert.strictEqual(count("LIVEVIEW_STOP"), 0);

  Date.now = realNow;
  console.log("ok  camera-guard: tanpa frame -> maks beberapa percobaan lalu menyerah (2 layar), pulih saat frame datang, kamera hilang tidak diganggu, warm sekali, warm bisa dimatikan, stop memakai mati-otomatis");
  process.exit(0);
})().catch((e) => { Date.now = realNow; console.error(e); process.exit(1); });
