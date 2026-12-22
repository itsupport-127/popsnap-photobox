// Gambar /uploads/ untuk PC booth sendiri memakai "localhost" (tahan WiFi mati); untuk perangkat lain tetap IP LAN.
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert"), { spawn } = require("child_process");
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-url-")); process.env.POPSNAP_DATA = DATA; process.env.OUTPUT_DIR = path.join(DATA, "output");
(async () => {
  const PORT = 5600 + Math.floor(Math.random() * 100), B = `http://127.0.0.1:${PORT}`;
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: String(PORT), PUBLIC_HOST: "192.168.77.5" }, stdio: "ignore" });
  const j = async (u, o = {}, tok) => { const r = await fetch(B + u, { ...o, headers: { "Content-Type": "application/json", ...(tok ? { Authorization: "Bearer " + tok } : {}), ...(o.headers || {}) } }); return r.json(); };
  for (let i = 0; i < 60; i++) { try { await fetch(B + "/api/health"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  try {
    const tok = (await j("/api/auth/setup", { method: "POST", body: JSON.stringify({ username: "admin", password: "Passw0rd!x1", storeName: "T" }) })).token;
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
    const fd = new FormData(); fd.append("name", "T1"); fd.append("category", "strip2"); fd.append("price", "0"); fd.append("canvasWidth", "600"); fd.append("canvasHeight", "1800");
    fd.append("initialImage", new Blob([png], { type: "image/png" }), "a.png");
    const created = await (await fetch(B + "/api/templates", { method: "POST", headers: { Authorization: "Bearer " + tok }, body: fd })).json();
    assert.ok(created.id, "template dibuat");
    const list = await j("/api/templates"); const t = list.find((x) => x.id === created.id);
    const urls = [t.thumbnailUrl, ...(t.layers || []).map((l) => l.imageUrl)].filter(Boolean);
    assert.ok(urls.length, "ada url gambar");
    for (const u of urls) assert.ok(u.startsWith(`http://localhost:${PORT}/uploads/`), "loopback -> localhost: " + u);
    const viaProxy = (await (await fetch(B + "/api/templates", { headers: { "X-Forwarded-For": "203.0.113.9" } })).json()).find((x) => x.id === created.id);
    for (const u of [viaProxy.thumbnailUrl, ...(viaProxy.layers || []).map((l) => l.imageUrl)].filter(Boolean)) assert.ok(u.startsWith("http://192.168.77.5:" + PORT + "/uploads/"), "lewat proxy -> IP LAN: " + u);
    console.log("ok  url gambar lokal: localhost untuk PC booth");
  } catch (e) { console.log("GAGAL", e.message); process.exitCode = 1; } finally { srv.kill(); }
})();
