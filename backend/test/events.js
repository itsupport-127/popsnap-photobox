// Uji Event: tanda event otomatis di sesi/transaksi/voucher, batas cetak per event sejak mulai, hentikan voucher (kecuali dari kasir/POS).
//   node test/events.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert");
process.env.POPSNAP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-ev-"));
const db = require("../db"), ev = require("../events"), cloud = require("../cloudSync");
const one = (sql, ...a) => db.prepare(sql).get(...a);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
// 0) tanpa event: data tetap tanpa tanda, batas cetak menghitung semuanya
db.prepare("INSERT INTO sessions (id) VALUES ('s0')").run();
assert.strictEqual(one("SELECT event_id e FROM sessions WHERE id='s0'").e, null);
db.prepare("INSERT INTO print_jobs (session_id, copies, created_at) VALUES ('s0', 3, '2000-01-01 00:00:00')").run();
assert.strictEqual(ev.eventPrintTotal(), 3, "tanpa event: semua cetakan dihitung");

// 1) mulai event A: sesi / transaksi / voucher baru diberi tanda
await sleep(1100); // print_jobs memakai detik penuh
const A = ev.start("Wedding A").event;
assert.strictEqual(ev.current().id, A.id);
db.prepare("INSERT INTO sessions (id) VALUES ('sA')").run();
const tx = cloud.create({ method: "qris", mode: "photo", amount: 25000, status: "paid", sessionId: "sA" });
db.prepare("INSERT INTO vouchers (code, source) VALUES ('VA-ADMIN', 'cashier')").run();
db.prepare("INSERT INTO vouchers (code, source, reference) VALUES ('VA-KASIR', 'api', 'INV-1')").run();
assert.strictEqual(one("SELECT event_id e FROM sessions WHERE id='sA'").e, A.id);
assert.strictEqual(one("SELECT event_id e FROM tx_log WHERE order_no=?", tx).e, A.id);
assert.strictEqual(one("SELECT event_id e FROM vouchers WHERE code='VA-ADMIN'").e, A.id);
assert.strictEqual(one("SELECT event_id e FROM sessions WHERE id='s0'").e, null, "data lama tidak berubah");
// payload ke kasir membawa tanda event
const row = one("SELECT * FROM tx_log WHERE order_no=?", tx);
const meta = cloud.toPayload(row).meta;
assert.strictEqual(meta.event_id, A.id); assert.strictEqual(meta.event_name, "Wedding A");

// 2) batas cetak per event dihitung sejak event dimulai (cetakan lama tidak ikut)
assert.strictEqual(ev.eventPrintTotal(), 0, "cetakan sebelum event tidak dihitung");
await sleep(1100);
db.prepare("INSERT INTO print_jobs (session_id, copies) VALUES ('sA', 2)").run();
assert.strictEqual(ev.eventPrintTotal(), 2);
const st = ev.stats(A.id); assert.strictEqual(st.sessions, 1); assert.strictEqual(st.revenue, 25000); assert.strictEqual(st.prints, 2); assert.strictEqual(st.vouchers, 2);

// 3) event B tanpa menghentikan voucher: voucher lama tetap berlaku, event A berakhir
await sleep(1100);
const B = ev.start("Ulang Tahun B", { stopVouchers: false }).event;
assert.strictEqual(ev.current().id, B.id); assert.ok(one("SELECT ended_at e FROM events WHERE id=?", A.id).e);
assert.strictEqual(one("SELECT voided v FROM vouchers WHERE code='VA-ADMIN'").v, 0);
assert.strictEqual(ev.eventPrintTotal(), 0, "event baru: hitungan cetak mulai dari nol");

// 4) event C dengan hentikan voucher event sebelumnya (B): voucher B (admin) dihentikan, voucher kasir/POS tidak
db.prepare("INSERT INTO vouchers (code, source) VALUES ('VB-ADMIN', 'cashier')").run();
db.prepare("INSERT INTO vouchers (code, source, reference) VALUES ('VB-KASIR', 'api', 'INV-2')").run();
const r = ev.start("Event C", { stopVouchers: true });
assert.strictEqual(r.stoppedVouchers, 1);
assert.strictEqual(one("SELECT voided v FROM vouchers WHERE code='VB-ADMIN'").v, 1);
assert.strictEqual(one("SELECT voided v FROM vouchers WHERE code='VB-KASIR'").v, 0, "voucher dari kasir/POS tidak dihentikan");
assert.strictEqual(one("SELECT voided v FROM vouchers WHERE code='VA-ADMIN'").v, 0, "voucher event lebih lama tidak tersentuh");

// 5) akhiri event: sesi berikutnya tanpa tanda; nama wajib diisi; satu event berjalan
ev.end(); assert.strictEqual(ev.current(), null);
db.prepare("INSERT INTO sessions (id) VALUES ('sX')").run();
assert.strictEqual(one("SELECT event_id e FROM sessions WHERE id='sX'").e, null);
assert.throws(() => ev.start("   "), /wajib/);
assert.strictEqual(one("SELECT COUNT(*) n FROM events WHERE ended_at IS NULL").n, 0);
// 5b) hapus event kosong: hanya yang sudah berakhir dan tanpa data
const E0 = ev.start("Salah ketik").event; await sleep(10);
assert.strictEqual(ev.remove(E0.id).status, 409, "event berjalan tidak bisa dihapus");
ev.end();
assert.strictEqual(ev.remove(A.id).status, 409, "event yang punya data tidak bisa dihapus");
assert.strictEqual(ev.remove("tidak-ada").status, 404);
assert.ok(ev.remove(E0.id).ok && !one("SELECT 1 x FROM events WHERE id=?", E0.id), "event kosong terhapus");
assert.ok(one("SELECT 1 x FROM events WHERE id=?", A.id), "event lain tidak ikut");
assert.ok(ev.list(500).length >= 1);
// 5c) ganti nama (catatan DB)
const RN = ev.start("Nama Lama").event; ev.end();
assert.strictEqual(ev.rename(RN.id, "Nama Baru").oldName, "Nama Lama"); assert.strictEqual(ev.nameOf(RN.id), "Nama Baru");
assert.strictEqual(ev.rename(RN.id, "  ").status, 400); assert.strictEqual(ev.rename("x", "Y").status, 404);
// 6) perintah Remote: daftar tipe + validasi payload
const spec = require("../remoteSpec");
assert.ok(["events.list", "events.start", "events.end"].every((t) => spec.TOOL_TYPES.includes(t)));
assert.deepStrictEqual(spec.validateTool("events.start", { name: " Wedding <b>Budi ", stopVouchers: true }).payload, { name: "Wedding bBudi", stopVouchers: true });
assert.ok(!spec.validateTool("events.start", { name: "  " }).ok);
assert.strictEqual(spec.validateTool("events.start", { name: "x", stopVouchers: "ya" }).payload.stopVouchers, false);
assert.ok(spec.validateTool("events.end", {}).ok && spec.validateTool("events.list", null).ok);
console.log("ok  events: tanda otomatis, batas cetak per event, hentikan voucher (kecuali kasir/POS), payload kasir");
process.exit(0);
})().catch((e) => { console.error("GAGAL:", e.message); process.exit(1); });
