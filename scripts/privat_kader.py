# -*- coding: utf-8 -*-
"""Eigenen Kader aus einer privaten Liga ausgeben (Account aus PRIVAT_EMAIL/PRIVAT_PASSWORT).
Aufruf: python scripts/privat_kader.py "NUR DER BVB" [alle]   - gibt nur Spieler-IDs, Namen, Positionen, Vereine, MW aus."""
import json, sys
sys.path.insert(0, "scripts")
from kickbase import Api  # noqa: E402

suche = (sys.argv[1] if len(sys.argv) > 1 else "").lower()
api = Api.anmelden("privat")
uid = str((api.login_antwort.get("u") or {}).get("i", ""))
ligen = api.get("/v4/leagues/selection") or {}
liste = ligen.get("it", []) if isinstance(ligen, dict) else []
print("Ligen:", [l.get("n") for l in liste])
treffer = [l for l in liste if suche in str(l.get("n", "")).lower()]
if not treffer:
    sys.exit("Liga nicht gefunden")
lid = str(treffer[0]["i"])
d = api.get("/v4/leagues/%s/squad" % lid)
if not d or d.get("_fehler"):
    d = api.get("/v4/leagues/%s/managers/%s/squad" % (lid, uid))
spieler = d.get("it", []) if isinstance(d, dict) else []
aus = [{k: s.get(k) for k in ("i", "n", "pos", "tid", "mv", "st", "ap", "p")} for s in spieler]
alle = {}
if len(sys.argv) > 2 and sys.argv[2] == "alle":
    r = api.get("/v4/leagues/%s/ranking" % lid) or {}
    for m in r.get("us", []) if isinstance(r, dict) else []:
        mid = str(m.get("i"))
        k = api.get("/v4/leagues/%s/managers/%s/squad" % (lid, mid)) or {}
        alle[m.get("n") or mid] = [{x: s.get(x) for x in ("i", "n", "pi", "pn", "pos", "tid", "mv", "p")} for s in (k.get("it", []) if isinstance(k, dict) else [])]
        if not alle.get("_keys") and isinstance(k, dict) and k.get("it"): alle["_keys"] = list(k["it"][0].keys())
print("===KADER===")
print(json.dumps({"liga": treffer[0].get("n"), "spieler": aus, "alle": alle}, ensure_ascii=False))
print("===ENDE===")
