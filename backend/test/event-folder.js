// Uji: folder hasil per event (_EVENT/<Nama>/<tanggal>_<sesi>/) berupa hard link; arsip normal tidak berubah.   node test/event-folder.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert"), { spawn } = require("child_process");
const ef = require("../eventFolders");
assert.strictEqual(ef.safeName(" Wedding: \"Budi/Sari\"?. "), "Wedding- -Budi-Sari--");
assert.ok(!/[\\/:*?"<>|]/.test(ef.safeName('a/b\\c:d*e?f"g<h>i|j')) && ef.safeName("  ...  ") === "");
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-ef-")); process.env.POPSNAP_DATA = DATA;
const OUT = path.join(DATA, "output"); process.env.OUTPUT_DIR = OUT;
(async () => {
  const PORT = 5300 + Math.floor(Math.random() * 100), B = `http://127.0.0.1:${PORT}`;
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: String(PORT) }, stdio: "ignore" });
  const j = async (u, body, tok, method) => { const r = await fetch(B + u, { method: method || (body ? "POST" : "GET"), headers: { "Content-Type": "application/json", ...(tok ? { Authorization: "Bearer " + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); let b = null; try { b = await r.json(); } catch { /* */ } return { status: r.status, body: b }; };
  for (let i = 0; i < 60; i++) { try { await fetch(B + "/api/health"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  try {
    const tok = (await j("/api/auth/setup", { username: "admin", password: "Passw0rd!x1", storeName: "T" })).body.token;
    const ymd = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; })();
    // tanpa event berjalan: tidak ada folder _EVENT
    await j("/api/session/capture-backup", { sessionId: "S-A", n: 1, photo: "data:image/jpeg;base64,QUJD" });
    fs.writeFileSync(path.join(OUT, ymd, "S-A", "final.png"), "AAA");
    await new Promise((r) => setTimeout(r, 6500)); // jeda salinan lewat, baru event dimulai
    // event berjalan
    assert.strictEqual((await j("/api/events/start", { name: "Wedding: Budi/Sari" }, tok)).status, 200);
    await j("/api/session/capture-backup", { sessionId: "S-B", n: 1, photo: "data:image/jpeg;base64,QUJD" });
    const sd = path.join(OUT, ymd, "S-B"); fs.writeFileSync(path.join(sd, "final.png"), "BBB"); fs.mkdirSync(path.join(sd, "raw"), { recursive: true }); fs.writeFileSync(path.join(sd, "raw", "shot-1.jpg"), "RAW");
    await new Promise((r) => setTimeout(r, 6500));
    const evDir = path.join(OUT, "_EVENT", "Wedding- Budi-Sari", `${ymd}_S-B`);
    assert.strictEqual(fs.readFileSync(path.join(evDir, "final.png"), "utf8"), "BBB", "final.png ada di folder event");
    assert.strictEqual(fs.readFileSync(path.join(evDir, "raw", "shot-1.jpg"), "utf8"), "RAW");
    assert(!fs.existsSync(path.join(evDir, "tangkapan")) && !fs.existsSync(path.join(evDir, "sesi.json")), "file internal tidak ikut");
    assert.strictEqual(fs.statSync(path.join(evDir, "final.png")).ino, fs.statSync(path.join(sd, "final.png")).ino, "hard link (tidak memakan ruang dobel)");
    assert.strictEqual(fs.readFileSync(path.join(sd, "final.png"), "utf8"), "BBB", "arsip normal utuh");
    assert(!fs.existsSync(path.join(OUT, "_EVENT", "Wedding- Budi-Sari", `${ymd}_S-A`)), "sesi sebelum event tidak ikut");
    // ganti nama event: folder _EVENT ikut pindah; bentrok/kosong ditolak tanpa mengubah apa pun
    const eid = (await j("/api/events", null, tok)).body.current.id;
    fs.mkdirSync(path.join(OUT, "_EVENT", "Bentrok"), { recursive: true });
    assert.strictEqual((await j(`/api/events/${eid}`, { name: "Bentrok" }, tok, "PUT")).status, 409, "folder tujuan sudah ada -> ditolak");
    assert.strictEqual((await j(`/api/events/${eid}`, { name: "  " }, tok, "PUT")).status, 400);
    assert.strictEqual((await j("/api/events", null, tok)).body.current.name, "Wedding: Budi/Sari", "nama tidak berubah saat ditolak");
    assert(fs.existsSync(evDir), "folder lama utuh saat ditolak");
    const rn = await j(`/api/events/${eid}`, { name: "Pesta Baru" }, tok, "PUT"); assert.strictEqual(rn.status, 200); assert.strictEqual(rn.body.folderMoved, true);
    const evDir2 = path.join(OUT, "_EVENT", "Pesta Baru", `${ymd}_S-B`);
    assert.strictEqual(fs.readFileSync(path.join(evDir2, "final.png"), "utf8"), "BBB", "isi folder ikut pindah");
    assert(!fs.existsSync(path.join(OUT, "_EVENT", "Wedding- Budi-Sari")), "folder lama hilang");
    assert.strictEqual(fs.statSync(path.join(evDir2, "final.png")).ino, fs.statSync(path.join(sd, "final.png")).ino, "hard link tetap");
    assert.strictEqual((await j("/api/events", null, tok)).body.current.name, "Pesta Baru");
    assert.strictEqual((await j(`/api/events/tidak-ada`, { name: "X" }, tok, "PUT")).status, 404);
    // dimatikan lewat pengaturan
    await j("/api/settings", { general: { eventFolder: false } }, tok, "PUT");
    await j("/api/session/capture-backup", { sessionId: "S-C", n: 1, photo: "data:image/jpeg;base64,QUJD" });
    fs.writeFileSync(path.join(OUT, ymd, "S-C", "final.png"), "CCC");
    await new Promise((r) => setTimeout(r, 6500));
    assert(!fs.existsSync(path.join(OUT, "_EVENT", "Wedding- Budi-Sari", `${ymd}_S-C`)), "dimatikan: tidak dibuat");
    console.log("ok  event-folder: tautan per event, tanpa event tidak dibuat, file internal tidak ikut, arsip utuh, bisa dimatikan");
    srv.kill(); process.exit(0);
  } catch (e) { console.error("GAGAL", e); srv.kill(); process.exit(1); }
})();
