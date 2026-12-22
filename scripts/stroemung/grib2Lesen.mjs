// Übernommen aus der Epp Web App (app/src/lib/grib2Lesen.js), unverändert bis auf diesen Kopf.
// Dort mit Tests gegen eccodes geprüft.
// GRIB2-Leser für die Strömungsdateien des BSH (Segler-Pakete, z. B. CuxBru).
// Unterstützt genau den Aufbau dieser Dateien: Gittertemplate 3.0 (regelmäßiges
// lat/lon-Gitter, Scanmuster 0x40), Produkttemplate 4.0, Datendarstellung 5.0
// (einfache Packung) mit Bitmap. Alles andere wird mit einer Fehlermeldung
// abgelehnt, statt falsche Werte anzuzeigen. Läuft im Browser und in Node.

// Disziplin 10 = Ozeanographie, Kategorie 1 = Strömung.
export const DISZIPLIN_OZEAN = 10;
export const KATEGORIE_STROEMUNG = 1;
// 10.1.2 = Ost-Komponente (u), 10.1.3 = Nord-Komponente (v), jeweils m/s.
export const PARAMETER_U = 2;
export const PARAMETER_V = 3;

const ZEIT_EINHEIT_SEKUNDEN = { 0: 60, 1: 3600, 2: 86400, 10: 10800, 11: 21600, 12: 43200, 13: 1 };

// Vorzeichen-Betrag-Darstellung (GRIB2 nutzt kein Zweierkomplement).
function vorzeichen32(v) {
  return v >= 0x80000000 ? -(v - 0x80000000) : v;
}

function vorzeichen16(v) {
  return v & 0x8000 ? -(v & 0x7fff) : v & 0x7fff;
}

// Liest n Bits (MSB zuerst) ab Bit-Position bitPos.
function leseBits(bytes, bitPos, n) {
  let wert = 0;
  let rest = n;
  let p = bitPos;
  while (rest > 0) {
    const byteIndex = p >>> 3;
    const bitImByte = p & 7;
    const verfuegbar = 8 - bitImByte;
    const nehmen = Math.min(verfuegbar, rest);
    const verschiebung = verfuegbar - nehmen;
    const bits = (bytes[byteIndex] >> verschiebung) & ((1 << nehmen) - 1);
    wert = wert * (1 << nehmen) + bits;
    rest -= nehmen;
    p += nehmen;
  }
  return wert;
}

function dekodiereNachricht(view, bytes, start, end) {
  const edition = bytes[start + 7];
  if (edition !== 2) throw new Error(`GRIB-Edition ${edition} wird nicht unterstützt (nur Edition 2).`);
  const disziplin = bytes[start + 6];

  // Abschnitte einsammeln: Nummer -> Startposition.
  const sektionen = {};
  let s = start + 16;
  while (s + 4 <= end) {
    if (bytes[s] === 0x37 && bytes[s + 1] === 0x37 && bytes[s + 2] === 0x37 && bytes[s + 3] === 0x37) break;
    const laenge = view.getUint32(s);
    if (laenge < 5 || s + laenge > end) throw new Error('GRIB: ungültige Abschnittslänge.');
    sektionen[bytes[s + 4]] = s;
    s += laenge;
  }
  for (const nr of [1, 3, 4, 5, 6, 7]) {
    if (sektionen[nr] === undefined) throw new Error(`GRIB: Abschnitt ${nr} fehlt.`);
  }
  const s1 = sektionen[1];
  const s3 = sektionen[3];
  const s4 = sektionen[4];
  const s5 = sektionen[5];
  const s6 = sektionen[6];
  const s7 = sektionen[7];

  // Abschnitt 1: Referenzzeit (UTC).
  const refMs = Date.UTC(
    view.getUint16(s1 + 12),
    bytes[s1 + 14] - 1,
    bytes[s1 + 15],
    bytes[s1 + 16],
    bytes[s1 + 17],
    bytes[s1 + 18],
  );

  // Abschnitt 3: Gitter.
  if (view.getUint16(s3 + 12) !== 0) {
    throw new Error(`Gittertemplate ${view.getUint16(s3 + 12)} wird nicht unterstützt (nur 3.0, lat/lon).`);
  }
  // Template 3.0: Oktette 31-34 Ni, 35-38 Nj, 47-50 La1, 51-54 Lo1, 64-67 Di, 68-71 Dj, 72 Scanmuster
  // (Position im Abschnitt = Oktett - 1).
  const scan = bytes[s3 + 71];
  if (scan !== 0x40) throw new Error(`Scanmuster 0x${scan.toString(16)} wird nicht unterstützt.`);
  const grid = {
    ni: view.getUint32(s3 + 30),
    nj: view.getUint32(s3 + 34),
    lat0: vorzeichen32(view.getUint32(s3 + 46)) / 1e6,
    lon0: vorzeichen32(view.getUint32(s3 + 50)) / 1e6,
    dlon: view.getUint32(s3 + 63) / 1e6,
    dlat: view.getUint32(s3 + 67) / 1e6,
  };

  // Abschnitt 4: Produkt (Parameter, Vorhersagezeit).
  if (view.getUint16(s4 + 7) !== 0) {
    throw new Error(`Produkttemplate ${view.getUint16(s4 + 7)} wird nicht unterstützt (nur 4.0).`);
  }
  const kategorie = bytes[s4 + 9];
  const nummer = bytes[s4 + 10];
  const zeitEinheit = ZEIT_EINHEIT_SEKUNDEN[bytes[s4 + 17]];
  if (zeitEinheit === undefined) throw new Error(`Zeiteinheit ${bytes[s4 + 17]} unbekannt.`);
  const vorhersage = view.getUint32(s4 + 18);
  const gueltigMs = refMs + vorhersage * zeitEinheit * 1000;

  // Abschnitt 5: Datendarstellung.
  if (view.getUint16(s5 + 9) !== 0) {
    throw new Error(`Datendarstellung ${view.getUint16(s5 + 9)} wird nicht unterstützt (nur 5.0, einfache Packung).`);
  }
  const anzahlPunkte = view.getUint32(s5 + 5);
  const referenz = view.getFloat32(s5 + 11);
  const binaerSkalierung = vorzeichen16(view.getUint16(s5 + 15));
  const dezimalSkalierung = vorzeichen16(view.getUint16(s5 + 17));
  const bitsProWert = bytes[s5 + 19];

  // Abschnitt 6: Bitmap (255 = keine, 0 = folgt).
  const bitmapIndikator = bytes[s6 + 5];
  let bitmap = null;
  if (bitmapIndikator === 0) {
    bitmap = bytes.subarray(s6 + 6, s6 + view.getUint32(s6));
  } else if (bitmapIndikator !== 255) {
    throw new Error(`Bitmap-Indikator ${bitmapIndikator} wird nicht unterstützt.`);
  }

  const n = grid.ni * grid.nj;
  const belegt = (p) => !bitmap || ((bitmap[p >>> 3] >> (7 - (p & 7))) & 1) === 1;

  // Abschnitt 5 zählt nur die tatsächlich gepackten Werte (Punkte mit Bitmap = 1).
  let gepackt = 0;
  for (let p = 0; p < n; p++) if (belegt(p)) gepackt++;
  if (gepackt !== anzahlPunkte) throw new Error('GRIB: Anzahl der Datenpunkte passt nicht zur Bitmap.');

  // Abschnitt 7: Werte entpacken. Fehlende Punkte (Bitmap 0) bleiben NaN.
  const werte = new Float32Array(n).fill(NaN);
  const skalaBinaer = 2 ** binaerSkalierung;
  const teiler = 10 ** dezimalSkalierung;
  let bitPos = (s7 + 5) * 8;
  for (let p = 0; p < n; p++) {
    if (!belegt(p)) continue;
    const x = bitsProWert ? leseBits(bytes, bitPos, bitsProWert) : 0;
    bitPos += bitsProWert;
    werte[p] = (referenz + x * skalaBinaer) / teiler;
  }

  return { disziplin, kategorie, nummer, refMs, gueltigMs, grid, werte };
}

// Alle Nachrichten einer GRIB2-Datei in Dateireihenfolge.
export function leseGribNachrichten(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const nachrichten = [];
  let pos = 0;
  while (pos < bytes.length) {
    if (bytes[pos] !== 0x47 || bytes[pos + 1] !== 0x52 || bytes[pos + 2] !== 0x49 || bytes[pos + 3] !== 0x42) {
      throw new Error(`GRIB: Kennung "GRIB" an Position ${pos} fehlt. Ist das eine GRIB2-Datei?`);
    }
    const laenge = Number(view.getBigUint64(pos + 8));
    const ende = pos + laenge;
    if (laenge < 16 || ende > bytes.length) throw new Error('GRIB: Nachricht ist abgeschnitten.');
    nachrichten.push(dekodiereNachricht(view, bytes, pos, ende));
    pos = ende;
  }
  return nachrichten;
}

function gleichesGitter(a, b) {
  return a.ni === b.ni && a.nj === b.nj
    && Math.abs(a.lat0 - b.lat0) < 1e-9 && Math.abs(a.lon0 - b.lon0) < 1e-9
    && Math.abs(a.dlat - b.dlat) < 1e-9 && Math.abs(a.dlon - b.dlon) < 1e-9;
}

// Strömungsdatei: Zeitschritte (UTC-ms, aufsteigend) mit u- und v-Feld je Zeitschritt.
export function leseStroemungsDatei(buffer) {
  const nachrichten = leseGribNachrichten(buffer);
  if (nachrichten.length === 0) throw new Error('Die Datei enthält keine Nachrichten.');
  const grid = nachrichten[0].grid;
  const u = new Map();
  const v = new Map();
  for (const m of nachrichten) {
    if (m.disziplin !== DISZIPLIN_OZEAN || m.kategorie !== KATEGORIE_STROEMUNG) {
      throw new Error('Keine Strömungsdatei (Disziplin/Kategorie passt nicht).');
    }
    if (!gleichesGitter(grid, m.grid)) throw new Error('Die Nachrichten haben unterschiedliche Gitter.');
    if (m.nummer === PARAMETER_U) {
      if (u.has(m.gueltigMs)) throw new Error('Zeitschritt doppelt (u-Komponente).');
      u.set(m.gueltigMs, m.werte);
    } else if (m.nummer === PARAMETER_V) {
      if (v.has(m.gueltigMs)) throw new Error('Zeitschritt doppelt (v-Komponente).');
      v.set(m.gueltigMs, m.werte);
    } else {
      throw new Error(`Unbekannter Parameter ${m.nummer} in der Strömungsdatei.`);
    }
  }
  const zeiten = [...u.keys()].sort((a, b) => a - b);
  if (zeiten.length !== v.size || zeiten.some((t) => !v.has(t))) {
    throw new Error('Zu einem Zeitschritt fehlt die u- oder v-Komponente.');
  }
  return {
    grid,
    zeiten,
    u: zeiten.map((t) => u.get(t)),
    v: zeiten.map((t) => v.get(t)),
  };
}

// Nur der Vorhersagebeginn (UTC-ms) der ersten Nachricht. Liest nur die Kopfabschnitte 1 und 4,
// damit reicht der Anfang der Datei (z. B. 2 KB per Teilabruf).
export function leseStartZeitpunkt(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (bytes.length < 16 || bytes[0] !== 0x47 || bytes[1] !== 0x52 || bytes[2] !== 0x49 || bytes[3] !== 0x42) {
    throw new Error('GRIB: Kennung "GRIB" fehlt.');
  }
  if (bytes[7] !== 2) throw new Error('GRIB: nur Edition 2.');
  let s1 = -1;
  let s4 = -1;
  let s = 16;
  while (s + 5 <= bytes.length && (s1 < 0 || s4 < 0)) {
    const laenge = view.getUint32(s);
    if (laenge < 5) throw new Error('GRIB: ungültige Abschnittslänge.');
    if (bytes[s + 4] === 1) s1 = s;
    if (bytes[s + 4] === 4) s4 = s;
    s += laenge;
  }
  if (s1 < 0 || s4 < 0) throw new Error('GRIB: Kopfabschnitte nicht im Anfang der Datei.');
  const refMs = Date.UTC(
    view.getUint16(s1 + 12), bytes[s1 + 14] - 1, bytes[s1 + 15], bytes[s1 + 16], bytes[s1 + 17], bytes[s1 + 18],
  );
  const einheit = ZEIT_EINHEIT_SEKUNDEN[bytes[s4 + 17]];
  if (einheit === undefined) throw new Error(`Zeiteinheit ${bytes[s4 + 17]} unbekannt.`);
  return refMs + view.getUint32(s4 + 18) * einheit * 1000;
}
