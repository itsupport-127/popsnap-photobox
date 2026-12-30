import React, { useEffect, useRef, useState } from "react";
import { Camera, Images, Video } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import RoundedQR from "../components/RoundedQR";
import appConfig from "../config/appConfig";
import useCountdown from "../hooks/useCountdown";
import { uploadSession, uploadMedia, uploadClip, uploadLive } from "../services/sessionService";
import { buildAnimatedAssets, buildRevealGif } from "../utils/animate";
import { whenClipsReady, hasClips, clipSummary, pendingCount } from "../utils/clipStore";
const withTimeout = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);
const diag = (tag, data) => { try { fetch(`${API_BASE}/api/kiosk/diag`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tag, data }) }).catch(() => {}); } catch { /* abaikan */ } };
import { consumeComposeWarnings, composeImage } from "../utils/composeImage";
import { getQualityCfg } from "../utils/filters";
import { dataUrlToImageData, encodeGif } from "../utils/gif";
import SesiDecor from "../components/SesiDecor";
import ResultLoading from "../components/ResultLoading";
import useShape from "../hooks/useShape";
import { printFinal, printingCfg, printerProblem, getPrintRoom, reportUnprinted } from "../services/printService";
import { API_BASE } from "../services/settingsService";
import { createPrintPayment, checkPaymentStatus, confirmCashPrint } from "../services/paymentService";
import PinModal from "../components/PinModal";
import { useTr } from "../i18n";
import { createPortal } from "react-dom";

// Satuan desain: 1 = 1px pada kanvas 1728x1117 (lihat .strip-screen di index.css)
const U = (n) => `calc(var(--u) * ${n})`;

/**
 * Tahap 7: Hasil akhir + QR download.
 * - Mode foto: render hasil final, unggah, (opsional) buat GIF dari foto-foto sesi -> tab "Foto | GIF" dengan QR masing-masing.
 * - Mode GIF / Boomerang / Video: tampilkan hasil yang sudah diunggah.
 * - Desain "Edit frame": kartu hasil di kiri, panel QR oranye di kanan, tab Foto | GIF + Done di bawah QR.
 * - "Final Screen Timeout" (0 = tidak otomatis), tombol Done bisa disembunyikan, posisi QR (kanan/kiri) & label diatur di Admin > Tampilan.
 */
export default function ResultScreen({ session, dispatch }) {
  const tr = useTr();
  const shape = useShape(); // portrait: kanvas 1080x1800 (hasil di atas, QR di bawah); square: 1200x1200 (berdampingan, lebih ringkas)
  const portrait = shape === "portrait";
  const P = (l, p, q = l) => (portrait ? p : shape === "square" ? q : l);
  const s = appConfig.settings ?? {};
  const sharing = s.display?.sharing ?? { hideDone: false, iconsLocation: "right", showLabels: true };
  const [offline, setOffline] = useState(false); // internet mati: tanpa QR, foto dikirim CS lewat WhatsApp
  const previewOnly = sharing.mode === "preview" || offline;
  const timeout = appConfig.timers.downloadQr || (previewOnly ? 30 : 0); // tanpa QR harus ada timer, kalau tidak layar tertahan selamanya
  // Mode "preview": akhir sesi hanya menampilkan hasil + tombol selesai + timer (tanpa QR). Timer habis = kembali ke layar awal. Mode "qr" (bawaan): QR + kode unduh.
  const isPhoto = session.mode === "photo";
  const R = { live: true, gif: true, defaultView: "photo", gifStyle: "both", gifHoldMs: 1800, gifAllTakes: true, ...(s.result ?? {}) }; // Admin > GIF & Video > Hasil Akhir
  const picked = useRef(false); // tamu sudah memilih tab sendiri -> jangan dipindah otomatis

  const [hideQr, setHideQr] = useState(false);
  const [finalImage, setFinalImage] = useState(null);
  const [gif, setGif] = useState(null);       // GIF foto-foto muncul satu per satu di dalam template { previewUrl, url }
  const [live, setLive] = useState(null);     // video klip momen di tiap slot template { previewUrl, kind: "video" | "img" }
  const [gifBusy, setGifBusy] = useState(false);
  const [genDone, setGenDone] = useState(false);     // semua yang akan dibuat (foto, Live, GIF) sudah selesai / dilewati
  const [minPassed, setMinPassed] = useState(false); // layar tunggu sudah tampil cukup lama (tidak berkedip)
  const [maxPassed, setMaxPassed] = useState(false); // batas tunggu habis: tampilkan hasil apa adanya
  const [view, setView] = useState("photo");  // photo | live | gif
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [shareUrl, setShareUrl] = useState(null); // halaman unduh /s/<token> (template animasi)
  const [animating, setAnimating] = useState(false);
  // Cetak: tombol PRINT (pilih jumlah salinan) + cetak otomatis sekali per sesi
  // Pembayaran "Tanpa pembayaran" (Admin > Pembayaran): booth tidak menarik uang, jadi Add Print juga gratis (tanpa harga / bayar)
  const pcfg = appConfig.settings?.payment?.free ? { ...printingCfg(), price: 0 } : printingCfg();
  const canPrint = isPhoto && !!pcfg?.enabled; // printer belum dipilih = printer bawaan Windows
  const [step, setStep] = useState("main"); // main = layar hasil | copies = pilih jumlah Add Print | pay = bayar QRIS Add Print
  const [copiesN, setCopiesN] = useState(1);
  const [printMsg, setPrintMsg] = useState(null);
  const [staffWarn, setStaffWarn] = useState(null); // masalah di balik layar (filter gagal / foto mentah tak terkirim): teks kecil untuk staf, tidak mengganggu tamu
  const [printWarn, setPrintWarn] = useState(null); // printer offline / kertas habis -> "hubungi CS" (hanya peringatan, cetak tetap dicoba)
  const autoPrinted = useRef(false);
  const [owed, setOwed] = useState(0); // lembar yang SUDAH DIBAYAR tapi belum tercetak (printer error / terpotong batas): tombol "Cetak ulang" tanpa bayar lagi
  const owedRef = useRef(0); owedRef.current = owed;
  useEffect(() => () => { if (owedRef.current > 0) reportUnprinted({ sessionId: session.sessionId, copies: owedRef.current, reason: "left" }); }, []); // layar ditutup padahal masih ada lembar dibayar yang belum tercetak -> catat untuk staf
  useEffect(() => { // ada cetakan dibayar yang belum keluar: timer layar ditahan, tapi jangan tertahan selamanya (tamu pergi) -> tutup sendiri setelah 3 menit
    if (!(owed > 0)) return undefined;
    const t = setTimeout(() => dispatch({ type: "DONE" }), 180000);
    return () => clearTimeout(t);
  }, [owed]);
  const [room, setRoom] = useState(null); // sisa lembar Add Print yang boleh dibeli (dari server)
  async function doPrint(copies, paid = 0) {
    setStep("main");
    setPrintMsg({ t: tr("Mencetak…", { id: "Mencetak…", en: "Printing…" }) });
    const r = await printFinal({ dataUrl: finalImage, sessionId: session.sessionId, copies, template: session.selectedTemplate });
    if (r.ok) {
      const short = Math.max(0, (r.requested ?? copies) - (r.printed ?? copies)); // terpotong batas cetak
      const owedNow = Math.min(paid, short); // yang dipotong paling dulu dianggap bagian yang dibayar (cetak otomatis gratis dicetak lebih dulu)
      if (paid > 0) setOwed(0); // terpotong karena BATAS: cetak ulang tidak ada gunanya, jadi tidak ada tombolnya (staf yang membantu)
      if (owedNow > 0) reportUnprinted({ sessionId: session.sessionId, copies: owedNow, reason: "quota" });
      setPrintMsg(short > 0 ? { t: tr("Tercetak {printed} dari {requested} lembar (batas cetak tercapai). Hubungi CS.", { id: "Tercetak {printed} dari {requested} lembar (batas cetak tercapai). Hubungi CS.", en: "Printed {printed} of {requested} sheets (print limit reached). Please contact staff." }, { printed: r.printed, requested: r.requested }), err: true, keep: owedNow > 0 } : { t: tr("Dikirim ke printer ({copies}x) ✓", { id: "Dikirim ke printer ({copies}x) ✓", en: "Sent to printer ({copies}x) ✓" }, { copies }) });
    } else if (paid > 0 && r.quota) {
      setOwed(0);
      reportUnprinted({ sessionId: session.sessionId, copies: paid, reason: "quota" });
      setPrintMsg({ t: tr("Batas cetak tercapai. Hubungi CS untuk cetakan yang sudah dibayar.", { id: "Batas cetak tercapai. Hubungi CS untuk cetakan yang sudah dibayar.", en: "Print limit reached. Please contact staff about your paid prints." }), err: true, keep: true });
    } else if (paid > 0) {
      setOwed(paid); // printer gagal: yang sudah dibayar jangan hangus, tamu boleh coba lagi gratis
      setPrintMsg({ t: tr("{error} Cetakan yang sudah dibayar bisa dicetak ulang dengan tombol di bawah.", { id: "{error} Cetakan yang sudah dibayar bisa dicetak ulang dengan tombol di bawah.", en: "{error} Your paid prints can be reprinted with the button below." }, { error: r.error }), err: true, keep: true });
    } else {
      setPrintMsg({ t: r.error, err: true }); // cetak gratis / uji coba: tidak mengubah status "belum tercetak" yang sudah ada
    }
    setTimeout(() => setPrintMsg((m) => (m?.keep ? m : null)), 5000); // pesan penting (ada yang dibayar tapi belum tercetak) tetap tampil
    window.dispatchEvent(new CustomEvent("popsnap:print-done", { detail: { ok: !!r.ok, error: r.error || "" } })); // dibaca Uji coba alur penuh
  }
  // Uji coba alur penuh meminta cetak 1 salinan (hanya didengar di layar ini)
  const testPrintRef = useRef(null); testPrintRef.current = () => { if (finalImage && canPrint) doPrint(1); else window.dispatchEvent(new CustomEvent("popsnap:print-done", { detail: { ok: false, error: canPrint ? "Hasil belum siap dicetak." : "Cetak belum diaktifkan." } })); };
  useEffect(() => { const h = () => testPrintRef.current?.(); window.addEventListener("popsnap:test-print", h); return () => window.removeEventListener("popsnap:test-print", h); }, []);
  // Add Print: gratis -> langsung cetak; berbayar -> QRIS dulu (dibayar di layar ini), lunas -> cetak otomatis
  const [pay, setPay] = useState(null); // { copies, amount, qrString?, qrImageUrl?, error?, left }
  const payRef = useRef(0);
  // Cara bayar cetak berbayar diatur sendiri (printing.payMethod: qris | cash | both), tidak ikut mode pembayaran sesi.
  const payMethod = pcfg?.payMethod || "qris";
  const qrisOkForPrint = !offline && (appConfig.settings?.payment?.qrisUsable ?? !!appConfig.settings?.payment?.methods?.includes("qris"));
  const printPayOpts = !(pcfg?.price > 0) ? ["free"] : [payMethod !== "cash" && qrisOkForPrint ? "qris" : null, payMethod !== "qris" ? "cash" : null].filter(Boolean);
  const [cashFor, setCashFor] = useState(null); // jumlah lembar yang sedang dikonfirmasi tunai (PIN kasir)
  const [chooseFor, setChooseFor] = useState(null); // jumlah lembar menunggu pilihan QRIS / tunai
  async function addPrint(copies) {
    if (!(pcfg.price > 0)) return doPrint(copies);
    if (printPayOpts.length === 2) { setChooseFor(copies); return; }
    if (printPayOpts[0] === "cash") { setCashFor(copies); return; }
    if (printPayOpts.length === 0) { setPrintMsg({ t: tr("Pembayaran cetak sedang tidak tersedia. Hubungi CS.", { id: "Pembayaran cetak sedang tidak tersedia. Hubungi CS.", en: "Print payment is currently unavailable. Please contact staff." }), err: true }); setTimeout(() => setPrintMsg(null), 5000); setStep("main"); return; }
    return startQris(copies);
  }
  async function startQris(copies) {
    setStep("pay");
    const ticket = ++payRef.current;
    setPay({ copies, amount: pcfg.price * copies, left: 120 });
    try {
      const q = await createPrintPayment({ copies, sessionId: session.sessionId });
      if (payRef.current !== ticket) return;
      setPay((p) => p && { ...p, ...q });
      for (let i = 0; i < 60 && payRef.current === ticket; i++) { // ~2 menit, cek tiap 2 detik
        await new Promise((r) => setTimeout(r, 2000));
        if (payRef.current !== ticket) return;
        setPay((p) => p && { ...p, left: Math.max(0, 120 - (i + 1) * 2) });
        const st = await checkPaymentStatus(q.orderId);
        if (st === "paid") { payRef.current++; setPay(null); return doPrint(copies, copies); } // doPrint kembali ke layar hasil
        if (st === "expired") break;
      }
      if (payRef.current === ticket) setPay((p) => p && { ...p, error: tr("Waktu pembayaran habis.", { id: "Waktu pembayaran habis.", en: "Payment time has expired." }) });
    } catch (e) {
      if (payRef.current === ticket) setPay((p) => p && { ...p, error: e.message });
    }
  }
  const cancelPay = () => { payRef.current++; setPay(null); setStep("main"); };
  // Buka pilihan jumlah Add Print: sisa jatah dihitung server (batas per sesi/event, cetak otomatis ikut terhitung). Habis -> jangan ditawarkan/ditagih.
  async function openAddPrint() {
    if (pcfg.price > 0) {
      const r = await getPrintRoom({ sessionId: session.sessionId });
      if (r !== null && r < 1) { setPrintMsg({ t: tr("Batas cetak tercapai, cetak tambahan tidak tersedia.", { id: "Batas cetak tercapai, cetak tambahan tidak tersedia.", en: "Print limit reached, extra prints are not available." }), err: true }); setTimeout(() => setPrintMsg(null), 5000); return; }
      setRoom(r);
    } else setRoom(null);
    setCopiesN(1); setStep("copies");
  }
  useEffect(() => {
    if (!canPrint) return undefined;
    let dead = false;
    printerProblem(pcfg).then((m) => { if (!dead) setPrintWarn(m); }).catch(() => {});
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canPrint]);
  useEffect(() => {
    // Cetak otomatis (pengaturan admin) + cetak yang sudah dibayar di depan (mode print di depan), digabung jadi satu pekerjaan cetak
    const totalAuto = (pcfg.auto ? pcfg.autoCopies || 1 : 0) + (session.prepaidCopies || 0);
    if (canPrint && totalAuto > 0 && finalImage && session.sessionId && !autoPrinted.current) { autoPrinted.current = true; doPrint(Math.min(9, totalAuto), session.prepaidCopies || 0); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finalImage, session.sessionId]);

  useEffect(() => { // cek koneksi begitu layar akhir dibuka
    let off = false;
    fetch(`${API_BASE}/api/online`).then((r) => r.json()).then((d) => { if (!off && d.offline) setOffline(true); }).catch(() => {});
    return () => { off = true; };
  }, []);
  // Layar tunggu: tampil sampai Foto + Live + GIF siap (min / maks detik diatur admin). Timer layar akhir baru jalan sesudahnya.
  const loadingOn = isPhoto && R.loadingOn !== false;
  useEffect(() => {
    if (!loadingOn) return undefined;
    const a = setTimeout(() => setMinPassed(true), Math.max(0, R.loadingMinSec ?? 3) * 1000);
    const b = setTimeout(() => setMaxPassed(true), Math.max(5, R.loadingMaxSec ?? 45) * 1000);
    return () => { clearTimeout(a); clearTimeout(b); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingOn]);
  const loading = loadingOn && !error && !maxPassed && (!genDone || !minPassed);
  const { remaining } = useCountdown(timeout || 1, () => timeout && (setHideQr(true), dispatch({ type: "DONE" })), timeout > 0 && !hideQr && step === "main" && !loading && !(owed > 0) && (!isPhoto || !!finalImage || !!error));

  useEffect(() => {
    if (!isPhoto) return;
    let cancelled = false;
    setError(null); setGenDone(false); setStaffWarn(null);
    (async () => {
      const sum = { id: null, live: "belum", gif: "belum" }; // ringkasan untuk log: kenapa Live/GIF ada / tidak ada (dikirim di akhir sebagai "hasil-ringkas")
      try {
        const template = session.selectedTemplate;
        const chosen = session.photosForTemplate.map((i) => (i == null ? undefined : session.shots[i])); // slot kosong = undefined
        const chosenPhotos = chosen.filter(Boolean);
        // Render hasil final — SEMUA layer sesuai urutan depan-belakang yang diatur admin (sama dengan layar Editor)
        diag("render-mulai", { foto: chosenPhotos.length, slot: chosen.length });
        // Foto sudah tersimpan di sesi -> kalau render gagal/lama, ULANGI render (maks 3x, kualitas SAMA, tidak diturunkan), jangan suruh foto ulang
        const baseScale = getQualityCfg().outScale;
        const tries = [baseScale, baseScale, baseScale];
        let composed = null, lastErr = null, tplImgErr = false;
        for (let n = 0; n < tries.length && !composed && !cancelled; n++) {
          try {
            composed = await withTimeout(composeImage({
              canvasWidth: template?.canvasWidth ?? 1200, canvasHeight: template?.canvasHeight ?? 1800,
              backgroundColor: template?.backgroundColor, layers: template?.layers ?? [], photos: chosen, editorState: session.editorState,
              scale: tries[n], // kualitas selalu sama dengan render normal
            }), n === 0 ? 45000 : 30000, tr("Render hasil terlalu lama", { id: "Render hasil terlalu lama", en: "Rendering took too long" }));
          } catch (e) { lastErr = e; if (e && e.templateImage) tplImgErr = true; diag("render-ulang", { percobaan: n + 1, skala: tries[n], err: e.message || String(e) }); }
        }
        // Upaya terakhir: kalau penyebabnya gambar template yang tidak bisa dimuat (file hilang), render SEKALI lagi dengan melewati gambar itu
        // supaya tamu tetap dapat hasil; staf diberi peringatan (staffWarn). Kegagalan lain (mis. timeout) tetap jadi error + "Coba lagi".
        if (!composed && !cancelled && tplImgErr) {
          try {
            composed = await withTimeout(composeImage({
              canvasWidth: template?.canvasWidth ?? 1200, canvasHeight: template?.canvasHeight ?? 1800,
              backgroundColor: template?.backgroundColor, layers: template?.layers ?? [], photos: chosen, editorState: session.editorState,
              scale: baseScale, strictImages: false,
            }), 30000, tr("Render hasil terlalu lama", { id: "Render hasil terlalu lama", en: "Rendering took too long" }));
            diag("render-tanpa-gambar-rusak", { err: lastErr.message || String(lastErr) });
          } catch (e) { lastErr = e; }
        }
        if (!composed && !cancelled) throw lastErr || new Error(tr("Render hasil gagal", { id: "Render hasil gagal", en: "Rendering failed" }));
        if (cancelled) return;
        const cw = consumeComposeWarnings();
        setFinalImage(composed);
        diag("hasil-mulai", { foto: chosenPhotos.length });
        const up = await uploadSession({ ...session, finalImage: composed });
        if (cancelled) return;
        if (up.offline) setOffline(true);
        const warns = [...cw];
        if (up.rawFailed) warns.push(`${up.rawFailed} foto mentah gagal terkirim, dicoba ulang otomatis (hasil akhir aman).`);
        setStaffWarn(warns.length ? warns.join(" ") : null);
        dispatch({ type: "SET_DOWNLOAD_URL", payload: { url: up.downloadUrl } });
        dispatch({ type: "MERGE", payload: { sessionId: up.sessionId, uploadKey: up.uploadKey } });

        const anim = s.animated ?? {};
        // Klip momen terakhir baru selesai beberapa detik SETELAH jepretan -> tunggu dulu baru putuskan Live ada atau tidak
        const pend0 = pendingCount();
        if (R.live) await whenClipsReady();
        const animated = !!(R.live && hasClips()); // Live = fitur sendiri: cukup dinyalakan di Hasil Akhir
        const wantLive = animated;
        sum.live = wantLive ? "diminta" : !R.live ? "fitur Live dimatikan" : `tidak ada klip layak (klip: ${JSON.stringify(clipSummary())}, masih merekam: ${pendingCount()})`;
        // Petunjuk kalau tombol Live tidak muncul (lihat Console / log): fitur mati, template belum "animasi", atau klip tidak terekam
        diag("result", { live: !!R.live, gif: !!R.gif, foto: chosenPhotos.length, klip: clipSummary(), menungguKlip: pend0, masihMenunggu: pendingCount(), adaKlip: hasClips(), buatLive: wantLive, buatGif: R.gif && (chosenPhotos.length >= 2 || (R.gifAllTakes !== false && (session.shots ?? []).filter(Boolean).length >= 2)) });
        if (!wantLive) console.info("[result] Live tidak dibuat:", { hasilLiveAktif: !!R.live, adaKlip: hasClips() });
        if (up.shareUrl) setShareUrl(up.shareUrl);

        const ids = { sessionId: up.sessionId, uploadKey: up.uploadKey };
        sum.id = up.sessionId;
        // Catatan: GIF/Live TIDAK dibatalkan saat tamu menekan Done / layar kembali ke awal ("cancelled" hanya menjaga tampilan/state): dibuat & diunggah
        // sampai selesai di latar supaya tidak hilang. Kegagalan -> dicoba ulang, lalu log + peringatan kecil untuk staf (kalau layar masih ada).
        const warnStaff = (msg) => { if (!cancelled) setStaffWarn((w) => (w ? w + " " : "") + msg); };
        // GIF: foto-foto muncul satu per satu mengisi template (aktif untuk mode foto bila "Buat GIF" / template animasi menyala)
        // Template 1 slot: GIF di dalam template tidak berarti (cuma 1 foto) -> GIF polos dari SEMUA take (bila opsi admin menyala & take >= 2)
        const allTakes = (session.shots ?? []).filter(Boolean);
        const fromAllTakes = chosenPhotos.length < 2 && R.gifAllTakes !== false && allTakes.length >= 2;
        const wantGif = R.gif && (chosenPhotos.length >= 2 || fromAllTakes); // GIF = fitur sendiri (Hasil Akhir)
        sum.gif = wantGif ? "diminta" : !R.gif ? "fitur GIF dimatikan" : `foto kurang dari 2 (template ${chosenPhotos.length} foto, semua take ${allTakes.length})`;
        const makeGif = async () => {
          setGifBusy(true);
          try {
            const style = fromAllTakes ? "plain" : R.gifStyle;
            const gifW = s.gif?.width ?? 480, delay = s.gif?.frameDelayMs ?? 600;
            const plainSrc = fromAllTakes ? allTakes : chosenPhotos;
            const plain = async () => encodeGif(await Promise.all(plainSrc.map((u) => dataUrlToImageData(u, gifW))), delay);
            // "template" / "both": stop-motion di dalam template; "plain": foto saja. Yang pertama jadi GIF utama (tab GIF).
            const main = style === "plain" ? await plain() : await buildRevealGif({ template, chosen, editorState: session.editorState, width: Math.min(gifW, 600), delayMs: delay, holdMs: R.gifHoldMs });
            if (!main) return;
            const r = await uploadMedia(main, "gif", ids);
            sum.gif = "OK";
            if (!cancelled) setGif({ previewUrl: URL.createObjectURL(main), url: r.downloadUrl });
            if (style === "both") { const pb = await plain(); await uploadLive(pb, ids, "gifplain").catch((e) => console.warn("[result] GIF polos gagal diunggah:", e.message)); }
          } catch (err) { console.warn("[result] GIF gagal dibuat (foto tetap tersedia):", err.message); sum.gif = "gagal: " + (err.message || err); diag("gif-gagal", err.message); warnStaff("GIF gagal dibuat/diunggah (foto aman)."); }
          finally { if (!cancelled) setGifBusy(false); }
        };
        if (animated && wantLive) {
          // Urutan: LIVE dulu (yang paling ditunggu) -> GIF -> klip mentah. Preview muncul begitu siap; unggahan jalan di latar.
          setAnimating(true);
          try {
            const bg = []; let gifTried = false;
            await buildAnimatedAssets({
              session, cfg: anim,
              onLive: async (out) => {
                const upFail = (what) => (e) => { sum.live = "gagal unggah: " + (e.message || e); console.warn(`[result] ${what} gagal diunggah:`, e.message); diag("live-unggah-gagal", e.message); warnStaff("Live gagal diunggah (foto aman)."); };
                sum.live = "OK";
                if (out.mp4) { if (!cancelled) setLive({ previewUrl: URL.createObjectURL(out.mp4), kind: "video" }); bg.push(uploadMedia(out.mp4, "video", ids).catch(upFail("Video Live"))); }
                else if (out.gif) { if (!cancelled) setLive({ previewUrl: URL.createObjectURL(out.gif), kind: "img" }); bg.push(uploadLive(out.gif, ids).catch(upFail("Live (GIF)"))); }
                if (wantGif) { gifTried = true; await makeGif(); } // GIF stop-motion menyusul tepat sesudah Live tampil
              },
              onClip: async (c) => { bg.push(uploadClip(c.blob, { ...ids, n: c.n }).catch((e) => console.warn("[result] klip gagal diunggah:", e.message))); },
            });
            if (wantGif && !gifTried) await makeGif(); // tidak ada klip yang bisa dipakai -> tetap buat GIF
            await Promise.all(bg);
            if (sum.live === "diminta") sum.live = "klip ada tetapi video Live tidak jadi";
          } catch (err) {
            console.warn("[result] Animasi gagal dibuat (foto tetap tersedia):", err.message); sum.live = "gagal dibuat: " + (err.message || err); diag("live-gagal", err.message);
          } finally { if (!cancelled) setAnimating(false); }
        } else if (animated) {
          if (wantGif) await makeGif(); // Live dimatikan admin: hanya GIF
        } else if (wantGif) {
          await makeGif();
        }
      } catch (err) {
        diag("hasil-gagal", err.message || String(err));
        if (!cancelled) { setError(err.message || tr("Gagal menyiapkan hasil.", { id: "Gagal menyiapkan hasil.", en: "Failed to prepare your result." })); window.dispatchEvent(new CustomEvent("popsnap:result-error", { detail: err.message || "Gagal menyiapkan hasil." })); }
      } finally { diag("hasil-ringkas", sum); if (!cancelled) setGenDone(true); }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  const mm = String(Math.floor(remaining / 60)).padStart(2, "0");
  const ss = String(remaining % 60).padStart(2, "0");
  const ICONS = { photo: Camera, live: Video, gif: Images };
  // Live / GIF yang masih dibuat tampil sebagai tombol redup (menyusul) supaya tamu tahu keduanya akan ada, bukan "kadang tidak ada"
  const livePending = !live && animating && R.live;
  const gifPending = !gif && (animating || gifBusy) && R.gif && (session.photosForTemplate.filter((i) => i != null).length >= 2 || (R.gifAllTakes !== false && (session.shots ?? []).filter(Boolean).length >= 2));
  const views = [["photo", tr("Foto", { id: "Foto", en: "Photo" })], ...(live ? [["live", "Live"]] : livePending ? [["live", "Live", true]] : []), ...(gif ? [["gif", "GIF"]] : gifPending ? [["gif", "GIF", true]] : [])];
  const activeView = views.some(([id]) => id === view) ? view : "photo";
  // Tampilan awal pilihan admin: pindah otomatis begitu tersedia, kecuali tamu sudah memilih sendiri
  useEffect(() => { if (!picked.current && (R.defaultView === "live" ? live : R.defaultView === "gif" ? gif : null)) setView(R.defaultView); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, gif]);
  // SATU QR / link untuk semuanya (halaman unduh berisi hasil template, GIF, video, foto mentah, klip). Tab Foto | GIF hanya mengganti tampilan.
  const qrUrl = shareUrl || session.downloadUrl;
  // Kode unik (10 karakter) untuk diketik di halaman galeri bila QR tidak terbaca; CS juga bisa mengirimnya lewat WhatsApp. Ditampilkan "K7M2 9QXH 4B".
  const shareCode = (() => { const m = String(qrUrl || "").match(/\/s\/([23456789A-HJ-NP-Z]{10})(?:[/?#]|$)/); return m ? `${m[1].slice(0, 4)} ${m[1].slice(4, 8)} ${m[1].slice(8)}` : null; })();
  // Posisi QR: kanan (desain) atau kiri (cerminkan seluruh tata letak). "bawah" memakai tata letak desain (kanan).
  const flip = sharing.iconsLocation === "left";
  const X = (x, w) => (flip && shape === "landscape" ? 1728 - x - w : x);

  // Panel QR (Done tepat di tengah bawah QR; tombol Foto | Live | GIF di tengah bawah kartu hasil)
  const PANEL = { x: P(X(864, 648), 260, 520), y: P(257, 1130, 330), w: P(648, 560), h: P(596, 520) };
  const fitStyle = { maxWidth: "100%", maxHeight: "100%", objectFit: "contain", display: "block" };
  const preview = !isPhoto ? (
    session.media?.kind === "video" ? (
      <video src={session.media.previewUrl} autoPlay loop muted playsInline controls style={{ ...fitStyle, borderRadius: 12 }} />
    ) : (
      <img src={session.media?.previewUrl} alt={tr("hasil", { id: "hasil", en: "result" })} style={{ ...fitStyle, borderRadius: 12 }} />
    )
  ) : activeView === "live" && live ? (
    live.kind === "video"
      ? <video src={live.previewUrl} autoPlay loop muted playsInline style={fitStyle} />
      : <img src={live.previewUrl} alt="Live" style={fitStyle} />
  ) : activeView === "gif" && gif ? (
    <img src={gif.previewUrl} alt="GIF" style={fitStyle} />
  ) : finalImage ? (
    <img src={finalImage} alt={tr("hasil akhir", { id: "hasil akhir", en: "final result" })} style={fitStyle} />
  ) : (
    <p style={{ color: "#9CA3AF", fontSize: U(28), textAlign: "center" }}>{tr("Merender hasil...", { id: "Merender hasil...", en: "Rendering your result..." })}</p>
  );
  // Foto: kotak 437x565, tepat di tengah kartu (foto 2:3 persis seperti desain, 378x565); mode lain boleh lebih besar
  const CW = P(1728, 1080, 1200); // lebar kanvas desain
  const box = previewOnly ? P({ x: 554, y: 150, w: 620, h: 700 }, { x: 160, y: 160, w: 760, h: 1300 }, { x: 320, y: 160, w: 560, h: 700 }) : portrait ? (isPhoto ? { x: 190, y: 200, w: 700, h: 780 } : { x: 180, y: 215, w: 720, h: 830 }) : shape === "square" ? (isPhoto ? { x: 60, y: 260, w: 390, h: 640 } : { x: 55, y: 250, w: 400, h: 660 }) : isPhoto ? { x: 215.5, y: 276, w: 437, h: 565 } : { x: 215, y: 207, w: 457, h: 703 };

  // Kartu hasil ikut bentuk template: template landscape -> kartu melebar, portrait -> kartu menjulang (posisi tengah desain dipertahankan)
  const card = previewOnly ? P({ x: 494, y: 90, w: 740, h: 820 }, { x: 100, y: 100, w: 880, h: 1420 }, { x: 260, y: 100, w: 680, h: 820 }) : { x: P(194.5, 150, 30), y: P(224.5, 170, 230), w: P(479, 780, 450), h: P(669, 840, 700) };
  const tpl = session.selectedTemplate;
  const ta = tpl?.canvasWidth && tpl?.canvasHeight ? tpl.canvasWidth / tpl.canvasHeight : null;
  let boxF = box, cardF = card;
  if (isPhoto && ta) {
    const k = ta >= box.w / box.h ? { w: box.w, h: box.w / ta } : { w: box.h * ta, h: box.h };
    boxF = { x: box.x + (box.w - k.w) / 2, y: box.y + (box.h - k.h) / 2, w: k.w, h: k.h };
    const design = shape === "landscape" && !previewOnly; // desain: foto 2:3 di kartu 479x669 (jarak 50 / 52)
    const padX = design ? 50 : (card.w - box.w) / 2, padY = design ? 52 : Math.min((card.h - box.h) / 2, padX);
    const w = k.w + padX * 2, h = k.h + padY * 2;
    cardF = { x: card.x + card.w / 2 - w / 2, y: card.y + card.h / 2 - h / 2, w, h };
  }

  // Baris bawah (mode preview): tombol Foto | Live | GIF dan DONE berdampingan, di tengah bawah kartu hasil
  const showTabs = isPhoto && views.length > 1;
  const tabsW = 150 * views.length, doneW = 220;
  const rowY = cardF.y + cardF.h + 24;
  const rowX = CW / 2 - tabsW / 2; // Foto | Live | GIF di tengah, DONE tepat di bawahnya
  const doneY = rowY + (showTabs ? 64 + 18 : 0);
  const belowY = doneY + (sharing.hideDone ? 0 : 64 + 16); // teks status / error di bawah DONE

  return (
    <div className="kiosk-screen strip-screen h-full w-full overflow-hidden" data-shape={shape}>
      <div className="absolute inset-0"><SesiDecor /></div>

      <div className={loading ? "strip-stage rl-hide" : "strip-stage"}>
        {loading && (() => {
          const chosen = (session.photosForTemplate ?? []).map((i) => (i == null ? null : session.shots[i])).filter(Boolean);
          const photos = (chosen.length ? chosen : session.shots).slice(0, 4);
          const steps = [{ id: "foto", done: !!finalImage }, ...(R.live ? [{ id: "live", done: !!live || genDone }] : []), ...(R.gif ? [{ id: "gif", done: !!gif || genDone }] : [])];
          return <ResultLoading photos={photos} mirror={!!session.editorState?.mirror} lang={sharing.thanksLang || "id"} steps={steps} CW={CW} CH={P(1117, 1800, 1200)} P={P} />;
        })()}
        {step === "main" && (<>
        {timeout > 0 && !hideQr && (
          <div className="pay-timer" role="timer" style={{ left: U(previewOnly ? CW / 2 - 95 : P(PANEL.x + PANEL.w / 2 - 95, 445, PANEL.x + PANEL.w / 2 - 95)), top: U(previewOnly ? P(24, 40, 28) : P(70, 112, 176)), width: U(190), height: U(54), fontSize: U(32) }}>{mm}.{ss}</div>
        )}

        {/* Kartu hasil */}
        <div style={{ left: U(shape === "landscape" && !previewOnly ? X(cardF.x, cardF.w) : cardF.x), top: U(cardF.y), width: U(cardF.w), height: U(cardF.h), background: "#fff", border: "3px solid #000", borderRadius: U(P(51.5, 72.5)), boxSizing: "border-box" }} />
        <div style={{ left: U(shape === "landscape" && !previewOnly ? X(boxF.x, boxF.w) : boxF.x), top: U(boxF.y), width: U(boxF.w), height: U(boxF.h), display: "flex", alignItems: "center", justifyContent: "center" }}>
          {preview}
        </div>

        {/* Judul */}
        {sharing.showLabels && !previewOnly && (
          <div className="pay-title" style={{ left: U(P(X(858, 675), 202, PANEL.x + PANEL.w / 2 - 320)), top: U(P(164, 36, 250)), width: U(P(675, 675, 640)), height: U(P(67, 69)), fontSize: U(40) }}>{tr("SCAN HERE TO GET YOUR FILE", { id: "PINDAI DI SINI UNTUK MENGAMBIL FILE ANDA", en: "SCAN HERE TO GET YOUR FILE" })}</div>
        )}

        {!previewOnly && (<>
        {/* Panel QR */}
        <div className="strip-panel" style={{ left: U(PANEL.x), top: U(PANEL.y), width: U(PANEL.w), height: U(PANEL.h) }} />
        <div className="strip-tray" style={{ left: U(P(X(882, 612), 276, 538)), top: U(PANEL.y + 18), width: U(P(612, 528)), height: U(P(560, 488)), borderRadius: U(85), display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", gap: U(14) }}>
          {error ? (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: U(24), padding: `0 ${U(60)}` }}>
              <p style={{ margin: 0, fontWeight: 700, fontSize: U(30), color: "rgb(var(--pop-pink-deep))" }}>{error}</p>
              <button onClick={() => setAttempt((n) => n + 1)} className="strip-btn" style={{ width: U(260), height: U(64), fontSize: U(30) }}>{tr("Coba lagi", { id: "Coba lagi", en: "Try again" })}</button>
            </div>
          ) : hideQr ? (
            <p style={{ margin: 0, fontWeight: 800, fontStyle: "italic", fontSize: U(38), color: "rgb(var(--pop-muted))", padding: `0 ${U(60)}` }}>{tr("Waktu download sudah berakhir", { id: "Waktu download sudah berakhir", en: "Download time has ended" })}</p>
          ) : qrUrl ? (
            <>
              <RoundedQR value={qrUrl} size={428} level="Q" rounded={sharing.qrStyle !== "square"} style={{ width: U(P(428, 380)), height: U(P(428, 380)) }} />
              {shareCode && <div style={{ fontFamily: "var(--pop-font-mono)", fontWeight: 700, fontSize: U(P(34, 30)), letterSpacing: ".06em", color: "rgb(var(--pop-dark))" }}>{shareCode}</div>}
            </>
          ) : (
            <p style={{ margin: 0, fontSize: U(32), fontStyle: "italic", color: "rgb(var(--pop-muted))" }}>{tr("Menyiapkan file...", { id: "Menyiapkan file...", en: "Preparing your files..." })}</p>
          )}
        </div>

        </>)}

        {/* Tombol tampilan: Foto | Live | GIF (muncul sesuai yang tersedia) */}
        {showTabs && (() => {
          const w = 150 * views.length, seg = 100 / views.length, idx = views.findIndex(([id]) => id === activeView);
          const tabX = previewOnly ? rowX : (shape === "landscape" ? X(cardF.x, cardF.w) : cardF.x) + cardF.w / 2 - w / 2;
          return (
            <div style={{ left: U(tabX), top: U(cardF.y + cardF.h + 24), width: U(w), height: U(64), borderRadius: U(32), background: "#DBDBDB", overflow: "hidden" }}>
              <div style={{ position: "absolute", top: 0, height: "100%", width: `${seg}%`, left: `${idx * seg}%`, borderRadius: U(32), background: "rgb(var(--pop-pink))", transition: "left .2s ease" }} />
              {views.map(([id, label, pending], i) => (
                <button key={id} type="button" disabled={!!pending} onClick={() => { picked.current = true; setView(id); }}
                  style={{ opacity: pending ? 0.45 : 1, position: "absolute", top: 0, height: "100%", left: `${i * seg}%`, width: `${seg}%`, background: "transparent", border: 0, padding: 0, color: "#fff", fontStyle: "italic", fontWeight: 800, fontSize: U(30), display: "flex", alignItems: "center", justifyContent: "center", gap: U(8) }}>{React.createElement(ICONS[id], { "aria-hidden": true, strokeWidth: 2.2, style: { width: U(30), height: U(30) } })}{label}</button>
              ))}
            </div>
          );
        })()}

        {animating && (
          <p style={{ left: U(previewOnly ? CW / 2 - 300 : PANEL.x), top: U(previewOnly ? belowY : P(1004, 1750, 1030)), margin: 0, fontSize: U(P(24, 22)), fontStyle: "italic", color: previewOnly ? "#fff" : "rgb(var(--pop-muted))", width: U(previewOnly ? 600 : PANEL.w), textAlign: "center" }}>{previewOnly ? tr("Membuat video Live & GIF…", { id: "Membuat video Live & GIF…", en: "Making Live video & GIF…" }) : tr("Membuat video Live & GIF… QR sudah bisa dipindai, file menyusul di halaman unduh.", { id: "Membuat video Live & GIF… QR sudah bisa dipindai, file menyusul di halaman unduh.", en: "Making Live video & GIF… You can scan the QR now, files will follow on the download page." })}</p>
        )}

        {/* Tombol akhir (desain): Add Print (merah) + Finish (hijau) berdampingan di bawah QR */}
        {(() => {
          const showRetry = canPrint && owed > 0 && !!finalImage; // cetak ulang gratis untuk lembar yang sudah dibayar
          const showAdd = showRetry || canPrint && pcfg.showButton && !!finalImage && printPayOpts.length > 0; // gratis = selalu; berbayar = ada cara bayar yang bisa dipakai (QRIS butuh internet, tunai tidak)
          const showFin = !sharing.hideDone;
          const aw = P(297, 250), fw = P(260, 220), bh = P(69, 64), gap = P(103, 40), fs = P(40, 34);
          const total = (showAdd ? aw : 0) + (showAdd && showFin ? gap : 0) + (showFin ? fw : 0);
          const cx = previewOnly ? CW / 2 : PANEL.x + PANEL.w / 2;
          const y = previewOnly ? doneY : P(885, 1676, 954);
          const x0 = cx - total / 2;
          return (<>
            {showAdd && <button type="button" className="strip-btn" onClick={() => (showRetry ? doPrint(owed, owed) : openAddPrint())}
              style={{ left: U(x0), top: U(y), width: U(aw), height: U(bh), fontSize: U(showRetry ? fs - 8 : fs), background: "rgb(var(--pop-pink))", color: "#fff" }}>{showRetry ? tr("Cetak ulang {n}×", { id: "Cetak ulang {n}×", en: "Reprint {n}×" }, { n: owed }) : tr("Add Print", { id: "Tambah Cetak", en: "Add Print" })}</button>}
            {showFin && <button type="button" className="strip-btn" onClick={() => dispatch({ type: "DONE" })}
              style={{ left: U(x0 + (showAdd ? aw + gap : 0)), top: U(y), width: U(fw), height: U(bh), fontSize: U(fs), background: "#ABDBAB", color: "#565656" }}>{tr("Finish", { id: "Selesai", en: "Finish" })}</button>}
            {!printMsg && printWarn && <p style={{ left: U(cx - 300), top: U(y + bh + 14), width: U(600), margin: 0, textAlign: "center", fontSize: U(24), fontStyle: "italic", fontWeight: 700, color: "#ffd0d0", textShadow: "0 1px 3px rgba(0,0,0,.4)" }}>{printWarn}</p>}
            {staffWarn && <div role="status" style={{ position: "fixed", left: 10, bottom: 8, maxWidth: "60vw", fontSize: 13, color: "#ffe9a8", background: "rgba(0,0,0,.55)", padding: "4px 8px", borderRadius: 6, zIndex: 5, pointerEvents: "none" }}>⚠ Info staf: {staffWarn}</div>}
            {printMsg && <p style={{ left: U(cx - 300), top: U(y + bh + 14), width: U(600), margin: 0, textAlign: "center", fontSize: U(24), fontStyle: "italic", fontWeight: 700, color: printMsg.err ? "#ffd0d0" : "#fff", textShadow: "0 1px 3px rgba(0,0,0,.4)" }}>{printMsg.t}</p>}
          </>);
        })()}
        {sharing.thanksOn !== false && !(previewOnly && error) && !printMsg && !(animating && !previewOnly) && (() => {
          const both = sharing.thanksLang === "both";
          const side = shape === "landscape" && previewOnly; // layar lebar: teks di samping kartu hasil (di bawah tombol Done tidak muat)
          const sideX = cardF.x + cardF.w + 50;
          // Mode QR: ucapan di bawah tombol Finish. Layar tegak sisa ruangnya sempit -> hanya judul ucapan, satu baris.
          const qrMode = !previewOnly;
          const qrCx = PANEL.x + PANEL.w / 2, qrW = Math.min(820, 2 * (CW - qrCx) - 30, 2 * qrCx - 30), qrTop = P(885, 1676, 954) + P(69, 64) + 16;
          const slim = qrMode && shape !== "landscape";
          const OLD_OFF = "Koneksi internet sedang terputus. Foto Anda akan dikirim oleh tim kami lewat WhatsApp.";
          const msg = offline ? (!sharing.offlineText || sharing.offlineText === OLD_OFF ? tr("Koneksi internet sedang terputus. Hasil foto akan kami kirim melalui WhatsApp.", { id: "Koneksi internet sedang terputus. Hasil foto akan kami kirim melalui WhatsApp.", en: "The internet connection is down. We will send your photos via WhatsApp." }) : sharing.offlineText) : (sharing.thanksText ?? "");
          const msgEn = offline ? sharing.offlineTextEn : sharing.thanksTextEn;
          const shadow = "0 1px 3px rgba(0,0,0,.4)";
          return (
            <div style={{ ...(side ? { left: U(sideX), top: U(cardF.y + cardF.h / 2 - 90), width: U(CW - 40 - sideX) } : qrMode ? { left: U(qrCx - qrW / 2), top: U(qrTop), width: U(qrW) } : { left: U(CW / 2 - 440), top: U(Math.min(belowY + 8 + (animating && previewOnly ? 40 : 0), P(1117, 1800, 1200) - (both ? 175 : 105))), width: U(880) }), textAlign: "center", color: "#fff", textShadow: shadow, display: "flex", flexDirection: "column", gap: U(6) }}>
              {sharing.thanksTitle && <p style={{ margin: 0, fontSize: U(slim ? 28 : P(34, 30)), fontWeight: 800, fontStyle: "italic", whiteSpace: slim ? "nowrap" : undefined }}>{sharing.thanksTitle}</p>}
              {msg && !slim && !(qrMode && both) && <p style={{ margin: 0, fontSize: U(P(28, 25)), fontWeight: 600 }}>{msg}</p>}
              {both && !slim && (sharing.thanksTitleEn || (!qrMode && msgEn)) && (
                <div style={{ marginTop: U(8), opacity: .88 }}>
                  {sharing.thanksTitleEn && <p style={{ margin: 0, fontSize: U(P(24, 21)), fontWeight: 700, fontStyle: "italic" }}>{sharing.thanksTitleEn}</p>}
                  {msgEn && !qrMode && <p style={{ margin: 0, fontSize: U(P(22, 19)), fontWeight: 500 }}>{msgEn}</p>}
                </div>
              )}
            </div>
          );
        })()}
        {previewOnly && error && (
          <div style={{ left: U(CW / 2 - 300), top: U(belowY), width: U(600), textAlign: "center", color: "#fff", fontWeight: 700, fontSize: U(26) }}>
            {error} <button onClick={() => setAttempt((n) => n + 1)} className="strip-btn" style={{ width: U(200), height: U(54), fontSize: U(26), marginLeft: U(12) }}>{tr("Coba lagi", { id: "Coba lagi", en: "Try again" })}</button>
          </div>
        )}
        </>)}

        {/* ===== Add Print: pilih jumlah salinan (desain "ADD PRINT  − n +  NEXT") ===== */}
        {step === "copies" && (() => {
          const CH = P(1117, 1800, 1200), pw = P(882, 820), ph = 321;
          const x0 = CW / 2 - pw / 2, y0 = CH / 2 - 197.5;
          const pillW = pw - 303, pillX = x0 + (pw - pillW) / 2, maxN = Math.max(1, Math.min(pcfg.copies || 1, room ?? 9));
          const circle = { position: "absolute", width: U(68), height: U(68), padding: 0, borderRadius: "50%", fontSize: U(60), lineHeight: 1, display: "flex", alignItems: "center", justifyContent: "center", background: "rgb(var(--pop-pink))", color: "#fff" };
          const total = (pcfg.price || 0) * copiesN;
          return (<>
            <div className="strip-panel" style={{ left: U(x0), top: U(y0), width: U(pw), height: U(ph), borderRadius: U(57) }} />
            <div className="pay-title" style={{ left: U(x0 + (pw - (pw - 207)) / 2), top: U(y0 + 43), width: U(pw - 207), height: U(67), fontSize: U(40) }}>{tr("ADD PRINT", { id: "TAMBAH CETAK", en: "ADD PRINT" })}</div>
            <div className="strip-tray" style={{ left: U(pillX), top: U(y0 + 138), width: U(pillW), height: U(120), borderRadius: U(60), display: "flex", alignItems: "center", justifyContent: "center", fontSize: U(110), fontWeight: 800, color: "#000" }}>{copiesN}</div>
            <button type="button" className="strip-btn" aria-label={tr("Kurangi", { id: "Kurangi", en: "Decrease" })} disabled={copiesN <= 1} onClick={() => setCopiesN((n) => Math.max(1, n - 1))} style={{ ...circle, left: U(pillX - 35), top: U(y0 + 168), opacity: copiesN <= 1 ? 0.55 : 1 }}>−</button>
            <button type="button" className="strip-btn" aria-label={tr("Tambah", { id: "Tambah", en: "Increase" })} disabled={copiesN >= maxN} onClick={() => setCopiesN((n) => Math.min(maxN, n + 1))} style={{ ...circle, left: U(pillX + pillW - 34), top: U(y0 + 168), opacity: copiesN >= maxN ? 0.55 : 1 }}>+</button>
            <p style={{ left: U(x0), top: U(y0 + 268), width: U(pw), margin: 0, textAlign: "center", fontSize: U(30), fontStyle: "italic", fontWeight: 800, color: "#000" }}>
              {pcfg.price > 0 ? tr("{n} lembar × Rp {price} = Rp {total}", { id: "{n} lembar × Rp {price} = Rp {total}", en: "{n} sheets × Rp {price} = Rp {total}" }, { n: copiesN, price: Number(pcfg.price).toLocaleString("id-ID"), total: Number(total).toLocaleString("id-ID") }) : tr("Gratis", { id: "Gratis", en: "Free" })}
            </p>
            <button type="button" className="strip-btn" onClick={() => addPrint(copiesN)} style={{ left: U(CW / 2 - 90), top: U(y0 + 368), width: U(180), height: U(63), fontSize: U(36), background: "rgb(var(--pop-pink))", color: "#fff" }}>{tr("NEXT", { id: "LANJUT", en: "NEXT" })}</button>
            <button type="button" onClick={() => setStep("main")} style={{ left: U(CW / 2 - 150), top: U(y0 + 368 + 63 + 22), width: U(300), height: U(50), background: "transparent", border: 0, color: "#fff", fontSize: U(28), fontStyle: "italic", fontWeight: 700, textDecoration: "underline" }}>{tr("Kembali", { id: "Kembali", en: "Back" })}</button>
          </>);
        })()}

        {/* ===== Add Print: pilih cara bayar (QRIS / tunai) bila dua-duanya aktif ===== */}
        {chooseFor !== null && step === "copies" && (() => {
          const CH = P(1117, 1800, 1200), pw = P(882, 820), ph = 321;
          const x0 = CW / 2 - pw / 2, y0 = CH / 2 - 197.5, total = (pcfg.price || 0) * chooseFor;
          return (<>
            <div className="strip-panel" style={{ left: U(x0), top: U(y0), width: U(pw), height: U(ph), borderRadius: U(57) }} />
            <div className="pay-title" style={{ left: U(x0 + 52), top: U(y0 + 30), width: U(pw - 104), height: U(67), fontSize: U(40) }}>{tr("CARA BAYAR", { id: "CARA BAYAR", en: "PAYMENT METHOD" })}</div>
            <p style={{ left: U(x0), top: U(y0 + 108), width: U(pw), margin: 0, textAlign: "center", fontSize: U(30), fontStyle: "italic", fontWeight: 800, color: "#000" }}>{tr("{n} lembar = Rp {total}", { id: "{n} lembar = Rp {total}", en: "{n} sheets = Rp {total}" }, { n: chooseFor, total: Number(total).toLocaleString("id-ID") })}</p>
            <button type="button" className="strip-btn" onClick={() => { const n = chooseFor; setChooseFor(null); startQris(n); }} style={{ left: U(x0 + 60), top: U(y0 + 190), width: U(pw / 2 - 90), height: U(80), fontSize: U(40), background: "rgb(var(--pop-pink))", color: "#fff" }}>QRIS</button>
            <button type="button" className="strip-btn" onClick={() => { const n = chooseFor; setChooseFor(null); setCashFor(n); }} style={{ left: U(x0 + pw / 2 + 30), top: U(y0 + 190), width: U(pw / 2 - 90), height: U(80), fontSize: U(40), background: "#ABDBAB", color: "#565656" }}>{tr("TUNAI", { id: "TUNAI", en: "CASH" })}</button>
            <button type="button" onClick={() => setChooseFor(null)} style={{ left: U(CW / 2 - 150), top: U(y0 + ph + 22), width: U(300), height: U(50), background: "transparent", border: 0, color: "#fff", fontSize: U(28), fontStyle: "italic", fontWeight: 700, textDecoration: "underline" }}>{tr("Kembali", { id: "Kembali", en: "Back" })}</button>
          </>);
        })()}

        {/* ===== Add Print TUNAI: staf memasukkan PIN kasir sesudah menerima uang ===== */}
        {cashFor !== null && createPortal(
          <PinModal
            title={tr("Tunai Rp {amt} untuk {n} lembar. Staf: masukkan PIN kasir setelah menerima uang", { id: "Tunai Rp {amt} untuk {n} lembar. Staf: masukkan PIN kasir setelah menerima uang", en: "Cash Rp {amt} for {n} sheets. Staff: enter the cashier PIN after receiving the money" }, { amt: Number((pcfg.price || 0) * cashFor).toLocaleString("id-ID"), n: cashFor })}
            confirmLabel={tr("Konfirmasi", { id: "Konfirmasi", en: "Confirm" })}
            idleCancelMs={120000}
            verify={async (pin) => { try { await confirmCashPrint({ copies: cashFor, sessionId: session.sessionId, pin }); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; } }}
            onSuccess={() => { const n = cashFor; setCashFor(null); setStep("main"); doPrint(n, n); }}
            onCancel={() => setCashFor(null)}
          />, document.body)}

        {/* ===== Add Print: bayar QRIS (desain "SCAN HERE TO PAY ADD PRINT") ===== */}
        {step === "pay" && pay && (() => {
          const CH = P(1117, 1800, 1200), dy = CH / 2 - 558.5, px = CW / 2 - 324;
          const qrSize = 430;
          return (<>
            <div className="pay-title" style={{ left: U(CW / 2 - 337.5), top: U(164 + dy), width: U(675), height: U(67), fontSize: U(40) }}>{tr("SCAN HERE TO PAY ADD PRINT", { id: "PINDAI DI SINI UNTUK BAYAR TAMBAH CETAK", en: "SCAN HERE TO PAY ADD PRINT" })}</div>
            <div className="strip-panel" style={{ left: U(px), top: U(257 + dy), width: U(648), height: U(596), borderRadius: 0 }} />
            <div className="strip-tray" style={{ left: U(px + 18), top: U(275 + dy), width: U(612), height: U(560), borderRadius: U(85), display: "flex", alignItems: "center", justifyContent: "center", textAlign: "center" }}>
              {pay.error ? (
                <p style={{ margin: 0, padding: `0 ${U(70)}`, fontSize: U(32), fontWeight: 700, color: "rgb(var(--pop-pink-deep))" }}>{pay.error}</p>
              ) : pay.qrImageUrl ? (
                <img src={pay.qrImageUrl} alt="QRIS" style={{ width: U(qrSize), height: U(qrSize), objectFit: "contain" }} draggable={false} />
              ) : pay.qrString ? (
                <div style={{ width: U(qrSize), height: U(qrSize) }}><QRCodeSVG value={pay.qrString} style={{ width: "100%", height: "100%" }} /></div>
              ) : (
                <p style={{ margin: 0, fontSize: U(32), fontStyle: "italic", fontWeight: 700, color: "rgb(var(--pop-muted))" }}>{tr("Menyiapkan QRIS…", { id: "Menyiapkan QRIS…", en: "Preparing QRIS…" })}</p>
              )}
            </div>
            <button type="button" className="strip-btn" onClick={() => { cancelPay(); setStep("copies"); }} style={{ left: U(CW / 2 - 330), top: U(885 + dy), width: U(297), height: U(69), fontSize: U(40), background: "rgb(var(--pop-pink))", color: "#fff" }}>{tr("Add Print", { id: "Tambah Cetak", en: "Add Print" })}</button>
            <button type="button" className="strip-btn" onClick={() => { cancelPay(); dispatch({ type: "DONE" }); }} style={{ left: U(CW / 2 + 70), top: U(885 + dy), width: U(260), height: U(69), fontSize: U(40), background: "#ABDBAB", color: "#565656" }}>{tr("Finish", { id: "Selesai", en: "Finish" })}</button>
            <p style={{ left: U(CW / 2 - Math.min(CW - 80, 1100) / 2), top: U(972 + dy), width: U(Math.min(CW - 80, 1100)), margin: 0, textAlign: "center", fontSize: U(26), fontStyle: "italic", fontWeight: 700, color: "#fff", textShadow: "0 1px 3px rgba(0,0,0,.4)" }}>
              {tr("{n} salinan · Rp {amt}", { id: "{n} salinan · Rp {amt}", en: "{n} copies · Rp {amt}" }, { n: pay.copies, amt: Number(pay.amount).toLocaleString("id-ID") })}{pay.error ? "" : tr(" · otomatis tercetak setelah lunas ({left} dtk)", { id: " · otomatis tercetak setelah lunas ({left} dtk)", en: " · prints automatically once paid ({left} s)" }, { left: pay.left })}
            </p>
          </>);
        })()}
      </div>
    </div>
  );
}
