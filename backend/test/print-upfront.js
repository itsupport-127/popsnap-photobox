// Uji MODE PRINT DI DEPAN: QRIS menagih sesi + (jumlah cetak x harga cetak) sekali bayar; batas pilihan dihitung server; diskon hanya ke sesi.
//   node test/print-upfront.js
const os = require("os"), fs = require("fs"), path = require("path"), http = require("http"), assert = require("assert"), { spawn } = require("child_process");
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-")); process.env.POPSNAP_DATA = DATA;

(async () => {
  const posted = {}; // transaksi terakhir yang diterima kasir tiruan, per nomor
  const kasir = http.createServer((req, res) => {
    let body = ""; req.on("data", (c) => (body += c)); req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      const j = body ? JSON.parse(body) : {};
      if (req.url === "/api/photobox/discount/quote") return res.end(JSON.stringify({ ok: true, gross: j.amount, discount: 2000, final: j.amount - 2000, capped: false, auto: { id: 1, name: "Promo Pagi", discount: 2000 }, code: null }));
      if (req.url === "/api/photobox/transactions") { for (const t of j.transactions || []) posted[t.order_no] = t; }
      if (req.url === "/api/photobox/transactions") return res.end(JSON.stringify({ ok: true, results: (j.transactions || []).map((t) => ({ order_no: t.order_no, ok: true })) }));
      if (req.url.startsWith("/api/photobox/changes")) return res.end(JSON.stringify({ ok: true, changes: [], cursor: null }));
      res.statusCode = 404; res.end("{}");
    });
  }).listen(0);
  const settings = require("../settings"), db = require("../db");
  const cloudOn = { enabled: true, url: `http://127.0.0.1:${kasir.address().port}`, token: "tok", studioCode: "ABC", discountEnabled: false };
  settings.update({ payment: { mode: "qris", qris: { simulate: true }, cloud: cloudOn },
    printing: { enabled: true, upfront: true, price: 5000, copies: 5, auto: true, autoCopies: 1, limit: { enabled: true, perEvent: 5000, perSession: 4 } } });
  db.prepare("INSERT INTO templates (id, name, category, background_url, canvas_width, canvas_height, price) VALUES ('t35', 'Tes 35rb', 'PhotoBox', '/x.png', 1200, 1800, 35000)").run();
  db.close?.();
  const PORT = 4700 + Math.floor(Math.random() * 200), B = `http://127.0.0.1:${PORT}`;
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: String(PORT), POPSNAP_DATA: DATA }, stdio: ["ignore", "pipe", "pipe"] });
  let log = ""; srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
  const j = async (u, body, method) => { const r = await fetch(B + u, { method: method || (body ? "POST" : "GET"), headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
  for (let i = 0; i < 60; i++) { try { await fetch(B + "/api/health"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  const done = (c) => { srv.kill(); kasir.close(); process.exit(c); };
  let TOKEN = "";
  const upd = async (patch) => { const r = await fetch(B + "/api/settings", { method: "PUT", headers: { "Content-Type": "application/json", Authorization: "Bearer " + TOKEN }, body: JSON.stringify(patch) }); assert.strictEqual(r.status, 200, "ubah pengaturan: " + r.status + " " + (await r.text()).slice(0, 200)); };
  const txName = (orderId) => { const d = new (require("node:sqlite").DatabaseSync)(path.join(DATA, "db", "popsnap.db")); const r = d.prepare("SELECT template_name, amount, gross_amount, discount, print_copies, print_amount, mode, is_test FROM tx_log WHERE order_no = ?").get(orderId); d.close(); return r; };
  try {
    TOKEN = (await (await fetch(B + "/api/auth/setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "admin1", password: "Rahasia123!", storeName: "T" }) })).json()).token;
    // 1) tanpa cetak: harga sesi saja
    let p = await j("/api/payment/qris", { templateId: "t35" }); const idPlain = p.body.orderId; assert(p.status === 200 && p.body.amount === 35000 && !p.body.printCopies, JSON.stringify(p.body));
    // 2) 2 cetak: 35.000 + 2 x 5.000 = 45.000, sekali bayar; harga dari server (nominal dari browser diabaikan)
    p = await j("/api/payment/qris", { templateId: "t35", printCopies: 2, amount: 1 }); const idTwo = p.body.orderId;
    assert(p.status === 200 && p.body.amount === 45000 && p.body.printCopies === 2 && p.body.printAmount === 10000, JSON.stringify(p.body));
    // catatan transaksi: total tercatat, nama menyebut cetaknya (terlihat di kasir)
    // (database dibuka read-only dari proses lain)
    // 3) batas pilihan = min(5, limit per sesi 4 - cetak otomatis 1) = 3
    assert.strictEqual((await j("/api/payment/qris", { templateId: "t35", printCopies: 3 })).body.amount, 50000);
    p = await j("/api/payment/qris", { templateId: "t35", printCopies: 4 }); assert.strictEqual(p.status, 400, "lebih dari batas ditolak");
    // 4) diskon kasir hanya memotong sesi, bukan cetak
    await upd({ payment: { cloud: { ...cloudOn, discountEnabled: true } } });
    p = await j("/api/payment/qris", { templateId: "t35", printCopies: 2 }); const idDisc = p.body.orderId;
    assert(p.status === 200 && p.body.amount === 33000 + 10000 && p.body.grossAmount === 35000 + 10000 && p.body.discount === 2000, JSON.stringify(p.body));
    await upd({ payment: { cloud: cloudOn } });
    // 5) fitur dimatikan / harga 0 / cetak tidak aktif -> ditolak
    await upd({ printing: { upfront: false } });
    assert.strictEqual((await j("/api/payment/qris", { templateId: "t35", printCopies: 1 })).status, 403);
    await upd({ printing: { upfront: true, price: 0 } });
    assert.strictEqual((await j("/api/payment/qris", { templateId: "t35", printCopies: 1 })).status, 403, "harga cetak 0 -> mode print di depan tidak jalan");
    await upd({ printing: { price: 5000, enabled: false } });
    assert.strictEqual((await j("/api/payment/qris", { templateId: "t35", printCopies: 1 })).status, 403);
    // 6) Add Print lama tetap jalan (kind: print)
    await upd({ printing: { enabled: true, showButton: true } });
    p = await j("/api/payment/qris", { kind: "print", copies: 2 }); assert(p.status === 200 && p.body.amount === 10000, JSON.stringify(p.body)); const idAdd = p.body.orderId;
    // 7) rincian cetak tercatat & dikirim ke kasir: sesi + cetak (print di depan), seluruhnya cetak (Add Print), polos = tanpa rincian
    const row = (id) => txName(id);
    assert.deepStrictEqual([row(idTwo).print_copies, row(idTwo).print_amount, row(idTwo).amount], [2, 10000, 45000]);
    assert.deepStrictEqual([row(idDisc).print_copies, row(idDisc).print_amount, row(idDisc).amount], [2, 10000, 43000], "diskon tidak mengurangi bagian cetak");
    assert.deepStrictEqual([row(idAdd).print_copies, row(idAdd).print_amount, row(idAdd).amount, row(idAdd).mode], [2, 10000, 10000, "addprint"]);
    assert.deepStrictEqual([row(idPlain).print_copies, row(idPlain).print_amount], [0, 0]);
    for (let i = 0; i < 80 && !(posted[idTwo] && posted[idAdd] && posted[idDisc] && posted[idPlain]); i++) await new Promise((r) => setTimeout(r, 250));
    assert.deepStrictEqual([posted[idTwo]?.meta?.print_copies, posted[idTwo]?.meta?.print_amount], [2, 10000], "kasir menerima rincian print di depan");
    assert.deepStrictEqual([posted[idAdd]?.meta?.print_copies, posted[idAdd]?.meta?.print_amount], [2, 10000], "kasir menerima rincian Add Print");
    assert.strictEqual(posted[idDisc]?.meta?.print_amount, 10000); assert.strictEqual(posted[idDisc]?.meta?.discount, 2000);
    assert(!posted[idPlain]?.meta || posted[idPlain].meta.print_copies === undefined, "sesi polos tanpa rincian cetak");
    console.log("ok  print-upfront: total sesi+cetak sekali bayar, batas dari server, diskon hanya ke sesi, ditolak bila nonaktif, Add Print lama tetap");
    done(0);
  } catch (e) { console.error("GAGAL:", e.message, "\n", log.split("\n").slice(-6).join("\n")); done(1); }
})();
