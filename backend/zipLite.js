// ZIP sederhana tanpa paket tambahan (tidak perlu npm install).
//  - Tulis: metode "store" (foto/GIF/MP4 sudah terkompresi), streaming dari disk, ukuran total < 4 GB (tanpa ZIP64).
//  - Baca : store dan deflate (ZIP dari Windows Explorer / 7-Zip juga terbaca), tanpa ZIP64.
const fs = require("fs");
const zlib = require("zlib");

const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32Update(crc, buf) {
  if (typeof zlib.crc32 === "function") return zlib.crc32(buf, crc) >>> 0;
  let c = ~crc >>> 0;
  for (let i = 0; i < buf.length; i++) c = CRC_T[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}
const dosTime = (d) => ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xffff;
const dosDate = (d) => ((Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff;
const MAX = 0xfffffffe;

function fileCrc(p) {
  return new Promise((resolve, reject) => {
    let crc = 0, size = 0;
    fs.createReadStream(p, { highWaterMark: 1 << 20 }).on("data", (b) => { crc = crc32Update(crc, b); size += b.length; }).on("end", () => resolve({ crc, size })).on("error", reject);
  });
}

/** Penulis ZIP ke stream (mis. respons Express). Panggil addFile/addBuffer berurutan (await), lalu finish(). */
function createZipWriter(out) {
  const central = []; let offset = 0;
  const write = (buf) => new Promise((resolve, reject) => { out.write(buf, (e) => (e ? reject(e) : resolve())); });
  async function header(name, crc, size, mtime) {
    const nb = Buffer.from(name, "utf8");
    if (nb.length > 65535) throw new Error("nama terlalu panjang");
    if (size > MAX || offset > MAX) throw new Error("ZIP melebihi 4 GB: pilih lebih sedikit sesi");
    const h = Buffer.alloc(30 + nb.length);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(0, 8); // store, nama UTF-8
    h.writeUInt16LE(dosTime(mtime), 10); h.writeUInt16LE(dosDate(mtime), 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(size, 18); h.writeUInt32LE(size, 22);
    h.writeUInt16LE(nb.length, 26); h.writeUInt16LE(0, 28); nb.copy(h, 30);
    central.push({ nb, crc, size, offset, mtime });
    await write(h); offset += h.length;
  }
  return {
    async addBuffer(name, buf, mtime = new Date()) { await header(name, crc32Update(0, buf), buf.length, mtime); await write(buf); offset += buf.length; },
    /** Tambah file. Mengembalikan { ok, reason? }. File hilang / tak terbaca SEBELUM ditulis -> dilempar (belum ada yang masuk ke ZIP, aman dilewati pemanggil).
     *  File berubah / gagal dibaca SAAT disalin -> sisa diisi nol supaya ZIP tetap utuh; hanya entri itu yang CRC-nya salah, dan dilaporkan ok:false. */
    async addFile(name, p) {
      const st = await fs.promises.stat(p); const { crc, size } = await fileCrc(p);
      await header(name, crc, size, st.mtime);
      let sent = 0, reason = null;
      if (size > 0) {
        await new Promise((resolve) => {
          const rs = fs.createReadStream(p, { start: 0, end: size - 1, highWaterMark: 1 << 20 }); // maksimal sebesar yang tercatat di header
          const stop = () => { rs.destroy(); resolve(); };
          out.once("close", stop);
          rs.on("data", (b) => { sent += b.length; if (!out.write(b)) { rs.pause(); out.once("drain", () => rs.resume()); } });
          rs.on("end", () => { out.off("close", stop); resolve(); });
          rs.on("error", (e) => { reason = e.message; out.off("close", stop); resolve(); });
        });
        if (out.destroyed) throw new Error("koneksi terputus");
        if (sent < size) { reason = reason || "file berubah/mengecil saat diekspor"; await write(Buffer.alloc(size - sent)); }
      }
      offset += size;
      return reason ? { ok: false, reason } : { ok: true };
    },
    async finish() {
      const start = offset; let n = 0;
      for (const c of central) {
        const h = Buffer.alloc(46 + c.nb.length);
        h.writeUInt32LE(0x02014b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(20, 6); h.writeUInt16LE(0x0800, 8); h.writeUInt16LE(0, 10);
        h.writeUInt16LE(dosTime(c.mtime), 12); h.writeUInt16LE(dosDate(c.mtime), 14); h.writeUInt32LE(c.crc, 16); h.writeUInt32LE(c.size, 20); h.writeUInt32LE(c.size, 24);
        h.writeUInt16LE(c.nb.length, 28); h.writeUInt32LE(c.offset, 42); c.nb.copy(h, 46);
        await write(h); offset += h.length; n++;
      }
      const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(n, 8); e.writeUInt16LE(n, 10); e.writeUInt32LE(offset - start, 12); e.writeUInt32LE(start, 16);
      await write(e); return n;
    },
  };
}

/** Daftar isi ZIP di disk: [{ name, method, csize, size, crc, offset }] */
function readZipEntries(p) {
  const fd = fs.openSync(p, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const tail = Math.min(size, 65557), buf = Buffer.alloc(tail);
    fs.readSync(fd, buf, 0, tail, size - tail);
    let i = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (i < 0) throw new Error("Bukan file ZIP yang valid.");
    const n = buf.readUInt16LE(i + 10), cdSize = buf.readUInt32LE(i + 12), cdOff = buf.readUInt32LE(i + 16);
    if (n === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) throw new Error("ZIP64 (di atas 4 GB) tidak didukung. Pecah jadi beberapa ZIP.");
    if (cdOff + cdSize > size) throw new Error("ZIP rusak.");
    const cd = Buffer.alloc(cdSize); fs.readSync(fd, cd, 0, cdSize, cdOff);
    const out = []; let o = 0;
    for (let k = 0; k < n; k++) {
      if (o + 46 > cd.length || cd.readUInt32LE(o) !== 0x02014b50) throw new Error("Daftar isi ZIP rusak.");
      const flag = cd.readUInt16LE(o + 8), method = cd.readUInt16LE(o + 10), crc = cd.readUInt32LE(o + 16), csize = cd.readUInt32LE(o + 20), usize = cd.readUInt32LE(o + 24);
      const nl = cd.readUInt16LE(o + 28), el = cd.readUInt16LE(o + 30), cl = cd.readUInt16LE(o + 32), off = cd.readUInt32LE(o + 42);
      const name = cd.slice(o + 46, o + 46 + nl).toString("utf8");
      out.push({ name, method, csize, size: usize, crc, offset: off, encrypted: !!(flag & 1) });
      o += 46 + nl + el + cl;
    }
    return out;
  } finally { fs.closeSync(fd); }
}

/** Ekstrak satu entri ke file tujuan (membuat file baru; gagal bila sudah ada). Memeriksa CRC. */
async function extractEntry(zipPath, e, dest, maxBytes = 2 * 1024 * 1024 * 1024) {
  if (e.encrypted) throw new Error("terenkripsi");
  if (e.method !== 0 && e.method !== 8) throw new Error("metode kompresi tidak didukung");
  if (e.size > maxBytes) throw new Error("file terlalu besar");
  const fd = fs.openSync(zipPath, "r");
  try {
    const lh = Buffer.alloc(30); fs.readSync(fd, lh, 0, 30, e.offset);
    if (lh.readUInt32LE(0) !== 0x04034b50) throw new Error("entri rusak");
    const start = e.offset + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
    await new Promise((resolve, reject) => {
      const rs = fs.createReadStream(zipPath, { start, end: start + e.csize - 1, highWaterMark: 1 << 20 });
      const ws = fs.createWriteStream(dest, { flags: "wx" });
      let crc = 0, n = 0;
      const tap = new (require("stream").Transform)({ transform(b, _, cb) { crc = crc32Update(crc, b); n += b.length; if (n > maxBytes) return cb(new Error("file terlalu besar")); cb(null, b); } });
      const src = e.method === 8 ? rs.pipe(zlib.createInflateRaw()) : rs;
      rs.on("error", reject); src.on("error", reject); tap.on("error", reject); ws.on("error", reject);
      ws.on("finish", () => (crc === e.crc && n === e.size ? resolve() : reject(new Error("CRC tidak cocok (file rusak)"))));
      src.pipe(tap).pipe(ws);
    });
  } catch (err) { try { fs.rmSync(dest, { force: true }); } catch { /* */ } throw err; }
  finally { fs.closeSync(fd); }
}

module.exports = { createZipWriter, readZipEntries, extractEntry, crc32Update };
