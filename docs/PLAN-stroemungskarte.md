# Plan: Tab „Strömung“ (BSH-Strömungskarte Elbe)

Stand: 22.12.2026 · Status: **umgesetzt** (Stufen 1–3). Abweichungen vom ursprünglichen Plan
stehen im Abschnitt 12.

Vorbild ist die Strömungsanalyse der Epp Web App (Repo `m72gvyyfzd-lang/epp-webapp-core`,
Tabs Brunsbüttel-EHF/Bützfleth). Hier wird sie als eigener Tab und ohne Server/Supabase umgesetzt.

---

## 1. Entscheidungen (mit Benni abgestimmt)

| Thema | Entscheidung |
|---|---|
| Art | Karte wie in Epp (Variante A), keine Stromtabellen-Auskunft |
| Gebiete | Alle vier BSH-Elbe-Gebiete, lückenlos Außenelbe → Hamburg |
| Auflösung | Außenelbe (AusAlt) 180 m, alle anderen 90 m |
| Nordsee | vorerst **nicht** (Gebiet `idb` später möglich, s. Abschnitt 11) |
| Zeitraum | alles, was das BSH liefert: heute, morgen, übermorgen |
| Ort in der App | eigener Tab „Strömung“ (4. Tab) |
| Hosting | GitHub Pages, Daten über eine GitHub Action |
| Geräte | iPad: volle Bildschirmgröße; iPhone: optimiert, v. a. Wechsel Hoch-/Querformat |

---

## 2. Datenquelle BSH

- **Verzeichnis:** öffentliche BSH-Filebox, Freigabe `Z8k9NMB3dKVpOXA`, Ordner `grib2/Elbe`.
  - Download: `https://filebox.bsh.de/index.php/s/Z8k9NMB3dKVpOXA/download?path=%2Fgrib2%2FElbe&files=<Dateiname>`
  - Liste der Dateien (WebDAV, funktioniert ohne Raten von Namen):
    `curl -u "Z8k9NMB3dKVpOXA:" -H "X-Requested-With: XMLHttpRequest" -X PROPFIND -H "Depth: 1" https://filebox.bsh.de/public.php/webdav/grib2/Elbe/`
- **Kein CORS:** Der Browser darf die Dateien nicht direkt laden → Abruf nur serverseitig (Action).
- **Dateinamen:** `Current_<Gebiet>_<YYYYMMDDHH>_<VV>.grb2` (auch `.grb2.bz2`).
  `YYYYMMDDHH` = Lauf (00 oder 12 UTC), `VV` = Vorhersagetag relativ zum Lauftag.
  Beobachtet: Lauf 00 UTC liefert `_00`, `_01`; Lauf 12 UTC liefert `_01`, `_02`.
  Einzelne Läufe fehlen manchmal (z. B. 09.12. 00 UTC) → auf älteren Lauf zurückfallen.
- **Inhalt je Datei:** ein Tag, 96 Schritte à 15 min (00:15–24:00 UTC), Komponenten u/v in m/s,
  Mittel der obersten 5 m. Regelmäßiges lat/lon-Gitter (~90 m).
- **Neue Läufe** gegen 10:00 und 22:00 Uhr Ortszeit.
- **Lizenz: CC BY 4.0.** Pflicht: Quelle nennen („Daten: BSH, CC BY 4.0“), Link
  https://creativecommons.org/licenses/by/4.0/ und Hinweis auf Änderungen
  („verdichtet und umgerechnet“). Haftungsausschluss des BSH sinngemäß übernehmen.
  (Der Hinweis „Nutzung wird mit dem BSH geklärt“ in der Epp-README ist damit überholt.)

### Gebiete (gemessen am Lauf 2026120912_02)

| Gebiet | Abschnitt | Gitter | lat | lon | GRIB-Größe |
|---|---|---|---|---|---|
| AusAlt | Außenelbe – Altenbruch | 320×228 | 53.850–54.039 | 8.306–8.749 | 28,0 MB |
| CuxBru | Cuxhaven – Brunsbüttel | 410×156 | 53.820–53.949 | 8.681–9.249 | 16,0 MB |
| BruPag | Brunsbüttel – Pagensand | 276×300 | 53.650–53.899 | 9.201–9.583 | 8,0 MB |
| PagHam | Pagensand – Hamburg | 432×240 | 53.500–53.699 | 9.301–9.899 | 6,8 MB |

**Überlappungen:** AusAlt/CuxBru (lon 8.68–8.75), CuxBru/BruPag (lon 9.20–9.25),
BruPag/PagHam (lat 53.65–53.70, lon 9.30–9.58). Regel festlegen: In der Überlappung gilt
**das Gebiet mit der feineren Auflösung, bei gleicher Auflösung das stromaufwärts gelegene**
— oder einfacher: feste Schnittlinien je Paar (in der Pipeline als Zuschnitt). Beim Bau
anhand eines Kartenbilds prüfen, dass an den Nahtstellen keine Sprünge/Doppelpfeile entstehen.

---

## 3. Datenmenge (gemessen, nicht geschätzt)

Gemessen mit echten Dateien und dem GRIB-Leser aus Epp, **nur Wasserpunkte** gespeichert:

| Gebiet | Auflösung | Wasserpunkte | Int16 | Int8 | **Int8 + gzip** |
|---|---|---|---|---|---|
| AusAlt | 180 m | 17 068 | 6,6 MB | 3,3 MB | **1,6 MB** |
| CuxBru | 90 m | 37 679 | 14,5 MB | 7,2 MB | **2,8 MB** |
| BruPag | 90 m | 15 570 | 6,0 MB | 3,0 MB | **1,4 MB** |
| PagHam | 90 m | 11 066 | 4,3 MB | 2,1 MB | **1,0 MB** |
| **Summe je Tag** | | | 31 MB | 15,6 MB | **≈ 6,9 MB** |

→ 3 Tage ≈ **21 MB** auf GitHub Pages (Grenze 1 GB) — unkritisch.
→ Aufs Handy wird nie alles geladen, sondern nur Gebiet × Zeitblock (s. u.): typisch 0,1–0,4 MB.

**Gewählte Kodierung:** Int8, Schritt 0,025 m/s (≈ 0,05 kn), Bereich ±3,17 m/s.
Größte gemessene Komponente: 2,71 m/s → passt. Werte außerhalb werden begrenzt, Pipeline
loggt eine Warnung, falls das je passiert (dann auf Schritt 0,03 gehen).

---

## 4. Datenformat (eigenes, schlankes Format `stroemung-v2`)

Ordner auf der veröffentlichten Seite: `stroemung/`

```
stroemung/
  index.json                     # Übersicht: Lauf, Zeitraum, Gebiete, Blöcke, Erstellzeit
  <Gebiet>/<Tag>_<Lauf>/zellen.bin.gz        # Liste der Wasserzellen (je Tag und BSH-Lauf)
  <Gebiet>/<Tag>_<Lauf>/<Zeit>.bin.gz        # Zeitblock: 3 h = 12 Schritte, Int8 u/v je Wasserzelle
```

- **Zeitblöcke à 3 h** (12 Schritte): je Gebiet und Block ca. 0,1–0,35 MB gzip.
  Die App lädt den Block zur gewählten Zeit + den nächsten im Hintergrund.
- **`index.json`** enthält: Format-Version, Erstellzeit, verwendeter BSH-Lauf je Tag,
  erster/letzter Zeitpunkt, je Gebiet Gitter (lat0, lon0, dlat, dlon, ni, nj, Auflösung),
  Skalierung, Liste der Blöcke. Die App liest zuerst nur diese Datei.
- **Maske:** Liste der Wasserzellen (Index im Gitter), damit Blöcke nur Werte enthalten.
- **gzip vorab** (Pipeline), im Browser entpacken mit `DecompressionStream('gzip')`
  (Safari ≥ 16.4). GitHub Pages komprimiert `.bin` nicht zuverlässig selbst.
- **Zeiten** immer in UTC speichern, Anzeige in MEZ/MESZ.

---

## 5. Pipeline (GitHub Action)

### 5.1 Skript `scripts/stroemung/aktualisiere-stroemung.mjs` (Node, ohne Abhängigkeiten)

1. Dateiliste per WebDAV holen (s. Abschnitt 2).
2. Für jeden Zieltag (heute, morgen, übermorgen, in UTC) und jedes Gebiet die
   **neueste vorhandene Datei** wählen, die diesen Tag abdeckt
   (Lauf + `VV` = Zieltag; neuere Läufe bevorzugen).
3. Datei laden (unkomprimierte `.grb2`; bei Bedarf `.bz2` — dafür bräuchte Node eine
   Bibliothek, daher unkomprimiert nehmen).
4. Mit dem **GRIB-Leser aus Epp** lesen (`app/src/lib/grib2Lesen.js` übernehmen, inkl. Tests;
   er ist gegen eccodes geprüft und lehnt unbekannte Formate ab).
5. AusAlt auf 180 m mitteln (2×2-Blöcke, nur gültige Werte; Logik wie
   `verdichteStroemung` in Epp `app/src/lib/stroemungFrames.js`), übrige 90 m.
6. Überlappungen zuschneiden (Abschnitt 2).
7. Maske + Zeitblöcke schreiben, gzip, `index.json` schreiben.
8. **Plausibilitätsprüfung**, sonst Abbruch ohne Veröffentlichung:
   Anzahl Schritte = 96 je Tag, Werte endlich, Wasserzellen > 0, Zeitachse lückenlos.
9. Fehlt ein Tag beim BSH: die übrigen veröffentlichen, im `index.json` vermerken.

### 5.2 Workflow `.github/workflows/pages.yml`

- **Auslöser:** `push` auf `main`, `schedule` 2× täglich, `workflow_dispatch` (Knopf).
  Zeitplan nach den BSH-Läufen: z. B. `20 9 * * *` und `20 21 * * *` UTC
  (= 10:20/22:20 MEZ; im Sommer 11:20/23:20 MESZ — ok). Minuten krumm wählen,
  GitHub verzögert volle Stunden oft.
- **Schritte:** Checkout → Node einrichten → Skript ausführen (Ausgabe in `_site/stroemung/`)
  → App-Dateien nach `_site/` kopieren (ohne `docs/`, `scripts/`, `.github/`)
  → `actions/upload-pages-artifact` → `actions/deploy-pages`.
- **Fehlerfall:** Schlägt der BSH-Abruf fehl, trotzdem deployen? → **Nein**, sonst wären
  die Daten weg. Stattdessen: Wenn das Skript fehlschlägt, den letzten Stand behalten —
  dazu die vorige `stroemung/` aus der laufenden Seite herunterladen
  (`https://<seite>/stroemung/...` per `index.json`) und unverändert wieder einbauen.
  So überlebt auch ein App-Push während eines BSH-Ausfalls.
- **Daten nicht ins Repo committen** → kein Wachsen des Repos.
- `concurrency: pages`, damit sich zwei Läufe nicht überholen.
- Laufzeit-Erwartung: Download ~60 MB/Tag × 3 + Rechnen → wenige Minuten.
  Bei privatem Repo: ~2 Läufe × ~3 min × 30 Tage ≈ 180 min/Monat (frei: 2000).

### 5.3 Einmalige Umstellung durch Benni

GitHub → Repo → **Settings → Pages → Build and deployment → Source: „GitHub Actions“**.
(Kann Claude nicht selbst; vorher prüfen, wie Pages aktuell eingestellt ist.)

**Achtung:** GitHub pausiert Zeitpläne nach 60 Tagen ohne Repo-Aktivität → dann im Tab
„Actions“ wieder aktivieren. Die App zeigt deshalb das Alter der Daten deutlich an.

---

## 6. Tab „Strömung“ in der App

### 6.1 Technik

- **Leaflet 1.9.x** lokal einbinden (`vendor/leaflet/leaflet.js` + `.css`, ~150 KB), nicht vom CDN
  → funktioniert auch, wenn ein CDN gesperrt ist, und landet im Service-Worker-Cache.
- **Kacheln:** OpenStreetMap (`tile.openstreetmap.org`), Namensnennung
  „© OpenStreetMap-Mitwirkende“. Optional OpenSeaMap-Seezeichen als zweite Ebene (später).
- **Neue Datei `stroemung.js`** (Code für den Tab, getrennt von `app.js`, das ist schon groß),
  in `index.html` per `<script>` nach Leaflet laden. App bleibt ohne Build-Schritt.
- **Zeichnen auf einem Canvas** (wie Epp `app/src/components/stroemungLayer.js`):
  - Farbfläche je Zelle nach Geschwindigkeit, Farbverlauf aus Epp übernehmen
    (0 kn blau → 1 hellblau → 2 gelb → 3 orange → ≥4 rot).
  - Pfeile in Fließrichtung auf einem **festen Bildschirmraster** (z. B. alle 40 px),
    Wert per nächster Zelle → bei jedem Zoom gut lesbar.
  - Bei Verschieben/Zoomen neu zeichnen (`moveend`/`zoomend`), während der Geste nur verschieben.
- **Interpolation in der Zeit:** zwischen zwei 15-min-Schritten linear für flüssiges Abspielen.

### 6.2 Bedienelemente

- **Zeitregler** über den ganzen verfügbaren Zeitraum (bis 3 Tage), Raster 15 min,
  Anzeige „Do 10.12. 14:30“ in MEZ/MESZ; Tageswechsel als Markierungen am Regler.
- **Knöpfe:** „Jetzt“, ◀ / ▶ (−/+ 15 min, lange drücken = schneller), ▶︎ Abspielen/Pause.
- **Punktabfrage:** Antippen der Karte setzt ein Fadenkreuz; Infokarte zeigt
  Geschwindigkeit (kn, eine Nachkommastelle), Richtung (Grad + Himmelsrichtung),
  „Flutstrom“/„Ebbstrom“ (Richtung relativ zur Elbachse stromauf/stromab, Achse je Gebiet
  als Winkel hinterlegen), Kentern: nächster Zeitpunkt, an dem die Richtung umschlägt.
  Fadenkreuz bleibt beim Abspielen stehen, Werte laufen mit. Position wird gemerkt.
- **Schnellsprung** zu Orten: Außenelbe, Cuxhaven, Brunsbüttel, Glückstadt, Stade, Hamburg.
- **Legende** (Farbskala in kn) einklappbar.
- **Tidekurve** (kleine Zeile unter der Karte, Stufe 3): Wasserstand Cuxhaven oder
  Brunsbüttel je nach Kartenmitte, mit Markierung der gewählten Zeit. Daten hat die App schon.
- **Datenstand:** „BSH-Lauf vom 10.12. 13:00 · Daten bis Sa 12.12. 01:00“. Ist der Stand
  älter als 18 h: gelber Hinweis; Zeitpunkt außerhalb der Daten: Regler begrenzen.
- **Quellenangabe** unten auf der Karte: „Strömung: BSH, CC BY 4.0, verdichtet · Karte © OSM“.

### 6.3 Laden und Offline

- Beim Öffnen des Tabs: `stroemung/index.json` (immer Netz zuerst), dann Maske des sichtbaren
  Gebiets + Block der gewählten Zeit; Nachbarblock im Hintergrund.
- Nur **sichtbare** Gebiete laden (Kartenausschnitt mit Gebietsgrenzen schneiden).
- **Service Worker** (`sw.js`): `stroemung/*.bin.gz` Cache zuerst (Dateinamen enthalten die
  Zeit, ändern sich also nicht), `index.json` Netz zuerst. Alte Blöcke beim neuen Lauf
  aufräumen (alles, was nicht mehr im `index.json` steht). OSM-Kacheln: begrenzter Cache
  (z. B. max. 300 Kacheln), damit die zuletzt gesehene Ansicht offline erscheint.
- Fehlermeldungen wie bei den Gezeiten: „Keine Internetverbindung“ / „Strömungsdaten
  nicht verfügbar“, mit Angabe, welcher Stand angezeigt wird.

---

## 7. Darstellung iPad / iPhone (Anforderung A)

Grundsatz: Der Strömungs-Tab bricht aus der schmalen Spalte (`max-width: 32rem`) aus —
**die Karte nutzt immer die ganze verfügbare Fläche**, die Bedienelemente schweben darüber.

### iPad (alle Lagen)
- Karte bildschirmfüllend zwischen Kopfzeile und Tab-Leiste.
- Bedienfeld (Zeitregler, Knöpfe, Punktinfo, Legende) als **schwebende Karte unten links**,
  max. ~26rem breit, halbtransparenter Hintergrund (`backdrop-filter`), Tag/Nacht-Theme beachten.
- Tidekurve im Bedienfeld.

### iPhone Hochformat
- Karte füllt den Bereich; **Bedienleiste unten** über der Tab-Leiste, kompakt:
  eine Zeile Zeit + Regler, eine Zeile Knöpfe.
- Punktinfo als kleine Karte oben (nur sichtbar, wenn ein Punkt gewählt ist; Tippen schließt).
- Legende und Tidekurve standardmäßig eingeklappt (Knopf „i“ / „Tide“).
- Große Bedienflächen (mind. 44 × 44 pt).

### iPhone Querformat (wichtigster Spezialfall)
- Wenig Höhe → **Kopfzeile ausblenden** und **Bedienfeld seitlich** (rechts, ~16rem breit,
  scrollbar) statt unten; Karte links daneben auf voller Höhe.
- **Safe Areas** (Notch/Dynamic Island links oder rechts): `env(safe-area-inset-left/right)`
  für Karte-Bedienelemente und Bedienfeld berücksichtigen.
- Tab-Leiste im Querformat schmaler (nur Symbole) — falls das die anderen Tabs stört,
  nur im Strömungs-Tab.
- Erkennung per CSS: `@media (orientation: landscape) and (max-height: 500px)`.

### Wechsel Hoch ↔ Quer
- Nach dem Drehen **Ausschnitt halten**: Kartenmitte und Zoom vor dem Wechsel merken,
  nach `resize`/`orientationchange` `map.invalidateSize()` und `setView(mitte, zoom)`
  (in `requestAnimationFrame`, iOS meldet die neue Größe verzögert; ggf. zweimal).
- Canvas auf neue Größe und `devicePixelRatio` setzen, sofort neu zeichnen.
- Gewählte Zeit, Fadenkreuz und Abspielzustand bleiben erhalten.
- Höhe über `100dvh` statt `100vh` (iOS-Adressleiste), in der Home-Bildschirm-App
  zusätzlich testen.

### Gesten
- Karte: Ein-Finger-Verschieben, Zwei-Finger-Zoom. Seite selbst darf im Strömungs-Tab
  **nicht scrollen** (sonst kämpfen Karte und Seite um die Geste): `overscroll-behavior: none`,
  `touch-action: none` auf der Karte.
- Zeitregler mit großem Anfasser; horizontales Wischen auf dem Regler darf nicht die Karte bewegen.

---

## 8. Umsetzung in Stufen

**Stufe 1 – Datenpipeline** (zuerst, eigenständig testbar)
1. `grib2Lesen.js` aus Epp übernehmen (+ Tests) nach `scripts/stroemung/`.
2. Skript `aktualisiere-stroemung.mjs` (Abschnitt 5.1) + Tests mit kleiner Beispieldatei
   (z. B. ausgeschnitten aus PagHam) — `node --test`.
3. Workflow `pages.yml` (Abschnitt 5.2), zuerst nur `workflow_dispatch`.
4. Benni stellt Pages auf „GitHub Actions“ um; ersten Lauf prüfen: Seite läuft wie vorher,
   `stroemung/index.json` ist erreichbar.
5. Zeitplan aktivieren.

**Stufe 2 – Tab mit Karte**
1. Leaflet lokal, 4. Tab „Strömung“ (Symbol z. B. 🌊/〰️) in Tab-Leiste.
2. `stroemung.js`: index laden, Gebiete/Blöcke laden + entpacken, Canvas-Ebene, Farbverlauf, Pfeile.
3. Zeitregler, Jetzt/±/Abspielen, Datenstand, Quellenangabe.
4. Punktabfrage mit Fadenkreuz, Flut/Ebbe, Kentern.
5. Layout iPad / iPhone hoch / iPhone quer inkl. Drehen (Abschnitt 7).

**Stufe 3 – Feinschliff**
1. Tidekurve Cuxhaven/Brunsbüttel im Bedienfeld.
2. Offline: Service Worker für Blöcke und Kacheln, Aufräumen.
3. Schnellsprung-Orte, gemerkte Position/Zoom.
4. README ergänzen (Datenquelle, Lizenz, Workflow, Umstellung Pages).

---

## 9. Tests / Abnahme

- **Pipeline:** `node --test` (GRIB-Leser, Tagauswahl inkl. fehlender Lauf, Zuschnitt,
  Kodierung/Dekodierung rundum, Plausibilitätsprüfung).
- **Werte-Gegenprobe:** an 3 Punkten (z. B. Cuxhaven Steubenhöft, Brunsbüttel Elbehafen,
  Stade) Geschwindigkeit/Richtung aus der App mit dem Rohwert der GRIB-Datei vergleichen
  (Abweichung ≤ 0,05 kn aus der Int8-Rundung; bei AusAlt zusätzlich die 180-m-Mittelung).
- **Nahtstellen:** Kartenbild an allen drei Gebietsgrenzen prüfen.
- **Geräte (Playwright-Emulation + Screenshots):** iPhone 15 hoch/quer, iPhone SE hoch/quer,
  iPad Pro 11" hoch/quer, jeweils hell/dunkel; Drehen mitten im Abspielen.
- **Echtgerät:** Benni testet auf iPhone und iPad als Home-Bildschirm-App (Drehen, Offline).
- **Fehlerfälle:** kein Netz, BSH-Lauf fehlt, Daten älter als 18 h.

---

## 10. Risiken

| Risiko | Gegenmaßnahme |
|---|---|
| BSH ändert Dateinamen/Format | Plausibilitätsprüfung bricht ab, alter Stand bleibt, Action schlägt sichtbar fehl |
| BSH-Filebox nicht erreichbar | letzter Stand bleibt online (Abschnitt 5.2), App zeigt Alter |
| GitHub-Zeitplan verspätet/pausiert | Alter anzeigen; Knopf „Run workflow“; nach 60 Tagen reaktivieren |
| Karte/Seite-Gesten auf iOS | `touch-action`/`overscroll-behavior`, früh auf Echtgerät testen |
| Datenvolumen unterwegs | nur sichtbare Gebiete + 3-h-Blöcke, Cache |
| OSM-Kachelnutzung | moderat, Cache; bei Bedarf anderer Kachelanbieter |

---

## 11. Später möglich (nicht Teil dieses Plans)

- Nordsee-Hintergrund `idb` (Innere Deutsche Bucht, ~0,5 sm ≈ 900 m, ~1,6 MB/Tag) aus
  `grib2/Nordsee`, unter den Elbe-Gebieten.
- Weitere Reviere (z. B. Nordfriesische/Ostfriesische Inseln `nfi`/`ofi`).
- OpenSeaMap-Seezeichen, Fahrwasser-Linie.
- Verknüpfung mit Favoriten (Strömung am Favoritenort).

---

## 12. Umsetzung (22.12.2026) – Abweichungen vom Plan

- **Vorhersagezeitraum:** Das BSH liefert für die Elbe je Lauf nur den Lauftag und den Folgetag
  (nicht übermorgen). Dateinamen: Lauf 00 UTC `_00`/`_01`, Lauf 12 UTC `_01`/`_02`. Die Pipeline
  nimmt weiterhin bis zu drei Tage, falls das BSH je mehr liefert.
- **Format:** Zellenliste je Tag **und Lauf** (`<Gebiet>/<Tag>_<Lauf>/…`) statt einer Maske je
  Gebiet – trockenfallende Zellen unterscheiden sich je Tag, und ein neuer Lauf darf nie mit
  gespeicherten Blöcken eines alten gemischt werden.
- **Überlappungen:** Zellen, deren Mittelpunkt im Gitterbereich eines Gebiets höherer Priorität
  liegt, werden weggelassen (PagHam > BruPag > CuxBru > AusAlt).
- **Zeitplan:** viermal täglich (02:47, 08:47, 14:47, 20:47 UTC), weil das BSH die Dateien
  gesammelt und zu wechselnden Zeiten hochlädt.
- **Rückfall:** je Gebiet und Tag einzeln aus dem zuletzt veröffentlichten Stand (`--vorher`).
- **Flut/Ebbe am Punkt:** örtliche Hauptstromrichtung aus der Zeitreihe am Punkt, nach „stromauf“
  des Gebiets ausgerichtet; Kentern = nächster Vorzeichenwechsel entlang dieser Achse.
- **Tidekurve:** Wasserstand des Pegels nächst der Kartenmitte (bzw. des Fadenkreuzes), über
  den ganzen Datenzeitraum, direkt über dem Zeitregler.
- **Nachtmodus:** Kartenkacheln werden per CSS-Filter abgedunkelt.
- **Offen / später:** Echtgerät-Test durch Benni (Drehen, Safe Areas, Home-Bildschirm-App),
  OpenSeaMap-Seezeichen, Nordsee-Hintergrund (Abschnitt 11).
- **Nachtrag Seekarte (22.12.2026):** Umschalter Straßenkarte/Seekarte im Bedienfeld. Seekarte =
  BSH-Kartendienst (WMS) `gdi.bsh.de/mapservice_gs/NAUTHIS_*` in vier Maßstabsstufen je nach Zoom;
  Flächen/Tiefen/Topographie unter der Strömung, Seezeichen und Hindernisse darüber. Die Ebene mit
  den Blattrahmen ist weggelassen. Keine Ortsnamen (liefert der Dienst nicht). Die Ebenenliste
  steht fest in `stroemung.js` (Stand 12/2026) – benennt das BSH Ebenen um, bleibt die Karte dort leer.
- **Seekarte wieder entfernt (23.12.2026):** Der BSH-Kartendienst lud auf dem iPhone gar nicht und
  auf dem iPad zu langsam, die Zoomstufen überzeugten nicht. Stattdessen: Straßenkarte bleibt,
  OpenSeaMap-Seezeichen (`tiles.openseamap.org/seamark`) als zuschaltbare Ebene über der Strömung.
- **Korrektur Tageszuordnung (25.12.2026):** Die Angabe oben unter „Vorhersagezeitraum“ war falsch.
  Richtig ist: Vorhersagetag = Lauftag + VV (Lauf 12 UTC: `_01` = Folgetag, `_02` = übernächster
  Tag). Das Datum im Dateikopf der 12-UTC-Läufe ist einen Tag zu früh; die Pipeline hatte sich
  darauf verlassen und zeigte deshalb ab dem Nachmittag die Strömung des Folgetags unter dem
  heutigen Datum (Tide rund 50 Minuten verschoben). Nachweis und neue Regel: Kommentar bei
  `leseDateiname` in `scripts/stroemung/verarbeitung.mjs`. Folge: Es gibt nun doch bis zu drei Tage.
