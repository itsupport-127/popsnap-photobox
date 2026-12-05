// ==========================================================
// lvGuard — pembatas "hidupkan ulang live view" supaya kamera tidak jekrak-jekrek terus.
//
// Masalah (log 26-27 Nov): pemantau live view menghidupkan ulang tiap 3,5 detik TANPA BATAS. Tiap start/stop live view di Canon
// menggerakkan cermin (bunyi "cekrek"), jadi satu gangguan kecil berubah jadi ribuan gerakan.
//
// Aturan: maksimal `max` percobaan berturut-turut (tanpa frame), tiap percobaan menunggu makin lama (jeda awal 10 dtk, dua kali lipat,
// maks 5 menit). Lewat batas -> menyerah (tidak menyentuh kamera lagi) sampai ada frame yang masuk / kamera tersambung ulang /
// sudah lewat `cooldownMs`. Satu frame yang masuk = pulih, hitungan kembali nol.
//
// Murni (tanpa I/O) supaya bisa diuji: lihat backend/test/lv-guard.js
// ==========================================================

function createRestartGuard({ max = 3, baseMs = 10000, capMs = 300000, cooldownMs = 120000 } = {}) {
  let fails = 0;        // percobaan berturut-turut yang belum menghasilkan frame
  let blockedUntil = 0; // belum boleh mencoba lagi sebelum waktu ini
  let gaveUpAt = 0;     // kapan menyerah (0 = belum)
  const cfg = { max: Math.max(0, Math.round(Number(max)) || 0), baseMs, capMs, cooldownMs };

  return {
    /** Boleh menghidupkan ulang sekarang? */
    allow(now = Date.now()) {
      if (cfg.max === 0) return false;           // 0 = restart otomatis dimatikan
      if (gaveUpAt) return false;
      return now >= blockedUntil;
    },
    /** Catat satu percobaan (dipanggil tepat setelah mengirim STOP/START). Mengembalikan keadaan terbaru. */
    attempt(now = Date.now()) {
      fails++;
      if (fails >= cfg.max) { gaveUpAt = now; return { gaveUp: true, fails }; }
      // jeda sebelum percobaan berikutnya: 10 dtk, 20, 40, ... (maks capMs)
      const wait = Math.min(cfg.capMs, cfg.baseMs * 2 ** (fails - 1));
      blockedUntil = now + wait;
      return { gaveUp: false, fails, waitMs: wait };
    },
    /** Frame masuk / kamera tersambung ulang: pulih. */
    ok() { fails = 0; blockedUntil = 0; gaveUpAt = 0; },
    /** Layar / sesi baru ingin mencoba lagi: hanya diizinkan kalau sudah menyerah cukup lama (supaya layar yang membuka ulang aliran
     *  terus-menerus tidak menghidupkan loop lagi). Mengembalikan true bila hitungan dikosongkan. */
    retry(now = Date.now()) {
      if (!gaveUpAt) return true;
      if (now - gaveUpAt < cfg.cooldownMs) return false;
      fails = 0; blockedUntil = 0; gaveUpAt = 0; return true;
    },
    configure(next = {}) { if (next.max !== undefined) cfg.max = Math.max(0, Math.round(Number(next.max)) || 0); },
    state() { return { fails, gaveUp: !!gaveUpAt, gaveUpAt, blockedUntil, max: cfg.max }; },
  };
}

/** Haruskah live view dimatikan karena booth menganggur? (murni, untuk diuji)
 *  s = { now, idleOffSeconds, clients, capturing, warmUntil, lastActivityAt, lvOn } */
function shouldIdleOff(s) {
  if (!s.lvOn) return false;                              // sudah mati
  if (!(s.idleOffSeconds > 0)) return false;              // 0 = jangan pernah dimatikan otomatis
  if (s.clients > 0 || s.capturing > 0) return false;     // ada layar yang menonton / sedang jepret
  if (s.now < s.warmUntil) return false;                  // sedang "dipanaskan" untuk sesi yang akan mulai
  return s.now - s.lastActivityAt >= s.idleOffSeconds * 1000;
}

/** Booth sedang di layar Start (tidak ada tamu), tapi masih ada aliran live view terbuka yang menahan kamera tetap menyala
 *  (log 4 Des: live view menyala 4 jam tanpa sesi -> kamera "jekrek" tiap 10 menit saat Nikon menutupnya sendiri).
 *  Kalau begitu live view DITIDURKAN walau ada aliran; bangun lagi begitu layar pindah dari Start / dipanaskan / jepret.
 *  s = { now, idleOffSeconds, frontIdle, capturing, warmUntil, lastActivityAt } (murni, diuji di test/lv-guard.js) */
function shouldSleepStream(s) {
  if (!(s.idleOffSeconds > 0)) return false;              // fitur dimatikan admin (0)
  if (!s.frontIdle) return false;                         // layar kiosk tidak melapor "Start" (sesi jalan / Admin / kiosk belum terbuka)
  if (s.capturing > 0) return false;
  if (s.now < s.warmUntil) return false;
  return s.now - s.lastActivityAt >= Math.max(s.idleOffSeconds, 60) * 1000; // minimal 60 dtk: tamu yang baru lewat tidak memicu tidur-bangun
}

module.exports = { createRestartGuard, shouldIdleOff, shouldSleepStream };
