// Uji aturan "Isi slot saat deteksi" per kategori: bawaan auto, bisa twin/all, nilai ngawur ditolak, tercatat di Log.
//   node test/category-slotfill.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert"), { spawn } = require("child_process");
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-")); process.env.POPSNAP_DATA = DATA;
(async () => {
  const PORT = 4900 + Math.floor(Math.random() * 90), B = `http://127.0.0.1:${PORT}`;
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: String(PORT), POPSNAP_DATA: DATA }, stdio: ["ignore", "pipe", "pipe"] });
  let log = ""; srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 60; i++) { try { await fetch(B + "/api/health"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  const done = (c) => { srv.kill(); process.exit(c); };
  try {
    const setup = await (await fetch(B + "/api/auth/setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "admin1", password: "Rahasia123!", storeName: "T" }) })).json();
    const H = (extra = {}) => ({ "Content-Type": "application/json", Authorization: "Bearer " + setup.token, ...extra });
    const call = (m, p, body, extra) => fetch(B + p, { method: m, headers: H(extra), body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
    const list = (b) => (Array.isArray(b) ? b : b.categories);
    let r = await call("GET", "/api/categories"); assert(list(r.body).length >= 1); const c0 = list(r.body)[0];
    assert.strictEqual(c0.slotFill, "auto", "bawaan: tanya saya");
    for (const v of ["twin", "all", "auto"]) {
      r = await call("PUT", "/api/categories/" + c0.id, { slotFill: v }); assert.strictEqual(r.status, 200, v);
      r = await call("GET", "/api/categories"); assert.strictEqual(list(r.body).find((c) => c.id === c0.id).slotFill, v);
    }
    assert.strictEqual((await call("PUT", "/api/categories/" + c0.id, { slotFill: "ngawur" })).status, 400, "nilai ngawur ditolak");
    await call("PUT", "/api/categories/" + c0.id, { slotFill: "twin" });
    r = await call("GET", "/api/admin/activity?limit=20"); assert(JSON.stringify(r.body).includes("category.slotfill"), "tercatat di Log");
    console.log("ok  category-slotfill: bawaan auto, twin/all tersimpan, nilai ngawur ditolak, tercatat di Log");
    done(0);
  } catch (e) { console.error("GAGAL:", e.message, "\n", log.split("\n").slice(-8).join("\n")); done(1); }
})();
