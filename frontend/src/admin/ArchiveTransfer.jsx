import React, { useState } from "react";
import { listArchive, prepareArchiveExport, archiveDownloadUrl, importArchiveZip, deleteArchiveSessions, fmtBytes } from "../services/storageService";
import askText from "./askText";
import { Btn, Card } from "./ui";
import { confirmBox } from "./feedback";

const inp = "rounded border border-[#C7D0DA] px-2 py-1 text-[13px]";

// Admin > Alat: ekspor banyak sesi hasil jadi satu ZIP (semua / rentang tanggal / event / centang manual) dan impor ZIP itu ke arsip PC lain.
export default function ArchiveTransfer() {
  const [mode, setMode] = useState("range");
  const [from, setFrom] = useState(""); const [to, setTo] = useState(""); const [event, setEvent] = useState("");
  const [list, setList] = useState(null); const [events, setEvents] = useState([]);
  const [sel, setSel] = useState(new Set());
  const [inc, setInc] = useState({ result: true, raw: false, clips: false });
  const [prep, setPrep] = useState(null);
  const [msg, setMsg] = useState(""); const [busy, setBusy] = useState(false);
  const [imp, setImp] = useState(null);
  const key = (s) => `${s.date}/${s.id}`;

  async function load() {
    setBusy(true); setMsg(""); setPrep(null);
    try {
      const r = await listArchive({ from: mode === "all" ? "" : from, to: mode === "all" ? "" : to, event: mode === "event" ? event : "" });
      setList(r.sessions); setEvents(r.events || []);
      setSel(new Set(r.sessions.map(key))); // semua terpilih; di mode "centang" bisa dikurangi
      if (r.more) setMsg("Daftar dibatasi 5000 sesi pertama; persempit rentang tanggalnya.");
    } catch (e) { setMsg(e.message); }
    setBusy(false);
  }
  async function prepare() {
    setBusy(true); setMsg(""); setPrep(null);
    try {
      const chosen = (list || []).filter((s) => sel.has(key(s))).map((s) => ({ date: s.date, id: s.id }));
      setPrep(await prepareArchiveExport(chosen, inc));
    } catch (e) { setMsg(e.message); }
    setBusy(false);
  }
  async function doImport(f) {
    if (!f) return;
    setBusy(true); setImp(null); setMsg("");
    try { setImp(await importArchiveZip(f)); } catch (e) { setMsg(e.message); }
    setBusy(false);
  }
  async function removeChosen() {
    const chosen = (list || []).filter((s) => sel.has(key(s))).map((s) => ({ date: s.date, id: s.id }));
    if (!chosen.length) return;
    setBusy(true); setMsg(""); setPrep(null);
    try {
      const chk = await deleteArchiveSessions(chosen, false); // hitung dulu
      if (!chk.sessions) { setMsg(chk.active ? "Semua sesi yang dipilih baru saja aktif (< 20 menit), tidak dihapus." : "Tidak ada sesi yang bisa dihapus."); return; }
      const info = `${chk.sessions} sesi, ${chk.files} file, ${fmtBytes(chk.bytes)}${chk.active ? `\n${chk.active} sesi baru aktif akan dilewati.` : ""}`;
      if (!await confirmBox(`Hapus PERMANEN dari arsip?\n${info}\n\nFoto, hasil, GIF, dan video sesi itu hilang dari komputer ini dan tidak bisa dikembalikan. Salinan di folder event dan catatan transaksi tidak ikut terhapus.\n\nSudah ekspor ZIP sebagai cadangan?`)) return;
      const word = ((await askText({ title: `Hapus ${chk.sessions} sesi?`, message: "Ketik HAPUS untuk melanjutkan.", okLabel: "Hapus" })) || "").trim().toUpperCase();
      if (word !== "HAPUS") return;
      const r = await deleteArchiveSessions(chosen, true);
      await load();
      setSel(new Set()); // centangan dikosongkan: jangan ada sisa pilihan setelah hapus
      setMsg(`${r.sessions} sesi dihapus (${fmtBytes(r.bytes)} dibebaskan)${r.failed.length ? `. Gagal: ${r.failed.join("; ")}` : "."}`);
    } catch (e) { setMsg(e.message); }
    finally { setBusy(false); }
  }
  const toggle = (s) => setSel((o) => { const n = new Set(o); n.has(key(s)) ? n.delete(key(s)) : n.add(key(s)); return n; });
  const needFilter = (mode === "range" || mode === "pick") && !from && !to ? "Isi tanggal dari/sampai (salah satu cukup)." : mode === "event" && !event && !list ? "" : "";

  return (
    <Card title="EKSPOR / IMPOR HASIL SESI" hint="Unduh banyak sesi jadi satu ZIP (final, print, GIF, Live, foto mentah) untuk dicadangkan atau dipindah ke PC lain, dan impor ZIP itu kembali. Impor tidak pernah menimpa file yang sudah ada.">
      <div className="flex flex-wrap gap-3 text-[13px]">
        {[["all", "Semua"], ["range", "Rentang tanggal"], ["event", "Event"], ["pick", "Centang sesi"]].map(([k, l]) => (
          <label key={k} className="flex items-center gap-1"><input type="radio" name="arc-mode" checked={mode === k} onChange={() => { setMode(k); setList(null); setPrep(null); }} /> {l}</label>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px]">
        {(mode === "range" || mode === "pick") && <>
          <span>Dari</span><input type="date" className={inp} value={from} onChange={(e) => setFrom(e.target.value)} />
          <span>sampai</span><input type="date" className={inp} value={to} onChange={(e) => setTo(e.target.value)} />
        </>}
        {mode === "event" && <>
          <select className={inp} value={event} onFocus={() => { if (!events.length) listArchive({ date: "1970-01-01" }).then((r) => setEvents(r.events || [])).catch(() => {}); }} onChange={(e) => setEvent(e.target.value)}>
            <option value="">— pilih event —</option>
            <option value="__none">(Tanpa event)</option>
            {events.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </>}
        <Btn onClick={load} disabled={busy || (mode === "event" && !event) || ((mode === "range") && !from && !to)}>Tampilkan sesi</Btn>
      </div>
      {needFilter && <p className="mt-1 text-[12px] text-[#B54708]">{needFilter}</p>}

      {list && (
        <div className="mt-3 text-[13px]">
          <p className="text-[#55606E]">{list.length} sesi ditemukan{mode === "pick" ? `, ${sel.size} dicentang` : ""}.</p>
          {mode === "pick" && (
            <>
              <div className="mt-1 flex gap-2"><Btn onClick={() => setSel(new Set(list.map(key)))}>Centang semua</Btn><Btn onClick={() => setSel(new Set())}>Kosongkan</Btn></div>
              <div className="mt-2 max-h-72 overflow-y-auto rounded border border-[#DDE3EA]">
                {list.slice(0, 500).map((s) => (
                  <label key={key(s)} className="flex items-center gap-2 border-b border-[#EEF1F5] px-2 py-1">
                    <input type="checkbox" checked={sel.has(key(s))} onChange={() => toggle(s)} />
                    <span className="font-mono">{s.id}</span><span className="text-[#55606E]">{s.date}{s.event ? ` · ${s.event}` : ""} · {s.hasFinal ? "ada hasil" : "tanpa final.png"}{s.raw ? ` · ${s.raw} foto mentah` : ""}</span>
                  </label>
                ))}
                {list.length > 500 && <p className="px-2 py-1 text-[12px] text-[#55606E]">…dan {list.length - 500} lainnya (persempit rentang tanggal untuk mencentang satu per satu).</p>}
              </div>
            </>
          )}
          <div className="mt-3 flex flex-wrap gap-4">
            <label className="flex items-center gap-1"><input type="checkbox" checked={inc.result} onChange={(e) => setInc({ ...inc, result: e.target.checked })} /> Hasil jadi (final, print, GIF, Live)</label>
            <label className="flex items-center gap-1"><input type="checkbox" checked={inc.raw} onChange={(e) => setInc({ ...inc, raw: e.target.checked })} /> Foto mentah</label>
            <label className="flex items-center gap-1"><input type="checkbox" checked={inc.clips} onChange={(e) => setInc({ ...inc, clips: e.target.checked })} /> Klip Live mentah</label>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <Btn onClick={prepare} disabled={busy || !sel.size || (!inc.result && !inc.raw && !inc.clips)}>Siapkan ekspor ({sel.size} sesi)</Btn>
            <Btn onClick={removeChosen} disabled={busy || !sel.size}>Hapus yang dipilih ({sel.size})…</Btn>
            {prep && <a href={archiveDownloadUrl(prep.token)} className="px-4 py-2 text-[13px] font-bold italic rounded-full bg-[#181B23] text-white">Unduh ZIP — {prep.sessions} sesi, {prep.files} file, {fmtBytes(prep.bytes)}</a>}
          </div>
          {prep && <p className="mt-1 text-[12px] text-[#55606E]">Link berlaku 10 menit dan sekali pakai. ZIP besar bisa beberapa menit disiapkan; jangan tutup halaman sampai unduhan mulai. Kalau ada file yang hilang / sedang ditulis, file itu dilewati dan dicatat di _dilewati.txt di dalam ZIP.</p>}
        </div>
      )}

      <div className="mt-4 border-t border-[#DDE3EA] pt-3 text-[13px]">
        <b>Impor ZIP ke arsip</b>
        <div className="mt-1"><input type="file" accept=".zip,application/zip" disabled={busy} onChange={(e) => { doImport(e.target.files?.[0]); e.target.value = ""; }} /></div>
        <p className="mt-1 text-[12px] text-[#55606E]">Hanya file hasil sesi yang dikenali (final, print, GIF, Live, foto mentah, klip) yang diambil, ke folder tanggal/sesi masing-masing. File yang sudah ada tidak ditimpa. Cetak dengan kode langsung bisa memakai sesi yang diimpor.</p>
        {imp && <p className="mt-1 text-[#067647]">Selesai: {imp.files} file dari {imp.sessions} sesi diimpor; {imp.skippedExisting} sudah ada (dilewati){imp.ignored ? `; ${imp.ignored} entri tidak dikenal diabaikan` : ""}.{imp.failed?.length ? ` Gagal: ${imp.failed.join("; ")}` : ""}</p>}
      </div>
      {busy && <p className="mt-2 text-[12px] text-[#55606E]">Memproses…</p>}
      {msg && <p className="mt-2 text-[13px] text-[#B42318]">{msg}</p>}
    </Card>
  );
}
