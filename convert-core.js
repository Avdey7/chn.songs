/* convert-core.js - turns a "chords above lyrics" sheet into ChordPro.
   Pure functions, no DOM. Used by converter.html and by the test harness. */
(function (root) {
  "use strict";

  // ===========================================================================
  // THE SONG STANDARD. What counts as a chord, a chord line and a section label
  // is decided here and nowhere else: the song view, the editor, "Format" and
  // converter.html all ask these functions.
  // ===========================================================================

  // ---- chords ----
  const BODY = "(?:m|dim|aug|\\+)?(?:maj)?\\d{0,2}(?:(?:sus|add|maj|no|omit|\\+)\\d{0,2}|(?:[#b]|\\/(?=9))\\d{1,2}|\\((?:sus|add|maj|no|omit|m|[#b+\\d,/ ])+\\))*";
  const CHORD_RE = new RegExp("^[A-H][#b]?" + BODY + "(?:\\/[A-H][#b]?m?\\d{0,2})?$");
  // letters that only look Latin (typed on a Ukrainian or Russian keyboard)
  const LOOKALIKE = { А: "A", В: "B", С: "C", Е: "E", Н: "H", М: "M", м: "m", а: "a", с: "c", е: "e", о: "o" };
  const INVISIBLE = /[\u200b-\u200f\u2060\ufeff\u00ad]/g;
  const NC_RE = /^\(?\s*(?:n\.?\s*c\.?|no\s*chord)\s*\)?$/i;

  // Any spelling of a chord -> the one spelling we show, or null if it is no chord:
  // "D♭/F" "Db\F" "Db/f" "DbMaj7," "Сm7" (Cyrillic С) -> Db/F Db/F Db/F Dbmaj7 Cm7
  function canonChord(tok) {
    let s = String(tok).replace(INVISIBLE, "").trim();
    if (!s) return null;
    if (NC_RE.test(s)) return "N.C.";
    const par = s.match(/^\((.+)\)$/);
    if (par) {
      const c = canonChord(par[1]);
      return c && c !== "N.C." ? "(" + c + ")" : null;
    }
    s = s.replace(/[♭]/g, "b").replace(/[♯＃]/g, "#").replace(/\\/g, "/")
      .replace(/^["'`“”‘’.,;:]+|["'`“”‘’.,;:!?*~…/]+$/g, "")
      .replace(/[АВСЕНМмасео]/g, (c) => LOOKALIKE[c])
      .replace(/\(((?:add|sus)\d{1,2})\)/i, "$1"); // C(add9) = Cadd9
    if (!/^[A-H]/.test(s) || s.length > 18) return null;
    if (CHORD_RE.test(s)) return s;
    // same chord, other spelling
    const m = s.match(/^([A-H][#b]?)(.*?)(?:\/([A-Ha-h])([#b]?)(m?\d{0,2}))?$/);
    if (!m) return null;
    const body = m[2]
      .replace(/^(?:Major|major|MAJ|Maj|Ma|ma(?!j)|M|Δ|△)(?=\d|$)/, (x, at, all) => (all.length > x.length || /[Δ△]/.test(x) ? "maj" : ""))
      .replace(/^maj$/, /[Δ△]/.test(m[2]) ? "maj7" : "")
      .replace(/^(?:minor|MIN|Min|min|Mi|mi|-)/, "m")
      .replace(/(^|[^a-z])(?:Maj|MAJ|M)(?=\d)/g, "$1maj")
      .replace(/sus|add|dim|aug/gi, (x) => x.toLowerCase())
      .replace(/^(?:[°º]|o(?=\d))/, "dim")
      .replace(/^(?:ø|Ø)7?/, "m7b5");
    const out = m[1] + body + (m[3] ? "/" + m[3].toUpperCase() + m[4] + m[5] : "");
    return CHORD_RE.test(out) ? out : null;
  }
  const isChord = (tok) => canonChord(tok) !== null;
  // a chord that cannot be mistaken for a word (unlike "A", "Am", "Em")
  const isSureChord = (c) => /^\(?[A-H](?:[#b]|.*\/[A-H]|m?(?:maj)?\d|m?(?:sus|add)|dim|aug|\+)/.test(c || "");
  // looks meant as a chord although we cannot read it ("Dbx7/F")
  const isChordish = (t) => t.length < 12 && /^[A-H](?:[#b♭♯]|[^\s]*\/[A-Ha-h][#b♭♯]?$|m?\d)/.test(t) && !/[а-яіїєґ]{2}|[a-z]{4}/i.test(t.replace(/major|minor/gi, ""));

  // ---- repeats: 2x, х2, (2x), "3 times", "2 рази", "2р." -> x2 ----
  const REP = "(?:(\\d+)[xх×](?![a-zа-я])|[xх×]\\s*(\\d+)|(\\d+)\\s*(?:times?|раз[аиів]*|р\\.?)(?![a-zа-яіїєґ]))";
  const REP_RE = new RegExp(REP, "i");
  const REP_ONLY = new RegExp("^[(\\[]?\\s*" + REP + "\\s*[)\\]]?$", "i");
  function normRepeat(s) {
    const m = String(s).match(REP_RE);
    return m ? "x" + (m[1] || m[2] || m[3]) : s;
  }

  // ---- chord lines ----
  // bars, beat dots, strum slashes, dashes: they carry no chord
  const DECO_RE = /^[|/.:%~\-–—_…→>,;↓↑\d()]+$/;
  const STAGE_WORDS = /^(?:stop|break|hold|pause|tacet|repeat|times?|and|then|пауза|стоп|потім|потом)$/i;

  // null = these are lyrics. Otherwise every chord with the columns it covers:
  // [{at, end, chord} | {at, end, text}] ("text" = x2, "(hold)": kept, but no chord)
  function readChordLine(line) {
    const src = String(line).replace(/\u00a0/g, " ");
    if (!src.trim() || /^\s*[{*]/.test(src)) return null;
    const got = [];
    let words = 0;
    const re = /\[[^\][]*\]|\([^()]*\)|[^\s[\]|()]+(?:\([^()\s]*\)[^\s[\]|()]*)*|[|[\]()]/g;
    const add = (at, end, chord) => got.push({ at, end, chord });
    const toks = [...src.matchAll(re)].map((m) => ({ t: m[0], at: m.index, end: m.index + m[0].length }));
    const lower = []; // "am", "f#m": chords only if the rest of the line is chords
    for (let i = 0; i < toks.length; i++) {
      const k = toks[i];
      let t = k.t.replace(INVISIBLE, "");
      if (!t) continue;
      const br = t.match(/^\[(.*)\]$/);
      if (br) {
        const many = splitChords(br[1]);
        if (many) many.forEach((c) => add(k.at, k.end, c));
        else if (REP_ONLY.test(br[1])) got.push({ at: k.at, end: k.end, text: normRepeat(br[1]) });
        else if (isChordish(br[1].trim())) add(k.at, k.end, br[1].trim());
        else return null;
        continue;
      }
      if (REP_ONLY.test(t) || (/^\d+$/.test(t) && toks[i + 1] && REP_ONLY.test(t + " " + toks[i + 1].t))) {
        const two = !REP_ONLY.test(t);
        got.push({ at: k.at, end: two ? toks[i + 1].end : k.end, text: normRepeat(two ? t + " " + toks[i + 1].t : t) });
        if (two) i++;
        continue;
      }
      if (DECO_RE.test(t)) {
        // "C /F" is one chord; "G / C /" are beats
        continue;
      }
      // the bass written apart: "Db/ F", "Db /F"
      const nx = toks[i + 1];
      if (/[^/][/\\]$/.test(t) && nx && nx.at - k.end <= 2 && /^[A-H][#b♭♯]?$/.test(nx.t) && canonChord(t.slice(0, -1))) {
        add(k.at, nx.end, canonChord(t + nx.t));
        i++;
        continue;
      }
      const last = got[got.length - 1];
      if (/^[/\\][A-H][#b♭♯]?$/.test(t) && last && last.chord && !last.chord.includes("/") && k.at - last.end <= 2) {
        last.chord += canonChord("C" + t).slice(1);
        last.end = k.end;
        continue;
      }
      const many = splitChords(t);
      if (many) {
        // each keeps its own column, for the word under it
        let from = 0;
        for (const c of many) {
          const at = many.length > 1 ? Math.max(from, t.indexOf(c.replace(/^\(|\)$/g, "").slice(0, 1), from)) : 0;
          add(k.at + at, many.length > 1 ? k.at + at + c.length : k.end, c);
          from = at + c.length;
        }
        continue;
      }
      if (/^\(/.test(t) && t.length > 2) { got.push({ at: k.at, end: k.end, text: t }); words++; continue; }
      if (STAGE_WORDS.test(t)) { got.push({ at: k.at, end: k.end, text: t }); words++; continue; }
      if (/^[a-h][#b]?m(?:aj)?\d?$/.test(t) && canonChord(t[0].toUpperCase() + t.slice(1))) {
        const c = { at: k.at, end: k.end, chord: canonChord(t[0].toUpperCase() + t.slice(1)) };
        got.push(c);
        lower.push(c);
        continue;
      }
      if (isChordish(t)) { add(k.at, k.end, t); continue; }
      return null; // a real word: lyrics
    }
    const chords = got.filter((g) => g.chord);
    if (!chords.length || chords.length === lower.length) return null;
    if (words && chords.length < 2 && !isSureChord(chords[0].chord)) return null;
    return got;
  }
  // one token -> its chords: "Db/F" -> 1, "Db-Gb" / "C,G" / "C→G" -> 2, a word -> null
  function splitChords(t) {
    const one = canonChord(t);
    if (one) return [one];
    const inner = t.match(/^\((.+)\)$/);
    const parts = (inner ? inner[1] : t).split(/[\s,;|→>~–—_…]+|-(?=[A-HАВСЕН])|\.+(?=[A-HАВСЕН])/).filter((x) => x && !DECO_RE.test(x));
    if (!parts.length || (parts.length === 1 && parts[0] === t)) return null;
    const cs = parts.map(canonChord);
    if (cs.some((c) => !c)) return null;
    return inner ? cs.map((c) => "(" + c.replace(/^\(|\)$/g, "") + ")") : cs;
  }
  const isChordLine = (line) => readChordLine(line) !== null;

  // ---- sections ----
  // the word in any language -> its one English name
  const SECTION = {};
  const NAMES = {
    "Intro": "intro вступ вступление вступлення інтро интро",
    "Verse": "verse verses vers verce куплет куплети куплеты заспів запев verš",
    "Pre-Verse": "preverse передкуплет передзаспів предкуплет",
    "Pre-Chorus": "prechorus передприспів предприпев распевка підприспів",
    "Chorus": "chorus choruses chrous chours приспів припев",
    "Alt Chorus": "altchorus alternatechorus alternativechorus",
    "Half-Chorus": "halfchorus", "Half-Verse": "halfverse",
    "Post-Chorus": "postchorus післяприспів послеприпева постприпев",
    "Refrain": "refrain рефрен",
    "Pre-Bridge": "prebridge передбридж передбрідж предбридж",
    "Bridge": "bridge brigde bridges бридж брідж міст мост",
    "Instrumental": "instrumental instrumentals instruments instrument програш проигрыш інструментал инструментал",
    "Interlude": "interlude перехід переход інтерлюдія интерлюдия",
    "Turnaround": "turn turns turnaround",
    "Key Change": "keychange modulation модуляція модуляция",
    "Outro": "outro ending coda фінал финал кінцівка концовка кода аутро закінчення окончание",
    "Tag": "tag тег тэг", "Vamp": "vamp", "Hook": "hook", "Solo": "solo соло",
    "Breakdown": "breakdown", "Channel": "channel", "Spontaneous": "spontaneous спонтанно",
  };
  for (const n in NAMES) NAMES[n].split(" ").forEach((w) => (SECTION[w] = n));
  // everyday words: a label only when nothing else stands on the line
  const WEAK = new Set("turn turns hook channel ending tag solo instrument instruments міст мост фінал финал переход перехід код кода vers".split(" "));
  // words that may stand beside a section name on a line of its own
  const BESIDE = new Set(("repeat again last final first full half end only quiet quietly soft softly slow slowly loud loudly build big down acapella accapella cappella a drums " +
    "band all girls guys men women english ukrainian russian spanish повтор повторити повторить повторяем ще раз еще ещё останній последний фінальний тихо голосно громко знову снова всі все").split(" "));

  // "Куплет 1 (2р.)" -> Verse 1 x2. "REPEAT CHORUS" -> Chorus, note "repeat".
  // null when it is not a section. loose = text already marked as a label
  // ({comment:} or [brackets]), where any other words may stand beside the name.
  function parseLabel(text, loose) {
    let s = String(text).replace(INVISIBLE, "").replace(/\u00a0/g, " ").trim();
    const wrapped = s.match(/^\[([^\][]*)\]$/);
    if (wrapped) s = wrapped[1].trim();
    const notes = [];
    const star = s.indexOf("*");
    if (star === 0) return null;
    if (star > 0) {
      notes.push(...s.slice(star).split("*").map((x) => x.trim()).filter(Boolean));
      s = s.slice(0, star);
    }
    if (!loose && s.length > 60) return null;
    let rep = "";
    const heard = [];
    s = s.replace(/[([{]([^()[\]{}]*)[)\]}]/g, (all, x) => {
      if (/^\s*\d\s*$/.test(x)) return " " + x + " "; // "Chorus (2)" = Chorus 2
      const m = x.trim().match(new RegExp("^" + REP + "[\\s,.;:]*", "i"));
      if (m && !rep) { rep = normRepeat(m[0]); x = x.trim().slice(m[0].length); }
      if (x.trim()) heard.push(x.trim());
      return " ";
    });
    s = s.replace(REP_RE, (x) => { if (rep) return x; rep = normRepeat(x); return " "; });
    if (/[[\]{}|]/.test(s)) return null;
    const words = s.replace(/\bacc?a?pp?ell?a\b/gi, "acapella")
      // (no lookbehind here or anywhere: Safari before 16.4 cannot even load the file)
      .replace(/([a-zа-яіїєґ])[-–—]+(?=\d)/gi, "$1 ")
      .split(/[\s:;,.!=]+|\s*[/+&]\s*(?=[^\d\s])|(?:^|\s)[-–—]+(?=\s|$)/i).filter((w) => w && /[\dа-яіїєґ\w]/i.test(w));
    const key = (w) => {
      let k = w.toLowerCase().replace(/[-–—'’"“”.]/g, "");
      if (/[а-яіїєґ]/.test(k)) k = k.replace(/i/g, "і").replace(/e/g, "е").replace(/o/g, "о").replace(/p/g, "р").replace(/c/g, "с").replace(/a/g, "а").replace(/x/g, "х");
      return k;
    };
    const found = [];
    const rest = [];
    let early = "";
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const two = i + 1 < words.length ? key(w) + key(words[i + 1]) : "";
      if (two && SECTION[two] && !SECTION[key(w)]) { found.push({ base: SECTION[two], num: "", w: two }); i++; continue; }
      const m = key(w).match(/^([^\d]+)(\d+)$/); // "Verse1", "V2"
      const k = m ? m[1] : key(w);
      const short = m && { v: "Verse", ch: "Chorus", pc: "Pre-Chorus", br: "Bridge" }[k];
      if (SECTION[k] || short) { found.push({ base: SECTION[k] || short, num: m ? m[2] : "", w: k }); continue; }
      const n = w.replace(/^#/, "").match(/^\d+[a-d]?(?:\s*[-–/&,]\s*\d+[a-d]?)*$/i);
      const roman = { I: "1", II: "2", III: "3", IV: "4" }[w];
      const ord = w.match(/^(\d)(?:st|nd|rd|th|й|ий|ой)$/i);
      const f = found[found.length - 1];
      if (n || (roman && f) || ord) {
        const v = n ? n[0].replace(/[–/&,]/g, "-") : roman || ord[1];
        if (f && !f.num) { f.num = v; continue; }
        if (!f && !early) { early = v; continue; }
      }
      rest.push(w);
    }
    if (!found.length) return null;
    if (early && !found[0].num) found[0].num = early;
    if (!loose) {
      if (rest.some((w) => !BESIDE.has(key(w)))) return null;
      if (rest.length && found.every((f) => WEAK.has(f.w))) return null;
      if (found.length > 2) return null;
    } else if (rest.length > 3 && !SECTION[key(words[0])] && !SECTION[key(words[0]) + key(words[1] || "")]) return null;
    // "Bridge 1 Tag" is a tag, of bridge 1
    const name = (f) => f.base + (f.num ? " " + f.num : "");
    const tag = found.length > 1 && found.find((f) => f.base === "Tag");
    const main = tag || found[0];
    const others = found.filter((f) => f !== main).map((f) => (tag ? "" : "+ ") + name(f));
    const low = (w) => (/^[A-ZА-ЯІЇЄҐ]{2,}$/.test(w) || BESIDE.has(key(w)) && !/^(?:english|ukrainian|russian|spanish)$/i.test(w) ? w.toLowerCase() : w);
    const all = [...others, rest.map(low).join(" "), ...heard, ...notes].filter(Boolean);
    return { base: main.base, num: main.num, rep, notes: all };
  }
  const labelText = (p) =>
    p.base + (p.num ? " " + p.num : "") + (p.rep ? " " + p.rep : "") + p.notes.map((n) => " *" + n).join("");
  function isHeader(line) {
    const t = String(line).trim();
    return !!t && !isChordLine(t) && parseLabel(t) !== null;
  }
  const headerLabel = (line) => {
    const p = parseLabel(line, true);
    return p ? labelText(p) : line.trim();
  };
  // "Intro: G C D" -> ["Intro", "G C D"]; anything else -> null
  function splitLabelled(line) {
    const m = String(line).match(/^\s*([^:|[\]{}]{2,28}?)\s*(?::|\s(?=\|)|\s-\s)\s*(.+)$/) || String(line).match(/^\s*(\S+(?:\s+\d)?)\s+(.+)$/);
    if (!m || /^\s*[{*]/.test(line) || isChordLine(m[1]) || !parseLabel(m[1])) return null;
    const got = readChordLine(m[2]);
    if (!got) return null;
    const sure = /[:|]/.test(line) || got.filter((g) => g.chord).length > 1;
    return sure ? [m[1], m[2]] : null;
  }

  // ---- German/Slavic note conversion (H->B natural, B->Bb) ----
  function convNote(part) {
    const m = part.match(/^([A-H])(b|#)?(.*)$/);
    if (!m) return part;
    let L = m[1], acc = m[2] || "", rest = m[3] || "";
    if (L === "H") { L = "B"; acc = ""; }
    else if (L === "B" && acc === "") { acc = "b"; }   // bare B -> Bb
    return L + acc + rest;
  }
  function deGerman(sym) { return sym.split("/").map(convNote).join("/"); }

  function mapChord(sym, german) {
    if (sym === "N.C.") return sym;
    const m = sym.match(/^\((.+)\)$/);
    if (m) return "(" + (german ? deGerman(m[1]) : m[1]) + ")";
    return german ? deGerman(sym) : sym;
  }

  // ---- merge a chord line onto the lyric line beneath it ----
  function mergeLines(chordLine, lyricLine, german) {
    const got = readChordLine(chordLine) || [];
    let out = lyricLine.replace(/\s+$/, "");
    // insert right-to-left so earlier indices stay valid
    for (const c of got.filter((g) => g.chord).sort((x, y) => y.at - x.at)) {
      const col = c.at;
      if (col > out.length) { out = out.padEnd(col, " "); }
      out = out.slice(0, col) + "[" + mapChord(c.chord, german) + "]" + out.slice(col);
    }
    // alignment padding was written back into the lyric as inter-word spaces;
    // collapse a run of 2+ spaces right before a chord bracket back to one
    out = out.replace(/ {2,}(\[)/g, " $1");
    // "x2" beside the chords belongs to the line, it used to vanish
    const extra = got.filter((g) => g.text).map((g) => g.text).join(" ");
    return extra ? out + " " + extra : out;
  }

  // ---- chord-only line (intro, turnaround) -> bracket the chords, keep bars ----
  function bracketChordOnly(line, german) {
    let out = "", from = 0;
    for (const g of (readChordLine(line) || []).sort((x, y) => x.at - y.at)) {
      out += line.slice(from, Math.max(from, g.at)) + (g.chord ? "[" + mapChord(g.chord, german) + "]" : g.text);
      from = Math.max(from, g.end);
    }
    return out + line.slice(from);
  }

  // ---- main ----
  function convert(text, opts) {
    opts = opts || {};
    const german = !!opts.german;
    const lines = [];
    for (const l of text.replace(/\r\n?/g, "\n").split("\n")) lines.push(...(splitLabelled(l) || [l]));
    const out = [];

    if (opts.title) out.push("{title: " + opts.title.trim() + "}");
    if (opts.key) out.push("{key: " + opts.key.trim() + "}");
    if (opts.title || opts.key) out.push("");

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) { if (out.length && out[out.length - 1] !== "") out.push(""); continue; }

      if (isHeader(line)) { out.push("{comment: " + headerLabel(line) + "}"); continue; }

      if (isChordLine(line)) {
        const next = lines[i + 1];
        if (next !== undefined && next.trim() && !/^\s*[{*[]/.test(next) && !isChordLine(next) && !isHeader(next)) {
          out.push(mergeLines(line, next, german)); // chords + lyric beneath
          i++;
        } else {
          out.push(bracketChordOnly(line, german)); // chord-only line
        }
        continue;
      }

      out.push(line.trimEnd()); // plain lyric line
    }

    // collapse trailing blanks
    while (out.length && out[out.length - 1] === "") out.pop();
    return out.join("\n");
  }

  // ---- cleanup of pasted text (nbsp, tabs, fences, zero-width, blank runs) ----
  function clean(text) {
    return String(text)
      .replace(/\r\n?/g, "\n")
      .replace(/^```.*$/gm, "")            // drop ``` code fences
      .replace(/[   ]/g, " ") // non-breaking spaces -> space
      .replace(/[​-‍﻿]/g, "") // zero-width chars
      .replace(/\t/g, "    ")
      .replace(/[ \t]+$/gm, "")            // trailing spaces per line
      .replace(/\n{3,}/g, "\n\n");         // collapse big blank runs
  }
  // blank lines only BEFORE a section header, never within a section
  function tidyBlanks(cp) {
    const out = [];
    for (const ln of cp.split("\n")) {
      if (!ln.trim()) continue;
      if (/^\{(?:comment|c|ci)\s*:/i.test(ln.trim()) && out.length) out.push("");
      out.push(ln);
    }
    return out.join("\n");
  }
  const isChordProText = (t) => {
    const s = String(t);
    if (/\{\s*(title|t|key|k|c|comment|start_of|end_of)\b/i.test(s)) return true;
    // A bracket holding a SECTION LABEL ([Chorus], [Bridge], [Verse 1]) is NOT a
    // chord: those appear in ordinary chords-over-lyrics paste and must still go
    // through convert(). buildChordPro already applies this same rule.
    const brackets = s.match(/\[[^\]\n]{1,14}\]/g) || [];
    return brackets.some((b) => isChord(b.slice(1, -1)) && !parseLabel(b));
  };

  // a line that is ONLY chords/decorations with exactly one real chord token
  function isSingleChordLine(line) {
    const got = readChordLine(line);
    return !!got && got.filter((g) => g.chord).length === 1;
  }
  // Heuristic: is this the "mangled website copy" where each chord and each
  // lyric fragment sits on its own line (chords never aligned over lyrics)?
  function looksInterleaved(lines) {
    let single = 0, chordLines = 0, nonEmpty = 0;
    for (const l of lines) {
      if (!l.trim()) continue;
      nonEmpty++;
      if (isChordLine(l)) { chordLines++; if (isSingleChordLine(l)) single++; }
    }
    // lots of single-chord lines, and (almost) every chord line is a lone chord
    return chordLines >= 3 && single / chordLines >= 0.7 && single / nonEmpty >= 0.25;
  }

  // Rebuild interleaved paste into inline ChordPro. Lyric fragments are
  // concatenated verbatim (they carry their own spacing); each lone chord is
  // inserted inline at that point; a new lyric line starts when a fragment
  // begins with a capital letter (line starts are capitalised, mid-line
  // continuations after a chord are lower-case).
  function reconstructInterleaved(text, german) {
    const lines = clean(text).split("\n");
    const out = [];
    let buf = "", hasLyric = false, pending = [];
    // place any held chords into the current line, then reset them
    const placePending = () => {
      for (const sym of pending) {
        if (buf && !/[\s]$/.test(buf) && !/\]$/.test(buf)) buf += " ";
        buf += "[" + sym + "]";
      }
      pending = [];
    };
    const flush = () => {
      placePending();                    // trailing chords stay on this line
      const s = buf.replace(/\s+$/, "");
      if (s) out.push(s);
      buf = ""; hasLyric = false;
    };
    const blankOut = () => { if (out.length && out[out.length - 1] !== "") out.push(""); };
    for (const raw of lines) {
      const line = raw.trim().replace(/\|/g, " | "); // unglue bars from chords
      if (!line.trim()) { flush(); blankOut(); continue; }
      if (isHeader(line.trim())) { flush(); blankOut(); out.push("{comment: " + headerLabel(line.trim()) + "}"); continue; }
      if (isChordLine(line)) {
        const got = readChordLine(line).filter((g) => g.chord);
        const chords = got.length;
        // a full chord-only / bar line (Intro, turnaround): keep as its own line
        if (chords >= 2 || /\|/.test(line)) { flush(); out.push(bracketChordOnly(line, german).replace(/ {2,}/g, " ").trim()); continue; }
        for (const g of got) pending.push(mapChord(g.chord, german)); // hold for the next word
        continue;
      }
      // lyric fragment: a capitalised start begins a new line
      const frag = line.trim();
      if (hasLyric && /^[A-ZА-ЯЁЇІЄҐ]/.test(frag)) {
        // held chords lead the NEW line (a line usually starts on a chord),
        // rather than trailing the previous one
        const s = buf.replace(/\s+$/, ""); if (s) out.push(s); buf = ""; hasLyric = false;
      }
      placePending();                    // held chords attach to THIS word (chord over the syllable)
      if (buf && !/[\s]$/.test(buf) && !/\]$/.test(buf)) buf += " ";
      buf += frag;
      hasLyric = true;
    }
    flush();
    while (out.length && out[out.length - 1] === "") out.pop();
    return out.join("\n");
  }

  // Guess a key from the first chord (root only), for pre-filling the editor.
  function guessKey(text, german) {
    const m = clean(text).match(/(?:^|\s|\|)([A-H](?:#|b)?(?:m|min)?)(?=\s|\/|\||$|[0-9(])/m);
    if (!m) return "";
    let k = german ? deGerman(m[1]) : m[1];
    return k;
  }

  // ---- one entry point: paste anything, get clean ChordPro ----
  // opts: {title, key, german}. Auto-detects ChordPro vs aligned vs interleaved.
  function smartImport(text, opts) {
    opts = opts || {};
    const german = !!opts.german;
    let body;
    const cleaned = clean(text);
    if (isChordProText(cleaned)) {
      body = cleaned.replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, "");
    } else if (looksInterleaved(cleaned.split("\n"))) {
      body = reconstructInterleaved(cleaned, german);
    } else {
      body = convert(cleaned, { german }); // aligned "chords above lyrics"
    }
    const head = [];
    if (opts.title) head.push("{title: " + String(opts.title).trim() + "}");
    const key = opts.key || guessKey(cleaned, german);
    if (key) head.push("{key: " + String(key).trim() + "}");
    // don't duplicate a {title}/{key} the body already carries
    const bodyHasTitle = /\{\s*(title|t)\s*:/i.test(body);
    const bodyHasKey = /\{\s*(key|k)\s*:/i.test(body);
    const heads = head.filter((h) =>
      !(bodyHasTitle && /^\{title/i.test(h)) && !(bodyHasKey && /^\{key/i.test(h)));
    return tidyBlanks((heads.length ? heads.join("\n") + "\n" : "") + body);
  }

  const api = {
    convert, smartImport, guessKey, isChord, isChordLine, isHeader, mergeLines, deGerman,
    canonChord, splitChords, isSureChord, isChordish, readChordLine, parseLabel, labelText, splitLabelled, normRepeat, REP_ONLY,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.ChordConvert = api;
})(typeof window !== "undefined" ? window : globalThis);
