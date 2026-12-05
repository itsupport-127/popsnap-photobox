// Uji: pembatas restart live view (anti "jekrak-jekrek") + aturan mati otomatis saat menganggur.
//   node test/lv-guard.js
const assert = require("assert");
const { createRestartGuard, shouldIdleOff } = require("../lvGuard");

// 1. Loop 3,5 detik seperti log 26 Nov: hanya `max` percobaan, lalu menyerah (bukan ribuan)
{
  const g = createRestartGuard({ max: 3 });
  let t = 1_000_000, tries = 0;
  for (let i = 0; i < 5000; i++) { // 5000 siklus x 3,5 dtk = ~4,8 jam tanpa frame
    t += 3500;
    if (g.allow(t)) { tries++; g.attempt(t); }
  }
  assert.strictEqual(tries, 3, "maks 3 percobaan, bukan ribuan");
  assert.strictEqual(g.state().gaveUp, true);
}

// 2. Jeda makin lama: 10 dtk, lalu 20 dtk
{
  const g = createRestartGuard({ max: 4 });
  let t = 0;
  assert.ok(g.allow(t)); const a1 = g.attempt(t); assert.strictEqual(a1.waitMs, 10000);
  assert.ok(!g.allow(t + 9000), "belum boleh sebelum 10 dtk"); assert.ok(g.allow(t + 10000));
  t += 10000; const a2 = g.attempt(t); assert.strictEqual(a2.waitMs, 20000);
  assert.ok(!g.allow(t + 19000)); assert.ok(g.allow(t + 20000));
}

// 3. Frame masuk = pulih: hitungan nol lagi
{
  const g = createRestartGuard({ max: 3 });
  g.attempt(0); g.attempt(20000);
  g.ok();
  assert.strictEqual(g.state().fails, 0);
  assert.ok(g.allow(20001));
}

// 4. Menyerah: layar yang buka-ulang aliran tidak menghidupkan loop lagi; baru boleh lagi setelah cooldown
{
  const g = createRestartGuard({ max: 2, cooldownMs: 120000 });
  g.attempt(0); const r = g.attempt(10000); assert.ok(r.gaveUp);
  assert.ok(!g.allow(11000));
  assert.strictEqual(g.retry(11000 + 6000), false, "terlalu cepat -> tetap menyerah");
  assert.strictEqual(g.retry(10000 + 120000), true, "setelah cooldown -> boleh mencoba lagi");
  assert.ok(g.allow(10000 + 120001));
}

// 5. max = 0 -> restart otomatis mati total
{
  const g = createRestartGuard({ max: 0 });
  assert.strictEqual(g.allow(0), false);
  g.configure({ max: 2 }); assert.strictEqual(g.allow(0), true);
}

// 6. Mati otomatis saat menganggur
{
  const base = { now: 100000, idleOffSeconds: 30, clients: 0, capturing: 0, warmUntil: 0, lastActivityAt: 60000, lvOn: true };
  assert.strictEqual(shouldIdleOff(base), true, "menganggur 40 dtk > 30 dtk");
  assert.strictEqual(shouldIdleOff({ ...base, lastActivityAt: 80000 }), false, "baru 20 dtk");
  assert.strictEqual(shouldIdleOff({ ...base, clients: 1 }), false, "ada layar yang menonton");
  assert.strictEqual(shouldIdleOff({ ...base, capturing: 1 }), false, "sedang jepret");
  assert.strictEqual(shouldIdleOff({ ...base, warmUntil: 150000 }), false, "sedang dipanaskan untuk sesi");
  assert.strictEqual(shouldIdleOff({ ...base, idleOffSeconds: 0 }), false, "0 = jangan pernah dimatikan");
  assert.strictEqual(shouldIdleOff({ ...base, lvOn: false }), false, "sudah mati");
}
console.log("ok  lv-guard: restart dibatasi (maks N, jeda makin lama, menyerah + cooldown), pulih saat ada frame, mati otomatis saat menganggur");

// 6. Tidur saat booth di layar Start walau ada aliran live view terbuka (log 4 Des: menyala 4 jam tanpa sesi)
{
  const { shouldSleepStream } = require("../lvGuard");
  const base = { now: 1_000_000, idleOffSeconds: 30, frontIdle: true, capturing: 0, warmUntil: 0, lastActivityAt: 1_000_000 - 120_000 };
  assert.strictEqual(shouldSleepStream(base), true, "Start + 2 menit tanpa aktivitas -> tidur");
  assert.strictEqual(shouldSleepStream({ ...base, lastActivityAt: base.now - 40_000 }), false, "minimal 60 dtk walau idleOff 30");
  assert.strictEqual(shouldSleepStream({ ...base, frontIdle: false }), false, "layar bukan Start / kiosk tak melapor -> jangan tidur");
  assert.strictEqual(shouldSleepStream({ ...base, capturing: 1 }), false, "sedang jepret");
  assert.strictEqual(shouldSleepStream({ ...base, warmUntil: base.now + 1000 }), false, "sedang dipanaskan");
  assert.strictEqual(shouldSleepStream({ ...base, idleOffSeconds: 0 }), false, "fitur dimatikan admin");
  assert.strictEqual(shouldSleepStream({ ...base, idleOffSeconds: 300, lastActivityAt: base.now - 200_000 }), false, "ikut jeda admin kalau > 60 dtk");
}
console.log("lv-guard: semua lolos");
