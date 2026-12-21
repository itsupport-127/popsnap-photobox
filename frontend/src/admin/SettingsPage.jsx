import { buildExport, applyImport, downloadJson } from "./settingsTransfer";
import { prepareExport, buildBundle, readImportFile } from "./settingsBundle";
import { chooseSaveTarget } from "./saveFile";
import useUnsavedGuard from "./useUnsavedGuard";
import React, { useEffect, useRef, useState } from "react";
import { getAdminSettings, getStoreSettings, saveAdminSettings, saveStoreSettings, listPresets, getPreset, savePreset, deletePreset } from "../services/settingsService";
import { useOverview } from "./AdminApp";
import { Btn, Card, Notice, Page, useSavedFlag } from "./ui";
import { Row } from "./settings/controls";
import { Icon } from "./editorKit";
import SettingsGeneral from "./settings/SettingsGeneral";
import SettingsCamera from "./settings/SettingsCamera";
import StorageBanner from "./StorageBanner";
import SettingsDisplay from "./settings/SettingsDisplay";
import SettingsMedia from "./settings/SettingsMedia";
import SettingsPrinting from "./settings/SettingsPrinting";
import { confirmBox } from "./feedback";

// Pengelompokan menurut urutan yang dilihat tamu. Tiap item = kartu pengaturan dari satu komponen (nilai yang tersimpan tidak berubah).
const COMP = { general: SettingsGeneral, camera: SettingsCamera, display: SettingsDisplay, media: SettingsMedia, printing: SettingsPrinting };
const GROUPS = [
  { id: "booth", label: "Booth & Event", icon: "gear", desc: "Nama studio, event, mode booth, PIN, keyboard, folder data, dan tombol kunci.",
    items: [["store"], ["general", ["EVENT", "BOOTH MODE", "KEYBOARD & PIN", "DIRECTORIES"]], ["display", ["TOMBOL KUNCI (GEMBOK → PIN)"]]] },
  { id: "tampilan", label: "Tampilan & Layar Awal", icon: "image", desc: "Logo dan nama aplikasi, layar penuh, warna, gambar layar Start, dan pilihan template.",
    items: [["display", ["LOGO & NAMA APLIKASI", "LAYAR PENUH & WARNA", "START SCREEN"]]] },
  { id: "pengingat", label: "Pengingat & Izin", icon: "ticket", desc: "Disclaimer, izin foto, dan layar pengingat sebelum sesi foto.",
    items: [["general", ["DISCLAIMER", "IZIN FOTO (SOSMED & DIPAJANG DI TOKO)"]], ["display", ["REMINDER SCREEN"]]] },
  { id: "waktu", label: "Batas Waktu", icon: "history", desc: "Semua batas waktu layar tamu di satu tempat: bayar, pengingat, sesi foto, retake, editor, hasil.",
    items: [["general", ["BATAS WAKTU SETIAP LAYAR"]]] },
  { id: "sesi", label: "Sesi Foto", icon: "camera", desc: "Jumlah foto, retake, hitung mundur, mode ketuk, dan tampilan layar jepret.",
    items: [["general", ["ATURAN SESI FOTO"]], ["display", ["CAPTURE SCREEN"]]] },
  { id: "kamera", label: "Kamera & Live View", icon: "eye", desc: "Sumber kamera, DSLR, live view, dan profil warna.",
    items: [["camera", ["CAMERA", "KAMERA DSLR / MIRRORLESS", "LIVE VIEW", "AUTO CAHAYA FOTO", "PROFIL KAMERA"]]] },
  { id: "hasil", label: "Hasil Akhir", icon: "star", desc: "Layar akhir (QR, ucapan, offline) dan tombol hasil. Filter foto ada di menu Filter.",
    items: [["display", ["SHARING SCREEN"]], ["media", ["HASIL AKHIR (FOTO / LIVE / GIF)"]]] },
  { id: "media", label: "GIF, Live & Video", icon: "history", desc: "Pengaturan GIF, Live (video momen), boomerang, dan video.",
    items: [["media", ["GIF", "LIVE (VIDEO MOMEN)", "BOOMERANG", "VIDEO"]]] },
  { id: "cetak", label: "Cetak", icon: "printer", desc: "Printer, ukuran kertas, dan perilaku cetak.",
    items: [["printing", ["CETAK (PRINTING)", "PERILAKU CETAK"]]] },
];

export default function SettingsPage() {
  const { refresh, overview } = useOverview();
  const [tab, setTab] = useState("booth");
  const [q, setQ] = useState("");
  const bodyRef = useRef(null);
  const importRef = useRef(null);
  // Preset pengaturan: simpan pengaturan di layar ini dengan nama, lalu terapkan kapan saja (diterapkan setelah Save)
  const [presetOpen, setPresetOpen] = useState(false);
  const [presets, setPresets] = useState([]);
  const [presetName, setPresetName] = useState("");
  const [presetMsg, setPresetMsg] = useState(null);
  const loadPresetList = () => listPresets().then(setPresets).catch((e) => setPresetMsg(e.message));
  async function doSavePreset() {
    const n = presetName.trim();
    if (!n) return setPresetMsg("Isi nama preset dulu.");
    if (presets.some((p) => p.name === n) && !await confirmBox(`Preset "${n}" sudah ada. Timpa dengan pengaturan di layar ini?`)) return;
    try { await savePreset(n, buildExport(s)); setPresetMsg(`Preset "${n}" tersimpan.`); setPresetName(""); loadPresetList(); }
    catch (e) { setPresetMsg(e.message); }
  }
  async function doApplyPreset(n) {
    try {
      const { next, changed } = applyImport(s, await getPreset(n));
      if (!changed) return setPresetMsg(`Pengaturan "${n}" sama dengan yang sekarang. Tidak ada yang berubah.`);
      setS(next); setError(null); setPresetOpen(false);
      window.alert(`Preset "${n}": ${changed} pengaturan dimuat. Periksa lalu tekan Save untuk menerapkan (Cancel untuk membatalkan).`);
    } catch (e) { setPresetMsg(e.message); }
  }
  async function doDeletePreset(n) {
    if (!await confirmBox(`Hapus preset "${n}"?`)) return;
    try { await deletePreset(n); loadPresetList(); setPresetMsg(`Preset "${n}" dihapus.`); } catch (e) { setPresetMsg(e.message); }
  }
  const [s, setS] = useState(null);
  const original = useRef(null);
  const [storeName, setStoreName] = useState("");
  const origStore = useRef("");
  const [pin, setPin] = useState({ value: "", clear: false });
  const [saved, flash] = useSavedFlag();
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const d = await getAdminSettings();
    if (d) { setS(d); original.current = JSON.stringify(d); }
  };
  useEffect(() => {
    load();
    getStoreSettings().then((d) => { if (!d) return; const n = d.storeName ?? d.store_name ?? ""; origStore.current = n; setStoreName(n); }).catch(() => {});
  }, []);

  // Pencarian: saat ada kata kunci, semua kelompok tampil berurutan lalu baris/kartu yang tidak cocok disembunyikan.
  // Judul/keterangan kartu cocok -> seluruh kartu tampil; selain itu hanya baris yang cocok.
  useEffect(() => {
    const root = bodyRef.current; if (!root) return;
    const needle = q.trim().toLowerCase();
    const words = needle.split(/\s+/).filter(Boolean);
    const match = (text) => { const t = text.toLowerCase(); return words.every((w) => t.includes(w)); };
    root.querySelectorAll("[data-group]").forEach((g) => {
      let groupHits = 0;
      const order = (g.dataset.order || "").split("||"); // urutan kartu sesuai daftar kelompok, bukan urutan file
      g.querySelectorAll("[data-card]").forEach((card) => {
        const head = card.firstElementChild?.matches("div") && card.querySelector("h2") ? card.querySelector("h2").parentElement.textContent : "";
        const title = card.querySelector("h2")?.textContent ?? "";
        const oi = order.indexOf(title); if (oi >= 0) card.style.order = String(oi + 1);
        const rows = [...card.querySelectorAll("[data-row]")];
        let any = false;
        if (!words.length) { rows.forEach((r) => { r.style.display = ""; }); card.style.display = ""; return; }
        const headHit = match(head);
        rows.forEach((r) => { const label = r.firstElementChild?.textContent || ""; const hint = r.querySelector(":scope > div:last-child > p:last-child")?.textContent || ""; const hit = headHit || match(label + " " + hint); r.style.display = hit ? "" : "none"; any = any || hit; });
        const show = headHit || any;
        card.style.display = show ? "" : "none";
        if (show) groupHits++;
      });
      g.style.display = !words.length || groupHits ? "" : "none";
    });
    const none = root.querySelector("[data-nohits]");
    if (none) none.style.display = words.length && ![...root.querySelectorAll("[data-group]")].some((g) => g.style.display !== "none") ? "" : "none";
  });

  useUnsavedGuard(!!s && (JSON.stringify(s) !== original.current || pin.value !== "" || pin.clear || storeName !== origStore.current) && !saved); // hook harus sebelum return awal
  if (!s) return <Page title="Pengaturan"><p className="text-[#6B7684] text-[13px]">Memuat...</p></Page>;

  const set = (path, value) => setS((prev) => {
    const next = JSON.parse(JSON.stringify(prev));
    let o = next;
    for (const k of path.slice(0, -1)) o = o[k];
    o[path[path.length - 1]] = value;
    return next;
  });
  const dirty = JSON.stringify(s) !== original.current || pin.value !== "" || pin.clear || storeName !== origStore.current;

  async function save() {
    setError(null);
    if (pin.value && pin.value.length < 4) { setTab("booth"); setQ(""); return setError("PIN minimal 4 angka."); }
    setBusy(true);
    try {
      const security = pin.clear ? { clearPin: true } : pin.value ? { pin: pin.value } : undefined;
      const body = {
        event: s.event, camera: s.camera, printing: s.printing, display: s.display, session: s.session, gif: s.gif, result: s.result, boomerang: s.boomerang, video: s.video, animated: s.animated,
        general: { modes: s.general.modes, dataDir: s.general.dataDir ?? "", virtualKeyboard: s.general.virtualKeyboard, rawFilter: s.general.rawFilter, uploadsDays: s.general.uploadsDays, eventFolder: s.general.eventFolder, autoComplete: s.general.autoComplete, autoCompleteIdleMin: s.general.autoCompleteIdleMin, clipBackup: s.general.clipBackup, editorStickers: s.general.editorStickers, checkPhotos: s.general.checkPhotos, mirrorDefault: s.general.mirrorDefault, mirrorChoice: s.general.mirrorChoice, disclaimer: s.general.disclaimer, consent: s.general.consent, export: s.general.export, ...(security ? { security } : {}) },
      };
      const res = await saveAdminSettings(body);
      if (res) { setS(res); original.current = JSON.stringify(res); }
      await saveStoreSettings({ storeName });
      origStore.current = storeName;
      setPin({ value: "", clear: false });
      refresh();
      flash();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function exportSettings() {
    const n = (storeName || "booth").replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 30) || "booth";
    const day = new Date().toISOString().slice(0, 10);
    const { exported, assets } = prepareExport(s);
    if (!assets.length) { downloadJson(exported, `popsnap-pengaturan-${n}-${day}.json`); return; } // tanpa gambar: JSON biasa seperti sebelumnya
    let target; // dialog simpan harus dibuka tepat saat klik
    try { target = await chooseSaveTarget(`popsnap-pengaturan-${n}-${day}.zip`, { description: "Pengaturan POPSNAP + gambar (ZIP)", mime: "application/zip", ext: ".zip", idKey: "popsnap-settings" }); }
    catch (err) { setError(err.message || "Tidak bisa membuka dialog simpan."); return; }
    if (!target) return;
    try {
      setBusy(true); setError(null);
      const { blob, missing } = await buildBundle(exported, assets);
      const saved = await target.write(blob);
      window.alert(`Pengaturan + ${assets.length - missing.length} gambar tersimpan: ${saved.where}` + (missing.length ? `\n\nPERHATIAN: ${missing.length} gambar tidak bisa diambil dari server, jadi dikosongkan di berkas ini.` : ""));
    } catch (err) { setError(err.message || "Gagal membuat berkas ekspor."); }
    finally { setBusy(false); }
  }
  async function importSettings(e) {
    const f = e.target.files?.[0]; e.target.value = "";
    if (!f) return;
    try {
      setBusy(true);
      const { parsed, uploaded, failed } = await readImportFile(f);
      const { next, changed } = applyImport(s, parsed);
      if (!changed) { setError("Pengaturan di berkas ini sama dengan yang sekarang. Tidak ada yang berubah."); return; }
      setS(next); setError(null);
      window.alert(`${changed} pengaturan dimuat dari berkas` + (uploaded ? `, ${uploaded} gambar ikut diunggah` : "") + `. Periksa lalu tekan Save untuk menerapkan (Cancel untuk membatalkan).` + (failed ? `\n\nPERHATIAN: ${failed} gambar tidak ada / gagal diunggah, bagian itu dikosongkan.` : ""));
    } catch (err) { setError(err.message || "Berkas tidak bisa dibaca."); }
    finally { setBusy(false); }
  }

  function discard() { setStoreName(origStore.current); setS(JSON.parse(original.current)); setPin({ value: "", clear: false }); setError(null); }

  return (
    <div className="pb-24">
      <div className="sticky top-0 z-10 bg-[#F4F7FA] border-b border-[#D5DCE4] px-6 pt-4">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3">
            <h1 className="text-xl text-[#181B23]">Pengaturan</h1>
            <button type="button" onClick={exportSettings} className="text-[12px] text-[#4082AE] hover:underline" title="Unduh pengaturan booth ini sebagai berkas (tanpa data pembayaran, PIN, kamera & printer PC ini)">Ekspor</button>
            <button type="button" onClick={() => importRef.current?.click()} className="text-[12px] text-[#4082AE] hover:underline" title="Muat pengaturan dari berkas ekspor PC lain (diterapkan setelah Save)">Impor</button>
            <input ref={importRef} type="file" accept="application/json,.json,application/zip,.zip" onChange={importSettings} className="hidden" aria-label="Berkas pengaturan" />
            <button type="button" onClick={() => { setPresetOpen((v) => !v); setPresetMsg(null); if (!presetOpen) loadPresetList(); }} className="text-[12px] text-[#4082AE] hover:underline" title="Simpan / terapkan paket pengaturan, mis. untuk event 1 slot atau 4 slot">Preset</button>
          </div>
          <div className="relative w-full max-w-sm">
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari pengaturan… (mis. countdown, printer, voucher)" aria-label="Cari pengaturan"
              className="w-full bg-white border border-[#C7D0DA] text-[#181B23] rounded-full pl-4 pr-9 py-1.5 text-[13px] outline-none focus:border-[#4082AE]" />
            {q && <button onClick={() => setQ("")} aria-label="Hapus pencarian" className="absolute right-2 top-1/2 -translate-y-1/2 text-[#6B7684] hover:text-[#181B23] text-[16px] leading-none px-1">×</button>}
          </div>
        </div>
        {presetOpen && (
          <div className="mt-3 bg-white border border-[#C7D0DA] rounded-lg p-3 text-[13px] flex flex-col gap-2" data-testid="preset-panel">
            <p className="text-[12px] text-[#55606E]">Preset = paket pengaturan (tanpa pembayaran, PIN, kamera & nama printer). Menyimpan memakai pengaturan yang sedang tampil di layar ini; menerapkan memuatnya ke layar lalu diterapkan setelah Save.</p>
            {presets.length === 0 ? <p className="text-[#6B7684]">Belum ada preset.</p> : presets.map((p) => (
              <div key={p.name} className="flex items-center gap-2">
                <span className="flex-1 font-bold text-[#181B23]">{p.name}{p.savedAt ? <span className="font-normal text-[#6B7684]"> · {new Date(p.savedAt).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" })}</span> : null}</span>
                <button type="button" onClick={() => doApplyPreset(p.name)} className="px-3 py-1 rounded-full bg-[#4082AE] text-white text-[12px] font-bold">Terapkan</button>
                <button type="button" onClick={() => doDeletePreset(p.name)} className="px-3 py-1 rounded-full border border-[#C7D0DA] text-[12px] text-red-600">Hapus</button>
              </div>
            ))}
            <div className="flex items-center gap-2 pt-1 border-t border-[#E3E8EE]">
              <input value={presetName} onChange={(e) => setPresetName(e.target.value)} maxLength={40} placeholder="Nama preset baru, mis. Event 4 slot" aria-label="Nama preset" className="flex-1 border border-[#C7D0DA] rounded-full px-3 py-1.5 outline-none focus:border-[#4082AE]" />
              <button type="button" onClick={doSavePreset} className="px-3 py-1.5 rounded-full bg-[#181B23] text-white text-[12px] font-bold">Simpan pengaturan ini</button>
            </div>
            {presetMsg && <p className="text-[12px] text-[#55606E]" role="status">{presetMsg}</p>}
          </div>
        )}
        <div className="flex gap-1 mt-3 overflow-x-auto">
          {GROUPS.map((g) => (
            <button key={g.id} onClick={() => { setTab(g.id); setQ(""); }} className={`flex flex-col items-center gap-1 px-4 py-2 text-[12px] border-b-2 whitespace-nowrap ${!q && tab === g.id ? "border-[#4082AE] text-[#181B23]" : "border-transparent text-[#55606E] hover:text-[#181B23]"}`}>
              <Icon name={g.icon} size={22} /> {g.label}
            </button>
          ))}
        </div>
      </div>

      <div ref={bodyRef} className="max-w-5xl mx-auto px-6 py-5 flex flex-col gap-4">
        <StorageBanner />
        {error && <Notice tone="error">{error}</Notice>}
        {(q.trim() ? GROUPS : GROUPS.filter((g) => g.id === tab)).map((g) => (
          <div key={g.id} data-group data-order={g.items.flatMap(([c, cards]) => (c === "store" ? ["NAMA TOKO / STUDIO"] : cards)).join("||")} className="flex flex-col gap-4">
            <div>
              <h2 className="text-[16px] text-[#181B23] font-bold">{g.label}</h2>
              <p className="text-[12px] text-[#6B7684]">{g.desc}</p>
            </div>
            {g.items.map(([c, cards], i) => {
              if (c === "store") {
                return (
                  <Card key={i} title="NAMA TOKO / STUDIO">
                    <Row label="Nama toko / studio"><input className="bg-[#F4F7FA] border border-[#C7D0DA] text-[#181B23] px-2 py-1 text-[13px] max-w-md w-full outline-none focus:border-[#4082AE]" value={storeName} onChange={(e) => setStoreName(e.target.value)} /></Row>
                  </Card>
                );
              }
              const C = COMP[c];
              const extra = c === "general" ? { pin, setPin, outputDir: overview?.system?.outputDir } : c === "display" ? { setError } : {};
              return <C key={i} s={s} set={set} only={cards} {...extra} />;
            })}
          </div>
        ))}
        <p data-nohits style={{ display: "none" }} className="text-[13px] text-[#6B7684]">Tidak ada pengaturan yang cocok dengan “{q}”.</p>
      </div>

      <div className="fixed bottom-0 left-0 right-0 bg-[#FFFFFF] border-t border-[#D5DCE4] px-6 py-3 flex items-center justify-end gap-3 z-20">
        {saved && <span className="text-emerald-600 text-[13px]">Tersimpan ✓</span>}
        {dirty && !saved && <span className="text-amber-600 text-[13px]">Ada perubahan yang belum disimpan</span>}
        <Btn onClick={discard} disabled={!dirty || busy}>Cancel</Btn>
        <Btn variant="primary" onClick={save} disabled={!dirty || busy}>{busy ? "Menyimpan..." : "Save"}</Btn>
      </div>
    </div>
  );
}
