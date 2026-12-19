// Cetak dari layar awal: pelanggan memasukkan KODE UNDUH -> melihat fotonya -> pilih jumlah lembar -> bayar sesuai "Cara bayar cetak"
// (QRIS / tunai + PIN kasir / gratis, sama dengan Add Print di layar hasil) -> cetak.
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { QRCodeSVG } from "qrcode.react";
import appConfig from "../config/appConfig";
import OnScreenKeyboard from "./OnScreenKeyboard";
import PinModal from "./PinModal";
import { createPrintPayment, checkPaymentStatus, confirmCashPrint } from "../services/paymentService";
import { printFinal, printingCfg, getPrintRoom, reportUnprinted } from "../services/printService";

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:4000";
const rp = (n) => `Rp ${Number(n).toLocaleString("id-ID")}`;
const fmtCode = (c) => [c.slice(0, 4), c.slice(4, 8), c.slice(8, 10)].filter(Boolean).join(" ");

async function toDataUrl(url) {
  const blob = await (await fetch(url)).blob();
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
}

export default function StartPrint({ onClose }) {
  const pcfg = printingCfg() || {};
  const payment = appConfig.settings?.payment || {};
  // Pembayaran "Tanpa pembayaran" (Admin > Pembayaran): booth tidak menarik uang, jadi cetak dengan kode juga gratis (tanpa harga / bayar)
  const price = payment.free ? 0 : (pcfg.price || 0);
  const payMethod = pcfg.payMethod || "qris";
  const qrisOk = typeof navigator === "undefined" || navigator.onLine !== false ? (payment.qrisUsable ?? !!payment.methods?.includes("qris")) : false;
  const opts = price <= 0 ? ["free"] : [payMethod !== "cash" && qrisOk ? "qris" : null, payMethod !== "qris" ? "cash" : null].filter(Boolean);

  const [step, setStep] = useState("code"); // code | pick | choose | qris | busy | done
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [found, setFound] = useState(null); // { sessionId, imagePath, template, preview, room }
  const [copies, setCopies] = useState(1);
  const [qr, setQr] = useState(null);
  const [cashOpen, setCashOpen] = useState(false);
  const [msg, setMsg] = useState(null); // { t, err }
  const ticket = useRef(0);
  const idle = useRef(null);

  // Tidak ada aktivitas 2 menit -> tutup (kembali ke layar awal), kecuali sedang membayar / mencetak
  useEffect(() => {
    const bump = () => { clearTimeout(idle.current); idle.current = setTimeout(() => { if (!["qris", "busy"].includes(stepRef.current) && !cashRef.current) onClose(); }, 120000); };
    bump();
    window.addEventListener("pointerdown", bump); window.addEventListener("keydown", bump);
    return () => { clearTimeout(idle.current); window.removeEventListener("pointerdown", bump); window.removeEventListener("keydown", bump); ticket.current++; };
  }, [onClose]);
  const stepRef = useRef(step); stepRef.current = step;
  const cashRef = useRef(cashOpen); cashRef.current = cashOpen;

  const clean = (c) => c.toUpperCase().replace(/[^23456789A-HJ-NP-Z]/g, "");
  // Keyboard fisik + penahan ketikan: selama jendela ini terbuka, ketikan TIDAK boleh sampai ke layar awal (S / Spasi = pemicu Start).
  // Saat kotak PIN terbuka, ketikan dibiarkan lewat supaya PIN bisa diketik.
  useEffect(() => {
    const h = (e) => {
      if (cashOpen) return;
      e.stopImmediatePropagation();
      if (step !== "code") return;
      if (e.key === "Escape") return onClose();
      if (e.key === "Enter") { e.preventDefault(); return void lookup(); }
      if (e.key === "Backspace") return setCode((c) => c.slice(0, -1));
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) setCode((c) => clean(c + e.key).slice(0, 10));
    };
    window.addEventListener("keydown", h, true); return () => window.removeEventListener("keydown", h, true);
  });

  async function lookup() {
    const c = clean(code);
    if (c.length !== 10) { setErr("Kode unduh terdiri dari 10 huruf/angka."); return; }
    setErr(""); setStep("busy");
    try {
      const r = await fetch(`${API_BASE}/api/print/lookup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: c }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d.error || "Kode tidak ditemukan."); setStep("code"); return; }
      const room = await getPrintRoom({ sessionId: d.sessionId });
      if (room !== null && room < 1) { setErr("Batas cetak untuk foto ini sudah tercapai. Hubungi CS."); setStep("code"); return; }
      setFound({ ...d, preview: `${API_BASE}${d.imagePath}`, room: room ?? 9 });
      setCopies(1); setStep("pick");
    } catch { setErr("Server booth tidak terjangkau."); setStep("code"); }
  }

  async function doPrint(n, paid = 0) {
    setStep("busy"); setMsg({ t: "Mencetak…" });
    try {
      const dataUrl = await toDataUrl(found.preview);
      const r = await printFinal({ dataUrl, sessionId: found.sessionId, copies: n, template: found.template });
      if (r.ok) setMsg({ t: `Dikirim ke printer (${n} lembar) ✓ Terima kasih!` });
      else { if (paid > 0) reportUnprinted({ sessionId: found.sessionId, copies: paid, reason: r.quota ? "quota" : "printer" }); setMsg({ t: paid > 0 ? `${r.error} Pembayaran Anda tercatat, hubungi CS.` : r.error, err: true }); }
    } catch (e) {
      if (paid > 0) reportUnprinted({ sessionId: found.sessionId, copies: paid, reason: "printer" });
      setMsg({ t: paid > 0 ? "Gagal membaca foto / printer. Pembayaran Anda tercatat, hubungi CS." : "Gagal membaca foto atau printer.", err: true });
    }
    setStep("done");
    setTimeout(() => onClose(), 6000);
  }

  function proceed() {
    if (opts.length === 0) { setMsg({ t: "Pembayaran cetak sedang tidak tersedia. Hubungi CS.", err: true }); setStep("done"); return; }
    if (opts[0] === "free" && price <= 0) return doPrint(copies, 0);
    if (opts.length === 2) return setStep("choose");
    return opts[0] === "cash" ? setCashOpen(true) : startQris();
  }
  async function startQris() {
    setStep("qris"); setQr(null);
    const my = ++ticket.current;
    try {
      const q = await createPrintPayment({ copies, sessionId: found.sessionId });
      if (ticket.current !== my) return;
      setQr({ ...q, left: 120 });
      for (let i = 0; i < 60 && ticket.current === my; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        if (ticket.current !== my) return;
        setQr((p) => p && { ...p, left: Math.max(0, 120 - (i + 1) * 2) });
        const st = await checkPaymentStatus(q.orderId);
        if (st === "paid") { ticket.current++; return doPrint(copies, copies); }
        if (st === "expired") break;
      }
      if (ticket.current === my) { setErr("Waktu pembayaran habis."); setStep("pick"); }
    } catch (e) { if (ticket.current === my) { setErr(e.message || "Gagal membuat QRIS."); setStep("pick"); } }
  }
  const cancelQris = () => { ticket.current++; setStep("pick"); };

  const maxN = Math.max(1, Math.min(found?.room ?? 9, pcfg.copies || 9, 9));
  const card = "bg-[#F4F7FA] text-[#181B23] w-full max-w-xl max-h-[94vh] overflow-auto p-6 shadow-2xl border border-[#C7D0DA]";
  const btn = "px-6 py-4 text-lg font-bold";

  return createPortal(
    <div className="fixed inset-0 z-[250] bg-black/70 flex items-center justify-center p-3" data-kiosk-control>
      <div className={card}>
        <div className="flex items-start justify-between mb-3">
          <h2 className="text-2xl font-extrabold">Cetak foto</h2>
          {step !== "busy" && <button type="button" onClick={() => { ticket.current++; onClose(); }} className="px-4 py-2 bg-[#E8EEF4] hover:bg-[#DCE5EE] font-bold" aria-label="Tutup">Tutup</button>}
        </div>

        {step === "code" && (<>
          <p className="mb-2 text-base">Masukkan <b>kode unduh</b> (10 huruf/angka di layar hasil atau halaman unduh foto Anda).</p>
          <div className="mb-2 border-2 border-[#C7D0DA] bg-white text-center text-3xl tracking-widest py-3 font-mono min-h-[64px]">{fmtCode(clean(code)) || <span className="text-[#9AA5B1]">KODE UNDUH</span>}</div>
          {err && <p className="mb-2 text-[#B81C34] font-bold">{err}</p>}
          <OnScreenKeyboard value={clean(code)} onChange={(v) => setCode(clean(v).slice(0, 10))} maxLength={10} keyW={56} keyH={52} keyGap={6} />
          <button type="button" onClick={lookup} disabled={clean(code).length !== 10} className={`${btn} mt-3 w-full bg-[#E02843] text-white disabled:opacity-40`}>Cari foto</button>
        </>)}

        {step === "busy" && <p className="py-10 text-center text-xl font-bold">{msg?.t || "Mohon tunggu…"}</p>}

        {step === "pick" && found && (<>
          <img src={found.preview} alt="Foto Anda" className="mx-auto max-h-[42vh] object-contain border border-[#C7D0DA] bg-white" draggable={false} />
          <div className="flex items-center justify-center gap-4 my-4">
            <button type="button" onClick={() => setCopies((c) => Math.max(1, c - 1))} className="w-14 h-14 bg-[#E8EEF4] text-3xl font-bold" aria-label="Kurangi">−</button>
            <div className="text-center min-w-[9rem]"><div className="text-3xl font-extrabold">{copies} lembar</div><div className="text-base text-[#55606E]">{price > 0 ? rp(price * copies) : "Gratis"}</div></div>
            <button type="button" onClick={() => setCopies((c) => Math.min(maxN, c + 1))} className="w-14 h-14 bg-[#E8EEF4] text-3xl font-bold" aria-label="Tambah">+</button>
          </div>
          {err && <p className="mb-2 text-center text-[#B81C34] font-bold">{err}</p>}
          <div className="flex gap-3">
            <button type="button" onClick={() => { setErr(""); setStep("code"); }} className={`${btn} flex-1 bg-[#E8EEF4]`}>Ganti kode</button>
            <button type="button" onClick={proceed} className={`${btn} flex-1 bg-[#E02843] text-white`}>{price > 0 ? "Bayar & cetak" : "Cetak"}</button>
          </div>
        </>)}

        {step === "choose" && (<>
          <p className="text-center text-xl font-bold mb-4">{copies} lembar = {rp(price * copies)}<br /><span className="text-base font-semibold text-[#55606E]">Pilih cara bayar</span></p>
          <div className="flex gap-3">
            <button type="button" onClick={startQris} className={`${btn} flex-1 bg-[#E02843] text-white`}>QRIS</button>
            <button type="button" onClick={() => setCashOpen(true)} className={`${btn} flex-1 bg-[#181B23] text-white`}>Tunai</button>
          </div>
          <button type="button" onClick={() => setStep("pick")} className="mt-3 w-full py-3 bg-[#E8EEF4] font-bold">Kembali</button>
        </>)}

        {step === "qris" && (<>
          <p className="text-center text-xl font-bold mb-3">Scan QRIS: {rp(price * copies)}</p>
          <div className="mx-auto w-64 h-64 bg-white p-2 flex items-center justify-center">
            {!qr ? <span className="font-bold">Membuat QRIS…</span> : qr.qrImageUrl ? <img src={qr.qrImageUrl} alt="QRIS" className="w-full h-full object-contain" draggable={false} /> : qr.qrString ? <QRCodeSVG value={qr.qrString} style={{ width: "100%", height: "100%" }} /> : null}
          </div>
          {qr && <p className="text-center mt-2 text-[#55606E]">Sisa waktu {qr.left} dtk. Setelah lunas, cetakan otomatis keluar.</p>}
          <button type="button" onClick={cancelQris} className="mt-3 w-full py-3 bg-[#E8EEF4] font-bold">Batal</button>
        </>)}

        {step === "done" && (<>
          <p className={`py-8 text-center text-xl font-bold ${msg?.err ? "text-[#B81C34]" : ""}`}>{msg?.t}</p>
          <button type="button" onClick={onClose} className={`${btn} w-full bg-[#E02843] text-white`}>Selesai</button>
        </>)}
      </div>

      {cashOpen && found && (
        <PinModal
          title={`Tunai ${rp(price * copies)} untuk ${copies} lembar. Staf: masukkan PIN kasir setelah menerima uang`}
          confirmLabel="Konfirmasi"
          idleCancelMs={120000}
          onIdle={onClose}
          onCancel={() => setCashOpen(false)}
          verify={async (pin) => { try { await confirmCashPrint({ copies, sessionId: found.sessionId, pin }); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; } }}
          onSuccess={() => { setCashOpen(false); doPrint(copies, copies); }}
        />
      )}
    </div>, document.body);
}
