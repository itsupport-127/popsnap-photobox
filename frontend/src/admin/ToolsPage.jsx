import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { cleanupOrphanedFiles } from "../services/templateService";
import { cleanArchive, fmtBytes, getStorage, listUnfinished, listArchiveDates, fetchUnfinishedPhoto, fetchUnfinishedClip, saveRebuilt } from "../services/storageService";
import { listTemplates } from "../services/templateService";
import { composeImage } from "../utils/composeImage";
import { dataUrlToImageData, encodeGif } from "../utils/gif";
import { photoSlotPlan } from "../utils/templatePhotos";
import { buildAnimatedAssets } from "../utils/animate";
import { putClip, clearClips } from "../utils/clipStore";
import { getAdminSettings } from "../services/settingsService";
import { useOverview } from "./AdminApp";
import { Btn, Card, Page, StatusDot } from "./ui";
// ---- Pratinjau sesi belum selesai: foto-foto + hasil dengan template terpilih (gambar kecil, dimuat satu per satu saat kartu terlihat) ----
let thumbQ = Promise.resolve();
const thumbOf = (date, id, file, w = 600) => new Promise((resolve) => {
  thumbQ = thumbQ.then(async () => {
    try {
      const url = await fetchUnfinishedPhoto(date, id, file);
      const bmp = await createImageBitmap(await (await fetch(url)).blob(), { resizeWidth: w, resizeQuality: "medium" });
      const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height; c.getContext("2d").drawImage(bmp, 0, 0); bmp.close?.();
      resolve(c.toDataURL("image/jpeg", 0.8));
    } catch { resolve(null); }
  });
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
function SessionPreview({ s, tpl }) {
  const ref = React.useRef(null);
  const [vis, setVis] = useState(false);
  const [th, setTh] = useState(null);   // { [file]: dataUrl }
  const [fin, setFin] = useState(null); // final.png yang sudah ada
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
  useEffect(() => { // pratinjau hasil dengan template terpilih, dari gambar kecil
    if (!th || !tpl || s.hasFinal) { setPrev(null); return; }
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
  }, [th, tpl?.id, s.hasFinal]);
  return (
    <div ref={ref} className="mt-2 flex flex-wrap items-start gap-3">
      <div className="flex flex-wrap gap-1.5 max-w-full">
        {s.shots.map((x) => th?.[x.file]
          ? <img key={x.file} src={th[x.file]} alt="" title={x.file} className="h-20 rounded border border-[#DDE3EA]" />
          : <div key={x.file} className="h-20 w-14 rounded border border-dashed border-[#C7D0DA] bg-[#F4F7FA]" />)}
      </div>
      {s.hasFinal && fin && <div><p className="text-[11px] text-[#55606E]">Hasil (final.png)</p><img src={fin} alt="" className="h-40 rounded border border-[#DDE3EA]" /></div>}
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
  const [manDate, setManDate] = useState("");
  const [arcDates, setArcDates] = useState([]);
  useEffect(() => { listArchiveDates().then(setArcDates).catch(() => {}); }, []);
  async function loadUnfinished(date) {
    const d = typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
    try { const [u, t] = await Promise.all([listUnfinished(14, d), listTemplates()]); if (d) u.manual = d; setUnf(u); setTpls(Array.isArray(t) ? t : []); setRb({}); }
    catch (e) { setUnf({ sessions: [], more: false, error: e.message }); }
  }
  async function rebuild(s) {
    const key = `${s.date}/${s.id}`;
    const tid = pick[key] || s.templateId || tpls[0]?.id;
    const t = tpls.find((x) => x.id === tid);
    if (!t) { setRb((o) => ({ ...o, [key]: { err: "Pilih template dulu." } })); return; }
    setRb((o) => ({ ...o, [key]: { busy: true } }));
    try {
      const layers = t.layers ?? [];
      const count = Math.max(1, photoSlotPlan(layers).count);
      // Posisi foto asli (retake menimpa posisi yang sama): pakai catatan sesi.json kalau ada, kalau tidak: foto pertama sesuai jumlah slot
      const { use, slotIdx } = pickShots(s, count);
      const photos = await Promise.all(use.map((x) => fetchUnfinishedPhoto(s.date, s.id, x.file)));
      const url = await composeImage({ canvasWidth: t.canvasWidth, canvasHeight: t.canvasHeight, layers, photos, backgroundColor: t.backgroundColor, scale: 1, editorState: { filter: "none", mirror: false, adjust: {}, stickers: [] } });
      // print.jpg: versi JPEG dari hasil (untuk cetak); GIF dari foto-foto sesi (bukan klip live: klip live tidak tersimpan di disk)
      const printJpeg = await new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => { const c = document.createElement("canvas"); c.width = im.naturalWidth; c.height = im.naturalHeight; const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0); resolve(c.toDataURL("image/jpeg", 0.95)); };
        im.onerror = () => reject(new Error("Gagal membuat print.jpg."));
        im.src = url;
      });
      let gifUrl = null, videoUrl = null, liveGifUrl = null, liveNote = "";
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
      if (use.length >= 2) {
        try {
          const blob = await encodeGif(await Promise.all(photos.map((u) => dataUrlToImageData(u, 480))), 600);
          gifUrl = await toDataUrl(blob);
        } catch { /* GIF opsional: hasil foto tetap disimpan */ }
      }
      const r = await saveRebuilt(s.date, s.id, t.id, url, { printJpeg, ...(gifUrl ? { gif: gifUrl } : {}), ...(videoUrl ? { video: videoUrl } : {}), ...(liveGifUrl ? { liveGif: liveGifUrl } : {}) });
      setRb((o) => ({ ...o, [key]: { ok: true, folder: r?.folder, url, gifUrl, made: r?.made || [], note: (liveNote ? liveNote + " " : "") + (s.shots.length > count && !s.idx ? `Ada ${s.shots.length} foto, template ini ${count} slot: dipakai ${count} foto pertama. Periksa hasilnya.` : "") } }));
      setUnf((u) => u && ({ ...u }));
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
        {unf?.manual && <p className="mt-2 text-[12px] text-[#55606E]">Semua folder sesi tanggal {unf.manual}. Folder yang sudah punya final.png tidak bisa dibuat ulang (tidak ditimpa).</p>}
        {unf?.error && <p className="mt-2 text-[13px] text-[#B42318]">{unf.error}</p>}
        {unf && !unf.error && unf.sessions.length === 0 && <p className="mt-2 text-[13px] text-[#55606E]">{unf.manual ? "Tidak ada folder sesi berisi foto di tanggal ini." : "Tidak ada sesi yang belum selesai. 👍"}</p>}
        {unf?.sessions?.map((s) => {
          const key = `${s.date}/${s.id}`, st2 = rb[key];
          return (
            <div key={key} className="mt-3 rounded-lg border border-[#DDE3EA] p-3 text-[13px]">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <b className="font-mono">{s.id}</b><span className="text-[#55606E]">{s.date} · {s.shots.length} foto</span>
              </div>
              <SessionPreview s={s} tpl={tpls.find((x) => x.id === (pick[key] || s.templateId || tpls[0]?.id))} />
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <select className="rounded border border-[#C7D0DA] px-2 py-1" value={pick[key] || s.templateId || ""} onChange={(e) => setPick((o) => ({ ...o, [key]: e.target.value }))}>
                  {!s.templateId && <option value="">— pilih template —</option>}
                  {tpls.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
                <Btn onClick={() => rebuild(s)} disabled={!!st2?.busy || !!st2?.ok || !!s.hasFinal}>{st2?.busy ? "Membuat…" : st2?.ok ? "Selesai" : s.hasFinal ? "Sudah ada final.png" : "Buat ulang hasil"}</Btn>
              </div>
              {st2?.err && <p className="mt-2 text-[#B42318]">{st2.err}</p>}
              {st2?.ok && (
                <div className="mt-2">
                  <p className="text-[#067647]">Dibuat dan disimpan di <span className="break-all">{st2.folder}</span>: <b>{(st2.made || ["final.png"]).join(", ")}</b></p>
                  <p className="text-[#55606E]">Video Live dibuat ulang dari klip yang tersimpan saat jepret (hanya sesi baru, mode webcam). Kalau tidak ada klip, hanya foto, print.jpg, dan GIF dari foto-foto sesi.</p>
                  {st2.note && <p className="text-[#B54708]">{st2.note}</p>}
                  <a href={st2.url} download={`${s.id}.png`} className="mt-1 inline-block font-bold text-[#0B5FFF] underline">Unduh gambar</a>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <img src={st2.url} alt="" className="max-h-48 rounded border border-[#DDE3EA]" />
                    {st2.gifUrl && <img src={st2.gifUrl} alt="GIF" className="max-h-48 rounded border border-[#DDE3EA]" />}
                  </div>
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
