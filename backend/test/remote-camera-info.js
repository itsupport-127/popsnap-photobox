// Info kamera untuk halaman Remote: merek/tipe terdeteksi, aman saat ada sesi, hasil gagal tidak menempel, tidak menahan heartbeat.
const assert = require("assert");
const os = require("os"), path = require("path"), fs = require("fs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rci-"));
process.env.POPSNAP_DATA = process.env.PAPYRUS_DATA = tmp;
process.env.OUTPUT_DIR = path.join(tmp, "out");

const settings = require("../settings");
const cd = require("../cameraDetect");
const agent = require("../remoteAgent");
let cfg = { camera: { mode: "webcam" } }, calls = 0, lastRes = null, detectImpl;
settings.load = () => cfg;
cd.last = () => lastRes;
cd.detect = (o) => { calls++; return detectImpl(o); };
const ok = (name, brand = "nikon") => ({ at: new Date().toISOString(), cameras: [{ brand, name }], pick: { driver: brand, name }, note: "Terdeteksi" });

(async () => {
  // 1. webcam: tidak menyentuh deteksi sama sekali
  let r = await agent._cameraInfo();
  assert.deepStrictEqual(r, { mode: "webcam", liveSource: "camera" }); assert.strictEqual(calls, 0);

  // 2. DSLR auto + kamera terdeteksi
  cfg = { camera: { mode: "dslr", dslr: { driver: "auto" }, liveSource: "webcam" } };
  detectImpl = async () => (lastRes = ok("Nikon DSC D7100"));
  r = await agent._cameraInfo();
  assert.strictEqual(r.brand, "nikon"); assert.strictEqual(r.name, "Nikon DSC D7100");
  assert.strictEqual(r.driverSetting, "auto"); assert.strictEqual(r.driverUsed, "nikon"); assert.strictEqual(r.liveSource, "webcam");
  assert.strictEqual(calls, 1);

  // 3. hasil bagus dipakai ulang (tidak menjalankan deteksi lagi)
  await agent._cameraInfo(); assert.strictEqual(calls, 1, "hasil segar harus dipakai ulang");

  // 4. hasil gagal tua >1 mnt dicoba lagi, hasil gagal segar tidak
  lastRes = { at: new Date(Date.now() - 90e3).toISOString(), cameras: [], pick: null, error: "x", note: "Deteksi gagal: x" };
  detectImpl = async () => (lastRes = ok("Canon EOS 1100D", "canon"));
  r = await agent._cameraInfo(); assert.strictEqual(calls, 2, "hasil gagal >1 mnt harus dicoba lagi"); assert.strictEqual(r.name, "Canon EOS 1100D");
  lastRes = { at: new Date(Date.now() - 10e3).toISOString(), cameras: [], pick: null, error: "x", note: "gagal" };
  await agent._cameraInfo(); assert.strictEqual(calls, 2, "hasil gagal segar tidak diulang tiap heartbeat");

  // 5. ada sesi tamu: TIDAK menjalankan deteksi (pakai hasil terakhir)
  const routes = {};
  agent.mount({ get: (p, h) => (routes["GET " + p] = h), post: (p, h) => (routes["POST " + p] = h), put() {}, delete() {}, use() {} }, () => (q, s, n) => n && n());
  const ui = (screen) => routes["POST /api/remote/ui-state"]({ body: { screen, shots: 0 } }, { json() {} });
  ui("CAPTURE");
  assert.strictEqual(agent.sessionActive(), true);
  lastRes = { at: new Date(Date.now() - 3600e3).toISOString(), cameras: [{ brand: "canon", name: "Canon EOS 1100D" }], pick: { driver: "canon", name: "Canon EOS 1100D" }, note: "" };
  const before = calls;
  r = await agent._cameraInfo();
  assert.strictEqual(calls, before, "saat sesi aktif deteksi tidak boleh jalan");
  assert.strictEqual(r.name, "Canon EOS 1100D");
  ui("WELCOME"); assert.strictEqual(agent.sessionActive(), false);

  // 6. deteksi menggantung: heartbeat tidak tertahan > ~3.5 dtk
  lastRes = null;
  detectImpl = () => new Promise(() => {});
  const t0 = Date.now(); r = await agent._cameraInfo(); const dt = Date.now() - t0;
  assert.ok(dt < 4500, "tidak boleh menunggu deteksi menggantung (" + dt + " ms)");
  assert.strictEqual(r.mode, "dslr");

  // 7. deteksi melempar error: tetap mengembalikan info dasar
  detectImpl = async () => { throw new Error("boom"); };
  r = await agent._cameraInfo(); assert.strictEqual(r.driverSetting, "auto");

  console.log("remote-camera-info: SEMUA LULUS");
  process.exit(0);
})().catch((e) => { console.error("GAGAL:", e.message); process.exit(1); });
