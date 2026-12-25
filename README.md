# Benni's Gezeiten App

Eine kleine, eigenständige Web-App, die aktuelle Gezeitenvorhersagen (Hochwasser/Niedrigwasser)
für Stationen an der deutschen Nordsee- und Ostseeküste anzeigt — installierbar auf iPhone/iPad
als App-Icon auf dem Homescreen.

Vier Tabs: **Suche** (Station suchen, Zeitraum wählen, als Favorit speichern), **Favoriten**
(gespeicherte Stationen kompakt, Tippen öffnet die 5-Tage-Vorhersage), **Brunsbüttel**
(fest eingestellte Station mit Stammdaten, Tiefgang-Eingabe und Wasserstandskurve) und
**Strömung** (Karte der BSH-Strömungsvorhersage für die Elbe von der Außenelbe bis Hamburg).

Die App selbst besteht nur aus einfachen Dateien (HTML, CSS, JavaScript) — kein Build-Schritt,
keine npm-Pakete. Das macht sie leicht verständlich und leicht anpassbar. Nur die Strömungsdaten
werden automatisch von einer GitHub Action aufbereitet (siehe unten).

## Wie funktioniert das?

- Die Gezeitendaten kommen vom **BSH** (Bundesamt für Seeschifffahrt und Hydrographie) —
  kostenlos, ohne Anmeldung, öffentlich unter CC BY 4.0 lizenziert. Zwei Quellen ergänzen sich:
  - **Wasserstandsvorhersage** (live abgefragt): wetterkorrigierte Wasserstände + Abweichungen,
    deckt etwa die nächsten 6 Tage ab.
  - **Astronomische Gezeitentafeln** (im Ordner `tides/` gespiegelt): HW/NW-Zeiten und -Höhen
    für ganz 2026/2027, auch für vergangene Tage. Gespiegelt, weil `gezeiten.bsh.de` keine
    direkten Browser-Abfragen von fremden Seiten erlaubt (CORS). Aktualisieren (z. B. wenn das
    BSH ein neues Jahr veröffentlicht): `python3 scripts/aktualisiere-gezeitentafeln.py`
    ausführen und danach in `sw.js` die `CACHE_NAME`-Version erhöhen (nur die Tafeln werden
    „Cache zuerst" ausgeliefert — die App-Dateien selbst laden immer „Netz zuerst", Updates
    kommen dort also automatisch an).
- `app.js` fragt diese Daten direkt im Browser ab (kein eigener Server nötig) und zeigt sie an.
- `index.html` ist das Grundgerüst der Seite, `styles.css` das Aussehen.
- `manifest.webmanifest` + `sw.js` (Service Worker) sorgen dafür, dass sich die App wie eine
  "richtige" App aufs Homescreen legen lässt und auch offline sofort öffnet (die Live-Daten
  brauchen dafür natürlich trotzdem Internet).

## Tab „Strömung"

- **Was man sieht:** Karte (OpenStreetMap) mit Farbfläche nach Geschwindigkeit und Pfeilen in
  Fließrichtung. Zeitregler in 15-Minuten-Schritten, „Jetzt", Abspielen. Tippen auf die Karte setzt
  ein Fadenkreuz: Geschwindigkeit (kn), Richtung, Flut-/Ebbstrom und die nächste Kenterung an
  diesem Punkt. Über dem Regler die Wasserstandskurve des nächstgelegenen Pegels.
- **Seezeichen zuschaltbar:** Tonnen, Baken und Feuer aus OpenSeaMap (von Freiwilligen gepflegt,
  **nicht zur Navigation**) liegen über der Strömungsfarbe; Schalter im Bedienfeld.
- **Daten:** Strömungsvorhersage des BSH (GRIB2, öffentliche BSH-Filebox), vier Gebiete, die
  lückenlos anschließen: Außenelbe–Altenbruch (180 m), Cuxhaven–Brunsbüttel, Brunsbüttel–Pagensand,
  Pagensand–Hamburg (je 90 m). Das BSH rechnet zweimal täglich; der Mittagslauf reicht bis zum Ende des übernächsten Tags.
  Welcher Tag in einer BSH-Datei steckt, sagt der Dateiname (Lauftag + Nummer) – das Datum im
  Dateikopf ist bei den Mittagsläufen einen Tag zu früh.
  Lizenz **CC BY 4.0** — Quellenangabe steht in der App; die Daten werden verdichtet (nur
  Wasserzellen, auf 0,025 m/s gerundet, Außenelbe auf 180 m gemittelt).
- **Warum eine GitHub Action?** Der Browser darf die BSH-Dateien nicht direkt laden (kein CORS),
  und sie sind groß (ca. 60 MB je Tag). `.github/workflows/pages.yml` holt sie viermal täglich,
  rechnet sie mit `scripts/stroemung/aktualisiere-stroemung.mjs` in ein kompaktes Format um
  (ca. 7 MB je Tag, in 3-Stunden-Blöcken) und veröffentlicht App + Daten auf GitHub Pages. Die Daten
  landen nicht im Repo. Fällt der BSH-Server aus, bleibt der zuletzt veröffentlichte Stand online.
- **Einmalige Einstellung:** Repo → Settings → Pages → Source: **„GitHub Actions"**.
- **Von Hand anstoßen:** GitHub → Actions → „App + Strömungsdaten veröffentlichen" → Run workflow.
  GitHub pausiert Zeitpläne nach 60 Tagen ohne Änderung am Repo — dann dort wieder einschalten.
- **Code:** `stroemung.js` (Tab), `vendor/leaflet/` (Kartenbibliothek, lokal eingebunden),
  `scripts/stroemung/` (Abruf und Umrechnung, GRIB-Leser aus der Epp Web App, Tests mit
  `node --test 'scripts/**/*.test.mjs'`). Format und Hintergründe: `docs/PLAN-stroemungskarte.md`.
- **Lokal mit Daten testen:**
  `node scripts/stroemung/aktualisiere-stroemung.mjs --ziel stroemung` legt den Ordner `stroemung/`
  an (steht in `.gitignore`), danach wie unten einen lokalen Server starten.

## Lokal ausprobieren

Browser blockieren aus Sicherheitsgründen manche Funktionen (Service Worker, teils auch `fetch`),
wenn man die `index.html` einfach per Doppelklick öffnet. Man braucht einen ganz simplen lokalen
Webserver. Zwei Möglichkeiten, beide kostenlos:

**Mit Node.js** (falls installiert):

```bash
cd gezeiten-app
npx serve .
```

**Mit Python** (auf Mac oft schon vorinstalliert):

```bash
cd gezeiten-app
python3 -m http.server 8000
```

Danach im Browser öffnen: `http://localhost:8000` (bzw. die von `npx serve` angezeigte Adresse).

## Kostenlos veröffentlichen

Damit du die App auch auf deinem iPhone/iPad nutzen kannst, muss sie unter einer echten
`https://`-Adresse erreichbar sein. Am einfachsten geht das mit einem kostenlosen Hosting-Dienst,
der **nur den Ordner `gezeiten-app`** braucht (kein Build, kein Server nötig):

- **Netlify Drop** (am einfachsten): Auf https://app.netlify.com/drop den Ordner `gezeiten-app`
  per Drag & Drop hochladen — fertig, du bekommst sofort eine Adresse.
- **GitHub Pages**: In den Repo-Einstellungen unter "Pages" den Ordner `gezeiten-app` als
  Quelle einstellen.
- **Vercel**: Neues Projekt anlegen, dieses Repo verbinden, als "Root Directory" `gezeiten-app`
  angeben, kein Build-Command nötig.

## Auf dem iPhone/iPad installieren

1. Die veröffentlichte Adresse in **Safari** öffnen (wichtig: Safari, nicht Chrome).
2. Auf das Teilen-Symbol tippen (Quadrat mit Pfeil nach oben).
3. **"Zum Home-Bildschirm"** auswählen.
4. Fertig — die App erscheint als eigenes Icon und öffnet sich im Vollbild, ohne Browser-Leiste.

## Anpassen

- **Farben/Aussehen**: ganz oben in `styles.css`, in den `:root { ... }`-Variablen
  (`--farbe-akzent` usw.). Der Dunkelmodus-Block direkt darunter wird automatisch aktiviert:
  nachts (20–7 Uhr, anpassbar in `aktualisiereFarbschema()` in `app.js`) oder wenn das Gerät
  im Dunkelmodus ist.
- **App-Name**: in `index.html` (`<title>`) und in `manifest.webmanifest` (`"name"`/`"short_name"`).
- **Icon**: liegt im Projekt-Root. Es wurde einfach generiert (Wellen auf blauem Verlauf) — ersetzbar
  durch eigene PNG-Dateien in den gleichen Größen (192×192, 512×512, 512×512 maskable,
  180×180 für `apple-touch-icon.png`).
- **Zeitraum-Optionen** (3 Tage/1 Woche): `ZEITRAUM_TAGE` in `app.js`.
- **Brunsbüttel-Tab**: feste Station über `BRUNSBUETTEL_LABEL` in `app.js`. Die Grenzlinie der
  Kurve ist `Grundwert + Tiefgang (Tfg-Eingabe)`; der saisonale Grundwert (2,70 m bis 1. März,
  linear bis 3,30 m am 30. September) steckt in `GRUNDWERT_WINTER_M`/`GRUNDWERT_HERBST_M` bzw.
  `grundwertFuer()`. Zeiträume, in denen die Kurve über der Grenze liegt, werden als
  „befahrbares Fenster" grün hinterlegt und als „Passagen" in der Info-Karte aufgelistet.

## Bekannte Grenzen

- Die BSH-Vorhersage deckt nur deutsche Küstenpegel ab (Nordsee, Elbe, Weser, Ems, Ostsee usw.),
  nicht das Ausland.
- Ohne Internetverbindung zeigt die App die zuletzt geladenen Daten mit einem Hinweis an, statt
  neue abzurufen.
