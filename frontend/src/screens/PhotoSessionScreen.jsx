import React, { useCallback, useEffect, useRef, useState } from "react";
import appConfig from "../config/appConfig";
import useCountdown from "../hooks/useCountdown";
import useCamera from "../hooks/useCamera";
import useShotSequence from "../hooks/useShotSequence";
import LiveView from "../components/LiveView";
import CountdownOverlay from "../components/CountdownOverlay";
import SesiDecor from "../components/SesiDecor";
import { Camera } from "lucide-react";
import { useTr } from "../i18n";

// Rata-rata kecerahan (0-255) sebuah gambar kecil — untuk menyamakan live view dengan hasil jepret
function lumaOfCanvas(c) {
  if (!c) return 0;
  const d = c.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  return sum / (d.length / 4);
}
async function lumaOfImage(src) {
  const img = new Image();
  img.src = src;
  await img.decode();
  const k = 48 / Math.max(img.naturalWidth, 1);
  const c = document.createElement("canvas");
  c.width = 48; c.height = Math.max(1, Math.round(img.naturalHeight * k));
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return lumaOfCanvas(c);
}
import BrandLogo from "../components/BrandLogo";
import { photoSlotPlan } from "../utils/templatePhotos";
import ShotThumb, { THUMB_MODES, shapeStyle } from "../components/ShotThumb";
import useClipRecorder from "../hooks/useClipRecorder";
import { clearClips } from "../utils/clipStore";
import useShape from "../hooks/useShape";
import { autoLightPhoto } from "../utils/photoLight";
import { diag } from "../services/diag";
import PinModal from "../components/PinModal";
import { canChangeFrame } from "../state/sessionMachine";
import { backupShot, backupClip } from "../services/sessionService";


// Satuan desain: 1 = 1px pada kanvas 1728x1117 (lihat .strip-screen di index.css)
const U = (n) => `calc(var(--u) * ${n})`;
const reviewSeconds = () => appConfig.timers.review || 300; // lama pratinjau akhir (Admin > Umum > Check your photos & Retake) sebelum otomatis lanjut ke editor
const fmtT = (sec) => `${String(Math.floor(sec / 60)).padStart(2, "0")}.${String(sec % 60).padStart(2, "0")}`;

/**
 * Tahap 5: Sesi foto (ala dslrBooth, semua angka dari Admin > Pengaturan). Desain "sesi_foto".
 *  - Hitung mundur otomatis -> jepret -> foto tampil sebentar -> hitung mundur berikutnya, sampai jumlah foto terpenuhi.
 *  - Ketuk layar kamera ATAU tombol bulat = potret sekarang (melewati sisa hitung mundur).
 *  - Retake: ketuk foto di kiri/kanan layar (atau tombol Retake di pratinjau) -> foto baru menggantikan di posisi yang sama.
 *  - Setelah foto terakhir: pratinjau semua foto (kalau masih ada jatah retake) -> NEXT / habis waktu -> editor.
 *  - Timer sesi; kalau habis -> popup tambah waktu.
 *  - Tombol Batal (bisa disembunyikan), thumbnail (lokasi bisa diatur), crop live view sesuai slot pertama template.
 */
export default function PhotoSessionScreen({ session, dispatch, frameChoices = 0 }) {
  const tr = useTr();
  const shape = useShape(); // portrait 1080x1800 | square 1200x1200 | landscape 1728x1117
  const portrait = shape === "portrait";
  const stacked = shape !== "landscape"; // portrait & square: kamera di atas, thumbnail di bawahnya
  const V = (l, p, q) => (portrait ? p : shape === "square" ? q : l);
  const s = appConfig.settings ?? {};
  const cap = s.display?.capture ?? {};
  const { totalShots, maxRetakes } = appConfig.photoSession;
  const camera = useCamera(session.orientation);
  // Template animasi: rekam momen sebelum & sesudah tiap jepretan (klip per foto) — lihat hooks/useClipRecorder.js
  const animCfg = s.animated ?? {};
  const recordClips = (s.result?.live ?? true) !== false; // Live = fitur sendiri (Admin > GIF & Video > Hasil Akhir), tidak tergantung template
  const clipBackupOn = (s.general?.clipBackup ?? true) !== false;
  const recorder = useClipRecorder({
    onClipDone: (clipBackupOn ? (idx, clip) => backupClip(session.sessionId, idx, clip) : undefined),
    enabled: recordClips && camera.ready,
    grab: camera.grabCanvas,
    cfg: { secondsBefore: animCfg.secondsBefore ?? 3, secondsAfter: animCfg.secondsAfter ?? 4, fps: animCfg.fps ?? 10, clipWidth: animCfg.clipWidth ?? 640, look: { brightness: animCfg.liveBrightness ?? 100, contrast: animCfg.liveContrast ?? 100, sharpness: animCfg.liveSharpness ?? 0 } },
  });
  const shotIndexNow = useRef(0);
  const capN = useRef(0); // nomor tangkapan (naik terus, retake tidak menimpa) untuk salinan pengaman di disk
  shotIndexNow.current = session.retakeAt ?? session.shots.length;
  // Sesi baru (belum ada foto): buang klip sisa sesi sebelumnya
  useEffect(() => { if (session.shots.length === 0) clearClips(); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const mirror = !!session.editorState?.mirror; // pilihan tamu; foto mentah tetap asli, dibalik saat tampil & saat hasil dibuat
  const mirrorStyle = mirror ? { transform: "scaleX(-1)" } : undefined;
  const [showTimeoutPopup, setShowTimeoutPopup] = useState(false);
  const [extendedOnce, setExtendedOnce] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [frameAsk, setFrameAsk] = useState(false);   // konfirmasi "Ganti Bingkai"
  const [emergency, setEmergency] = useState(null);  // null | "pin" (minta PIN staf) | "menu" (pilihan staf)
  // Sudah sampai halaman "Check your photos" sekali: sejak itu sesi tidak bisa dibatalkan lagi; Batal saat retake = kembali ke halaman check
  const reviewReached = !!session.reviewReached;
  const [previewIdx, setPreviewIdx] = useState(null); // nomor foto yang sedang dilihat besar (ketuk thumbnail)
  const allowFrame = cap.frameChange !== false && frameChoices > 0 && canChangeFrame(session);
  // Popup yang menahan sesi (ganti bingkai / menu darurat) menutup sendiri kalau ditinggal 60 detik, supaya hitung mundur sesi tidak tertahan selamanya
  useEffect(() => {
    if (!frameAsk && emergency !== "menu") return undefined;
    const t = setTimeout(() => { setFrameAsk(false); setEmergency(null); }, 60000);
    return () => clearTimeout(t);
  }, [frameAsk, emergency]);
  const needed = session.shotIndex < totalShots;
  const paused = showTimeoutPopup || confirmCancel || frameAsk || emergency !== null || previewIdx !== null;


  // Mode ketuk: "all" = tiap foto diketuk; "first" = ketuk sekali di foto pertama (atau saat retake), sisanya otomatis
  const scopeFirst = cap.manualTrigger !== false && cap.manualScope === "first";
  // 'Foto pertama saja': ketuk sekali di foto pertama ATAU saat foto ulang (retake: tamu perlu bersiap lagi); foto berikutnya otomatis.
  const manualNow = cap.manualTrigger !== false && (!scopeFirst || session.shots.length === 0 || session.retakeAt != null);
  // Nama kelas ditulis utuh (bukan disusun `sess-capture--${hint}`): Tailwind v4 membuang kelas @layer components yang tidak ditemukan
  // utuh di kode sumber, sehingga animasi tidak pernah ikut terbuat.
  const hint = cap.captureHint ?? "pulse";
  const BTN_HINT = { pulse: "sess-capture--pulse", bounce: "sess-capture--bounce", wiggle: "sess-capture--wiggle" }[hint] ?? "";
  const TXT_HINT = { pulse: "sess-hint--pulse", bounce: "sess-hint--bounce", wiggle: "sess-hint--wiggle" }[hint] ?? "";
  const seq = useShotSequence({
    active: camera.ready && !paused,
    needed,
    shotCount: session.shots.length,
    manual: manualNow,
    autoSequence: cap.autoSequence !== false || scopeFirst,
    autoTrigger: s.camera?.autoTrigger !== false,
    countdownFirst: cap.countdownFirst ?? 5,
    countdownOthers: cap.countdownOthers ?? 3,
    displaySeconds: cap.displayPhotoSeconds ?? 2,
    pauseSeconds: cap.pauseSeconds ?? 3,
    capture: async () => {
      recorder.mark(shotIndexNow.current);
      let photo = await camera.capture();
      // Auto cahaya FOTO (pengaturan sendiri, terpisah dari live view): geser kecerahan foto ke target
      if (photo && s.camera?.photoLight?.auto) photo = (await autoLightPhoto(photo, s.camera.photoLight)).photo;
      // live view belajar "seterang apa hasil foto" (dipakai kecerahan otomatis, lihat useCamera)
      if (photo) lumaOfImage(photo).then((l) => camera.learnPhotoLuma(l)).catch(() => {});
      return photo;
    },
    onCaptured: (photo) => { backupShot(session.sessionId, ++capN.current, photo, session.selectedTemplate?.id, shotIndexNow.current); dispatch({ type: "CAPTURE_SHOT", payload: { photo } }); },
  });

  // Waktu sesi hanya berjalan saat kita MENUNGGU tamu (menunggu ketukan / diam). Saat hitung mundur, kilatan, tampil foto, dan jeda
  // (kamera yang bekerja) waktu berhenti -> kamera lambat tidak memakan waktu tamu, dan foto yang sedang berjalan selalu diselesaikan
  // dulu: popup "waktu habis" baru muncul setelah itu, sebelum foto berikutnya dimulai.
  const onTimeUp = useCallback(() => setShowTimeoutPopup(true), []);
  useEffect(() => { diag("sesi-fase", { fase: seq.phase, foto: session.shots.length }); }, [seq.phase]); // eslint-disable-line react-hooks/exhaustive-deps
  const waitingForGuest = seq.phase === "idle" || seq.phase === "await";
  const { remaining, addSeconds } = useCountdown(appConfig.timers.photoSession, onTimeUp, needed && !showTimeoutPopup && waitingForGuest);

  function handleRetake(index) {
    if (session.retakesUsed >= maxRetakes || session.retakeAt != null) return;
    setPreviewIdx(null);
    dispatch({ type: "RETAKE_SHOT", payload: { index } });
  }

  // Crop live view sesuai bentuk slot foto pertama di template (supaya orang tahu persis bagian yang akan tercetak)
  const tpl = session.selectedTemplate;
  const plan = tpl ? photoSlotPlan(tpl.layers ?? []) : null;
  // Slot untuk foto ke-k (urutan foto = photoOrder terkecil dulu), bukan sekadar layer pertama di daftar
  const slotOf = (k) => (plan ? plan.slots.find((l) => plan.indexByLayer.get(l.id) === k) ?? plan.slots[0] ?? null : null);
  const slotARof = (l) => (l && l.heightPct > 0 && tpl.canvasHeight > 0 ? (l.widthPct * tpl.canvasWidth) / (l.heightPct * tpl.canvasHeight) : null);
  const firstSlot = slotOf(0);
  const aspect = firstSlot
    ? (firstSlot.widthPct * tpl.canvasWidth) / (firstSlot.heightPct * tpl.canvasHeight)
    : session.orientation === "portrait" ? 9 / 16 : 16 / 9;

  const retakesLeft = Math.max(0, maxRetakes - session.retakesUsed);
  const retakeAt = session.retakeAt ?? null;
  const allDone = session.shots.length >= totalShots;
  const busyPhase = seq.phase === "flash" || seq.phase === "review";
  // Pratinjau semua foto di akhir sesi: hanya kalau memang masih ada retake yang bisa dipakai
  const checkPhotosOn = appConfig.settings?.general?.checkPhotos !== false; // false = tanpa layar "Check your photos"
  const reviewing = allDone && retakesLeft > 0 && checkPhotosOn && !busyPhase && !confirmCancel && !showTimeoutPopup;

  // Semua foto sudah ada & tidak ada retake lagi -> langsung ke editor
  useEffect(() => {
    if (allDone && (retakesLeft <= 0 || !checkPhotosOn) && !busyPhase && !paused) dispatch({ type: "FORCE_TO_EDITOR" });
  }, [allDone, retakesLeft, checkPhotosOn, busyPhase, paused, dispatch]);

  useEffect(() => { if (allDone && !session.reviewReached) dispatch({ type: "MERGE", payload: { reviewReached: true } }); }, [allDone, session.reviewReached, dispatch]);

  // Waktu pratinjau akhir (otomatis lanjut ke editor)
  const [reviewLeft, setReviewLeft] = useState(reviewSeconds);
  useEffect(() => {
    if (!reviewing || previewIdx !== null) return;
    setReviewLeft((v) => (v <= 0 ? reviewSeconds() : v));
    const t = setInterval(() => setReviewLeft((v) => v - 1), 1000);
    return () => clearInterval(t);
  }, [reviewing, previewIdx]);
  useEffect(() => {
    if (reviewing && reviewLeft <= 0) dispatch({ type: "FORCE_TO_EDITOR" });
  }, [reviewing, reviewLeft, dispatch]);

  // Rasio kamera asli (dilaporkan LiveView): bingkai menampilkan SELURUH pandangan kamera, tidak dipotong
  const [camAspect, setCamAspect] = useState(null);
  const [lastAR, setLastAR] = useState(null); // rasio foto yang barusan dijepret (layar 'foto barusan')
  const [shotAR, setShotAR] = useState(null); // rasio foto hasil jepret (dilaporkan thumbnail): bisa beda dari live view (mis. HDMI 16:9 vs foto 3:2)
  // "Bentuk bingkai" (Admin > Kamera): bawaan = ikuti MODE KAMERA (landscape/portrait sesuai orientasi & rotasi kamera, tampil utuh); opsional = potong sesuai slot template
  // frameMode: camera = ikut kamera | template = ikut slot | screen = penuhi area layar (portrait/persegi: kotak lebih tinggi, kamera dipotong)
  const lvCfg = s.camera?.liveView ?? {};
  const frameMode = lvCfg.frameMode ?? (lvCfg.fitTemplate ? "template" : "camera");
  const fitTpl = frameMode === "template" && !!firstSlot;
  const fillArea = frameMode === "screen" && shape !== "landscape";

  // Kotak kamera: muat di area desain 1275x850, rasio mengikuti crop
  const FW = V(1275, 960, 1000), FH = V(830, 1000, 580); // tinggi dikurangi supaya ada jarak dari tombol potret & logo di atas
  const fit = (ar, maxW, maxH) => (ar >= maxW / maxH ? { w: maxW, h: maxW / ar } : { w: maxH * ar, h: maxH });

  // Foto per posisi (saat retake berjalan, posisi yang diulang tampil kosong, sisanya tidak bergeser)
  const slotShot = (p) => (retakeAt == null ? session.shots[p] : p < retakeAt ? session.shots[p] : p === retakeAt ? undefined : session.shots[p - 1]);
  const nextSlot = retakeAt ?? session.shots.length;
  const canRetake = retakesLeft > 0 && retakeAt == null && !busyPhase;

  // Thumbnail kiri/kanan layar (pratinjau hasil): separuh kiri, separuh kanan
  const GAP = 14;
  // Landscape: dua kolom (kiri/kanan) berisi separuh-separuh. Portrait: dua baris di bawah kamera.
  const rows = Math.ceil(totalShots / 2);
  // Bentuk thumbnail (Admin > Kamera): hanya tampilan pratinjau, tidak mengubah foto / hasil akhir
  const thumbMode = THUMB_MODES.includes(lvCfg.thumbMode) ? lvCfg.thumbMode : "ratio";
  const shaped = thumbMode === "shape" || thumbMode === "each";
  const photoAR = shotAR || camAspect || 1.5;
  // Slot template berbeda rasio / bentuk: kotak foto otomatis ikut slotnya masing-masing (kalau tidak, potongan di thumbnail beda dari hasil akhir)
  const slotsDiffer = totalShots > 1 && Array.from({ length: totalShots }, (_, p) => p).some((p) => {
    const a = slotOf(p), b = slotOf(0);
    return a && b && (Math.abs((slotARof(a) || 0) - (slotARof(b) || 0)) > 0.02 || (a.shapeKind || "rect") !== (b.shapeKind || "rect"));
  });
  const perSlot = thumbMode === "each" || (slotsDiffer && (thumbMode === "ratio" || thumbMode === "shape"));
  const slotFor = (p) => (perSlot ? slotOf(p) : slotOf(0));
  const kindOf = (p) => slotFor(p)?.shapeKind || "rect";
  const slotARat = (p) => slotARof(slotFor(p)) || aspect || 1.5;
  const arFor = (p) => (thumbMode === "frame" || thumbMode === "whole" ? photoAR : slotARat(p));
  const tileMaxW = stacked ? (FW - (Math.ceil(totalShots / 2) - 1) * GAP) / Math.ceil(totalShots / 2) : 170;
  const tileMaxH = stacked ? V(0, 190, 125) : (FH - (rows - 1) * GAP) / rows;
  const tileFor = (p) => fit(arFor(p), tileMaxW, tileMaxH);
  // Ukuran dasar tata letak = kotak terbesar (supaya blok kamera + thumbnail tidak bergeser antar sesi / mode)
  const tile = Array.from({ length: Math.max(1, totalShots) }, (_, p) => tileFor(p)).reduce((m, t) => ({ w: Math.max(m.w, t.w), h: Math.max(m.h, t.h) }), { w: 0, h: 0 });
  const blockGap = V(0, 60, 40), regionTop = V(0, 110, 90), regionH = V(0, 1450, 930);
  // Penuhi area layar: kotak kamera memakai sisa tinggi di atas dua baris thumbnail
  const areaH = stacked ? Math.max(300, regionH - blockGap - (2 * tile.h + GAP) - 40) : FH;
  // Penanda area template di live view mengikuti slot untuk foto BERIKUTNYA (slot bisa berbeda-beda rasionya)
  const guideAR = slotARof(slotOf(Math.min(nextSlot, Math.max(0, totalShots - 1)))) || aspect;
  const boxAspect = fitTpl ? aspect : fillArea ? FW / areaH : camAspect || 3 / 2;
  const frame = fillArea ? { w: FW, h: areaH } : fit(boxAspect, FW, FH);
  const renderTile = (p) => {
    const shot = slotShot(p);
    const t = tileFor(p);
    const emptyShape = shaped && kindOf(p) !== "star" ? shapeStyle(kindOf(p), t.w / t.h) : {};
    return (
      <button
        key={p}
        type="button"
        disabled={!shot || !canRetake}
        onClick={() => setPreviewIdx(p)}
        aria-label={shot ? tr("Foto {n}, ketuk untuk melihat besar / retake", { id: "Foto {n}, ketuk untuk melihat besar / retake", en: "Photo {n}, tap to enlarge / retake" }, { n: p + 1 }) : tr("Foto {n} belum diambil", { id: "Foto {n} belum diambil", en: "Photo {n} not taken yet" }, { n: p + 1 })}
        className={`sess-tile ${shot ? "is-filled" : ""} ${shot && shaped ? "is-shaped" : ""} ${p === nextSlot && needed ? "is-next" : ""}`}
        style={{ width: U(t.w), height: U(t.h), ...emptyShape }}
      >
        {shot
          ? <ShotThumb src={shot} mode={thumbMode} kind={kindOf(p)} slotAR={slotARat(p)} boxAR={t.w / t.h} mirror={mirror} U={U} onPhotoAR={setShotAR}
              retake={canRetake && !(shaped && kindOf(p) === "star") ? <span className="sess-tile__retake" style={{ fontSize: U(20), height: U(34) }}>{tr("↺ Retake", { id: "↺ Ulang", en: "↺ Retake" })}</span> : null} />
          : <span style={{ fontSize: U(34) }}>{p + 1}</span>}
        {shot && <span className="sess-tile__num" style={{ fontSize: U(20), width: U(34), height: U(34), zIndex: 2 }}>{p + 1}</span>}
      </button>
    );
  };
  // Portrait: kamera + dua baris thumbnail dipusatkan sebagai satu blok di antara baris atas (y 110) dan tombol bawah (y 1560)
  const tilesH = stacked ? 2 * tile.h + GAP : 0;
  const blockTop = stacked ? regionTop + (regionH - (frame.h + blockGap + tilesH)) / 2 : 0;
  const frameCenterY = stacked ? blockTop + frame.h / 2 : 0;
  const tilesTop = stacked ? blockTop + frame.h + blockGap : 0;
  const half = Math.ceil(totalShots / 2);
  const leftTiles = Array.from({ length: half }, (_, i) => i);
  const rightTiles = Array.from({ length: totalShots - half }, (_, i) => half + i);

  // Ketuk layar kamera / tombol bulat.
  //  - Mode manual: ketuk = mulai hitung mundur (kamera melebar penuh layar), lalu jepret. Ketukan saat hitung mundur diabaikan.
  //  - Mode otomatis (lama): ketuk = potret sekarang (melewati sisa hitung mundur).
  const manual = manualNow;
  const waiting = seq.phase === "idle" || seq.phase === "await";
  const canTap = camera.ready && needed && !busyPhase && !reviewing && !paused;
  const tap = () => {
    if (!canTap) return;
    if (manual) {
      if (seq.phase === "await") seq.shootNow();
      else if (seq.phase === "idle") seq.start();
    } else if (scopeFirst && seq.phase !== "await") return; // mode "ketuk sekali": ketukan saat hitung mundur otomatis diabaikan
    else seq.shootNow();
  };
  // Layar penuh hanya saat sesi pemotretan berjalan (hitung mundur / jepret); selebihnya di bingkai desain
  const fullscreen = seq.phase === "countdown" || seq.phase === "flash" || (seq.phase === "await" && !reviewing);

  const taken = Math.min(session.shots.length, totalShots);
  // Peringatan jelas 30 detik terakhir (tamu sering tidak melihat angka kecil di pojok)
  const warnTime = !reviewing && needed && !showTimeoutPopup && remaining > 0 && remaining <= 30;
  const timerText = fmtT(reviewing ? Math.max(0, reviewLeft) : remaining);

  // Pratinjau akhir: ukuran tile
  const rvCols = portrait ? 2 : shape === "square" ? (totalShots <= 4 ? 2 : 3) : Math.ceil(totalShots / 2); // persegi: kolom lebih sedikit supaya foto tidak mungil
  const rvRows = Math.ceil(totalShots / rvCols);
  const RV = { landscape: { px: 227, py: 110, pw: FW, ph: 840, tx: 245, ty: 128, tw: FW - 36, th: 804, ttl: { left: 552, top: 40 }, next: { left: 1534, top: 968 } },
    portrait: { px: 60, py: 200, pw: 960, ph: 1330, tx: 78, ty: 218, tw: 924, th: 1294, ttl: { left: 228, top: 120 }, next: { left: 832, top: 1716 } },
    square: { px: 100, py: 120, pw: 1000, ph: 960, tx: 118, ty: 138, tw: 964, th: 924, ttl: { left: 288, top: 36 }, next: { left: 338, top: 1111 } } }[shape];
  const sqRv = shape === "square" && reviewing; // pratinjau akhir di layar persegi: baris bawah dirapatkan (Take | NEXT | Mirror | Retake) agar tidak saling menimpa
  const rvMaxW = (RV.tw - 120 - (rvCols - 1) * 30) / rvCols, rvMaxH = (RV.th - 120 - (rvRows - 1) * 34) / rvRows - 54;
  const rvTileFor = (p) => fit(arFor(p), rvMaxW, rvMaxH);
  const rvTile = Array.from({ length: Math.max(1, totalShots) }, (_, p) => rvTileFor(p)).reduce((m, t) => ({ w: Math.max(m.w, t.w), h: Math.max(m.h, t.h) }), { w: 0, h: 0 });

  return (
    <div className="kiosk-screen strip-screen h-full w-full overflow-hidden" data-shape={shape}>
      {/* Dekorasi tertutup kamera saat penuh layar: disembunyikan agar render lebih ringan */}
      <div className="absolute inset-0" style={{ visibility: fullscreen ? "hidden" : "visible" }}><SesiDecor /></div>

      {/* Wadah kamera TUNGGAL: di bingkai desain saat menunggu, melebar penuh layar saat dipotret (video tidak ikut dimuat ulang) */}
      <div
        className={`sess-live ${fullscreen ? "is-full" : ""} ${fitTpl ? "is-fit" : ""}`}
        onClick={tap}
        style={{
          "--ar": boxAspect, "--fw": U(frame.w), "--fh": U(frame.h), "--yoff": U(stacked ? V(0, 900, 600) - frameCenterY : 50),
          visibility: reviewing ? "hidden" : "visible",
          cursor: canTap && waiting ? "pointer" : "default",
        }}
      >
        <LiveView camera={camera} aspect={boxAspect} crop={fitTpl || fillArea} fill onAspect={setCamAspect} mirror={mirror} guide={firstSlot && !fitTpl ? guideAR : null} />
        {camera.error && <p className="absolute inset-0 flex items-center justify-center text-center px-6 font-bold" style={{ color: "#FFD9DE", fontSize: U(30) }}>{camera.error}</p>}

        {seq.phase === "countdown" && <CountdownOverlay count={seq.count} label={tr("Foto {n} dari {total}", { id: "Foto {n} dari {total}", en: "Photo {n} of {total}" }, { n: Math.min(nextSlot + 1, totalShots), total: totalShots })} />}
        {seq.phase === "await" && <p className={`sess-hint sess-hint--big${TXT_HINT ? ` ${TXT_HINT}` : ""}`}>{tr("Ketuk layar untuk ambil foto", { id: "Ketuk layar untuk ambil foto", en: "Tap the screen to take a photo" })}</p>}
        {seq.phase === "flash" && (
          <div className="sess-flash absolute inset-0 flex items-center justify-center">
            {cap.sayCheeseImage ? <img src={cap.sayCheeseImage} alt="" className="max-h-full max-w-full object-contain" /> : <Camera aria-hidden="true" strokeWidth={1.6} color="#111" style={{ width: "min(22vw, 34vh)", height: "min(22vw, 34vh)" }} />}
          </div>
        )}
        {seq.phase === "review" && seq.lastPhoto && (
          <div className="absolute inset-0 bg-black flex items-center justify-center overflow-hidden" style={{ containerType: "size" }}>
            {(() => {
              // Foto barusan tampil SAMA dengan live view: kalau bingkai memotong (ikut slot / penuhi layar) foto dipotong "cover";
              // kalau tampil utuh, bagian di luar slot digelapkan + garis batas area slot (supaya tamu tahu yang akan tercetak).
              const rvGuide = slotARof(slotOf(Math.max(0, Math.min(session.shots.length - 1, totalShots - 1)))) || aspect;
              const crop = fitTpl || fillArea;
              const A = lastAR || photoAR;
              const boxIsSlot = crop && !!rvGuide && boxAspect > 0 && Math.abs(boxAspect / rvGuide - 1) < 0.03;
              const showGuide = !!rvGuide && !boxIsSlot && lvCfg.guide !== false && !!firstSlot;
              const vw = crop ? `max(100cqw, calc(100cqh * ${A}))` : `min(100cqw, calc(100cqh * ${A}))`;
              const gw = `min(${vw}, calc(${vw} / ${A} * ${rvGuide}))`, gh = `calc(${gw} / ${rvGuide})`;
              const x1 = `calc(50% - ${gw} / 2)`, x2 = `calc(50% + ${gw} / 2)`, y1 = `calc(50% - ${gh} / 2)`, y2 = `calc(50% + ${gh} / 2)`;
              return (
                <>
                  <img src={seq.lastPhoto} alt={tr("foto barusan", { id: "foto barusan", en: "photo just taken" })} draggable={false}
                    onLoad={(e) => { const i = e.currentTarget; if (i.naturalWidth && i.naturalHeight) setLastAR(i.naturalWidth / i.naturalHeight); }}
                    style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: crop ? "cover" : "contain", ...mirrorStyle }} />
                  {showGuide && (
                    <>
                      <div aria-hidden="true" style={{ position: "absolute", inset: 0, pointerEvents: "none", background: "rgba(0,0,0,.5)", clipPath: `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${x1} ${y1}, ${x1} ${y2}, ${x2} ${y2}, ${x2} ${y1}, ${x1} ${y1})` }} />
                      <div aria-hidden="true" style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%, -50%)", pointerEvents: "none", width: gw, aspectRatio: String(rvGuide), boxSizing: "border-box", border: "2px solid rgba(255,255,255,.9)", borderRadius: 6 }} />
                    </>
                  )}
                </>
              );
            })()}
            {retakesLeft > 0 && (
              <button
                onClick={(e) => { e.stopPropagation(); handleRetake(session.shots.length - 1); }}
                className="strip-btn"
                style={{ position: "absolute", left: "50%", bottom: U(28), transform: "translateX(-50%)", width: U(300), height: U(64), fontSize: U(28) }}
              >{tr("↺ RETAKE", { id: "↺ ULANG", en: "↺ RETAKE" })}</button>
            )}
          </div>
        )}
        {seq.phase === "wait" && !reviewing && (
          <p className="sess-hint" style={{ fontSize: U(28), bottom: U(40) }}>{tr("Bersiap, foto berikutnya sebentar lagi…", { id: "Bersiap, foto berikutnya sebentar lagi…", en: "Get ready, next photo coming up…" })}</p>
        )}
        {canTap && waiting && seq.phase === "idle" && !fullscreen && (!scopeFirst || manualNow) && (
          <p className={`sess-hint${TXT_HINT ? ` ${TXT_HINT}` : ""}`} style={{ fontSize: U(28), bottom: U(40) }}>{manual ? (scopeFirst ? tr("Ketuk layar atau tombol ● sekali — sisanya otomatis", { id: "Ketuk layar atau tombol ● sekali — sisanya otomatis", en: "Tap the screen or the ● button once — the rest is automatic" }) : tr("Ketuk layar atau tombol ● untuk mulai potret", { id: "Ketuk layar atau tombol ● untuk mulai potret", en: "Tap the screen or the ● button to start" })) : tr("Ketuk layar atau tombol ● untuk potret sekarang", { id: "Ketuk layar atau tombol ● untuk potret sekarang", en: "Tap the screen or the ● button to shoot now" })}</p>
        )}
      </div>

      <div className="strip-stage sess-stage">
        {/* Pratinjau akhir semua foto: retake yang mana saja */}
        {reviewing && (
          <>
            <div className="pay-title" style={{ left: U(RV.ttl.left), top: U(RV.ttl.top), width: U(624), height: U(76), fontSize: U(38) }}>{tr("Check your photos", { id: "Periksa foto Anda", en: "Check your photos" })}</div>
            <div className="strip-panel" style={{ left: U(RV.px), top: U(RV.py), width: U(RV.pw), height: U(RV.ph) }} />
            <div className="strip-tray" style={{ left: U(RV.tx), top: U(RV.ty), width: U(RV.tw), height: U(RV.th), borderRadius: U(85) }}>
              <div className="sess-review" style={{ "--cols": rvCols, gap: `${U(34)} ${U(30)}`, padding: `${U(60)} ${U(60)}` }}>
                {Array.from({ length: totalShots }, (_, p) => (
                  <div key={p} className="sess-review__item" style={{ width: U(rvTile.w) }}>
                    <div className={`sess-review__shot ${shaped ? "is-shaped" : ""}`} style={{ width: U(rvTileFor(p).w), height: U(rvTileFor(p).h), margin: "0 auto", cursor: session.shots[p] ? "zoom-in" : "default" }}
                      role="button" tabIndex={0} aria-label={tr("Foto {n}, ketuk untuk melihat besar", { id: "Foto {n}, ketuk untuk melihat besar", en: "Photo {n}, tap to enlarge" }, { n: p + 1 })}
                      onClick={() => { if (session.shots[p]) setPreviewIdx(p); }}
                      onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && session.shots[p]) { e.preventDefault(); setPreviewIdx(p); } }}>
                      <ShotThumb src={session.shots[p]} mode={thumbMode} kind={kindOf(p)} slotAR={slotARat(p)} boxAR={rvTileFor(p).w / rvTileFor(p).h} mirror={mirror} U={U} edge={5} onPhotoAR={setShotAR} alt={tr("foto {n}", { id: "foto {n}", en: "photo {n}" }, { n: p + 1 })} />
                      <span className="sess-tile__num" style={{ fontSize: U(22), width: U(38), height: U(38), zIndex: 2 }}>{p + 1}</span>
                      <span aria-hidden="true" style={{ position: "absolute", right: U(8), bottom: U(8), zIndex: 2, width: U(38), height: U(38), borderRadius: "50%", background: "rgba(0,0,0,.55)", color: "#fff", fontSize: U(22), display: "flex", alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>⤢</span>
                    </div>
                    <button onClick={() => handleRetake(p)} className="sess-review__btn" style={{ height: U(44), fontSize: U(22) }}>{tr("↺ Retake", { id: "↺ Ulang", en: "↺ Retake" })}</button>
                  </div>
                ))}
              </div>
            </div>
            <button onClick={() => dispatch({ type: "FORCE_TO_EDITOR" })} className="strip-btn" style={{ left: U(RV.next.left), top: U(RV.next.top), width: U(170), height: U(62), fontSize: U(30) }}>{tr("NEXT", { id: "LANJUT", en: "NEXT" })}</button>
          </>
        )}

        {/* Thumbnail pratinjau hasil: kiri & kanan */}
        {!reviewing && cap.showThumbnails !== false && (
          stacked ? (
            <div className="sess-rows" style={{ gap: U(GAP), top: U(tilesTop) }}>
              <div style={{ display: "flex", justifyContent: "center", gap: U(GAP) }}>{Array.from({ length: Math.ceil(totalShots / 2) }, (_, i) => renderTile(i))}</div>
              <div style={{ display: "flex", justifyContent: "center", gap: U(GAP) }}>{Array.from({ length: totalShots - Math.ceil(totalShots / 2) }, (_, i) => renderTile(Math.ceil(totalShots / 2) + i))}</div>
            </div>
          ) : (
            <>
              <div className="sess-col" style={{ left: U(28), width: U(170), gap: U(GAP) }}>{leftTiles.map(renderTile)}</div>
              <div className="sess-col" style={{ right: U(28), width: U(170), gap: U(GAP) }}>{rightTiles.map(renderTile)}</div>
            </>
          )
        )}

        {/* Tombol batal (kiri atas) + hitung mundur sesi (kanan atas) */}
        {/* Sebelum "Check your photos": tamu hanya melihat "Ganti Bingkai" (bila boleh); "Darurat" untuk kendala teknis dan butuh PIN staf. Saat retake dari halaman check, "Batal" = batal ulang foto. */}
        {reviewReached && retakeAt != null && !cap.hideCancel && <button onClick={() => dispatch({ type: "CANCEL_RETAKE" })} className="pay-mini" style={{ left: U(V(227, 60, 60)), top: U(V(16, 24, 20)), height: U(52), padding: `0 ${U(26)}`, fontSize: U(26) }}>{tr("✕ Batal", { id: "✕ Batal", en: "✕ Cancel" })}</button>}
        {!reviewReached && allowFrame && <button onClick={() => setFrameAsk(true)} className="pay-mini" style={{ left: U(V(227, 60, 60)), top: U(V(16, 24, 20)), height: U(52), padding: `0 ${U(26)}`, fontSize: U(26) }}>{tr("↺ Ganti Bingkai", { id: "↺ Ganti Bingkai", en: "↺ Change Frame" })}</button>}
        {!reviewReached && !cap.hideCancel && <button onClick={() => setEmergency(appConfig.settings?.general?.pinSet ? "pin" : "menu")} className="pay-mini" style={{ left: U(V(227, 60, 60)), top: U(allowFrame ? V(16 + 52 + 10, 24 + 52 + 10, 20 + 52 + 10) : V(16, 24, 20)), height: U(allowFrame ? 38 : 52), padding: `0 ${U(allowFrame ? 20 : 26)}`, fontSize: U(allowFrame ? 20 : 26), opacity: allowFrame ? 0.85 : 1 }}>{tr("⚠ Darurat", { id: "⚠ Darurat", en: "⚠ Emergency" })}</button>}
        <div className="pay-timer" role="timer" style={{ ...(warnTime ? { background: "rgb(var(--pop-pink))", color: "#fff" } : null), left: U(V(1341, 859, 979)), top: U(V(14, 24, 20)), width: U(161), height: U(56), fontSize: U(40) }}>{timerText}</div>

        {/* Baris bawah (desain): Take | logo | Retake */}
        <div className="pay-timer" style={{ left: U(V(228, 60, sqRv ? 40 : 60)), top: U(V(995, 1620, sqRv ? 1112 : 1100)), height: U(64), padding: `0 ${U(32)}`, fontSize: U(34), fontWeight: 700 }}>{tr("Take : {taken}/{total}", { id: "Foto : {taken}/{total}", en: "Take : {taken}/{total}" }, { taken, total: totalShots })}</div>
        {/* Logo di atas (tengah, di antara Batal dan timer); saat pratinjau akhir kembali ke bawah karena judul menempati atas */}
        <BrandLogo draggable={false} className="strip-logo"
          style={sqRv ? { display: "none" } : stacked ? { left: U(V(0, 450, 510)), top: U(14), width: U(180) } : reviewing ? { left: U(774), top: U(1000), width: U(180) } : { left: U(774), top: U(10), width: U(180) }} />
        <div className="pay-timer" style={{ right: U(V(226, 60, sqRv ? 40 : 60)), top: U(V(995, 1620, sqRv ? 1112 : 1100)), height: U(64), padding: `0 ${U(34)}`, fontSize: U(34), fontWeight: 700 }}>{tr("Retake : {used}/{max}", { id: "Ulang : {used}/{max}", en: "Retake : {used}/{max}" }, { used: session.retakesUsed, max: maxRetakes })}</div>


        {/* Mirror / No Mirror: tamu memilih tampilan kamera & hasil fotonya (masih bisa diubah lagi di editor) */}
        <div role="group" aria-label={tr("Mirror", { id: "Cermin", en: "Mirror" })} style={{ display: appConfig.settings?.general?.mirrorChoice === false ? "none" : undefined, left: U(V(982, 422, sqRv ? 581 : 660)), top: U(V(999, 1716, sqRv ? 1116 : 1070)), width: U(236), height: U(56), borderRadius: U(28), background: "#DBDBDB", border: "1px solid #000", overflow: "hidden", zIndex: 3 }}>
          <div style={{ position: "absolute", top: 0, height: "100%", borderRadius: U(28), background: "rgb(var(--pop-pink))", transition: "left .2s ease, width .2s ease", left: mirror ? 0 : U(92), width: mirror ? U(104) : U(144) }} />
          {[[true, "Mirror", 0, 104], [false, "No Mirror", 92, 144]].map(([val, label, x, w]) => (
            <button key={label} type="button" aria-pressed={mirror === val} onClick={() => dispatch({ type: "SET_MIRROR", payload: { mirror: val } })}
              style={{ position: "absolute", left: U(x), width: U(w), top: 0, height: "100%", border: 0, background: "transparent", color: mirror === val ? "#fff" : "#333", fontSize: U(22), fontWeight: 700, fontStyle: "italic", zIndex: 1 }}>{val ? tr("Mirror", { id: "Cermin", en: "Mirror" }) : tr("No Mirror", { id: "Tanpa Cermin", en: "No Mirror" })}</button>
          ))}
        </div>

        {/* Tombol potret bulat: di bawah bingkai kamera dengan jarak, tidak menimpa */}
        {!reviewing && (
          <button onClick={tap} disabled={!canTap || seq.phase === "countdown"} aria-label={tr("Potret", { id: "Potret", en: "Take photo" })} className={`sess-capture${canTap && waiting && BTN_HINT && (manual || seq.phase === "await") ? ` ${BTN_HINT}` : ""}`} style={{ left: U(V(809, 485, 520)), top: U(V(980, 1580, 1040)), width: U(110), height: U(110) }}>
            <Camera aria-hidden="true" strokeWidth={2.2} style={{ width: U(54), height: U(54), color: "rgb(var(--pop-pink))" }} />
          </button>
        )}
      </div>

      {/* Foto besar + retake (ketuk thumbnail) */}
      {previewIdx !== null && slotShot(previewIdx) && (
        <div className="absolute inset-0 z-30 bg-black/75 flex items-center justify-center p-4" onClick={() => setPreviewIdx(null)}>
          <div className="modal-card p-5 sm:p-7 max-w-[90vw] flex flex-col items-center gap-4" onClick={(e) => e.stopPropagation()}>
            <p className="display-h3">{tr("Foto {n} dari {total}", { id: "Foto {n} dari {total}", en: "Photo {n} of {total}" }, { n: previewIdx + 1, total: totalShots })}</p>
            {thumbMode === "ratio" || thumbMode === "whole" ? (
              <img src={slotShot(previewIdx)} alt={tr("foto {n}", { id: "foto {n}", en: "photo {n}" }, { n: previewIdx + 1 })} className="max-h-[68vh] max-w-[86vw] object-contain rounded-xl border-2 border-black/20" style={mirrorStyle} />
            ) : (
              <div style={{ position: "relative", aspectRatio: String(arFor(previewIdx)), height: `min(68vh, calc(86vw / ${arFor(previewIdx)}))` }}>
                <ShotThumb src={slotShot(previewIdx)} mode={thumbMode} kind={kindOf(previewIdx)} slotAR={slotARat(previewIdx)} boxAR={arFor(previewIdx)} mirror={mirror} U={(n) => `${n * 2}px`} edge={3} onPhotoAR={setShotAR} alt={tr("foto {n}", { id: "foto {n}", en: "photo {n}" }, { n: previewIdx + 1 })} />
              </div>
            )}
            <p className="text-sm text-pop-muted">{retakesLeft > 0 ? tr("Sisa retake: {n}. Foto baru akan menggantikan foto ini.", { id: "Sisa retake: {n}. Foto baru akan menggantikan foto ini.", en: "Retakes left: {n}. The new photo will replace this one." }, { n: retakesLeft }) : tr("Batas retake sudah habis.", { id: "Batas retake sudah habis.", en: "No retakes left." })}</p>
            <div className="flex gap-3">
              <button onClick={() => setPreviewIdx(null)} className="btn-pop btn-outline !border-pop-dark !text-pop-dark px-6 py-2.5">{tr("Tutup", { id: "Tutup", en: "Close" })}</button>
              {retakesLeft > 0 && <button onClick={() => handleRetake(previewIdx)} className="btn-pop btn-flash px-6 py-2.5">{tr("↺ Retake foto ini", { id: "↺ Ulangi foto ini", en: "↺ Retake this photo" })}</button>}
            </div>
          </div>
        </div>
      )}

      {warnTime && (
        <div className="absolute left-0 right-0 z-20 flex justify-center pointer-events-none" style={{ top: "3%" }}>
          <div className="animate-pulse" style={{ background: "rgb(var(--pop-pink))", color: "#fff", fontWeight: 800, fontSize: "clamp(20px, 3.4vmin, 44px)", padding: "0.4em 1em", borderRadius: 999, border: "3px solid #fff", boxShadow: "0 4px 16px rgba(0,0,0,.45)" }}>
            {tr("Sisa waktu {n} detik — segera ambil foto!", { id: "Sisa waktu {n} detik — segera ambil foto!", en: "{n} seconds left — take your photo now!" }, { n: remaining })}
          </div>
        </div>
      )}

      {showTimeoutPopup && (
        <div className="absolute inset-0 z-30 bg-black/80 flex items-center justify-center p-4">
          <div className="modal-card p-5 sm:p-8 max-w-sm w-full text-center">
            <p className="display-h3 mb-3 sm:mb-4">{tr("Waktu sudah habis", { id: "Waktu sudah habis", en: "Time is up" })}</p>
            <p className="mb-4 sm:mb-6 text-sm sm:text-base">{tr("Apakah perlu tambahan waktu {n} menit?", { id: "Apakah perlu tambahan waktu {n} menit?", en: "Need {n} more minutes?" }, { n: Math.round(appConfig.timers.photoSessionExtend / 60 * 10) / 10 || 1 })}</p>
            <div className="flex gap-3 sm:gap-4 justify-center">
              <button onClick={() => { setShowTimeoutPopup(false); dispatch({ type: "FORCE_TO_EDITOR" }); }} className="btn-pop btn-outline !border-pop-dark !text-pop-dark px-4 sm:px-6 py-2.5 sm:py-3 text-sm sm:text-base">{tr("Tidak, lanjut", { id: "Tidak, lanjut", en: "No, continue" })}</button>
              <button onClick={() => { addSeconds(appConfig.timers.photoSessionExtend); setExtendedOnce(true); setShowTimeoutPopup(false); }} disabled={extendedOnce} className="btn-pop btn-flash px-4 sm:px-6 py-2.5 sm:py-3 text-sm sm:text-base">{tr("Ya, tambah waktu", { id: "Ya, tambah waktu", en: "Yes, add time" })}</button>
            </div>
          </div>
        </div>
      )}

      {frameAsk && (
        <div className="absolute inset-0 bg-black/80 flex items-center justify-center p-4 z-30">
          <div className="modal-card p-5 sm:p-8 max-w-sm w-full text-center">
            <p className="display-h3 mb-2">{tr("Ganti bingkai?", { id: "Ganti bingkai?", en: "Change frame?" })}</p>
            <p className="mb-5 text-sm sm:text-base text-pop-muted">{tr("Pembayaran Anda tetap berlaku, tidak perlu bayar lagi. Hanya bisa 1 kali dan hanya ke bingkai dengan harga yang sama.", { id: "Pembayaran Anda tetap berlaku, tidak perlu bayar lagi. Hanya bisa 1 kali dan hanya ke bingkai dengan harga yang sama.", en: "Your payment still counts, no need to pay again. Only once, and only to a frame at the same price." })}</p>
            <div className="flex gap-3 justify-center">
              <button onClick={() => setFrameAsk(false)} className="btn-pop btn-outline !border-pop-dark !text-pop-dark px-5 py-2.5">{tr("Tidak", { id: "Tidak", en: "No" })}</button>
              <button onClick={() => { diag("frame-change", { sessionId: session.sessionId, from: session.selectedTemplate?.id, price: session.paidPrice }); setFrameAsk(false); dispatch({ type: "CHANGE_FRAME" }); }} className="btn-pop px-5 py-2.5">{tr("Ya, ganti", { id: "Ya, ganti", en: "Yes, change" })}</button>
            </div>
          </div>
        </div>
      )}

      {emergency === "pin" && (
        <PinModal title={tr("PIN staf untuk tombol Darurat", { id: "PIN staf untuk tombol Darurat", en: "Staff PIN for Emergency" })} confirmLabel={tr("Lanjut", { id: "Lanjut", en: "Continue" })} onSuccess={() => setEmergency("menu")} onCancel={() => setEmergency(null)} idleCancelMs={30000} />
      )}

      {emergency === "menu" && (
        <div className="absolute inset-0 bg-black/80 flex items-center justify-center p-4 z-30">
          <div className="modal-card p-5 sm:p-8 max-w-sm w-full text-center">
            <p className="display-h3 mb-2">{tr("Darurat (khusus staf)", { id: "Darurat (khusus staf)", en: "Emergency (staff only)" })}</p>
            <p className="mb-5 text-sm sm:text-base text-pop-muted">{tr("Kendala teknis? Mulai ulang sesi foto tanpa bayar lagi, atau hentikan sesi (pembayaran tidak dikembalikan otomatis).", { id: "Kendala teknis? Mulai ulang sesi foto tanpa bayar lagi, atau hentikan sesi (pembayaran tidak dikembalikan otomatis).", en: "Technical problem? Restart the photo session without paying again, or stop the session (payment is not refunded automatically)." })}</p>
            <div className="flex flex-col gap-3">
              <button onClick={() => { diag("emergency", { sessionId: session.sessionId, action: "restart", shots: session.shots.length }); setEmergency(null); dispatch({ type: "RESTART_SESSION" }); }} className="btn-pop px-5 py-2.5">{tr("Mulai ulang sesi (gratis)", { id: "Mulai ulang sesi (gratis)", en: "Restart session (free)" })}</button>
              <button onClick={() => { diag("emergency", { sessionId: session.sessionId, action: "stop", shots: session.shots.length }); setEmergency(null); setConfirmCancel(true); }} className="btn-pop btn-outline !border-pop-dark !text-pop-dark px-5 py-2.5">{tr("Hentikan sesi", { id: "Hentikan sesi", en: "Stop session" })}</button>
              <button onClick={() => setEmergency(null)} className="btn-pop btn-outline !border-pop-dark !text-pop-dark px-5 py-2.5">{tr("Kembali", { id: "Kembali", en: "Back" })}</button>
            </div>
          </div>
        </div>
      )}

      {confirmCancel && (
        <div className="absolute inset-0 bg-black/80 flex items-center justify-center p-4 z-30">
          <div className="modal-card p-5 sm:p-8 max-w-sm w-full text-center">
            <p className="display-h3 mb-2">{tr("Batalkan sesi?", { id: "Batalkan sesi?", en: "Cancel session?" })}</p>
            <p className="mb-5 text-sm sm:text-base text-pop-muted">{tr("Peringatan: semua foto yang sudah diambil akan hilang dan tidak bisa dikembalikan. Pembayaran juga tidak dikembalikan otomatis.", { id: "Peringatan: semua foto yang sudah diambil akan hilang dan tidak bisa dikembalikan. Pembayaran juga tidak dikembalikan otomatis.", en: "Warning: all photos taken so far will be lost and cannot be recovered. Payment is also not refunded automatically." })}</p>
            <div className="flex gap-3 justify-center">
              <button onClick={() => setConfirmCancel(false)} className="btn-pop btn-outline !border-pop-dark !text-pop-dark px-5 py-2.5">{tr("Lanjutkan", { id: "Lanjutkan", en: "Continue" })}</button>
              <button onClick={() => dispatch({ type: "CANCEL_SESSION" })} className="btn-pop px-5 py-2.5">{tr("Ya, batalkan", { id: "Ya, batalkan", en: "Yes, cancel" })}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
