// Uji: deteksi otomatis kamera (klasifikasi nama/ID USB) + pengaturan driver "auto" tersimpan + endpoint /api/camera/detect.   node test/camera-detect.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert"), { spawn } = require("child_process");
const { classify } = require("../cameraDetect");
const M = ["D7100", "D5300", "D500", "Z_SERIES"];
const pk = (d) => classify(d, M).pick;
assert.deepStrictEqual(pk([{ name: "Nikon DSC D7100", id: "USB\\VID_04B0&PID_0428\\1" }]), { driver: "nikon", model: "D7100", zModel: "", name: "Nikon DSC D7100" });
assert.strictEqual(pk([{ name: "Canon EOS 1100D", id: "USB\\VID_04A9&PID_3198\\1" }]).driver, "canon");
assert.strictEqual(pk([{ name: "EOS 3000D", id: "USB\\VID_04A9&PID_32F1\\1" }]).driver, "canon", "Canon dikenali dari ID vendor walau nama tanpa 'Canon'");
const z = pk([{ name: "Nikon Z 6", id: "USB\\VID_04B0&PID_0443\\1" }]); assert.strictEqual(z.model, "Z_SERIES"); assert.strictEqual(z.zModel, "Z6");
assert.strictEqual(pk([{ name: "Nikon DSC D3500", id: "USB\\VID_04B0&PID_1\\1" }]), null, "model tanpa SDK terpasang -> tidak menebak");
assert(/SDK untuk model ini belum terpasang/.test(classify([{ name: "Nikon DSC D3500", id: "USB\\VID_04B0&PID_1\\1" }], M).note));
assert.strictEqual(pk([{ name: "", id: "USB\\VID_04B0&PID_9999\\1" }]), null, "Nikon tanpa nama model -> minta pilih manual");
assert.strictEqual(pk([{ name: "USB Mouse", id: "USB\\VID_046D&PID_C077\\1" }]), null);
assert(/Tidak ada kamera/.test(classify([], M).note));
// dua perangkat sama (antarmuka ganda): ambil yang modelnya terbaca
assert.strictEqual(pk([{ name: "Nikon", id: "USB\\VID_04B0&PID_0428\\A" }, { name: "Nikon DSC D5300", id: "USB\\VID_04B0&PID_0428&MI_00\\B" }]).model, "D5300");
// pengaturan + endpoint
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-cd-")); process.env.POPSNAP_DATA = DATA; process.env.OUTPUT_DIR = path.join(DATA, "o");
(async () => {
  const PORT = 5500 + Math.floor(Math.random() * 100), B = `http://127.0.0.1:${PORT}`;
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: String(PORT) }, stdio: "ignore" });
  const j = async (u, body, tok, method) => { const r = await fetch(B + u, { method: method || (body ? "POST" : "GET"), headers: { "Content-Type": "application/json", ...(tok ? { Authorization: "Bearer " + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); let b = null; try { b = await r.json(); } catch { /* */ } return { status: r.status, body: b }; };
  for (let i = 0; i < 60; i++) { try { await fetch(B + "/api/health"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  try {
    const tok = (await j("/api/auth/setup", { username: "admin", password: "Passw0rd!x1", storeName: "T" })).body.token;
    assert.strictEqual((await j("/api/settings", null, tok)).body.camera.dslr.driver, "auto", "bawaan baru = otomatis");
    await j("/api/settings", { camera: { dslr: { driver: "nikon", model: "D7100" } } }, tok, "PUT");
    let s = (await j("/api/settings", null, tok)).body.camera.dslr; assert.strictEqual(s.driver, "nikon"); assert.strictEqual(s.model, "D7100", "pilihan manual tetap tersimpan");
    await j("/api/settings", { camera: { dslr: { driver: "auto" } } }, tok, "PUT");
    s = (await j("/api/settings", null, tok)).body.camera.dslr; assert.strictEqual(s.driver, "auto"); assert.strictEqual(s.model, "D7100", "model manual tidak hilang saat pindah ke otomatis");
    const d = await j("/api/camera/detect"); assert.strictEqual(d.status, 200); assert(Array.isArray(d.body.devices) && "pick" in d.body, JSON.stringify(d.body));
    assert.strictEqual(d.body.auto, true);
    console.log("ok  camera-detect: klasifikasi USB, pengaturan auto/manual, endpoint /api/camera/detect (di Linux: tidak didukung, tidak error)");
    srv.kill(); process.exit(0);
  } catch (e) { console.error("GAGAL", e); srv.kill(); process.exit(1); }
})();
