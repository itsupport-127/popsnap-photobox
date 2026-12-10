// Uji salinan pengaman foto: tiap jepretan langsung ada di folder sesi (tangkapan/), tetap ada walau render/finish tidak pernah terjadi,
// dan dirapikan setelah foto mentah lengkap tersimpan.   node test/capture-backup.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert"), { spawn } = require("child_process");
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-cap-")); process.env.POPSNAP_DATA = DATA;
const PX = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";
(async () => {
  const PORT = 4900 + Math.floor(Math.random() * 90), B = `http://127.0.0.1:${PORT}`;
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: String(PORT), POPSNAP_DATA: DATA, OUTPUT_DIR: path.join(DATA, "out"), POPSNAP_LIBRARY: path.join(DATA, "lib") }, stdio: "ignore" });
  for (let i = 0; i < 60; i++) { try { await fetch(B + "/api/health"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  const done = (c) => { srv.kill(); process.exit(c); };
  const post = (p, b) => fetch(B + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const find = (name) => { const out = []; (function w(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) w(f); else if (e.name === name) out.push(f); } })(path.join(DATA, "out")); return out; };
  try {
    const sid = "sesi-uji-1";
    assert.strictEqual((await post("/api/session/capture-backup", { sessionId: sid, n: 1, photo: PX })).status, 200);
    assert.strictEqual((await post("/api/session/capture-backup", { sessionId: sid, n: 2, photo: PX })).status, 200);
    assert.strictEqual(find("foto-1.jpg").length, 1, "foto-1 langsung ada di folder sesi");
    assert.strictEqual(find("foto-2.jpg").length, 1);
    // data tidak valid / id berbahaya ditolak
    assert.strictEqual((await post("/api/session/capture-backup", { sessionId: "../x", n: 1, photo: PX })).status, 400);
    assert.strictEqual((await post("/api/session/capture-backup", { sessionId: sid, n: 1, photo: "bukan-gambar" })).status, 400);
    // render gagal / sesi tidak pernah finish -> foto tetap ada (tidak ada yang menghapus)
    assert.strictEqual(find("foto-1.jpg").length, 1);
    // alur normal: finish + foto mentah lengkap (done=true) -> salinan pengaman dirapikan, raw/ ada
    const fin = await post("/api/session/finish", { sessionId: sid, finalImage: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", shots: [] });
    assert.strictEqual(fin.status, 200);
    let r = await post("/api/session/shots", { sessionId: sid, key: fin.body.uploadKey, offset: 0, shots: [PX, PX], done: false });
    assert.strictEqual(find("foto-1.jpg").length, 1, "done=false: salinan pengaman TIDAK dihapus");
    r = await post("/api/session/shots", { sessionId: sid, key: fin.body.uploadKey, offset: 2, shots: [PX], done: true });
    assert.strictEqual(r.body.saved, 1);
    assert.strictEqual(find("foto-1.jpg").length, 0, "done=true: salinan pengaman dirapikan");
    assert.strictEqual(find("shot-1.jpg").length, 1); assert.strictEqual(find("shot-3.jpg").length, 1);
    console.log("ok  capture-backup: foto langsung tersimpan, aman bila finish tidak terjadi, dirapikan setelah raw lengkap");
    done(0);
  } catch (e) { console.error("GAGAL:", e.message); done(1); }
})();
