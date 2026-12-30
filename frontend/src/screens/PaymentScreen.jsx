import useShape from "../hooks/useShape";
import React, { useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import appConfig from "../config/appConfig";
import { flatPrice, previousStep } from "../state/sessionMachine";
import useCountdown from "../hooks/useCountdown";
import { createQrisPayment, checkPaymentStatus, validateVoucher, quoteDiscount } from "../services/paymentService";
import { getPublicSettings } from "../services/settingsService";
import { getPrintRoom } from "../services/printService";
import OnScreenKeyboard from "../components/OnScreenKeyboard";
import useCodeEntry, { extractCode, CODE_MAX } from "../hooks/useCodeEntry";
import StepBadge from "../components/StepBadge";
import StripNotice from "../components/StripNotice";
import TemplateDecor from "../components/TemplateDecor";
import { PAYMENT_ICONS } from "../components/paymentIcons";
import BrandLogo from "../components/BrandLogo";
import { useTr } from "../i18n";

/**
 * Tahap 4: Pembayaran (QRIS / voucher), batas waktu 45 detik.
 *
 * QRIS: generate kode QRIS dinamis (stub sekarang, nanti disambung Midtrans),
 *       lalu poll status pembayaran.
 * Voucher: kasir kasih kode ke konsumen, konsumen input manual, divalidasi
 *          ke database lokal (bisa offline).
 */
export default function PaymentScreen({ session, dispatch }) {
  const tr = useTr();
  const flat = session.mode === "photo" && !session.selectedTemplate; // bayar dulu: template belum dipilih, harga tetap per sesi
  const [voucherInput, setVoucherInput] = useState("");
  const [voucherError, setVoucherError] = useState(null);
  const [qrisData, setQrisData] = useState(null);
  const [qrisError, setQrisError] = useState(null);
  const [offline, setOffline] = useState(false); // internet booth mati -> QRIS cashless tidak bisa
  const [methods, setMethods] = useState(null); // null = lagi memeriksa; ["voucher"] / ["qris"] / ["voucher","qris"]
  const pollIntervalRef = useRef(null);
  const expiredRef = useRef(false); // layar "waktu pembayaran habis" sedang tampil
  const autoPickedRef = useRef(false);
  // Diskon kasir (hanya kalau admin menyalakan & internet/kasir terhubung). quote = promo otomatis; codeRef = kode yang diketik tamu.
  const [discountOn, setDiscountOn] = useState(false);
  const [quote, setQuote] = useState(null);
  const discountCodeRef = useRef("");
  // Mode print di depan: null = belum dipilih (layar pilih jumlah cetak tampil dulu); angka = sudah dipilih (0 = tanpa cetak tambahan)
  const [upfront, setUpfront] = useState(null); // { price, max } bila mode aktif untuk sesi ini, atau false
  const [copies, setCopies] = useState(null);
  const copiesRef = useRef(0);
  const [voucherNote, setVoucherNote] = useState(null);
  useEffect(() => { dispatch({ type: "SET_PREPAID_COPIES", payload: { copies: 0 } }); }, []); // sesi baru / kembali ke layar ini: tidak ada cetak yang terbawa

  // Cek metode bayar yang AKTIF saat ini (internet mati -> QRIS otomatis hilang, tinggal voucher)
  useEffect(() => {
    let cancelled = false;
    getPublicSettings()
      .then((s) => {
        if (cancelled) return;
        setDiscountOn(!!s.payment.discount); setMethods(s.payment.methods); if (s.payment.qrisDown) setOffline(true);
        // Mode print di depan: hanya mode Foto, QRIS aktif & terjangkau, dan harga cetak > 0. Batas pilihan sama dengan hitungan server.
        const pr = s.printing || {};
        let max = Math.max(1, Math.min(9, pr.copies || 1));
        if (pr.limit?.enabled) max = Math.min(max, Math.max(0, (pr.limit.perSession || 0) - (pr.auto ? pr.autoCopies || 1 : 0)));
        const eligible = session.mode === "photo" && pr.enabled && pr.upfront && pr.price > 0 && s.payment.methods.includes("qris") && !s.payment.qrisDown;
        if (!eligible) return setUpfront(false);
        // Batas pilihan dihitung SERVER (cetak otomatis yang gratis ikut memakai jatah, plus batas per sesi / per event); rumus lokal hanya cadangan
        getPrintRoom({ upfront: true }).then((room) => {
          if (cancelled) return;
          const m = room ?? max;
          setUpfront(m >= 1 ? { price: pr.price, max: m } : false);
        });
      })
      .catch(() => !cancelled && setMethods(["voucher"]));
    return () => { cancelled = true; };
  }, []);

  // Promo otomatis kasir: tampilkan harga setelah promo di layar pilih metode (server menghitung ulang saat QRIS dibuat)
  useEffect(() => {
    if (!discountOn || session.mode !== "photo" && !session.price) return;
    let cancelled = false;
    quoteDiscount({ templateId: session.selectedTemplate?.id, mode: session.mode, flat }).then((q) => { if (!cancelled && q?.enabled && q.ok && q.discount > 0) setQuote(q); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [discountOn]);

  // Cuma 1 metode aktif -> langsung dipilih, konsumen gak perlu klik apa-apa lagi
  useEffect(() => {
    if (!methods || methods.length !== 1 || session.paymentMethod || autoPickedRef.current) return;
    if (upfront === null || (upfront && copies === null)) return; // menunggu pengaturan cetak / pilihan jumlah cetak dulu
    autoPickedRef.current = true;
    if (methods[0] === "free") { // mode tanpa pembayaran: lewati layar bayar, langsung lanjut (bayarnya di aplikasi kasir)
      dispatch({ type: "SELECT_PAYMENT_METHOD", payload: { method: "free" } });
      dispatch({ type: "PAYMENT_SUCCESS", payload: { sessionId: crypto.randomUUID() } });
      return;
    }
    if (methods[0] === "qris") handleSelectQris();
    else dispatch({ type: "SELECT_PAYMENT_METHOD", payload: { method: "voucher" } });
  }, [methods, session.paymentMethod, upfront, copies]);

  // Mode foto: kembali ke pilih template (kecuali template sudah ditentukan admin). Mode lain: batalkan sesi.
  const backToTemplates = previousStep(session, "payment") === "template"; // bayar dulu / langkah lain di depan: Kembali = batalkan sesi
  const goBack = () => dispatch({ type: backToTemplates ? "BACK_TO_TEMPLATE_SELECT" : "CANCEL_SESSION" });
  // Layar "Waktu pembayaran habis" tidak boleh menunggu selamanya kalau tamu sudah pergi: kembali otomatis setelah 30 detik
  useEffect(() => {
    if (session.paymentStatus !== "expired") return;
    // Pengecekan QRIS TIDAK dihentikan: tamu yang membayar di detik terakhir tetap dikenali selama layar "waktu habis" tampil (sampai kembali otomatis)
    expiredRef.current = true;
    const t = setTimeout(goBack, (appConfig.timers.paymentExpired || 30) * 1000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.paymentStatus]);
  const kbMode = appConfig.settings?.general?.virtualKeyboard ?? "off"; // off | builtin | windows
  const useKeyboard = kbMode === "builtin";
  const voucherInputRef = useRef(null);
  const price = session.mode === "photo" ? (session.selectedTemplate ? session.selectedTemplate.price : flatPrice()) : session.price;
  const MODE_NAME = { photo: tr("Foto", { id: "Foto", en: "Photo" }), gif: "GIF", boomerang: "Boomerang", video: "Video" };

  // QRIS lunas: tampilkan "Payment successful" sebentar sebelum lanjut; hitung mundur dihentikan supaya tidak kedaluwarsa di jeda ini
  const [qrisPaid, setQrisPaid] = useState(false);
  const paidTimerRef = useRef(null);
  const { remaining } = useCountdown(
    appConfig.timers.payment,
    () => dispatch({ type: "PAYMENT_EXPIRED" }),
    session.paymentStatus !== "paid" && !qrisPaid
  );

  // Pastikan polling BERHENTI kalau komponen ini di-unmount (misal konsumen
  // klik Back di tengah proses QRIS) — supaya gak ada dispatch "PAYMENT_SUCCESS"
  // nyasar setelah user udah pindah layar.
  useEffect(() => {
    return () => {
      if (pollIntervalRef.current) { clearInterval(pollIntervalRef.current); pollIntervalRef.current = null; }
      if (paidTimerRef.current) clearTimeout(paidTimerRef.current);
    };
  }, []);

  async function handleSelectQris(codeArg) {
    // onClick mengirim event, bukan teks: hanya string yang dianggap kode diskon baru
    if (typeof codeArg === "string") discountCodeRef.current = codeArg;
    dispatch({ type: "SELECT_PAYMENT_METHOD", payload: { method: "qris" } });
    setQrisError(null);
    setQrisData(null);
    try {
      const payment = await createQrisPayment({ templateId: session.selectedTemplate?.id, flat, mode: session.mode, discountCode: discountCodeRef.current, printCopies: copiesRef.current });
      dispatch({ type: "SET_PREPAID_COPIES", payload: { copies: payment.printCopies || 0 } }); // jumlah yang BENAR-BENAR ditagih server
      setQrisData(payment);
      pollPayment(payment.orderId);
    } catch (err) {
      setQrisError(err.message);
    }
  }

  // Semua QR yang pernah ditampilkan di layar ini tetap dipantau: kalau tamu terlanjur membayar QR lama (mis. sebelum mengetik kode diskon),
  // sesinya tetap jalan, bukan "sudah bayar tapi tidak masuk".
  const orderIdsRef = useRef([]);
  function pollPayment(orderId) {
    if (!orderIdsRef.current.includes(orderId)) orderIdsRef.current.push(orderId);
    if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
    let polling = false;
    const me = setInterval(async () => {
      if (polling) return; // putaran sebelumnya belum selesai (jaringan lambat): jangan tumpang tindih
      polling = true;
      try {
      for (const id of [...orderIdsRef.current]) {
        const status = await checkPaymentStatus(id);
        if (pollIntervalRef.current !== me) return; // sudah dihentikan / diganti saat menunggu: jangan mulai sesi dua kali
        if (status === "paid") {
          clearInterval(me); pollIntervalRef.current = null;
          setQrisPaid(true);
          paidTimerRef.current = setTimeout(() => dispatch({ type: "PAYMENT_SUCCESS", payload: { sessionId: id } }), expiredRef.current ? 0 : 2200);
          return;
        }
      }
      } finally { polling = false; }
    }, 2000);
    pollIntervalRef.current = me;
  }

  // Keyboard fisik langsung mengisi kode tanpa klik kolom isian (berlaku di semua mode keyboard)
  useCodeEntry({
    active: session.paymentMethod === "voucher" && session.paymentStatus !== "expired",
    setValue: (fn) => { setVoucherInput(fn); setVoucherError(null); },
    maxLength: CODE_MAX,
    onSubmit: () => handleVoucherSubmit(),
    inputRef: voucherInputRef,
  });

  // Tombol "Tempel" untuk layar sentuh (tanpa Ctrl+V): baca clipboard lalu isi kolom
  const [pasteMsg, setPasteMsg] = useState(null);
  async function pasteFromClipboard() {
    setPasteMsg(null);
    try {
      // Di aplikasi desktop (.exe) baca lewat proses utama; navigator.clipboard hanya cadangan (browser biasa)
      const raw = window.electronAPI?.kiosk?.readClipboard ? await window.electronAPI.kiosk.readClipboard() : await navigator.clipboard.readText();
      const code = extractCode(raw, CODE_MAX);
      if (!code) return setPasteMsg(tr("Clipboard kosong.", { id: "Clipboard kosong.", en: "Clipboard is empty." }));
      setVoucherInput(code);
      setVoucherError(null);
    } catch {
      setPasteMsg(tr("Tidak bisa membaca clipboard. Tekan Ctrl+V di keyboard.", { id: "Tidak bisa membaca clipboard. Tekan Ctrl+V di keyboard.", en: "Can't read the clipboard. Press Ctrl+V on the keyboard." }));
    }
  }

  // Mode "keyboard Windows": buka keyboard sentuh Windows (aplikasi desktop) begitu kolom kode tampil
  useEffect(() => {
    if (kbMode === "windows" && session.paymentMethod === "voucher") window.electronAPI?.kiosk?.showTouchKeyboard?.();
  }, [kbMode, session.paymentMethod]);

  async function handleVoucherSubmit() {
    if (!voucherInput.trim()) return setVoucherError(tr("Masukkan kode voucher dulu.", { id: "Masukkan kode voucher dulu, ya.", en: "Please enter your voucher code first." }));
    const result = await validateVoucher(voucherInput, { templateId: session.selectedTemplate?.id, flat, mode: session.mode });
    if (result.valid) {
      dispatch({ type: "PAYMENT_SUCCESS", payload: { sessionId: result.orderNo || `VCH-${voucherInput}` } });
      return;
    }
    // Bukan voucher bayar-di-kasir: coba sebagai KODE DISKON kasir (hanya kalau diskon dinyalakan & kasir terjangkau)
    if (discountOn && /tidak ditemukan|tidak aktif/i.test(result.reason || "")) {
      const q = await quoteDiscount({ templateId: session.selectedTemplate?.id, flat, mode: session.mode, code: voucherInput.trim() });
      if (q?.enabled && q.ok && q.code) {
        setQuote(q);
        return handleSelectQris(voucherInput.trim().toUpperCase()); // lanjut ke QR dengan harga setelah diskon
      }
      if (q?.enabled && (q.error || q.unreachable)) {
        return setVoucherError(q.unreachable ? tr("Kode diskon belum bisa dicek (kasir tidak terjangkau). Coba lagi sebentar.", { id: "Kode diskon belum bisa dicek (kasir tidak terjangkau). Coba lagi sebentar ya.", en: "The discount code can't be checked right now (cashier unreachable). Please try again shortly." }) : q.error);
      }
    }
    setVoucherError(result.reason || tr("Kode voucher tidak valid.", { id: "Kode voucher tidak valid.", en: "Invalid voucher code." }));
  }

  if (methods?.[0] === "free") return null; // tanpa pembayaran: tidak ada layar bayar (langsung diteruskan oleh efek di atas)

  if (session.paymentStatus === "expired") {
    const toTemplates = backToTemplates;
    return (
      <StripNotice
        title={tr("Waktu pembayaran habis", { id: "Waktu pembayaran habis", en: "Payment time is up" })}
        message={toTemplates ? tr("Tenang, kamu bisa pilih template lagi dan coba bayar ulang.", { id: "Tenang, kamu bisa pilih template lagi dan coba bayar ulang.", en: "No worries, you can pick a template again and retry the payment." }) : tr("Yuk mulai lagi dari awal.", { id: "Yuk mulai lagi dari awal.", en: "Let's start over from the beginning." })}
        actionLabel={toTemplates ? tr("Kembali Pilih Template", { id: "Kembali Pilih Template", en: "Back to Templates" }) : tr("Kembali ke Awal", { id: "Kembali ke Awal", en: "Back to Start" })}
        onAction={goBack}
      />
    );
  }

  // Mode print di depan: pilih jumlah cetak dulu (sebelum memilih cara bayar), total digabung dengan harga sesi
  if (upfront && copies === null && !session.paymentMethod && methods && methods[0] !== "free") {
    return (
      <PrintChoice
        baseText={price > 0 ? `${MODE_NAME[session.mode]} · Rp ${Number(quote?.discount > 0 && quote.final > 0 ? quote.final : price).toLocaleString("id-ID")}` : null}
        basePrice={price > 0 ? (quote?.discount > 0 && quote.final > 0 ? quote.final : price) : 0}
        unitPrice={upfront.price}
        max={upfront.max}
        remaining={remaining}
        onBack={goBack}
        onNext={(n) => { copiesRef.current = n; setCopies(n); }}
      />
    );
  }

  // Dua metode aktif -> layar pilih metode (desain "Payment"). Satu metode = langsung ke langkah berikutnya (tanpa layar ini).
  if (!session.paymentMethod && methods?.length > 1) {
    return (
      <PaymentSelect
        priceText={price > 0 ? `${MODE_NAME[session.mode]} · ${quote?.discount > 0 && quote.final > 0 ? `Rp ${Number(quote.final).toLocaleString("id-ID")} ${tr("(hemat Rp {d})", { id: "(hemat Rp {d})", en: "(save Rp {d})" }, { d: Number(quote.discount).toLocaleString("id-ID") })}` : `Rp ${Number(price).toLocaleString("id-ID")}`}${copies > 0 && upfront ?  ` ${tr("+ {n} cetak Rp {p} = Rp {t}", { id: "+ {n} cetak Rp {p} = Rp {t}", en: "+ {n} print(s) Rp {p} = Rp {t}" }, { n: copies, p: Number(upfront.price * copies).toLocaleString("id-ID"), t: Number((quote?.discount > 0 && quote.final > 0 ? quote.final : price) + upfront.price * copies).toLocaleString("id-ID") })}` : ""}` : null}
        remaining={remaining}
        onBack={goBack}
        onQr={handleSelectQris}
        qrOffline={offline}
        onVoucher={() => { copiesRef.current = 0; if (copies > 0) setVoucherNote(tr("Voucher hanya untuk sesi foto. Cetak tambahan bisa dipilih lewat tombol ADD PRINT di akhir sesi.", { id: "Voucher hanya untuk sesi foto. Cetak tambahan bisa dipilih lewat tombol TAMBAH CETAK di akhir sesi.", en: "Vouchers only cover the photo session. You can add extra prints with the ADD PRINT button at the end of the session." })); dispatch({ type: "SELECT_PAYMENT_METHOD", payload: { method: "voucher" } }); }}
      />
    );
  }

  if (session.paymentMethod === "qris") {
    return (
      <PaymentQr
        qrisData={qrisData}
        qrisError={qrisError}
        paid={qrisPaid}
        remaining={remaining}
        onBack={goBack}
        onRetry={handleSelectQris}
        savings={qrisData?.discount > 0 ? { gross: qrisData.grossAmount, discount: qrisData.discount, name: qrisData.promoName } : null}
        onUseCode={discountOn && !qrisPaid && !discountCodeRef.current ? () => dispatch({ type: "SELECT_PAYMENT_METHOD", payload: { method: "voucher" } }) : null}
      />
    );
  }

  if (session.paymentMethod === "voucher") {
    return (
      <PaymentVoucher
        qrisDown={offline}
        value={voucherInput}
        onChange={(v) => { setVoucherInput(v); setVoucherError(null); }}
        error={voucherError}
        onSubmit={handleVoucherSubmit}
        onBack={goBack}
        remaining={remaining}
        inputRef={voucherInputRef}
        useKeyboard={useKeyboard}
        kbMode={kbMode}
        onPaste={pasteFromClipboard}
        pasteMsg={pasteMsg || voucherNote}
      />
    );
  }

  // Menunggu daftar metode pembayaran dari backend
  return (
    <div className="kiosk-screen h-full w-full flex items-center justify-center">
      <TemplateDecor />
      <p className="relative z-10 text-white/90 font-bold italic text-lg">{tr("Memeriksa metode pembayaran...", { id: "Memeriksa metode pembayaran...", en: "Checking payment methods..." })}</p>
    </div>
  );
}

// Satuan desain: 1 = 1px pada kanvas 1728x1117 (lihat .strip-screen di index.css)
const U = (n) => `calc(var(--u) * ${n})`;

function PaymentSelect({ priceText, remaining, onBack, onQr, onVoucher, qrOffline }) {
  const tr = useTr();
  const shape = useShape();
  const portrait = shape === "portrait";
  const k = portrait ? 1.13 : 1; // kartu metode lebih besar di layar tegak
  const cards = [
    { key: "qr", label: "QR", icon: PAYMENT_ICONS.qr, left: { portrait: 105, square: 181, landscape: 422 }[shape], onClick: onQr },
    { key: "voucher", label: "Voucher", icon: PAYMENT_ICONS.voucher, left: { portrait: 545, square: 640, landscape: 909 }[shape], onClick: onVoucher },
  ];
  const L = shape === "square"
    ? { logo: { left: 470, top: 70, width: 260 }, title: { left: 200, top: 250, width: 800, fs: 56 }, price: { left: 200, top: 360, width: 800 }, cardTop: 470, back: { left: 70, top: 1100 } }
    : portrait
    ? { logo: { left: 410, top: 90, width: 260 }, title: { left: 90, top: 400, width: 900, fs: 60 }, price: { left: 90, top: 512, width: 900 }, cardTop: 640, back: { left: 78, top: 1630 } }
    : { logo: { left: 129, top: 98, width: 212 }, title: { left: 481, top: 213, width: 767, fs: 64 }, price: { left: 481, top: 322, width: 767 }, cardTop: 392, back: { left: 134, top: 955 } };
  return (
    <div className="kiosk-screen strip-screen h-full w-full overflow-hidden" data-shape={shape}>
      <TemplateDecor />
      <StepBadge step={4} time={`${remaining}s`} />
      <div className="strip-stage">
        <BrandLogo draggable={false} className="strip-logo" style={{ left: U(L.logo.left), top: U(L.logo.top), width: U(L.logo.width) }} />

        <h2 className="pay-title" style={{ left: U(L.title.left), top: U(L.title.top), width: U(L.title.width), height: U(96), fontSize: U(L.title.fs) }}>{tr("Select your payment", { id: "Pilih pembayaranmu", en: "Select your payment" })}</h2>
        {priceText && <p className="pay-price" style={{ left: U(L.price.left), top: U(L.price.top), width: U(L.price.width), fontSize: U(30) }}>{priceText}</p>}

        {cards.map((c) => (
          <button key={c.key} onClick={c.onClick} disabled={qrOffline && c.key === "qr"} className="pay-card" style={{ ...(qrOffline && c.key === "qr" ? { opacity: 0.4, filter: "grayscale(.6)" } : null), left: U(c.left), top: U(L.cardTop), width: U(379 * k), height: U(518 * k), borderRadius: U(71 * k) }}>
            <svg className="pay-card__icon" viewBox="0 0 379 518" fill="none" aria-hidden="true" dangerouslySetInnerHTML={{ __html: c.icon }} />
            <span className="pay-card__label" style={{ left: U(32 * k), bottom: U(28.7 * k), width: U(318.3 * k), height: U(64.2 * k), fontSize: U(41 * k) }}>{c.label}</span>
          </button>
        ))}

        {qrOffline && <p className="pay-price" style={{ left: U(L.price.left), top: U(L.cardTop + 518 * k + 36), width: U(L.price.width), fontSize: U(30), lineHeight: 1.3 }}>{tr("QRIS cashless tidak dapat digunakan saat ini.", { id: "QRIS cashless tidak dapat digunakan saat ini.", en: "Cashless QRIS is unavailable right now." })}<br />{tr("Silakan hubungi CS untuk bantuan pembayaran.", { id: "Silakan hubungi CS untuk bantuan pembayaran.", en: "Please contact staff for payment help." })}</p>}

        <button onClick={onBack} className="strip-btn" style={{ left: U(L.back.left), top: U(L.back.top), width: U(192), height: U(63), fontSize: U(30) }}>{tr("BACK", { id: "KEMBALI", en: "BACK" })}</button>
      </div>
    </div>
  );
}

/** Mode print di depan: tamu memilih jumlah cetak SEBELUM memilih cara bayar. 0 = tanpa cetak tambahan. Total = harga sesi + cetak. */
function PrintChoice({ baseText, basePrice, unitPrice, max, remaining, onBack, onNext }) {
  const tr = useTr();
  const shape = useShape();
  const portrait = shape === "portrait";
  const [n, setN] = useState(0);
  const CW = { landscape: 1728, portrait: 1080, square: 1200 }[shape], CH = { landscape: 1117, portrait: 1800, square: 1200 }[shape];
  const pw = portrait ? 820 : 882, ph = 400, x0 = CW / 2 - pw / 2, y0 = CH / 2 - 150;
  const pillW = pw - 303, pillX = x0 + (pw - pillW) / 2;
  const circle = { position: "absolute", width: U(68), height: U(68), padding: 0, borderRadius: "50%", fontSize: U(60), lineHeight: 1, display: "flex", alignItems: "center", justifyContent: "center", background: "rgb(var(--pop-pink))", color: "#fff" };
  const extra = unitPrice * n, rp = (v) => `Rp ${Number(v).toLocaleString("id-ID")}`;
  const logo = { portrait: { left: 410, top: 90, width: 260 }, square: { left: 470, top: 70, width: 260 }, landscape: { left: 129, top: 98, width: 212 } }[shape];
  const back = { portrait: { left: 78, top: 1630 }, square: { left: 70, top: 1100 }, landscape: { left: 134, top: 955 } }[shape];
  return (
    <div className="kiosk-screen strip-screen h-full w-full overflow-hidden" data-shape={shape}>
      <TemplateDecor />
      <StepBadge step={4} time={`${remaining}s`} />
      <div className="strip-stage">
        <BrandLogo draggable={false} className="strip-logo" style={{ left: U(logo.left), top: U(logo.top), width: U(logo.width) }} />
        <div className="strip-panel" style={{ left: U(x0), top: U(y0), width: U(pw), height: U(ph), borderRadius: U(57) }} />
        <div className="pay-title" style={{ left: U(x0 + 52), top: U(y0 + 36), width: U(pw - 104), height: U(67), fontSize: U(40) }}>{tr("ADD PRINT?", { id: "TAMBAH CETAK?", en: "ADD PRINT?" })}</div>
        {baseText && <p style={{ left: U(x0), top: U(y0 + 106), width: U(pw), margin: 0, textAlign: "center", fontSize: U(26), fontStyle: "italic", fontWeight: 700, color: "#000" }}>{baseText}</p>}
        <div className="strip-tray" style={{ left: U(pillX), top: U(y0 + 156), width: U(pillW), height: U(120), borderRadius: U(60), display: "flex", alignItems: "center", justifyContent: "center", fontSize: U(110), fontWeight: 800, color: "#000" }}>{n}</div>
        <button type="button" className="strip-btn" aria-label={tr("Kurangi", { id: "Kurangi", en: "Decrease" })} disabled={n <= 0} onClick={() => setN((v) => Math.max(0, v - 1))} style={{ ...circle, left: U(pillX - 35), top: U(y0 + 182), opacity: n <= 0 ? 0.55 : 1 }}>−</button>
        <button type="button" className="strip-btn" aria-label={tr("Tambah", { id: "Tambah", en: "Increase" })} disabled={n >= max} onClick={() => setN((v) => Math.min(max, v + 1))} style={{ ...circle, left: U(pillX + pillW - 34), top: U(y0 + 182), opacity: n >= max ? 0.55 : 1 }}>+</button>
        <p style={{ left: U(x0), top: U(y0 + 290), width: U(pw), margin: 0, textAlign: "center", fontSize: U(30), fontStyle: "italic", fontWeight: 800, color: "#000", lineHeight: 1.25 }}>
          {n === 0 ? tr("Tanpa cetak tambahan", { id: "Tanpa cetak tambahan", en: "No extra prints" }) : tr("{n} lembar × {u} = {e}", { id: "{n} lembar × {u} = {e}", en: "{n} sheet(s) × {u} = {e}" }, { n, u: rp(unitPrice), e: rp(extra) })}
          {basePrice > 0 && <><br />{tr("Total bayar: {t}", { id: "Total bayar: {t}", en: "Total to pay: {t}" }, { t: rp(basePrice + extra) })}</>}
        </p>
        <button type="button" className="strip-btn" onClick={() => onNext(n)} style={{ left: U(CW / 2 - 90), top: U(y0 + ph + 40), width: U(180), height: U(63), fontSize: U(36), background: "rgb(var(--pop-pink))", color: "#fff" }}>{tr("NEXT", { id: "LANJUT", en: "NEXT" })}</button>
        <button onClick={onBack} className="strip-btn" style={{ left: U(back.left), top: U(back.top), width: U(192), height: U(63), fontSize: U(30) }}>{tr("BACK", { id: "KEMBALI", en: "BACK" })}</button>
      </div>
    </div>
  );
}

const fmtTimer = (sec) => `${String(Math.floor(sec / 60)).padStart(2, "0")}.${String(sec % 60).padStart(2, "0")}`; // 45 -> "00.45"

/** Bingkai bersama layar QR & voucher: logo, pil judul, panel kuning + baki putih, pil hitung mundur. Isi baki = children. */
function PayFrame({ title, titleBox, panel, tray, trayRadius, timerPos, remaining, onBack, children, below, glow = true, shape = "landscape" }) {
  const tr = useTr();
  const logoPos = { portrait: { left: 410, top: 90, width: 260 }, square: { left: 470, top: 60, width: 260 }, landscape: { left: 129, top: 98, width: 212 } }[shape];
  const backPos = { portrait: { left: 78, top: 1630 }, square: { left: 70, top: 1100 }, landscape: { left: 134, top: 955 } }[shape];
  return (
    <div className="kiosk-screen strip-screen h-full w-full overflow-hidden" data-shape={shape}>
      <TemplateDecor glow={glow} />
      <div className="strip-stage">
        <BrandLogo draggable={false} className="strip-logo" style={{ left: U(logoPos.left), top: U(logoPos.top), width: U(logoPos.width) }} />
        <h2 className="pay-title" style={{ left: U(titleBox.left), top: U(titleBox.top), width: U(titleBox.w), height: U(titleBox.h), fontSize: U(titleBox.fs) }}>{title}</h2>

        <div className="strip-panel" style={{ left: U(panel.left), top: U(panel.top), width: U(panel.w), height: U(panel.h) }} />
        <div className="strip-tray" style={{ left: U(tray.left), top: U(tray.top), width: U(tray.w), height: U(tray.h), borderRadius: U(trayRadius) }}>{children}</div>

        {below}
        <div className="pay-timer" role="timer" style={{ left: U(timerPos.left), top: U(timerPos.top), width: U(161), height: U(56), fontSize: U(40) }}>{fmtTimer(remaining)}</div>
        {onBack && <button onClick={onBack} className="strip-btn" style={{ left: U(backPos.left), top: U(backPos.top), width: U(192), height: U(63), fontSize: U(30) }}>{tr("BACK", { id: "KEMBALI", en: "BACK" })}</button>}
      </div>
    </div>
  );
}

// Layar "Scan Here" (QRIS) + keadaan "Payment successful" setelah lunas
function PaymentQr({ qrisData, qrisError, paid, remaining, onBack, onRetry, onUseVoucher, savings, onUseCode }) {
  const tr = useTr();
  const shape = useShape();
  const portrait = shape === "portrait";
  const P = shape === "square"
    ? { titleBox: { left: 386, top: 190, w: 427, h: 96, fs: 64 }, panel: { left: 276, top: 320, w: 648, h: 596 }, tray: { left: 294, top: 338, w: 612, h: 560 }, timerPos: { left: 520, top: 940 }, amount: { left: 276, top: 1010 } }
    : portrait
    ? { titleBox: { left: 327, top: 430, w: 427, h: 96, fs: 64 }, panel: { left: 216, top: 544, w: 648, h: 596 }, tray: { left: 234, top: 562, w: 612, h: 560 }, timerPos: { left: 460, top: 1170 }, amount: { left: 216, top: 1250 } }
    : { titleBox: { left: 651, top: 162, w: 427, h: 96, fs: 64 }, panel: { left: 540, top: 276, w: 648, h: 596 }, tray: { left: 558, top: 294, w: 612, h: 560 }, timerPos: { left: 784, top: 900 }, amount: { left: 540, top: 968 } };
  return (
    <PayFrame
      shape={shape}
      title={tr("Scan Here", { id: "Pindai di Sini", en: "Scan Here" })}
      titleBox={P.titleBox}
      panel={P.panel}
      tray={P.tray}
      trayRadius={85}
      timerPos={P.timerPos}
      remaining={remaining}
      onBack={paid ? null : onBack}
      below={!paid && qrisData?.amount > 0 ? (
        <>
          <p className="pay-amount" style={{ left: U(P.amount.left), width: U(648), top: U(P.amount.top), fontSize: U(34) }}>Rp {qrisData.amount.toLocaleString("id-ID")}</p>
          {savings && <p className="pay-amount" style={{ left: U(P.amount.left), width: U(648), top: U(P.amount.top + 52), fontSize: U(24), opacity: 0.9 }}>{tr("Hemat Rp {d}", { id: "Hemat Rp {d}", en: "You save Rp {d}" }, { d: Number(savings.discount).toLocaleString("id-ID") })}{savings.name ? ` · ${savings.name}` : ""}</p>}
          {!savings && onUseCode && <button type="button" onClick={onUseCode} className="pay-amount" style={{ left: U(P.amount.left), width: U(648), top: U(P.amount.top + 52), fontSize: U(24), textDecoration: "underline", background: "none", border: 0, cursor: "pointer" }}>{tr("Punya kode diskon?", { id: "Punya kode diskon?", en: "Have a discount code?" })}</button>}
        </>
      ) : null}
    >
      {paid ? (
        <>
          <p className="absolute left-0 right-0 text-center font-extrabold italic text-black" style={{ top: U(52), fontSize: U(58), lineHeight: `${U(66)}` }}>{tr("Payment", { id: "Pembayaran", en: "Payment" })}<br />{tr("successful", { id: "berhasil", en: "successful" })}</p>
          <svg className="absolute" viewBox="0 0 280 280" fill="none" aria-hidden="true" style={{ left: U(166), top: U(222), width: U(280), height: U(280) }}>
            <circle cx="140" cy="140" r="124" fill="#36B27E" stroke="#000" strokeWidth="3" />
            <path d="M84 146 L124 186 L198 100" stroke="#fff" strokeWidth="26" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </>
      ) : qrisError ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center" style={{ padding: `0 ${U(60)}`, gap: U(22) }}>
          <p className="font-bold text-pop-pink" style={{ fontSize: U(32), lineHeight: 1.25 }}>{tr("QRIS cashless tidak dapat digunakan saat ini.", { id: "QRIS cashless tidak dapat digunakan saat ini.", en: "Cashless QRIS is unavailable right now." })}<br />{tr("Silakan hubungi CS untuk bantuan pembayaran.", { id: "Silakan hubungi CS untuk bantuan pembayaran.", en: "Please contact staff for payment help." })}</p>
          <p style={{ fontSize: U(20), color: "#8A94A3", margin: 0 }}>{qrisError}</p>
          <div className="flex" style={{ gap: U(16) }}>
            <button onClick={onRetry} className="strip-btn" style={{ width: U(180), height: U(60), fontSize: U(28), position: "static" }}>{tr("Coba lagi", { id: "Coba lagi", en: "Try again" })}</button>
            {onUseVoucher && <button onClick={onUseVoucher} className="strip-btn strip-btn--next" style={{ width: U(220), height: U(60), fontSize: U(28), position: "static" }}>{tr("Pakai voucher", { id: "Pakai voucher", en: "Use voucher" })}</button>}
          </div>
        </div>
      ) : qrisData ? (
        <div className="absolute flex items-center justify-center" style={{ left: U(92), top: U(66), width: U(428), height: U(428) }}>
          {qrisData.qrImageUrl ? (
            // Mode ASLI: Midtrans sudah kasih gambar QR jadi, tinggal tampilkan
            <img src={qrisData.qrImageUrl} alt="QRIS" className="w-full h-full object-contain" draggable={false} />
          ) : (
            // Mode SIMULASI: generate QR dari string dummy
            <QRCodeSVG value={qrisData.qrString} className="w-full h-full" />
          )}
        </div>
      ) : (
        <p className="absolute inset-0 flex items-center justify-center italic font-bold text-pop-muted" style={{ fontSize: U(34) }}>{tr("Menyiapkan QRIS...", { id: "Menyiapkan QRIS...", en: "Preparing QRIS..." })}</p>
      )}
    </PayFrame>
  );
}

// Layar "Input your voucher here"
function PaymentVoucher({ qrisDown, value, onChange, error, onSubmit, onBack, remaining, inputRef, useKeyboard, kbMode, onPaste, pasteMsg }) {
  const tr = useTr();
  const showWinKb = kbMode === "windows" && window.electronAPI?.kiosk?.showTouchKeyboard;
  const shape = useShape();
  const portrait = shape === "portrait";
  const V = shape === "square"
    ? { titleBox: { left: 335, top: 330, w: 530, h: 67, fs: 36 }, panel: { left: 150, top: 420, w: 900, h: 208 }, tray: { left: 170, top: 438, w: 860, h: 172 }, timerPos: { left: 980, top: 60 },
        next: { left: 960, top: 1090 }, paste: { left: 380, top: 655 }, kbBtn: { left: 570, top: 655 }, err: { left: 150, width: 900, top: 705 }, kb: { left: 150, top: 760, width: 900 }, kbSize: { keyW: 80, keyH: 70, keyGap: 10, keyFs: 30, keyR: 14 } }
    : portrait
    ? { titleBox: { left: 275, top: 640, w: 530, h: 67, fs: 36 }, panel: { left: 90, top: 730, w: 900, h: 208 }, tray: { left: 110, top: 748, w: 860, h: 172 }, timerPos: { left: 880, top: 120 },
        next: { left: 810, top: 1630 }, paste: { left: 330, top: 965 }, kbBtn: { left: 520, top: 965 }, err: { left: 90, width: 900, top: 1015 }, kb: { left: 90, top: 1070, width: 900 }, kbSize: { keyW: 80, keyH: 84, keyGap: 10, keyFs: 34, keyR: 14 } }
    : { titleBox: { left: 600, top: 342, w: 529, h: 67, fs: 36 }, panel: { left: 440, top: 438, w: 848, h: 208 }, tray: { left: 460, top: 456, w: 808, h: 172 }, timerPos: { left: 1455, top: 127 },
        next: { left: 1434, top: 968 }, paste: { left: 793, top: 680 }, kbBtn: { left: 952, top: 680 }, err: { left: 440, width: 848, top: 722 }, kb: { left: 452, top: 765, width: 830 }, kbSize: { keyW: 74.5, keyH: 50, keyGap: 9.3, keyFs: 26, keyR: 12 } };
  // Tombol Tempel (+ Keyboard Windows bila ada) dipusatkan terhadap panel input, di semua bentuk layar
  const btnW = showWinKb ? 141 + 20 + 180 : 141;
  const pasteLeft = V.panel.left + V.panel.w / 2 - btnW / 2;
  return (
    <PayFrame
      shape={shape}
      glow={false}
      title={tr("Input your voucher here", { id: "Masukkan kode vouchermu", en: "Input your voucher here" })}
      titleBox={V.titleBox}
      panel={V.panel}
      tray={V.tray}
      trayRadius={39}
      timerPos={V.timerPos}
      remaining={remaining}
      onBack={onBack}
      below={
        <>
          {qrisDown && <p className="pay-price" style={{ left: U(V.panel.left), top: U(V.titleBox.top - 128), width: U(V.panel.w), fontSize: U(30), lineHeight: 1.3 }}>{tr("QRIS cashless tidak dapat digunakan saat ini.", { id: "QRIS cashless tidak dapat digunakan saat ini.", en: "Cashless QRIS is unavailable right now." })}<br />{tr("Silakan hubungi CS untuk bantuan pembayaran.", { id: "Silakan hubungi CS untuk bantuan pembayaran.", en: "Please contact staff for payment help." })}</p>}
          <button onClick={onSubmit} className="strip-btn" style={{ left: U(V.next.left), top: U(V.next.top), width: U(179), height: U(62), fontSize: U(30) }}>{tr("NEXT", { id: "LANJUT", en: "NEXT" })}</button>
          <button onClick={onPaste} className="pay-mini" style={{ left: U(pasteLeft), top: U(V.paste.top), width: U(141), height: U(38), fontSize: U(22) }}>{tr("📋 Tempel", { id: "📋 Tempel", en: "📋 Paste" })}</button>
          {showWinKb && <button onClick={() => window.electronAPI.kiosk.showTouchKeyboard()} className="pay-mini" style={{ left: U(pasteLeft + 161), top: U(V.kbBtn.top), width: U(180), height: U(38), fontSize: U(22) }}>⌨ Keyboard</button>}
          {(error || pasteMsg) && <p className="pay-error" style={{ left: U(V.err.left), width: U(V.err.width), top: U(V.err.top), fontSize: U(26) }}>{error || pasteMsg}</p>}
          {!error && !pasteMsg && useKeyboard && String(value || "").length >= 3 && <p className="pay-error" style={{ left: U(V.err.left), width: U(V.err.width), top: U(V.err.top), fontSize: U(24), color: "#8A94A3" }}>{tr("Tahan tombol ⌫ untuk hapus semuanya", { id: "Tahan tombol ⌫ untuk hapus semuanya", en: "Hold the ⌫ key to clear everything" })}</p>}
          {useKeyboard && <div style={{ left: U(V.kb.left), top: U(V.kb.top), width: U(V.kb.width) }}><OnScreenKeyboard scaled extended {...V.kbSize} value={value} maxLength={CODE_MAX} onChange={onChange} /></div>}
        </>
      }
    >
      <div style={{ position: "relative", width: "100%", height: "100%" }}>
        <input
          ref={inputRef}
          type="text"
          aria-label={tr("Kode voucher", { id: "Kode voucher", en: "Voucher code" })}
          maxLength={CODE_MAX}
          autoFocus={!useKeyboard}
          readOnly={useKeyboard}
          inputMode={useKeyboard ? "none" : undefined}
          spellCheck={false}
          value={value}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          onKeyDown={(e) => e.key === "Enter" && onSubmit()}
          autoCapitalize="characters" autoComplete="off"
          className="pay-input"
          style={{ fontSize: U(84), ...(useKeyboard ? { color: "transparent" } : null) }}
        />
        {/* Keyboard layar: kolom hanya-baca tidak punya kursor bawaan, jadi digambar kursor berkedip sendiri */}
        {useKeyboard && (
          <div className="pay-fake-input" aria-hidden="true" style={{ fontSize: U(84) }}>
            <span>{value}</span><i className="pay-caret" />
          </div>
        )}
      </div>
    </PayFrame>
  );
}
