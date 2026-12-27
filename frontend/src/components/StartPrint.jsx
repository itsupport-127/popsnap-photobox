// Cetak dari layar awal: pelanggan memasukkan KODE UNDUH -> melihat fotonya -> pilih jumlah lembar -> bayar sesuai "Cara bayar cetak"
// (QRIS / tunai + PIN kasir / gratis, sama dengan Add Print di layar hasil) -> cetak.
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { QRCodeSVG } from "qrcode.react";
import appConfig from "../config/appConfig";
import OnScreenKeyboard from "./OnScreenKeyboard";
import PinModal from "./PinModal";
import { useTr } from "../i18n";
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
  const tr = useTr();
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

  // Tempel kode: Ctrl+V (event paste) dan tombol "Tempel" (baca clipboard; di .exe lewat proses utama)
  const applyPasted = (text) => {
    const c = clean(String(text || "")).slice(0, 10);
    if (!c) { setErr(tr("Teks yang ditempel bukan kode unduh.", { id: "Teks yang ditempel bukan kode unduh.", en: "The pasted text is not a download code." })); return; }
    setErr(""); setCode(c);
  };
  async function pasteFromButton() {
    try {
      const raw = window.electronAPI?.kiosk?.readClipboard ? await window.electronAPI.kiosk.readClipboard() : await navigator.clipboard.readText();
      applyPasted(raw);
    } catch { setErr(tr("Tidak bisa membaca clipboard. Tekan Ctrl+V untuk menempel.", { id: "Tidak bisa membaca clipboard. Tekan Ctrl+V untuk menempel.", en: "Can't read the clipboard. Press Ctrl+V to paste." })); }
  }
  useEffect(() => {
    const h = (e) => {
      if (stepRef.current !== "code" || cashRef.current) return;
      e.preventDefault(); e.stopPropagation();
      applyPasted(e.clipboardData?.getData("text"));
    };
    window.addEventListener("paste", h, true); return () => window.removeEventListener("paste", h, true);
  });

  async function lookup() {
    const c = clean(code);
    if (c.length !== 10) { setErr(tr("Kode unduh terdiri dari 10 huruf/angka.", { id: "Kode unduh terdiri dari 10 huruf/angka.", en: "The download code has 10 letters/numbers." })); return; }
    setErr(""); setStep("busy");
    try {
      const r = await fetch(`${API_BASE}/api/print/lookup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: c }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d.error || tr("Kode tidak ditemukan.", { id: "Kode tidak ditemukan.", en: "Code not found." })); setStep("code"); return; }
      const room = await getPrintRoom({ sessionId: d.sessionId });
      if (room !== null && room < 1) { setErr(tr("Batas cetak untuk foto ini sudah tercapai. Hubungi CS.", { id: "Batas cetak untuk foto ini sudah tercapai. Hubungi CS.", en: "The print limit for this photo has been reached. Please contact staff." })); setStep("code"); return; }
      setFound({ ...d, preview: `${API_BASE}${d.imagePath}`, room: room ?? 9 });
      setCopies(1); setStep("pick");
    } catch { setErr(tr("Server booth tidak terjangkau.", { id: "Server booth tidak terjangkau.", en: "Cannot reach the booth server." })); setStep("code"); }
  }

  async function doPrint(n, paid = 0) {
    setStep("busy"); setMsg({ t: tr("Mencetak…", { id: "Mencetak…", en: "Printing…" }) });
    try {
      const dataUrl = await toDataUrl(found.preview);
      const r = await printFinal({ dataUrl, sessionId: found.sessionId, copies: n, template: found.template });
      if (r.ok) setMsg({ t: tr("Dikirim ke printer ({n} lembar) ✓ Terima kasih!", { id: "Dikirim ke printer ({n} lembar) ✓ Terima kasih!", en: "Sent to printer ({n} sheets) ✓ Thank you!" }, { n }) });
      else { if (paid > 0) reportUnprinted({ sessionId: found.sessionId, copies: paid, reason: r.quota ? "quota" : "printer" }); setMsg({ t: paid > 0 ? tr("{error} Pembayaran Anda tercatat, hubungi CS.", { id: "{error} Pembayaran Anda tercatat, hubungi CS.", en: "{error} Your payment has been recorded, please contact staff." }, { error: r.error }) : r.error, err: true }); }
    } catch (e) {
      if (paid > 0) reportUnprinted({ sessionId: found.sessionId, copies: paid, reason: "printer" });
      setMsg({ t: paid > 0 ? tr("Gagal membaca foto / printer. Pembayaran Anda tercatat, hubungi CS.", { id: "Gagal membaca foto / printer. Pembayaran Anda tercatat, hubungi CS.", en: "Could not read the photo / printer. Your payment has been recorded, please contact staff." }) : tr("Gagal membaca foto atau printer.", { id: "Gagal membaca foto atau printer.", en: "Could not read the photo or printer." }), err: true });
    }
    setStep("done");
    setTimeout(() => onClose(), 6000);
  }

  function proceed() {
    if (opts.length === 0) { setMsg({ t: tr("Pembayaran cetak sedang tidak tersedia. Hubungi CS.", { id: "Pembayaran cetak sedang tidak tersedia. Hubungi CS.", en: "Print payment is currently unavailable. Please contact staff." }), err: true }); setStep("done"); return; }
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
      if (ticket.current === my) { setErr(tr("Waktu pembayaran habis.", { id: "Waktu pembayaran habis.", en: "Payment time has expired." })); setStep("pick"); }
    } catch (e) { if (ticket.current === my) { setErr(e.message || tr("Gagal membuat QRIS.", { id: "Gagal membuat QRIS.", en: "Failed to create QRIS." })); setStep("pick"); } }
  }
  const cancelQris = () => { ticket.current++; setStep("pick"); };

  const maxN = Math.max(1, Math.min(found?.room ?? 9, pcfg.copies || 9, 9));
  const card = "bg-[#F4F7FA] text-[#181B23] w-full max-w-xl max-h-[94vh] overflow-auto p-6 shadow-2xl border border-[#C7D0DA]";
  const btn = "px-6 py-4 text-lg font-bold";

  return createPortal(
    <div className="fixed inset-0 z-[250] bg-black/70 flex items-center justify-center p-3" data-kiosk-control>
      <div className={card}>
        <div className="flex items-start justify-between mb-3">
          <h2 className="text-2xl font-extrabold">{tr("Cetak foto", { id: "Cetak foto", en: "Print photo" })}</h2>
          {step !== "busy" && <button type="button" onClick={() => { ticket.current++; onClose(); }} className="px-4 py-2 bg-[#E8EEF4] hover:bg-[#DCE5EE] font-bold" aria-label={tr("Tutup", { id: "Tutup", en: "Close" })}>{tr("Tutup", { id: "Tutup", en: "Close" })}</button>}
        </div>

        {step === "code" && (<>
          <p className="mb-2 text-base">{tr("Masukkan ", { id: "Masukkan ", en: "Enter your " })}<b>{tr("kode unduh", { id: "kode unduh", en: "download code" })}</b>{tr(" (10 huruf/angka di layar hasil atau halaman unduh foto Anda).", { id: " (10 huruf/angka di layar hasil atau halaman unduh foto Anda).", en: " (10 letters/numbers on the result screen or your photo download page)." })}</p>
          <div className="relative mb-2 border-2 border-[#C7D0DA] bg-white text-center text-3xl tracking-widest py-3 px-24 font-mono min-h-[64px]">{fmtCode(clean(code)) || <span className="text-[#9AA5B1]">{tr("KODE UNDUH", { id: "KODE UNDUH", en: "DOWNLOAD CODE" })}</span>}
            <button type="button" onClick={pasteFromButton} className="absolute right-2 top-1/2 -translate-y-1/2 px-3 py-2 text-base font-bold tracking-normal font-sans bg-[#E8EEF4] hover:bg-[#DCE5EE]">📋 {tr("Tempel", { id: "Tempel", en: "Paste" })}</button></div>
          {err && <p className="mb-2 text-[#B81C34] font-bold">{err}</p>}
          <OnScreenKeyboard value={clean(code)} onChange={(v) => setCode(clean(v).slice(0, 10))} maxLength={10} keyW={56} keyH={52} keyGap={6} />
          <button type="button" onClick={lookup} disabled={clean(code).length !== 10} className={`${btn} mt-3 w-full bg-[#E02843] text-white disabled:opacity-40`}>{tr("Cari foto", { id: "Cari foto", en: "Find photo" })}</button>
        </>)}

        {step === "busy" && <p className="py-10 text-center text-xl font-bold">{msg?.t || tr("Mohon tunggu…", { id: "Mohon tunggu…", en: "Please wait…" })}</p>}

        {step === "pick" && found && (<>
          <img src={found.preview} alt={tr("Foto Anda", { id: "Foto Anda", en: "Your photo" })} className="mx-auto max-h-[42vh] object-contain border border-[#C7D0DA] bg-white" draggable={false} />
          <div className="flex items-center justify-center gap-4 my-4">
            <button type="button" onClick={() => setCopies((c) => Math.max(1, c - 1))} className="w-14 h-14 bg-[#E8EEF4] text-3xl font-bold" aria-label={tr("Kurangi", { id: "Kurangi", en: "Decrease" })}>−</button>
            <div className="text-center min-w-[9rem]"><div className="text-3xl font-extrabold">{tr("{n} lembar", { id: "{n} lembar", en: "{n} sheets" }, { n: copies })}</div><div className="text-base text-[#55606E]">{price > 0 ? rp(price * copies) : tr("Gratis", { id: "Gratis", en: "Free" })}</div></div>
            <button type="button" onClick={() => setCopies((c) => Math.min(maxN, c + 1))} className="w-14 h-14 bg-[#E8EEF4] text-3xl font-bold" aria-label={tr("Tambah", { id: "Tambah", en: "Increase" })}>+</button>
          </div>
          {err && <p className="mb-2 text-center text-[#B81C34] font-bold">{err}</p>}
          <div className="flex gap-3">
            <button type="button" onClick={() => { setErr(""); setStep("code"); }} className={`${btn} flex-1 bg-[#E8EEF4]`}>{tr("Ganti kode", { id: "Ganti kode", en: "Change code" })}</button>
            <button type="button" onClick={proceed} className={`${btn} flex-1 bg-[#E02843] text-white`}>{price > 0 ? tr("Bayar & cetak", { id: "Bayar & cetak", en: "Pay & print" }) : tr("Cetak", { id: "Cetak", en: "Print" })}</button>
          </div>
        </>)}

        {step === "choose" && (<>
          <p className="text-center text-xl font-bold mb-4">{tr("{n} lembar = {amt}", { id: "{n} lembar = {amt}", en: "{n} sheets = {amt}" }, { n: copies, amt: rp(price * copies) })}<br /><span className="text-base font-semibold text-[#55606E]">{tr("Pilih cara bayar", { id: "Pilih cara bayar", en: "Choose a payment method" })}</span></p>
          <div className="flex gap-3">
            <button type="button" onClick={startQris} className={`${btn} flex-1 bg-[#E02843] text-white`}>QRIS</button>
            <button type="button" onClick={() => setCashOpen(true)} className={`${btn} flex-1 bg-[#181B23] text-white`}>{tr("Tunai", { id: "Tunai", en: "Cash" })}</button>
          </div>
          <button type="button" onClick={() => setStep("pick")} className="mt-3 w-full py-3 bg-[#E8EEF4] font-bold">{tr("Kembali", { id: "Kembali", en: "Back" })}</button>
        </>)}

        {step === "qris" && (<>
          <p className="text-center text-xl font-bold mb-3">{tr("Scan QRIS: {amt}", { id: "Scan QRIS: {amt}", en: "Scan QRIS: {amt}" }, { amt: rp(price * copies) })}</p>
          <div className="mx-auto w-64 h-64 bg-white p-2 flex items-center justify-center">
            {!qr ? <span className="font-bold">{tr("Membuat QRIS…", { id: "Membuat QRIS…", en: "Creating QRIS…" })}</span> : qr.qrImageUrl ? <img src={qr.qrImageUrl} alt="QRIS" className="w-full h-full object-contain" draggable={false} /> : qr.qrString ? <QRCodeSVG value={qr.qrString} style={{ width: "100%", height: "100%" }} /> : null}
          </div>
          {qr && <p className="text-center mt-2 text-[#55606E]">{tr("Sisa waktu {left} dtk. Setelah lunas, cetakan otomatis keluar.", { id: "Sisa waktu {left} dtk. Setelah lunas, cetakan otomatis keluar.", en: "Time left: {left} s. Once paid, your print comes out automatically." }, { left: qr.left })}</p>}
          <button type="button" onClick={cancelQris} className="mt-3 w-full py-3 bg-[#E8EEF4] font-bold">{tr("Batal", { id: "Batal", en: "Cancel" })}</button>
        </>)}

        {step === "done" && (<>
          <p className={`py-8 text-center text-xl font-bold ${msg?.err ? "text-[#B81C34]" : ""}`}>{msg?.t}</p>
          <button type="button" onClick={onClose} className={`${btn} w-full bg-[#E02843] text-white`}>{tr("Selesai", { id: "Selesai", en: "Done" })}</button>
        </>)}
      </div>

      {cashOpen && found && (
        <PinModal
          title={tr("Tunai {amt} untuk {n} lembar. Staf: masukkan PIN kasir setelah menerima uang", { id: "Tunai {amt} untuk {n} lembar. Staf: masukkan PIN kasir setelah menerima uang", en: "Cash {amt} for {n} sheets. Staff: enter the cashier PIN after receiving the money" }, { amt: rp(price * copies), n: copies })}
          confirmLabel={tr("Konfirmasi", { id: "Konfirmasi", en: "Confirm" })}
          idleCancelMs={120000}
          onIdle={onClose}
          onCancel={() => setCashOpen(false)}
          verify={async (pin) => { try { await confirmCashPrint({ copies, sessionId: found.sessionId, pin }); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; } }}
          onSuccess={() => { setCashOpen(false); doPrint(copies, copies); }}
        />
      )}
    </div>, document.body);
}
