// Uji preset pengaturan: simpan / daftar / baca / timpa / hapus, validasi isi, batas jumlah, dan tercatat di Log.
//   node test/presets.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert"), { spawn } = require("child_process");
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-pre-")); process.env.POPSNAP_DATA = DATA;
(async () => {
  const PORT = 5000 + Math.floor(Math.random() * 300), B = `http://127.0.0.1:${PORT}`;
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: String(PORT), POPSNAP_DATA: DATA }, stdio: ["ignore", "pipe", "pipe"] });
  let log = ""; srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 60; i++) { try { await fetch(B + "/api/health"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  let TOKEN = "";
  const j = async (u, method, body, auth = true) => { const r = await fetch(B + u, { method, headers: { "Content-Type": "application/json", ...(auth ? { Authorization: "Bearer " + TOKEN } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
  const exp = (shots) => ({ format: "popsnap-settings", version: 1, settings: { session: { totalShots: shots, maxRetakes: 3 } } });
  try {
    TOKEN = (await (await fetch(B + "/api/auth/setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "admin1", password: "Rahasia123!", storeName: "T" }) })).json()).token;
    assert((await j("/api/presets", "GET", null, false)).status === 401, "tanpa login ditolak");
    assert.deepStrictEqual((await j("/api/presets", "GET")).body.presets, [], "awalnya kosong");
    assert.strictEqual((await j("/api/presets/" + encodeURIComponent("4 slot"), "PUT", { data: exp(4) })).status, 200);
    assert.strictEqual((await j("/api/presets/" + encodeURIComponent("1 slot"), "PUT", { data: exp(1) })).status, 200);
    let l = (await j("/api/presets", "GET")).body.presets; assert.deepStrictEqual(l.map((p) => p.name), ["1 slot", "4 slot"]);
    assert.strictEqual((await j("/api/presets/" + encodeURIComponent("4 slot"), "GET")).body.data.settings.session.totalShots, 4);
    // timpa nama yang sama: tetap 2 preset, isi baru
    await j("/api/presets/" + encodeURIComponent("4 slot"), "PUT", { data: exp(5) });
    l = (await j("/api/presets", "GET")).body.presets; assert.strictEqual(l.length, 2);
    assert.strictEqual((await j("/api/presets/" + encodeURIComponent("4 slot"), "GET")).body.data.settings.session.totalShots, 5);
    // validasi
    assert.strictEqual((await j("/api/presets/x", "PUT", { data: { format: "lain", settings: {} } })).status, 400, "isi bukan ekspor POPSNAP ditolak");
    assert.strictEqual((await j("/api/presets/x", "PUT", {})).status, 400);
    assert.strictEqual((await j("/api/presets/nada", "GET")).status, 404);
    assert.strictEqual((await j("/api/presets/nada", "DELETE")).status, 404);
    // batas jumlah (20)
    for (let i = 0; l.length + i < 20; i++) assert.strictEqual((await j("/api/presets/p" + i, "PUT", { data: exp(2) })).status, 200);
    assert.strictEqual((await j("/api/presets/terlalu-banyak", "PUT", { data: exp(2) })).status, 400, "lebih dari 20 ditolak");
    assert.strictEqual((await j("/api/presets/" + encodeURIComponent("1 slot"), "PUT", { data: exp(2) })).status, 200, "menimpa tetap boleh saat penuh");
    // hapus
    assert.strictEqual((await j("/api/presets/" + encodeURIComponent("1 slot"), "DELETE")).status, 200);
    assert((await j("/api/presets", "GET")).body.presets.every((p) => p.name !== "1 slot"));
    // tercatat di Log
    const d = new (require("node:sqlite").DatabaseSync)(path.join(DATA, "db", "popsnap.db"));
    const acts = d.prepare("SELECT action FROM activity_log WHERE action LIKE 'preset.%'").all().map((r) => r.action);
    d.close();
    for (const a of ["preset.create", "preset.update", "preset.delete"]) assert(acts.includes(a), "log " + a);
    console.log("ok  presets: simpan/daftar/baca/timpa/hapus, validasi, batas 20, login wajib, tercatat di Log");
    srv.kill(); process.exit(0);
  } catch (e) { console.error("GAGAL:", e.message, "\n", log.slice(-1500)); srv.kill(); process.exit(1); }
})();
