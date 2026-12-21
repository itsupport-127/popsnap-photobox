// Event berjalan: satu booth = satu event, dimulai / diakhiri manual. Sesi, transaksi & voucher baru otomatis diberi tanda event ini;
// batas cetak "per event" dihitung sejak event dimulai. Data lama tidak berubah ("Tanpa event").
import React, { useCallback, useEffect, useState } from "react";
import { getEvents, startEvent, endEvent, deleteEvent, renameEvent } from "../../services/settingsService";
import { Btn } from "../ui";
import { inputCls } from "../editorKit";
import { Check, Row } from "./controls";
import askText from "../askText";
import { confirmBox } from "../feedback";

const fmtDt = (s) => (s ? new Date(String(s).replace(" ", "T") + "Z").toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" }) : "-");
const rp = (n) => `Rp ${Number(n || 0).toLocaleString("id-ID")}`;

export default function EventPanel({ onStarted }) {
  const [data, setData] = useState(null);
  const [name, setName] = useState("");
  const [stopV, setStopV] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const load = useCallback(() => getEvents(showAll).then(setData).catch((e) => setMsg({ err: true, t: e.message })), [showAll]);
  useEffect(() => { load(); }, [load]);

  async function start() {
    const nm = name.trim() || (await askText({ title: "Nama event baru", okLabel: "Mulai" }) || "").trim();
    if (!nm) return;
    if (data?.current && !await confirmBox(`Event "${data.current.name}" akan DIAKHIRI dan event "${nm}" dimulai.\n\nBatas cetak per event dihitung ulang dari nol. Lanjut?`)) return;
    setBusy(true); setMsg(null);
    try {
      const r = await startEvent(nm, stopV);
      setName(""); setStopV(false);
      setMsg({ t: `Event "${nm}" dimulai.${r.stoppedVouchers ? ` ${r.stoppedVouchers} voucher event sebelumnya dihentikan.` : ""}` });
      await load(); onStarted?.(nm);
    } catch (e) { setMsg({ err: true, t: e.message }); } finally { setBusy(false); }
  }
  async function end() {
    if (!await confirmBox(`Akhiri event "${data.current.name}"? Sesi berikutnya masuk "Tanpa event" sampai event baru dimulai.`)) return;
    setBusy(true); setMsg(null);
    try { await endEvent(); setMsg({ t: "Event diakhiri." }); await load(); } catch (e) { setMsg({ err: true, t: e.message }); } finally { setBusy(false); }
  }

  async function rename(e) {
    const nm = ((await askText({ title: `Ubah nama event "${e.name}"`, message: "Folder _EVENT/<nama> ikut dipindah. Kalau folder itu sedang dibuka di Explorer / program lain, nama TIDAK diubah dan kamu diberi tahu. Data yang sudah terkirim ke kasir tetap memakai nama lama.", value: e.name, okLabel: "Ubah" })) || "").trim();
    if (!nm || nm === e.name) return;
    setBusy(true); setMsg(null);
    try {
      const r = await renameEvent(e.id, nm);
      setMsg({ t: `Event diganti nama menjadi "${nm}".${r?.note ? " " + r.note : ""}` });
      await load(); if (!e.ended_at) onStarted?.(nm);
    } catch (err) { setMsg({ err: true, t: err.message }); } finally { setBusy(false); }
  }
  async function remove(e) {
    if (!await confirmBox(`Hapus catatan event "${e.name}"?\n\nEvent ini kosong (tanpa sesi, transaksi, dan voucher). Folder _EVENT di komputer tidak ikut dihapus. Tidak bisa dibatalkan.`)) return;
    setBusy(true); setMsg(null);
    try { await deleteEvent(e.id); setMsg({ t: `Event "${e.name}" dihapus.` }); await load(); } catch (err) { setMsg({ err: true, t: err.message }); } finally { setBusy(false); }
  }

  const cur = data?.current;
  return (
    <>
      <Row label="Event berjalan" hint="Satu booth = satu event berjalan. Sesi, transaksi & voucher baru otomatis diberi tanda event ini, dan batas cetak 'per event' dihitung sejak event dimulai.">
        {!data ? <span className="text-[#6B7684] text-[13px]">Memuat…</span> : cur ? (
          <div className="text-[13px]">
            <div className="font-bold text-[15px]">{cur.name}</div>
            <div className="text-[#55606E]">Mulai {fmtDt(cur.started_at)} · {cur.sessions} sesi · {cur.transactions} transaksi ({rp(cur.revenue)}) · {cur.prints} lembar cetak · {cur.vouchers} voucher</div>
            <div className="mt-2 flex gap-2"><Btn onClick={end} disabled={busy}>Akhiri event</Btn><Btn onClick={() => rename(cur)} disabled={busy}>Ubah nama</Btn></div>
          </div>
        ) : <span className="text-[13px] text-[#55606E]">Belum ada event berjalan. Sesi tercatat sebagai "Tanpa event" dan batas cetak per event menghitung semua cetakan.</span>}
      </Row>
      <Row label={cur ? "Mulai event baru" : "Mulai event"} hint="Memulai event baru otomatis mengakhiri event yang berjalan. Judul layar Start ikut berubah ke nama event.">
        <div className="flex flex-wrap items-center gap-2">
          <input className={`${inputCls} max-w-xs`} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="Nama event, mis. Wedding Andi & Sari" />
          <Btn onClick={start} disabled={busy}>{cur ? "Mulai event baru" : "Mulai event"}</Btn>
        </div>
        {cur && <div className="mt-2"><Check checked={stopV} onChange={setStopV} label="Hentikan voucher dari event sebelumnya" hint="Voucher dari kasir / POS tidak ikut dihentikan (pelanggan yang sudah membayar tidak boleh ditolak)." /></div>}
        {msg && <p className={`mt-2 text-[13px] ${msg.err ? "text-[#B81C34]" : "text-[#1B7F3B]"}`}>{msg.t}</p>}
      </Row>
      {data?.past?.length > 0 && (
        <Row label="Event sebelumnya">
          <div className="text-[12px] text-[#55606E] space-y-1">
            {(showAll ? data.past : data.past.slice(0, 6)).map((e) => (
              <div key={e.id} className="flex items-center gap-2">
                <span><b className="text-[#181B23]">{e.name}</b> · {fmtDt(e.started_at)} s/d {fmtDt(e.ended_at)} · {e.sessions} sesi · {rp(e.revenue)} · {e.prints} cetak</span>
                <button type="button" disabled={busy} onClick={() => rename(e)} className="text-[#4082AE] text-[12px] underline">Ubah nama</button>
                {!e.sessions && !e.transactions && !e.vouchers && <button type="button" disabled={busy} onClick={() => remove(e)} className="text-red-600 text-[12px] underline" title="Event kosong: aman dihapus">Hapus</button>}
              </div>
            ))}
          </div>
          {(data.past.length > 6 || data.hasMore) && <div className="mt-2"><Btn onClick={() => setShowAll((v) => !v)} disabled={busy}>{showAll ? "Tampilkan 6 terakhir" : "Tampilkan semua"}</Btn></div>}
        </Row>
      )}
    </>
  );
}
