# SECTOR OVERRIDE

Schnelles Echtzeit-Taktikspiel nach dem Prinzip des Klassikers *Z*: kein Rohstoffabbau, kein Basisbau – nur **Territorium und Tempo**.
Aegis Directorate (Blau) gegen Vanguard Syndicate (Rot). Läuft im Browser auf PC und Handy.

- **Solo:** 5-teilige Kampagne mit Sternen (Sieg · Bestzeit · Bonusziel) + freies Gefecht gegen KI (Rekrut / Taktiker / Kommandant)
- **Karteneditor:** PC & Touch, Auto-Sektoren, Spiegel-Helfer, Prüfung, Speichern, Map-Code teilen, „Sofort testen“
- **Online:** 4-stellige Raumcodes, Einladungslink `?room=1234`, 1v1 / 2v2, KI-Bots als Lückenfüller, eigene Karten, 30 s Reconnect

## Starten

```bash
npm install
npm start          # http://localhost:3000
```

Der Port kommt aus `process.env.PORT` (Railway/Render setzen ihn automatisch).
Solo und Editor funktionieren auch ohne Server – Online braucht `npm start`.

## Deploy (GitHub-Oberfläche + Railway)

1. Neues GitHub-Repo anlegen → **Add file → Create new file**. Für Unterordner einfach den Pfad eintippen, z. B. `public/js/engine.js`.
2. Alle Dateien aus der Struktur unten anlegen (Inhalt jeweils einfügen) und committen.
3. Railway → **New Project → Deploy from GitHub repo** → Repo wählen. Railway erkennt Node automatisch und startet `npm start`.
4. Unter **Settings → Networking → Generate Domain** eine öffentliche Adresse erzeugen – fertig. WebSockets laufen über `/ws`.

## Dateistruktur

```
package.json
server.js                 HTTP + WebSocket-Lobby + autoritative Game-Loop + KI-Bots
public/index.html
public/style.css
public/js/shared-config.js  Einheitenwerte, Konter-Matrix, Regeln, Validierung, Map-Code
public/js/maps.js           MapBuilder + 4 Standardkarten
public/js/campaign-levels.js 5 Kampagnen-Level + Level-Template
public/js/engine.js         Simulation (Solo im Browser, Online auf dem Server)
public/js/ai.js             Bot-KI (3 Stufen)
public/js/renderer.js       High-DPI 2.5D Canvas-Grafik
public/js/audio.js          Web-Audio-Sounds & Musik
public/js/controls.js       Maus/Tastatur & Touch
public/js/map-editor.js     Karteneditor
public/js/netcode.js        WebSocket-Client & Interpolation
public/js/main.js           Menüs, HUD, Spielablauf
```

## Neue Kampagnen-Level

In `public/js/campaign-levels.js` das kommentierte **LEVEL-TEMPLATE** am Dateiende kopieren, ins Array `SO.CAMPAIGN` einfügen und die `id` fortlaufend vergeben. Sektoren werden aus den Flaggen automatisch berechnet.

## Balancing

Alle Werte (HP, Tempo, Schaden, Reichweite, Bauzeiten, Konter-Matrix, Produktionsformel `0,7 + 1,3 × Sektoranteil`) stehen zentral in `public/js/shared-config.js`.
