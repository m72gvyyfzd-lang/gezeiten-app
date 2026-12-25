#!/usr/bin/env node
// Holt die BSH-Strömungsvorhersage für die Elbe (heute, morgen, übermorgen), verdichtet sie in
// das Format stroemung-v2 und schreibt sie in einen Ordner, der mit der App veröffentlicht wird.
// Läuft in der GitHub Action (.github/workflows/pages.yml), lokal z. B. so:
//
//   NODE_USE_ENV_PROXY=1 node scripts/stroemung/aktualisiere-stroemung.mjs --ziel _site/stroemung
//
// Optionen:
//   --ziel <ordner>     Ausgabeordner (wird geleert)
//   --vorher <url>      Adresse des bisher veröffentlichten Ordners (…/stroemung/). Fehlt beim BSH
//                       ein Gebiet/Tag, wird dieser Teil von dort übernommen (letzter Stand bleibt).
//   --lokal <ordner>    GRIB-Dateien aus diesem Ordner statt vom BSH (zum Testen)
//   --jetzt <ISO-Zeit>  Bezugszeit statt der aktuellen Uhrzeit (zum Testen)
//
// Datenquelle: BSH, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), verdichtet.

import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { leseStroemungsDatei } from './grib2Lesen.mjs';
import {
  FEHLWERT,
  FORMAT,
  GEBIETE,
  SCHRITT_MS,
  SKALA,
  baueTag,
  gitterBeschreibung,
  pruefeWerte,
  pruefeZeitachse,
  tagText,
  verdichte,
  waehleDateien,
  waehleZellen,
  zielTage,
} from './verarbeitung.mjs';

const BSH_FREIGABE = 'Z8k9NMB3dKVpOXA';
const BSH_LISTE = 'https://filebox.bsh.de/public.php/webdav/grib2/Elbe/';
const BSH_DOWNLOAD = `https://filebox.bsh.de/index.php/s/${BSH_FREIGABE}/download?path=%2Fgrib2%2FElbe&files=`;
const TIMEOUT_MS = 5 * 60 * 1000;

function argumente(argv) {
  const a = {};
  for (let k = 2; k < argv.length; k += 2) a[argv[k].replace(/^--/, '')] = argv[k + 1];
  if (!a.ziel) throw new Error('--ziel fehlt.');
  return a;
}

// Meldungen erscheinen in der GitHub Action als Warnung bzw. Hinweis an der Ausführung.
const warnung = (text) => console.log(`::warning::${text}`);
const info = (text) => console.log(text);

async function abrufen(url, optionen = {}) {
  const antwort = await fetch(url, { ...optionen, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!antwort.ok) throw new Error(`HTTP ${antwort.status} für ${url}`);
  return antwort;
}

async function bshDateiliste() {
  const antwort = await abrufen(BSH_LISTE, {
    method: 'PROPFIND',
    headers: {
      Depth: '1',
      Authorization: `Basic ${Buffer.from(`${BSH_FREIGABE}:`).toString('base64')}`,
      'X-Requested-With': 'XMLHttpRequest',
    },
  });
  const xml = await antwort.text();
  return [...xml.matchAll(/<d:href>[^<]*\/([^/<]+)<\/d:href>/g)].map((m) => decodeURIComponent(m[1]));
}

async function ladeGrib(name, lokal) {
  if (lokal) {
    const puffer = await readFile(join(lokal, name));
    return puffer.buffer.slice(puffer.byteOffset, puffer.byteOffset + puffer.byteLength);
  }
  const antwort = await abrufen(BSH_DOWNLOAD + encodeURIComponent(name));
  return antwort.arrayBuffer();
}

async function schreibe(ziel, pfad, bytes) {
  const datei = join(ziel, pfad);
  await mkdir(dirname(datei), { recursive: true });
  await writeFile(datei, bytes);
}

// Eine GRIB-Datei verarbeiten und ihre Dateien schreiben. Liefert den Tageseintrag für index.json.
async function verarbeiteTag(gebiet, auswahl, ziel, lokal) {
  const datei = leseStroemungsDatei(await ladeGrib(auswahl.name, lokal));
  datei.zeiten = pruefeZeitachse(datei.zeiten, auswahl.tagMs); // Tag laut Dateiname, nicht laut Kopf
  const feld = verdichte(datei, gebiet.dezimation);
  const zellen = waehleZellen(feld, gebiet.id);
  if (zellen.length === 0) throw new Error('Keine Wasserzellen gefunden.');
  const max = pruefeWerte(feld, zellen);
  const tag = baueTag(feld, zellen, gebiet.id, auswahl.tagMs, auswahl.laufText);
  await schreibe(ziel, tag.zellenDatei, gzipSync(Buffer.from(zellen.buffer), { level: 9 }));
  for (const b of tag.bloecke) await schreibe(ziel, b.datei, gzipSync(Buffer.from(b.daten.buffer), { level: 9 }));
  info(`  ${auswahl.name}: ${zellen.length} Zellen, max. Komponente ${max.toFixed(2)} m/s`);
  return {
    eintrag: {
      tag: tagText(auswahl.tagMs),
      lauf: auswahl.laufText,
      quelle: auswahl.name,
      zellen: tag.zellenDatei,
      anzahlZellen: zellen.length,
      bloecke: tag.bloecke.map(({ datei: d, von, schritte }) => ({ datei: d, von, schritte })),
    },
    gitter: gitterBeschreibung(feld.gitter),
  };
}

// Tag aus dem bisher veröffentlichten Stand übernehmen (Dateien unverändert kopieren).
async function uebernehmeTag(vorherBasis, vorherIndex, gebietId, tagMs, ziel) {
  const gebiet = vorherIndex?.gebiete?.find((g) => g.id === gebietId);
  const tag = gebiet?.tage?.find((t) => t.tag === tagText(tagMs));
  if (!tag) return null;
  for (const pfad of [tag.zellen, ...tag.bloecke.map((b) => b.datei)]) {
    const antwort = await abrufen(new URL(pfad, vorherBasis));
    await schreibe(ziel, pfad, Buffer.from(await antwort.arrayBuffer()));
  }
  return { eintrag: tag, gitter: gebiet.gitter };
}

async function main() {
  const a = argumente(process.argv);
  const jetzt = a.jetzt ? Date.parse(a.jetzt) : Date.now();
  const tage = zielTage(jetzt);
  await rm(a.ziel, { recursive: true, force: true });
  await mkdir(a.ziel, { recursive: true });

  let namen = [];
  try {
    namen = a.lokal ? await readdir(a.lokal) : await bshDateiliste();
    info(`${namen.length} Dateien in der Liste.`);
  } catch (e) {
    warnung(`BSH-Dateiliste nicht abrufbar: ${e.message}`);
  }
  const auswahl = waehleDateien(namen, tage);

  let vorherBasis = null;
  let vorherIndex = null;
  if (a.vorher) {
    vorherBasis = a.vorher.endsWith('/') ? a.vorher : `${a.vorher}/`;
    try {
      vorherIndex = await (await abrufen(new URL('index.json', vorherBasis))).json();
      if (vorherIndex.format !== FORMAT) vorherIndex = null;
    } catch (e) {
      info(`Kein bisheriger Stand unter ${vorherBasis} (${e.message}).`);
    }
  }

  const gebiete = [];
  for (const gebiet of GEBIETE) {
    info(`${gebiet.id}:`);
    const eintraege = [];
    let gitter = null;
    for (const tagMs of tage) {
      const datei = auswahl.get(gebiet.id).get(tagMs);
      let ergebnis = null;
      if (datei) {
        try {
          ergebnis = await verarbeiteTag(gebiet, datei, a.ziel, a.lokal);
        } catch (e) {
          warnung(`${gebiet.id} ${tagText(tagMs)}: ${datei.name} nicht verwendbar: ${e.message}`);
        }
      }
      if (!ergebnis && vorherIndex) {
        try {
          ergebnis = await uebernehmeTag(vorherBasis, vorherIndex, gebiet.id, tagMs, a.ziel);
          if (ergebnis) warnung(`${gebiet.id} ${tagText(tagMs)}: bisheriger Stand übernommen (Lauf ${ergebnis.eintrag.lauf}).`);
        } catch (e) {
          warnung(`${gebiet.id} ${tagText(tagMs)}: bisheriger Stand nicht übernehmbar: ${e.message}`);
          ergebnis = null;
        }
      }
      if (!ergebnis) {
        if (tagMs === tage[0] || datei) warnung(`${gebiet.id} ${tagText(tagMs)}: keine Daten.`);
        else info(`  ${tagText(tagMs)}: (noch) keine Vorhersage beim BSH.`);
        continue;
      }
      gitter ??= ergebnis.gitter;
      eintraege.push(ergebnis.eintrag);
    }
    if (eintraege.length > 0) {
      gebiete.push({
        id: gebiet.id,
        titel: gebiet.titel,
        aufloesungM: gebiet.dezimation * 90,
        gitter,
        tage: eintraege,
      });
    }
  }

  const alleVon = gebiete.flatMap((g) => g.tage.map((t) => Date.parse(t.bloecke[0].von)));
  const alleBis = gebiete.flatMap((g) =>
    g.tage.map((t) => {
      const letzter = t.bloecke[t.bloecke.length - 1];
      return Date.parse(letzter.von) + (letzter.schritte - 1) * SCHRITT_MS;
    }),
  );
  const index = {
    format: FORMAT,
    erstellt: new Date().toISOString(),
    quelle: 'BSH, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), verdichtet und umgerechnet',
    skala: SKALA,
    fehlwert: FEHLWERT,
    schrittMin: SCHRITT_MS / 60000,
    hinweis:
      'zellen: Uint32 (little endian) Zellindex j*ni+i; Block: Int8, Reihenfolge Zeitschritt, Komponente (u Ost, v Nord), Zelle; Wert*skala = m/s; Dateien gzip.',
    von: alleVon.length ? new Date(Math.min(...alleVon)).toISOString() : null,
    bis: alleBis.length ? new Date(Math.max(...alleBis)).toISOString() : null,
    gebiete,
  };
  await writeFile(join(a.ziel, 'index.json'), JSON.stringify(index, null, 1));
  info(`index.json geschrieben: ${gebiete.length} Gebiete, ${index.von} bis ${index.bis}.`);
  if (gebiete.length === 0) warnung('Keine Strömungsdaten vorhanden – der Strömungs-Tab bleibt leer.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
