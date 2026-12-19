// Uji: ekspor / impor voucher CSV.   node test/voucher-transfer.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert"), { spawn } = require("child_process");
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-vch-")); process.env.POPSNAP_DATA = DATA; process.env.OUTPUT_DIR = path.join(DATA, "output");
(async () => {
  const PORT = 5300 + Math.floor(Math.random() * 100), B = `http://127.0.0.1:${PORT}`;
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: String(PORT) }, stdio: ["ignore", "pipe", "pipe"] }); let LOG = ""; srv.stdout.on("data", (d) => (LOG += d)); srv.stderr.on("data", (d) => (LOG += d));
  const j = async (u, body, tok) => { const r = await fetch(B + u, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", ...(tok ? { Authorization: "Bearer " + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); let b; try { b = JSON.parse(t); } catch { b = t; } return { status: r.status, body: b }; };
  for (let i = 0; i < 60; i++) { try { await fetch(B + "/api/health"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  try {
    assert.strictEqual((await j("/api/voucher/export")).status, 401);
    const tok = (await j("/api/auth/setup", { username: "admin", password: "Passw0rd!x1", storeName: "T" })).body.token;
    const g = await j("/api/voucher/generate", { count: 3, note: "=HACK(1)", maxUses: 2 }, tok); assert.strictEqual(g.body.codes.length, 3);
    const ex = await fetch(B + "/api/voucher/export", { headers: { Authorization: "Bearer " + tok } }); assert.strictEqual(ex.status, 200);
    assert.ok((ex.headers.get("content-type") || "").includes("text/csv"));
    const buf = Buffer.from(await ex.arrayBuffer()); assert.deepStrictEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf], "BOM"); const csv = buf.toString("utf8"); assert.ok(csv.includes("code;status;created_at"), "judul pakai titik koma"); assert.ok(csv.includes("'=HACK(1)"), "rumus Excel dinetralkan");
    for (const c of g.body.codes) assert.ok(csv.includes(c));
    // impor kembali: semua sudah ada -> dilewati
    const same = await j("/api/voucher/import", { csv, dryRun: false }, tok); console.error("DBG", JSON.stringify(same.body), JSON.stringify(g.body), csv); assert.strictEqual(same.body.added, 0); assert.strictEqual(same.body.duplicates, 3);
    const mine = "kode;catatan;kedaluwarsa;maks_pakai;status\nABCD2345;Promo A;2030-01-31;3;\nabcd 9999;Promo B;;0;\nBAD;x;;;\nZZZZ2222;tgl salah;31-31-2030;;\nQQQQ3333;pakai;;1;used\nVVVV4444;batal;;;voided\nABCD2345;dobel;;;\n";
    const dry = await j("/api/voucher/import", { csv: mine }, tok); // tanpa dryRun:false -> hanya cek
    assert.strictEqual(dry.body.dryRun, true); assert.strictEqual(dry.body.added, 4); assert.strictEqual(dry.body.duplicates, 1); assert.strictEqual(dry.body.invalidCount, 2);
    assert.strictEqual((await j("/api/voucher/list", null, tok)).body.length, 3, "cek saja tidak menyimpan");
    const real = await j("/api/voucher/import", { csv: mine, dryRun: false }, tok); assert.strictEqual(real.body.added, 4);
    const list = (await j("/api/voucher/list", null, tok)).body; const by = (c) => list.find((v) => v.code === c);
    assert.strictEqual(list.length, 7); assert.strictEqual(by("ABCD2345").status, "active"); assert.strictEqual(by("ABCD2345").maxUses, 3); assert.ok(by("ABCD2345").expiresAt.startsWith("2030-01-3"));
    assert.strictEqual(by("ABCD9999").maxUses, 0); assert.strictEqual(by("QQQQ3333").status, "used"); assert.strictEqual(by("VVVV4444").status, "voided"); assert.strictEqual(by("ABCD2345").source, "import");
    const v = await j("/api/voucher/validate", { code: "ABCD9999" }); assert.ok(v.status === 200 || v.status === 403 || v.status === 400, "validate jalan (loopback)");
    const used = await j("/api/voucher/validate", { code: "QQQQ3333" }); assert.ok(used.status !== 200 || used.body.valid === false, "voucher terpakai ditolak: " + JSON.stringify(used.body));
    // kasir: boleh ekspor, TIDAK boleh impor
    const cu = await j("/api/auth/users", { username: "kasir1", password: "Passw0rd!k1", role: "cashier" }, tok); assert.ok(cu.status === 200 || cu.status === 201, "buat kasir: " + JSON.stringify(cu.body));
    const ctok = (await j("/api/auth/login", { username: "kasir1", password: "Passw0rd!k1" })).body.token; assert.ok(ctok, "login kasir");
    assert.strictEqual((await fetch(B + "/api/voucher/export", { headers: { Authorization: "Bearer " + ctok } })).status, 200, "kasir boleh ekspor");
    assert.strictEqual((await j("/api/voucher/import", { csv: "code\nKASIR111", dryRun: false }, ctok)).status, 403, "kasir tidak boleh impor");
    // kelola: filter/cari, edit, batalkan banyak
    const m1 = (await j("/api/voucher/list?meta=1&status=voided", null, tok)).body; assert.strictEqual(m1.total, 1); assert.strictEqual(m1.items[0].code, "VVVV4444");
    const m2 = (await j("/api/voucher/list?meta=1&q=promo", null, tok)).body; assert.strictEqual(m2.total, 2, "cari di catatan");
    { const m3 = (await j("/api/voucher/list?meta=1&limit=2", null, tok)).body; assert.strictEqual(m3.items.length, 2); assert.ok(m3.total > 2, "total = semua voucher, bukan jumlah tampil"); }
    assert.ok(Array.isArray((await j("/api/voucher/list", null, tok)).body), "bentuk lama tetap array");
    const pu = (c, b, tk = tok) => fetch(B + "/api/voucher/" + c, { method: "PUT", headers: { "Content-Type": "application/json", Authorization: "Bearer " + tk }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, body: await r.json() }));
    const ed = await pu("ABCD2345", { note: "Promo A2", expiresAt: null, maxUses: 5 }); assert.strictEqual(ed.status, 200); assert.strictEqual(ed.body.voucher.note, "Promo A2"); assert.strictEqual(ed.body.voucher.expiresAt, null); assert.strictEqual(ed.body.voucher.maxUses, 5);
    assert.strictEqual((await pu("ABCD2345", { expiresAt: "bukan tanggal" })).status, 400);
    assert.strictEqual((await pu("QQQQ3333", { note: "x" })).status, 409, "terpakai tidak bisa diedit"); assert.strictEqual((await pu("VVVV4444", { note: "x" })).status, 409, "batal tidak bisa diedit"); assert.strictEqual((await pu("TIDAKADA", { note: "x" })).status, 404);
    const vm = await j("/api/voucher/void-many", { codes: ["abcd2345", "ABCD9999", "QQQQ3333", "VVVV4444", "NOPE0000", "abcd2345"] }, tok); assert.strictEqual(vm.body.voided, 2); assert.strictEqual(vm.body.skipped, 3);
    assert.strictEqual((await j("/api/voucher/list?meta=1&status=voided", null, tok)).body.total, 3);
    assert.strictEqual((await j("/api/voucher/void-many", { codes: [] }, tok)).status, 400);
    assert.strictEqual((await j("/api/voucher/import", { csv: "" }, tok)).status, 400); assert.strictEqual((await j("/api/voucher/import", { csv: "a,b\n1,2" }, tok)).status, 400, "tanpa kolom kode");
    console.log("voucher-transfer: OK");
  } catch (e) { console.error("GAGAL:", e.stack.split("\n").slice(4,8).join("\n"), "\n", LOG.slice(-800)); process.exitCode = 1; }
  srv.kill();
})();
