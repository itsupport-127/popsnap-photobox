import React, { useCallback, useEffect, useRef, useState } from "react";
import { getPaymentPinStatus, verifyPaymentPin, lockPaymentMenu, setPaymentPin, clearPaymentPin, resetPaymentPin } from "../services/settingsService";
import { inputCls } from "./editorKit";
import { Btn, Card, Notice, Page } from "./ui";

/**
 * Menu Pembayaran dikunci PIN khusus (kalau sudah dibuat). PIN diperiksa di server; kunci terbuka 10 menit lalu minta lagi.
 * Belum ada PIN = langsung terbuka (dan kartu "PIN Pembayaran" di halaman mengajak membuatnya).
 */
export default function PaymentLock({ children }) {
  const [st, setSt] = useState(null); // { set, unlocked, expiresInSec }
  const [pin, setPin] = useState("");
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [forgot, setForgot] = useState(false); // "Lupa PIN?": reset dengan password akun pemilik
  const [pw, setPw] = useState("");
  const timer = useRef(null);

  const load = useCallback(async () => {
    try {
      const r = await getPaymentPinStatus();
      if (!r) return;
      setSt(r);
      clearTimeout(timer.current);
      if (r.set && r.unlocked && r.expiresInSec > 0) timer.current = setTimeout(load, r.expiresInSec * 1000 + 500); // habis -> minta PIN lagi
    } catch (e) { setErr(e.message); }
  }, []);
  useEffect(() => { load(); const f = () => load(); window.addEventListener("payment-locked", f); window.addEventListener("payment-locked-refresh", f); return () => { window.removeEventListener("payment-locked", f); window.removeEventListener("payment-locked-refresh", f); clearTimeout(timer.current); }; }, [load]);

  async function submit(e) {
    e?.preventDefault();
    if (!pin) return;
    setBusy(true); setErr(null);
    try { await verifyPaymentPin(pin); setPin(""); await load(); }
    catch (ex) { setErr(ex.message); setPin(""); }
    finally { setBusy(false); }
  }

  async function doReset(e) {
    e?.preventDefault();
    if (!pw) return;
    setBusy(true); setErr(null);
    try { await resetPaymentPin({ password: pw }); setPw(""); setForgot(false); await load(); }
    catch (ex) { setErr(ex.message); setPw(""); }
    finally { setBusy(false); }
  }

  if (!st) return <Page title="Pembayaran">{err ? <Notice tone="warn">{err}</Notice> : <p className="text-[13px] text-[#6B7684]">Memeriksa…</p>}</Page>;
  if (st.set && !st.unlocked) {
    return (
      <Page title="Pembayaran" subtitle="Menu ini dikunci. Masukkan PIN Pembayaran untuk membuka.">
        <Card title="Masukkan PIN Pembayaran" hint="Ini PIN khusus menu Pembayaran, bukan password akun. Terbuka 10 menit, lalu terkunci lagi.">
          <form onSubmit={submit} className="p-4 flex flex-wrap items-center gap-2">
            <input type="password" autoFocus autoComplete="off" className={`${inputCls} !w-56`} value={pin} onChange={(e) => { setPin(e.target.value); setErr(null); }} placeholder="PIN Pembayaran" disabled={busy} />
            <Btn variant="primary" type="submit" disabled={busy || !pin}>Buka</Btn>
            {err && !forgot && <span className="text-[13px] font-bold text-[#B81E36]">{err}</span>}
          </form>
          <div className="px-4 pb-4">
            {!forgot ? (
              <button type="button" className="text-[12px] font-bold text-[#E02843] hover:underline" onClick={() => { setForgot(true); setErr(null); }}>Lupa PIN?</button>
            ) : (
              <form onSubmit={doReset} className="flex flex-wrap items-center gap-2">
                <span className="w-full text-[12px] text-[#55606E]">Khusus pemilik (akun yang boleh mengelola pengguna): masukkan PASSWORD akun Anda sendiri untuk menghapus PIN ini. Setelah itu buat PIN baru di halaman Pembayaran. Tercatat di Log.</span>
                <input type="password" autoComplete="current-password" className={`${inputCls} !w-56`} value={pw} onChange={(e) => { setPw(e.target.value); setErr(null); }} placeholder="Password akun Anda" disabled={busy} />
                <Btn variant="primary" type="submit" disabled={busy || !pw}>Reset PIN</Btn>
                <button type="button" className="text-[12px] text-[#55606E] hover:underline" onClick={() => { setForgot(false); setPw(""); setErr(null); }}>Batal</button>
                {err && <span className="w-full text-[13px] font-bold text-[#B81E36]">{err}</span>}
              </form>
            )}
          </div>
        </Card>
      </Page>
    );
  }
  return (
    <>
      {st.set && (
        <div className="max-w-5xl mx-auto px-4 sm:px-6 pt-3 flex items-center gap-2 text-[12px] text-[#55606E]">
          <span>🔓 Menu Pembayaran terbuka sementara.</span>
          <button type="button" className="font-bold text-[#E02843] hover:underline" onClick={async () => { await lockPaymentMenu(); load(); }}>Kunci sekarang</button>
        </div>
      )}
      {children}
    </>
  );
}

/** Kartu untuk membuat / mengganti / menghapus PIN Pembayaran (hanya yang berhak mengatur gateway). */
export function PaymentPinCard() {
  const [set, setSet] = useState(null);
  const [cur, setCur] = useState("");
  const [pin, setPin] = useState("");
  const [pin2, setPin2] = useState("");
  const [msg, setMsg] = useState(null); // { t, err }
  const [busy, setBusy] = useState(false);
  useEffect(() => { getPaymentPinStatus().then((r) => r && setSet(r.set)).catch(() => {}); }, []);
  if (set === null) return null;

  async function save() {
    setMsg(null);
    if (pin.length < 4 || pin.length > 32) return setMsg({ t: "PIN harus 4-32 karakter.", err: true });
    if (pin !== pin2) return setMsg({ t: "Ulangi PIN: isinya tidak sama.", err: true });
    setBusy(true);
    try { await setPaymentPin({ pin, current: cur }); await verifyPaymentPin(pin); /* tetap terbuka: baru saja memasukkan PIN */ setSet(true); setCur(""); setPin(""); setPin2(""); setMsg({ t: set ? "PIN Pembayaran diganti." : "PIN Pembayaran dibuat. Menu Pembayaran sekarang terkunci setelah 10 menit." }); window.dispatchEvent(new Event("payment-locked-refresh")); }
    catch (e) { setMsg({ t: e.message, err: true }); }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!cur) return setMsg({ t: "Isi PIN yang sekarang dulu.", err: true });
    if (!window.confirm("Hapus PIN Pembayaran? Menu Pembayaran tidak akan dikunci lagi.")) return;
    setBusy(true); setMsg(null);
    try { await clearPaymentPin({ current: cur }); setSet(false); setCur(""); setMsg({ t: "PIN Pembayaran dihapus." }); }
    catch (e) { setMsg({ t: e.message, err: true }); }
    finally { setBusy(false); }
  }
  return (
    <Card title="PIN Pembayaran (kunci kedua)" hint="Menu Pembayaran meminta PIN ini setelah login. Mengubah mode bayar, pengaturan gateway, dan API key kasir tidak bisa tanpa PIN, bahkan lewat API.">
      <div className="p-4 flex flex-col gap-2 max-w-md">
        {set && <input type="password" autoComplete="off" className={inputCls} placeholder="PIN yang sekarang" value={cur} onChange={(e) => setCur(e.target.value)} disabled={busy} />}
        <input type="password" autoComplete="new-password" className={inputCls} placeholder={set ? "PIN baru (4-32 karakter)" : "Buat PIN (4-32 karakter)"} value={pin} onChange={(e) => setPin(e.target.value)} disabled={busy} />
        <input type="password" autoComplete="new-password" className={inputCls} placeholder="Ulangi PIN" value={pin2} onChange={(e) => setPin2(e.target.value)} disabled={busy} />
        <div className="flex flex-wrap items-center gap-2">
          <Btn variant="primary" onClick={save} disabled={busy || !pin}>{set ? "Ganti PIN" : "Buat PIN"}</Btn>
          {set && <Btn variant="danger" onClick={remove} disabled={busy}>Hapus PIN</Btn>}
          {msg && <span className={`text-[13px] font-bold ${msg.err ? "text-[#B81E36]" : "text-[#1F7A3F]"}`}>{msg.t}</span>}
        </div>
        {set && <p className="text-[12px] text-[#6B7684]">Lupa PIN? Tidak bisa dilihat ulang. Hubungi pemilik sistem untuk mengatur ulang lewat pengaturan di folder data aplikasi.</p>}
      </div>
    </Card>
  );
}
