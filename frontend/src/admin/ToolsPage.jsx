import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { cleanupOrphanedFiles } from "../services/templateService";
import { cleanArchive, fmtBytes, getStorage, listUnfinished, listArchiveDates, fetchUnfinishedPhoto, fetchUnfinishedBlobUrl, fetchUnfinishedClip, saveRebuilt, restoreOriginal } from "../services/storageService";
import { listTemplates } from "../services/templateService";
import { composeImage } from "../utils/composeImage";
import { dataUrlToImageData, encodeGif } from "../utils/gif";
import { photoSlotPlan } from "../utils/templatePhotos";
import { buildAnimatedAssets, buildRevealGif } from "../utils/animate";
import { putClip, clearClips } from "../utils/clipStore";
import { getAdminSettings } from "../services/settingsService";
import { useOverview } from "./AdminApp";
import { Btn, Card, Page, StatusDot } from "./ui";
// ---- Pratinjau sesi belum selesai: foto-foto + hasil dengan template terpilih (gambar kecil, dimuat satu per satu saat kartu terlihat) ----
let thumbQ = Promise.resolve();
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("waktu habis")), ms))]);
const thumbOf = (date, id, file, w = 600) => new Promise((resolve) => {
  thumbQ = thumbQ.then(() => withTimeout((async () => {
    try {
      const url = await fetchUnfinishedPhoto(date, id, file);
      const bmp = await createImageBitmap(await (await fetch(url)).blob(), { resizeWidth: w, resizeQuality: "medium" });
      const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height; c.getContext("2d").drawImage(bmp, 0, 0); bmp.close?.();
      resolve(c.toDataURL("image/jpeg", 0.8));
    } catch { resolve(null); }
  })(), 20000).catch(() => resolve(null))); // satu gambar yang macet tidak boleh menahan semua pratinjau
});
function pickShots(s, count) { // foto per slot template (sama dengan yang dipakai saat membuat ulang)
  let use = s.shots.slice(0, count), slotIdx = use.map((_, i) => i);
  if (s.idx) {
    const bySlot = {};
    for (const x of [...s.shots].sort((a, b) => a.n - b.n)) { const i = s.idx[x.n]; if (i != null && i < count) bySlot[i] = x; }
    if (Object.keys(bySlot).length === count) { slotIdx = [...Array(count).keys()]; use = slotIdx.map((i) => bySlot[i]); }
  }
  return { use, slotIdx };
}
function SessionPreview({ s, tpl, showPrev }) {
  const ref = React.useRef(null);
  const [vis, setVis] = useState(false);
  const [th, setTh] = useState(null);   // { [file]: dataUrl }
  const [fin, setFin] = useState(null); // final.png yang sudah ada
  const [more, setMore] = useState({}); // isi folder lain: print.jpg, session.gif, gifplain.gif, video.mp4 / live.gif
  const hasKey = JSON.stringify(s.has || {});
  const [prev, setPrev] = useState(null);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    if (!("IntersectionObserver" in window)) { setVis(true); return; }
    const io = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) { setVis(true); io.disconnect(); } }, { rootMargin: "200px" });
    io.observe(el); return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (!vis) return; let dead = false;
    (async () => {
      const o = {};
      for (const x of s.shots) { const u = await thumbOf(s.date, s.id, x.file); if (dead) return; o[x.file] = u; setTh({ ...o }); }
      if (s.hasFinal) { const u = await thumbOf(s.date, s.id, "final.png", 400); if (!dead) setFin(u); }
    })();
    return () => { dead = true; };
  }, [vis, s.date, s.id, s.hasFinal, s.shots.length]);
  useEffect(() => { // file hasil lain yang sudah ada di folder
    if (!vis) return; let dead = false; const urls = [];
    (async () => {
      const o = {};
      const h = s.has || {};
      if (h.print) o.print = await thumbOf(s.date, s.id, "print.jpg", 400);
      for (const [k, f] of [["gif", "session.gif"], ["gifplain", "gifplain.gif"]]) if (h[k]) { const u = await fetchUnfinishedBlobUrl(s.date, s.id, f); if (u) { urls.push(u); o[k] = u; } }
      if (h.video || h.live) { const f = h.video ? "video.mp4" : "live.gif"; const u = await fetchUnfinishedBlobUrl(s.date, s.id, f); if (u) { urls.push(u); o.video = u; o.videoIsGif = f === "live.gif"; } }
      if (!dead) setMore(o);
    })();
    return () => { dead = true; urls.forEach((u) => URL.revokeObjectURL(u)); };
  }, [vis, s.date, s.id, hasKey]);
  useEffect(() => { // pratinjau hasil dengan template terpilih, dari gambar kecil
    if (!th || !tpl || !showPrev) { setPrev(null); return; }
    let dead = false;
    (async () => {
      try {
        const layers = tpl.layers ?? [], { use } = pickShots(s, Math.max(1, photoSlotPlan(layers).count));
        const photos = use.map((x) => th[x.file]); if (photos.some((p) => !p)) return;
        const u = await composeImage({ canvasWidth: tpl.canvasWidth, canvasHeight: tpl.canvasHeight, layers, photos, backgroundColor: tpl.backgroundColor, scale: Math.min(1, 480 / (tpl.canvasWidth || 1200)), editorState: { filter: "none", mirror: false, adjust: {}, stickers: [] } });
        if (!dead) setPrev(u);
      } catch { if (!dead) setPrev(null); }
    })();
    return () => { dead = true; };
  }, [th, tpl?.id, showPrev]);
  return (
    <div ref={ref} className="mt-2 flex flex-wrap items-start gap-3">
      <div className="flex flex-wrap gap-1.5 max-w-full">
        {s.shots.map((x) => th?.[x.file]
          ? <img key={x.file} src={th[x.file]} alt="" title={x.file} className="h-20 rounded border border-[#DDE3EA]" />
          : <div key={x.file} className="h-20 w-14 rounded border border-dashed border-[#C7D0DA] bg-[#F4F7FA]" />)}
      </div>
      {s.hasFinal && fin && <div><p className="text-[11px] text-[#55606E]">Hasil (final.png)</p><img src={fin} alt="" className="h-40 rounded border border-[#DDE3EA]" /></div>}
      {more.print && <div><p className="text-[11px] text-[#55606E]">print.jpg</p><img src={more.print} alt="" className="h-40 rounded border border-[#DDE3EA]" /></div>}
      {more.gif && <div><p className="text-[11px] text-[#55606E]">session.gif</p><img src={more.gif} alt="" className="h-40 rounded border border-[#DDE3EA]" /></div>}
      {more.gifplain && <div><p className="text-[11px] text-[#55606E]">gifplain.gif</p><img src={more.gifplain} alt="" className="h-40 rounded border border-[#DDE3EA]" /></div>}
      {more.video && <div><p className="text-[11px] text-[#55606E]">{more.videoIsGif ? "live.gif" : "video.mp4 (Live)"}</p>{more.videoIsGif ? <img src={more.video} alt="" className="h-40 rounded border border-[#DDE3EA]" /> : <video src={more.video} controls loop muted playsInline className="h-40 rounded border border-[#DDE3EA]" />}</div>}
      {prev && <div><p className="text-[11px] text-[#55606E]">Pratinjau dengan template ini</p><img src={prev} alt="" className="h-40 rounded border border-[#DDE3EA]" /></div>}
    </div>
  );
}

import { useKiosk } from "../hooks/useKiosk";
import appConfig from "../config/appConfig";

export default function ToolsPage() {
  const { overview } = useOverview();
  const sys = overview?.system;
  const [cleanMsg, setCleanMsg] = useState(null);
  const kiosk = useKiosk();
  const [auto, setAuto] = useState(null); // { supported, enabled } dari Electron; null = belum diketahui
  useEffect(() => { window.electronAPI?.autostart?.get().then(setAuto).catch(() => {}); }, []);
  async function toggleAuto(on) { try { setAuto(await window.electronAPI.autostart.set(on)); } catch { /* biarkan */ } }
  // Tutup aplikasi selalu lewat PIN (walau sudah login admin); tanpa PIN terpasang cukup konfirmasi
  function quitApp() {
    if (appConfig.settings?.general?.pinSet) kiosk.requestUnlock(() => window.electronAPI.kiosk.quit(), "PIN untuk menutup aplikasi");
    else if (confirm("Tutup aplikasi POPSNAP sekarang?")) window.electronAPI.kiosk.quit();
  }

  async function cleanup() {
    if (!confirm("Bersihkan file yang sudah tidak dipakai template mana pun? Jalankan saat tidak ada pelanggan yang sedang sesi foto.")) return;
    try { const r = await cleanupOrphanedFiles(); setCleanMsg(`Selesai — ${r.deletedCount} file tidak terpakai dibersihkan.`); }
    catch (err) { setCleanMsg(err.message); }
  }

  const [st, setSt] = useState(null);
  const [stErr, setStErr] = useState(null);
  const [keepDays, setKeepDays] = useState(90);
  const [arcMsg, setArcMsg] = useState(null);
  const loadStorage = (fresh) => getStorage(fresh).then((v) => { setSt(v); setStErr(null); }).catch((e) => setStErr(e.message));
  useEffect(() => { loadStorage(false); }, []);
  // ---- Sesi belum selesai: buat ulang hasil dari foto yang sudah dijepret ----
  const [unf, setUnf] = useState(null);
  const [tpls, setTpls] = useState([]);
  const [pick, setPick] = useState({});
  const [rb, setRb] = useState({});
  const [resCfg, setResCfg] = useState({ gif: true, gifStyle: "template", live: true });
  useEffect(() => { getAdminSettings().then((st) => setResCfg((c) => ({ ...c, ...(st.result || {}) }))).catch(() => {}); }, []);
  // File hasil yang masih kurang di folder (sesuai pengaturan GIF & Video) dan memang bisa dibuat dari isi folder
  function missingOf(s) {
    const h = s.has || {}, m = [];
    if (!h.final) m.push("final.png");
    if (!h.print) m.push("print.jpg");
    if (resCfg.gif !== false && (s.shots?.length ?? 0) >= 2) {
      if (!h.gif) m.push("session.gif");
      if (resCfg.gifStyle === "both" && !h.gifplain) m.push("gifplain.gif");
    }
    if (resCfg.live !== false && (s.clips?.length ?? 0) > 0 && !h.video && !h.live) m.push("video Live");
    return m;
  }
  // Lengkapi SEMUA: satu per satu (berat untuk PC, jadi berurutan). Hanya sesi yang templatenya diketahui / sudah punya final.png; sisanya dilewati.
  const [batch, setBatch] = useState(null); // { i, total, skipped, done }
  const stopBatch = React.useRef(false);
  async function runAll() {
    const list = (unf?.sessions || []).filter((s) => (s.hasFinal ? missingOf(s).length > 0 : !!s.templateId && tpls.some((t) => t.id === s.templateId)));
    const skipped = (unf?.sessions || []).filter((s) => !s.hasFinal && !(s.templateId && tpls.some((t) => t.id === s.templateId))).length;
    if (!list.length) { setBatch({ i: 0, total: 0, skipped, done: true }); return; }
    stopBatch.current = false;
    setBatch({ i: 0, total: list.length, skipped, done: false });
    for (let k = 0; k < list.length; k++) {
      if (stopBatch.current) break;
      setBatch((b) => ({ ...b, i: k + 1 }));
      try { await rebuild(list[k], { batch: true }); } catch { /* lanjut ke sesi berikutnya */ }
    }
    setBatch((b) => ({ ...b, done: true, stopped: stopBatch.current }));
  }
  const [rev, setRev] = useState(0); // naik tiap hasil berubah -> pratinjau dimuat ulang
  async function restore(s) {
    const key = `${s.date}/${s.id}`;
    const nm = tpls.find((x) => x.id === s.originalTemplateId)?.name || "awal";
    if (!confirm(`Kembalikan sesi ini ke template ${nm}?\n\nfinal.png, print.jpg, dan GIF versi sekarang akan diganti dengan versi aslinya dari folder "_asli".`)) return;
    setRb((o) => ({ ...o, [key]: { busy: true } }));
    try {
      const r = await restoreOriginal(s.date, s.id);
      await loadUnfinished(unf?.manual || undefined);
      setRev((n) => n + 1);
      setRb((o) => ({ ...o, [key]: { ok: true, restored: true, folder: null, made: [...(r?.restored || [])], note: "Sudah kembali ke template awal." } }));
    } catch (e) { setRb((o) => ({ ...o, [key]: { err: e.message } })); }
  }
  const [manDate, setManDate] = useState("");
  const [arcDates, setArcDates] = useState([]);
  useEffect(() => { listArchiveDates().then(setArcDates).catch(() => {}); }, []);
  async function loadUnfinished(date) {
    const d = typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
    try { const [u, t] = await Promise.all([listUnfinished(14, d), listTemplates()]); if (d) u.manual = d; setUnf(u); setTpls(Array.isArray(t) ? t : []); setRb({}); }
    catch (e) { setUnf({ sessions: [], more: false, error: e.message }); }
  }
  async function rebuild(s, opt = {}) {
    const key = `${s.date}/${s.id}`;
    const tid = pick[key] || s.templateId || tpls[0]?.id;
    const t = tpls.find((x) => x.id === tid);
    if (!t) { setRb((o) => ({ ...o, [key]: { err: "Pilih template dulu." } })); return; }
    // Folder yang sudah punya final.png: memilih template BERBEDA = ganti template (file lama diamankan di _asli, bisa dikembalikan); tanpa itu = hanya melengkapi yang kurang
    const replaceMode = !opt.batch && !!s.hasFinal && !!pick[key] && pick[key] !== s.templateId;
    const unknownTpl = !!s.hasFinal && !replaceMode && !s.templateId; // template sesi tidak tercatat: GIF dibuat polos dari semua foto
    let warnFoto = "";
    if (replaceMode && !s.idx) { const cnt = Math.max(1, photoSlotPlan(t.layers ?? []).count); if (s.shots.length > cnt) warnFoto = `\n\nPERHATIAN: sesi ini punya ${s.shots.length} foto, template baru ${cnt} slot, dan tidak ada catatan foto mana yang dipilih tamu. Dipakai ${cnt} foto pertama; periksa pratinjau dulu (kalau tamu pernah foto ulang, bisa berbeda dari hasil sebelumnya).`; }
    if (replaceMode && !confirm(`Ganti template sesi ini ke "${t.name}"?${warnFoto}\n\nfinal.png, print.jpg, dan GIF lama disimpan di folder "_asli" di dalam folder sesi dan bisa dikembalikan dengan tombol "Kembalikan ke template awal". Link/galeri yang sudah dikirim ke tamu tidak berubah.`)) return;
    setRb((o) => ({ ...o, [key]: { busy: true } }));
    try {
      const layers = t.layers ?? [];
      const count = Math.max(1, photoSlotPlan(layers).count);
      // Posisi foto asli (retake menimpa posisi yang sama): pakai catatan sesi.json kalau ada, kalau tidak: foto pertama sesuai jumlah slot
      const { use, slotIdx } = pickShots(s, count);
      const photos = await Promise.all(use.map((x) => fetchUnfinishedPhoto(s.date, s.id, x.file)));
      // Folder yang sudah punya final.png: pakai gambar ASLI itu (bukan susunan ulang) untuk print.jpg
      const url = (s.hasFinal && !replaceMode) ? await fetchUnfinishedPhoto(s.date, s.id, "final.png") : await composeImage({ canvasWidth: t.canvasWidth, canvasHeight: t.canvasHeight, layers, photos, backgroundColor: t.backgroundColor, scale: 1, editorState: { filter: "none", mirror: false, adjust: {}, stickers: [] } });
      // print.jpg: versi JPEG dari hasil (untuk cetak); GIF dari foto-foto sesi (bukan klip live: klip live tidak tersimpan di disk)
      const printJpeg = await new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => { const c = document.createElement("canvas"); c.width = im.naturalWidth; c.height = im.naturalHeight; const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0); resolve(c.toDataURL("image/jpeg", 0.95)); };
        im.onerror = () => reject(new Error("Gagal membuat print.jpg."));
        im.src = url;
      });
      let gifUrl = null, gifPlainUrl = null, videoUrl = null, liveGifUrl = null, liveNote = "";
      const toDataUrl = (blob) => new Promise((resolve, reject) => { const fr = new FileReader(); fr.onload = () => resolve(fr.result); fr.onerror = reject; fr.readAsDataURL(blob); });
      // Live / GIF bergerak dari klip yang tersimpan di disk (hanya sesi yang dijepret setelah fitur "Simpan klip Live" aktif, mode webcam)
      if ((s.clips || []).length > 0) {
        try {
          clearClips();
          for (const i of slotIdx) { if ((s.clips || []).includes(i)) { const c = await fetchUnfinishedClip(s.date, s.id, i); if (c) putClip(i, c); } }
          const st = await getAdminSettings();
          const a = st.animated ?? {};
          const cfg = { fps: a.fps ?? 10, secondsBefore: a.secondsBefore ?? 3, secondsAfter: a.secondsAfter ?? 4, gifWidth: a.gifWidth ?? 480, templateMp4: a.templateMp4, loop: a.loop ?? "pingpong", rawClips: false, rawFormat: a.rawFormat };
          const out = await buildAnimatedAssets({
            session: { selectedTemplate: t, editorState: { filter: "none", mirror: false }, photosForTemplate: slotIdx.map((_, k) => k), shots: photos },
            cfg,
          });
          if (out.mp4) videoUrl = await toDataUrl(out.mp4);
          else if (out.gif) liveGifUrl = await toDataUrl(out.gif);
          else liveNote = "Klip tersimpan tapi tidak bisa dijadikan Live.";
        } catch (e) { liveNote = "Live gagal dibuat: " + (e?.message || e); }
        finally { clearClips(); }
      }
      // GIF: ikut Pengaturan > GIF & Video > Hasil Akhir > "Gaya GIF" (sama dengan layar hasil): template = foto muncul satu per satu DI DALAM template
      // (session.gif), plain = hanya foto bergantian (session.gif), both = keduanya (session.gif di dalam template + gifplain.gif polos).
      // Template 1 slot: GIF polos dari semua jepretan (kalau ada >= 2 dan "GIF dari semua jepretan" tidak dimatikan).
      let R = { gif: true, gifStyle: "template", gifHoldMs: 1800, gifAllTakes: true }, G = {};
      try { const st = await getAdminSettings(); R = { ...R, ...(st.result || {}) }; G = st.gif || {}; } catch { /* pakai bawaan */ }
      const gifW = G.width ?? 480, delay = G.frameDelayMs ?? 600;
      const fromAll = unknownTpl ? s.shots.length >= 2 : use.length < 2 && R.gifAllTakes !== false && s.shots.length >= 2;
      if (R.gif !== false && (use.length >= 2 || fromAll)) {
        try {
          const style = fromAll ? "plain" : R.gifStyle;
          const plainSrc = fromAll ? await Promise.all(s.shots.slice(0, 12).map((x) => fetchUnfinishedPhoto(s.date, s.id, x.file))) : photos;
          const plain = async () => toDataUrl(await encodeGif(await Promise.all(plainSrc.map((u) => dataUrlToImageData(u, gifW))), delay));
          if (style === "plain") gifUrl = await plain();
          else {
            const main = await buildRevealGif({ template: t, chosen: photos, editorState: { filter: "none", mirror: false }, width: Math.min(gifW, 600), delayMs: delay, holdMs: R.gifHoldMs ?? 1800 });
            if (main) gifUrl = await toDataUrl(main);
            if (style === "both") gifPlainUrl = await plain();
          }
        } catch { /* GIF opsional: hasil foto tetap disimpan */ }
      }
      const r = await saveRebuilt(s.date, s.id, t.id, url, { replace: replaceMode, printJpeg, ...(gifUrl ? { gif: gifUrl } : {}), ...(gifPlainUrl ? { gifPlain: gifPlainUrl } : {}), ...(videoUrl ? { video: videoUrl } : {}), ...(liveGifUrl ? { liveGif: liveGifUrl } : {}) });
      const noteTxt = (liveNote ? liveNote + " " : "") + (replaceMode && !videoUrl && s.has?.video ? "Video Live lama tetap dipakai (klip tidak ada untuk dibuat ulang dengan template baru). " : "") + (unknownTpl ? "Template sesi tidak tercatat: GIF dibuat polos dari semua foto. " : "") + (!replaceMode && s.shots.length > count && !s.idx && !s.hasFinal ? `Ada ${s.shots.length} foto, template ini ${count} slot: dipakai ${count} foto pertama. Periksa hasilnya.` : "");
      const madeSet = new Set(r?.made || []);
      setPick((o) => { const n = { ...o }; delete n[key]; return n; });
      if (unf?.manual) { await loadUnfinished(unf.manual); }
      else setUnf((u) => u && ({ ...u, sessions: u.sessions.map((x) => (x.date === s.date && x.id === s.id ? { ...x, hasFinal: true, templateId: replaceMode || !x.templateId ? t.id : x.templateId, replaced: x.replaced || replaceMode, has: { ...(x.has || {}), final: true, print: !!x.has?.print || madeSet.has("print.jpg"), gif: !!x.has?.gif || madeSet.has("session.gif"), gifplain: !!x.has?.gifplain || madeSet.has("gifplain.gif"), video: !!x.has?.video || madeSet.has("video.mp4"), live: !!x.has?.live || madeSet.has("live.gif") } } : x)) }));
      setRev((n) => n + 1);
      setRb((o) => ({ ...o, [key]: { ok: true, folder: r?.folder, made: r?.made || [], replaced: replaceMode, note: noteTxt } }));
    } catch (e) { setRb((o) => ({ ...o, [key]: { err: e.message } })); }
  }
  async function cleanOldArchive() {
    const d = Math.floor(Number(keepDays));
    if (!(d >= 7)) { setArcMsg("Isi minimal 7 hari."); return; }
    if (!confirm(`Hapus SELAMANYA semua foto di arsip yang lebih tua dari ${d} hari? Pastikan sudah diunggah ke galeri / dicadangkan.`)) return;
    try { const r = await cleanArchive(d); setArcMsg(`Selesai — ${r.removedDays} folder tanggal dihapus, ${fmtBytes(r.freedBytes)} lega${r.failed ? `, ${r.failed} gagal (file terpakai?)` : ""}.`); loadStorage(true); }
    catch (err) { setArcMsg(err.message); }
  }

  return (
    <Page title="Tools">
      <Card title="INFO SISTEM">
        <div className="grid grid-cols-2 gap-y-2 text-[13px]">
          <span className="text-[#55606E]">Internet</span><span><StatusDot on={!!overview?.payment?.online} label={overview?.payment?.online ? "Tersambung" : `Terputus${overview?.payment?.onlineReason ? " (" + overview.payment.onlineReason + ")" : ""}`} /></span>
          <span className="text-[#55606E]">Alamat backend (LAN)</span><span className="text-[#181B23]">{sys ? `http://${sys.publicHost}:${sys.port}` : "—"}</span>
          <span className="text-[#55606E]">Retensi foto</span><span className="text-[#181B23]">{sys ? (sys.retentionDays > 0 ? `${sys.retentionDays} hari` : "tak terbatas") : "—"}</span>
          <span className="text-[#55606E]">Folder arsip foto</span><span className="text-[#181B23] break-all">{sys?.outputDir || "—"}</span>
        </div>
      </Card>

      <Card title="SETELAN KAMERA" hint="Atur ISO, shutter, aperture, dan white balance kamera Canon/Nikon langsung dari sini, plus wizard flash dan foto tes (seperti dslrBooth).">
        <Link to="/admin/tools/camera" className="inline-block px-4 py-2 text-[13px] font-bold italic rounded-full bg-white hover:bg-[#F4F7FA] text-[#181B23] border border-[#C7D0DA]">Buka Setelan Kamera</Link>
      </Card>

      {window.electronAPI?.kiosk && (
        <Card title="APLIKASI DESKTOP" hint="Di aplikasi desktop, tombol tutup jendela dan Alt+F4 dikunci supaya tamu tidak bisa menutup booth. Keluar lewat sini.">
          {auto?.supported && (
            <label className="flex items-start gap-2 mb-3 text-[13px] text-[#181B23] cursor-pointer">
              <input type="checkbox" className="mt-0.5" checked={!!auto.enabled} onChange={(e) => toggleAuto(e.target.checked)} />
              <span><b>Jalan otomatis saat Windows menyala</b><br /><span className="text-[#55606E]">POPSNAP terbuka sendiri setiap PC booth login ke Windows. Supaya langsung tanpa klik, atur juga login otomatis Windows (netplwiz) dan matikan sleep.</span></span>
            </label>
          )}
          {auto && !auto.supported && <p className="mb-3 text-[12px] text-[#55606E]">Jalan otomatis saat Windows menyala hanya tersedia di aplikasi terpasang (bukan mode pengembangan).</p>}
          <Btn variant="danger" onClick={quitApp}>Keluar dari Aplikasi</Btn>
        </Card>
      )}

      <Card title="PENYIMPANAN" hint="Uploads = file sementara (link QR, aset template) dan dihapus otomatis sesuai retensi. Arsip = hasil final + foto mentah per tanggal, tidak pernah dihapus otomatis.">
        {stErr && <p className="text-[13px] text-[#B42318]">{stErr}</p>}
        {st && (
          <>
            <div className="grid grid-cols-2 gap-y-2 text-[13px]">
              <span className="text-[#55606E]">Disk kosong</span><span className="text-[#181B23]">{st.disk?.freeGB != null ? `${st.disk.freeGB} GB dari ${st.disk.totalGB} GB` : "—"}{st.disk?.level === "low" ? " · hampir penuh" : st.disk?.level === "critical" ? " · PENUH" : ""}</span>
              <span className="text-[#55606E]">Uploads (sementara)</span><span className="text-[#181B23]">{fmtBytes(st.uploads.bytes)} · {st.uploads.files} file · {st.retentionDays > 0 ? `dihapus otomatis setelah ${st.retentionDays} hari` : "tidak dihapus otomatis (tak terbatas)"}</span>
              <span className="text-[#55606E]">Arsip foto (permanen)</span><span className="text-[#181B23]">{fmtBytes(st.output.bytes)} · {st.output.sessions} sesi · {st.output.dayCount} hari{st.output.oldest ? ` · tertua ${st.output.oldest}` : ""}</span>
              <span className="text-[#55606E]">Cadangan database</span><span className="text-[#181B23]">{fmtBytes(st.backups.bytes)} · {st.backups.files} file</span>
              <span className="text-[#55606E]">Pustaka (template &amp; setelan)</span><span className="text-[#181B23]">{fmtBytes(st.library.bytes)}</span>
            </div>
            {st.output.days.length > 0 && (
              <details className="mt-3 text-[13px]">
                <summary className="cursor-pointer text-[#55606E]">Ukuran arsip per tanggal</summary>
                <ul className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1">
                  {st.output.days.map((d) => <li key={d.date} className="flex justify-between"><span>{d.date}</span><span className="text-[#55606E]">{d.sessions} sesi · {fmtBytes(d.bytes)}</span></li>)}
                </ul>
              </details>
            )}
            <div className="flex items-center gap-2 mt-4 text-[13px] flex-wrap">
              <span className="text-[#262A38]">Hapus arsip yang lebih tua dari</span>
              <input type="number" min={7} max={3650} value={keepDays} onChange={(e) => setKeepDays(e.target.value)} className="w-20 px-2 py-1 border border-[#C7D0DA] rounded-md" aria-label="Hari" />
              <span className="text-[#262A38]">hari</span>
              <Btn variant="danger" onClick={cleanOldArchive}>Hapus Arsip Lama</Btn>
              <Btn onClick={() => loadStorage(true)}>Segarkan</Btn>
            </div>
            {arcMsg && <p className="text-[13px] text-[#262A38] mt-3">{arcMsg}</p>}
          </>
        )}
        {!st && !stErr && <p className="text-[13px] text-[#55606E]">Menghitung…</p>}
      </Card>

      <Card title="SESI BELUM SELESAI" hint="Foto sudah dijepret tapi hasil akhirnya (final.png) tidak jadi, misalnya aplikasi mati saat render. Foto aman di folder arsip; di sini hasilnya bisa dibuat ulang dengan template (tanpa filter / stiker pilihan tamu). Hasil disimpan sebagai final.png di folder sesi untuk dikirim ke pelanggan.">
        <div className="flex flex-wrap items-center gap-2">
          <Btn onClick={() => loadUnfinished()}>{unf && !unf.manual ? "Muat ulang daftar" : "Cari otomatis (14 hari terakhir)"}</Btn>
          <span className="text-[12px] text-[#55606E]">atau pilih manual:</span>
          <select className="rounded border border-[#C7D0DA] px-2 py-1 text-[13px]" value={manDate} onChange={(e) => setManDate(e.target.value)}>
            <option value="">— pilih tanggal folder —</option>
            {arcDates.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
          <Btn onClick={() => manDate && loadUnfinished(manDate)} disabled={!manDate}>Tampilkan folder tanggal ini</Btn>
        </div>
        {unf && !unf.error && unf.sessions.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Btn onClick={runAll} disabled={!!batch && !batch.done}>Lengkapi semua yang kurang</Btn>
            {batch && !batch.done && <Btn onClick={() => { stopBatch.current = true; }}>Berhenti setelah yang ini</Btn>}
            {batch && <span className="text-[12px] text-[#55606E]">{batch.done ? (batch.total ? `Selesai ${batch.stopped ? "(dihentikan)" : ""}: ${batch.total} sesi diproses.` : "Tidak ada yang perlu dilengkapi.") : `Memproses ${batch.i} dari ${batch.total}… (jangan tutup halaman ini)`}{batch.skipped ? ` ${batch.skipped} sesi dilewati karena templatenya tidak diketahui — pilih template lalu proses manual.` : ""}</span>}
          </div>
        )}
        {unf?.manual && <p className="mt-2 text-[12px] text-[#55606E]">Semua folder sesi tanggal {unf.manual}. Folder yang sudah punya final.png: final.png tidak ditimpa, tombol hanya melengkapi file yang hilang (print.jpg, GIF, Live).</p>}
        {unf?.error && <p className="mt-2 text-[13px] text-[#B42318]">{unf.error}</p>}
        {unf && !unf.error && unf.sessions.length === 0 && <p className="mt-2 text-[13px] text-[#55606E]">{unf.manual ? "Tidak ada folder sesi berisi foto di tanggal ini." : "Tidak ada sesi yang belum selesai. 👍"}</p>}
        {unf?.sessions?.map((s) => {
          const key = `${s.date}/${s.id}`, st2 = rb[key];
          const chosen = pick[key] || s.templateId || (s.hasFinal ? "" : tpls[0]?.id);
          const replaceMode = !!s.hasFinal && !!pick[key] && pick[key] !== s.templateId;
          const miss = missingOf(s);
          const nameOf = (id) => tpls.find((x) => x.id === id)?.name || "(template tidak ditemukan)";
          const origId = s.originalTemplateId;
          return (
            <div key={key} className="mt-3 rounded-lg border border-[#DDE3EA] p-3 text-[13px]">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <b className="font-mono">{s.id}</b><span className="text-[#55606E]">{s.date} · {s.shots.length} foto</span>
                {s.hasFinal && <span className="text-[#55606E]">Template sekarang: <b>{s.templateId ? nameOf(s.templateId) : "tidak tercatat"}</b></span>}
                {s.replaced && <span className="rounded-full bg-[#FFF4E5] px-2 py-0.5 text-[12px] font-bold text-[#B54708]">Template sudah diganti{origId ? ` · asli: ${nameOf(origId)}` : ""}</span>}
              </div>
              <SessionPreview key={`${key}-${rev}`} s={s} tpl={tpls.find((x) => x.id === chosen)} showPrev={!s.hasFinal || replaceMode} />
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <select className="rounded border border-[#C7D0DA] px-2 py-1" value={chosen || ""} onChange={(e) => setPick((o) => ({ ...o, [key]: e.target.value }))}>
                  {!s.templateId && <option value="">{s.hasFinal ? "— template sekarang tidak tercatat —" : "— pilih template —"}</option>}
                  {tpls.map((t) => <option key={t.id} value={t.id}>{t.id === origId ? "★ " : ""}{t.name}{t.id === origId ? " (template awal)" : ""}{s.hasFinal && t.id === s.templateId && t.id !== origId ? " (dipakai sekarang)" : ""}{s.hasFinal && t.id === s.templateId && t.id === origId ? " — dipakai sekarang" : ""}</option>)}
                </select>
                {replaceMode ? (
                  <Btn onClick={() => rebuild(s)} disabled={!!st2?.busy}>{st2?.busy ? "Mengganti…" : `Ganti template ke "${nameOf(pick[key])}"`}</Btn>
                ) : (
                  <Btn onClick={() => rebuild(s)} disabled={!!st2?.busy || (s.hasFinal && miss.length === 0)}>{st2?.busy ? "Membuat…" : s.hasFinal ? (miss.length ? `Lengkapi yang kurang (${miss.join(", ")})` : "Semua file sudah lengkap") : "Buat ulang hasil"}</Btn>
                )}
                {s.replaced && <Btn onClick={() => restore(s)} disabled={!!st2?.busy}>Kembalikan ke template awal{origId ? ` (${nameOf(origId)})` : ""}</Btn>}
              </div>
              {replaceMode && <p className="mt-1 text-[12px] text-[#55606E]">Pratinjau template baru ada di atas. File lama disimpan di folder "_asli" dan bisa dikembalikan. Link/galeri yang sudah dikirim ke tamu tidak berubah.</p>}
              {st2?.err && <p className="mt-2 text-[#B42318]">{st2.err}</p>}
              {st2?.ok && (
                <div className="mt-2">
                  <p className="text-[#067647]">{st2.restored ? "Dikembalikan ke template awal." : st2.replaced ? "Template diganti." : "Selesai."} {st2.made?.length ? <>File: <b>{st2.made.join(", ")}</b></> : "Tidak ada file baru (semua sudah lengkap)."}</p>
                  {st2.note && <p className="text-[#B54708]">{st2.note}</p>}
                </div>
              )}
            </div>
          );
        })}
        {unf?.more && <p className="mt-2 text-[12px] text-[#55606E]">Menampilkan 100 sesi pertama.</p>}
      </Card>

      <Card title="PEMBERSIHAN" hint="Menghapus file gambar template yang tidak lagi dipakai.">
        <Btn onClick={cleanup}>Bersihkan File Tidak Terpakai</Btn>
        {cleanMsg && <p className="text-[13px] text-[#262A38] mt-3">{cleanMsg}</p>}
      </Card>
    </Page>
  );
}
