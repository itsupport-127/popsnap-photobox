// Uji hitungan cetak GRATIS: total tercetak (print_jobs) - lembar dibayar (print_copies), ikut dikirim ke kasir (meta.free_copies).
//   node test/free-prints.js
const os = require("os"), fs = require("fs"), path = require("path"), assert = require("assert");
process.env.POPSNAP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "booth-free-"));
const db = require("../db"), cloud = require("../cloudSync");
const job = (sid, copies) => db.prepare("INSERT INTO print_jobs (session_id, printer, copies) VALUES (?, 'P', ?)").run(sid, copies);
const row = (no) => db.prepare("SELECT * FROM tx_log WHERE order_no = ?").get(no);
const meta = (no) => cloud.toPayload(row(no)).meta;

// 1) sesi gratis (voucher) dengan 1 cetak otomatis -> 1 lembar gratis
let no = cloud.create({ method: "voucher", mode: "photo", amount: 35000, status: "paid", sessionId: "S1" });
job("S1", 1); assert.strictEqual(cloud.recordFreePrints("S1"), no);
assert.strictEqual(row(no).free_copies, 1); assert.strictEqual(meta(no).free_copies, 1);
// dicatat lagi tanpa cetak baru: tidak berubah; cetak ulang manual +1 -> 2
cloud.recordFreePrints("S1"); assert.strictEqual(row(no).free_copies, 1);
job("S1", 1); cloud.recordFreePrints("S1"); assert.strictEqual(row(no).free_copies, 2);
// perubahan menandai transaksi untuk dikirim ulang
assert(row(no).updated_at >= row(no).created_at);

// 2) print di depan: 2 lembar dibayar + 1 otomatis gratis; hanya 3 tercetak -> gratis 1
no = cloud.create({ method: "qris", mode: "photo", amount: 45000, status: "paid", sessionId: "S2", printCopies: 2, printAmount: 10000 });
job("S2", 3); cloud.recordFreePrints("S2");
assert.strictEqual(row(no).free_copies, 1); assert.strictEqual(meta(no).print_copies, 2); assert.strictEqual(meta(no).free_copies, 1);
// 3) hanya yang dibayar tercetak -> 0 gratis, meta tidak membawa free_copies
no = cloud.create({ method: "qris", mode: "photo", amount: 45000, status: "paid", sessionId: "S3", printCopies: 2, printAmount: 10000 });
job("S3", 2); cloud.recordFreePrints("S3"); assert.strictEqual(row(no).free_copies, 0); assert.strictEqual(meta(no).free_copies, undefined);
// 4) Add Print (transaksi terpisah, sesi sama): lembar yang dibayar di sana tidak dihitung gratis
no = cloud.create({ method: "qris", mode: "photo", amount: 35000, status: "paid", sessionId: "S4" });
cloud.create({ method: "qris", mode: "addprint", amount: 10000, status: "paid", sessionId: "S4", printCopies: 2, printAmount: 10000 });
job("S4", 1); job("S4", 2); cloud.recordFreePrints("S4"); assert.strictEqual(row(no).free_copies, 1, "3 tercetak - 2 dibayar Add Print = 1 gratis");
// 5) id cetak = nomor transaksi (sebelum unggah) dan id sesi server (sesudah) digabung
no = cloud.create({ method: "voucher", mode: "photo", amount: 0, status: "paid", sessionId: "SRV5" });
job(no, 1); job("SRV5", 1); cloud.recordFreePrints("SRV5"); assert.strictEqual(row(no).free_copies, 2);
// 6) sesi tanpa transaksi lunas / id kosong: aman
assert.strictEqual(cloud.recordFreePrints("TAK-ADA"), null); assert.strictEqual(cloud.recordFreePrints(""), null);
const pend = cloud.create({ method: "qris", mode: "photo", amount: 1000, status: "pending", sessionId: "S7" }); job("S7", 1);
assert.strictEqual(cloud.recordFreePrints("S7"), null); assert.strictEqual(row(pend).free_copies, 0);
console.log("ok  free-prints: gratis = tercetak - dibayar (print di depan & Add Print), id sesi ganda digabung, meta ke kasir, aman bila tak ada transaksi");
process.exit(0);
