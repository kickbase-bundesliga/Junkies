# Kickbase Junkies

Tabellen, Abgabelisten, Knock Out, Playoffs und Pokal der Junkies-Community.

## Online (GitHub)
- Workflow **Junkies** (Reiter "Actions") laeuft taeglich frueh morgens: holt neue Daten, speichert sie im Repository und veroeffentlicht die Webseite.
- Manuell: Actions -> Junkies -> Run workflow. Haken "Nur Webseite neu bauen" = ohne Kickbase-Abruf.
- Aenderungen an `config/`, `scripts/` oder `junkies/pokal/` (auch direkt auf github.com) bauen die Webseite automatisch neu.
- Secrets (Settings -> Secrets and variables -> Actions): `KWBL_EMAIL`, `KWBL_PASSWORT` (Admin-Account der Ligen), `PRIVAT_EMAIL`, `PRIVAT_PASSWORT` (Account in der Junkies-Challenge, fuer den Pokal).

## Lokal
- Vor jeder Arbeit in GitHub Desktop **Fetch/Pull**, danach **Commit + Push**. Die Daten holt online die Automatik - lokal nur noch Config/Skripte aendern.
- Zugangsdaten fuer lokale Tests: `config/kwbl.txt` und `config/privat.txt` (Zeile 1 E-Mail, Zeile 2 Passwort). Werden nie hochgeladen.
- `start.bat` = Daten sammeln + Webseite bauen (nur fuer Tests; danach nicht die Daten committen, sondern verwerfen).

## Einstellungen (`config/junkies.json`)
- `ko.ausgeschieden`: Knock Out Liga – der Letzte nach jedem abgeschlossenen Rauswurf-Spieltag (`ko.rauswurf_nach`) scheidet automatisch aus. Eintragen nur noch fuer Sonderfaelle (Manager, nach_st, grund `freiwillig`, oder `rauswurf` um die Automatik fuer diesen Spieltag zu ersetzen).
- `korrekturen_gesamt`: Gesamtpunkte manuell setzen, wenn Kickbase sie verloren hat.
- `fristen_manuell`, `zusatzstrafen`: Sonderfaelle bei den Abgaben.
- `pokal.inaktiv`: zusaetzlich ausgeschlossene Pokalteilnehmer (3 Nullrunden erkennt die Seite selbst).
- Pokal-Teilnehmer und IDs: `junkies/pokal/teilnehmer_ids.json`.
- `hinrunde_bis`: letzter Spieltag der Qualifikation (Liga A–C). Danach zeigt die Seite die Rückrunde unter „Liga 1 & 2“ (gleiche Liga-IDs, Namen aus `namen.rueckrunde`), Liga A–C wandert in die Historie.

## Ligen zurücksetzen / umfüllen
Direkt nach der Kickbase-Abrechnung des letzten Hinrunden-Spieltags dürfen die Ligen zurückgesetzt und neu befüllt werden. Holt die Nachkontrolle (48 h) den Spieltag danach erneut, bleibt der gespeicherte Stand: neue Manager werden für diesen Spieltag ignoriert, wer plötzlich 0 Gesamtpunkte hat, behält seinen alten Eintrag (`reset_schutz` in `junkies_sammeln.py`). Gilt für alle Ligen und auch für „Alle Spieltage neu holen“.

## Historie
Abgeschlossene Abschnitte werden automatisch in `junkies/daten/historie/<Saison>/` gesichert: `hinrunde.json` (Liga A–C, sobald der letzte Hinrunden-Spieltag in allen drei Ligen fertig ist) und `saison.json` (alle Formate nach dem letzten Spieltag der Saison). Bis zum Ende der Nachkontrolle wird die Datei aktualisiert, danach ist sie endgültig. Die Seite zeigt sie im Reiter „Historie“. Zur neuen Saison in der Config `saison` umstellen, dann beginnt ein neuer Ordner.
