// AUTOMATISCH ERZEUGT von scripts/worker_bauen.py - nicht von Hand aendern.
/* Junkies-Draft – Cloudflare Worker
 *
 * Nimmt Admin-Aktionen von der Draft-Seite entgegen (Auslosung, Start, Picks), prueft PIN + Regeln
 * und speichert alles als draft/draft.json im GitHub-Repo kickbase-bundesliga/Junkies.
 * Zuschauer lesen nur (GET /stand). Picks traegt nur ein Admin ein (Live-Draft).
 *
 * NICHT diese Datei in Cloudflare einfuegen, sondern worker/worker_fertig.js
 * (wird von scripts/worker_bauen.py erzeugt und enthaelt die Draft-Logik).
 *
 * Secrets im Worker (Cloudflare -> Worker -> Settings -> Variables and Secrets):
 *   GITHUB_TOKEN  Fine-grained Token, nur Repo kickbase-bundesliga/Junkies, "Contents: Read and write"
 *   PINS          JSON aus scripts/draft_pins.py: {"admin": {"<name>": "<hash>"}}
 *
 * Endpunkte:
 *   GET  /stand                 -> {einstellungen, teilnehmer, draft, jetzt}
 *   POST /anmelden {pin}        -> {ok, admin}
 *   POST /admin {pin, liga, aktion, ...}
 *        aktion: los1 | los2 (je eine Kugel, mit alle:true alle restlichen) | losung_zurueck | starten |
 *                pick {pid | manuell:{name, verein, pos}} | loeschen {nr} | pause | weiter |
 *                verknuepfen {nr, pid} | liga_zurueck | mw
 */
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



const REPO = "kickbase-bundesliga/Junkies";
const DATEI = "draft/draft.json";
const CONFIG = "config/junkies.json";
const TEILNEHMER = "junkies/daten/draft_teilnehmer.json";
const ERLAUBT = ["https://kickbase-bundesliga.github.io", "http://localhost:8000", "http://127.0.0.1:8000"];
const POS = {"Tor": "TW", "Abwehr": "ABW", "Mittelfeld": "MF", "Sturm": "ST"};

function cors(req) {
  const o = req.headers.get("Origin") || "";
  return {"Access-Control-Allow-Origin": ERLAUBT.includes(o) ? o : ERLAUBT[0],
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin"};
}
function antwort(req, daten, status) {
  return new Response(JSON.stringify(daten), {status: status || 200,
    headers: Object.assign({"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store"}, cors(req))});
}

// ---------------------------------------------------------------- GitHub
async function gh(env, pfad, opt) {
  opt = opt || {};
  const headers = {"Authorization": "Bearer " + env.GITHUB_TOKEN, "Accept": "application/vnd.github+json",
    "User-Agent": "junkies-draft-worker", "X-GitHub-Api-Version": "2022-11-28"};
  if (opt.etag) headers["If-None-Match"] = opt.etag;
  return fetch("https://api.github.com/repos/" + REPO + "/contents/" + pfad + (opt.method ? "" : "?ref=main"), {
    method: opt.method || "GET", headers, body: opt.body ? JSON.stringify(opt.body) : undefined});
}
function b64decode(s) { const bin = atob(s.replace(/\n/g, "")); return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))); }
function b64encode(s) { const b = new TextEncoder().encode(s); let bin = ""; for (const x of b) bin += String.fromCharCode(x); return btoa(bin); }
function limitFehler(r, pfad) {
  const reset = Number(r.headers.get("x-ratelimit-reset") || 0);
  if ((r.status === 403 || r.status === 429) && (r.headers.get("x-ratelimit-remaining") === "0" || r.status === 429)) {
    const uhr = reset ? new Date(reset * 1000).toLocaleTimeString("de-DE", {timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit"}) : "?";
    return new Error("GitHub-Abruflimit erreicht – wieder frei ab ca. " + uhr + " Uhr. Picks bitte solange mitschreiben und danach der Reihe nach eintragen.");
  }
  return new Error("GitHub " + pfad + ": " + r.status);
}

// Bedingte Abrufe (ETag): Antwortet GitHub mit 304 "unveraendert", zaehlt das NICHT gegen das Stundenlimit.
const dateiCache = {};
async function datei(env, pfad, ersatz) {
  const alt = dateiCache[pfad];
  const r = await gh(env, pfad, {etag: alt && alt.etag});
  if (r.status === 304 && alt) return alt;
  if (r.status === 404 && ersatz !== undefined) return {daten: ersatz, sha: null};
  if (!r.ok) {
    if (alt) return alt;           // lieber den letzten bekannten Stand zeigen als einen Fehler
    throw limitFehler(r, pfad);
  }
  const j = await r.json();
  const wert = {daten: JSON.parse(b64decode(j.content)), sha: j.sha, etag: r.headers.get("etag")};
  dateiCache[pfad] = wert;
  return wert;
}

// Einstellungen und Teilnehmer aendern sich waehrend eines Drafts nicht -> 10 Minuten merken.
// Den Draft-Stand hoechstens alle 4 Sekunden bei GitHub nachfragen (und dann meist nur "unveraendert").
let cache = {zeit: 0, wert: null}, statisch = {zeit: 0, e: null, t: null};
async function laden(env, frisch) {
  if (!frisch && cache.wert && Date.now() - cache.zeit < 4000) return cache.wert;
  if (!statisch.e || Date.now() - statisch.zeit > 600000) {
    const [c, t] = await Promise.all([datei(env, CONFIG), datei(env, TEILNEHMER, {})]);
    statisch = {zeit: Date.now(), e: c.daten.draft, t: t.daten};
  }
  const d = await datei(env, DATEI, {ligen: {}, log: []});
  cache = {zeit: Date.now(), wert: {e: statisch.e, t: statisch.t, d: d.daten, sha: d.sha}};
  return cache.wert;
}
async function speichern(env, d, sha, nachricht) {
  const body = {message: nachricht, content: b64encode(JSON.stringify(d, null, 1) + "\n"),
    committer: {name: "junkies-draft", email: "41898282+github-actions[bot]@users.noreply.github.com"}};
  if (sha) body.sha = sha;
  const r = await gh(env, DATEI, {method: "PUT", body});
  if (r.status === 409 || r.status === 422) { cache.zeit = 0; delete dateiCache[DATEI]; return false; } // jemand war schneller -> neu laden und nochmal
  if (!r.ok) {
    const lf = limitFehler(r, DATEI);
    if (lf.message.startsWith("GitHub-Abruflimit")) throw lf;
    throw new Error("Speichern fehlgeschlagen: " + r.status + " " + (await r.text()).slice(0, 200));
  }
  // neuen Stand direkt merken, ohne GitHub nochmal zu fragen
  const j = await r.json().catch(() => null);
  const neuSha = j && j.content && j.content.sha;
  if (neuSha) {
    dateiCache[DATEI] = {daten: d, sha: neuSha, etag: null};
    cache = {zeit: Date.now(), wert: {e: statisch.e || (cache.wert && cache.wert.e), t: statisch.t || (cache.wert && cache.wert.t), d, sha: neuSha}};
  } else { cache.zeit = 0; delete dateiCache[DATEI]; }
  return true;
}

// ---------------------------------------------------------------- Spielerliste (Marktwerte von der KBL-Seite)
let pool = {zeit: 0, liste: null};
async function spieler(e, pid) {
  if (!pool.liste || Date.now() - pool.zeit > 10 * 60000) {
    const r = await fetch(e.spielerliste, {cf: {cacheTtl: 300}});
    if (!r.ok) throw new Error("Spielerliste nicht erreichbar (" + r.status + ")");
    const j = await r.json(), karte = {};
    j.spieler.forEach(z => karte[String(z[0])] = z);
    pool = {zeit: Date.now(), liste: karte, stand: j.stand};
  }
  const z = pool.liste[String(pid)];
  if (!z) return null;
  return {pid: String(z[0]), name: (z[14] ? z[14] + " " : "") + z[1], verein: z[2], pos: POS[z[4]] || z[4], mw: z[5], mw_stand: pool.stand};
}

// ---------------------------------------------------------------- PIN
async function hash(pin) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("junkies-draft:" + String(pin).trim()));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
}
async function adminName(env, pin) {
  const pins = JSON.parse(env.PINS || "{}"), h = await hash(pin);
  for (const [n, a] of Object.entries(pins.admin || {})) if (a === h) return n;
  return null;
}
const fehlversuche = new Map();
function gesperrt(ip) { const f = fehlversuche.get(ip); return f && f.n >= 8 && Date.now() - f.t < 10 * 60000; }
function fehlschlag(ip) { const f = fehlversuche.get(ip) || {n: 0, t: 0}; f.n = Date.now() - f.t > 10 * 60000 ? 1 : f.n + 1; f.t = Date.now(); fehlversuche.set(ip, f); }

// ---------------------------------------------------------------- Zufall (gleichverteilt, crypto)
function zufall(n) {
  const max = Math.floor(4294967296 / n) * n, a = new Uint32Array(1);
  let x;
  do { crypto.getRandomValues(a); x = a[0]; } while (x >= max);
  return x % n;
}

// ---------------------------------------------------------------- MW nachtragen (Picks nach dem 22:04-Update)
const MW_CSV = "https://raw.githubusercontent.com/kickbase-bundesliga/kickbase-bundesliga.github.io/main/marktwerte/bundesliga/";
let letzteKorrektur = 0;
async function tagesliste(datum) {
  const r = await fetch(MW_CSV + datum + ".csv", {cf: {cacheTtl: 300}});
  if (!r.ok) return null;
  const karte = {};
  (await r.text()).split(/\r?\n/).slice(1).forEach(z => { const f = z.split(";"); if (f.length >= 6) karte[f[0]] = +f[5]; });
  return karte;
}
async function mwNachtragen(env) {
  if (Date.now() - letzteKorrektur < 5 * 60000) return;
  letzteKorrektur = Date.now();
  for (let versuch = 0; versuch < 3; versuch++) {
    const {d, sha} = await laden(env, true);
    const listen = {}, texte = [];
    for (const [key, L] of Object.entries(d.ligen || {})) {
      for (const p of (L.picks || []).filter(p => p.mw_vorlaeufig && p.mw_soll && p.pid)) {
        if (!(p.mw_soll in listen)) listen[p.mw_soll] = await tagesliste(p.mw_soll);
        const l = listen[p.mw_soll], neu = l && l[String(p.pid)];
        if (neu == null) continue;
        texte.push(key + " Pick " + p.nr + " " + p.name + ": " + (p.mw / 1e6).toFixed(2) + " → " + (neu / 1e6).toFixed(2) + " Mio.");
        p.mw_alt = p.mw; p.mw = neu; p.mw_stand = p.mw_soll; delete p.mw_vorlaeufig;
      }
    }
    if (!texte.length) return;
    d.log = d.log || [];
    d.log.push({zeit: new Date().toISOString(), admin: "System", text: "MW nach 22:04-Update angepasst – " + texte.join("; ")});
    if (await speichern(env, d, sha, "Draft: MW nachgetragen (" + texte.length + ")")) return;
  }
}

// ---------------------------------------------------------------- Aktionen
function ligaEinst(e, key) { return (e.ligen || []).find(l => l.key === key); }

async function aktion(env, b, admin) {
  for (let versuch = 0; versuch < 4; versuch++) {
    const {e, t, d, sha} = await laden(env, true);
    const lc = ligaEinst(e, b.liga);
    if (!lc) return {ok: false, fehler: "Unbekannte Liga."};
    const L = DraftLogik.liga(d, b.liga), tn = (t.ligen || {})[b.liga] || [], jetzt = Date.now(), iso = new Date(jetzt).toISOString();
    const nameVon = m => (tn.find(x => x.id === m) || {}).name || m;
    let text, ergebnis = {};

    if (b.aktion === "los1") {
      if (!["offen", "auslosung"].includes(L.status)) return {ok: false, fehler: "Losung 1 ist schon abgeschlossen."};
      if (!t.endgueltig && !e.teilnehmer_vorlaeufig_erlaubt) return {ok: false, fehler: "Die Teilnehmer stehen noch nicht fest (Hinrunde noch nicht endgültig abgerechnet)."};
      if (tn.length < 2) return {ok: false, fehler: "Zu wenige Teilnehmer in dieser Liga."};
      const ohne = tn.filter(x => !(x.id in L.losung.nummern));
      if (!ohne.length) return {ok: false, fehler: "Alle haben schon eine Nummer."};
      const frei = [];
      for (let i = 1; i <= tn.length; i++) if (!Object.values(L.losung.nummern).includes(i)) frei.push(i);
      const anzahl = b.alle ? ohne.length : 1, gezogen = [];
      for (let k = 0; k < anzahl; k++) {
        const nr = frei.splice(zufall(frei.length), 1)[0];
        L.losung.nummern[ohne[k].id] = nr; L.losung.folge.push(ohne[k].id);
        gezogen.push(ohne[k].name + " → Nr. " + nr);
      }
      L.status = "auslosung"; L.losung.teilnehmer = tn.map(x => x.id);
      text = "Losung 1: " + gezogen.join(", ");
    } else if (b.aktion === "los2") {
      const tnIds = L.losung.teilnehmer || tn.map(x => x.id);
      if (L.status !== "auslosung" || Object.keys(L.losung.nummern).length < tnIds.length) return {ok: false, fehler: "Erst Losung 1 abschließen."};
      const nachNr = {};
      Object.entries(L.losung.nummern).forEach(([m, nr]) => nachNr[nr] = m);
      const frei = Object.keys(nachNr).map(Number).filter(nr => !L.losung.ziehung.includes(nr)).sort((a, b) => a - b);
      if (!frei.length) return {ok: false, fehler: "Reihenfolge steht schon."};
      const anzahl = b.alle ? frei.length : 1, gezogen = [];
      for (let k = 0; k < anzahl; k++) {
        const nr = frei.splice(zufall(frei.length), 1)[0];
        L.losung.ziehung.push(nr);
        gezogen.push("Pick " + L.losung.ziehung.length + " → Nr. " + nr + " (" + nameVon(nachNr[nr]) + ")");
      }
      if (!frei.length) { L.reihenfolge = L.losung.ziehung.map(nr => nachNr[nr]); L.status = "bereit"; }
      text = "Losung 2: " + gezogen.join(", ");
    } else if (b.aktion === "losung_zurueck") {
      if (!["auslosung", "bereit"].includes(L.status)) return {ok: false, fehler: "Nur vor dem Draft-Start möglich."};
      L.losung = {nummern: {}, folge: [], ziehung: []}; L.reihenfolge = []; L.status = "offen";
      text = "Auslosung zurückgesetzt";
    } else if (b.aktion === "starten") {
      if (L.status !== "bereit") return {ok: false, fehler: "Erst die Reihenfolge auslosen."};
      L.status = "laeuft"; L.start = iso; L.pausen = [];
      text = "Draft gestartet";
    } else if (b.aktion === "pick") {
      if (L.status !== "laeuft") return {ok: false, fehler: L.status === "fertig" ? "Der Draft dieser Liga ist beendet." : "Der Draft dieser Liga läuft noch nicht."};
      let pick;
      if (b.manuell) {
        const name = String(b.manuell.name || "").trim().slice(0, 60), verein = String(b.manuell.verein || "").trim().slice(0, 40);
        if (!name) return {ok: false, fehler: "Name fehlt."};
        pick = {pid: null, name, verein, pos: String(b.manuell.pos || "").slice(0, 3), mw: 0, manuell: true};
      } else {
        const s = await spieler(e, b.pid);
        if (!s) return {ok: false, fehler: "Spieler nicht in der Spielerliste."};
        pick = Object.assign({manuell: false}, s);
      }
      const p = DraftLogik.pruefen(e, L, pick, jetzt);
      if (!p.ok) return p;
      const st = DraftLogik.stand(e, L, jetzt);
      const eintrag = Object.assign({nr: p.slot.nr, runde: p.slot.runde, m: p.slot.m}, pick, {zeit: iso, von: admin});
      if (st.rest != null && st.rest < 0) eintrag.zeit_ueber = Math.round(-st.rest / 1000);
      if (!pick.manuell) {
        const soll = DraftLogik.mwStand(jetzt, e);
        eintrag.mw_soll = soll;
        if (!pick.mw_stand || pick.mw_stand < soll) eintrag.mw_vorlaeufig = true;
      }
      L.picks = L.picks.concat(eintrag).sort((a, b) => a.nr - b.nr);
      if (DraftLogik.stand(e, L, jetzt).fertig) { L.status = "fertig"; L.ende = iso; }
      text = "Pick " + p.slot.nr + " " + nameVon(p.slot.m) + " – " + pick.name;
      ergebnis = {pick: eintrag, warnung: p.warnung};
    } else if (b.aktion === "loeschen") {
      const p = L.picks.find(x => x.nr === +b.nr);
      if (!p) return {ok: false, fehler: "Pick " + b.nr + " gibt es nicht."};
      L.picks = L.picks.filter(x => x.nr !== +b.nr);
      if (L.status === "fertig") { L.status = "laeuft"; delete L.ende; }
      text = "Pick " + b.nr + " gelöscht (" + p.name + ")";
    } else if (b.aktion === "pause") {
      if (L.status !== "laeuft") return {ok: false, fehler: "Der Draft läuft nicht."};
      if (L.pausen.some(p => !p.bis)) return {ok: false, fehler: "Läuft schon eine Pause."};
      L.pausen.push({von: iso, bis: null});
      text = "Uhr pausiert";
    } else if (b.aktion === "weiter") {
      const p = L.pausen.find(x => !x.bis);
      if (!p) return {ok: false, fehler: "Keine laufende Pause."};
      p.bis = iso; text = "Uhr läuft weiter";
    } else if (b.aktion === "verknuepfen") {
      const p = L.picks.find(x => x.nr === +b.nr);
      if (!p || !p.manuell) return {ok: false, fehler: "Pick " + b.nr + " ist kein manueller Spieler."};
      const s = await spieler(e, b.pid);
      if (!s) return {ok: false, fehler: "Spieler nicht in der Spielerliste."};
      Object.assign(p, {pid: s.pid, kickbase_name: s.name, verein_jetzt: s.verein, pos: s.pos});
      text = "Pick " + b.nr + " verknüpft mit " + s.name + " (bleibt 0 € und ohne Vereinsgrenze)";
    } else if (b.aktion === "liga_zurueck") {
      if (b.bestaetigung !== "ZURÜCK") return {ok: false, fehler: "Bestätigung fehlt."};
      d.ligen[b.liga] = DraftLogik.leer();
      text = "Liga komplett zurückgesetzt (Auslosung und Picks)";
    } else if (b.aktion === "mw") {
      letzteKorrektur = 0; await mwNachtragen(env);
      return {ok: true, text: "MW-Prüfung ausgeführt"};
    } else {
      return {ok: false, fehler: "Unbekannte Aktion."};
    }
    d.log = d.log || [];
    d.log.push({zeit: iso, admin, liga: b.liga, text});
    if (await speichern(env, d, sha, "Draft " + lc.name + " (" + admin + "): " + text.slice(0, 120)))
      return Object.assign({ok: true, text}, ergebnis);
  }
  return {ok: false, fehler: "Gerade viel los – bitte nochmal versuchen."};
}

export default {
  async fetch(req, env, ctx) {
    if (req.method === "OPTIONS") return new Response(null, {headers: cors(req)});
    const url = new URL(req.url), ip = req.headers.get("CF-Connecting-IP") || "?";
    try {
      if (req.method === "GET" && url.pathname === "/stand") {
        if (ctx && ctx.waitUntil) ctx.waitUntil(mwNachtragen(env).catch(() => {}));
        const {e, t, d} = await laden(env, false);
        return antwort(req, {einstellungen: e, teilnehmer: t, draft: d, jetzt: new Date().toISOString()});
      }
      if (req.method !== "POST") return antwort(req, {ok: false, fehler: "Nicht gefunden."}, 404);
      if (gesperrt(ip)) return antwort(req, {ok: false, fehler: "Zu viele falsche PINs – in 10 Minuten nochmal."}, 429);
      const b = await req.json().catch(() => ({}));
      const admin = await adminName(env, b.pin);
      if (!admin) { fehlschlag(ip); return antwort(req, {ok: false, fehler: "PIN falsch."}, 403); }
      if (url.pathname === "/anmelden") return antwort(req, {ok: true, admin});
      if (url.pathname === "/admin") {
        const r = await aktion(env, b, admin);
        return antwort(req, r, r.ok ? 200 : 409);
      }
      return antwort(req, {ok: false, fehler: "Nicht gefunden."}, 404);
    } catch (err) {
      return antwort(req, {ok: false, fehler: String(err.message || err)}, 500);
    }
  }
};
