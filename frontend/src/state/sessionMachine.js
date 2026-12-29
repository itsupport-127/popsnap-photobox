// ==========================================================
// POPSNAP — Session State Machine
//
// Ini "otak" alur aplikasi. Setiap tahap di flow kamu jadi satu
// STATE. Pindah antar state hanya boleh lewat action yang
// didefinisikan di bawah — supaya tidak ada kondisi ilegal
// (misal: masuk ke sesi foto tanpa bayar dulu).
//
// STATES:
//  WELCOME            -> halaman awal, tombol start
//  TEMPLATE_CATEGORY   -> pilih salah satu dari 4 kelompok
//  TEMPLATE_SELECT      -> pilih template di dalam kelompok
//  PAYMENT              -> qris / voucher, timer 45s
//  PHOTO_SESSION         -> 8x take, max 5 retake, timer 4 menit
//  EDITOR                -> pilih foto masuk template, filter, stiker, timer 3 menit
//  RESULT                -> live view + QR download, timer 2 menit
//  DONE                  -> kembali ke WELCOME
// ==========================================================

import appConfig from "../config/appConfig";
import { photoSlotPlan } from "../utils/templatePhotos";

export const STATES = {
  WELCOME: "WELCOME",
  DISCLAIMER: "DISCLAIMER",       // persetujuan ketentuan (opsional, Admin > Umum)
  TEMPLATE_CATEGORY: "TEMPLATE_CATEGORY",
  TEMPLATE_SELECT: "TEMPLATE_SELECT",
  PAYMENT: "PAYMENT",
  CONSENT: "CONSENT",             // izin dipakai di sosmed (opsional, Admin > Umum), setelah bayar & sebelum pengumuman
  REMINDER: "REMINDER",           // layar pengingat setelah bayar, sebelum sesi (Admin > Tampilan)
  PHOTO_SESSION: "PHOTO_SESSION",
  MEDIA_CAPTURE: "MEDIA_CAPTURE", // sesi GIF / Boomerang / Video
  EDITOR: "EDITOR",
  RESULT: "RESULT",
};

export function createInitialSession() {
  return {
    state: STATES.WELCOME,
    mode: "photo",          // photo | gif | boomerang | video
    price: 0,               // harga mode non-foto (mode foto: harga template)
    autoTemplate: false,    // true = template sudah ditentukan admin (Tampilan > Template: satu template saja)
    uploadKey: null,        // kunci unggah GIF tambahan untuk sesi foto
    media: null,            // hasil mode GIF/Boomerang/Video: { kind, previewUrl }
    selectedCategory: null,
    selectedTemplate: null,
    paymentMethod: null,
    paymentStatus: "idle", // idle | pending | paid | expired
    prepaidCopies: 0,      // mode print di depan: jumlah cetak yang sudah ikut dibayar (0 = tidak ada)
    voucherCode: null,
    shots: [],            // array of captured photo dataURLs/paths
    shotIndex: 0,          // 0..totalShots
    retakesUsed: 0,
    retakeAt: null,
    retakeBackup: null,   // foto yang sedang diulang (dipulihkan kalau retake dibatalkan)
    reviewReached: false, // sudah sampai halaman "Check your photos": sesi tidak bisa dibatalkan lagi
    photosForTemplate: [], // final chosen photos for the template slots
    editorState: {
      filter: "none",
      mirror: false,
      stickers: [],
      adjust: {},            // zoom & geser foto per slot: { [nomorSlot]: { z, tx, ty } } (utils/photoAdjust.js)
    },
    orientation: "portrait", // portrait | landscape
    sessionId: null,
    downloadUrl: null,
    paidPrice: null,      // harga template yang sudah dibayar (dasar "Ganti Bingkai": hanya boleh pindah ke template berharga sama)
    frameChange: null,    // sedang ganti bingkai: { price, prev, prevCategory } -> layar template hanya menampilkan harga yang sama, tidak bayar lagi
    frameChanged: false,  // "Ganti Bingkai" sudah dipakai (maksimal 1x per pembayaran)
    restartN: 0,          // naik tiap sesi foto diulang staf (Darurat > Mulai ulang) -> layar sesi foto dibuat baru
  };
}

const cfgNow = () => appConfig.settings ?? {};

// ---------- MESIN URUTAN LANGKAH ----------
// Urutan langkah setelah Start bisa disusun admin (Admin > Alur). Langkah yang bisa dipindah:
//   disclaimer · template (kategori + pilih) · payment · consent · reminder
// Sesudah langkah terakhir selalu masuk sesi foto/media; Foto -> Editor -> Hasil tetap berurutan (saling bergantung).
export const FLOW_STEPS = ["disclaimer", "template", "payment", "consent", "reminder"];
export const DEFAULT_FLOW = FLOW_STEPS;
const STEP_STATE = { disclaimer: STATES.DISCLAIMER, template: STATES.TEMPLATE_CATEGORY, payment: STATES.PAYMENT, consent: STATES.CONSENT, reminder: STATES.REMINDER };

/** Urutan dari pengaturan (selalu permutasi lengkap dari 5 langkah). */
function configuredSteps() {
  const given = cfgNow().flow?.steps ?? cfgNow().general?.flow?.steps;
  const seen = new Set();
  const ok = (Array.isArray(given) ? given : []).filter((x) => FLOW_STEPS.includes(x) && !seen.has(x) && seen.add(x));
  return [...ok, ...FLOW_STEPS.filter((x) => !seen.has(x))];
}

/** Boleh "bayar dulu" (bayar sebelum pilih template)? Hanya kalau server menyatakan semua template yang tampil sama harganya. */
export function flatPrice() {
  const pf = cfgNow().flow?.payFirst;
  return pf?.ok && pf.price > 0 ? pf.price : null;
}

/** Sesi foto yang urutannya bayar dulu: bayar sebelum pilih template, dengan harga tetap per sesi. */
export function isPayFirst(s) {
  if (s.mode !== "photo" || s.autoTemplate) return false;
  const o = configuredSteps();
  return o.indexOf("payment") < o.indexOf("template") && flatPrice() != null;
}

/** Urutan langkah yang berlaku untuk sesi ini (sudah menerapkan aturan bayar-dulu). */
function effectiveOrder(s) {
  const o = configuredSteps();
  if (s.mode === "photo" && !s.autoTemplate && o.indexOf("payment") < o.indexOf("template") && flatPrice() == null) {
    // bayar dulu tidak mungkin (harga template berbeda-beda): bayar tetap sesudah pilih template
    const rest = o.filter((x) => x !== "payment");
    rest.splice(rest.indexOf("template") + 1, 0, "payment");
    return rest;
  }
  return o;
}

function stepApplies(step, s) {
  const c = cfgNow();
  switch (step) {
    case "disclaimer": return !!c.general?.disclaimer?.enabled;
    case "template": return s.mode === "photo" && !s.autoTemplate;
    case "payment": return s.mode === "photo" || s.price > 0;
    case "consent": return !!c.general?.consent?.enabled;
    case "reminder": return !!c.display?.reminder?.enabled;
    default: return false;
  }
}

/** Langkah yang tampil untuk sesi ini, berurutan. */
export function flowPlan(s) { return effectiveOrder(s).filter((x) => stepApplies(x, s)); }

/** Langkah sebelum `step` (atau null kalau pertama). Dipakai tombol Kembali di layar bayar. */
export function previousStep(s, step) {
  const plan = flowPlan(s);
  const i = plan.indexOf(step);
  return i > 0 ? plan[i - 1] : null;
}

/** "Ganti Bingkai" boleh? Sudah lunas, belum ada foto, belum pernah ganti, template dipilih tamu (bukan template tunggal dari admin). */
export function canChangeFrame(s) {
  return s.state === STATES.PHOTO_SESSION && s.mode === "photo" && !s.autoTemplate && s.paymentStatus === "paid" && !s.frameChanged && !s.frameChange
    && s.shots.length === 0 && s.retakeAt == null && !s.reviewReached && s.paidPrice != null;
}

const captureState = (s) => (s.mode === "photo" ? STATES.PHOTO_SESSION : STATES.MEDIA_CAPTURE);

/** Masuk ke langkah `step` (atau sesi, kalau tidak ada langkah lagi). */
function enterStep(s, step) {
  if (!step) return { ...s, state: captureState(s) };
  if (step === "payment") return { ...s, state: STATES.PAYMENT, paymentStatus: "idle" };
  return { ...s, state: STEP_STATE[step] };
}

/** Pindah ke langkah berikutnya sesudah `from` ("start" = baru menekan Start). */
function advance(s, from) {
  let cur = s;
  // Mode non-foto gratis: tidak ada layar bayar, tapi sesi tetap perlu id & status lunas.
  if (cur.mode !== "photo" && !(cur.price > 0) && cur.paymentStatus !== "paid") cur = { ...cur, paymentMethod: "free", paymentStatus: "paid", sessionId: cur.sessionId ?? crypto.randomUUID() };
  const plan = flowPlan(cur);
  const i = from === "start" ? -1 : plan.indexOf(from);
  return enterStep(cur, plan[i + 1] ?? null);
}

// Reducer-style transition function.
// action: { type: string, payload?: any }
/** Daftar slot foto template (panjang = jumlah nomor foto berbeda), diisi null untuk slot kosong. */
/** Foto di slot diganti / dilepas / ditukar -> zoom & geser slot itu tidak berlaku lagi. */
function dropAdjust(session, ...slots) {
  const cur = session.editorState.adjust;
  if (!cur || !slots.some((n) => cur[n])) return session.editorState;
  const adjust = { ...cur };
  for (const n of slots) delete adjust[n];
  return { ...session.editorState, adjust };
}

function templateSlots(session) {
  const n = Math.max(session.selectedTemplate?.layers ? photoSlotPlan(session.selectedTemplate.layers).count : 1, 1);
  return Array.from({ length: n }, (_, i) => session.photosForTemplate[i] ?? null);
}

export function sessionReducer(session, action) {
  switch (action.type) {
    // ---------- WELCOME ----------
    case "START": {
      const { mode = "photo", template = null } = action.payload ?? {};
      const cfg = appConfig.settings ?? {};
      const base = {
        ...createInitialSession(),
        mode,
        selectedTemplate: template,
        autoTemplate: !!template,
        orientation: template && template.canvasWidth > template.canvasHeight ? "landscape" : "portrait",
        price: mode === "photo" ? 0 : cfg.general?.modes?.[mode]?.price ?? 0,
      };
      // Pilihan awal Mirror/No Mirror untuk sesi foto mengikuti Admin > Kamera > Mirror Image (tamu bisa mengubahnya)
      const md = cfg.general?.mirrorDefault || "camera";
      base.editorState = { ...base.editorState, mirror: md === "on" ? true : md === "off" ? false : !!cfg.camera?.liveView?.mirror };
      return advance(base, "start");
    }
    case "DISCLAIMER_ACCEPT": return advance(session, "disclaimer");
    case "DISCLAIMER_DECLINE":
    case "CANCEL_SESSION": return createInitialSession();
    case "MERGE": return { ...session, ...action.payload }; // pembaruan data internal (mis. kunci unggah)

    // ---------- TEMPLATE_CATEGORY ----------
    case "SELECT_CATEGORY": {
      return {
        ...session,
        selectedCategory: action.payload.categoryId,
        state: STATES.TEMPLATE_SELECT,
      };
    }

    // ---------- TEMPLATE_SELECT ----------
    case "SELECT_TEMPLATE": {
      const tpl = action.payload.template;
      // Orientasi otomatis ikut bentuk template: lebih lebar dari tinggi -> landscape,
      // selain itu -> portrait. Ini yang bikin fitur portrait/landscape ACTUALLY
      // kepakai (sebelumnya action SET_ORIENTATION ada tapi gak pernah dipanggil
      // dari mana pun, jadi orientasi macet di "portrait" terus).
      const orientation = tpl?.canvasWidth > tpl?.canvasHeight ? "landscape" : "portrait";
      return {
        ...session,
        selectedTemplate: tpl,
        orientation,
      };
    }
    case "BACK_TO_CATEGORY": {
      return {
        ...session,
        selectedCategory: null, // WAJIB direset, TemplateScreen nentuin tampilan dari field ini
        selectedTemplate: null,
        state: STATES.TEMPLATE_CATEGORY,
      };
    }
    case "GO_TO_PAYMENT": // nama lama; sekarang = "template selesai, lanjut ke langkah berikutnya" (bisa bayar, atau langsung sesi kalau bayar dulu)
    case "TEMPLATE_DONE": {
      if (!session.selectedTemplate) return session; // guard: harus pilih template dulu
      // Ganti bingkai: sudah bayar, izin & pengingat sudah lewat -> langsung kembali ke sesi foto (sesi foto dibuat baru: timer & hitung mundur dari awal)
      if (session.frameChange) return { ...session, frameChange: null, shots: [], shotIndex: 0, photosForTemplate: [], restartN: (session.restartN || 0) + 1, state: captureState(session) };
      return advance(session, "template");
    }

    // ---------- PAYMENT ----------
    case "SELECT_PAYMENT_METHOD": {
      return {
        ...session,
        paymentMethod: action.payload.method,
        paymentStatus: "pending",
      };
    }
    case "PAYMENT_SUCCESS": {
      const paid = {
        ...session,
        paymentStatus: "paid",
        sessionId: action.payload?.sessionId ?? crypto.randomUUID(),
        paidPrice: session.selectedTemplate ? Number(session.selectedTemplate.price) || 0 : flatPrice() ?? 0,
      };
      return advance(paid, "payment");
    }
    case "SET_PREPAID_COPIES": { // mode print di depan: jumlah cetak yang ikut dibayar bersama sesi (dicetak otomatis di layar hasil)
      return { ...session, prepaidCopies: Math.max(0, Math.min(9, Math.round(Number(action.payload?.copies) || 0))) };
    }
    case "PAYMENT_EXPIRED": {
      return { ...session, paymentStatus: "expired" };
    }
    case "BACK_TO_TEMPLATE_SELECT": {
      return {
        ...session,
        paymentMethod: null,
        paymentStatus: "idle",
        state: STATES.TEMPLATE_SELECT,
      };
    }

    // ---------- GANTI BINGKAI / DARURAT (sesi foto) ----------
    // Tamu salah pilih bingkai: SEBELUM foto pertama boleh kembali memilih template tanpa bayar lagi.
    // Syarat: sudah lunas, belum pernah ganti (1x per pembayaran), harga template baru sama dengan yang dibayar.
    case "CHANGE_FRAME": {
      if (!canChangeFrame(session)) return session;
      return {
        ...session,
        frameChange: { price: Number(session.paidPrice) || 0, prev: session.selectedTemplate, prevCategory: session.selectedCategory },
        frameChanged: true,
        selectedTemplate: null,
        selectedCategory: null,
        photosForTemplate: [],
        state: STATES.TEMPLATE_CATEGORY,
      };
    }
    case "FRAME_CHANGE_ABORT": { // tidak jadi ganti: kembali ke bingkai semula (jatah ganti tidak terpakai)
      const fc = session.frameChange;
      if (!fc) return session;
      return { ...session, frameChange: null, frameChanged: false, selectedTemplate: fc.prev, selectedCategory: fc.prevCategory, orientation: fc.prev?.canvasWidth > fc.prev?.canvasHeight ? "landscape" : "portrait", restartN: (session.restartN || 0) + 1, state: captureState(session) };
    }
    // Staf (setelah PIN): ulang sesi foto dari awal, pembayaran & bingkai tetap -> tamu tidak bayar lagi.
    case "RESTART_SESSION": {
      if (session.state !== STATES.PHOTO_SESSION || session.paymentStatus !== "paid" || session.reviewReached) return session;
      return { ...session, shots: [], shotIndex: 0, retakesUsed: 0, retakeAt: null, retakeBackup: null, reviewReached: false, photosForTemplate: [], restartN: (session.restartN || 0) + 1 };
    }

    // ---------- CONSENT (izin sosmed) ----------
    case "CONSENT_DONE": return advance({ ...session, socialConsent: Number.isInteger(action.payload?.consent) ? action.payload.consent : null }, "consent");

    // ---------- REMINDER ----------
    case "REMINDER_DONE": return advance(session, "reminder");

    // ---------- MEDIA_CAPTURE (GIF / Boomerang / Video) ----------
    case "MEDIA_DONE": {
      const { url, previewUrl, kind, sessionId, uploadKey } = action.payload;
      return { ...session, state: STATES.RESULT, downloadUrl: url, sessionId: sessionId ?? session.sessionId, uploadKey: uploadKey ?? null, media: { kind, previewUrl } };
    }

    // ---------- PHOTO_SESSION ----------
    case "CAPTURE_SHOT": {
      if (session.state !== STATES.PHOTO_SESSION) return session; // foto yang baru selesai dijepret setelah layar pindah (mis. Ganti Bingkai) tidak boleh nyasar ke sesi lain
      // Foto hasil retake dimasukkan di POSISI yang sama dengan yang diulang; foto biasa ditambah di akhir.
      // Pindah ke editor tidak lagi otomatis di foto terakhir: layar sesi foto menampilkan pratinjau semua foto
      // (supaya bisa retake yang mana saja) lalu mengirim FORCE_TO_EDITOR.
      const at = session.retakeAt;
      const shots = at != null && at <= session.shots.length
        ? [...session.shots.slice(0, at), action.payload.photo, ...session.shots.slice(at)]
        : [...session.shots, action.payload.photo];
      return {
        ...session,
        shots,
        shotIndex: session.shotIndex + 1,
        retakeAt: null,
        retakeBackup: null,
      };
    }
    case "RETAKE_SHOT": {
      // Removes the last shot at given index and decrements progress,
      // consuming one retake credit. Guarded by caller against maxRetakes.
      const shots = session.shots.filter((_, i) => i !== action.payload.index);
      return {
        ...session,
        shots,
        shotIndex: Math.max(0, session.shotIndex - 1),
        retakesUsed: session.retakesUsed + 1,
        retakeAt: action.payload.index, // foto baru nanti menggantikan posisi ini
        retakeBackup: session.shots[action.payload.index] ?? null, // foto lama, dipulihkan kalau tamu membatalkan retake
      };
    }
    case "CANCEL_RETAKE": {
      // Batal saat retake dari halaman "Check your photos": foto lama kembali ke posisinya, jatah retake tidak terpakai
      const at = session.retakeAt;
      if (at == null || !session.retakeBackup) return session;
      return {
        ...session,
        shots: [...session.shots.slice(0, at), session.retakeBackup, ...session.shots.slice(at)],
        shotIndex: session.shotIndex + 1,
        retakesUsed: Math.max(0, session.retakesUsed - 1),
        retakeAt: null,
        retakeBackup: null,
      };
    }
    case "PHOTO_SESSION_TIMEOUT_EXTEND": {
      // handled by UI popup; just a marker action for logging/analytics
      return { ...session };
    }
    case "FORCE_TO_EDITOR": {
      return { ...session, state: STATES.EDITOR };
    }

    // ---------- EDITOR ----------
    // photosForTemplate = daftar per SLOT (nomor foto template): isinya indeks foto di `shots`, atau null kalau slot kosong.
    case "TOGGLE_PHOTO_FOR_TEMPLATE": {
      // Foto sudah ada di bingkai -> dilepas; belum -> mengisi slot kosong PERTAMA (sama seperti ketuk di daftar)
      const arr = templateSlots(session);
      const at = arr.indexOf(action.payload.shotIndex);
      if (at >= 0) { arr[at] = null; return { ...session, photosForTemplate: arr, editorState: dropAdjust(session, at) }; }
      const free = arr.indexOf(null);
      if (free < 0) return session;
      arr[free] = action.payload.shotIndex;
      return { ...session, photosForTemplate: arr, editorState: dropAdjust(session, free) };
    }
    case "ASSIGN_PHOTO": {
      // Taruh foto di slot tertentu. Slot sudah terisi: foto lamanya kembali ke daftar,
      // kecuali foto yang ditaruh berasal dari slot lain -> kedua slot saling TUKAR.
      const { slot, shot } = action.payload;
      const arr = templateSlots(session);
      if (slot < 0 || slot >= arr.length) return session;
      const from = arr.indexOf(shot);
      if (from === slot) return session;
      const old = arr[slot];
      arr[slot] = shot;
      if (from >= 0) arr[from] = old;
      return { ...session, photosForTemplate: arr, editorState: dropAdjust(session, slot, from) };
    }
    case "REMOVE_PHOTO_FROM_TEMPLATE": {
      // Kosongkan 1 slot (lewat nomor slot, atau lewat indeks foto)
      const arr = templateSlots(session);
      const at = action.payload.slot ?? arr.indexOf(action.payload.shotIndex);
      if (at >= 0 && at < arr.length) arr[at] = null;
      return { ...session, photosForTemplate: arr, editorState: dropAdjust(session, at) };
    }
    case "SET_PHOTO_ADJUST": {
      // payload { slot, adj } — adj null / netral = kembali normal
      const { slot, adj } = action.payload;
      const adjust = { ...(session.editorState.adjust ?? {}) };
      if (!adj || ((adj.z ?? 1) < 1.005 && Math.abs(adj.tx || 0) < 0.002 && Math.abs(adj.ty || 0) < 0.002)) delete adjust[slot];
      else adjust[slot] = { z: adj.z, tx: adj.tx || 0, ty: adj.ty || 0 };
      return { ...session, editorState: { ...session.editorState, adjust } };
    }
    case "SET_MIRROR": {
      return { ...session, editorState: { ...session.editorState, mirror: !!action.payload.mirror } };
    }
    case "SET_FILTER": {
      return {
        ...session,
        editorState: { ...session.editorState, filter: action.payload.filter },
      };
    }
    case "TOGGLE_MIRROR": {
      return {
        ...session,
        editorState: { ...session.editorState, mirror: !session.editorState.mirror },
      };
    }
    // Stiker = { id, src, ar, x, y, w, rot }: x,y = titik tengah (% dari lebar/tinggi kanvas), w = lebar (% lebar kanvas), rot = derajat
    case "ADD_STICKER": {
      return { ...session, editorState: { ...session.editorState, stickers: [...session.editorState.stickers, action.payload.sticker] } };
    }
    case "UPDATE_STICKER": {
      return {
        ...session,
        editorState: { ...session.editorState, stickers: session.editorState.stickers.map((st) => (st.id === action.payload.id ? { ...st, ...action.payload.patch } : st)) },
      };
    }
    case "REMOVE_STICKER": {
      return { ...session, editorState: { ...session.editorState, stickers: session.editorState.stickers.filter((st) => st.id !== action.payload.id) } };
    }
    case "FINISH_EDITOR": {
      // Waktu habis (autofill): slot template yang masih kosong diisi foto yang belum terpakai, urut dari yang pertama. Tanpa ini hasil akhir berlubang.
      if (action.payload?.autofill) {
        const arr = templateSlots(session);
        const used = new Set(arr.filter((i) => i != null));
        const rest = session.shots.map((_, i) => i).filter((i) => !used.has(i));
        return { ...session, state: STATES.RESULT, photosForTemplate: arr.map((v) => (v == null ? (rest.shift() ?? null) : v)) };
      }
      return { ...session, state: STATES.RESULT };
    }

    // ---------- RESULT ----------
    case "SET_DOWNLOAD_URL": {
      return { ...session, downloadUrl: action.payload.url };
    }
    case "DONE": {
      return createInitialSession();
    }

    // ---------- ORIENTATION ----------
    case "SET_ORIENTATION": {
      return { ...session, orientation: action.payload.orientation };
    }

    default:
      return session;
  }
}
