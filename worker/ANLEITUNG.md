# Junkies-Draft – Einrichtung (einmalig, ca. 5–10 Minuten)

Die Draft-Seite (`https://kickbase-bundesliga.github.io/Junkies/draft.html`) zeigt Auslosung, Board,
Uhr und freie Spieler für Liga 1, 2 (und 3). Zuschauer brauchen nichts. Damit die Admins auslosen
und Picks eintragen können, braucht es einen kleinen **Cloudflare Worker** (kostenlos). Er prüft den
Admin-PIN und die Regeln und speichert alles als `draft/draft.json` im Repo.

## 1. GitHub-Token anlegen
1. github.com → Profilbild → **Settings** → **Developer settings** → **Personal access tokens** →
   **Fine-grained tokens** → **Generate new token**.
2. Name: `junkies-draft`, Ablauf: z. B. 90 Tage (muss über das Draft-Ende reichen).
3. **Resource owner:** `kickbase-bundesliga` · **Repository access:** *Only select repositories* → `Junkies`.
4. **Permissions → Repository permissions → Contents: Read and write** (sonst nichts).
5. **Generate token**, Token kopieren (wird nur einmal angezeigt).

## 2. Worker anlegen
1. dash.cloudflare.com (dasselbe Konto wie beim SGLDE-Draft) → **Workers & Pages** → **Create** →
   **Create Worker** → Name `junkies-draft` → **Deploy**.
2. **Edit code** → alles löschen, den kompletten Inhalt von `worker/worker_fertig.js` einfügen → **Deploy**.
3. Worker → **Settings** → **Variables and Secrets** → **Add**:
   - *Secret* `GITHUB_TOKEN` = Token aus Schritt 1
   - *Secret* `PINS` = kompletter Inhalt von `config/draft_pins_secret.json` (von Claude erzeugt)
   → **Deploy**.
4. Adresse kopieren (z. B. `https://junkies-draft.stefan-poetukat.workers.dev`).
   Test im Browser: `<Adresse>/stand` muss JSON anzeigen.

## 3. Seite freischalten
In `config/junkies.json` → `draft` → `worker_url` die Adresse eintragen (ohne `/` am Ende) und pushen –
oder Claude Bescheid geben. Die Seite baut sich neu.

## Ablauf am Draft-Tag (je Liga einzeln)
1. Auf der Draft-Seite oben **Admin-Anmeldung** → Admin-PIN.
2. Liga wählen → **Losung 1: Nummer ziehen** (Kugel für Kugel) oder **alle restlichen**.
   Jeder Manager bekommt eine Nummer 1–15 (Reihenfolge der Ziehung: Liga A Platz 1 … Liga C Platz 5).
3. **Losung 2: Pick ziehen** – aus den Nummern wird die Pick-Reihenfolge gezogen. Sie wird automatisch
   ins Board übernommen. Gelost wird im Worker (Zufallsgenerator `crypto`), alle sehen es live.
4. **▶ Draft starten** – die Uhr für Pick 1 läuft (Runde 1–4: 90 s, Runde 5–6: 180 s).
5. Picks eintragen: oben im Suchfeld Spieler tippen, aus der Liste wählen, **Enter**. Oder unter
   „Freie Spieler“ auf **Pick**. Spieler, die noch nicht in der App sind: **+ manuell** (0 €, zählt
   nicht zur Vereinsgrenze; später mit „Verknüpfen“ dem Kickbase-Spieler zuordnen).
6. Fehler: **Letzten Pick löschen** bzw. „Pick löschen…“. Uhr anhalten: **⏸ Uhr pausieren**.
   Die Uhr ist nur Anzeige – läuft sie ab, wird sie rot, eingetragen wird trotzdem.

Regeln (Config `draft`): 6 Runden Snake, Budget 150 Mio., ins Minus bis 33 % des Kaderwerts, max.
3 Spieler je Verein. Ein Spieler kann in jeder Liga einmal gezogen werden. Marktwert = Wert beim Pick
(KBL-Tagesliste); Picks nach dem MW-Update um 22:04 werden automatisch auf den neuen Wert angepasst.

## Teilnehmer
Kommen automatisch aus der Hinrunden-Tabelle (`junkies/daten/draft_teilnehmer.json`, Platz 1–5 /
6–10 / 11–15 jeder Liga A–C). Auslosen geht erst, wenn der letzte Hinrunden-Spieltag endgültig ist.
Nachrücker/Aussteiger: Config `draft.teilnehmer_aendern`. Liga 3 ist vorbereitet (`aktiv: false` =
nur für Admins sichtbar) – zum Freischalten auf `true` setzen.

## PINs
- `python scripts/draft_pins.py Poeti Name2 …` erzeugt `config/draft_pins.txt` (zum Verteilen, nie ins
  Repo) und `config/draft_pins_secret.json` (Inhalt für das Secret `PINS`).
- Einzelnen PIN neu/ergänzen: `python scripts/draft_pins.py --neu <Name>` → Secret `PINS` ersetzen.

## Technik
- `scripts/draft_logik.js` – Regeln (Snake, Uhr, Vereinsgrenze, Budget); steckt in Seite und Worker.
- `worker/draft_worker.js` → `python scripts/worker_bauen.py` → `worker/worker_fertig.js`.
  Nach Änderungen an Logik oder Worker neu bauen und in Cloudflare neu einfügen.
- Zurücksetzen: Admin-Knopf „Liga komplett zurücksetzen“ (Eingabe ZURÜCK) oder `draft/draft.json`
  auf `{"ligen": {}, "log": []}` setzen.
