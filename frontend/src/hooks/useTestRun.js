import { useCallback, useEffect, useRef, useState } from "react";
import { STATES } from "../state/sessionMachine";
import { finishTestRun, reportStep, takePendingRun } from "../services/testRunService";

// ==========================================================
// "Uji coba alur penuh": menjalankan alur kiosk dari layar awal sampai hasil akhir secara otomatis, memakai layar & backend ASLI.
// Layar kiosk tidak diubah; pengemudi ini hanya mengirim aksi yang sama dengan yang ditekan tamu, lalu mencatat lulus/gagal tiap langkah.
// Sesi uji memakai id "TEST-<idUji>-xxxx" sehingga backend tidak mengirimnya ke kasir / laporan / izin sosmed.
// Satu-satunya langkah yang bisa dipegang tester: sesi foto (otomatis atau manual).
// ==========================================================

const TICK_MS = 400;
const PAUSE = 1200;               // jeda agar layar sempat terlihat
const LIMITS = { default: 90000, payment: 300000, photoAuto: 120000, photoManual: 600000, result: 150000 };
const rand = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join("");

export default function useTestRun({ session, dispatch, visibleTemplates, singleTemplate }) {
  const [run, setRun] = useState(null);                 // { id, options }
  const [steps, setSteps] = useState([]);               // laporan lokal
  const [label, setLabel] = useState("");
  const [askPhoto, setAskPhoto] = useState(false);      // menunggu pilihan tester di sesi foto
  const [final, setFinal] = useState(null);             // { status, steps } setelah selesai
  const live = useRef({});
  live.current = { session, visibleTemplates, singleTemplate, run };
  const R = useRef({ cur: null, begun: false, photo: null, steps: [], stepAt: 0, pr: null, resultErr: null, finishing: false });

  const begin = useCallback((r) => {
    if (!r?.id || live.current.run) return;
    R.current = { cur: null, begun: false, photo: r.options?.photo === "auto" || r.options?.photo === "manual" ? r.options.photo : null, steps: [], stepAt: Date.now(), pr: null, resultErr: null, finishing: false };
    setSteps([]); setFinal(null); setAskPhoto(false); setLabel("Memulai…");
    setRun({ id: r.id, options: r.options || {} });
  }, []);

  // pemicu: serah-terima dari halaman admin (saat layar kiosk terbuka) + perintah Remote Booth
  useEffect(() => {
    if (session.state === STATES.WELCOME && !live.current.run) { const p = takePendingRun(); if (p) begin(p); }
    const h = (e) => { if (live.current.session.state === STATES.WELCOME) begin(e.detail); };
    window.addEventListener("popsnap:testrun", h);
    return () => window.removeEventListener("popsnap:testrun", h);
  }, [session.state, begin]);

  // event dari layar Hasil
  useEffect(() => {
    const onPrint = (e) => { R.current.pr = e.detail; };
    const onErr = (e) => { R.current.resultErr = String(e.detail || "Gagal menyiapkan hasil."); };
    window.addEventListener("popsnap:print-done", onPrint); window.addEventListener("popsnap:result-error", onErr);
    return () => { window.removeEventListener("popsnap:print-done", onPrint); window.removeEventListener("popsnap:result-error", onErr); };
  }, []);

  const rep = useCallback((key, text, status, detail = "") => {
    const r = live.current.run; if (!r) return;
    const step = { key, label: text, status, detail, ms: Date.now() - R.current.stepAt };
    R.current.stepAt = Date.now();
    R.current.steps = [...R.current.steps.filter((x) => x.key !== key), step];
    setSteps(R.current.steps);
    reportStep(r.id, step);
  }, []);

  const end = useCallback((how, toWelcome = true) => {
    const r = live.current.run; if (!r) return;
    const failed = R.current.steps.some((x) => x.status === "fail");
    finishTestRun(r.id, how === "stopped" ? "stopped" : "done");
    setFinal({ status: how === "stopped" ? "stopped" : failed ? "failed" : "passed", steps: R.current.steps });
    setRun(null); setAskPhoto(false); setLabel("");
    if (toWelcome && live.current.session.state !== STATES.WELCOME) dispatch({ type: "CANCEL_SESSION" });
  }, [dispatch]);

  const fail = useCallback((key, text, detail) => { rep(key, text, "fail", detail); end("done"); }, [rep, end]);
  const stop = useCallback(() => end("stopped"), [end]);
  const choosePhoto = useCallback((mode) => { R.current.photo = mode; setAskPhoto(false); }, []);

  useEffect(() => {
    if (!run) return undefined;
    const id = setInterval(() => {
      const { session: s, visibleTemplates: vt, singleTemplate: one } = live.current;
      const c = R.current, st = s.state, o = run.options;
      if (!c.cur || c.cur.state !== st) c.cur = { state: st, at: Date.now(), acted: false, shots: s.shots.length, progressAt: Date.now(), phase: null };
      const age = Date.now() - c.cur.at;
      const cur = c.cur;
      const limit = st === STATES.PAYMENT ? LIMITS.payment : st === STATES.PHOTO_SESSION ? (c.photo === "manual" ? LIMITS.photoManual : LIMITS.photoAuto) : st === STATES.RESULT ? LIMITS.result : LIMITS.default;
      if (st !== STATES.WELCOME && st !== STATES.PHOTO_SESSION && age > limit && !(st === STATES.RESULT && cur.acted === "wait-print")) {
        return st === STATES.RESULT ? fail("upload", "Hasil akhir & unggah", `Hasil akhir belum siap setelah ${Math.round(limit / 1000)} detik.`) : fail(`stuck-${st}`, `Layar ${st}`, `Layar tidak berpindah dalam ${Math.round(limit / 1000)} detik.`);
      }

      switch (st) {
        case STATES.WELCOME: {
          if (c.begun) { // kembali ke awal sebelum langkah akhir selesai (dibatalkan / waktu habis)
            if (!c.finishing) fail("early-welcome", "Alur terputus", "Layar kembali ke awal sebelum hasil akhir tampil (sesi dibatalkan atau waktu habis).");
            return;
          }
          setLabel("Layar awal");
          if (age < PAUSE + 600) return;
          rep("welcome", "Layar awal tampil", "ok", "Tombol mulai ditekan otomatis.");
          c.begun = true;
          dispatch({ type: "START", payload: { mode: "photo", template: one || null } });
          return;
        }
        case STATES.DISCLAIMER:
          setLabel("Ketentuan");
          if (age > PAUSE && !cur.acted) { cur.acted = true; rep("disclaimer", "Persetujuan ketentuan", "ok", "Disetujui otomatis."); dispatch({ type: "DISCLAIMER_ACCEPT" }); }
          return;
        case STATES.TEMPLATE_CATEGORY: {
          setLabel("Pilih kategori");
          if (age < PAUSE || cur.acted) return;
          cur.acted = true;
          const cat = Object.entries(vt || {}).find(([, list]) => list?.length)?.[0];
          if (!cat) return fail("template", "Pilih template", "Tidak ada template Live yang tampil di booth (bintang di Template Editor).");
          dispatch({ type: "SELECT_CATEGORY", payload: { categoryId: cat } });
          return;
        }
        case STATES.TEMPLATE_SELECT: {
          setLabel("Pilih template");
          if (age < PAUSE || cur.acted) return;
          cur.acted = true;
          const inCat = (vt?.[s.selectedCategory] || [])[0] || Object.values(vt || {}).flat()[0];
          if (!inCat) return fail("template", "Pilih template", "Tidak ada template yang bisa dipilih.");
          dispatch({ type: "SELECT_TEMPLATE", payload: { template: inCat } });
          setTimeout(() => { rep("template", "Pilih template", "ok", `${inCat.name} (Rp ${(inCat.price || 0).toLocaleString("id-ID")})`); dispatch({ type: "TEMPLATE_DONE" }); }, 900);
          return;
        }
        case STATES.PAYMENT: {
          setLabel(o.payment === "qris" ? "Pembayaran QRIS (sandbox)" : "Pembayaran (dilewati)");
          if (o.payment !== "qris") {
            if (age > PAUSE && !cur.acted) {
              cur.acted = true;
              rep("payment", "Pembayaran", "skip", "Dilewati (gratis) agar tidak ada uang / voucher terpakai.");
              dispatch({ type: "SELECT_PAYMENT_METHOD", payload: { method: "free" } });
              dispatch({ type: "PAYMENT_SUCCESS", payload: { sessionId: `TEST-${run.id}-${rand()}` } });
            }
            return;
          }
          // QRIS: pilih tombol QR kalau ada pilihan, lalu tunggu kode QR muncul; lunas lewat sandbox / simulasi (atau dibayar tester)
          if (!cur.acted && age > PAUSE) {
            const qr = [...document.querySelectorAll("button.pay-card")].find((b) => /qr/i.test(b.textContent || ""));
            if (qr && !qr.disabled) qr.click();
            cur.acted = true;
          }
          if (!cur.phase) {
            const hasQr = document.querySelector('img[alt="QRIS"]') || [...document.querySelectorAll("svg")].some((x) => /^0 0 \d{2,3} \d{2,3}$/.test(x.getAttribute("viewBox") || ""));
            if (hasQr) { cur.phase = "qr"; rep("qris-create", "Kode QRIS dibuat", "ok", "Menunggu pembayaran sandbox / simulasi (atau bayar dari simulator)."); }
          }
          if (!cur.phase && age > 30000) return fail("qris-create", "Kode QRIS dibuat", "Kode QRIS tidak muncul dalam 30 detik (cek internet dan pengaturan gateway).");
          return;
        }
        case STATES.CONSENT:
          setLabel("Izin foto");
          if (age > PAUSE && !cur.acted) { cur.acted = true; rep("consent", "Izin foto", "ok", "Dijawab \"tidak\" otomatis."); dispatch({ type: "CONSENT_DONE", payload: { consent: 0 } }); }
          return;
        case STATES.REMINDER:
          setLabel("Pengingat");
          if (age > PAUSE + 800 && !cur.acted) { cur.acted = true; rep("reminder", "Layar pengingat", "ok", "Dilewati otomatis."); dispatch({ type: "REMINDER_DONE" }); }
          return;
        case STATES.PHOTO_SESSION: {
          if (!c.photo) { if (!cur.acted) { cur.acted = true; setAskPhoto(true); setLabel("Sesi foto: pilih otomatis atau manual"); } return; }
          const auto = c.photo === "auto";
          setLabel(auto ? "Sesi foto (otomatis)" : "Sesi foto (manual): silakan foto sendiri");
          if (s.shots.length !== cur.shots) { cur.shots = s.shots.length; cur.progressAt = Date.now(); }
          if (age > (auto ? LIMITS.photoAuto : LIMITS.photoManual) + 60000) return fail("photo", "Sesi foto", "Sesi foto tidak selesai tepat waktu.");
          if (!auto) return;
          if (s.reviewReached) { if (!cur.acted || cur.acted === true) { cur.acted = "review"; cur.at2 = Date.now(); } if (Date.now() - cur.at2 > 1500) dispatch({ type: "FORCE_TO_EDITOR" }); return; }
          const btn = document.querySelector('button[aria-label="Potret"]');
          if (btn && !btn.disabled && Date.now() - (cur.lastClick || 0) > 1500) { cur.lastClick = Date.now(); btn.click(); }
          if (Date.now() - cur.progressAt > 45000) return fail("photo", "Sesi foto", s.shots.length ? `Berhenti di foto ke-${s.shots.length}: kamera tidak merespons.` : "Foto pertama tidak berhasil diambil: kamera tidak merespons (cek kamera & izin).");
          return;
        }
        case STATES.EDITOR: {
          setLabel("Editor");
          if (cur.acted) return;
          if (age < PAUSE) return;
          cur.acted = true;
          const bad = s.shots.filter((x) => typeof x !== "string" || x.length < 2000).length;
          const how = c.photo === "manual" ? "manual" : "otomatis";
          if (!s.shots.length || bad) return fail("photo", "Sesi foto", !s.shots.length ? "Tidak ada foto yang diambil." : `${bad} foto kosong / rusak.`);
          rep("photo", "Sesi foto", "ok", `${s.shots.length} foto diambil (${how}).`);
          s.shots.forEach((_, i) => dispatch({ type: "TOGGLE_PHOTO_FOR_TEMPLATE", payload: { shotIndex: i } }));
          setTimeout(() => { rep("editor", "Editor: foto dimasukkan ke template", "ok"); dispatch({ type: "FINISH_EDITOR", payload: { autofill: true } }); }, 1200);
          return;
        }
        case STATES.RESULT: {
          setLabel("Hasil akhir & unggah");
          if (c.resultErr) return fail("upload", "Hasil akhir & unggah", c.resultErr);
          if (!s.downloadUrl) return;
          if (!cur.acted) {
            cur.acted = "verify";
            rep("upload", "Hasil akhir & unggah ke booth", "ok", `Sesi ${String(s.sessionId).slice(-8)} tersimpan.`);
            fetch(s.downloadUrl, { method: "GET" }).then((r) => {
              rep("file", "File hasil bisa dibuka", r.ok ? "ok" : "fail", r.ok ? "" : `HTTP ${r.status}`);
            }).catch(() => rep("file", "File hasil bisa dibuka", "info", "Link tidak terjangkau dari booth ini (tidak diuji)."));
            cur.t = Date.now();
            if (o.gallery) rep("gallery", "Unggah ke galeri (ditandai UJICOBA)", "info", "Dikirim di latar belakang; cek di galeri nomor transaksi UJICOBA-…");
            else rep("gallery", "Unggah ke galeri", "skip", "Tidak dipilih.");
            if (!o.print) rep("print", "Cetak", "skip", "Tidak dipilih.");
            else { setTimeout(() => { if (!c.pr) window.dispatchEvent(new CustomEvent("popsnap:test-print")); }, 6000); cur.acted = "wait-print"; }
            return;
          }
          if (cur.acted === "wait-print") {
            if (c.pr) { rep("print", "Cetak ke printer", c.pr.ok ? "ok" : "fail", c.pr.ok ? "Dikirim ke printer (cek kertas keluar)." : c.pr.error); cur.acted = "verify"; cur.t = Date.now(); }
            else if (Date.now() - cur.t > 40000 && !c.pr) { rep("print", "Cetak ke printer", "fail", "Tidak ada jawaban dari printer dalam 40 detik."); cur.acted = "verify"; cur.t = Date.now(); }
            return;
          }
          if (Date.now() - cur.t > 2500 && !c.finishing) { c.finishing = true; rep("done", "Selesai: kembali ke layar awal", "ok"); end("done"); }
          return;
        }
        default: return;
      }
    }, TICK_MS);
    return () => clearInterval(id);
  }, [run, dispatch, rep, fail, end]);

  return { run, steps, label, askPhoto, choosePhoto, stop, final, closeFinal: () => setFinal(null) };
}
