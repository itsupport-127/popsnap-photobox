// Antrean cetak: jumlah lembar yang sedang dikirim ke printer (dilaporkan layar booth). Dipakai API /api/print/queue dan denyut Remote.
let state = { pending: 0, at: null };
module.exports = {
  get: () => ({ ...state }),
  set(n) { state = { pending: Math.max(0, Math.min(99, Math.round(Number(n) || 0))), at: new Date().toISOString() }; return state; },
};
