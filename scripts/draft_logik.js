/* Junkies-Draft: gemeinsame Logik fuer Webseite (draft.html) und Cloudflare Worker.
 * Wird in beide Dateien eingebaut (scripts/junkies_webseite.py bzw. scripts/worker_bauen.py) –
 * nur hier aendern.
 *
 * Ablauf je Liga (Liga 1, Liga 2, ggf. Liga 3):
 *   offen -> auslosung (Losung 1: jeder Manager bekommt eine Nummer, Losung 2: aus den Nummern
 *   wird die Pick-Reihenfolge gezogen) -> bereit -> laeuft (Live-Draft) -> fertig
 *
 * Regeln:
 *  - Snake-Draft, `runden` Runden.
 *  - Live-Draft: die Admins tragen die Picks ein, immer fuer den naechsten offenen Pick.
 *  - Pickzeit je Runde aus `pickzeit_sekunden` (z. B. [90, 90, 90, 90, 180, 180]). Die Uhr ist nur
 *    Anzeige: laeuft sie ab, wird der Pick rot ("Zeit um"), weiter geht es, wenn eingetragen ist.
 *    Waehrend einer Pause steht die Uhr.
 *  - Max. `max_je_verein` Spieler je Verein; manuell eingetragene Spieler zaehlen nicht mit und
 *    kosten 0 Euro.
 *  - Budget `budget`, ins Minus bis `minus_quote` (z. B. 0.33) des Kaderwerts (Kickbase-Regel).
 *  - Ein Spieler kann in jeder Liga einmal gedraftet werden (die Ligen sind unabhaengig).
 */
var DraftLogik = (function () {
  "use strict";
  var MIN = 60000, STD = 3600000;

  // ---------------------------------------------------------------- deutsche Zeit (fuer das MW-Update um 22:04)
  var _fmt = null;
  function teile(ms) {
    if (!_fmt) _fmt = new Intl.DateTimeFormat("en-GB", {timeZone: "Europe/Berlin", hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit"});
    var t = {};
    _fmt.formatToParts(new Date(ms)).forEach(function (p) { if (p.type !== "literal") t[p.type] = +p.value; });
    if (t.hour === 24) t.hour = 0;
    return t;
  }
  /* Welche KBL-Tagesliste fuer einen Pick zum Zeitpunkt ms gilt: Kickbase aktualisiert die MW um
   * 22 Uhr (sichtbar ca. 22:04). Die Liste vom Datum S enthaelt die MW ab (S-1) 22:04. */
  function mwStand(ms, e) {
    var g = String((e && e.mw_update) || "22:04").split(":"), grenzeMin = (+g[0]) * 60 + (+g[1] || 0);
    var t = teile(ms), d = new Date(Date.UTC(t.year, t.month - 1, t.day));
    if (t.hour * 60 + t.minute >= grenzeMin) d = new Date(d.getTime() + 24 * STD);
    return d.toISOString().slice(0, 10);
  }

  // ---------------------------------------------------------------- Liga
  function leer() { return {status: "offen", losung: {nummern: {}, folge: [], ziehung: []}, reihenfolge: [], start: null, picks: [], pausen: []}; }
  function liga(d, key) { // Zustand einer Liga aus draft.json (fehlt -> leer)
    d.ligen = d.ligen || {};
    if (!d.ligen[key]) d.ligen[key] = leer();
    var L = d.ligen[key];
    L.losung = L.losung || {nummern: {}, folge: [], ziehung: []};
    L.picks = L.picks || []; L.pausen = L.pausen || []; L.reihenfolge = L.reihenfolge || [];
    return L;
  }

  // ---------------------------------------------------------------- Uhr
  function pausenListe(pausen) {
    return (pausen || []).map(function (p) { return [Date.parse(p.von), p.bis ? Date.parse(p.bis) : Infinity]; });
  }
  function laufzeit(von, bis, pz) { // Zeit zwischen von und bis ohne Pausen
    var summe = Math.max(0, bis - von);
    pz.forEach(function (p) {
      var a = Math.max(von, p[0]), b = Math.min(bis, p[1]);
      if (b > a) summe -= b - a;
    });
    return Math.max(0, summe);
  }
  function pickzeit(e, runde) {
    var l = e.pickzeit_sekunden || [90];
    return (l[Math.min(runde - 1, l.length - 1)] || 90) * 1000;
  }

  // ---------------------------------------------------------------- Picks
  function slots(e, reihenfolge) { // [{nr, runde, platz, m}]
    var r = reihenfolge || [], n = r.length, aus = [];
    for (var runde = 1; runde <= e.runden; runde++) {
      for (var i = 0; i < n; i++) {
        var idx = (e.snake !== false && runde % 2 === 0) ? n - 1 - i : i;
        aus.push({nr: aus.length + 1, runde: runde, platz: i + 1, m: r[idx]});
      }
    }
    return aus;
  }

  /* Stand einer Liga zum Zeitpunkt jetzt (ms).
   * -> {slots, aktuell, naechste, fertig, laeuft, pausiert, rest, dauer} */
  function stand(e, L, jetzt) {
    var pz = pausenListe(L.pausen), picks = {};
    (L.picks || []).forEach(function (p) { picks[p.nr] = p; });
    var liste = slots(e, L.reihenfolge);
    liste.forEach(function (s) { s.pick = picks[s.nr] || null; });
    var offen = liste.filter(function (s) { return !s.pick; });
    var laeuft = L.status === "laeuft" && !!L.start;
    var aktuell = laeuft ? offen[0] || null : null, rest = null, dauer = null;
    if (aktuell) {
      // Uhr startet mit dem letzten Pick davor (bzw. dem Draft-Start)
      var start = Date.parse(L.start);
      (L.picks || []).forEach(function (p) { if (p.nr < aktuell.nr) start = Math.max(start, Date.parse(p.zeit)); });
      dauer = pickzeit(e, aktuell.runde);
      aktuell.start = start;
      rest = dauer - laufzeit(start, jetzt, pz);
    }
    var naechste = aktuell ? offen.slice(1, 4) : [];
    return {slots: liste, aktuell: aktuell, naechste: naechste, fertig: liste.length > 0 && !offen.length, laeuft: laeuft,
      pausiert: pz.some(function (p) { return p[0] <= jetzt && jetzt < p[1]; }), rest: rest, dauer: dauer};
  }

  // Budget: wie viel Marktwert ein Manager hoechstens noch holen darf
  function grenze(e) {
    if (e.budget_hart) return e.budget;
    if (e.minus_quote != null && e.minus_quote < 1) return Math.floor(e.budget / (1 - e.minus_quote));
    return Infinity;
  }
  function kader(L, m) { return (L.picks || []).filter(function (p) { return p.m === m; }); }
  function ausgaben(L, m) { return kader(L, m).reduce(function (a, p) { return a + (p.manuell ? 0 : (p.mw || 0)); }, 0); }
  function spielraum(e, L, m) { return grenze(e) - ausgaben(L, m); }
  function vereinsZahl(L, m, verein) {
    return kader(L, m).filter(function (p) { return !p.manuell && p.verein === verein; }).length;
  }
  function normName(s) {
    return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
  }
  function vergeben(L, pick) {
    return (L.picks || []).some(function (p) {
      if (pick.pid && p.pid) return String(p.pid) === String(pick.pid);
      return normName(p.name) === normName(pick.name) && (!p.pid || !pick.pid);
    });
  }

  /* Prueft einen Pick fuer den naechsten offenen Pick der Liga.
   * pick = {pid?, name, verein, pos, mw, manuell} -> {ok, fehler?, slot?, warnung?} */
  function pruefen(e, L, pick, jetzt) {
    if (L.status !== "laeuft") return {ok: false, fehler: L.status === "fertig" ? "Der Draft dieser Liga ist beendet." : "Der Draft dieser Liga läuft noch nicht."};
    var st = stand(e, L, jetzt), s = st.aktuell;
    if (!s) return {ok: false, fehler: "Kein offener Pick."};
    if (!pick.name) return {ok: false, fehler: "Spielername fehlt."};
    if (vergeben(L, pick)) return {ok: false, fehler: pick.name + " ist in dieser Liga schon vergeben."};
    var max = e.max_je_verein || 3;
    if (!pick.manuell && pick.verein && vereinsZahl(L, s.m, pick.verein) >= max)
      return {ok: false, fehler: "Schon " + max + " Spieler von " + pick.verein + " im Kader."};
    var kosten = pick.manuell ? 0 : (pick.mw || 0), neu = ausgaben(L, s.m) + kosten, warnung = null;
    if (kosten > spielraum(e, L, s.m)) {
      var frei = Math.max(0, spielraum(e, L, s.m));
      return {ok: false, fehler: (e.budget_hart ? "Budget reicht nicht" : "Mehr als " + Math.round((e.minus_quote || 0) * 100) + " % des Kaderwerts im Minus") +
        " – maximal noch " + (Math.floor(frei / 1e5) / 10).toLocaleString("de-DE") + " Mio. möglich."};
    }
    if (neu > e.budget) warnung = "Im Minus: " + (Math.round((e.budget - neu) / 1e5) / 10).toLocaleString("de-DE") + " Mio.";
    return {ok: true, slot: s, warnung: warnung};
  }

  return {leer: leer, liga: liga, stand: stand, pruefen: pruefen, slots: slots, kader: kader, ausgaben: ausgaben,
    grenze: grenze, spielraum: spielraum, vereinsZahl: vereinsZahl, normName: normName, vergeben: vergeben,
    pickzeit: pickzeit, mwStand: mwStand, laufzeit: laufzeit, pausenListe: pausenListe};
})();
if (typeof module !== "undefined") module.exports = DraftLogik;
