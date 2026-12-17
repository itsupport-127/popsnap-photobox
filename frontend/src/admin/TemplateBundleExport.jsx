import React, { useState } from "react";
import { Modal } from "./editorKit";
import { buildZipExport } from "./templateIO";
import { writeZip } from "./zip";
import { chooseSaveTarget } from "./saveFile";

const PART_LIMIT = 170 * 1024 * 1024, ENTRY_LIMIT = 70 * 1024 * 1024, PART_COUNT = 400;
const safe = (n) => String(n || "template").replace(/[\\/:*?"<>|\x00-\x1f]+/g, "").trim().slice(0, 50) || "template";

// Ekspor banyak template sekaligus -> satu ZIP "paket" berisi satu ZIP biasa per template (format yang sama dengan tombol Export satu template)
// + _paket.json. Impor lewat tombol Import biasa: paket dikenali otomatis.
export default function TemplateBundleExport({ templates, toDoc, onClose, onToast }) {
  const [sel, setSel] = useState(() => new Set(templates.map((t) => t.id)));
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState([]);
  const [rest, setRest] = useState([]); // bagian paket ke-2 dst. (kalau dipecah)
  const toggle = (id) => setSel((o) => { const n = new Set(o); n.has(id) ? n.delete(id) : n.add(id); return n; });

  async function run() {
    const chosen = templates.filter((t) => sel.has(t.id));
    if (!chosen.length) return;
    let target; // dialog "Simpan sebagai" harus dibuka tepat saat klik
    try { target = await chooseSaveTarget(`popsnap-template-paket-${new Date().toISOString().slice(0, 10)}.zip`, { description: "Paket template POPSNAP (ZIP)", mime: "application/zip", ext: ".zip", idKey: "popsnap-templates" }); }
    catch (e) { setMsg(e.message || "Tidak bisa membuka dialog simpan."); return; }
    if (!target) return;
    setBusy(true); setProblems([]); setRest([]);
    const entries = [], bad = [];
    try {
      for (const [i, t] of chosen.entries()) {
        setMsg(`Menyiapkan ${i + 1} dari ${chosen.length}: ${t.name}`);
        try {
          const { blob } = await buildZipExport(toDoc(t), { favorite: !!t.favorite });
          entries.push({ name: `${String(entries.length + 1).padStart(2, "0")}-${safe(t.name)}.zip`, data: new Uint8Array(await blob.arrayBuffer()) });
        } catch (e) { bad.push(`${t.name}: ${e.message || e}`); }
      }
      if (!entries.length) throw new Error("Tidak ada template yang berhasil disiapkan.");
      // Pembaca ZIP (saat impor) membatasi total ±250 MB, 80 MB per file, 500 file: paket yang besar dipecah jadi beberapa bagian supaya selalu bisa diimpor lagi.
      const parts = [[]]; let size = 0;
      for (const e of entries) {
        if (e.data.length > ENTRY_LIMIT) { bad.push(`${e.name}: terlalu besar untuk paket (${Math.round(e.data.length / 1048576)} MB), ekspor sendiri lewat tombol Export`); continue; }
        const cur = parts[parts.length - 1];
        if (cur.length && (size + e.data.length > PART_LIMIT || cur.length >= PART_COUNT)) { parts.push([]); size = 0; }
        parts[parts.length - 1].push(e); size += e.data.length;
      }
      const blobs = parts.filter((p) => p.length).map((p) => writeZip([{ name: "_paket.json", data: new TextEncoder().encode(JSON.stringify({ format: "popsnap-template-bundle", version: 1, exportedAt: new Date().toISOString(), count: p.length })) }, ...p]));
      if (!blobs.length) throw new Error("Tidak ada template yang bisa dimasukkan ke paket.");
      setMsg("Menyimpan file…");
      const saved = await target.write(blobs[0]);
      onToast?.(saved.askedLocation ? `Paket tersimpan: ${saved.where}` : `Paket tersimpan di folder Downloads: ${saved.where}`);
      if (blobs.length > 1) { setRest(blobs.slice(1).map((blob, i) => ({ n: i + 2, blob }))); setMsg(`Template terlalu banyak untuk satu file, jadi dibagi ${blobs.length} bagian. Bagian 1 sudah tersimpan; simpan bagian lainnya di bawah. Saat Import, pilih semua bagian sekaligus.`); if (bad.length) setProblems(bad); }
      else if (bad.length) setProblems(bad); else onClose();
    } catch (e) { await target.discard?.(); setMsg(e.message || "Gagal mengekspor."); }
    finally { setBusy(false); }
  }

  async function saveRest(r) {
    try {
      const tg = await chooseSaveTarget(`popsnap-template-paket-${new Date().toISOString().slice(0, 10)}-bagian-${r.n}.zip`, { description: "Paket template POPSNAP (ZIP)", mime: "application/zip", ext: ".zip", idKey: "popsnap-templates" });
      if (!tg) return;
      const s = await tg.write(r.blob);
      setRest((o) => o.filter((x) => x.n !== r.n));
      onToast?.(`Bagian ${r.n} tersimpan: ${s.where}`);
    } catch (e) { setMsg(e.message || "Gagal menyimpan."); }
  }

  return (
    <Modal title="Ekspor banyak template" onClose={busy ? () => {} : onClose} width="w-[520px]">
      <p className="text-[13px] text-[#262A38] mb-2">Pilih template yang mau dibawa. Hasilnya satu file ZIP berisi semua template beserta gambar dan seluruh layer-nya; di PC lain cukup tekan <b>Import</b> lalu pilih file ini.</p>
      <div className="flex gap-2 mb-2 text-[12px]">
        <button className="px-2 py-1 border border-[#C7D0DA]" onClick={() => setSel(new Set(templates.map((t) => t.id)))} disabled={busy}>Pilih semua</button>
        <button className="px-2 py-1 border border-[#C7D0DA]" onClick={() => setSel(new Set())} disabled={busy}>Kosongkan</button>
        <span className="ml-auto text-[#55606E]">{sel.size} dari {templates.length} dipilih</span>
      </div>
      <div className="max-h-64 overflow-auto border border-[#E3E8EE]">
        {templates.map((t) => (
          <label key={t.id} className="flex items-center gap-2 px-2 py-1 text-[13px] border-b border-[#F0F3F6]">
            <input type="checkbox" checked={sel.has(t.id)} onChange={() => toggle(t.id)} disabled={busy} />
            <span>{t.name}</span><span className="text-[#8A94A2] text-[12px]">{t.canvasWidth}×{t.canvasHeight}{t.favorite ? " · ★ tampil di booth" : ""}</span>
          </label>
        ))}
      </div>
      {msg && <p className="mt-2 text-[12px] text-[#55606E]">{msg}</p>}
      {rest.length > 0 && <div className="mt-2 flex flex-wrap gap-2">{rest.map((r) => <button key={r.n} onClick={() => saveRest(r)} className="px-3 py-1.5 border border-[#4082AE] text-[#4082AE] text-[13px]">Simpan bagian {r.n}</button>)}</div>}
      {problems.length > 0 && <p className="mt-2 text-[12px] text-[#B81E36]">Paket tersimpan, tapi dilewati: {problems.join("; ")}</p>}
      <div className="flex justify-end gap-2 mt-4">
        <button onClick={onClose} disabled={busy} className="px-4 py-2 border border-[#C7D0DA] text-[13px]">{problems.length || rest.length ? "Tutup" : "Batal"}</button>
        <button onClick={run} disabled={busy || !sel.size} className="px-4 py-2 bg-[#E02843] hover:bg-[#B81E36] text-white text-[13px] font-bold disabled:opacity-50">{busy ? "Memproses…" : `Ekspor ${sel.size} template`}</button>
      </div>
    </Modal>
  );
}
