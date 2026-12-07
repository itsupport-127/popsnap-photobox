// Uji integrasi tidur live view (log Studio Vintage 5 Des: STOP dikirim tiap 3 dtk selama 9 menit karena penanda lvOn terus
// "menyala" lagi dari frame lama). Kamera palsu meniru Nikon: STOP -> berhenti kirim frame, lvOn=false.
//   node test/camera-sleep.js   (±12 dtk waktu nyata: pemantau idle berdetak tiap 3 dtk)
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert"), http = require("http");
process.env.POPSNAP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "camsl-"));

let T = 1_800_000_000_000;
const realNow = Date.now;
Date.now = () => T;

const sent = [];
let sendFrames = true;
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(20000, 7), Buffer.from([0xff, 0xd9])]);
const fake = {
  connected: true, lvOn: true, lastFrameAt: 0, native: true, camera: "Nikon D7100", error: "", frame: null, profile: "", expApplied: {},
  async ensure() {},
  send(c) {
    sent.push(c);
    if (c === "LIVEVIEW_STOP") { sendFrames = false; this.lvOn = false; this.frame = null; }
    if (c === "LIVEVIEW_START") { sendFrames = true; this.lvOn = true; }
  },
  readFrameIfNew() { if (!sendFrames) return null; this.lastFrameAt = T; this.lvOn = true; return JPEG; },
  waitFrame(ms) { T += ms; return new Promise((r) => setTimeout(r, 1)); },
  async camSet() { return { ok: true }; },
  async capture() { return JPEG; },
  status() { return { running: true, connected: this.connected, camera: this.camera, error: this.error, lines: [] }; },
  syncBoost() {}, proc: {},
};
const resolved = require.resolve("../sdkBridge");
require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { get: () => fake, findDir: () => true, stopAll() {} } };

const express = require("express");
const settingsStore = require("../settings");
settingsStore.update({ camera: { mode: "dslr", dslr: { driver: "nikon", model: "D7100" }, liveView: { restartMax: 3, idleOffSeconds: 30, warmup: true } } });
let frontIdle = false;
const app = express(); app.use(express.json());
require("../cameraBridge").mount(app, { settingsStore, remoteTools: () => {}, sessionActive: () => !frontIdle, frontIdle: () => frontIdle });
const srv = http.createServer(app);
const count = (c) => sent.filter((x) => x === c).length;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (p) => new Promise((res, rej) => { const q = http.request({ port: srv.address().port, path: p, method: "POST" }, (r) => { let b = ""; r.on("data", (d) => (b += d)); r.on("end", () => res(JSON.parse(b || "{}"))); }); q.on("error", rej); q.end(); });
const openStream = () => new Promise((res) => { const q = http.get({ port: srv.address().port, path: "/api/camera/dslr/stream" }, (r) => r.on("data", () => {})); q.on("error", () => {}); setTimeout(() => res(q), 150); });

(async () => {
  await new Promise((r) => srv.listen(0, r));

  // satu jepret dulu (seperti sesi sungguhan): jalur "Nikon menyalakan live view sendiri setelah jepret" ikut aktif
  const cap = await post("/api/camera/dslr/capture");
  assert.ok(cap.image, "jepret berhasil");
  const stream = await openStream(); // satu layar membuka aliran live view
  await sleep(200);
  assert.strictEqual(count("LIVEVIEW_STOP"), 0, "belum waktunya tidur");

  // 1) booth di layar Start, tanpa tamu, 2 menit (jam palsu) -> tidur: STOP SEKALI, walau aliran masih terbuka
  frontIdle = true;
  for (let i = 0; i < 125; i++) { T += 1_000; await sleep(8); } // 2 menit berlalu bertahap (frame terus mengalir, jadi bukan "macet")
  await sleep(3400); // sekali detak pemantau idle
  assert.strictEqual(count("LIVEVIEW_STOP"), 1, "tidur = tepat satu STOP (dapat " + count("LIVEVIEW_STOP") + ")");
  // 2) berdetak 3x lagi: tidak boleh STOP berulang, tidak boleh START sendiri
  const startsBefore = count("LIVEVIEW_START");
  await sleep(9500);
  assert.strictEqual(count("LIVEVIEW_STOP"), 1, "tidak ada STOP berulang tiap 3 dtk (dapat " + count("LIVEVIEW_STOP") + ")");
  assert.strictEqual(count("LIVEVIEW_START"), startsBefore, "aliran terbuka tidak boleh menyalakan lagi saat tidur");

  // 3) tamu mulai (layar bukan Start) -> bangun: live view dinyalakan lagi oleh aliran
  frontIdle = false;
  for (let i = 0; i < 80 && count("LIVEVIEW_START") === startsBefore; i++) await sleep(50);
  assert.ok(count("LIVEVIEW_START") > startsBefore, "bangun: live view menyala lagi saat sesi mulai");

  // 3b) bangun TIDAK boleh dianggap "macet" (log CCM 7 Des: macet 5877 dtk + STOP/START sia-sia tiap bangun)
  await sleep(600);
  assert.strictEqual(count("LIVEVIEW_STOP"), 1, "bangun tidak memicu restart 'macet' (STOP dapat " + count("LIVEVIEW_STOP") + ")");

  // 3c) aliran yang ditinggalkan browser harus terhitung putus (log CCM: 'N aliran terbuka' naik 1 tiap sesi)
  const clientsNow = async () => (await new Promise((res) => http.get({ port: srv.address().port, path: "/api/camera/dslr/status" }, (r) => { let b = ""; r.on("data", (d) => (b += d)); r.on("end", () => res(JSON.parse(b))); }))).stream.clients;
  const c0 = await clientsNow();
  const extra = [await openStream(), await openStream(), await openStream()];
  await sleep(300);
  assert.strictEqual(await clientsNow(), c0 + 3, "3 aliran baru terhitung");
  extra.forEach((x) => x.destroy());
  await sleep(1200);
  assert.strictEqual(await clientsNow(), c0, "aliran yang ditutup browser terhitung putus (dapat " + (await clientsNow()) + ", seharusnya " + c0 + ")");

  // 3d) aliran yang tak pernah ditutup browser: dibatasi maks 4 (yang paling lama ditutup server)
  const many = []; for (let i = 0; i < 7; i++) many.push(await openStream());
  await sleep(500);
  assert.ok((await clientsNow()) <= 4, "aliran serentak dibatasi (dapat " + (await clientsNow()) + ")");
  many.forEach((x) => x.destroy());
  stream.destroy(); Date.now = realNow;
  console.log("ok  camera-sleep: tidur sekali (bukan tiap 3 dtk), aliran terbuka tidak membangunkan, bangun saat sesi mulai");
  process.exit(0);
})().catch((e) => { Date.now = realNow; console.error(e); process.exit(1); });
