import React, { useCallback, useEffect, useRef, useState } from "react";
import { downloadVoucherCsv, generateVouchers, getAdminSettings, importVoucherCsv, listVouchersFiltered, updateVoucher, voidVoucher, voidVouchers } from "../services/settingsService";
import { inputCls, Field, Modal, NumInput } from "./editorKit";
import { Btn, Card, Notice, Page } from "./ui";
import { copyText } from "./clipboard";
import { can, getCurrentUser } from "../services/authService";
import { confirmBox } from "./feedback";

const STATUS = {
  active: { label: "Belum dipakai", cls: "text-emerald-600" },
  used: { label: "Terpakai", cls: "text-[#6B7684]" },
  expired: { label: "Kedaluwarsa", cls: "text-amber-600" },
  voided: { label: "Dibatalkan", cls: "text-red-600" },
};

function fmt(iso) {
  if (!iso) return "—";
  const d = new Date(iso.includes("T") ? iso : iso.replace(" ", "T") + "Z");
  return d.toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

export default function VoucherPage() {
  const [list, setList] = useState([]);
  const [note, setNote] = useState("");
  const [count, setCount] = useState(1);
  const [days, setDays] = useState(1);          // masa berlaku (hari)
  const [forever, setForever] = useState(false); // selamanya = tanpa kedaluwarsa
  const [uses, setUses] = useState(1);          // boleh dipakai berapa kali
  const [unlimited, setUnlimited] = useState(false);
  const [latest, setLatest] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(null);

  const [fStatus, setFStatus] = useState(""); const [fQ, setFQ] = useState(""); const [fLimit, setFLimit] = useState(100);
  const [total, setTotal] = useState(0);
  const [sel, setSel] = useState(new Set()); // kode yang dicentang (tetap tercentang walau daftar diperbarui otomatis)
  const [edit, setEdit] = useState(null);
  const filt = useRef({}); filt.current = { status: fStatus, q: fQ, limit: fLimit };
  const load = useCallback(() => listVouchersFiltered(filt.current).then((r) => { if (r) { setList(r.items); setTotal(r.total); } }).catch(() => {}), []);
  useEffect(() => {
    load();
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [fStatus, fQ, fLimit, load]); // filter berubah: muat ulang (cari: tunggu sebentar setelah mengetik)

  // Nilai awal masa berlaku ikut Pengaturan > Pembayaran (jam -> hari), supaya konsisten dengan kebiasaan lama
  useEffect(() => {
    getAdminSettings().then((s) => {
      const h = s?.payment?.voucherExpiryHours;
      if (h === 0) setForever(true);
      else if (h > 0) setDays(Math.max(1, Math.ceil(h / 24)));
    }).catch(() => {});
  }, []);

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      const r = await generateVouchers({ count, note, expiryDays: forever ? 0 : days, maxUses: unlimited ? 0 : uses });
      setLatest(r);
      setNote("");
      load();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  // Klik kode (di kotak hasil buat voucher MAUPUN di tabel) = langsung tersalin
  async function copy(code) {
    const ok = await copyText(code);
    setCopied(ok ? code : `gagal:${code}`);
    setTimeout(() => setCopied(null), 1600);
  }

  const canImport = can(getCurrentUser(), "tools.maintenance"); // impor bisa membuat ribuan voucher: hanya Admin
  const csvRef = useRef(null);
  const [csvMsg, setCsvMsg] = useState(null);
  async function exportCsv() {
    try { setBusy(true); setCsvMsg(null); await downloadVoucherCsv(); setCsvMsg({ ok: true, text: "File CSV diunduh (folder Downloads)." }); }
    catch (err) { setCsvMsg({ ok: false, text: err.message }); } finally { setBusy(false); }
  }
  async function importCsv(e) {
    const f = e.target.files?.[0]; e.target.value = "";
    if (!f) return;
    try {
      setBusy(true); setCsvMsg(null);
      const csv = await f.text();
      const chk = await importVoucherCsv(csv, true); // cek dulu, belum menyimpan
      if (!chk) return;
      const bad = chk.invalidCount ? `\n${chk.invalidCount} baris tidak valid (dilewati)${chk.invalid.length ? ":\n- " + chk.invalid.slice(0, 5).map((x) => `baris ${x.line}: ${x.reason}`).join("\n- ") : ""}` : "";
      const ign = chk.ignoredColumns?.length ? `\nKolom tidak dikenali (diabaikan): ${chk.ignoredColumns.join(", ")}` : "";
      if (!chk.added) { setCsvMsg({ ok: false, text: `Tidak ada voucher baru. ${chk.duplicates} kode sudah ada.${bad}${ign}` }); return; }
      if (!await confirmBox(`Impor ${chk.added} voucher baru?\n${chk.duplicates} kode yang sudah ada dilewati (tidak ditimpa).${bad}${ign}`)) return;
      const r = await importVoucherCsv(csv, false);
      setCsvMsg({ ok: true, text: `${r.added} voucher diimpor.` }); load();
    } catch (err) { setCsvMsg({ ok: false, text: err.message }); } finally { setBusy(false); }
  }

  const activeCodes = list.filter((v) => v.status === "active").map((v) => v.code);
  const selActive = [...sel].filter((c) => activeCodes.includes(c));
  const toggleSel = (c) => setSel((o) => { const n = new Set(o); n.has(c) ? n.delete(c) : n.add(c); return n; });
  async function cancelMany() {
    if (!selActive.length) return;
    if (!await confirmBox(`Batalkan ${selActive.length} voucher yang dicentang?\nContoh: ${selActive.slice(0, 4).join(", ")}${selActive.length > 4 ? ", …" : ""}\n\nKode yang dibatalkan tidak bisa dipakai lagi dan tidak bisa dikembalikan.`)) return;
    try { setBusy(true); const r = await voidVouchers(selActive); setSel(new Set()); setCsvMsg({ ok: true, text: `${r.voided} voucher dibatalkan${r.skipped ? `, ${r.skipped} dilewati (sudah dipakai/dibatalkan)` : ""}.` }); await load(); }
    catch (err) { setCsvMsg({ ok: false, text: err.message }); } finally { setBusy(false); }
  }

  async function cancel(code) {
    if (!await confirmBox(`Batalkan voucher ${code}? Kode ini tidak bisa dipakai lagi.`)) return;
    try { await voidVoucher(code); load(); } catch (err) { alert(err.message); }
  }

  return (
    <Page title="Voucher Kasir" subtitle="Alur: pelanggan bayar di kasir → buat voucher di sini → berikan kodenya ke pelanggan → pelanggan memasukkannya di booth.">
      <Card title="BUAT VOUCHER">
        <div className="flex items-end gap-3">
          <Field label="Catatan / nomor struk (opsional)" className="flex-1">
            <input className={inputCls} value={note} maxLength={100} placeholder="Contoh: Struk #124 / Meja 3" onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => e.key === "Enter" && generate()} />
          </Field>
          <Field label="Jumlah" className="w-24"><NumInput value={count} min={1} onCommit={(v) => setCount(Math.min(20, Math.max(1, Math.round(v))))} /></Field>
        </div>
        <div className="flex items-end gap-6 mt-3 flex-wrap">
          <div className="flex items-end gap-3">
            <Field label="Masa berlaku (hari)" className="w-32"><NumInput value={days} min={1} disabled={forever} onCommit={(v) => setDays(Math.min(3650, Math.max(1, Math.round(v))))} /></Field>
            <label className="flex items-center gap-2 text-[13px] text-[#181B23] pb-2 cursor-pointer"><input type="checkbox" checked={forever} onChange={(e) => setForever(e.target.checked)} />Selamanya</label>
          </div>
          <div className="flex items-end gap-3">
            <Field label="Bisa dipakai (kali)" className="w-32"><NumInput value={uses} min={1} disabled={unlimited} onCommit={(v) => setUses(Math.min(999, Math.max(1, Math.round(v))))} /></Field>
            <label className="flex items-center gap-2 text-[13px] text-[#181B23] pb-2 cursor-pointer"><input type="checkbox" checked={unlimited} onChange={(e) => setUnlimited(e.target.checked)} />Tak terbatas</label>
          </div>
          <Btn variant="primary" onClick={generate} disabled={busy} className="h-[34px] ml-auto">{busy ? "Membuat..." : "Buat Voucher"}</Btn>
        </div>
        {error && <div className="mt-3"><Notice tone="error">{error}</Notice></div>}

        {latest && (
          <div className="mt-4 grid grid-cols-2 gap-2">
            {latest.codes.map((c) => (
              <button key={c} onClick={() => copy(c)} className="bg-[#F4F7FA] border border-[#C7D0DA] hover:border-[#4082AE] py-4 text-center">
                <div className="text-3xl tracking-[0.35em] font-mono text-[#181B23] pl-[0.35em]">{c}</div>
                <div className="text-[12px] text-[#6B7684] mt-1">{copied === c ? "Tersalin ✓" : "Klik untuk menyalin"} · {latest.expiresAt ? `berlaku s/d ${fmt(latest.expiresAt)}` : "berlaku selamanya"} · {latest.maxUses === 0 ? "dipakai tanpa batas" : `${latest.maxUses}x pakai`}</div>
              </button>
            ))}
          </div>
        )}
      </Card>

      <Card title="EKSPOR / IMPOR (CSV)" hint="Cadangan atau pindah voucher antar komputer · bisa dibuka di Excel">
        <div className="flex items-center gap-3 flex-wrap">
          <Btn onClick={exportCsv} disabled={busy}>Ekspor semua voucher</Btn>
          {canImport && <Btn onClick={() => csvRef.current?.click()} disabled={busy}>Impor dari CSV…</Btn>}
          <input ref={csvRef} type="file" accept=".csv,text/csv" onChange={importCsv} className="hidden" aria-label="Berkas CSV voucher" />
        </div>
        <div className="text-[12px] text-[#6B7684] mt-2">Kolom: code (wajib), expires_at, max_uses (0 = tak terbatas), note, status. Kode yang sudah ada tidak pernah ditimpa. Sebelum disimpan, isi file dicek dulu dan kamu diminta konfirmasi.{!canImport && " Impor hanya untuk Admin."}</div>
        {csvMsg && <div className={`text-[13px] mt-2 whitespace-pre-line ${csvMsg.ok ? "text-emerald-600" : "text-red-600"}`}>{csvMsg.text}</div>}
      </Card>

      <Card title="DAFTAR VOUCHER" hint={`${list.length} dari ${total} tampil · diperbarui otomatis`}>
        <div className="flex flex-wrap items-center gap-2 mb-3 text-[13px]">
          <input className={inputCls + " !w-52"} placeholder="Cari kode / catatan…" value={fQ} onChange={(e) => setFQ(e.target.value)} aria-label="Cari voucher" />
          <select className={inputCls + " !w-40"} value={fStatus} onChange={(e) => setFStatus(e.target.value)} aria-label="Filter status">
            <option value="">Semua status</option><option value="active">Belum dipakai</option><option value="used">Terpakai</option><option value="expired">Kedaluwarsa</option><option value="voided">Dibatalkan</option>
          </select>
          <select className={inputCls + " !w-32"} value={fLimit} onChange={(e) => setFLimit(Number(e.target.value))} aria-label="Jumlah tampil">
            {[100, 300, 1000].map((n) => <option key={n} value={n}>Tampil {n}</option>)}
          </select>
          <span className="ml-auto flex items-center gap-2">
            <Btn onClick={() => setSel(new Set(activeCodes))} disabled={!activeCodes.length}>Pilih semua yang aktif ({activeCodes.length})</Btn>
            <Btn onClick={() => setSel(new Set())} disabled={!sel.size}>Kosongkan</Btn>
            <Btn onClick={cancelMany} disabled={busy || !selActive.length}>Batalkan yang dicentang ({selActive.length})</Btn>
          </span>
        </div>
        <table className="w-full text-[13px]">
          <thead className="text-left text-[#6B7684] text-[12px]">
            <tr><th className="pb-2 w-6" /><th className="pb-2">Kode</th><th>Status</th><th>Dipakai</th><th>Berlaku s/d</th><th>Dibuat</th><th>Oleh</th><th>Catatan</th><th /></tr>
          </thead>
          <tbody>
            {list.map((v) => {
              const st = STATUS[v.status];
              return (
                <tr key={v.code} className="border-t border-[#D5DCE4]">
                  <td className="py-2">{v.status === "active" && <input type="checkbox" checked={sel.has(v.code)} onChange={() => toggleSel(v.code)} aria-label={`Pilih ${v.code}`} />}</td>
                  <td className="py-2">
                    <button onClick={() => copy(v.code)} title="Klik untuk menyalin" className="font-mono tracking-widest text-[#181B23] hover:text-[#4082AE] cursor-copy text-left">
                      {v.code}
                    </button>
                    {copied === v.code && <span className="ml-2 text-[11px] text-emerald-600 font-sans tracking-normal">Tersalin ✓</span>}
                    {copied === `gagal:${v.code}` && <span className="ml-2 text-[11px] text-red-600 font-sans tracking-normal">Gagal menyalin</span>}
                  </td>
                  <td className={st.cls}>{v.status === "active" && v.useCount > 0 ? "Aktif" : st.label}{v.status === "used" && v.usedAt ? ` · ${fmt(v.usedAt)}` : ""}</td>
                  <td className="text-[#55606E] font-mono text-[12px]">{v.maxUses === 0 ? `${v.useCount}x / ∞` : `${v.useCount} / ${v.maxUses}`}</td>
                  <td className="text-[#55606E]">{v.expiresAt ? fmt(v.expiresAt) : "Selamanya"}</td>
                  <td className="text-[#55606E]">{fmt(v.createdAt)}</td>
                  <td className="text-[#55606E]">{v.source === "api" ? "Aplikasi kasir" : v.createdBy || "—"}</td>
                  <td className="text-[#55606E] max-w-[220px] truncate" title={v.note || v.reference || ""}>{v.note || v.reference || "—"}</td>
                  <td className="text-right whitespace-nowrap">{v.status !== "used" && v.status !== "voided" && <><button onClick={() => setEdit({ ...v, expiry: v.expiresAt ? new Date(v.expiresAt).toLocaleDateString("sv-SE") : "", forever: !v.expiresAt })} className="text-[#4082AE] text-[12px] mr-3">Edit</button><button onClick={() => cancel(v.code)} className="text-red-600 hover:text-red-600 text-[12px]">Batalkan</button></>}</td>
                </tr>
              );
            })}
            {list.length === 0 && <tr><td colSpan={9} className="py-6 text-center text-[#6B7684]">{fQ || fStatus ? "Tidak ada voucher yang cocok." : "Belum ada voucher."}</td></tr>}
          </tbody>
        </table>
      </Card>
      {edit && <EditVoucher v={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </Page>
  );
}

function EditVoucher({ v, onClose, onSaved }) {
  const [note, setNote] = useState(v.note || "");
  const [forever, setForever] = useState(v.forever);
  const [expiry, setExpiry] = useState(v.expiry || new Date(Date.now() + 86400000).toLocaleDateString("sv-SE"));
  const [unl, setUnl] = useState(v.maxUses === 0);
  const [uses, setUses] = useState(v.maxUses || 1);
  const [err, setErr] = useState(null); const [saving, setSaving] = useState(false);
  async function save() {
    try {
      setSaving(true); setErr(null);
      await updateVoucher(v.code, { note, expiresAt: forever ? null : new Date(`${expiry}T23:59:59`).toISOString(), maxUses: unl ? 0 : uses });
      onSaved();
    } catch (e) { setErr(e.message); } finally { setSaving(false); }
  }
  return (
    <Modal title={`Edit voucher ${v.code}`} onClose={onClose} width="w-[440px]">
      <div className="space-y-3 text-[13px]">
        <Field label="Catatan"><input className={inputCls} value={note} maxLength={100} onChange={(e) => setNote(e.target.value)} /></Field>
        <Field label="Berlaku sampai">
          <div className="flex items-center gap-3"><input type="date" className={inputCls + " !w-44"} value={expiry} disabled={forever} onChange={(e) => setExpiry(e.target.value)} /><label className="flex items-center gap-1"><input type="checkbox" checked={forever} onChange={(e) => setForever(e.target.checked)} /> Selamanya</label></div>
        </Field>
        <Field label={`Boleh dipakai berapa kali (sudah ${v.useCount}x)`}>
          <div className="flex items-center gap-3"><input type="number" min={1} max={999} className={inputCls + " !w-24"} value={uses} disabled={unl} onChange={(e) => setUses(Math.max(1, Number(e.target.value) || 1))} /><label className="flex items-center gap-1"><input type="checkbox" checked={unl} onChange={(e) => setUnl(e.target.checked)} /> Tak terbatas</label></div>
        </Field>
        {err && <p className="text-red-600">{err}</p>}
        <div className="flex justify-end gap-2 pt-1"><Btn onClick={onClose} disabled={saving}>Batal</Btn><Btn onClick={save} disabled={saving}>{saving ? "Menyimpan…" : "Simpan"}</Btn></div>
      </div>
    </Modal>
  );
}
