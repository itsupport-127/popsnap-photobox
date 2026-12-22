import React, { useState } from "react";
import { testExportDir, pickFolderNative } from "../../services/settingsService";
import { Field, NumInput, inputCls } from "../editorKit";
import { Btn, Card, Notice } from "../ui";
import FolderPicker from "../FolderPicker";
import { Check, Row, Select } from "./controls";
import LibraryRow from "./LibraryRow";
import EventPanel from "./EventPanel";

const MODES = [
  ["photo", "Photo", "Ambil foto untuk dicetak / dikirim", true],
  ["gif", "GIF", "Ambil beberapa foto jadi GIF animasi"],
  ["boomerang", "Boomerang", "Rekam gerakan singkat yang diputar maju-mundur berulang"],
  ["video", "Video", "Rekam klip video"],
];
const rupiah = (n) => `Rp ${Number(n || 0).toLocaleString("id-ID")}`;

export default function SettingsGeneral({ s, set, pin, setPin, outputDir, only }) {
  const vis = (t) => !only || only.includes(t); // tampilkan hanya kartu yang diminta halaman Pengaturan (pengelompokan baru)
  const [exportTest, setExportTest] = useState(null);
  const [picker, setPicker] = useState(null); // { title, start, onPick }
  // 1) Aplikasi desktop: dialog bawaan Electron. 2) Browser di PC booth: backend membuka dialog bawaan Windows/macOS/Linux.
  // 3) Dibuka dari perangkat lain / gagal: daftar folder dalam aplikasi (FolderPicker).
  async function browse(title, current, onPick) {
    if (window.electronAPI?.pickFolder) { const d = await window.electronAPI.pickFolder(); if (d) onPick(d); return; }
    try {
      const r = await pickFolderNative(current);
      if (r?.path) onPick(r.path);
      return; // path null = dibatalkan
    } catch { setPicker({ title, start: current, onPick }); }
  }

  const g = s.general;
  const ex = g.export;

  async function testDir() {
    setExportTest({ busy: true });
    try { await testExportDir(ex.dir); setExportTest({ ok: true }); }
    catch (err) { setExportTest({ error: err.message }); }
  }

  return (
    <>
      {vis("BOOTH MODE") && (
      <Card title="BOOTH MODE" hint="Mode yang tampil sebagai tombol di layar Start. Mode foto selalu aktif.">
        <div className="grid grid-cols-2 gap-x-6 gap-y-4">
          {MODES.map(([id, name, desc, always]) => {
            const m = g.modes[id];
            return (
              <div key={id} className="border border-[#C7D0DA] p-3">
                <Check checked={always ? true : m.enabled} disabled={always} onChange={(v) => set(["general", "modes", id, "enabled"], v)} label={name} hint={desc} />
                {id !== "photo" && m.enabled && (
                  <div className="mt-2 w-56">
                    <Field label={`Harga (Rp)${m.price ? ` — ${rupiah(m.price)}` : ""}`}>
                      <NumInput value={m.price} min={0} step={1000} onCommit={(v) => set(["general", "modes", id, "price"], Math.round(v))} />
                    </Field>
                    {m.price === 0 && <p className="text-[12px] text-amber-600 mt-1">Harga 0 = GRATIS (tanpa pembayaran).</p>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <Check checked={g.modes.showLabels} onChange={(v) => set(["general", "modes", "showLabels"], v)} label="Tampilkan label teks di bawah ikon" />
      </Card>)}

      {vis("KEYBOARD & PIN") && (
      <Card title="KEYBOARD & PIN">
        <Row label="Virtual Keyboard" hint="Mengetik dari keyboard PC SELALU bisa langsung (tanpa mengklik kolom isian) di semua pilihan ini. Keyboard Windows: di aplikasi desktop, keyboard sentuh Windows dibuka otomatis saat kolom kode voucher tampil.">
          <Select value={g.virtualKeyboard} onChange={(v) => set(["general", "virtualKeyboard"], v)} className="max-w-md"
            options={[["off", "Keyboard fisik / bawaan perangkat (kolom bisa diketuk)"], ["builtin", "Keyboard layar POPSNAP"], ["windows", "Keyboard sentuh Windows"]]} />
        </Row>
        <Row label="Security Pin" hint={`PIN 4–8 angka yang diminta saat keluar dari layar penuh (ikon gembok atau tombol F11). ${g.security.pinSet ? (g.security.pinDefault ? "PIN masih BAWAAN (0808) — segera ganti dengan PIN milikmu." : "PIN sudah terpasang.") : "Belum ada PIN: layar penuh bisa dibuka siapa saja."}`}>
          <div className="flex items-center gap-2">
            <input className={`${inputCls} !w-40 tracking-[0.4em]`} type="password" inputMode="numeric" maxLength={8} autoComplete="new-password" placeholder={g.security.pinSet ? "•••• (ubah)" : "Buat PIN"} value={pin.value} onChange={(e) => setPin({ ...pin, value: e.target.value.replace(/\D/g, ""), clear: false })} />
            {g.security.pinSet && <Btn onClick={() => setPin({ value: "", clear: true })} variant={pin.clear ? "danger" : "default"}>{pin.clear ? "PIN akan dihapus" : "Hapus PIN"}</Btn>}
          </div>
          {pin.value && pin.value.length < 4 && <p className="text-[12px] text-red-600 mt-1">Minimal 4 angka.</p>}
        </Row>
      </Card>)}

      {vis("IZIN FOTO (SOSMED & DIPAJANG DI TOKO)") && (
      <Card title="IZIN FOTO (SOSMED & DIPAJANG DI TOKO)" hint="Layar tambahan setelah pembayaran dan sebelum pengumuman. Hasilnya bisa dilihat di menu Sosmed.">
        <Row label="Izin foto" hint="Setelah bayar (sebelum pengumuman), tamu memilih: Keduanya / Sosmed saja / Mading saja / Tidak. Folder sesi ditandai, dan yang diizinkan disalin ke folder _BOLEH-SOSMED dan/atau _BOLEH-MADING. Tidak dijawab = Tidak."><Check checked={g.consent.enabled} onChange={(v) => set(["general", "consent", "enabled"], v)} label="Tanya izin foto ke tamu" /></Row>
        {g.consent.enabled && (<>
          <Row label="Judul"><input className={inputCls} maxLength={40} value={g.consent.title} onChange={(e) => set(["general", "consent", "title"], e.target.value)} /></Row>
          <Row label="Pertanyaan"><input className={inputCls} maxLength={200} value={g.consent.text} onChange={(e) => set(["general", "consent", "text"], e.target.value)} /></Row>
          <Row label="Izin Foto: batas waktu (detik)" hint="5–120. Lewat batas dianggap Tidak."><div className="w-28"><NumInput value={g.consent.seconds} min={5} onCommit={(v) => set(["general", "consent", "seconds"], Math.round(v))} /></div></Row>
        </>)}
      </Card>)}

      {vis("DISCLAIMER") && (
      <Card title="DISCLAIMER" hint="Ditampilkan setelah tamu menekan Start. Kalau tidak setuju, sesi dibatalkan sebelum pembayaran.">
        <Row label="Enable"><Check checked={g.disclaimer.enabled} onChange={(v) => set(["general", "disclaimer", "enabled"], v)} label="Wajibkan tamu menyetujui ketentuan sebelum mulai" /></Row>
        <Row label="Header"><input className={`${inputCls} ${g.disclaimer.enabled ? "" : "opacity-50"}`} maxLength={120} value={g.disclaimer.header} onChange={(e) => set(["general", "disclaimer", "header"], e.target.value)} /></Row>
        <Row label="Text"><textarea rows={5} maxLength={3000} className={`${inputCls} ${g.disclaimer.enabled ? "" : "opacity-50"}`} value={g.disclaimer.text} onChange={(e) => set(["general", "disclaimer", "text"], e.target.value)} /></Row>
      </Card>)}

      {vis("DIRECTORIES") && (
      <Card title="DIRECTORIES">
        <Row label="Data Directory" hint="Semua foto & media tersimpan di sini (arsip permanen). Berlaku untuk sesi berikutnya — file lama tidak dipindahkan otomatis.">
          <div className="flex gap-2">
            <input className={inputCls} placeholder={outputDir || "Contoh: D:\\POPSNAP-Foto"} value={g.dataDir ?? ""} onChange={(e) => set(["general", "dataDir"], e.target.value)} />
            <Btn onClick={() => browse("Pilih Data Directory", g.dataDir || outputDir || "", (d) => set(["general", "dataDir"], d))}>Browse</Btn>
            {g.dataDir && <Btn onClick={() => set(["general", "dataDir"], "")}>Bawaan</Btn>}
          </div>
          <p className="text-[12px] text-[#6B7684] mt-1">Sedang dipakai: <span className="font-mono">{outputDir || "—"}</span>{!g.dataDir && " (bawaan)"}</p>
        </Row>
        <LibraryRow />
        <Row label="Real time Export" hint="Salin hasil ke folder lain begitu sesi selesai — berguna untuk flashdisk atau folder cloud (Google Drive, OneDrive).">
          <Check checked={ex.enabled} onChange={(v) => set(["general", "export", "enabled"], v)} label="Aktifkan ekspor real-time" />
          <div className={`flex gap-5 pt-1 ${ex.enabled ? "" : "opacity-40 pointer-events-none"}`}>
            {[["prints", "Prints"], ["originals", "Originals"], ["gifs", "GIFs"], ["videos", "Videos"]].map(([k, l]) => <Check key={k} checked={ex[k]} onChange={(v) => set(["general", "export", k], v)} label={l} />)}
          </div>
          <div className={`flex items-center gap-2 pt-2 ${ex.enabled && ex.prints ? "" : "opacity-40 pointer-events-none"}`}>
            <span className="text-[12px] text-[#55606E]">Format file Prints</span>
            <Select value={ex.printsFormat ?? "jpeg"} onChange={(v) => set(["general", "export", "printsFormat"], v)} options={[["jpeg", "JPEG (seperti dslrBooth, Epson Photo+ punya Color Adjust)"], ["png", "PNG"]]} className="max-w-md" />
          </div>
          <div className={`flex gap-2 mt-2 ${ex.enabled ? "" : "opacity-40 pointer-events-none"}`}>
            <input className={inputCls} placeholder="Contoh: D:\HASIL  atau  /home/user/hasil" value={ex.dir} onChange={(e) => { set(["general", "export", "dir"], e.target.value); setExportTest(null); }} />
            <Btn onClick={() => browse("Pilih folder ekspor", ex.dir || g.dataDir || outputDir || "", (d) => { set(["general", "export", "dir"], d); setExportTest(null); })}>Browse</Btn>
            <Btn onClick={testDir} disabled={!ex.dir}>Tes folder</Btn>
          </div>
          {exportTest?.ok && <div className="mt-2"><Notice tone="ok">Folder bisa ditulis.</Notice></div>}
          {exportTest?.error && <div className="mt-2"><Notice tone="error">{exportTest.error}</Notice></div>}
        </Row>
      </Card>)}

      {vis("ATURAN SESI FOTO") && (
      <Card title="ATURAN SESI FOTO">
        <Row label="Layar 'Check your photos' di akhir sesi" hint="Mati: setelah foto terakhir langsung ke pilih foto & edit. Tamu tidak bisa retake di akhir (retake saat memotret tetap ada)."><Check checked={g.checkPhotos !== false} onChange={(v) => set(["general", "checkPhotos"], v)} /></Row>
        <Row label="Langkah tambah stiker" hint="Mati: setelah pilih foto & filter, tamu langsung ke hasil (tanpa halaman Add sticker)."><Check checked={g.editorStickers !== false} onChange={(v) => set(["general", "editorStickers"], v)} /></Row>
        <Row label="Pilihan awal Mirror" hint="'Ikut Kamera' = sama dengan Pengaturan Kamera > Mirror Image. Mirror = hasil & tampilan dibalik seperti cermin; No Mirror = apa adanya."><Select value={g.mirrorDefault || "camera"} onChange={(v) => set(["general", "mirrorDefault"], v)} className="max-w-xs" options={[["camera", "Ikut pengaturan Kamera"], ["on", "Mirror"], ["off", "No Mirror"]]} /></Row>
        <Row label="Tamu boleh memilih Mirror / No Mirror" hint="Mati: tombol pilihan disembunyikan di sesi foto & editor; hasil selalu memakai pilihan awal."><Check checked={g.mirrorChoice !== false} onChange={(v) => set(["general", "mirrorChoice"], v)} /></Row>
        <Row label="Lama file unduhan disimpan" hint="File di folder uploads (yang dipakai link/QR unduh dan cetak lewat kode) dihapus otomatis setelah sekian hari. Tak terbatas = tidak pernah dihapus otomatis (folder bisa membesar; bersihkan manual di menu Alat). Berlaku untuk sesi BARU; sesi lama tetap sesuai batas saat dibuat. Folder hasil (output) tidak pernah dihapus otomatis.">
          <div className="flex items-center gap-3">
            <Select value={(g.uploadsDays ?? 7) === 0 ? "forever" : "limited"} onChange={(v) => set(["general", "uploadsDays"], v === "forever" ? 0 : 7)} options={[["limited", "Beberapa hari"], ["forever", "Tak terbatas"]]} />
            {(g.uploadsDays ?? 7) > 0 && <div className="flex w-32 items-center gap-2"><NumInput value={g.uploadsDays ?? 7} min={1} onCommit={(v) => set(["general", "uploadsDays"], Math.min(3650, Math.round(v)))} /><span className="text-[12px] text-[#55606E]">hari</span></div>}
          </div>
        </Row>
        <Row label="Filter pada foto & klip Live mentah" hint="Mati (disarankan): file mentah tetap polos sebagai cadangan 'foto asli'; filter hanya di hasil template. Hidup: filter pilihan tamu ikut dipasang ke file mentah (tamu tidak punya versi asli)."><Check checked={!!g.rawFilter} onChange={(v) => set(["general", "rawFilter"], v)} /></Row>
        <Row label="Jumlah foto per sesi"><div className="w-28"><NumInput value={s.session.totalShots} min={1} onCommit={(v) => set(["session", "totalShots"], Math.round(v))} /></div></Row>
        <Row label="Batas retake per sesi"><div className="w-28"><NumInput value={s.session.maxRetakes} min={0} onCommit={(v) => set(["session", "maxRetakes"], Math.round(v))} /></div></Row>
      </Card>)}

      {vis("BATAS WAKTU SETIAP LAYAR") && (() => {
        const T = (label, hint, path, value, min, max) => (
          <Row label={label} hint={hint}><div className="w-28"><NumInput value={value} min={min} onCommit={(v) => set(path, Math.max(min, Math.min(max, Math.round(v))))} /></div></Row>);
        const tm = s.session.timers, rs = s.result || {}, rm = s.display.reminder, cap = s.display.capture;
        return (
        <Card title="BATAS WAKTU SETIAP LAYAR" hint="Semua waktu dalam detik, urut sesuai layar yang dilihat tamu. 60 detik = 1 menit, 300 detik = 5 menit.">
          {T("1. Layar Bayar", "Hitung mundur QRIS / voucher. Habis = layar \"Waktu pembayaran habis\".", ["session", "timers", "payment"], tm.payment, 10, 600)}
          {T("↳ Setelah \"Waktu pembayaran habis\"", "Detik layar itu tampil sebelum kembali otomatis.", ["session", "timers", "paymentExpired"], tm.paymentExpired ?? 30, 5, 300)}
          {T("2. Izin Foto (sosmed)", "Lewat batas dianggap Tidak. Hanya tampil kalau Izin Foto aktif.", ["general", "consent", "seconds"], g.consent.seconds, 5, 120)}
          {T("3. Layar Pengingat", "Habis = sesi foto mulai otomatis. Hanya tampil kalau Pengingat aktif.", ["display", "reminder", "seconds"], rm.seconds, 2, 60)}
          {T("4. Sesi Foto (saat memotret)", "Waktu total memotret. Habis = muncul pertanyaan tambah waktu.", ["session", "timers", "photoSession"], tm.photoSession, 30, 3600)}
          {T("↳ Tambah waktu Sesi Foto", "Tambahan kalau tamu menekan \"Ya, tambah waktu\" (hanya sekali per sesi).", ["session", "timers", "photoSessionExtend"], tm.photoSessionExtend, 10, 600)}
          {T("↳ Foto tampil setelah diambil", "Detik foto terlihat tepat setelah jepret.", ["display", "capture", "displayPhotoSeconds"], cap.displayPhotoSeconds, 0, 30)}
          {T("5. Check your photos & Retake", "Layar setelah semua foto diambil (tombol Retake & NEXT). Habis = lanjut ke Editor.", ["session", "timers", "review"], tm.review ?? 300, 10, 1800)}
          {T("6. Editor", "Pilih foto ke bingkai, filter, stiker. Habis = foto terisi otomatis lalu lanjut.", ["session", "timers", "editor"], tm.editor, 30, 1800)}
          {T("7. Layar tunggu hasil (minimal)", "Supaya layar tidak berkedip kalau hasil sudah siap cepat. 0-15.", ["result", "loadingMinSec"], rs.loadingMinSec ?? 3, 0, 15)}
          {T("↳ Layar tunggu hasil (maksimal)", "Lewat batas ini hasil tetap tampil. 5-90. Disarankan 45 (PC lambat 60).", ["result", "loadingMaxSec"], rs.loadingMaxSec ?? 45, 5, 90)}
          {T("8. Layar Hasil / QR", "Habis = kembali ke layar Start. 0 = tidak otomatis.", ["session", "timers", "downloadQr"], tm.downloadQr, 0, 900)}
        </Card>);
      })()}

      {vis("EVENT") && (
      <Card title="EVENT">
        <Row label="Nama event (judul layar Start)"><input className={inputCls} maxLength={60} value={s.event.name} onChange={(e) => set(["event", "name"], e.target.value)} /></Row>
        <Row label="Subjudul"><input className={inputCls} maxLength={100} value={s.event.subtitle} onChange={(e) => set(["event", "subtitle"], e.target.value)} /></Row>
        <EventPanel onStarted={(n) => set(["event", "name"], n)} />
        <Row label="Folder hasil per event" hint="Saat ada event berjalan, hasil setiap sesi juga muncul di <folder hasil>\_EVENT\<Nama event>\<tanggal>_<sesi>\ supaya mudah diserahkan ke klien. Berupa tautan ke file yang sama (tidak memakan ruang dobel); arsip biasa per tanggal tidak berubah.">
          <Check checked={g.eventFolder !== false} onChange={(v) => set(["general", "eventFolder"], v)} label="Buat folder per event" />
        </Row>
        <Row label="Lengkapi hasil otomatis saat booth menganggur" hint="Kalau ada sesi yang hasil akhirnya belum jadi (aplikasi mati / render gagal) atau GIF / GIF polos / video Live-nya belum ada (3 hari terakhir), booth melengkapinya sendiri dari foto yang tersimpan — hanya saat layar awal tanpa tamu, dan berhenti begitu tamu mulai. Hanya melengkapi, tidak pernah mengganti template atau menimpa file. Disarankan MENYALA di semua studio (jaring pengaman supaya hasil utuh). Memakai CPU booth hanya saat menganggur; kalau terasa berat di PC lemah, naikkan menit menganggur.">
          <div className="flex flex-wrap items-center gap-3">
            <Check checked={g.autoComplete === true} onChange={(v) => set(["general", "autoComplete"], v)} label="Aktifkan" />
            {g.autoComplete === true && <div className="flex items-center gap-2 text-[13px]">mulai setelah menganggur <div className="w-20"><NumInput value={g.autoCompleteIdleMin ?? 5} min={1} onCommit={(v) => set(["general", "autoCompleteIdleMin"], Math.min(60, Math.max(1, v)))} /></div> menit</div>}
          </div>
        </Row>
        <Row label="Simpan klip Live saat jepret" hint="Tiap foto, rekaman singkat Live-nya ikut disimpan sementara di folder sesi (sekitar 15–50 MB per sesi). Kalau aplikasi mati sebelum hasil jadi, Video Live/GIF bisa dibuat ulang di Admin > Alat > Sesi belum selesai. Dihapus otomatis kalau sesi selesai normal. Hanya untuk mode webcam (live view langsung), bukan DSLR.">
          <Check checked={g.clipBackup !== false} onChange={(v) => set(["general", "clipBackup"], v)} label="Simpan klip Live ke disk" />
        </Row>
      </Card>)}
      {picker && <FolderPicker title={picker.title} start={picker.start} onClose={() => setPicker(null)} onPick={(d) => { picker.onPick(d); setPicker(null); }} />}
    </>
  );
}
