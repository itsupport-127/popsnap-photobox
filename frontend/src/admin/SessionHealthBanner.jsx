import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { listUnfinished } from "../services/storageService";
import { Notice } from "./ui";

// Peringatan di beranda admin: ada sesi yang foto-fotonya aman tapi hasil akhirnya belum jadi / GIF belum lengkap (14 hari terakhir).
// Hanya muncul kalau ada; diam saja kalau tidak punya akses atau booth tidak bisa dihubungi (fitur ini hanya dari PC booth).
export default function SessionHealthBanner() {
  const [n, setN] = useState({ unfinished: 0, incomplete: 0 });
  useEffect(() => {
    let dead = false;
    const load = async () => {
      try {
        const u = await listUnfinished(14);
        const list = (Array.isArray(u?.sessions) ? u.sessions : []).filter((x) => !x.at || Date.now() - Date.parse(x.at) > 20 * 60000); // sesi yang masih berjalan tidak dihitung
        if (!dead) setN({ unfinished: list.filter((x) => !x.hasFinal).length, incomplete: list.filter((x) => x.hasFinal && x.incomplete).length });
      } catch { /* tanpa akses / tidak terjangkau: diam */ }
    };
    load();
    const t = setInterval(load, 120000);
    return () => { dead = true; clearInterval(t); };
  }, []);
  if (!n.unfinished && !n.incomplete) return null;
  return (
    <Notice tone="warn">
      <b>
        {n.unfinished > 0 && `${n.unfinished} sesi belum selesai (hasil akhir belum jadi)`}
        {n.unfinished > 0 && n.incomplete > 0 && " dan "}
        {n.incomplete > 0 && `${n.incomplete} sesi hasilnya kurang lengkap (GIF belum ada)`}
        .
      </b>{" "}
      Foto-fotonya aman. Buka <Link to="/admin/tools" className="underline font-bold">Alat &gt; Sesi belum selesai</Link> untuk membuat ulang atau melengkapinya.
    </Notice>
  );
}
