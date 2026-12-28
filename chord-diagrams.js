/* Guitar chord diagrams (offline, no dependencies).
   ChordDiagram.shapes("Bb7/Db") -> [{frets, base, barre, fingers}, ...], easiest
   first; [] when the name is no chord. ChordDiagram.svg(shape) -> SVG markup.
   ChordDiagram.notes("Bb7/Db") -> ["Bb","D","F","Ab"].

   Grips are FOUND, not listed: the chord's notes are worked out from its name,
   then every grip a hand can hold is tried on the neck. So any chord has a
   diagram, a slash chord really has its bass at the bottom, and a wrong grip
   cannot be shown. The known open grips only decide what comes first. */
(function () {
  "use strict";

  const SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11, H: 11 };
  const semi = (n) => (SEMI[n[0]] + (n[1] === "#" ? 1 : n[1] === "b" ? -1 : 0) + 12) % 12;
  const TUNING = [4, 9, 2, 7, 11, 4]; // E A D G B E

  // name -> { root, bass, third, fifth, seventh, adds } in semitones from the root
  function parse(name) {
    const m = String(name || "").trim().replace(/^\((.*)\)$/, "$1")
      .match(/^([A-H][#b]?)(.*?)(?:\/([A-H][#b]?)m?\d*)?$/);
    if (!m) return null;
    const c = { name: m[1], bassName: m[3] || "", root: semi(m[1]), bass: semi(m[3] || m[1]), third: 4, fifth: 7, seventh: null, adds: [], need: [] };
    let s = m[2].replace(/[(),\s]/g, "");
    const add = (n) => c.adds.push(n);
    const take = (re, f) => {
      const g = s.match(re);
      if (!g) return false;
      s = s.slice(g[0].length);
      f(g);
      return true;
    };
    take(/^m(?!aj)/, () => (c.third = 3));
    take(/^dim(7)?/, (g) => { c.third = 3; c.fifth = 6; if (g[1]) c.seventh = 9; });
    take(/^(?:aug|\+)/, () => (c.fifth = 8));
    const extend = (n, sev) => {
      c.seventh = sev;
      if (n >= 9 && n !== 11) add(2);
      if (n === 11) add(5);
      if (n === 13) { c.adds.pop(); add(9); }
    };
    while (s) {
      const ok =
        take(/^maj(\d+)?/, (g) => g[1] && (+g[1] === 6 ? add(9) : extend(+g[1], 11))) ||
        take(/^sus(\d)?/, (g) => { c.third = null; add(g[1] === "2" ? 2 : 5); }) ||
        take(/^add([#b]?)(\d+)/, (g) => add(step(g[1], +g[2]))) ||
        take(/^(?:no|omit)(\d)/, (g) => (g[1] === "3" ? (c.third = null) : (c.fifth = null))) ||
        take(/^#7/, () => (c.seventh = 11)) ||
        take(/^([#b])5/, (g) => (c.fifth = g[1] === "b" ? 6 : 8)) ||
        take(/^([#b])(\d+)/, (g) => add(step(g[1], +g[2]))) ||
        take(/^\+(\d+)?/, () => (c.fifth = 8)) ||
        take(/^\/9/, () => add(2)) ||
        take(/^6\/?9/, () => { add(9); add(2); }) ||
        take(/^(\d+)/, (g) => {
          const n = +g[1];
          if (n === 5) c.third = null;
          else if (n === 2 || n === 4) { c.third = null; add(n === 2 ? 2 : 5); } // worship "C2", "D4"
          else if (n === 6) add(9);
          else extend(n, 10);
        });
      if (!ok) return null;
    }
    return c;
  }
  const step = (acc, n) => ({ 2: 2, 4: 5, 6: 9, 9: 2, 11: 5, 13: 9 }[n] + (acc === "#" ? 1 : acc === "b" ? -1 : 0) + 12) % 12;

  // every note it may hold, and those it cannot do without
  function tones(c) {
    const all = [0, c.third, c.fifth, c.seventh, ...c.adds].filter((x) => x !== null);
    const need = new Set([c.third, c.seventh, ...c.adds].filter((x) => x !== null));
    if (all.length < 5) need.add(0);
    if (c.fifth !== null && (c.fifth !== 7 || all.length < 4)) need.add(c.fifth);
    const abs = (x) => (x + c.root) % 12;
    return { all: new Set(all.map(abs)), need: [...need].map(abs) };
  }

  // Can a hand hold it, and with which fingers? null = no.
  function hold(frets) {
    const on = frets.map((f, i) => [f, i]).filter((x) => x[0] > 0);
    if (!on.length) return { base: 1, barre: null, fingers: frets.map(() => 0), used: 0 };
    const lo = Math.min(...on.map((x) => x[0])), hi = Math.max(...on.map((x) => x[0]));
    if (hi - lo > 3 || (hi - lo === 3 && lo < 3 && on.length > 3 && !(lo === 1 && on.length < 5))) return null;
    const first = frets.indexOf(lo), last = frets.lastIndexOf(lo);
    // one finger flat across: no open or muted string under it
    const flat = last > first && frets.slice(first).every((f) => f >= lo) && frets.slice(0, first).every((f) => f <= 0);
    const barre = flat && (on.length > 4 || (last === 5 && first < 3 && on.length > 3)) ? { fret: lo, from: first, to: last } : null;
    const rest = barre ? on.filter((x) => x[0] > lo) : on;
    const used = rest.length + (barre ? 1 : 0);
    if (used > 4) return null;
    const fingers = frets.map((f) => (f <= 0 ? 0 : barre && f === lo ? 1 : -1));
    let prev = barre ? 1 : 0;
    rest.sort((a, b) => a[0] - b[0] || a[1] - b[1]).forEach(([f, i], k) => {
      prev = Math.max(prev + 1, Math.min(f - lo + 1, 4 - (rest.length - 1 - k)));
      fingers[i] = prev;
    });
    return { base: hi <= 4 ? 1 : lo, barre, fingers, used, lo, hi };
  }

  // the grips everybody learns first, low E to high e, x = not played
  const KNOWN = new Set(("x32010 x32000 x32310 x32033 332010 032010 x22010 | x02220 x02210 x02020 x02010 x02120 x02200 x02230 x02030 x02222 x02212 x42220 002220 302210 002210 | " +
    "320003 320001 320000 320033 x20003 xx0433 220003 | 022100 022000 020100 020000 021100 022200 020200 422100 022400 x22100 x22000 | " +
    "xx0232 xx0231 xx0212 xx0211 xx0222 xx0230 xx0233 xx0202 xx0201 200232 x00232 x00231 xx0131 | 133211 x33211 x03211 xx3211 xx3210 | x21202 x24442 x24432 224442 | " +
    "x13331 244222 244322 x46654 x46664 466544 x68886 355433 x35543 688766 x02213 x57775 355333 466444 x68876 465544 x24452 x13341 x46674 x2343x 3x3211 xx5343 242222").split(/[\s|]+/).filter(Boolean));
  const code = (f) => f.map((x) => (x < 0 ? "x" : x)).join("");

  const memo = new Map();
  function shapes(name) {
    if (memo.has(name)) return memo.get(name);
    const c = parse(name);
    const out = c ? search(c) : [];
    memo.set(name, out);
    return out;
  }
  function search(c) {
    const t = tones(c);
    const foreign = !t.all.has(c.bass); // "F/G": the G only at the bottom
    const seen = new Map();
    for (let pos = 1; pos <= 9; pos++) {
      const pick = TUNING.map((open) => {
        const o = [-1];
        if (pos < 5) o.push(0);
        for (let f = pos; f < pos + 4; f++) o.push(f);
        return o.filter((f) => f < 0 || t.all.has((open + f) % 12) || (foreign && (open + f) % 12 === c.bass));
      });
      const frets = [];
      const walk = (i, started, gap) => {
        if (i === 6) return void test(frets.slice());
        for (const f of pick[i]) {
          const note = (TUNING[i] + f) % 12;
          if (f >= 0 && !started && note !== c.bass) continue; // the bass comes first
          if (f >= 0 && started && foreign && note === c.bass) continue;
          if (f < 0 && started && gap > 1) continue;
          frets[i] = f;
          walk(i + 1, started || f >= 0, gap + (f < 0 && started ? 1 : 0));
        }
      };
      walk(0, false, 0);
    }
    function test(frets) {
      const k = code(frets);
      if (seen.has(k)) return;
      seen.set(k, null);
      const play = frets.filter((f) => f >= 0).length;
      const power = c.third === null && !c.adds.length && c.seventh === null;
      if (play < (power ? 3 : 4)) return;
      const has = new Set(frets.map((f, i) => (f < 0 ? -1 : (TUNING[i] + f) % 12)));
      if (t.need.some((n) => !has.has(n))) return;
      const h = hold(frets);
      if (!h) return;
      const open = frets.filter((f) => f === 0).length;
      if (open && h.lo > 4) return;
      const firstOn = frets.findIndex((f) => f >= 0);
      const inner = frets.slice(firstOn).filter((f) => f < 0).length - (frets[5] < 0 ? 1 : 0);
      const all = [...t.all].filter((n) => !has.has(n)).length;
      const cost =
        (h.lo || 0) * 1.1 + h.used * 1.2 + (h.barre ? 1 : 0) + (h.used ? h.hi - h.lo : 0) * 0.9 +
        (6 - play) * 0.9 + inner * 3 + (frets[5] < 0 ? 0.6 : 0) + all * 1.5 + (h.lo > 2 ? open * 1.5 : 0) -
        (KNOWN.has(k) ? 12 : 0);
      seen.set(k, { frets, base: h.base, barre: h.barre, fingers: h.fingers, lo: h.lo || 0, cost });
    }
    // the easiest, then other places on the neck
    const best = [];
    for (const s of [...seen.values()].filter(Boolean).sort((a, b) => a.cost - b.cost)) {
      if (best.length && !s.lo) continue; // open strings alone: the first grip, thinned
      if (best.every((b) => Math.abs(b.lo - s.lo) > 1)) best.push(s);
      if (best.length === 4) break;
    }
    return best;
  }

  // the notes by name, spelled from the chord: the third of Gm is Bb, never A#
  function notes(name) {
    const c = parse(name);
    if (!c) return [];
    const LET = "CDEFGAB";
    const at = LET.indexOf(c.name[0] === "H" ? "B" : c.name[0]);
    const spell = (iv, deg) => {
      const l = LET[(at + deg - 1) % 7];
      const off = ((iv + c.root - SEMI[l] + 18) % 12) - 6;
      const n = l + (off === 1 ? "#" : off === -1 ? "b" : "");
      const plain = { Cb: "B", Fb: "E", "B#": "C", "E#": "F" }[n];
      return plain || (Math.abs(off) > 1 ? ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"][(iv + c.root) % 12] : n);
    };
    const DEG = { 1: 2, 2: 2, 3: 2, 5: 4, 6: 4, 8: 6, 9: 6 };
    const list = [spell(0, 1)];
    if (c.third !== null) list.push(spell(c.third, 3));
    if (c.third === null) c.adds.filter((a) => a === 2 || a === 5).forEach((a) => list.push(spell(a, DEG[a])));
    if (c.fifth !== null) list.push(spell(c.fifth, 5));
    if (c.seventh !== null) list.push(spell(c.seventh, 7));
    c.adds.forEach((a) => list.push(spell(a, DEG[a])));
    if (c.bassName) {
      const same = list.find((n) => semi(n) === c.bass) || c.bassName;
      list.unshift(same); // the bass is said first
    }
    return [...new Set(list)];
  }

  // ---- SVG: strings left to right as the neck is seen in a chord book ----
  const L = 30, T = 28, SW = 23, FH = 25;
  function el(tag, attrs, inner) {
    let s = "<" + tag;
    for (const k in attrs) s += " " + k + '="' + attrs[k] + '"';
    return s + (inner != null ? ">" + inner + "</" + tag + ">" : "/>");
  }
  function svg(sh) {
    if (typeof sh === "string") sh = shapes(sh)[0];
    if (!sh) return null;
    const rows = Math.max(4, Math.max(...sh.frets) - sh.base + 1);
    const W = L + SW * 5 + 14, H = T + FH * rows + 20;
    const X = (i) => L + i * SW, Y = (f) => T + (f - sh.base + 0.5) * FH;
    const line = (x1, y1, x2, y2, w, o) => el("line", { x1, y1, x2, y2, stroke: "currentColor", "stroke-width": w, opacity: o, "stroke-linecap": "round" });
    const text = (x, y, size, o, t, extra) => el("text", Object.assign({ x, y, "text-anchor": "middle", "font-size": size, fill: "currentColor", opacity: o }, extra), t);
    let out = "";
    for (let f = 0; f <= rows; f++) out += line(X(0), T + f * FH, X(5), T + f * FH, 1, 0.35);
    for (let i = 0; i < 6; i++) out += line(X(i), T, X(i), T + rows * FH, 1.9 - i * 0.18, 0.5); // thick strings left
    if (sh.base === 1) out += line(X(0) - 0.5, T, X(5) + 0.5, T, 4.5, 1);
    else out += text(L - 12, T + FH * 0.5 + 4, 12, 0.85, sh.base + "fr", { "text-anchor": "end", x: L - 11 });
    if (sh.barre) {
      const x = X(sh.barre.from) - 9;
      out += el("rect", { class: "cd-dot", x, y: Y(sh.barre.fret) - 9, width: X(sh.barre.to) + 9 - x, height: 18, rx: 9 });
      out += el("text", { class: "cd-num", x: X(sh.barre.from), y: Y(sh.barre.fret) + 4.2, "text-anchor": "middle", "font-size": 12 }, 1);
    }
    sh.frets.forEach((f, i) => {
      if (f < 0) out += text(X(i), T - 9, 14, 0.65, "\u00d7");
      else if (!f) out += el("circle", { cx: X(i), cy: T - 13.5, r: 4.4, fill: "none", stroke: "currentColor", "stroke-width": 1.5, opacity: 0.85 });
      else if (!(sh.barre && f === sh.barre.fret)) {
        out += el("circle", { class: "cd-dot", cx: X(i), cy: Y(f), r: 9.5 });
        out += el("text", { class: "cd-num", x: X(i), y: Y(f) + 4.2, "text-anchor": "middle", "font-size": 12 }, sh.fingers[i]);
      }
      out += text(X(i), H - 4, 10, 0.6, "EADGBe"[i]);
    });
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + " " + H + '" width="' + W + '" height="' + H + '" aria-hidden="true">' + out + "</svg>";
  }

  const api = { svg, shapes, notes, code };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.ChordDiagram = api;
})();
