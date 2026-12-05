import React, { useEffect, useState } from "react";
import { API_BASE } from "../services/settingsService";
import { authHeader } from "../services/authService";
import { listPrinters, printTestPage, canSilentPrint, PRINTER_BAD } from "../services/printService";
import { useNavigate } from "react-router-dom";
import { Btn, Card, Notice, Page } from "./ui";
import { getTestInfo, startTestRun, setPendingRun } from "../services/testRunService";
import { photoSlotPlan } from "../utils/templatePhotos";

// "Cek siap buka": satu halaman yang memeriksa semua yang dibutuhkan sebelum studio dibuka. Hijau = siap, kuning = perlu perhatian, merah = harus diperbaiki.
// Pemeriksaan kamera & printer hanya akurat bila halaman ini dibuka di PC booth itu sendiri.
const TONE = { ok: "bg-emerald-500", warn: "bg-amber-400", bad: "bg-red-500", skip: "bg-slate-300" };
const j = (u, auth) => fetch(`${API_BASE}${u}`, auth ? { headers: authHeader() } : undefined).then(async (r) => { if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status }); return r.json(); });

async function runChecks() {
  const out = [];
  const add = (name, tone, text, fix) => out.push({ name, tone, text, fix });
  let pub = null;
  try { pub = await j("/api/settings/public"); } catch { add("Server booth", "bad", "Server booth tidak menjawab.", "Tutup dan buka ulang aplikasi POPSNAP."); return out; }
  add("Server booth", "ok", "Berjalan normal.");

  try {
    const d = await j("/api/system/disk");
    if (d.freeGB == null) add("Ruang disk", "skip", "Tidak bisa dibaca.");
    else if (d.level === "critical") add("Ruang disk", "bad", `Tersisa ${d.freeGB} GB dari ${d.totalGB} GB. Booth menolak sesi baru.`, "Pindahkan atau hapus arsip lama.");
    else if (d.level === "low") add("Ruang disk", "warn", `Tersisa ${d.freeGB} GB dari ${d.totalGB} GB.`, "Segera pindahkan arsip lama.");
    else add("Ruang disk", "ok", `Tersisa ${d.freeGB} GB dari ${d.totalGB} GB.`);
  } catch { add("Ruang disk", "skip", "Tidak bisa dibaca."); }

  // Kamera
  const cam = pub.camera ?? {};
  if (cam.mode === "dslr") {
    try {
      const d = await j("/api/camera/dslr/status");
      if (d.online && (d.cameras?.length ?? 0) > 0 && !d.virtualOnly) add("Kamera (DSLR)", "ok", `Terbaca: ${d.cameras.join(", ")}.`);
      else add("Kamera (DSLR)", "bad", d.virtualOnly ? "Hanya kamera virtual yang terbaca." : d.online ? "Penghubung kamera jalan, tapi kamera belum terbaca." : "Penghubung kamera (digiCamControl / SDK) tidak menjawab.", "Cek kabel USB, kamera menyala, lalu Pengaturan > Kamera.");
    } catch (e) { add("Kamera (DSLR)", "skip", e.status === 403 ? "Hanya bisa diperiksa dari PC booth ini." : "Tidak bisa diperiksa."); }
  } else {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: true }); s.getTracks().forEach((t) => t.stop());
      add("Kamera (webcam)", "ok", "Webcam terbaca.");
    } catch (e) {
      const why = e?.name === "NotAllowedError" ? "Izin kamera ditolak." : e?.name === "NotReadableError" ? "Kamera sedang dipakai program lain." : e?.name === "NotFoundError" ? "Webcam tidak ditemukan." : "Webcam tidak bisa dibuka.";
      add("Kamera (webcam)", "bad", why, "Cek kabel dan izin kamera, lalu Pengaturan > Kamera.");
    }
  }

  // Internet & pembayaran
  const pay = pub.payment ?? {};
  try {
    const o = await j("/api/online");
    add("Internet", o.offline ? "warn" : "ok", o.offline ? "Offline. Booth hanya menerima voucher dan layar akhir tanpa QR." : "Tersambung.");
  } catch { add("Internet", "skip", "Tidak bisa diperiksa."); }
  if (pay.simulate) add("Simulasi pembayaran", "bad", "Simulasi pembayaran MASIH AKTIF: QRIS dianggap lunas tanpa uang masuk.", "Pembayaran > QRIS, matikan \"Simulasi\" sebelum studio dibuka.");
  // Gateway masih Sandbox = uang tidak asli: transaksi berlabel TEST di kasir dan TIDAK dihitung sebagai pendapatan
  if (pay.testPayment) add("Gateway pembayaran", "bad", "Gateway QRIS masih SANDBOX (uji coba): uang tamu tidak masuk, dan transaksi berlabel TEST di kasir (tidak dihitung pendapatan).", "Pembayaran > QRIS, pilih mode Production sebelum studio dibuka.");
  if (pay.mode === "none") add("Pembayaran", "ok", "Mode tanpa pembayaran: booth hanya untuk foto, bayar di aplikasi kasir.");
  else if (pay.mode === "voucher") add("Pembayaran", "ok", "Mode voucher (bayar di kasir).");
  else if (pay.qrisDown) add("Pembayaran", "warn", "QRIS belum bisa dipakai (offline atau belum diatur). Tamu diminta menghubungi CS.", "Cek internet dan Pembayaran > QRIS.");
  else add("Pembayaran", "ok", "QRIS siap.");
  // Simulasi QRIS = pembayaran palsu (dianggap lunas dalam 6 detik): berbahaya di booth sungguhan. Hanya admin yang boleh membaca pengaturan ini.
  try {
    const st = await j("/api/settings", true);
    if (st?.payment?.qris?.simulate) add("Simulasi pembayaran", "bad", "Mode simulasi QRIS AKTIF: tamu bisa foto gratis tanpa membayar.", "Matikan di Pengaturan > Pembayaran > Mode simulasi QRIS.");
  } catch { /* tanpa izin membaca pengaturan: lewati */ }

  // Template tampil (favorit) yang butuh foto lebih banyak daripada jumlah jepretan per sesi -> slot sisa kosong di hasil
  try {
    const shots = Number(pub.session?.totalShots) || 0;
    const tpls = await j("/api/templates");
    const ss = pub.display?.startScreen ?? {};
    const all = (Array.isArray(tpls) ? tpls : []).filter((t) => Array.isArray(t.layers));
    // Sama seperti layar Start: "single" = satu template yang dipilih; selain itu hanya template favorit yang tampil
    const live = ss.templateChoice === "single" && all.some((t) => t.id === ss.singleTemplateId) ? all.filter((t) => t.id === ss.singleTemplateId) : all.filter((t) => t.favorite);
    const bad = shots > 0 ? live.filter((t) => photoSlotPlan(t.layers).count > shots) : [];
    if (!shots || !live.length) add("Jumlah foto vs template", "skip", live.length ? "Jumlah foto per sesi tidak terbaca." : "Belum ada template tampil (favorit).");
    else if (bad.length) add("Jumlah foto vs template", "warn", `Jumlah foto per sesi ${shots}, tapi ${bad.length} template tampil butuh lebih banyak foto berbeda: ${bad.slice(0, 5).map((t) => `${t.name} (${photoSlotPlan(t.layers).count})`).join(", ")}${bad.length > 5 ? ", ..." : ""}. Slot yang kelebihan akan kosong di hasil.`, "Naikkan Pengaturan > Umum > Jumlah foto per sesi, atau ubah nomor foto slot di template (slot sama nomor = foto sama).");
    else add("Jumlah foto vs template", "ok", `Semua template tampil cukup dengan ${shots} foto per sesi.`);
  } catch { add("Jumlah foto vs template", "skip", "Tidak bisa diperiksa."); }

  // Printer
  const pr = pub.printing ?? {};
  if (!pr.enabled) add("Printer", "skip", "Fitur cetak dimatikan.");
  else if (!canSilentPrint()) add("Printer", "skip", "Pemeriksaan printer hanya di aplikasi desktop POPSNAP (.exe).");
  else {
    const r = await listPrinters();
    const want = pr.main?.name;
    const found = r.ok && (want ? r.printers.some((p) => p.name === want) : r.printers.length > 0);
    const mainP = found ? (want ? r.printers.find((p) => p.name === want) : r.printers.find((p) => p.isDefault) || r.printers[0]) : null;
    const sick = mainP && (Number(mainP.status) & PRINTER_BAD);
    add("Printer", !found ? "bad" : sick ? "warn" : "ok", found ? `Terpasang: ${mainP.name}${sick ? ` — Windows melaporkan masalah (offline / kertas habis / macet / pintu terbuka, kode ${Number(mainP.status)}).` : "."}` : want ? `Printer "${want}" tidak ditemukan di Windows.` : "Tidak ada printer di Windows.", !found ? "Cek printer menyala dan terhubung, lalu Pengaturan > Cetak." : sick ? "Periksa kertas, tinta, kabel, dan antrean cetak di Windows (Printers & scanners)." : undefined);
    if (found && pr.second?.name) {
      const p2 = r.printers.find((p) => p.name === pr.second.name);
      const sick2 = p2 && (Number(p2.status) & PRINTER_BAD);
      add("Printer kedua", !p2 ? "bad" : sick2 ? "warn" : "ok", !p2 ? `Printer "${pr.second.name}" tidak ditemukan di Windows.` : sick2 ? `${p2.name} — Windows melaporkan masalah (kode ${Number(p2.status)}).` : `Terpasang: ${p2.name}.`, !p2 || sick2 ? "Periksa printer kedua, atau matikan cetak bergantian di Pengaturan > Cetak." : undefined);
    }
  }

  // Galeri / kasir
  try {
    const g = await j("/api/gallery/status", true);
    if (!g.enabled) add("Galeri online", "skip", "Dimatikan.");
    else if (!g.configured) add("Galeri online", "warn", "Belum diatur.", "Pembayaran > Galeri.");
    else if (g.blocked || g.lastError) add("Galeri online", "warn", `Pengiriman bermasalah: ${g.lastError || "terblokir"}. ${g.activeSessions} sesi menunggu.`, "Cek internet; sesi terkirim sendiri saat pulih.");
    else add("Galeri online", "ok", g.activeSessions ? `Tersambung. ${g.activeSessions} sesi masih dalam antrean.` : "Tersambung, tidak ada antrean.");
  } catch (e) { add("Galeri online", "skip", e.status === 403 ? "Akun ini tidak boleh melihat status galeri." : "Tidak bisa diperiksa."); }
  return out;
}

const STEP_ICON = { ok: "✅", fail: "❌", skip: "⏭️", info: "ℹ️" };
const RUN_TITLE = { passed: "Lulus semua", failed: "Ada langkah yang gagal", stopped: "Dihentikan", expired: "Waktu habis", replaced: "Diganti uji baru", running: "Sedang berjalan" };
const fmtMs = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} dtk` : `${ms} ms`);

/** Uji coba alur penuh: kiosk menjalankan sendiri Start -> pilih template -> (bayar) -> sesi foto -> editor -> hasil, lalu melaporkan lulus/gagal per langkah. */
function FullTestCard() {
  const nav = useNavigate();
  const [info, setInfo] = useState(null);
  const [o, setO] = useState({ payment: "skip", photo: "ask", print: false, gallery: false });
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = () => getTestInfo().then(setInfo).catch((e) => setErr(e.status === 403 ? "Akun ini tidak boleh menjalankan uji coba." : e.message));
  useEffect(() => { load(); }, []);
  async function go() {
    setBusy(true); setErr(null);
    try { const { run } = await startTestRun(o); setPendingRun(run); nav("/"); }
    catch (e) { setErr(e.message); setBusy(false); }
  }
  const last = info?.last;
  const Radio = ({ k, v, children, disabled }) => (
    <label className={`flex items-start gap-2 text-[13px] ${disabled ? "opacity-50" : ""}`}>
      <input type="radio" name={k} checked={o[k] === v} disabled={disabled} onChange={() => setO({ ...o, [k]: v })} className="mt-1" /><span>{children}</span>
    </label>
  );
  return (
    <Card title="Uji coba alur penuh" hint="Booth menjalankan sendiri alur tamu dari layar awal sampai hasil akhir memakai kamera asli, lalu memberi laporan lulus / gagal per langkah.">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <div className="text-[12px] font-extrabold text-[#55606E] uppercase">Pembayaran</div>
          <Radio k="payment" v="skip">Lewati (gratis). Tidak ada uang / voucher terpakai.</Radio>
          <Radio k="payment" v="qris" disabled={!info?.qrisSandbox}>QRIS sandbox / simulasi{info && !info.qrisSandbox ? " (tidak tersedia: gateway memakai uang asli)" : ""}</Radio>
        </div>
        <div className="flex flex-col gap-1.5">
          <div className="text-[12px] font-extrabold text-[#55606E] uppercase">Sesi foto</div>
          <Radio k="photo" v="ask">Tanya saya saat sesi foto dimulai</Radio>
          <Radio k="photo" v="auto">Otomatis (booth memotret sendiri)</Radio>
          <Radio k="photo" v="manual">Manual (saya yang memotret)</Radio>
        </div>
      </div>
      <div className="flex flex-col gap-1.5 mt-3 text-[13px]">
        <label className={`flex items-center gap-2 ${info && !info.printing ? "opacity-50" : ""}`}><input type="checkbox" checked={o.print} disabled={info && !info.printing} onChange={(e) => setO({ ...o, print: e.target.checked })} />Cetak 1 lembar ke printer (kertas & tinta terpakai){info && !info.printing ? " (fitur cetak mati)" : ""}</label>
        <label className={`flex items-center gap-2 ${info && !info.gallery ? "opacity-50" : ""}`}><input type="checkbox" checked={o.gallery} disabled={info && !info.gallery} onChange={(e) => setO({ ...o, gallery: e.target.checked })} />Unggah ke galeri online (nomor transaksi berawalan UJICOBA-){info && !info.gallery ? " (galeri belum diatur)" : ""}</label>
      </div>
      <p className="text-[12px] text-[#6B7684] mt-3">Data uji TIDAK masuk kasir, laporan pendapatan, atau izin sosmed. Foto uji tetap tersimpan di folder arsip booth. Tombol "Hentikan uji" ada di pita oranye atas layar.</p>
      {err && <div className="mt-2"><Notice tone="error">{err}</Notice></div>}
      <div className="flex items-center gap-3 mt-3">
        <Btn variant="primary" onClick={go} disabled={busy || !info}>{busy ? "Memulai…" : "Mulai uji coba"}</Btn>
        <Btn onClick={load}>Muat laporan terakhir</Btn>
      </div>
      {last && (
        <div className="mt-4 border-t border-[#E3E8EE] pt-3">
          <div className="text-[14px] font-extrabold text-[#181B23]">Laporan terakhir: {RUN_TITLE[last.status] || last.status}</div>
          <div className="text-[12px] text-[#6B7684] mb-1">{new Date(last.startedAt).toLocaleString("id-ID")} · {last.by}</div>
          {last.steps.map((x) => (
            <div key={x.key} className="flex items-start gap-2 py-1.5 text-[13px] border-t border-[#EEF2F6]">
              <span>{STEP_ICON[x.status] || "•"}</span>
              <div className="flex-1 min-w-0"><span className="font-semibold">{x.label}</span>{x.detail && <div className={x.status === "fail" ? "text-[#B42318]" : "text-[#55606E]"}>{x.detail}</div>}</div>
              <span className="text-[#6B7684] whitespace-nowrap">{fmtMs(x.ms)}</span>
            </div>
          ))}
          {!last.steps.length && <div className="text-[13px] text-[#6B7684]">Belum ada langkah tercatat.</div>}
        </div>
      )}
    </Card>
  );
}

export default function ReadyCheckPage() {
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const run = async () => { setBusy(true); setMsg(null); try { setRows(await runChecks()); } finally { setBusy(false); } };
  useEffect(() => { run(); }, []);
  const bad = rows?.filter((r) => r.tone === "bad").length ?? 0, warn = rows?.filter((r) => r.tone === "warn").length ?? 0;
  async function testPrint() {
    const r = await printTestPage((await j("/api/settings/public")).printing, "main");
    setMsg(r.ok ? "Halaman uji dikirim ke printer." : r.error);
  }
  return (
    <Page title="Cek siap buka" subtitle="Periksa semuanya sebelum studio dibuka. Paling akurat bila dibuka di PC booth ini.">
      <Card title={rows ? (bad ? `${bad} hal harus diperbaiki` : warn ? `Siap, ${warn} hal perlu perhatian` : "Semua siap") : "Memeriksa…"}>
        <div className="flex flex-col divide-y divide-[#E3E8EE]">
          {(rows ?? []).map((r) => (
            <div key={r.name} className="flex items-start gap-3 py-2.5">
              <span className={`mt-1.5 h-3 w-3 rounded-full shrink-0 ${TONE[r.tone]}`} aria-hidden />
              <div className="min-w-0">
                <div className="text-[14px] font-semibold text-[#181B23]">{r.name}</div>
                <div className="text-[13px] text-[#55606E]">{r.text}</div>
                {r.fix && r.tone !== "ok" && <div className="text-[12px] text-[#B45309]">Saran: {r.fix}</div>}
              </div>
            </div>
          ))}
        </div>
        <div className="flex items-center gap-3 mt-3">
          <Btn variant="primary" onClick={run} disabled={busy}>{busy ? "Memeriksa…" : "Periksa lagi"}</Btn>
          {canSilentPrint() && <Btn onClick={testPrint}>Cetak halaman uji</Btn>}
          {msg && <span className="text-[12px] text-[#55606E]">{msg}</span>}
        </div>
      </Card>
      <FullTestCard />
    </Page>
  );
}
