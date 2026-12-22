// Testhilfe: baut GRIB2-Dateien im Aufbau der BSH-Strömungsdateien.
// Übernommen aus der Epp Web App (src/stroemung_grib.test.mjs).

export function baueNachricht({
  werte, ni, nj, lat0, lon0, dlat, dlon, ref, vorhersageMin = 0, kategorie = 1, nummer = 2, disziplin = 10,
  referenz = -4, binaerE = -13, bits = 16,
}) {
  const n = ni * nj;
  const belegt = werte.map((w) => w !== null);
  const gepackt = werte.filter((w) => w !== null);
  const bitmapBytes = Math.ceil(n / 8);
  const bitmap = new Uint8Array(bitmapBytes);
  belegt.forEach((b, p) => {
    if (b) bitmap[p >> 3] |= 1 << (7 - (p & 7));
  });
  const skala = 2 ** -binaerE;
  const packBits = [];
  for (const w of gepackt) {
    const x = Math.round((w - referenz) * skala);
    for (let b = bits - 1; b >= 0; b--) packBits.push((x >> b) & 1);
  }
  const datenBytes = Math.ceil(packBits.length / 8);
  const daten = new Uint8Array(datenBytes);
  packBits.forEach((bit, k) => {
    if (bit) daten[k >> 3] |= 1 << (7 - (k & 7));
  });

  const sec = (laenge, nr) => {
    const u = new Uint8Array(laenge);
    const v = new DataView(u.buffer);
    v.setUint32(0, laenge);
    u[4] = nr;
    return { u, v };
  };
  const s1 = sec(21, 1);
  s1.v.setUint16(12, ref[0]);
  s1.u[14] = ref[1];
  s1.u[15] = ref[2];
  s1.u[16] = ref[3];
  s1.u[17] = ref[4];
  s1.u[18] = ref[5];

  const s3 = sec(72, 3);
  s3.v.setUint32(6, n);
  s3.v.setUint16(12, 0); // Gittertemplate 3.0
  s3.v.setUint32(30, ni);
  s3.v.setUint32(34, nj);
  s3.v.setUint32(46, Math.round(lat0 * 1e6));
  s3.v.setUint32(50, Math.round(lon0 * 1e6));
  s3.v.setUint32(63, Math.round(dlon * 1e6));
  s3.v.setUint32(67, Math.round(dlat * 1e6));
  s3.u[71] = 0x40;

  const s4 = sec(34, 4);
  s4.v.setUint16(7, 0); // Produkttemplate 4.0
  s4.u[9] = kategorie;
  s4.u[10] = nummer;
  s4.u[17] = 0; // Zeiteinheit: Minuten
  s4.v.setUint32(18, vorhersageMin);

  const s5 = sec(21, 5);
  s5.v.setUint32(5, gepackt.length);
  s5.v.setUint16(9, 0); // Datendarstellung 5.0
  s5.v.setFloat32(11, referenz);
  s5.v.setUint16(15, 0x8000 | -binaerE); // Vorzeichen-Betrag
  s5.v.setUint16(17, 0); // Dezimal-Skalierung 0
  s5.u[19] = bits;

  const s6 = sec(6 + bitmapBytes, 6);
  s6.u[5] = 0; // Bitmap folgt
  s6.u.set(bitmap, 6);

  const s7 = sec(5 + datenBytes, 7);
  s7.u.set(daten, 5);

  const teile = [s1, s3, s4, s5, s6, s7];
  const laengeGesamt = 16 + teile.reduce((a, t) => a + t.u.length, 0) + 4;
  const s0 = new Uint8Array(16);
  s0.set([0x47, 0x52, 0x49, 0x42], 0);
  s0[6] = disziplin;
  s0[7] = 2;
  new DataView(s0.buffer).setBigUint64(8, BigInt(laengeGesamt));
  const ende = new Uint8Array([0x37, 0x37, 0x37, 0x37]);
  const alle = [s0, ...teile.map((t) => t.u), ende];
  const out = new Uint8Array(laengeGesamt);
  let pos = 0;
  for (const a of alle) {
    out.set(a, pos);
    pos += a.length;
  }
  return out;
}

export function verbinde(teile) {
  const laenge = teile.reduce((a, t) => a + t.length, 0);
  const out = new Uint8Array(laenge);
  let pos = 0;
  for (const t of teile) {
    out.set(t, pos);
    pos += t.length;
  }
  return out.buffer;
}
// Komplette Strömungsdatei für einen Tag: 96 Schritte (00:15–24:00 UTC), u und v je Schritt.
// werteFn(t, komp, p) liefert den Wert (oder null = kein Wert) für Schritt t, Komponente, Punkt p.
export function baueTagesdatei({ grid, tag, werteFn, schritte = 96 }) {
  const teile = [];
  const ref = [tag.getUTCFullYear(), tag.getUTCMonth() + 1, tag.getUTCDate(), 0, 0, 0];
  const n = grid.ni * grid.nj;
  for (let t = 0; t < schritte; t++) {
    for (const [komp, nummer] of [[0, 2], [1, 3]]) {
      const werte = Array.from({ length: n }, (_, p) => werteFn(t, komp, p));
      teile.push(baueNachricht({ werte, ...grid, ref, vorhersageMin: (t + 1) * 15, nummer }));
    }
  }
  return verbinde(teile);
}
