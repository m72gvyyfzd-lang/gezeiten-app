// Tests der Strömungs-Pipeline. Aufruf: node --test scripts/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { leseStroemungsDatei } from './grib2Lesen.mjs';
import { baueTagesdatei } from './testhilfe.mjs';
import {
  FEHLWERT,
  SKALA,
  baueTag,
  dekodiereWert,
  kodiereWert,
  leseDateiname,
  pruefeWerte,
  pruefeZeitachse,
  verdichte,
  waehleDateien,
  waehleZellen,
  zielTage,
} from './verarbeitung.mjs';

const ausfuehren = promisify(execFile);
// Entpackt gzip-Bytes in einen eigenen ArrayBuffer (Node-Buffer können Teil eines größeren Pools sein).
const entpacke = (bytes) => {
  const b = gunzipSync(bytes);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};
const SKRIPT = new URL('./aktualisiere-stroemung.mjs', import.meta.url).pathname;
const TAG = Date.UTC(2026, 11, 22);

test('Dateiname: Vorhersagetag = Lauftag + VV (00 UTC: _00/_01, 12 UTC: _01/_02)', () => {
  const tag = (n) => new Date(leseDateiname(n).tagMs).toISOString().slice(0, 10);
  assert.equal(tag('Current_PagHam_2026122100_00.grb2'), '2026-12-21');
  assert.equal(tag('Current_PagHam_2026122100_01.grb2'), '2026-12-22');
  assert.equal(tag('Current_PagHam_2026122112_01.grb2'), '2026-12-22');
  assert.equal(tag('Current_PagHam_2026122112_02.grb2'), '2026-12-23');
  assert.equal(tag('Current_CuxBru_2026123112_02.grb2'), '2027-01-02'); // Jahreswechsel
  assert.equal(leseDateiname('Current_PagHam_2026122112_02.grb2.bz2'), null);
  assert.equal(leseDateiname('README.txt'), null);
});

test('Auswahl: neuester Lauf je Gebiet und Tag, fremde Gebiete und Tage ignoriert', () => {
  const tage = zielTage(Date.UTC(2026, 11, 22, 3, 0));
  const auswahl = waehleDateien(
    [
      'Current_CuxBru_2026122100_01.grb2', // 22.12., älterer Lauf
      'Current_CuxBru_2026122112_01.grb2', // 22.12., neuerer Lauf -> gewinnt
      'Current_CuxBru_2026122100_00.grb2', // 21.12. -> kein Zieltag
      'Current_CuxBru_2026122112_02.grb2', // 23.12., älterer Lauf
      'Current_CuxBru_2026122200_01.grb2', // 23.12., neuerer Lauf -> gewinnt
      'Current_db_2026122112_03.grb2', // anderes Gebiet
    ],
    tage,
  );
  const cux = auswahl.get('CuxBru');
  assert.equal(cux.get(TAG).name, 'Current_CuxBru_2026122112_01.grb2');
  assert.equal(cux.get(TAG + 86400000).name, 'Current_CuxBru_2026122200_01.grb2');
  assert.equal(cux.size, 2);
  assert.equal(auswahl.get('AusAlt').size, 0);
});

test('Zeitachse: 96 lückenlose Schritte ab 00:15 UTC, sonst Fehler', () => {
  const gut = Array.from({ length: 96 }, (_, k) => TAG + (k + 1) * 900000);
  assert.deepEqual(pruefeZeitachse(gut, TAG), gut);
  // BSH-Eigenheit: Datum im Dateikopf einen Tag zu früh -> Zeitachse wird auf den Tag laut Dateiname gelegt
  assert.deepEqual(pruefeZeitachse(gut, TAG + 86400000), gut.map((t) => t + 86400000));
  assert.throws(() => pruefeZeitachse(gut.slice(1), TAG), /96/);
  assert.throws(() => pruefeZeitachse(gut, TAG - 86400000), /erwartet/);
  assert.throws(() => pruefeZeitachse(gut, TAG + 2 * 86400000), /erwartet/);
  const luecke = [...gut];
  luecke[50] += 900000;
  assert.throws(() => pruefeZeitachse(luecke, TAG), /Zeitschritt 50/);
});

test('Verdichten 2×2: Mittel nur gültiger Werte, Gitter auf Blockmitte', () => {
  const grid = { ni: 4, nj: 2, lat0: 53.9, lon0: 8.5, dlat: 0.001, dlon: 0.002 };
  const u = [Float32Array.from([1, 3, NaN, NaN, 1, 3, NaN, 2])];
  const feld = verdichte({ grid, zeiten: [0], u, v: u }, 2);
  assert.equal(feld.gitter.ni, 2);
  assert.equal(feld.gitter.nj, 1);
  assert.ok(Math.abs(feld.gitter.lat0 - 53.9005) < 1e-9);
  assert.ok(Math.abs(feld.gitter.lon0 - 8.501) < 1e-9);
  assert.equal(feld.u[0][0], 2);
  assert.equal(feld.u[0][1], 2); // nur der eine gültige Wert
});

test('Zellen: Land und stehende Flächen weg, trockenfallende bleiben, Überlappung in der Mitte geteilt', () => {
  const gebiete = [
    { id: 'A', prioritaet: 1, grenzen: { lat: [0, 10], lon: [0, 3.2] } },
    { id: 'B', prioritaet: 2, grenzen: { lat: [0, 10], lon: [1.8, 9] } },
  ];
  const gitter = { ni: 6, nj: 1, lat0: 5, lon0: 0, dlat: 1, dlon: 1 }; // lon 0 … 5
  // Zelle 0 Land (nie ein Wert), Zelle 1 fällt zeitweise trocken, Zelle 5 steht den ganzen Tag
  // (Vorland: nur winzige Rechenwerte); Überlappung bei lon 2 und 3
  const u = [Float32Array.from([NaN, NaN, 0.2, 0.1, 0.1, 0.01]), Float32Array.from([NaN, 0.3, 0.2, 0.1, 0.1, 0.02])];
  const v = [new Float32Array(6), new Float32Array(6)];
  assert.deepEqual([...waehleZellen({ gitter, u, v }, 'A', gebiete)], [1, 2]); // lon 2 liegt tiefer in A
  assert.deepEqual([...waehleZellen({ gitter, u, v }, 'B', gebiete)], [3, 4]); // lon 3 tiefer in B, lon 5 steht
});

test('Kodierung: Int8 mit 0,025 m/s, begrenzt, Fehlwert für fehlende Werte', () => {
  assert.equal(kodiereWert(1.0), 40);
  assert.equal(kodiereWert(-2.71), -108);
  assert.equal(kodiereWert(9), 127);
  assert.equal(kodiereWert(-9), -127);
  assert.equal(kodiereWert(NaN), FEHLWERT);
  assert.ok(Number.isNaN(dekodiereWert(FEHLWERT)));
  for (const w of [0, 0.3, -1.234, 2.5]) assert.ok(Math.abs(dekodiereWert(kodiereWert(w)) - w) <= SKALA / 2 + 1e-9);
});

test('Plausibilität: über 4 m/s wird abgelehnt', () => {
  const feld = { u: [Float32Array.from([1, 5])], v: [Float32Array.from([0, 0])] };
  assert.equal(pruefeWerte(feld, [0]), 1);
  assert.throws(() => pruefeWerte(feld, [0, 1]), /Unplausible/);
});

test('Blöcke: 8 Blöcke à 12 Schritte, Reihenfolge Schritt/Komponente/Zelle', () => {
  const zeiten = Array.from({ length: 96 }, (_, k) => TAG + (k + 1) * 900000);
  const u = zeiten.map((_, t) => Float32Array.from([t * 0.01, 1]));
  const v = zeiten.map(() => Float32Array.from([-0.5, NaN]));
  const tag = baueTag({ zeiten, u, v }, Uint32Array.from([0, 1]), 'CuxBru', TAG, '2026122112');
  assert.equal(tag.zellenDatei, 'CuxBru/20261222_2026122112/zellen.bin.gz');
  assert.equal(tag.bloecke.length, 8);
  assert.equal(tag.bloecke[1].datei, 'CuxBru/20261222_2026122112/20261222T0315.bin.gz');
  const b = tag.bloecke[1].daten; // Schritte 12..23
  assert.deepEqual([...b.slice(0, 4)], [kodiereWert(0.12), 40, -20, FEHLWERT]);
  assert.deepEqual([...b.slice(4, 6)], [kodiereWert(0.13), 40]);
});

// ---- Gesamtlauf mit Testdateien ----

const GRID = { ni: 4, nj: 3, lat0: 53.6, lon0: 9.4, dlat: 0.001, dlon: 0.002 };
// Punkt 0 ist Land; Werte hängen von Schritt und Punkt ab, damit sich Fehler zeigen.
const werteFn = (t, komp, p) => (p === 0 ? null : (komp === 0 ? 1 : -1) * (0.01 * t + 0.1 * p));

async function testOrdner() {
  const ordner = await mkdtemp(join(tmpdir(), 'stroemung-test-'));
  // Wie beim BSH: 12-UTC-Lauf vom 21.12., _01 = 22.12., im Dateikopf steht aber der 21.12.
  const datei = baueTagesdatei({ grid: GRID, tag: new Date(TAG - 86400000), werteFn });
  await writeFile(join(ordner, 'Current_PagHam_2026122112_01.grb2'), Buffer.from(datei));
  return ordner;
}

test('Gesamtlauf: Datei rein, index.json + Blöcke raus, Werte stimmen nach Dekodierung', async () => {
  const lokal = await testOrdner();
  const ziel = join(lokal, 'aus');
  try {
    const { stdout } = await ausfuehren('node', [SKRIPT, '--ziel', ziel, '--lokal', lokal, '--jetzt', '2026-12-22T05:00:00Z']);
    assert.match(stdout, /PagHam_2026122112_01\.grb2: 11 Zellen/);
    const index = JSON.parse(await readFile(join(ziel, 'index.json'), 'utf8'));
    assert.equal(index.format, 'stroemung-v2');
    assert.equal(index.gebiete.length, 1);
    const g = index.gebiete[0];
    assert.equal(g.id, 'PagHam');
    assert.equal(index.von, '2026-12-22T00:15:00.000Z');
    assert.equal(index.bis, '2026-12-23T00:00:00.000Z');
    const tag = g.tage[0];
    const zellen = new Uint32Array(entpacke(await readFile(join(ziel, tag.zellen))));
    assert.deepEqual([...zellen], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    // Block 2 (06:15 UTC), Schritt 3 = Gesamtschritt 27, Zelle mit Punkt 5
    const blk = new Int8Array(entpacke(await readFile(join(ziel, tag.bloecke[2].datei))));
    const n = zellen.length;
    const k = 4; // Punkt 5
    assert.ok(Math.abs(dekodiereWert(blk[3 * 2 * n + k]) - werteFn(27, 0, 5)) <= SKALA / 2 + 1e-6);
    assert.ok(Math.abs(dekodiereWert(blk[(3 * 2 + 1) * n + k]) - werteFn(27, 1, 5)) <= SKALA / 2 + 1e-6);
  } finally {
    await rm(lokal, { recursive: true, force: true });
  }
});

test('Rückfall: fehlt die Datei beim BSH, wird der bisher veröffentlichte Stand übernommen', async () => {
  const lokal = await testOrdner();
  const alt = join(lokal, 'alt');
  const neu = join(lokal, 'neu');
  // 1. Lauf erzeugt den „veröffentlichten“ Stand
  await ausfuehren('node', [SKRIPT, '--ziel', alt, '--lokal', lokal, '--jetzt', '2026-12-22T05:00:00Z']);
  // Webserver, der diesen Stand ausliefert
  const server = createServer(async (req, res) => {
    try {
      res.end(await readFile(join(alt, decodeURIComponent(req.url.replace(/^\/stroemung\//, '')))));
    } catch {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const basis = `http://127.0.0.1:${server.address().port}/stroemung/`;
  try {
    // 2. Lauf ohne BSH-Dateien (leerer Ordner)
    const leer = join(lokal, 'leer');
    await ausfuehren('mkdir', ['-p', leer]);
    const { stdout } = await ausfuehren('node', [SKRIPT, '--ziel', neu, '--lokal', leer, '--vorher', basis, '--jetzt', '2026-12-22T05:00:00Z'], {
      env: { ...process.env, NODE_USE_ENV_PROXY: '', HTTP_PROXY: '', HTTPS_PROXY: '', http_proxy: '', https_proxy: '' },
    });
    assert.match(stdout, /PagHam 20261222: bisheriger Stand übernommen \(Lauf 2026122112\)/);
    const altIndex = JSON.parse(await readFile(join(alt, 'index.json'), 'utf8'));
    const neuIndex = JSON.parse(await readFile(join(neu, 'index.json'), 'utf8'));
    assert.deepEqual(neuIndex.gebiete, altIndex.gebiete);
    for (const b of neuIndex.gebiete[0].tage[0].bloecke) {
      assert.deepEqual(await readFile(join(neu, b.datei)), await readFile(join(alt, b.datei)));
    }
  } finally {
    server.close();
    await rm(lokal, { recursive: true, force: true });
  }
});

test('GRIB-Testhilfe liefert, was der Leser erwartet', () => {
  const datei = leseStroemungsDatei(baueTagesdatei({ grid: GRID, tag: new Date(TAG), werteFn, schritte: 2 }));
  assert.equal(datei.zeiten[0], TAG + 900000);
  assert.ok(Number.isNaN(datei.u[0][0]));
  assert.ok(Math.abs(datei.v[1][3] - werteFn(1, 1, 3)) < 1e-3);
});
