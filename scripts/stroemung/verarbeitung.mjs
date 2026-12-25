// Reine Rechenfunktionen der Strömungs-Pipeline (ohne Netz und Dateisystem, damit testbar).
// Ablauf und Format: siehe docs/PLAN-stroemungskarte.md, Abschnitte 4 und 5.

export const FORMAT = 'stroemung-v2';
export const SKALA = 0.025; // m/s je Int8-Stufe (≈ 0,05 kn)
export const FEHLWERT = -128; // Zelle zu diesem Zeitpunkt ohne Wert (z. B. trockengefallen)
export const SCHRITT_MS = 15 * 60 * 1000;
export const SCHRITTE_JE_TAG = 96;
export const SCHRITTE_JE_BLOCK = 12; // 3 h
export const MAX_KOMPONENTE_MS = 4; // größer = unplausibel
// Zellen, die sich den ganzen Tag langsamer bewegen, gelten als Land/Vorland und entfallen.
// Das BSH-Modell führt solche Flächen für Sturmfluten mit; sie haben dann winzige Rechenwerte
// (gemessen 12/2026: 8–20 % der Zellen je Gebiet unter 0,02 m/s, darüber bis 0,1 m/s kaum welche).
export const MIN_BEWEGUNG_MS = 0.05;
const TAG_MS = 24 * 3600 * 1000;

// Die vier BSH-Gebiete der Elbe. grenzen: Ausdehnung des BSH-Gitters (gemessen 12/2026), dient
// dem Zuschnitt der Überlappungen (siehe gehoertZu). prioritaet entscheidet nur bei Gleichstand.
export const GEBIETE = [
  {
    id: 'AusAlt',
    titel: 'Außenelbe – Altenbruch',
    dezimation: 2,
    prioritaet: 1,
    grenzen: { lat: [53.850309, 54.0394], lon: [8.3061, 8.749191] },
  },
  {
    id: 'CuxBru',
    titel: 'Cuxhaven – Brunsbüttel',
    dezimation: 1,
    prioritaet: 2,
    grenzen: { lat: [53.820285, 53.9494], lon: [8.681109, 9.24921] },
  },
  {
    id: 'BruPag',
    titel: 'Brunsbüttel – Pagensand',
    dezimation: 1,
    prioritaet: 3,
    grenzen: { lat: [53.650333, 53.8994], lon: [9.200565, 9.58254] },
  },
  {
    id: 'PagHam',
    titel: 'Pagensand – Hamburg',
    dezimation: 1,
    prioritaet: 4,
    grenzen: { lat: [53.500313, 53.6994], lon: [9.300567, 9.899226] },
  },
];

const NAME_MUSTER = /^Current_([A-Za-z]+)_(\d{4})(\d{2})(\d{2})(\d{2})_(\d{2})\.grb2$/;

// "Current_CuxBru_2026120912_02.grb2" -> { gebiet, laufMs, laufText, tagMs }
// tagMs = UTC-Mitternacht des Vorhersagetags = Lauftag + VV Tage:
//   Lauf 00 UTC: _00 = Lauftag, _01 = Folgetag;  Lauf 12 UTC: _01 = Folgetag, _02 = übernächster Tag.
// ACHTUNG: Maßgeblich ist der Dateiname, nicht das Datum im Dateikopf. Bei den 12-UTC-Läufen
// steht im Kopf ein um einen Tag zu frühes Datum. Nachgewiesen am 25.12.2026 durch Vergleich
// der Inhalte: 2026122412_01 ≙ 2026122500_00 (25.12.) und 2026122412_02 ≙ 2026122500_01 ≙
// 2026122512_01 (26.12.), Abweichung jeweils nur 0,02 m/s; gegen den Nachbartag 0,39 m/s
// (die Tide verschiebt sich um rund 50 Minuten je Tag).
export function leseDateiname(name) {
  const m = NAME_MUSTER.exec(name);
  if (!m) return null;
  const [, gebiet, j, mo, t, h, vv] = m;
  const laufMs = Date.UTC(+j, +mo - 1, +t, +h);
  const tagMs = Date.UTC(+j, +mo - 1, +t) + Number(vv) * TAG_MS;
  return { name, gebiet, laufMs, laufText: `${j}${mo}${t}${h}`, tagMs };
}

export function utcMitternacht(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

// Zieltage: heute, morgen, übermorgen (UTC-Mitternacht).
export function zielTage(jetztMs, anzahl = 3) {
  const heute = utcMitternacht(jetztMs);
  return Array.from({ length: anzahl }, (_, k) => heute + k * TAG_MS);
}

export function tagText(tagMs) {
  return new Date(tagMs).toISOString().slice(0, 10).replaceAll('-', '');
}

// Für jedes Gebiet und jeden Zieltag die Datei des neuesten Laufs, der diesen Tag abdeckt.
// Ergebnis: Map gebietId -> Map tagMs -> Dateiinfo (fehlende Kombinationen fehlen in der Map).
export function waehleDateien(namen, tage, gebietIds = GEBIETE.map((g) => g.id)) {
  const auswahl = new Map(gebietIds.map((id) => [id, new Map()]));
  for (const name of namen) {
    const info = leseDateiname(name);
    if (!info || !auswahl.has(info.gebiet) || !tage.includes(info.tagMs)) continue;
    const jeTag = auswahl.get(info.gebiet);
    const bisher = jeTag.get(info.tagMs);
    if (!bisher || info.laufMs > bisher.laufMs) jeTag.set(info.tagMs, info);
  }
  return auswahl;
}

// Prüft, dass eine gelesene Datei einen ganzen Tag in 96 lückenlosen Schritten abdeckt
// (BSH: 00:15 bis 24:00 UTC), und liefert die Zeitachse für den Tag laut Dateiname. Das Datum im
// Dateikopf darf dabei einen Tag zu früh sein (siehe leseDateiname). Wirft mit verständlicher Meldung.
export function pruefeZeitachse(zeiten, tagMs) {
  if (zeiten.length !== SCHRITTE_JE_TAG) {
    throw new Error(`Erwartet ${SCHRITTE_JE_TAG} Zeitschritte, gefunden ${zeiten.length}.`);
  }
  const versatz = tagMs + SCHRITT_MS - zeiten[0];
  if (versatz !== 0 && versatz !== TAG_MS) {
    throw new Error(`Zeitschritt 0 ist ${new Date(zeiten[0]).toISOString()}, erwartet ${new Date(tagMs + SCHRITT_MS).toISOString()} (oder einen Tag früher).`);
  }
  return zeiten.map((t, k) => {
    const soll = tagMs + (k + 1) * SCHRITT_MS;
    if (t + versatz !== soll) {
      throw new Error(`Zeitschritt ${k} ist ${new Date(t).toISOString()}, erwartet ${new Date(soll - versatz).toISOString()}.`);
    }
    return soll;
  });
}

// Blöcke von d×d Gitterpunkten mitteln (nur gültige Werte). d = 1 lässt das Gitter unverändert.
// Liefert Gitter der Zellmittelpunkte und je Zeitschritt ein u- und v-Feld (NaN = kein Wert).
export function verdichte(datei, d) {
  const { grid, zeiten, u, v } = datei;
  const ni = Math.floor(grid.ni / d);
  const nj = Math.floor(grid.nj / d);
  const mittle = (feld) => {
    if (d === 1) return feld;
    const aus = new Float32Array(ni * nj);
    for (let jj = 0; jj < nj; jj++) {
      for (let ii = 0; ii < ni; ii++) {
        let summe = 0;
        let anzahl = 0;
        for (let j = jj * d; j < (jj + 1) * d; j++) {
          for (let i = ii * d; i < (ii + 1) * d; i++) {
            const w = feld[j * grid.ni + i];
            if (Number.isFinite(w)) {
              summe += w;
              anzahl += 1;
            }
          }
        }
        aus[jj * ni + ii] = anzahl > 0 ? summe / anzahl : NaN;
      }
    }
    return aus;
  };
  return {
    gitter: {
      ni,
      nj,
      lat0: grid.lat0 + ((d - 1) / 2) * grid.dlat,
      lon0: grid.lon0 + ((d - 1) / 2) * grid.dlon,
      dlat: d * grid.dlat,
      dlon: d * grid.dlon,
    },
    zeiten,
    u: u.map(mittle),
    v: v.map(mittle),
  };
}

// Abstand eines Punkts zum Rand eines Gitterbereichs (grob in km); negativ = außerhalb.
function randAbstand(lat, lon, g) {
  const KM_JE_GRAD_LAT = 111;
  const KM_JE_GRAD_LON = 65; // bei 54° Nord
  return Math.min(
    (lat - g.lat[0]) * KM_JE_GRAD_LAT,
    (g.lat[1] - lat) * KM_JE_GRAD_LAT,
    (lon - g.lon[0]) * KM_JE_GRAD_LON,
    (g.lon[1] - lon) * KM_JE_GRAD_LON,
  );
}

// Wem gehört ein Punkt in der Überlappung zweier BSH-Gebiete? Dem Gebiet, in dem er am weitesten
// vom Gitterrand entfernt liegt (bei Gleichstand der höheren Priorität). So verläuft die Naht in
// der Mitte der Überlappung – weit weg von den Randzellen der Modelle, die oft leer sind oder
// leicht abweichende Werte haben. Jeder Punkt gehört genau einem Gebiet: keine Lücke, nichts doppelt.
export function gehoertZu(lat, lon, gebietId, gebiete = GEBIETE) {
  const eigenes = gebiete.find((g) => g.id === gebietId);
  const eigenerAbstand = randAbstand(lat, lon, eigenes.grenzen);
  for (const g of gebiete) {
    if (g === eigenes) continue;
    const abstand = randAbstand(lat, lon, g.grenzen);
    if (abstand < 0) continue;
    if (abstand > eigenerAbstand || (abstand === eigenerAbstand && g.prioritaet > eigenes.prioritaet)) return false;
  }
  return true;
}

// Indizes der Zellen, die gespeichert werden: Wasser, das sich im Lauf des Tages irgendwann
// merklich bewegt (siehe MIN_BEWEGUNG_MS), und in der Überlappung diesem Gebiet zugeordnet.
// Zusammengefasste (größere) Zellen bleiben erhalten, sobald einer ihrer BSH-Gitterpunkte dem
// Gebiet gehört – sonst bliebe an der Naht zu einem feineren Gebiet ein schmaler Spalt.
export function waehleZellen(feld, gebietId, gebiete = GEBIETE) {
  const { gitter, u, v } = feld;
  const bewegtSich = (p) => u.some((f, t) => Math.hypot(f[p], v[t][p]) >= MIN_BEWEGUNG_MS); // NaN zählt nicht
  const d = gebiete.find((g) => g.id === gebietId).dezimation ?? 1;
  const halbLat = (gitter.dlat * (d - 1)) / (2 * d);
  const halbLon = (gitter.dlon * (d - 1)) / (2 * d);
  const ecken = d === 1 ? [[0, 0]] : [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  const zellen = [];
  for (let j = 0; j < gitter.nj; j++) {
    const lat = gitter.lat0 + j * gitter.dlat;
    for (let i = 0; i < gitter.ni; i++) {
      const lon = gitter.lon0 + i * gitter.dlon;
      if (!ecken.some(([a, b]) => gehoertZu(lat + a * halbLat, lon + b * halbLon, gebietId, gebiete))) continue;
      const p = j * gitter.ni + i;
      if (bewegtSich(p)) zellen.push(p);
    }
  }
  return Uint32Array.from(zellen);
}

// Unplausible Werte (zu große Strömung) melden, bevor kodiert wird.
export function pruefeWerte(feld, zellen) {
  let max = 0;
  for (let t = 0; t < feld.u.length; t++) {
    for (const p of zellen) {
      for (const w of [feld.u[t][p], feld.v[t][p]]) {
        if (Number.isFinite(w)) max = Math.max(max, Math.abs(w));
      }
    }
  }
  if (max > MAX_KOMPONENTE_MS) throw new Error(`Unplausible Strömung: ${max.toFixed(2)} m/s.`);
  return max;
}

export function kodiereWert(w) {
  if (!Number.isFinite(w)) return FEHLWERT;
  return Math.max(-127, Math.min(127, Math.round(w / SKALA)));
}

export function dekodiereWert(k) {
  return k === FEHLWERT ? NaN : k * SKALA;
}

// Ein Zeitblock als Int8: Reihenfolge Zeitschritt, Komponente (0 = u/Ost, 1 = v/Nord), Zelle.
export function kodiereBlock(feld, zellen, von, anzahl) {
  const n = zellen.length;
  const daten = new Int8Array(anzahl * 2 * n);
  for (let s = 0; s < anzahl; s++) {
    const t = von + s;
    const basisU = (s * 2) * n;
    const basisV = (s * 2 + 1) * n;
    for (let k = 0; k < n; k++) {
      daten[basisU + k] = kodiereWert(feld.u[t][zellen[k]]);
      daten[basisV + k] = kodiereWert(feld.v[t][zellen[k]]);
    }
  }
  return daten;
}

// Zeitstempel für Dateinamen: 20261222T0315
export function zeitText(ms) {
  return new Date(ms).toISOString().slice(0, 16).replaceAll('-', '').replace(':', '');
}

// Zerlegt einen Tag in Blöcke à SCHRITTE_JE_BLOCK. Liefert die Beschreibung (Pfad relativ zum
// Datenordner) und die Bytes je Block.
// Der Lauf steht im Ordnernamen: Ein neuerer Lauf für denselben Tag bekommt eigene Dateinamen,
// damit gespeicherte (gecachte) Blöcke eines älteren Laufs nie mit neuen vermischt werden.
export function baueTag(feld, zellen, gebietId, tagMs, laufText) {
  const tagOrdner = `${gebietId}/${tagText(tagMs)}_${laufText}`;
  const bloecke = [];
  for (let von = 0; von < feld.zeiten.length; von += SCHRITTE_JE_BLOCK) {
    const anzahl = Math.min(SCHRITTE_JE_BLOCK, feld.zeiten.length - von);
    bloecke.push({
      datei: `${tagOrdner}/${zeitText(feld.zeiten[von])}.bin.gz`,
      von: new Date(feld.zeiten[von]).toISOString(),
      schritte: anzahl,
      daten: kodiereBlock(feld, zellen, von, anzahl),
    });
  }
  return { zellenDatei: `${tagOrdner}/zellen.bin.gz`, bloecke };
}

// Gitter für index.json (Zellmittelpunkte; Werte gerundet, damit die Datei lesbar bleibt).
export function gitterBeschreibung(gitter) {
  const r = (x) => Math.round(x * 1e7) / 1e7;
  return { ni: gitter.ni, nj: gitter.nj, lat0: r(gitter.lat0), lon0: r(gitter.lon0), dlat: r(gitter.dlat), dlon: r(gitter.dlon) };
}
