// ==========================================================
// Event: satu booth = satu event berjalan. Dimulai / diakhiri MANUAL oleh admin. Booth adalah sumber kebenaran;
// kasir / galeri / remote hanya menerima tanda (event_id + nama) dari booth.
//  - Batas cetak "per event" dihitung sejak event dimulai (bila tidak ada event berjalan: semua cetakan, seperti sebelumnya).
//  - Saat memulai event baru, event lama otomatis diakhiri. Pilihan: hentikan voucher event sebelumnya (kecuali voucher dari kasir / POS).
// ==========================================================
const crypto = require("crypto");
const db = require("./db");

const NOW = "strftime('%Y-%m-%d %H:%M:%f','now')"; // UTC dengan pecahan detik
const current = () => db.prepare("SELECT * FROM events WHERE ended_at IS NULL ORDER BY started_at DESC, rowid DESC LIMIT 1").get() || null;
const nameOf = (id) => (id ? db.prepare("SELECT name FROM events WHERE id = ?").get(id)?.name ?? null : null);

function stats(id) {
  if (!id) return { sessions: 0, transactions: 0, revenue: 0, prints: 0, vouchers: 0 };
  const ev = db.prepare("SELECT started_at, ended_at FROM events WHERE id = ?").get(id);
  const sessions = db.prepare("SELECT COUNT(*) n FROM sessions WHERE event_id = ?").get(id).n;
  const tx = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(CASE WHEN status = 'paid' AND COALESCE(is_test,0) = 0 THEN amount ELSE 0 END),0) rev FROM tx_log WHERE event_id = ?").get(id);
  const prints = ev ? db.prepare("SELECT COALESCE(SUM(copies),0) n FROM print_jobs WHERE created_at >= substr(?, 1, 19) AND created_at < COALESCE(?, '9999')").get(ev.started_at, ev.ended_at).n : 0;
  const vouchers = db.prepare("SELECT COUNT(*) n FROM vouchers WHERE event_id = ? AND voided = 0").get(id).n;
  return { sessions, transactions: tx.n, revenue: tx.rev, prints, vouchers };
}

/** Jumlah lembar cetak untuk batas "per event": sejak event berjalan dimulai, atau semuanya bila tidak ada event. */
function eventPrintTotal() {
  const ev = current();
  return ev
    ? db.prepare("SELECT COALESCE(SUM(copies),0) n FROM print_jobs WHERE created_at >= substr(?, 1, 19)").get(ev.started_at).n
    : db.prepare("SELECT COALESCE(SUM(copies),0) n FROM print_jobs").get().n;
}

function end() {
  const ev = current();
  if (!ev) return null;
  db.prepare(`UPDATE events SET ended_at = ${NOW} WHERE id = ?`).run(ev.id);
  return { ...ev, ended_at: new Date().toISOString() };
}

/** Mulai event baru (event berjalan sebelumnya otomatis diakhiri). */
function start(name, { stopVouchers = false } = {}) {
  const nm = String(name ?? "").trim().slice(0, 60);
  if (!nm) throw new Error("Nama event wajib diisi.");
  const prev = current();
  let stopped = 0;
  if (prev) {
    db.prepare(`UPDATE events SET ended_at = ${NOW} WHERE id = ?`).run(prev.id);
    if (stopVouchers) {
      // voucher dari kasir / POS (source 'api') TIDAK dihentikan: pelanggan yang sudah membayar tidak boleh ditolak
      stopped = db.prepare("UPDATE vouchers SET voided = 1 WHERE event_id = ? AND voided = 0 AND COALESCE(source, '') != 'api'").run(prev.id).changes;
      db.prepare("UPDATE events SET stopped_vouchers = ? WHERE id = ?").run(stopped, prev.id);
    }
  }
  const id = "ev-" + crypto.randomBytes(6).toString("hex");
  // started_at harus SESUDAH ended_at event lama; datetime('now') beresolusi detik, jadi urutan dijaga oleh rowid
  db.prepare("INSERT INTO events (id, name) VALUES (?, ?)").run(id, nm);
  return { event: db.prepare("SELECT * FROM events WHERE id = ?").get(id), previous: prev, stoppedVouchers: stopped };
}

function list(limit = 20) {
  return db.prepare("SELECT * FROM events ORDER BY started_at DESC, rowid DESC LIMIT ?").all(limit).map((e) => ({ ...e, ...stats(e.id) }));
}

/** Hapus catatan event KOSONG (tanpa sesi, transaksi, voucher) - mis. event salah ketik. Event berjalan / yang punya data tidak bisa dihapus. */
function remove(id) {
  const ev = db.prepare("SELECT * FROM events WHERE id = ?").get(String(id ?? ""));
  if (!ev) return { ok: false, status: 404, error: "Event tidak ditemukan." };
  if (!ev.ended_at) return { ok: false, status: 409, error: "Event yang sedang berjalan tidak bisa dihapus. Akhiri dulu." };
  const s = stats(ev.id);
  if (s.sessions || s.transactions || s.vouchers) return { ok: false, status: 409, error: `Event ini punya data (${s.sessions} sesi, ${s.transactions} transaksi, ${s.vouchers} voucher), jadi tidak bisa dihapus supaya laporan tidak hilang.` };
  db.prepare("DELETE FROM events WHERE id = ?").run(ev.id);
  return { ok: true, event: ev };
}

/** Ganti nama event (hanya catatan di database; pemindahan folder dilakukan pemanggil SEBELUM ini). */
function rename(id, name) {
  const nm = String(name ?? "").trim().slice(0, 60);
  if (!nm) return { ok: false, status: 400, error: "Nama event wajib diisi." };
  const ev = db.prepare("SELECT * FROM events WHERE id = ?").get(String(id ?? ""));
  if (!ev) return { ok: false, status: 404, error: "Event tidak ditemukan." };
  db.prepare("UPDATE events SET name = ? WHERE id = ?").run(nm, ev.id);
  return { ok: true, event: { ...ev, name: nm }, oldName: ev.name };
}

module.exports = { current, nameOf, stats, eventPrintTotal, start, end, list, remove, rename };
