# -*- coding: utf-8 -*-
"""Erzeugt Admin-PINs fuer den Junkies-Draft (nur Admins tragen Picks ein).

Aufruf: python scripts/draft_pins.py Poeti Name2 Name3 ...
  -> config/draft_pins.txt          Liste zum Verteilen (Name: PIN) - NICHT hochladen (.gitignore)
  -> config/draft_pins_secret.json  Inhalt fuer das Worker-Secret PINS (nur Hashes)

Einzelnen PIN neu: python scripts/draft_pins.py --neu <Name>  (aendert/ergaenzt nur diesen Eintrag)
"""
import hashlib
import json
import os
import secrets
import sys

ORDNER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ZEICHEN = "23456789abcdefghjkmnpqrstuvwxyz"  # ohne 0/o/1/l/i


def neuer_pin():
    return "".join(secrets.choice(ZEICHEN) for _ in range(8))


def hash_pin(pin):
    return hashlib.sha256(("junkies-draft:" + pin).encode("utf-8")).hexdigest()


def main():
    txt = os.path.join(ORDNER, "config", "draft_pins.txt")
    sec = os.path.join(ORDNER, "config", "draft_pins_secret.json")
    daten = {"admin": {}}
    klar = {}
    if "--neu" in sys.argv:
        if os.path.exists(sec):
            daten = json.load(open(sec, encoding="utf-8"))
        namen = [sys.argv[sys.argv.index("--neu") + 1]]
    else:
        namen = [a for a in sys.argv[1:] if not a.startswith("-")]
        if not namen:
            sys.exit("Bitte Admin-Namen angeben, z. B.: python scripts/draft_pins.py Poeti Max Moritz")
    for n in namen:
        klar[n] = neuer_pin()
        daten["admin"][n] = hash_pin(klar[n])
    with open(sec, "w", encoding="utf-8") as f:
        json.dump(daten, f, separators=(",", ":"))
    with open(txt, "a" if "--neu" in sys.argv else "w", encoding="utf-8") as f:
        for n, pin in klar.items():
            f.write("%-20s %s\n" % (n, pin))
    print("PIN-Liste:", txt)
    print("Secret PINS (Inhalt komplett in Cloudflare einfuegen):", sec)


if __name__ == "__main__":
    main()
