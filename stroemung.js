// Tab „Strömung“: Karte der BSH-Strömungsvorhersage für die Elbe.
//
// Die Daten liegen im Ordner stroemung/ (Format stroemung-v2, erzeugt von
// scripts/stroemung/aktualisiere-stroemung.mjs über die GitHub Action):
//   index.json                      Übersicht (Gebiete, Gitter, Tage, Zeitblöcke)
//   <Gebiet>/<Tag>_<Lauf>/zellen.bin.gz   Uint32-Liste der Wasserzellen (Index j*ni+i, j von Süd nach Nord)
//   <Gebiet>/<Tag>_<Lauf>/<Zeit>.bin.gz   Int8-Block: Zeitschritt, Komponente (u Ost, v Nord), Zelle
// Geladen wird nur, was man ansieht: sichtbare Gebiete, Block der gewählten Zeit.
//
// Datenquelle: BSH, CC BY 4.0, verdichtet. Karte: © OpenStreetMap-Mitwirkende.

/* global L */
(function () {
  'use strict';

  const BASIS = 'stroemung/';
  const SCHRITT_MS = 15 * 60 * 1000;
  const MS_ZU_KN = 1.9438445;
  const ABSPIEL_FAKTOR = 3600; // 1 s Abspielen = 1 h Vorhersage
  const PFEIL_RASTER_PX = 46;
  const MAX_BLOCK_BYTES = 30 * 1024 * 1024; // Obergrenze für entpackte Blöcke im Arbeitsspeicher
  const ALT_NACH_MS = 18 * 3600 * 1000; // Datenstand älter -> Hinweis
  const STROEMUNG_CACHE = 'gezeiten-stroemung-v1'; // gleicher Name wie in sw.js
  const STORAGE_KEY_ANSICHT = 'gezeiten:stroemung:ansicht';
  const STORAGE_KEY_PUNKT = 'gezeiten:stroemung:punkt';
  // Startansicht: ganze Elbe von der Außenelbe bis Hamburg (wird an die Bildschirmgröße angepasst).
  const GESAMT_GRENZEN = [
    [53.52, 8.32],
    [54.02, 9.9],
  ];

  // Farbverlauf nach Geschwindigkeit (kn), wie in der Epp Web App.
  const FARBVERLAUF = [
    { kn: 0, farbe: [69, 117, 180] },
    { kn: 1, farbe: [145, 191, 219] },
    { kn: 2, farbe: [254, 224, 144] },
    { kn: 3, farbe: [252, 141, 89] },
    { kn: 4, farbe: [215, 48, 39] },
  ];
  const KN_MAX = 4;
  const FARB_STUFEN = 256;
  const FLAECHEN_DECKKRAFT = 0.6; // die Karte darunter soll gut lesbar bleiben
  // Unterhalb dieser Geschwindigkeit blendet die Farbe weich aus: Stillstand und trockengefallene
  // Flächen (Watt, Vorland) bleiben frei, statt als „0 kn“ blau über dem Land zu liegen.
  const AUSBLENDEN_UNTER_KN = 0.4;

  // Richtung „stromauf“ je Gebiet (Grad, rechtweisend). Dient nur dazu, die örtliche
  // Hauptstromrichtung in Flut (stromauf) und Ebbe (stromab) einzuteilen.
  const FLUT_RICHTUNG = { AusAlt: 118, CuxBru: 85, BruPag: 132, PagHam: 124 };

  const ORTE = [
    { name: 'Ganze Elbe', grenzen: GESAMT_GRENZEN },
    { name: 'Außenelbe', mitte: [53.96, 8.52], zoom: 12 },
    { name: 'Cuxhaven', mitte: [53.885, 8.72], zoom: 13 },
    { name: 'Brunsbüttel', mitte: [53.885, 9.14], zoom: 13 },
    { name: 'Glückstadt', mitte: [53.785, 9.4], zoom: 13 },
    { name: 'Stadersand', mitte: [53.63, 9.53], zoom: 13 },
    { name: 'Hamburg (Finkenwerder)', mitte: [53.545, 9.84], zoom: 13 },
  ];

  // Pegel mit Wasserstandskurve entlang der Elbe (Namen wie in der BSH-Wasserstandsvorhersage),
  // für die kleine Tidekurve über dem Zeitregler. Gewählt wird der Pegel nächst der Kartenmitte.
  const TIDE_PEGEL = [
    { label: 'Scharhörnriff, Bake A', kurz: 'Scharhörnriff', lon: 8.315 },
    { label: 'Cuxhaven, Steubenhöft, Elbe', kurz: 'Cuxhaven', lon: 8.718 },
    { label: 'Brunsbüttel, Elbe, Ost', kurz: 'Brunsbüttel', lon: 9.149 },
    { label: 'Glückstadt, Elbe', kurz: 'Glückstadt', lon: 9.409 },
    { label: 'Stadersand, Schwinge', kurz: 'Stadersand', lon: 9.527 },
    { label: 'Schulau, Elbe', kurz: 'Schulau', lon: 9.703 },
    { label: 'Hamburg, St. Pauli, Elbe', kurz: 'Hamburg St. Pauli', lon: 9.97 },
  ];

  const el = {};
  let karte = null;
  // ---------- Kartengrund: Straßenkarte (OpenStreetMap) oder Seekarte (BSH) ----------
  // Die BSH-Seekartendaten kommen als Kartendienst (WMS) in vier Maßstabsstufen
  // (2 Übersicht … 5 Hafen). Je Dienst und Stufe: [Vorsilbe, Ebenen]. Die Ebene mit den
  // Blattrahmen (Navigational_System_of_Marks) ist weggelassen. Stand der Liste: 12/2026.
  const SEEKARTE_DIENST = 'https://gdi.bsh.de/mapservice_gs/NAUTHIS_';
  const SEEKARTE_EBENEN = {"SkinOfTheEarth":{"2":["General_",["Depth_area","Land_area"]],"3":["Coastal_",["Dredged_area","Depth_area","Land_area","Floating_Dock"]],"4":["Approach_",["Dredged_area","Depth_area","Land_area","Hulkes_and_Pontoons","Floating_Dock"]],"5":["Harbour_",["Dredged_area","Depth_area","Land_area","Hulkes_and_Pontoons","Floating_Dock"]]},"Hydrography":{"2":["General_",["Tides_Currents","Depths","Nature_of_the_Seabed","Offshore_Installations","Tracks_Routes","Areas_Limits"]],"3":["Coastel_",["Tides_Currents","Depths","Nature_of_the_Seabed","Fishing_Facility_Marine_Farm_Areas","Offshore_Installations","Tracks_Routes","Areas_Limits"]],"4":["Approach_",["Tides_Currents","Depths","Nature_of_the_Seabed","Fishing_Facility_Marine_Farm_Areas","Offshore_Installations","Tracks_Routes","Areas_Limits"]],"5":["Harbour_",["Tides_Currents","Depths","Nature_of_the_Seabed","Fishing_Facility_Marine_Farm_Point","Fishing_Facility_Marine_Farm_Areas","Offshore_Installations","Tracks_Routes","Areas_Limits"]]},"Topography":{"2":["General_",["Positions_Compass","Natural_Features","Cultural_Features","Landmarks","Ports"]],"3":["Coastel_",["Positions_Compass","Natural_Features","Cultural_Features","Landmarks","Ports"]],"4":["Approach_",["Positions_Compass","Natural_Features","Cultural_Features","Landmarks","Ports"]],"5":["Harbour_",["Positions_Compass","Natural_Features","Cultural_Features","Landmarks","Ports"]]},"AidsAndServices":{"2":["General_",["Lights","All_Other_Beacons","Lateral_Buoys","Cardinal_Buoys","All_Other_Buoys","Fog_Signals_Daymarks","Radio_Radar_Equipment","Services","Signal_Stations","Facility_Point_Feature","Facility_Area_Feature","Facility_Area_Feature_Label","Pilot_Office_Point","Pilot_Office_Area"]],"3":["Coastal_",["Lights","Lateral_Beacons","Cardinal_Beacons","All_Other_Beacons","Lateral_Buoys","Cardinal_Buoys","All_Other_Buoys","Mooring_Warping_Facility","Fog_Signals_Daymarks","Radio_Radar_Equipment","Services","Signal_Stations","Facility_Point_Feature","Facility_Area_Feature","Facility_Area_Feature_Label","Pilot_Office_Point","Pilot_Office_Area"]],"4":["Approach_",["Lights","Lateral_Beacons","Cardinal_Beacons","All_Other_Beacons","Lateral_Buoys","Cardinal_Buoys","All_Other_Buoys","Mooring_Warping_Facility","Fog_Signals_Daymarks","Radio_Radar_Equipment","Services","Signal_Stations","Facility_Point_Feature","Facility_Area_Feature","Facility_Area_Feature_Label","Pilot_Office_Point","Pilot_Office_Area"]],"5":["Harbour_",["Lights","Lateral_Beacons","Cardinal_Beacons","All_Other_Beacons","Lateral_Buoys","Cardinal_Buoys","All_Other_Buoys","Mooring_Warping_Facility","Fog_Signals_Daymarks","Radio_Radar_Equipment","Services","Signal_Stations","Facility_Point_Feature","Facility_Area_Feature","Facility_Area_Feature_Label","Pilot_Office_Point","Pilot_Office_Area"]]},"RocksWrecksObstructions":{"2":["General_",["Rocks","Wrecks_Depth_known","Wrecks_Depth_unknown","Dangerous_Wrecks_Depth_known","Wrecks_other","Foul_Ground","Obstruction"]],"3":["Coastal_",["Rocks","Wrecks_Depth_known","Wrecks_Depth_unknown","Dangerous_Wrecks_Depth_known","Wrecks_other","Foul_Ground","Obstruction","Wreck_and_Obstruction_Area"]],"4":["Approach_",["Rocks","Wrecks_Depth_known","Dangerous_Wrecks_Depth_known","Dangerous_Wrecks_Depth_unknown","Wrecks_other","Foul_Ground","Obstruction","Wreck_and_Obstruction_Area"]],"5":["Harbour_",["Rocks","Wrecks_Depth_known","Dangerous_Wrecks_Depth_known","Wrecks_other","Foul_Ground","Obstruction","Wreck_and_Obstruction_Area"]]}};
  const SEEKARTE_GRUND = ['SkinOfTheEarth', 'Hydrography', 'Topography']; // unter der Strömung
  const SEEKARTE_ZEICHEN = ['RocksWrecksObstructions', 'AidsAndServices']; // über der Strömungsfarbe
  const STORAGE_KEY_GRUND = 'gezeiten:stroemung:grund';
  let kartengrund = 'strasse';
  let strassenEbene = null;
  let seeEbenen = null; // { Dienstname: Leaflet-Ebene }
  let seeStufe = 0;

  function seekartenStufe(zoom) {
    if (zoom < 9.5) return 2;
    if (zoom < 11.5) return 3;
    if (zoom < 13) return 4;
    return 5;
  }

  // Ebenennamen eines Dienstes für eine Stufe. Flächen (Land/Wasser) werden von grob nach fein
  // gestapelt, damit dort, wo ein feines Kartenblatt fehlt, das gröbere durchscheint.
  function seekartenEbenen(dienst, stufe) {
    const tabelle = SEEKARTE_EBENEN[dienst];
    const namen = (st) => (tabelle[st] ? tabelle[st][1].map((n) => tabelle[st][0] + n) : []);
    if (dienst !== 'SkinOfTheEarth') return namen(stufe).join(',');
    const alle = [];
    // mindestens bis Stufe 4: die groben Blätter enden an der Unterelbe hinter Glückstadt
    for (let st = 2; st <= Math.max(stufe, 4); st++) alle.push(...namen(st));
    return alle.join(',');
  }

  function aktualisiereSeekartenStufe() {
    if (!seeEbenen) return;
    const stufe = seekartenStufe(karte.getZoom());
    if (stufe === seeStufe) return;
    seeStufe = stufe;
    for (const [dienst, ebene] of Object.entries(seeEbenen)) ebene.setParams({ layers: seekartenEbenen(dienst, stufe) });
  }

  function baueSeekarte() {
    const scharf = L.Browser.retina;
    seeStufe = seekartenStufe(karte.getZoom());
    seeEbenen = {};
    for (const dienst of [...SEEKARTE_GRUND, ...SEEKARTE_ZEICHEN]) {
      const zeichen = SEEKARTE_ZEICHEN.includes(dienst);
      const optionen = {
        layers: seekartenEbenen(dienst, seeStufe),
        format: 'image/png',
        transparent: true,
        version: '1.3.0',
        tileSize: 512,
        detectRetina: true,
        maxZoom: 19,
        crossOrigin: 'anonymous',
        pane: zeichen ? 'seezeichen' : 'tilePane',
        className: zeichen ? 'seezeichen' : 'seekarte',
        attribution: zeichen
          ? ''
          : 'Seekarte: © <a href="https://www.bsh.de" target="_blank" rel="noopener">BSH</a> (GeoNutzV) · nicht zur Navigation',
      };
      // Auf scharfen Bildschirmen doppelt so viele Bildpunkte anfordern, Zeichen und Schrift gleich groß lassen
      if (scharf) optionen.format_options = 'dpi:180';
      seeEbenen[dienst] = L.tileLayer.wms(SEEKARTE_DIENST + dienst + '/ows', optionen);
    }
  }

  function setzeKartengrund(art, merken) {
    kartengrund = art === 'see' ? 'see' : 'strasse';
    if (kartengrund === 'see') {
      if (!seeEbenen) baueSeekarte();
      seeStufe = 0;
      aktualisiereSeekartenStufe();
      strassenEbene.remove();
      for (const ebene of Object.values(seeEbenen)) ebene.addTo(karte);
    } else {
      if (seeEbenen) for (const ebene of Object.values(seeEbenen)) ebene.remove();
      strassenEbene.addTo(karte);
    }
    el.karte.dataset.grund = kartengrund;
    el.grund.textContent = kartengrund === 'see' ? 'Straßenkarte' : 'Seekarte';
    el.grund.setAttribute('aria-label', 'Kartengrund wechseln zu ' + el.grund.textContent);
    if (merken) {
      try {
        localStorage.setItem(STORAGE_KEY_GRUND, kartengrund);
      } catch {
        /* Speichern ist nicht entscheidend */
      }
    }
  }

  let leinwand = null;
  let flaeche = null; // Zwischenbild: alle Gebiete deckend, wird als Ganzes halbtransparent aufgelegt
  let index = null;
  let gebiete = []; // nach Priorität absteigend (stromauf zuerst)
  let zeitVon = 0;
  let zeitBis = 0;
  let zeit = 0; // gewählter Zeitpunkt (UTC-ms), beim Abspielen auch zwischen den Schritten
  let spielt = false;
  let letzterTakt = 0;
  let zeichnenGeplant = false;
  let sichtbar = false;
  let punkt = null; // { lat, lng }
  let punktAnfrage = 0;
  let gemerkteMitte = null;
  let wirdAngepasst = false;
  let blockZaehler = 0;
  const geladeneBloecke = new Set();
  const farbTabelle = new Uint32Array(FARB_STUFEN);

  // ---------- Hilfen ----------

  function farbeFuerKn(kn) {
    const x = Math.max(0, Math.min(KN_MAX, kn));
    for (let k = 1; k < FARBVERLAUF.length; k++) {
      const a = FARBVERLAUF[k - 1];
      const b = FARBVERLAUF[k];
      if (x <= b.kn) {
        const t = (x - a.kn) / (b.kn - a.kn);
        return a.farbe.map((c, n) => Math.round(c + (b.farbe[n] - c) * t));
      }
    }
    return FARBVERLAUF[FARBVERLAUF.length - 1].farbe;
  }

  function baueFarbTabelle() {
    // ImageData liegt als RGBA im Speicher; als Uint32 (little endian) ist das ABGR.
    for (let s = 0; s < FARB_STUFEN; s++) {
      const [r, g, b] = farbeFuerKn((s / (FARB_STUFEN - 1)) * KN_MAX);
      const kn = (s / (FARB_STUFEN - 1)) * KN_MAX;
      const alpha = Math.round(255 * Math.min(1, kn / AUSBLENDEN_UNTER_KN));
      farbTabelle[s] = ((alpha << 24) | (b << 16) | (g << 8) | r) >>> 0;
    }
  }

  const zeitFormat = new Intl.DateTimeFormat('de-DE', {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Berlin',
  });
  const uhrFormat = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });

  // „Di 22.12. 14:30“
  function formatiereZeit(ms) {
    const teile = Object.fromEntries(zeitFormat.formatToParts(new Date(ms)).map((t) => [t.type, t.value]));
    return `${teile.weekday.replace('.', '')} ${teile.day}.${teile.month}. ${teile.hour}:${teile.minute}`;
  }

  function formatiereKn(kn) {
    return kn.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  }

  function himmelsrichtung(grad) {
    const namen = ['N', 'NNO', 'NO', 'ONO', 'O', 'OSO', 'SO', 'SSO', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    return namen[Math.round(grad / 22.5) % 16];
  }

  function zeigeMeldung(text) {
    el.meldung.hidden = !text;
    el.meldung.textContent = text || '';
  }

  // ---------- Laden ----------

  async function ladeBinaer(pfad) {
    const antwort = await fetch(BASIS + pfad);
    if (!antwort.ok) throw new Error(`HTTP ${antwort.status} für ${pfad}`);
    const puffer = await antwort.arrayBuffer();
    const kopf = new Uint8Array(puffer, 0, 2);
    // Manche Server entpacken .gz schon selbst (Content-Encoding) – dann fehlt die gzip-Kennung.
    if (kopf[0] !== 0x1f || kopf[1] !== 0x8b) return puffer;
    const strom = new Blob([puffer]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(strom).arrayBuffer();
  }

  function bereiteIndexVor(roh) {
    index = roh;
    gebiete = roh.gebiete.map((g) => {
      const gi = g.gitter;
      const gebiet = {
        id: g.id,
        titel: g.titel,
        gitter: gi,
        // Außenkanten der Zellflächen
        sued: gi.lat0 - gi.dlat / 2,
        nord: gi.lat0 + (gi.nj - 0.5) * gi.dlat,
        west: gi.lon0 - gi.dlon / 2,
        ost: gi.lon0 + (gi.ni - 0.5) * gi.dlon,
        schritte: new Map(), // UTC-ms -> { tag, block, s }
        bild: null,
        bildKontext: null,
        bildDaten: null,
        bildSchluessel: '',
      };
      gebiet.tage = g.tage.map((t) => {
        const tag = { ...t, zellen: null, pixel: null, zellenLaedt: null, zellenPfad: t.zellen };
        tag.bloecke = t.bloecke.map((b) => {
          const block = { datei: b.datei, vonMs: Date.parse(b.von), schritte: b.schritte, daten: null, laedt: null, benutzt: 0 };
          for (let s = 0; s < b.schritte; s++) gebiet.schritte.set(block.vonMs + s * SCHRITT_MS, { tag, block, s });
          return block;
        });
        return tag;
      });
      return gebiet;
    });
    gebiete.reverse(); // im Index stromab -> stromauf; Zugriff in umgekehrter Reihenfolge
    zeitVon = Date.parse(roh.von);
    zeitBis = Date.parse(roh.bis);
  }

  function ladeZellen(gebiet, tag) {
    if (tag.zellen) return Promise.resolve(tag);
    if (!tag.zellenLaedt) {
      tag.zellenLaedt = ladeBinaer(tag.zellenPfad)
        .then((puffer) => {
          const zellen = new Uint32Array(puffer);
          const { ni, nj } = gebiet.gitter;
          const pixel = new Uint32Array(zellen.length);
          // Bildzeile 0 ist Norden, das Gitter zählt von Süden.
          for (let k = 0; k < zellen.length; k++) {
            const p = zellen[k];
            pixel[k] = (nj - 1 - Math.floor(p / ni)) * ni + (p % ni);
          }
          tag.zellen = zellen;
          tag.pixel = pixel;
          return tag;
        })
        .catch((e) => {
          tag.zellenLaedt = null;
          throw e;
        });
    }
    return tag.zellenLaedt;
  }

  function raeumeBloeckeAuf() {
    let bytes = 0;
    for (const b of geladeneBloecke) bytes += b.daten.byteLength;
    if (bytes <= MAX_BLOCK_BYTES) return;
    const alt = [...geladeneBloecke].sort((a, b) => a.benutzt - b.benutzt);
    for (const b of alt) {
      if (bytes <= MAX_BLOCK_BYTES * 0.7) break;
      bytes -= b.daten.byteLength;
      b.daten = null;
      geladeneBloecke.delete(b);
    }
  }

  function ladeBlock(gebiet, tag, block) {
    if (block.daten) return Promise.resolve(block);
    if (!block.laedt) {
      block.laedt = Promise.all([ladeZellen(gebiet, tag), ladeBinaer(block.datei)])
        .then(([, puffer]) => {
          block.daten = new Int8Array(puffer);
          block.benutzt = ++blockZaehler;
          block.laedt = null;
          geladeneBloecke.add(block);
          raeumeBloeckeAuf();
          return block;
        })
        .catch((e) => {
          block.laedt = null;
          throw e;
        });
    }
    return block.laedt;
  }

  // Liefert den Zeitschritt, falls schon geladen; sonst null und stößt das Laden an.
  function holeSchritt(gebiet, schrittMs) {
    const ort = gebiet.schritte.get(schrittMs);
    if (!ort) return undefined; // für diese Zeit gibt es keine Daten
    if (ort.block.daten && ort.tag.zellen) {
      ort.block.benutzt = ++blockZaehler;
      return ort;
    }
    ladeBlock(gebiet, ort.tag, ort.block).then(planeZeichnen, (e) => {
      console.warn('Strömungsblock nicht ladbar:', e);
      zeigeMeldung(navigator.onLine ? 'Strömungsdaten konnten nicht geladen werden.' : 'Keine Internetverbindung.');
    });
    return null;
  }

  function ladeSchritt(gebiet, schrittMs) {
    const ort = gebiet.schritte.get(schrittMs);
    if (!ort) return Promise.resolve(null);
    return ladeBlock(gebiet, ort.tag, ort.block).then(() => ort);
  }

  // ---------- Werte ----------

  // Zerlegt den gewählten Zeitpunkt in die beiden Nachbarschritte und das Gewicht dazwischen.
  function zeitZerlegung(ms) {
    const basis = zeitVon; // erster Schritt; alle Schritte liegen im 15-min-Raster dazu
    const lage = Math.max(0, Math.min((zeitBis - basis) / SCHRITT_MS, (ms - basis) / SCHRITT_MS));
    const unten = Math.floor(lage);
    const gewicht = lage - unten;
    return { t0: basis + unten * SCHRITT_MS, t1: basis + (unten + 1) * SCHRITT_MS, gewicht };
  }

  function zellIndex(zellen, p) {
    let lo = 0;
    let hi = zellen.length - 1;
    while (lo <= hi) {
      const mitte = (lo + hi) >> 1;
      if (zellen[mitte] === p) return mitte;
      if (zellen[mitte] < p) lo = mitte + 1;
      else hi = mitte - 1;
    }
    return -1;
  }

  // Wert einer Zelle (m/s) aus einem geladenen Schritt; null bei Fehlwert.
  function wertAusSchritt(ort, k) {
    const n = ort.tag.zellen.length;
    const u = ort.block.daten[ort.s * 2 * n + k];
    if (u === index.fehlwert) return null;
    const v = ort.block.daten[(ort.s * 2 + 1) * n + k];
    return { u: u * index.skala, v: v * index.skala };
  }

  function gebietUndZelle(lat, lng, schrittMs) {
    for (const gebiet of gebiete) {
      if (lat < gebiet.sued || lat > gebiet.nord || lng < gebiet.west || lng > gebiet.ost) continue;
      const ort = gebiet.schritte.get(schrittMs);
      if (!ort) continue;
      const gi = gebiet.gitter;
      const i = Math.round((lng - gi.lon0) / gi.dlon);
      const j = Math.round((lat - gi.lat0) / gi.dlat);
      if (i < 0 || j < 0 || i >= gi.ni || j >= gi.nj) continue;
      return { gebiet, p: j * gi.ni + i };
    }
    return null;
  }

  // Strömung (m/s) an einem Ort zum gewählten Zeitpunkt, zeitlich interpoliert.
  // null: kein Wasser/keine Daten; undefined: Daten werden noch geladen.
  function stroemungAn(lat, lng, zerlegung) {
    for (const gebiet of gebiete) {
      if (lat < gebiet.sued || lat > gebiet.nord || lng < gebiet.west || lng > gebiet.ost) continue;
      const gi = gebiet.gitter;
      const i = Math.round((lng - gi.lon0) / gi.dlon);
      const j = Math.round((lat - gi.lat0) / gi.dlat);
      if (i < 0 || j < 0 || i >= gi.ni || j >= gi.nj) continue;
      const a = holeSchritt(gebiet, zerlegung.t0);
      if (a === undefined) continue;
      if (a === null) return undefined;
      const p = j * gi.ni + i;
      const k = zellIndex(a.tag.zellen, p);
      if (k < 0) continue; // Land oder an ein anderes Gebiet abgegeben
      const wa = wertAusSchritt(a, k);
      if (!wa) return null;
      if (zerlegung.gewicht === 0) return wa;
      const b = holeSchritt(gebiet, zerlegung.t1);
      if (!b) return wa;
      const kb = b.tag === a.tag ? k : zellIndex(b.tag.zellen, p);
      const wb = kb >= 0 ? wertAusSchritt(b, kb) : null;
      if (!wb) return wa;
      const g = zerlegung.gewicht;
      return { u: wa.u + (wb.u - wa.u) * g, v: wa.v + (wb.v - wa.v) * g };
    }
    return null;
  }

  // ---------- Zeichnen ----------

  function istSichtbar(gebiet, grenzen) {
    return (
      gebiet.nord >= grenzen.getSouth() &&
      gebiet.sued <= grenzen.getNorth() &&
      gebiet.ost >= grenzen.getWest() &&
      gebiet.west <= grenzen.getEast()
    );
  }

  // Farbbild eines Gebiets (1 Pixel je Zelle) für den gewählten Zeitpunkt.
  function aktualisiereBild(gebiet, zerlegung) {
    const a = holeSchritt(gebiet, zerlegung.t0);
    if (!a) return false;
    let b = zerlegung.gewicht > 0 ? holeSchritt(gebiet, zerlegung.t1) : null;
    if (b && b.tag !== a.tag) b = null; // andere Zellenliste (Tageswechsel): nicht mischen
    const g = b ? zerlegung.gewicht : 0;
    const schluessel = `${zerlegung.t0}|${g.toFixed(3)}|${a.tag.zellenPfad}`;
    if (gebiet.bildSchluessel === schluessel) return true;

    const { ni, nj } = gebiet.gitter;
    if (!gebiet.bild) {
      gebiet.bild = document.createElement('canvas');
      gebiet.bild.width = ni;
      gebiet.bild.height = nj;
      gebiet.bildKontext = gebiet.bild.getContext('2d');
      gebiet.bildDaten = gebiet.bildKontext.createImageData(ni, nj);
    }
    const pixel = new Uint32Array(gebiet.bildDaten.data.buffer);
    pixel.fill(0);
    const n = a.tag.zellen.length;
    const da = a.block.daten;
    const ua = a.s * 2 * n;
    const va = ua + n;
    const db = b ? b.block.daten : null;
    const ub = b ? b.s * 2 * n : 0;
    const vb = ub + n;
    const fehl = index.fehlwert;
    const faktor = (index.skala * MS_ZU_KN * (FARB_STUFEN - 1)) / KN_MAX;
    const ziel = a.tag.pixel;
    for (let k = 0; k < n; k++) {
      let u = da[ua + k];
      if (u === fehl) continue;
      let v = da[va + k];
      if (db && db[ub + k] !== fehl) {
        u += (db[ub + k] - u) * g;
        v += (db[vb + k] - v) * g;
      }
      const stufe = Math.min(FARB_STUFEN - 1, Math.round(Math.sqrt(u * u + v * v) * faktor));
      pixel[ziel[k]] = farbTabelle[stufe];
    }
    gebiet.bildKontext.putImageData(gebiet.bildDaten, 0, 0);
    gebiet.bildSchluessel = schluessel;
    return true;
  }

  // Bild in Streifen auf die Karte legen: Längen sind in der Kartenprojektion gleichmäßig,
  // Breiten nicht ganz – je Streifen wird die Lage neu berechnet.
  function zeichneGebiet(ctx, gebiet) {
    const { ni, nj, dlat } = gebiet.gitter;
    const x0 = karte.latLngToContainerPoint([gebiet.nord, gebiet.west]).x;
    const x1 = karte.latLngToContainerPoint([gebiet.nord, gebiet.ost]).x;
    const STREIFEN = 12;
    let yOben = karte.latLngToContainerPoint([gebiet.nord, gebiet.west]).y;
    for (let zeile = 0; zeile < nj; zeile += STREIFEN) {
      const zeilen = Math.min(STREIFEN, nj - zeile);
      const yUnten = karte.latLngToContainerPoint([gebiet.nord - (zeile + zeilen) * dlat, gebiet.west]).y;
      ctx.drawImage(gebiet.bild, 0, zeile, ni, zeilen, x0, yOben, x1 - x0, yUnten - yOben);
      yOben = yUnten;
    }
  }

  function zeichnePfeil(ctx, x, y, u, v) {
    const kn = Math.hypot(u, v) * MS_ZU_KN;
    if (kn < 0.1) return; // Stillstand: kein Pfeil
    const laenge = Math.min(36, 9 + kn * 9);
    const winkel = Math.atan2(-v, u); // Bildschirm: y nach unten
    const dx = Math.cos(winkel);
    const dy = Math.sin(winkel);
    const sx = x - (dx * laenge) / 2;
    const sy = y - (dy * laenge) / 2;
    const ex = x + (dx * laenge) / 2;
    const ey = y + (dy * laenge) / 2;
    const kopf = Math.min(7, laenge * 0.4);
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.moveTo(ex - kopf * Math.cos(winkel - 0.5), ey - kopf * Math.sin(winkel - 0.5));
    ctx.lineTo(ex, ey);
    ctx.lineTo(ex - kopf * Math.cos(winkel + 0.5), ey - kopf * Math.sin(winkel + 0.5));
  }

  function zeichnePfeile(ctx, zerlegung, breite, hoehe) {
    // Raster in Welt-Pixeln verankert, damit die Pfeile beim Verschieben an ihrem Ort bleiben.
    const zoom = karte.getZoom();
    const ursprung = karte.project(karte.containerPointToLatLng([0, 0]), zoom);
    const startX = Math.ceil(ursprung.x / PFEIL_RASTER_PX) * PFEIL_RASTER_PX;
    const startY = Math.ceil(ursprung.y / PFEIL_RASTER_PX) * PFEIL_RASTER_PX;
    ctx.beginPath();
    for (let wy = startY; wy - ursprung.y < hoehe; wy += PFEIL_RASTER_PX) {
      for (let wx = startX; wx - ursprung.x < breite; wx += PFEIL_RASTER_PX) {
        const ll = karte.unproject([wx, wy], zoom);
        const w = stroemungAn(ll.lat, ll.lng, zerlegung);
        if (w) zeichnePfeil(ctx, wx - ursprung.x, wy - ursprung.y, w.u, w.v);
      }
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = 3.6;
    ctx.stroke();
    ctx.strokeStyle = '#0d2233';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  function zeichneFadenkreuz(ctx) {
    if (!punkt) return;
    const p = karte.latLngToContainerPoint(punkt);
    for (const [farbe, dicke] of [['rgba(255,255,255,0.9)', 4.5], ['#b5179e', 2]]) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 9, 0, Math.PI * 2);
      ctx.moveTo(p.x - 17, p.y);
      ctx.lineTo(p.x - 4, p.y);
      ctx.moveTo(p.x + 4, p.y);
      ctx.lineTo(p.x + 17, p.y);
      ctx.moveTo(p.x, p.y - 17);
      ctx.lineTo(p.x, p.y - 4);
      ctx.moveTo(p.x, p.y + 4);
      ctx.lineTo(p.x, p.y + 17);
      ctx.strokeStyle = farbe;
      ctx.lineWidth = dicke;
      ctx.stroke();
    }
  }

  function zeichne() {
    zeichnenGeplant = false;
    if (!karte || !sichtbar) return;
    const groesse = karte.getSize();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    if (leinwand.width !== Math.round(groesse.x * dpr) || leinwand.height !== Math.round(groesse.y * dpr)) {
      leinwand.width = Math.round(groesse.x * dpr);
      leinwand.height = Math.round(groesse.y * dpr);
      leinwand.style.width = `${groesse.x}px`;
      leinwand.style.height = `${groesse.y}px`;
    }
    // Die Leinwand liegt in einer Kartenebene (zwischen Kartengrund und Seezeichen) und wandert
    // beim Verschieben mit – vor jedem Zeichnen wieder auf die linke obere Ecke setzen.
    L.DomUtil.setPosition(leinwand, karte.containerPointToLayerPoint([0, 0]));
    const ctx = leinwand.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, groesse.x, groesse.y);
    if (index && gebiete.length > 0) {
      const zerlegung = zeitZerlegung(zeit);
      const grenzen = karte.getBounds();
      // Erst alle Gebiete deckend in ein Zwischenbild, dann dieses mit einheitlicher Deckkraft
      // auflegen – so fallen die schmalen Überlappungen an den Gebietsgrenzen nicht auf.
      if (!flaeche) flaeche = document.createElement('canvas');
      if (flaeche.width !== leinwand.width || flaeche.height !== leinwand.height) {
        flaeche.width = leinwand.width;
        flaeche.height = leinwand.height;
      }
      const fctx = flaeche.getContext('2d');
      fctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      fctx.clearRect(0, 0, groesse.x, groesse.y);
      fctx.imageSmoothingEnabled = false;
      for (let k = gebiete.length - 1; k >= 0; k--) {
        const gebiet = gebiete[k];
        if (istSichtbar(gebiet, grenzen) && aktualisiereBild(gebiet, zerlegung)) zeichneGebiet(fctx, gebiet);
      }
      ctx.globalAlpha = FLAECHEN_DECKKRAFT;
      ctx.drawImage(flaeche, 0, 0, groesse.x, groesse.y);
      ctx.globalAlpha = 1;
      zeichnePfeile(ctx, zerlegung, groesse.x, groesse.y);
    }
    zeichneFadenkreuz(ctx);
    aktualisierePunktWert();
  }

  function planeZeichnen() {
    if (zeichnenGeplant) return;
    zeichnenGeplant = true;
    requestAnimationFrame(zeichne);
  }

  // ---------- Zeitsteuerung ----------

  function aktualisiereZeitAnzeige() {
    if (!index || !zeitVon) return;
    el.zeit.textContent = formatiereZeit(zeit);
    el.regler.value = String(Math.round((zeit - zeitVon) / SCHRITT_MS));
  }

  // Ohne Daten sind Regler und Knöpfe gesperrt (Ortssprung bleibt möglich).
  function setzeBedienbar(an) {
    for (const knopf of [el.regler, el.zurueck, el.spiel, el.vor, el.jetzt]) knopf.disabled = !an;
    if (!an) el.zeit.textContent = '—';
  }

  function hatDaten() {
    return Boolean(index) && gebiete.length > 0;
  }

  function setzeZeit(ms, { ausRegler = false } = {}) {
    if (!hatDaten()) return;
    zeit = Math.max(zeitVon, Math.min(zeitBis, ms));
    el.zeit.textContent = formatiereZeit(zeit);
    if (!ausRegler) el.regler.value = String(Math.round((zeit - zeitVon) / SCHRITT_MS));
    aktualisiereTidekurve();
    planeZeichnen();
    planePunktReihe();
  }

  function stoppeAbspielen() {
    if (!spielt) return;
    spielt = false;
    el.spiel.textContent = '▶';
    el.spiel.setAttribute('aria-label', 'Abspielen');
    planePunktReihe();
  }

  // Sind für alle sichtbaren Gebiete die Daten des nächsten Schritts da? Sonst wartet das Abspielen.
  function naechsterSchrittBereit(ms) {
    const { t1 } = zeitZerlegung(ms);
    const grenzen = karte.getBounds();
    let bereit = true;
    for (const gebiet of gebiete) {
      if (istSichtbar(gebiet, grenzen) && holeSchritt(gebiet, t1) === null) bereit = false;
    }
    return bereit;
  }

  function takt(jetzt) {
    if (!spielt) return;
    const vergangen = Math.min(100, jetzt - letzterTakt);
    letzterTakt = jetzt;
    const neu = zeit + vergangen * ABSPIEL_FAKTOR;
    if (neu >= zeitBis) {
      setzeZeitBeimAbspielen(zeitBis);
      stoppeAbspielen();
      return;
    }
    if (naechsterSchrittBereit(neu)) setzeZeitBeimAbspielen(neu);
    requestAnimationFrame(takt);
  }

  function setzeZeitBeimAbspielen(ms) {
    zeit = ms;
    aktualisiereZeitAnzeige();
    aktualisiereTidekurve();
    zeichne();
  }

  function starteAbspielen() {
    if (!hatDaten() || spielt) return;
    if (zeit >= zeitBis) zeit = zeitVon;
    spielt = true;
    el.spiel.textContent = '❚❚';
    el.spiel.setAttribute('aria-label', 'Pause');
    letzterTakt = performance.now();
    requestAnimationFrame(takt);
  }

  function aufSchritt(ms) {
    return zeitVon + Math.round((ms - zeitVon) / SCHRITT_MS) * SCHRITT_MS;
  }

  function springeAufJetzt() {
    if (!hatDaten()) return;
    stoppeAbspielen();
    const jetzt = Date.now();
    if (jetzt > zeitBis) zeigeMeldung('Die Vorhersage ist abgelaufen – es gibt noch keine neueren Daten.');
    setzeZeit(jetzt);
  }

  // ---------- Punktabfrage ----------

  function aktualisierePunktWert() {
    if (!punkt || !index) return;
    const w = stroemungAn(punkt.lat, punkt.lng, zeitZerlegung(zeit));
    if (w === undefined) {
      el.punktWert.textContent = 'Lade …';
      return;
    }
    if (!w) {
      el.punktWert.textContent = 'Kein Wert an diesem Punkt';
      el.punktZusatz.textContent = 'Land, trockengefallen oder außerhalb der Daten';
      return;
    }
    const kn = Math.hypot(w.u, w.v) * MS_ZU_KN;
    const richtung = (Math.atan2(w.u, w.v) * 180) / Math.PI;
    const grad = Math.round((richtung + 360) % 360);
    el.punktWert.textContent =
      kn < 0.1 ? 'Stauwasser (unter 0,1 kn)' : `${formatiereKn(kn)} kn nach ${String(grad).padStart(3, '0')}° ${himmelsrichtung(grad)}`;
  }

  // Örtliche Hauptstromrichtung aus der Zeitreihe (größte Streuung), ausgerichtet nach „stromauf“.
  function hauptachse(reihe, gebietId) {
    let suu = 0;
    let svv = 0;
    let suv = 0;
    for (const r of reihe) {
      suu += r.u * r.u;
      svv += r.v * r.v;
      suv += r.u * r.v;
    }
    const winkel = 0.5 * Math.atan2(2 * suv, suu - svv);
    let ax = Math.cos(winkel);
    let ay = Math.sin(winkel);
    const flut = ((FLUT_RICHTUNG[gebietId] ?? 110) * Math.PI) / 180;
    if (ax * Math.sin(flut) + ay * Math.cos(flut) < 0) {
      ax = -ax;
      ay = -ay;
    }
    return { ax, ay };
  }

  // Lädt die Zeitreihe am Punkt (1 h zurück bis 13 h voraus) und bestimmt Flut/Ebbe und Kentern.
  async function berechnePunktReihe() {
    const anfrage = ++punktAnfrage;
    if (!punkt || !index) return;
    const jetztSchritt = aufSchritt(zeit);
    const treffer = gebietUndZelle(punkt.lat, punkt.lng, jetztSchritt);
    if (!treffer) {
      el.punktZusatz.textContent = '';
      return;
    }
    const { gebiet, p } = treffer;
    const von = Math.max(zeitVon, jetztSchritt - 4 * SCHRITT_MS);
    const bis = Math.min(zeitBis, jetztSchritt + 52 * SCHRITT_MS);
    const reihe = [];
    try {
      for (let t = von; t <= bis; t += SCHRITT_MS) {
        const ort = await ladeSchritt(gebiet, t);
        if (anfrage !== punktAnfrage) return; // inzwischen neue Anfrage
        if (!ort) continue;
        const k = zellIndex(ort.tag.zellen, p);
        const w = k >= 0 ? wertAusSchritt(ort, k) : null;
        if (w) reihe.push({ t, u: w.u, v: w.v });
      }
    } catch (e) {
      console.warn('Zeitreihe am Punkt nicht ladbar:', e);
      return;
    }
    if (anfrage !== punktAnfrage || reihe.length < 8) {
      if (anfrage === punktAnfrage) el.punktZusatz.textContent = '';
      return;
    }
    const { ax, ay } = hauptachse(reihe, gebiet.id);
    const laengs = (r) => r.u * ax + r.v * ay;
    // Wert zum gewählten Zeitpunkt (interpoliert) als Start
    const w = stroemungAn(punkt.lat, punkt.lng, zeitZerlegung(zeit));
    if (!w) {
      el.punktZusatz.textContent = '';
      return;
    }
    const start = w.u * ax + w.v * ay;
    const name = start >= 0 ? 'Flutstrom' : 'Ebbstrom';
    let kentern = null;
    let vorher = { t: zeit, wert: start };
    for (const r of reihe) {
      if (r.t <= zeit) continue;
      const wert = laengs(r);
      if (Math.sign(wert) !== Math.sign(vorher.wert) && vorher.wert !== 0) {
        kentern = vorher.t + ((r.t - vorher.t) * vorher.wert) / (vorher.wert - wert);
        break;
      }
      vorher = { t: r.t, wert };
    }
    const teile = [name];
    if (kentern) teile.push(`kentert ca. ${uhrFormat.format(new Date(kentern))} Uhr`);
    else if (bis >= zeitBis) teile.push('Kentern nach Datenende');
    el.punktZusatz.textContent = teile.join(' · ');
  }

  let punktReiheTimer = 0;
  function planePunktReihe() {
    if (!punkt || spielt) return;
    clearTimeout(punktReiheTimer);
    punktReiheTimer = setTimeout(berechnePunktReihe, 150);
  }

  function setzePunkt(latlng) {
    if (latlng && !hatDaten()) return; // ohne Daten gibt es nichts abzufragen
    punkt = latlng ? { lat: latlng.lat, lng: latlng.lng } : null;
    el.punkt.hidden = !punkt;
    el.punktZusatz.textContent = '';
    try {
      if (punkt) localStorage.setItem(STORAGE_KEY_PUNKT, JSON.stringify(punkt));
      else localStorage.removeItem(STORAGE_KEY_PUNKT);
    } catch {
      // ignorieren
    }
    aktualisiereTidekurve();
    planeZeichnen();
    planePunktReihe();
  }

  // ---------- Tidekurve ----------

  // Wasserstandskurven lädt app.js (BSH-Wasserstandsvorhersage) in die Variable „stationen“.
  function wasserstandsKurve(label) {
    try {
      // eslint-disable-next-line no-undef
      return typeof stationen !== 'undefined' ? stationen.get(label)?.kurve || [] : [];
    } catch {
      return [];
    }
  }

  let tideSchluessel = '';
  function aktualisiereTidekurve() {
    if (!karte || !index || !zeitVon) return;
    const bezug = punkt ? punkt.lng : karte.getCenter().lng;
    const kandidaten = TIDE_PEGEL.map((p) => ({ ...p, kurve: wasserstandsKurve(p.label) }))
      .map((p) => ({ ...p, punkte: p.kurve.filter((k) => k.zeit.getTime() >= zeitVon && k.zeit.getTime() <= zeitBis) }))
      .filter((p) => p.punkte.length > 10)
      .sort((a, b) => Math.abs(a.lon - bezug) - Math.abs(b.lon - bezug));
    const pegel = kandidaten[0];
    el.tide.hidden = !pegel;
    if (!pegel) {
      tideSchluessel = '';
      return;
    }
    const schluessel = `${pegel.label}|${pegel.punkte.length}|${zeitVon}|${zeitBis}`;
    if (schluessel !== tideSchluessel) {
      tideSchluessel = schluessel;
      const werte = pegel.punkte.map((k) => k.wert);
      const min = Math.min(...werte);
      const max = Math.max(...werte);
      const x = (ms) => ((ms - zeitVon) / (zeitBis - zeitVon)) * 300;
      const y = (w) => 37 - ((w - min) / (max - min || 1)) * 34;
      const linie = pegel.punkte.map((k, n) => `${n ? 'L' : 'M'}${x(k.zeit.getTime()).toFixed(1)} ${y(k.wert).toFixed(1)}`).join(' ');
      const erster = x(pegel.punkte[0].zeit.getTime()).toFixed(1);
      const letzter = x(pegel.punkte[pegel.punkte.length - 1].zeit.getTime()).toFixed(1);
      el.tideLinie.setAttribute('d', linie);
      el.tideFlaeche.setAttribute('d', `${linie} L${letzter} 40 L${erster} 40 Z`);
      el.tideTitel.textContent = `Wasserstand ${pegel.kurz}`;
    }
    const mx = (((zeit - zeitVon) / (zeitBis - zeitVon)) * 300).toFixed(1);
    el.tideMarke.setAttribute('x1', mx);
    el.tideMarke.setAttribute('x2', mx);
  }

  // ---------- Datenstand ----------

  function aktualisiereStand() {
    if (!index) return;
    if (gebiete.length === 0) {
      el.stand.textContent = '';
      zeigeMeldung('Zurzeit sind keine Strömungsdaten vorhanden (BSH-Abruf fehlgeschlagen).');
      return;
    }
    const laeufe = gebiete.flatMap((g) => g.tage.map((t) => t.lauf)).sort();
    const neu = laeufe[laeufe.length - 1]; // JJJJMMTTHH (UTC)
    const laufMs = Date.UTC(+neu.slice(0, 4), +neu.slice(4, 6) - 1, +neu.slice(6, 8), +neu.slice(8, 10));
    el.stand.textContent = `BSH-Lauf ${formatiereZeit(laufMs)} · bis ${formatiereZeit(zeitBis)}`;
    const alter = Date.now() - Date.parse(index.erstellt);
    el.stand.classList.toggle('strom-stand--alt', alter > ALT_NACH_MS);
    if (Date.now() > zeitBis) {
      zeigeMeldung('Die Vorhersage ist abgelaufen – es gibt noch keine neueren Daten.');
    } else if (alter > ALT_NACH_MS) {
      zeigeMeldung(`Datenstand vom ${formatiereZeit(Date.parse(index.erstellt))} – neuere Daten wurden noch nicht geladen.`);
    } else {
      zeigeMeldung('');
    }
  }

  // Gespeicherte Blöcke entfernen, die im aktuellen Stand nicht mehr vorkommen (siehe sw.js).
  async function raeumeSpeicherAuf() {
    if (!('caches' in window) || !index) return;
    try {
      const gueltig = new Set(['index.json']);
      for (const g of index.gebiete) {
        for (const t of g.tage) {
          gueltig.add(t.zellen);
          for (const b of t.bloecke) gueltig.add(b.datei);
        }
      }
      const cache = await caches.open(STROEMUNG_CACHE);
      for (const anfrage of await cache.keys()) {
        const pfad = new URL(anfrage.url).pathname.split('/stroemung/')[1];
        if (!gueltig.has(pfad)) await cache.delete(anfrage);
      }
    } catch (e) {
      console.warn('Strömungs-Speicher nicht aufräumbar:', e);
    }
  }

  async function ladeIndex() {
    try {
      const antwort = await fetch(`${BASIS}index.json`, { cache: 'no-cache' });
      if (!antwort.ok) throw new Error(`HTTP ${antwort.status}`);
      const roh = await antwort.json();
      if (roh.format !== 'stroemung-v2') throw new Error(`Unbekanntes Format ${roh.format}`);
      if (index && index.erstellt === roh.erstellt) return; // unverändert
      const alteZeit = zeit;
      bereiteIndexVor(roh);
      if (gebiete.length > 0) {
        el.regler.max = String(Math.round((zeitBis - zeitVon) / SCHRITT_MS));
        setzeBedienbar(true);
        if (!punkt) {
          const gespeichert = leseGespeichert(STORAGE_KEY_PUNKT);
          if (gespeichert && Number.isFinite(gespeichert.lat) && Number.isFinite(gespeichert.lng)) setzePunkt(gespeichert);
        }
        setzeZeit(alteZeit >= zeitVon && alteZeit <= zeitBis ? alteZeit : Date.now());
      } else {
        setzeBedienbar(false);
      }
      aktualisiereStand();
      aktualisiereTidekurve();
      planeZeichnen();
      raeumeSpeicherAuf();
    } catch (e) {
      console.warn('Strömungsübersicht nicht ladbar:', e);
      if (!index) {
        setzeBedienbar(false);
        zeigeMeldung(
          navigator.onLine
            ? 'Strömungsdaten sind noch nicht verfügbar.'
            : 'Keine Internetverbindung – Strömungsdaten konnten nicht geladen werden.',
        );
      }
    }
  }

  // ---------- Karte ----------

  function merkeAnsicht() {
    if (wirdAngepasst) return;
    const mitte = karte.getCenter();
    gemerkteMitte = { mitte: [mitte.lat, mitte.lng], zoom: karte.getZoom() };
    try {
      localStorage.setItem(STORAGE_KEY_ANSICHT, JSON.stringify(gemerkteMitte));
    } catch {
      // ignorieren
    }
  }

  // Nach Drehen/Größenänderung: Kartenmitte und Zoom behalten.
  function passeGroesseAn() {
    if (!karte || !sichtbar) return;
    wirdAngepasst = true;
    karte.invalidateSize({ pan: false, animate: false });
    if (gemerkteMitte) karte.setView(gemerkteMitte.mitte, gemerkteMitte.zoom, { animate: false });
    wirdAngepasst = false;
    planeZeichnen();
  }

  function leseGespeichert(schluessel) {
    try {
      return JSON.parse(localStorage.getItem(schluessel));
    } catch {
      return null;
    }
  }

  function initKarte() {
    const ansicht = leseGespeichert(STORAGE_KEY_ANSICHT);
    karte = L.map(el.karte, {
      minZoom: 8,
      zoomSnap: 0.25, // feinere Zoomstufen: die Startansicht nutzt den Bildschirm besser aus
      maxZoom: 16,
      zoomControl: false,
      maxBounds: [
        [52.9, 7.2],
        [54.7, 10.9],
      ],
      maxBoundsViscosity: 0.8,
    });
    L.control.zoom({ position: 'topright' }).addTo(karte);
    karte.attributionControl.setPrefix(false);
    if (ansicht && Array.isArray(ansicht.mitte)) karte.setView(ansicht.mitte, ansicht.zoom);
    else karte.fitBounds(GESAMT_GRENZEN, { padding: [4, 4] });
    gemerkteMitte = { mitte: [karte.getCenter().lat, karte.getCenter().lng], zoom: karte.getZoom() };
    strassenEbene = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      crossOrigin: 'anonymous', // damit der Service Worker die Kacheln für offline speichern kann
      attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
    });
    // Seezeichen liegen über der Strömungsfarbe (Leinwand: 450), aber unter den Knöpfen
    karte.createPane('seezeichen').style.zIndex = 460;
    karte.getPane('seezeichen').style.pointerEvents = 'none';
    let gemerkterGrund = null;
    try {
      gemerkterGrund = localStorage.getItem(STORAGE_KEY_GRUND);
    } catch {
      /* dann eben die Straßenkarte */
    }
    setzeKartengrund(gemerkterGrund, false);
    el.grund.addEventListener('click', () => setzeKartengrund(kartengrund === 'see' ? 'strasse' : 'see', true));

    leinwand = document.createElement('canvas');
    leinwand.className = 'strom-leinwand';
    karte.createPane('stroemung').style.zIndex = 450; // über dem Kartengrund, unter den Seezeichen
    karte.getPane('stroemung').style.pointerEvents = 'none';
    karte.getPane('stroemung').appendChild(leinwand);

    karte.on('move zoom', planeZeichnen);
    karte.on('moveend zoomend', () => {
      merkeAnsicht();
      aktualisiereTidekurve();
      planeZeichnen();
    });
    // Während einer Zoom-Animation passt die Leinwand nicht zu den Kacheln – kurz ausblenden.
    karte.on('zoomanim', () => {
      leinwand.style.visibility = 'hidden';
    });
    karte.on('zoomend', () => {
      leinwand.style.visibility = '';
      aktualisiereSeekartenStufe();
    });
    karte.on('click', (ereignis) => setzePunkt(ereignis.latlng));

    let groessenTimer = 0;
    const beiGroesse = () => {
      // iOS meldet die neue Größe nach dem Drehen verzögert: sofort und noch einmal kurz danach anpassen.
      requestAnimationFrame(passeGroesseAn);
      clearTimeout(groessenTimer);
      groessenTimer = setTimeout(passeGroesseAn, 350);
    };
    if ('ResizeObserver' in window) new ResizeObserver(beiGroesse).observe(el.karte);
    window.addEventListener('orientationchange', beiGroesse);
    window.addEventListener('resize', beiGroesse);

  }

  function initBedienung() {
    el.regler.addEventListener('input', () => {
      stoppeAbspielen();
      setzeZeit(zeitVon + Number(el.regler.value) * SCHRITT_MS, { ausRegler: true });
    });
    el.zurueck.addEventListener('click', () => {
      stoppeAbspielen();
      setzeZeit(aufSchritt(zeit - SCHRITT_MS * (zeit > aufSchritt(zeit) ? 0.5 : 1)));
    });
    el.vor.addEventListener('click', () => {
      stoppeAbspielen();
      setzeZeit(aufSchritt(zeit + SCHRITT_MS * (zeit < aufSchritt(zeit) ? 0.5 : 1)));
    });
    el.spiel.addEventListener('click', () => (spielt ? stoppeAbspielen() : starteAbspielen()));
    el.jetzt.addEventListener('click', springeAufJetzt);
    el.punktSchliessen.addEventListener('click', () => setzePunkt(null));
    for (const [nr, ort] of ORTE.entries()) {
      const option = document.createElement('option');
      option.value = String(nr);
      option.textContent = ort.name;
      el.ort.appendChild(option);
    }
    el.ort.addEventListener('change', () => {
      const ort = ORTE[Number(el.ort.value)];
      if (ort && el.ort.value !== '') {
        if (ort.grenzen) karte.fitBounds(ort.grenzen, { padding: [4, 4] });
        else karte.setView(ort.mitte, ort.zoom);
      }
      el.ort.value = '';
    });
  }

  function init() {
    for (const [name, id] of Object.entries({
      karte: 'strom-karte',
      punkt: 'strom-punkt',
      punktWert: 'strom-punkt-wert',
      punktZusatz: 'strom-punkt-zusatz',
      punktSchliessen: 'strom-punkt-schliessen',
      zeit: 'strom-zeit',
      stand: 'strom-stand',
      regler: 'strom-regler',
      zurueck: 'strom-zurueck',
      spiel: 'strom-spiel',
      vor: 'strom-vor',
      jetzt: 'strom-jetzt',
      ort: 'strom-ort',
      grund: 'strom-grund',
      meldung: 'strom-meldung',
      tide: 'strom-tide',
      tideLinie: 'strom-tide-linie',
      tideFlaeche: 'strom-tide-flaeche',
      tideMarke: 'strom-tide-marke',
      tideTitel: 'strom-tide-titel',
    })) {
      el[name] = document.getElementById(id);
    }
    baueFarbTabelle();
    initBedienung();
    initKarte();
  }

  // ---------- Schnittstelle für app.js ----------

  window.Stroemung = {
    // Tab wurde geöffnet
    zeige() {
      sichtbar = true;
      if (!karte) init();
      passeGroesseAn();
      aktualisiereTidekurve();
      ladeIndex(); // holt beim ersten Mal die Übersicht, später nur noch neuere Stände
    },
    // Tab wurde verlassen
    verberge() {
      sichtbar = false;
      stoppeAbspielen();
    },
  };
})();
