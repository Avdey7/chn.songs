/* ============================================================================
   New Hope Band songbook - app logic. You normally won't need to touch this
   file - add songs in songs.js. Edit the app name on the next line if you like.

   Author: Avdey Axonov
   License: MIT (see LICENSE) - Copyright (c) 2026 Avdey Axonov
   ========================================================================== */
const APP_NAME = "New Hope Band";

(function () {
  "use strict";

  const CS = window.ChordSheetJS;
  const parser = new CS.ChordProParser();
  const formatter = new CS.HtmlDivFormatter();

  // ---- DOM ----
  const $ = (id) => document.getElementById(id);
  const listView = $("list-view"),
    songView = $("song-view");
  const listEl = $("list"),
    countEl = $("count"),
    searchEl = $("search");
  const titleEl = $("song-title"),
    keylineEl = $("keyline"),
    sheetEl = $("sheet");
  const langTabsEl = $("lang-tabs");

  // ---- state ----
  let songs = []; // normalized songs (see normalize())
  let current = null; // open song index
  let vi = 0; // open version index
  let delta = 0; // transpose offset for the open version
  // Capo is about the player, not the song: the song still SOUNDS in the key
  // shown, the chords on screen are the shapes to play. Per song, this device.
  let capo = 0;
  const shift = () => delta - capo; // what the printed chords move by
  const loadKey = () => {
    const it = serviceItem(songs[current]);
    const by = it ? stepsTo(songs[current].versions[vi].key, it.key) : null;
    delta = by !== null ? by : parseInt(store.get(trKey(), "0"), 10) || 0;
    capo = parseInt(store.get("capo:" + songs[current].title, "0"), 10) || 0;
  };
  let listMode = "all"; // "all" | "fav" | "set" | "settings"
  let listScrollY = 0; // remember scroll position in the list
  // The app itself keeps every place. Left to the browser, closing a window (one
  // step back in the history) would throw the song back to where the window opened.
  if ("scrollRestoration" in history) history.scrollRestoration = "manual";
  let currentMatches = []; // songs currently shown in the list (nav source)
  let navList = []; // song objects to swipe through
  let navPos = -1; // position within navList
  let suppressSwipe = false; // true briefly after a set-row hold-drag

  // ---- persistence (localStorage works in a deployed PWA) ----
  const store = {
    get: (k, d) => {
      try {
        const v = localStorage.getItem(k);
        return v === null ? d : v;
      } catch {
        return d;
      }
    },
    set: (k, v) => {
      try {
        localStorage.setItem(k, v);
      } catch {}
    },
  };

  // ---- Supabase: global song catalog shared by the whole team ----
  // The anon key is meant to be public; writes are protected by login + RLS.
  const SB_URL = "https://rryafqahqkgnwfxpvnbt.supabase.co";
  const SB_KEY =
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJyeWFmcWFocWtnbndmeHB2bmJ0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA5Mzk2NzMsImV4cCI6MjA5NjUxNTY3M30.HDgmG4mz35S3t_Kq0b1UbdLqlbQcsNyTByrJCG65Z2w";
  const sbOn = () => !!SB_URL && !!SB_KEY;
  const sbToken = () => store.get("sb_token", "");
  function loggedIn() {
    return !!sbToken() && Date.now() < +store.get("sb_exp", "0");
  }
  function logoutAdmin() {
    store.set("sb_token", "");
    store.set("sb_exp", "0");
    store.set("sb_email", "");
    store.set("sb_refresh", "");
    updateAdminUI();
  }
  function updateAdminUI() {
    const row = $("ed-admin");
    if (!row) return;
    row.classList.toggle("hidden", !sbOn());
    const inn = loggedIn();
    $("ed-status").textContent = inn
      ? "Signed in: " + store.get("sb_email", "admin")
      : "Not signed in";
    $("ed-login").classList.toggle("hidden", inn);
    $("ed-logout").classList.toggle("hidden", !inn);
    // admin write controls are hidden from signed-out readers: a guitarist
    // should never see + / Edit only to discover Save fails. Reflect the
    // session instantly (called on login, logout, and refresh-session resolve).
    // ONE source of truth for admin chrome: a class on <html>, which the
    // pre-paint script in <head> already set from localStorage. CSS keys the +
    // and the padlock off it, so the first painted frame is correct and nothing
    // flashes in either direction.
    document.documentElement.classList.toggle("is-admin", inn);
    const editBtn = $("edit-btn");
    if (editBtn)
      editBtn.classList.toggle("hidden", !inn || current === null || !songs[current].uid);
    // Settings > Editing songs: say who is signed in, and offer the one action
    const la = $("list-auth-btn");
    if (la) {
      la.textContent = inn ? "Sign out" : "Sign in";
      $("auth-title").textContent = inn ? "Signed in" : "Not signed in";
      $("auth-sub").textContent = inn
        ? store.get("sb_email", "admin")
        : "Only editors need to sign in";
    }
  }
  function sbHeaders(extra) {
    return Object.assign(
      { apikey: SB_KEY, "Content-Type": "application/json" },
      extra || {},
    );
  }
  function getGlobalCache() {
    try {
      const a = JSON.parse(store.get("globalsongs", "[]"));
      return Array.isArray(a) ? a : [];
    } catch {
      return [];
    }
  }
  let hasPrevCol = false; // does the songs table have the 'prev' column yet?
  async function refreshGlobal() {
    if (!sbOn()) return;
    try {
      const hdr = { headers: sbHeaders({ Authorization: "Bearer " + (sbToken() || SB_KEY) }) };
      const base = SB_URL + "/rest/v1/songs?order=num&select=";
      // include newer columns, but fall back if they don't exist yet
      let r = await fetch(base + "id,num,title,data,src,tags,prev", hdr);
      hasPrevCol = r.ok;
      if (!r.ok) r = await fetch(base + "id,num,title,data,src,tags", hdr);
      if (!r.ok) r = await fetch(base + "id,num,title,data,src", hdr);
      if (!r.ok) return;
      const newStr = JSON.stringify(await r.json());
      const oldStr = store.get("globalsongs", "");
      store.set("globalsongs", newStr);
      // catalog unchanged since the cache the list was built from -> nothing to
      // rebuild; skip the re-normalize + full list re-render (avoids a flash on
      // every launch). songs.length guard: only skip once the list is built.
      if (newStr === oldStr && songs && songs.length) return;
      const openId =
        current !== null ? songs[current].uid || songs[current].title : null;
      build();
      if (openId !== null) {
        const i = songs.findIndex((s) => (s.uid || s.title) === openId);
        if (i >= 0) current = i; // keep the open song valid after rebuild
      }
      renderList();
      syncNav(); // keep the swipe sequence pointing at the new song objects
      restoreOpen(); // open the pre-refresh song once the catalog has loaded
    } catch {
      /* offline -> keep cached copy */
    }
  }
  function storeSession(d, email, remember) {
    store.set("sb_token", d.access_token || "");
    store.set("sb_exp", String(Date.now() + (d.expires_in || 3600) * 1000));
    if (email != null) store.set("sb_email", email);
    if (remember && d.refresh_token) store.set("sb_refresh", d.refresh_token);
  }
  async function adminLogin(email, password, remember) {
    try {
      const r = await fetch(SB_URL + "/auth/v1/token?grant_type=password", {
        method: "POST",
        headers: sbHeaders(),
        body: JSON.stringify({ email, password }),
      });
      if (!r.ok) return false;
      const d = await r.json();
      if (!remember) store.set("sb_refresh", "");
      storeSession(d, email || "", remember);
      return !!d.access_token;
    } catch {
      return false;
    }
  }
  // "remember me": use the stored refresh token to get a fresh access token
  // Supabase ROTATES refresh tokens: each one is single-use. Two overlapping
  // refreshes (boot restore + an ensureAuth from a save) meant the second sent
  // an already-spent token, got a 400, and the handler below cleared
  // sb_refresh -- silently ending a "remember me" session for good. Every
  // caller now shares one in-flight request.
  let refreshInFlight = null;
  function refreshSession() {
    if (refreshInFlight) return refreshInFlight;
    refreshInFlight = doRefreshSession().finally(() => {
      refreshInFlight = null;
    });
    return refreshInFlight;
  }
  async function doRefreshSession() {
    const rt = store.get("sb_refresh", "");
    if (!rt) return false;
    try {
      const r = await fetch(SB_URL + "/auth/v1/token?grant_type=refresh_token", {
        method: "POST",
        headers: sbHeaders(),
        body: JSON.stringify({ refresh_token: rt }),
      });
      if (!r.ok) {
        if (r.status === 400) store.set("sb_refresh", ""); // revoked
        return false;
      }
      const d = await r.json();
      if (!d.access_token) return false;
      storeSession(d, null, true);
      return true;
    } catch {
      return false;
    }
  }
  // valid access token, refreshing first if needed
  async function ensureAuth() {
    if (sbToken() && Date.now() < +store.get("sb_exp", "0")) return true;
    return await refreshSession();
  }
  // disabled/loading state for the login submit while the request is in flight
  // (prevents a double submit on a slow network). 44px target preserved.
  function setLoginBusy(busy) {
    const btn = $("login-go");
    if (!btn) return;
    btn.disabled = busy;
    btn.textContent = busy ? "Signing in\u2026" : "Log in";
    $("login-pass").disabled = busy;
    $("login-email").disabled = busy;
  }
  // ---- windows over the page: one rule for all of them -------------------------
  // While any window is open the page behind it stands still, and the phone's Back
  // closes the top window and nothing else. A window calls windowsChanged() right
  // after it shows or hides itself.
  const shown = (id) => !$(id).classList.contains("hidden");
  const WINDOWS = [
    // topmost first
    { open: () => shown("ask"), close: () => $("ask-cancel").click() },
    { open: () => shown("login"), close: () => $("login-cancel").click() },
    { open: () => shown("share"), close: () => closeShare() },
    { open: () => shown("track"), close: () => closeTrack() },
    { open: () => shown("link"), close: () => closeLink() },
    // "beside": it lies next to the song, which stays alive and may be scrolled
    { open: () => shown("chordpop"), close: () => closeChordPop(), beside: true },
    { open: () => shown("set-menu"), close: () => closeSetMenu() },
    { open: () => fabWrap.classList.contains("open"), close: () => closeControls() },
  ];
  const topWindow = () => WINDOWS.find((w) => w.open());
  // One spare history entry sits on top while a window is open, so Back has
  // something to take. It is given back once the last window has closed.
  let spare = false, // the spare entry is on top of the history
    giving = false, // our own history.back() is on its way
    giveTimer = null,
    afterGiving = null;
  function windowsChanged() {
    const any = !!topWindow();
    const behind = ["ask", "login", "share", "track", "link", "editor", "placer"].some(shown);
    document.documentElement.classList.toggle("noscroll", behind);
    $("scrim-song").classList.toggle("hidden", !fabWrap.classList.contains("open"));
    $("scrim-list").classList.toggle("hidden", !shown("set-menu"));
    const hold = behind || WINDOWS.some((w) => !w.beside && w.open());
    if (hold) document.addEventListener("touchmove", holdPage, { passive: false });
    else document.removeEventListener("touchmove", holdPage, { passive: false });
    clearTimeout(giveTimer);
    if (any && !spare) {
      if (giving) afterGiving = windowsChanged;
      else {
        history.pushState({ win: 1 }, "");
        spare = true;
      }
    } else if (!any && spare) {
      // a moment later: one window often opens the next
      giveTimer = setTimeout(() => {
        spare = false;
        giving = true;
        history.back();
      }, 40);
    }
  }
  // a new page (song, editor) takes the place of a spare entry nobody needs
  function enterPage(state) {
    clearTimeout(giveTimer);
    if (giving) return (afterGiving = () => history.pushState(state, ""));
    if (spare && !topWindow()) {
      history.replaceState(state, "");
      spare = false;
    } else history.pushState(state, "");
  }
  // leave n pages, together with a spare entry that may lie on top
  function leavePage(n) {
    clearTimeout(giveTimer);
    if (giving) return (afterGiving = () => leavePage(n));
    if (spare) n++;
    spare = false;
    history.go(-n);
  }
  // true: this Back belonged to a window, the page has nothing to do
  function backTakenByWindow() {
    if (giving) {
      giving = false;
      const f = afterGiving;
      afterGiving = null;
      if (f) f();
      return true;
    }
    if (!spare) return false;
    spare = false;
    clearTimeout(giveTimer);
    const w = topWindow();
    if (w) {
      w.close();
      windowsChanged();
    } else history.back(); // it had just closed: this Back was meant for the page
    return true;
  }
  // A finger may only scroll what can scroll inside the window it is on. (iOS moves
  // the page behind a fixed window even when the page is set to overflow: hidden.)
  let holdX = 0,
    holdY = 0;
  document.addEventListener(
    "touchstart",
    (e) => {
      holdX = e.touches[0].clientX;
      holdY = e.touches[0].clientY;
    },
    { passive: true },
  );
  function holdPage(e) {
    if (!e.cancelable) return;
    if (e.touches.length > 1) return e.preventDefault();
    const dx = e.touches[0].clientX - holdX,
      dy = e.touches[0].clientY - holdY;
    const across = Math.abs(dx) > Math.abs(dy);
    for (let el = e.target; el && el !== document.body && el.nodeType === 1; el = el.parentElement) {
      const s = getComputedStyle(el);
      if (across) {
        if (/auto|scroll/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 1) return;
      } else if (/auto|scroll/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 1) {
        const top = el.scrollTop <= 0,
          end = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
        if (!(dy > 0 && top) && !(dy < 0 && end)) return;
      }
    }
    e.preventDefault();
  }
  // masked login dialog -> resolves true if signed in
  function promptLogin() {
    return new Promise((resolve) => {
      const ov = $("login");
      $("login-email").value = store.get("sb_email", "");
      $("login-pass").value = "";
      const err = $("login-err");
      err.hidden = true;
      err.textContent = "";
      setLoginBusy(false);
      ov.classList.remove("hidden");
      windowsChanged();
      setTimeout(() => $("login-email").focus(), 0); // autofocus email field
      const finish = (ok) => {
        setLoginBusy(false);
        ov.classList.add("hidden");
        windowsChanged();
        $("login-go").removeEventListener("click", go);
        $("login-cancel").removeEventListener("click", cancel);
        ov.removeEventListener("keydown", onKey);
        const pw = $("login-toggle");
        if (pw) pw.removeEventListener("click", togglePw);
        resolve(ok);
      };
      const fail = () => {
        err.hidden = false;
        err.textContent =
          "Sign-in failed. Check your email and password, and that you are online.";
        setLoginBusy(false);
      };
      const go = async () => {
        if ($("login-go").disabled) return; // already in flight - no double submit
        setLoginBusy(true);
        err.hidden = true;
        const ok = await adminLogin(
          $("login-email").value.trim(),
          $("login-pass").value,
          $("login-remember").checked,
        );
        if (!ok) return fail();
        updateAdminUI(); // reveal admin controls the moment the session lands
        finish(true);
      };
      const togglePw = () => {
        const inp = $("login-pass");
        const show = inp.type === "password";
        inp.type = show ? "text" : "password";
        $("login-toggle").setAttribute("aria-pressed", String(show));
        $("login-toggle").setAttribute(
          "aria-label",
          show ? "Hide password" : "Show password",
        );
      };
      const cancel = () => finish(false);
      const onKey = (e) => {
        if (e.key === "Enter") go();
        if (e.key === "Escape") { e.preventDefault(); cancel(); }
      };
      $("login-go").addEventListener("click", go);
      $("login-cancel").addEventListener("click", cancel);
      ov.addEventListener("keydown", onKey);
      $("login-toggle").addEventListener("click", togglePw);
    });
  }
  // write (insert if no id, else update); returns {ok} or {needLogin}
  // short numeric ids filter by num, legacy uuids by id
  const sbFilter = (v) => (/^\d+$/.test(String(v)) ? "num=eq." : "id=eq.") + v;
  // Every write ends in one of three answers: ok, needLogin, or not ok. It never
  // throws (a dropped connection used to leave Save doing nothing at all), and it
  // asks for the changed row back: with row security on, a change that touched
  // NOTHING still answers "success", which would have read as saved.
  async function sbSend(method, id, row) {
    if (!(await ensureAuth())) return { needLogin: true };
    try {
      const r = await fetch(
        SB_URL + "/rest/v1/songs?" + (id ? sbFilter(id) + "&" : "") + "select=id",
        {
          method,
          headers: sbHeaders({
            Authorization: "Bearer " + sbToken(),
            Prefer: "return=representation",
          }),
          body: row ? JSON.stringify(row) : undefined,
        },
      );
      if (r.status === 401) {
        store.set("sb_token", "");
        return { needLogin: true };
      }
      if (!r.ok) return { ok: false };
      const rows = await r.json();
      return { ok: Array.isArray(rows) && rows.length > 0 };
    } catch {
      return { ok: false };
    }
  }
  const sbWrite = (row, id) => sbSend(id ? "PATCH" : "POST", id, row);
  const sbDelete = (id) => sbSend("DELETE", id);

  // ---- helpers ----
  // strip diacritics so search is accent-insensitive: "gloria" finds "Glória",
  // "cafe" finds "Café" (and Cyrillic combining marks like й→и, ї→і normalize).
  // Distinct Cyrillic letters (и vs і) are left alone. Applied to both the
  // stored search text and the query.
  function deaccent(s) {
    return s.normalize("NFD").replace(/[̀-ͯ]/g, "");
  }
  function plainText(raw) {
    return raw
      .replace(/\{[^}]*\}/g, " ")
      .replace(/\[[^\]]*\]/g, "")
      .replace(/\s+/g, " ")
      .toLowerCase();
  }

  // ---- universal formatting -------------------------------------------------
  // Every song is shown to ONE standard, whatever way it was typed: sections by
  // their English names, chords in one spelling and always in the chord row.
  // What a chord or a section IS lives in convert-core.js, shared with the editor.
  const STD = window.ChordConvert;
  const { canonChord, readChordLine, parseLabel, labelText } = STD;
  const CHORUS_NAMES = new Set(["Chorus", "Alt Chorus", "Half-Chorus", "Post-Chorus", "Refrain"]);
  const asRow = (got) => got.map((g) => (g.chord ? "[" + g.chord + "]" : g.text)).join(" ");

  // one line of words and chords -> one or two lines to the standard
  function transformLine(line) {
    let l = line
      // a bracket lost while typing: "C]" or "[G/B word"
      .replace(/(^|[\s\]])([^\s[\]]+)\]/g, (all, a, c) => (canonChord(c) ? a + "[" + c + "]" : all))
      .replace(/\[([^\s[\]]+)(?=\s|$)/g, (all, c) => (canonChord(c) ? "[" + c + "]" : all))
      // one spelling; two chords in one bracket become two
      .replace(/\[([^\][]*)\]/g, (all, c) => {
        const many = STD.splitChords(c);
        return many ? many.map((x) => "[" + x + "]").join("") : all;
      });
    // A chord row glued onto the next chord row as if that one were words:
    // "[B]Bb7/[A/Db]Db" was "B  A/Db" above "Bb7/Db". Give both rows back.
    if (/\][^\s[\]]/.test(l)) {
      const under = readChordLine(l.replace(/\[[^\][]*\]/g, ""));
      if (under && under.some((g) => STD.isSureChord(g.chord)))
        return [(l.match(/\[[^\][]*\]/g) || []).join(" "), asRow(under)];
    }
    const got = readChordLine(l);
    if (got) return [asRow(got)];
    if (l.includes("[")) {
      // a chord left without brackets beside others that have them
      l = l.replace(/(^|\s)([A-HАВСЕН][^\s[\]]*)(?=\s|$|\[)/g, (all, a, w) => {
        const c = canonChord(w);
        return c && STD.isSureChord(c) && !/^[A-H]\d+$/.test(c) ? a + "[" + c + "]" : all;
      });
    }
    // a space right after a chord, before a word, shifts the chord off the
    // word; collapse it (but keep "[G] [C]" gaps on chord-only lines).
    // Only when the chord stands on its own (preceded by start/space), e.g.
    // "me [G] close" -> "me [G]close". When the chord is glued to the previous
    // word ("me[G] close"), the following space is a real word gap - keep it,
    // otherwise the words merge ("meclose").
    return [l.replace(/(^|\s)(\[[^\]]*\])\s+(?=[^\s[{])/g, "$1$2")];
  }
  // what a line is: a section (its label), a note, or null = words and chords.
  // A {comment:} or [brackets] was marked as a label by hand, so more is allowed.
  function readLabel(t) {
    const comm = t.match(/^\{(?:comment|c|ci)\s*:\s*(.+?)\}$/i);
    const inside = comm ? comm[1].trim() : /^(?:\s*\[[^\][]*\]\s*)+$/.test(t) && !readChordLine(t) ? t.replace(/[\][]+/g, " ").trim() : null;
    const own = inside !== null ? inside : t;
    if (!own || (inside === null && /^\{/.test(t))) return null;
    if (own.startsWith("*")) return { note: own.replace(/^\*+\s*/, "") };
    if (STD.REP_ONLY.test(own)) return { note: STD.normRepeat(own) };
    if (inside === null && readChordLine(own)) return null;
    const p = parseLabel(own, inside !== null);
    if (p) return { label: labelText(p), base: p.base };
    if (inside === null) return null;
    // no section we know: a short name stays a name, a sentence is a note
    return own.split(/\s+/).length <= 3 ? { label: own, base: "" } : { note: own };
  }

  function standardize(text) {
    const src = [];
    for (const l of String(text).replace(/\r\n?/g, "\n").replace(/[\u200b-\u200d\u2060\ufeff]/g, "").split("\n")) {
      const comm = l.trim().match(/^\{(?:comment|c|ci)\s*:\s*(.+?)\}$/i);
      const two = STD.splitLabelled(comm ? comm[1] : l); // "Intro: G C D"
      if (two) src.push("{comment: " + two[0] + "}", two[1]);
      else src.push(l);
    }
    const out = []; // finished lines; a blank goes in before every label
    let chorus = false;
    const endChorus = () => {
      if (!chorus) return;
      chorus = false;
      if (/^\{start_of_chorus\}$/.test(out[out.length - 1])) out.pop();
      else out.push("{end_of_chorus}");
    };
    const words = (l) => l && l.trim() && !/^\s*[{*]/.test(l) && !l.includes("[") && !readChordLine(l) && !readLabel(l.trim());
    for (let i = 0; i < src.length; i++) {
      const t = src[i].trim();
      if (!t) continue; // blank lines only BETWEEN sections, never inside one
      if (/^\{(?:start_of|end_of|soc|eoc|sov|eov|sob|eob)/i.test(t)) {
        // our own marks are drawn from the labels; a chorus marked by hand
        // without a label still is one
        const start = /^\{(?:start_of_chorus|soc)\b/i.test(t);
        if (start && !chorus) {
          if (out.length) out.push("");
          out.push("{start_of_chorus}");
          chorus = true;
        } else if (/^\{(?:end_of_chorus|eoc)\b/i.test(t)) endChorus();
        continue;
      }
      const got = readLabel(t);
      if (got && got.label !== undefined) {
        endChorus();
        // notes right under a label stand beside it
        let label = got.label;
        while (i + 1 < src.length && src[i + 1].trim().startsWith("*"))
          label += " *" + src[++i].trim().replace(/^\*+\s*/, "");
        if (out.length) out.push("");
        out.push("{comment: " + label + "}");
        if (CHORUS_NAMES.has(got.base)) {
          out.push("{start_of_chorus}");
          chorus = true;
        }
        continue;
      }
      if (got) {
        out.push("{comment: *" + got.note + "}");
        continue;
      }
      if (/^\{/.test(t)) {
        out.push(src[i]);
        continue;
      }
      // chords typed above their words and never joined: join them now
      if (!t.includes("[") && readChordLine(src[i]) && words(src[i + 1])) {
        out.push(...transformLine(STD.mergeLines(src[i], src[i + 1])));
        i++;
        continue;
      }
      out.push(...transformLine(src[i]));
    }
    endChorus();
    return out.join("\n");
  }

  // What in this song still does not fit the standard, in words for an editor.
  // The first thing found is enough: open the song, fix it, look again.
  const checked = new Map(); // text -> its verdict; the catalog rarely changes
  function songIssue(s) {
    for (const v of s.versions) {
      if (!checked.has(v.raw)) checked.set(v.raw, textIssue(v.raw));
      if (checked.get(v.raw)) return checked.get(v.raw);
    }
    return s.key ? "" : "No key set";
  }
  function textIssue(raw) {
    let labels = 0;
    for (const l of standardize(raw).split("\n")) {
      const lab = l.match(/^\{comment: ([^*].*)\}$/);
      if (lab) {
        labels++;
        if (!parseLabel(lab[1], true)) return "Unknown section: " + lab[1];
      }
      if (/^\{/.test(l)) continue;
      for (const c of l.matchAll(/\[([^\][]*)\]/g))
        if (!canonChord(c[1])) return "Unknown chord: " + c[1];
      for (const w of l.replace(/\[[^\][]*\]/g, " ").split(/\s+/)) {
        const c = canonChord(w);
        if ((c ? STD.isSureChord(c) : STD.isChordish(w)) && !/^[A-H]\d+$/.test(w)) return "Chord among the words: " + w;
      }
      if (/[[\]]/.test(l.replace(/\[[^\][]*\]/g, ""))) return "Lost bracket: " + l.trim().slice(0, 40);
    }
    return labels ? "" : "No sections marked";
  }

  // Accepts either a plain ChordPro STRING (single language) or an OBJECT:
  //   { title?: "...", versions: [ { lang: "Українською", text: `...` }, { lang: "English", text: `...` } ] }
  function normalize(entry) {
    let rawVersions;
    if (typeof entry === "string") {
      rawVersions = [{ lang: "", text: entry }];
    } else {
      rawVersions = (entry.versions || []).map((v) => ({
        lang: v.lang || "",
        text: v.text || v.chordpro || "",
      }));
      if (!rawVersions.length) rawVersions = [{ lang: "", text: "" }];
    }
    const versions = rawVersions.map((v) => {
      // Lazy parse: the list only needs the title/key, which we read cheaply by
      // regex (verified identical to ChordSheetJS across the whole catalog).
      // The expensive ChordSheetJS parse is deferred to ensureParsed(), run
      // when a song is actually opened - saves parsing every song on load and
      // on every refreshGlobal.
      const mt = v.text.match(/\{(?:title|t)\s*:\s*([^}]*)\}/i);
      const mk = v.text.match(/\{(?:key|k)\s*:\s*([^}]*)\}/i);
      return {
        lang: v.lang,
        raw: v.text,
        parsed: null,
        parsedDone: false,
        title: mt ? mt[1].trim() : "",
        key: mk ? mk[1].trim() : "",
      };
    });
    // bilingual songs: show the English version first
    versions.sort(
      (a, b) =>
        (/eng|англ/i.test(a.lang || "") ? 0 : 1) -
        (/eng|англ/i.test(b.lang || "") ? 0 : 1),
    );
    const title =
      (typeof entry === "object" && entry.title) ||
      versions[0].title ||
      (versions[0].raw.match(/\{title:\s*([^}]+)\}/i) || [])[1] ||
      "Untitled";
    const langs = versions.map((v) => v.lang).filter(Boolean);
    // a language badge for EVERY song (even single-language): use the declared
    // language, else guess it from the lyrics (EN / UK / RU)
    const langAbbrs = [];
    versions.forEach((v) => {
      const a = v.lang ? abbr(v.lang) : detectAbbr(v.raw);
      if (a && !langAbbrs.includes(a)) langAbbrs.push(a);
    });
    const searchText = (
      title +
      " " +
      versions.map((v) => plainText(v.raw)).join(" ")
    ).toLowerCase();
    const tags = (typeof entry === "object" && entry._tags) || [];
    // tempo (BPM) is a song-level {tempo: N} directive in any version's text
    let bpm = 0;
    for (const v of versions) {
      const bm = v.raw.match(/\{(?:tempo|bpm)\s*:\s*(\d{2,3})\b/i);
      if (bm) { bpm = parseInt(bm[1], 10); break; }
    }
    return {
      title,
      key: versions[0].key || "",
      bpm,
      versions,
      langs,
      langAbbrs,
      searchText: deaccent(searchText + " " + tags.join(" ").toLowerCase()),
      uid: (typeof entry === "object" && entry._uid) || null,
      tags,
    };
  }
  // Parse a version's ChordPro on demand (see normalize's lazy parse). Returns
  // the ChordSheetJS Song or null; caches the result on the version object.
  function ensureParsed(v) {
    if (!v || v.parsedDone) return v ? v.parsed : null;
    v.parsedDone = true;
    try {
      v.parsed = parser.parse(standardize(v.raw));
    } catch (e) {
      console.error("Parse error:", e);
      v.parsed = null;
    }
    return v.parsed;
  }
  // best-guess language abbreviation from lyrics, for songs with no declared lang
  function detectAbbr(raw) {
    const t = plainText(raw);
    if (/[іїєґ]/i.test(t)) return "UK"; // Ukrainian-specific letters
    if (/[ёъыэ]/i.test(t)) return "RU"; // Russian-specific letters
    if (/[а-я]/i.test(t)) return "UK"; // other Cyrillic -> assume Ukrainian
    return "EN";
  }
  const parseTags = (s) =>
    String(s || "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);

  // ---- songs added in-app (stored on this device) ----
  function getUserSongs() {
    try {
      const a = JSON.parse(store.get("usersongs", "[]"));
      return Array.isArray(a) ? a : [];
    } catch {
      return [];
    }
  }
  function saveUserSongs(a) {
    store.set("usersongs", JSON.stringify(a));
  }

  // a Supabase row -> a SONGS entry (string data = single language, object = bilingual)
  function rowToEntry(row) {
    const uid = "g:" + (row.num != null ? row.num : row.id);
    const tags = parseTags(row.tags);
    const d = row.data;
    if (d && typeof d === "object")
      return Object.assign({ _uid: uid, _tags: tags }, d, {
        title: row.title || d.title,
      });
    return {
      _uid: uid,
      _tags: tags,
      title: row.title || undefined,
      versions: [{ lang: "", text: String(d || "") }],
    };
  }
  function build() {
    const cache = getGlobalCache();
    // Once the shared catalog has loaded, it is the source of truth; songs.js
    // is only the offline seed for the very first load.
    const base = cache.length ? cache.map(rowToEntry) : window.SONGS || [];
    const userEntries = getUserSongs().map((u) => ({
      _uid: u.id,
      title: u.name || undefined,
      versions: [{ lang: u.lang || "", text: u.chordpro || "" }],
    }));
    songs = [...base, ...userEntries].map(normalize);
    songs.sort((a, b) => a.title.localeCompare(b.title));
  }

  // ---- add / edit a song in-app -------------------------------------------
  let editId = null;
  function buildChordPro(name, key, lang, text, german, bpm) {
    const tempo = bpm ? String(bpm).replace(/\D/g, "") : "";
    const withTempo = (t) => {
      if (!tempo) return t;
      return /\{tempo:/i.test(t)
        ? t.replace(/\{tempo:[^}]*\}/i, "{tempo: " + tempo + "}")
        : "{tempo: " + tempo + "}\n" + t;
    };
    // ChordPro only if it has INLINE chords ([G]word) or {directives};
    // bracketed section labels like [Verse 1] must still go through the converter
    const looksCP = /\][^\s\]]/.test(text) || /\{[^}]*\}/.test(text);
    if (looksCP) {
      let t = text;
      if (name)
        t = /\{title:/i.test(t)
          ? t.replace(/\{title:[^}]*\}/i, "{title: " + name + "}")
          : "{title: " + name + "}\n" + t;
      if (key)
        t = /\{key:/i.test(t)
          ? t.replace(/\{key:[^}]*\}/i, "{key: " + key + "}")
          : "{key: " + key + "}\n" + t;
      return withTempo(t);
    }
    return withTempo(
      window.ChordConvert
        ? window.ChordConvert.convert(text, { title: name, key, german })
        : (name ? "{title: " + name + "}\n" : "") + text,
    );
  }
  const keyOf = (t) => ((t || "").match(/\{key:\s*([^}]+)\}/i) || [])[1]?.trim() || "";
  // ChordPro -> friendly "chords above lyrics" sheet (for editing old songs)
  function chordproToSheet(cp) {
    const lines = String(cp).replace(/\r\n?/g, "\n").split("\n");
    let name = "",
      key = "",
      bpm = "";
    const out = [];
    for (const line of lines) {
      const t = line.trim();
      let m;
      if ((m = t.match(/^\{title:\s*([^}]*)\}$/i))) {
        name = m[1].trim();
        continue;
      }
      if ((m = t.match(/^\{key:\s*([^}]*)\}$/i))) {
        key = m[1].trim();
        continue;
      }
      if ((m = t.match(/^\{(?:tempo|bpm):\s*(\d{2,3})\}$/i))) {
        bpm = m[1];
        continue;
      }
      if (/^\{(start_of_|end_of_|soc|eoc|sov|eov|sob|eob)/i.test(t)) continue;
      if ((m = t.match(/^\{(?:comment|c|ci)\s*:\s*(.+?)\}$/i))) {
        // The editor speaks the standard too, in words it reads back the same:
        // a section by its name, any other label in [brackets], a note with *
        const l = readLabel(t) || { note: m[1] };
        if (l.note !== undefined) {
          out.push("*" + l.note);
          continue;
        }
        // one blank line before each section label (never within a section)
        if (out.length && out[out.length - 1].trim() !== "") out.push("");
        out.push(l.base ? l.label : "[" + l.label + "]");
        continue;
      }
      if (line.indexOf("[") < 0) {
        out.push(line);
        continue;
      }
      // split a "[G]word [C]word" line into a chord row + lyric row
      let lyric = "";
      const chords = [];
      for (const p of line.split(/(\[[^\]]*\])/g)) {
        const cm = p.match(/^\[([^\]]*)\]$/);
        if (cm) chords.push({ pos: lyric.length, sym: cm[1] });
        else lyric += p;
      }
      let chordRow = "", lyricRow = "", prev = 0;
      for (const c of chords) {
        lyricRow += lyric.slice(prev, c.pos);
        prev = c.pos;
        const minChordCol = chordRow.length ? chordRow.length + 1 : 0; // keep >=1 space between chords
        let col = Math.max(lyricRow.length, minChordCol);
        // ONLY stretch the lyric at a WORD BOUNDARY - never split a word
        const atWordStart = c.pos === 0 || /\s/.test(lyric[c.pos - 1] || "");
        if (col > lyricRow.length && atWordStart) lyricRow += " ".repeat(col - lyricRow.length);
        if (col > chordRow.length) chordRow += " ".repeat(col - chordRow.length);
        chordRow += c.sym;
      }
      lyricRow += lyric.slice(prev);
      out.push(chordRow.replace(/\s+$/, ""));
      if (lyric.trim() !== "") out.push(lyricRow.replace(/\s+$/, ""));
    }
    return {
      name,
      key,
      bpm,
      text: out.join("\n").replace(/\n{3,}/g, "\n\n").trim(),
    };
  }
  // ---- chords keep their exact syllable through the editor ----
  // A chords-over-lyrics sheet cannot hold every position: a chord inside a word
  // has nowhere to go when the one before it is wide, so sheet -> ChordPro moved
  // chords in 53 of 98 songs on a save that changed nothing ("ho[Gm]ly" became
  // "holy[Gm]"). So the editor remembers each line as it really is, next to what
  // the sheet turns it into; on save, a line you did not touch gets its real self
  // back, and only the lines you edited are read from the sheet.
  let exactLines = new Map(); // converted line -> [real lines, in song order]
  function rememberExact(cp) {
    if (!window.ChordConvert) return;
    String(cp || "").replace(/\r\n?/g, "\n").split("\n").forEach((line) => {
      if (line.indexOf("[") < 0 || /^\s*\{/.test(line)) return;
      // under a label: chordproToSheet trims the text, and a chord row that lost
      // its leading spaces would be a different line
      const via = convertedLine(chordproToSheet("{comment: Verse}\n" + line).text);
      if (via === null) return;
      if (!exactLines.has(via)) exactLines.set(via, []);
      exactLines.get(via).push(line);
    });
  }
  // what was just placed by hand wins over how the song used to be
  function rememberExactFirst(cp) {
    const old = exactLines;
    exactLines = new Map();
    rememberExact(cp);
    old.forEach((v, k) => {
      if (!exactLines.has(k)) exactLines.set(k, v);
    });
  }
  function convertedLine(sheet) {
    const got = window.ChordConvert.convert(sheet, {})
      .split("\n")
      .filter((l) => l.trim() && !/^\s*\{/.test(l));
    return got.length === 1 ? got[0].trim() : null;
  }
  function restoreExact(cp) {
    const used = new Map();
    return cp
      .split("\n")
      .map((l) => {
        const real = exactLines.get(l.trim());
        if (!real) return l;
        const n = used.get(l.trim()) || 0;
        used.set(l.trim(), n + 1);
        return real[Math.min(n, real.length - 1)];
      })
      .join("\n");
  }
  // The song view always shows the English version first (see the sort in
  // normalize()). The editor used to populate from the raw stored order, which
  // for 9 of 10 bilingual songs put the NON-English text in the top box while
  // the view showed English first - an easy way to paste a correction into the
  // wrong language. Same predicate as normalize() so the two cannot drift.
  const isEnglishLang = (l) => /eng|англ/i.test(l || "");
  function englishFirst(f) {
    if (!f || !f.biling) return f;
    if (isEnglishLang(f.lang) || !isEnglishLang(f.lang2)) return f;
    return {
      ...f,
      lang: f.lang2, key: f.key2, german: !!f.german2, text: f.text2,
      lang2: f.lang, key2: f.key, german2: !!f.german, text2: f.text,
    };
  }
  // Each lyrics box says which language it holds. Box 1 is always the language
  // the song view shows first (see englishFirst), so the two surfaces agree.
  function syncLangLabels() {
    const a = $("ed-lang").value.trim();
    const b = $("ed-lang2").value.trim();
    $("ed-label1").textContent = a || "First language";
    $("ed-label2").textContent = b || "Second language";
  }
  function fillEditor(f) {
    // Normalise here, not at the call sites: build 98 fixed one caller and a
    // second (restorePrev) silently reintroduced the bug. Box 1 must always be
    // the language the song view shows first, whoever is filling the editor.
    f = englishFirst(f || {});
    $("ed-name").value = f.name || "";
    $("ed-tags").value = f.tags || "";
    $("ed-bpm").value = f.bpm || "";
    $("ed-key").value = f.key || "";
    $("ed-lang").value = f.lang || "";
    $("ed-german").checked = !!f.german;
    $("ed-text").value = f.text || "";
    $("ed-biling").checked = !!f.biling;
    $("ed-lang2").value = f.lang2 || "";
    $("ed-key2").value = f.key2 || "";
    $("ed-german2").checked = !!f.german2;
    $("ed-text2").value = f.text2 || "";
    $("ed-block2").classList.toggle("hidden", !f.biling);
    syncLangLabels();
  }
  // ---------- draft autosave: survive an incoming call / tab eviction ----------
  // One draft per session: key "eddraft" holds { uid, t, f:{...field values} }.
  // Saved on a 600ms debounce and flushed synchronously on visibilitychange-hidden,
  // because the debounce timer does NOT survive the tab being backgrounded.
  const DRAFT_KEY = "eddraft";
  let draftTimer = null;
  function snapshotFields() {
    return {
      name: $("ed-name").value, key: $("ed-key").value, lang: $("ed-lang").value,
      text: $("ed-text").value, tags: $("ed-tags").value,
      key2: $("ed-key2").value, lang2: $("ed-lang2").value, text2: $("ed-text2").value,
      german: $("ed-german").checked, biling: $("ed-biling").checked, german2: $("ed-german2").checked,
    };
  }
  function draftEmpty(f) {
    return !(f.name || f.text || f.tags || f.text2 || f.key || f.lang || f.key2 || f.lang2);
  }
  function saveDraftNow() {
    const f = snapshotFields();
    if (draftEmpty(f)) return; // nothing typed yet
    store.set(DRAFT_KEY, JSON.stringify({ uid: editId || "new", t: Date.now(), f }));
  }
  function scheduleDraft() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraftNow, 600);
  }
  function clearDraft() {
    clearTimeout(draftTimer);
    store.set(DRAFT_KEY, "");
  }
  function relTime(t) {
    const d = Math.floor((Date.now() - t) / 86400000);
    if (d >= 1) return d === 1 ? "yesterday" : d + " days ago";
    const m = Math.max(1, Math.floor((Date.now() - t) / 60000));
    if (m === 1) return "1 minute ago";
    if (m < 60) return m + " minutes ago";
    return Math.floor(m / 60) + " hours ago";
  }
  function fieldsEqual(a, b) {
    return a.name === b.name && a.key === b.key && a.lang === b.lang && a.text === b.text &&
      a.tags === b.tags && a.key2 === b.key2 && a.lang2 === b.lang2 && a.text2 === b.text2 &&
      !!a.german === !!b.german && !!a.biling === !!b.biling && !!a.german2 === !!b.german2;
  }
  function showDraftBar(uid) {
    const bar = $("ed-draft-bar");
    let d = null;
    try {
      d = JSON.parse(store.get(DRAFT_KEY, "null")) || null;
    } catch {
      d = null;
    }
    if (!d || d.uid !== (uid || "new") || fieldsEqual(d.f, snapshotFields())) {
      bar.classList.add("hidden");
      return;
    }
    $("ed-draft-text").textContent = "Unsaved draft from " + relTime(d.t);
    bar.classList.remove("hidden");
  }
  function openEditor(uid) {
    editId = uid || null;
    exactLines = new Map();
    let f = {};
    if (uid && uid.startsWith("g:")) {
      const g = getGlobalCache().find(
        (x) => "g:" + (x.num != null ? x.num : x.id) === uid,
      );
      if (g && g.src) {
        try {
          f = JSON.parse(g.src);
        } catch {}
      }
      if (g && !f.text) {
        // no saved source -> reverse the ChordPro into the friendly format
        if (typeof g.data === "string") {
          const s = chordproToSheet(g.data);
          f = { name: g.title || s.name, key: s.key, bpm: s.bpm, text: s.text };
        } else if (g.data && g.data.versions) {
          const v = g.data.versions;
          const s1 = chordproToSheet(v[0] ? v[0].text : "");
          f = {
            name: g.title || s1.name,
            lang: v[0] ? v[0].lang : "",
            key: s1.key,
            bpm: s1.bpm,
            text: s1.text,
          };
          if (v[1]) {
            const s2 = chordproToSheet(v[1].text || "");
            f.biling = true;
            f.lang2 = v[1].lang || "";
            f.text2 = s2.text;
            f.key2 = s2.key;
          }
        }
      }
      if (g && typeof g.data === "string") rememberExact(g.data);
      else if (g && g.data && g.data.versions)
        g.data.versions.forEach((v) => rememberExact(v.text || v.chordpro));
      if (g && !f.tags) f.tags = parseTags(g.tags).join(", ");
    } else if (uid) {
      const u = getUserSongs().find((s) => s.id === uid);
      if (u) f = { ...u };
    }
    fillEditor(f);
    $("editor-title").textContent = uid ? "Edit song" : "Add a song";
    $("ed-delete").classList.toggle("hidden", !uid);
    const gr =
      uid && uid.startsWith("g:")
        ? getGlobalCache().find(
            (x) => "g:" + (x.num != null ? x.num : x.id) === uid,
          )
        : null;
    $("ed-restore").classList.toggle("hidden", !(gr && gr.prev != null));
    updateAdminUI();
    $("editor").classList.remove("hidden");
    enterPage({ ed: 1 });
    windowsChanged(); // back gesture closes the editor, not the song
    edError("");
    showDraftBar(uid);
  }
  function closeEditorUI() {
    $("editor").classList.add("hidden");
    windowsChanged();
  }
  // On desktop (mouse/trackpad), an accidental horizontal gesture - e.g. an
  // overscroll while drag-selecting text right-to-left - fires a history back
  // that would close the editor and discard unsaved edits. There we keep the
  // editor open on stray back events and close only via the Close button.
  const editKeepOpen =
    window.matchMedia &&
    window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  let editorClosing = false;
  function closeEditor() {
    if (!$("editor").classList.contains("hidden")) {
      editorClosing = true; // an intentional close: let popstate hide the editor
      leavePage(1);
    } else closeEditorUI();
  }
  // Inline editor error, same pattern as #login-err: a failed save must not
  // hide the text the user is trying to rescue behind a modal.
  function edError(msg) {
    const e = $("ed-err");
    if (!e) return;
    e.textContent = msg || "";
    e.hidden = !msg;
    if (msg) e.scrollIntoView({ block: "nearest" });
  }
  // one save at a time: a second tap while the first is on its way used to be
  // able to add the same song twice
  let saving = false;
  async function saveEditor() {
    if (saving) return;
    saving = true;
    const b = $("ed-save");
    b.disabled = true;
    b.textContent = "Saving...";
    edError("");
    try {
      await saveEditorNow();
    } finally {
      saving = false;
      b.disabled = false;
      b.textContent = "Save";
    }
  }
  async function saveEditorNow() {
    const name = $("ed-name").value.trim();
    const p1 = {
      key: $("ed-key").value.trim(),
      lang: $("ed-lang").value.trim(),
      german: $("ed-german").checked,
      text: $("ed-text").value,
    };
    const p2 = {
      key: $("ed-key2").value.trim(),
      lang: $("ed-lang2").value.trim(),
      german: $("ed-german2").checked,
      text: $("ed-text2").value,
    };
    const biling = $("ed-biling").checked && p2.text.trim();
    if (!name && !p1.text.trim()) {
      closeEditor();
      return;
    }
    const bpm = ($("ed-bpm").value || "").replace(/\D/g, "");
    const cp1 = restoreExact(buildChordPro(name, p1.key, p1.lang, p1.text, p1.german, bpm));
    let data;
    if (biling) {
      const cp2 = restoreExact(buildChordPro(name, p2.key, p2.lang, p2.text, p2.german, bpm));
      data = {
        title: name || undefined,
        versions: [
          { lang: p1.lang || "English", text: cp1 },
          { lang: p2.lang || "Other", text: cp2 },
        ],
      };
    } else {
      data = cp1;
    }
    const tags = parseTags($("ed-tags").value).join(", ");
    const src = JSON.stringify({
      name, biling: !!biling, tags, bpm,
      key: p1.key, lang: p1.lang, german: p1.german, text: p1.text,
      key2: p2.key, lang2: p2.lang, german2: p2.german, text2: p2.text,
    });

    // is the song being edited the one currently open? (re-render it after save)
    const reopenUid =
      current !== null && songs[current].uid === editId ? editId : null;
    // keep renamed songs in their sets AND favorites
    const oldTitle = reopenUid ? songs[current].title : null;
    const renamed = () => {
      if (oldTitle && name && name !== oldTitle) {
        renameInSets(oldTitle, name);
        renameInFavs(oldTitle, name);
      }
    };

    if (sbOn()) {
      const gid = editId && editId.startsWith("g:") ? editId.slice(2) : null;
      const row = { title: name || null, data, src, tags: tags || null };
      // keep the version before this edit, so it can be restored
      if (gid && hasPrevCol) {
        const g = getGlobalCache().find(
          (x) => "g:" + (x.num != null ? x.num : x.id) === editId,
        );
        if (g) row.prev = g.data;
      }
      let res = await sbWrite(row, gid);
      if (res.needLogin) {
        if (!(await promptLogin())) return;
        res = await sbWrite(row, gid);
      }
      if (res.ok) {
        renamed();
        await refreshGlobal();
        closeEditor();
        rerenderOpen(reopenUid);
        clearDraft();
        toast(gid ? "Saved for everyone" : "Added for everyone");
      } else {
        edError("Couldn't save. Check your connection and that you're still signed in as an admin.");
      }
      return;
    }
    // device fallback (single language)
    const list = getUserSongs();
    const rec = { name, key: p1.key, lang: p1.lang, german: p1.german, text: p1.text, bpm, chordpro: cp1 };
    if (editId) {
      const s = list.find((x) => x.id === editId);
      if (s) Object.assign(s, rec);
    } else {
      list.push({ id: "u" + Date.now().toString(36), ...rec });
    }
    saveUserSongs(list);
    clearDraft();
    renamed();
    build();
    renderList();
    closeEditor();
    rerenderOpen(reopenUid);
  }
  // re-render the open song in place (after an edit) without leaving the page
  function rerenderOpen(uid, keepLang) {
    if (current === null) return;
    const want = uid || songs[current].uid;
    let i = want ? songs.findIndex((s) => s.uid === want) : -1;
    if (i < 0) i = current < songs.length ? current : -1;
    if (i < 0) return;
    current = i;
    // a chord fixed in the Ukrainian text must not throw you back to English
    if (!keepLang || !songs[i].versions[vi]) vi = langIn(songs[i]);
    loadKey();
    titleEl.textContent = songs[i].title;
    store.set("opensong", songs[i].title);
    renderTabs();
    renderSheet();
    updateSetBtn();
    // BOTH conditions: the song must be saved (uid) AND the viewer must be an
    // admin. This ran after updateAdminUI() and used to re-show Edit to signed-out
    // readers every time a song was opened, silently undoing the auth gate.
    $("edit-btn").classList.toggle("hidden", !songs[i].uid || !loggedIn());
    syncNav();
  }
  // In-app replacement for native confirm()/prompt(): one dialog, promise-based.
  // Resolves true / the input string on OK, and false / null on cancel.
  function ask(opts) {
    return new Promise((resolve) => {
      const o = opts || {};
      const prevFocus = document.activeElement;
      const box = $("ask"), inp = $("ask-input"), ok = $("ask-ok"), cancel = $("ask-cancel"), x = $("ask-close");
      $("ask-title").textContent = o.title || "";
      $("ask-msg").textContent = o.message || "";
      $("ask-msg").classList.toggle("hidden", !o.message);
      inp.classList.toggle("hidden", !o.input);
      inp.value = o.input ? (o.value || "") : "";
      ok.textContent = o.okLabel || "OK";
      ok.classList.toggle("danger", !!o.danger);
      cancel.classList.toggle("hidden", !!o.notice);
      box.classList.remove("hidden");
      windowsChanged();
      const done = (val) => {
        box.classList.add("hidden");
        windowsChanged();
        ok.removeEventListener("click", onOk);
        cancel.removeEventListener("click", onCancel);
        x.removeEventListener("click", onCancel);
        document.removeEventListener("keydown", onKey);
        // hand focus back to whatever opened the dialog
        if (prevFocus && typeof prevFocus.focus === "function") prevFocus.focus();
        resolve(val);
      };
      const onOk = () => done(o.input ? inp.value : true);
      const onCancel = () => done(o.input ? null : false);
      const onKey = (e) => {
        if (e.key === "Escape") { e.preventDefault(); onCancel(); return; }
        if (e.key === "Enter" && (document.activeElement === inp || document.activeElement === ok)) { e.preventDefault(); onOk(); return; }
        if (e.key !== "Tab") return;
        // aria-modal promises the rest of the page is inert; keep Tab inside
        const f = [x, inp, cancel, ok].filter(
          (el) => el && !el.classList.contains("hidden") && el.getBoundingClientRect().width > 0,
        );
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      };
      ok.addEventListener("click", onOk);
      cancel.addEventListener("click", onCancel);
      x.addEventListener("click", onCancel);
      document.addEventListener("keydown", onKey);
      setTimeout(() => (o.input ? inp : ok).focus(), 30);
    });
  }
  function askConfirm(title, message, opts) {
    return ask(Object.assign({ title, message }, opts || {}));
  }
  function askPrompt(title, message, value) {
    return ask({ title, message, input: true, value });
  }
  function askNotice(title, message) {
    return ask({ title, message, notice: true });
  }
  async function deleteEditor() {
    if (!editId) return;
    if (!(await askConfirm("Delete song", "Delete this song for everyone?", { okLabel: "Delete", danger: true }))) return;
    const wasOpen = current !== null;
    if (editId.startsWith("g:")) {
      let res = await sbDelete(editId.slice(2));
      if (res.needLogin) {
        if (!(await promptLogin())) return;
        res = await sbDelete(editId.slice(2));
      }
      if (!res.ok) {
        edError("Couldn't delete. Check your connection and that you're still signed in as an admin.");
        return;
      }
      await refreshGlobal();
    } else {
      saveUserSongs(getUserSongs().filter((x) => x.id !== editId));
      build();
      renderList();
    }
    closeEditorUI();
    toast("Song deleted");
    leavePage(wasOpen ? 2 : 1); // pop the editor (and song) history entries
  }
  // load the previous version INTO the editor so you can see it before applying
  // (then Save commits it; the current version becomes the new "previous")
  async function restorePrev() {
    if (!editId || !editId.startsWith("g:")) return;
    const g = getGlobalCache().find(
      (x) => "g:" + (x.num != null ? x.num : x.id) === editId,
    );
    if (!g || g.prev == null) return;
    const d = g.prev;
    if (typeof d === "string") rememberExact(d);
    else if (d && d.versions) d.versions.forEach((v) => rememberExact(v.text));
    const f = { name: $("ed-name").value, tags: $("ed-tags").value };
    if (typeof d === "string") {
      const s = chordproToSheet(d);
      f.name = f.name || s.name;
      f.key = s.key;
      f.text = s.text;
    } else if (d && d.versions) {
      const v = d.versions;
      const s1 = chordproToSheet(v[0] ? v[0].text : "");
      f.lang = v[0] ? v[0].lang : "";
      f.key = s1.key;
      f.text = s1.text;
      if (v[1]) {
        const s2 = chordproToSheet(v[1].text || "");
        f.biling = true;
        f.lang2 = v[1].lang || "";
        f.key2 = s2.key;
        f.text2 = s2.text;
      }
    }
    fillEditor(f);
    await askNotice("Previous version loaded", "Review it, then Save to apply.");
  }

  // ---- named sets (one per service) ---------------------------------------
  // Stored as [{ id, name, songs:[titles] }]; "activeSet" holds the open one.
  let activeSetId = null;
  function uid() {
    return "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }
  function getSets() {
    try {
      const a = JSON.parse(store.get("sets", "null"));
      return Array.isArray(a) ? a : null;
    } catch {
      return null;
    }
  }
  function saveSets(arr) {
    store.set("sets", JSON.stringify(arr));
  }
  // a renamed song keeps its place in every set
  function renameInSets(oldT, newT) {
    const sets = getSets() || [];
    let changed = false;
    sets.forEach((s) => {
      s.songs = s.songs.map((t) => {
        if (t === oldT) {
          changed = true;
          return newT;
        }
        return t;
      });
    });
    if (changed) saveSets(sets);
  }
  function initSets() {
    let sets = getSets();
    if (!sets) {
      // migrate the old single "setlist" if present
      let old = [];
      try {
        const o = JSON.parse(store.get("setlist", "[]"));
        if (Array.isArray(o)) old = o;
      } catch {}
      sets = [{ id: uid(), name: "My set", songs: old }];
      saveSets(sets);
    }
    activeSetId = store.get("activeSet", sets[0].id);
    if (!sets.some((s) => s.id === activeSetId)) activeSetId = sets[0].id;
    store.set("activeSet", activeSetId);
  }
  function activeSet() {
    const sets = getSets() || [];
    return sets.find((s) => s.id === activeSetId) || sets[0];
  }
  function getSet() {
    const s = activeSet();
    return s ? s.songs.slice() : [];
  }
  function saveSet(a) {
    const sets = getSets() || [];
    const s = sets.find((x) => x.id === activeSetId);
    if (s) {
      s.songs = a;
      saveSets(sets);
    }
    updateSetCount();
    // if the Set list is the visible view, keep it in sync immediately
    if (current === null && listMode === "set") renderList();
  }
  function setHas(title) {
    return getSet().includes(title);
  }
  function setToggle(title) {
    const a = getSet();
    const i = a.indexOf(title);
    if (i >= 0) a.splice(i, 1);
    else {
      a.push(title);
      // added while open in Ukrainian: that is how it will be sung in this set
      const open = current !== null && songs[current];
      if (open && open.title === title) langKeep(open, vi, activeSetId);
      if (!service()) pick = "own"; // the Sets tab should now show where it went
    }
    saveSet(a);
  }

  // ---- the language a song is sung in, in ONE set ----
  // Every player's own choice, on this device. A set of mine or a service
  // remembers it; from the Songs tab a song still opens in English.
  //   setlang  { "<set id>" or "pc:<plan id>": { "<song>": "1:UK" } }
  const langBook = () => readJson("setlang", {});
  const langName = (s) => s.uid || s.title;
  function langPlace() {
    if (listMode !== "set" || lastFilter.trim()) return "";
    const p = service();
    return p ? "pc:" + p.id : activeSetId || "";
  }
  function langIn(s, place = langPlace()) {
    const m = /^(\d+):(.*)$/.exec(((place && langBook()[place]) || {})[langName(s)] || "");
    if (!m) return 0;
    const is = (v) => v && abbr(v.lang) === m[2];
    // the place among the versions, unless an edit has moved the language
    return is(s.versions[+m[1]]) ? +m[1] : Math.max(0, s.versions.findIndex(is));
  }
  function langKeep(s, i, place = langPlace()) {
    if (!place) return;
    const book = langBook();
    const here = (book[place] = book[place] || {});
    if (i) here[langName(s)] = i + ":" + abbr(s.versions[i].lang);
    else delete here[langName(s)];
    // forget sets that were deleted and services that are over
    const alive = (getSets() || []).map((x) => x.id).concat(plans.map((p) => "pc:" + p.id));
    Object.keys(book).forEach((k) => {
      if (!alive.includes(k) || !Object.keys(book[k]).length) delete book[k];
    });
    store.set("setlang", JSON.stringify(book));
  }
  // the two halves of a title, the one it is sung in first
  function titleIn(s) {
    const two = splitTitle(s.title);
    return two && langIn(s) ? { a: two.b, b: two.a } : two;
  }

  // create / switch / rename / delete sets
  function createSet(name) {
    const sets = getSets() || [];
    const s = { id: uid(), name: name || "New set", songs: [] };
    sets.push(s);
    saveSets(sets);
    activeSetId = s.id;
    store.set("activeSet", activeSetId);
    pick = "own";
    return s;
  }
  function switchSet(id) {
    pick = "own";
    activeSetId = id;
    store.set("activeSet", id);
    updateSetCount();
    renderSetBar();
    renderList();
  }
  function renameSet(id, name) {
    const sets = getSets() || [];
    const s = sets.find((x) => x.id === id);
    if (s) {
      s.name = name;
      saveSets(sets);
    }
  }
  function deleteSet(id) {
    let sets = (getSets() || []).filter((x) => x.id !== id);
    if (!sets.length) sets = [{ id: uid(), name: "My set", songs: [] }];
    saveSets(sets);
    activeSetId = sets[0].id;
    store.set("activeSet", activeSetId);
  }

  // ---- services: the running order and keys from Planning Center -----------
  // The app never talks to Planning Center itself (its code is public, the key is
  // not): supabase/functions/planning does (its address in Supabase is "smart-processor"), and hands out titles, keys and tempo.
  // The last answer is kept, so Sunday works without a network.
  //   plans  [{ id, type, dates, date, songs:[{ id, song, title, key, bpm, meter }] }]
  //   band   { "link:<their song id>": { num }, "track:<our num>": { keys, live } }
  let plans = [],
    plansAt = 0,
    plansErr = "",
    band = {},
    bandOn = false; // the table exists
  let pick = ""; // Sets tab: "" = the next service by itself, "own" = my sets, or a plan id
  const readJson = (k, d) => {
    try {
      return JSON.parse(store.get(k, "")) || d;
    } catch {
      return d;
    }
  };
  function loadServices() {
    plans = readJson("plans", []);
    band = readJson("band", {});
    bandOn = store.get("band", "") !== "";
    dropOldPlans();
  }
  // a service is "next" until its own day is over, here, on this clock. The day
  // is the one written on the plan; its timestamp may be midnight in London.
  function lastMoment(p) {
    let d = oneDay(p);
    if (isNaN(d)) {
      // "December 24 & 25, 2026": the later of the days its timestamp may mean
      const t = new Date(p.date);
      d = new Date(Math.max(new Date(t).setHours(0, 0, 0, 0), new Date(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate())));
    }
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  }
  function dropOldPlans() {
    const now = Date.now();
    plans = plans.filter((p) => lastMoment(p) > now);
  }
  let plansAsked = null;
  function refreshServices(now) {
    if (!sbOn()) return Promise.resolve();
    if (plansAsked) return plansAsked;
    if (!now && Date.now() - plansAt < 60000) return Promise.resolve();
    plansAt = Date.now();
    const hdr = { headers: sbHeaders({ Authorization: "Bearer " + SB_KEY }) };
    const ask = (path) => fetch(SB_URL + path, hdr).then((r) => (r.ok ? r.json() : r.status === 404 ? "none" : null), () => null);
    plansAsked = Promise.all([ask("/functions/v1/smart-processor"), ask("/rest/v1/band?select=id,data")])
      .then(([p, b]) => {
        const before = JSON.stringify([plans, band]);
        if (p && Array.isArray(p.plans)) {
          plans = p.plans;
          plansErr = "";
          store.set("plans", JSON.stringify(plans));
          dropOldPlans();
          noteKeys();
        } else plansErr = p === "none" ? "not_set" : (p && p.error) || "no_answer";
        if (Array.isArray(b)) {
          band = {};
          b.forEach((r) => (band[r.id] = r.data || {}));
          bandOn = true;
          store.set("band", JSON.stringify(band));
        } else if (b === "none") bandOn = false;
        showServiceState();
        if (JSON.stringify([plans, band]) !== before && listMode === "set" && current === null) {
          renderSetBar();
          renderList();
        }
      })
      .finally(() => (plansAsked = null));
    return plansAsked;
  }
  // one shared fact (which song this is, which playbacks exist), for every device
  async function bandSave(id, data) {
    if (!(await ensureAuth())) return false;
    try {
      const r = await fetch(SB_URL + "/rest/v1/band?on_conflict=id&select=id", {
        method: "POST",
        headers: sbHeaders({
          Authorization: "Bearer " + sbToken(),
          Prefer: "resolution=merge-duplicates,return=representation",
        }),
        body: JSON.stringify({ id, data, updated_at: new Date().toISOString() }),
      });
      const rows = r.ok ? await r.json() : [];
      if (!rows.length) return false;
      band[id] = data;
      store.set("band", JSON.stringify(band));
      return true;
    } catch {
      return false;
    }
  }

  // the service on screen in the Sets tab, if it is one
  function service() {
    if (listMode !== "set" || pick === "own") return null;
    return plans.find((p) => p.id === pick) || plans[0] || null;
  }
  // "January 3, 2027" and nothing looser: Chrome reads "January 5 & 6, 2027" as 2006
  const oneDay = (p) => new Date(/^\s*[a-z]+\.? \d{1,2}, \d{4}\s*$/i.test(p.dates) ? p.dates : NaN);
  function serviceName(p) {
    const d = oneDay(p);
    const day = isNaN(d) ? p.dates : d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
    return day + (new Set(plans.map((x) => x.type)).size > 1 ? ", " + p.type.trim() : "");
  }
  // names a title may go by: both languages, with and without what is in brackets
  function titleNames(t) {
    const flat = (x) => deaccent(x.toLowerCase()).replace(/[^a-z0-9а-яёіїєґ]+/g, " ").trim();
    const parts = String(t).split(/\s*[/|]\s*/);
    // "(Live)" is no name: two songs that only share it are not the same song
    const inside = [...String(t).matchAll(/\(([^)]{4,})\)/g)].map((m) => m[1]).filter((x) => !/\b(live|acoustic|studio|version|remix|reprise|official|feat|ft)\b/i.test(x));
    return [t, ...parts, ...parts.map((x) => x.replace(/\[[^\]]*\]/g, " ")), ...parts.map((x) => x.replace(/\([^)]*\)|\[[^\]]*\]/g, " ")), ...inside].map(flat).filter((x) => x.length > 2);
  }
  // their song -> ours: linked by an editor, else by its title
  function songOf(it) {
    const link = band["link:" + it.song];
    if (it.song && link) return songs.find((s) => s.uid === "g:" + link.num) || null;
    const want = titleNames(it.title);
    let best = null,
      rank = 99;
    songs.forEach((s) => {
      const have = (s._names = s._names || titleNames(s.title));
      const i = want.findIndex((w) => have.includes(w));
      if (i < 0) return;
      const r = i * 2 + (stepsTo(s.key, it.key) === 0 ? 0 : 1); // two versions: the one in this key
      if (r < rank) {
        rank = r;
        best = s;
      }
    });
    return best;
  }
  const serviceRows = (p) => p.songs.map((it) => ({ it, song: songOf(it) }));
  function serviceItem(song) {
    const p = service();
    if (!p || lastFilter.trim()) return null;
    const row = serviceRows(p).find((r) => r.song === song);
    return row ? row.it : null;
  }
  // semitones from one key to another, the short way; null when either is no key
  function tonic(key) {
    const m = /^\s*([A-H])([#b\u266f\u266d]?)\s*(m(?!aj)|min)?/.exec(key || "");
    if (!m) return null;
    const n = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11, H: 11 }[m[1]] + (/[#\u266f]/.test(m[2]) ? 1 : m[2] ? -1 : 0);
    return { n: (n + 12) % 12, minor: !!m[3] };
  }
  function stepsTo(from, to) {
    const a = tonic(from),
      b = tonic(to);
    if (!a || !b) return null;
    const major = (k) => k.n + (k.minor ? 3 : 0); // Em and G are one key signature
    const d = (((a.minor === b.minor ? b.n - a.n : major(b) - major(a)) % 12) + 12) % 12;
    return d > 6 ? d - 12 : d;
  }
  // The key each song had when this device first saw it in the service. When it
  // changes later the row says so, until the song has been opened in the new key.
  function noteKeys() {
    const old = readJson("seenkeys", {}),
      now = {};
    plans.forEach((p) => p.songs.forEach((it) => (now[it.id] = old[it.id] || it.key)));
    store.set("seenkeys", JSON.stringify(now));
  }
  function keyWas(it) {
    const was = readJson("seenkeys", {})[it.id];
    return was && it.key && was !== it.key ? was : "";
  }
  function keySeen(it) {
    const seen = readJson("seenkeys", {});
    if (seen[it.id] === it.key) return;
    seen[it.id] = it.key;
    store.set("seenkeys", JSON.stringify(seen));
  }
  // playbacks: by our song where there is one, so it is remembered for next time
  const trackId = (it, song) => "track:" + (song && /^g:/.test(song.uid || "") ? song.uid.slice(2) : "pc" + (it.song || it.title));
  const sameKey = (a, b) => {
    const x = tonic(a),
      y = tonic(b);
    return !!x && !!y && x.n === y.n && x.minor === y.minor;
  };
  // [tone, words]; tone: ok, live, todo (another key), none
  function trackState(it, song) {
    const t = band[trackId(it, song)] || {};
    const keys = t.keys || [];
    if (keys.some((k) => sameKey(k, it.key))) return ["ok", "Playback ready in " + it.key];
    if (t.live) return ["live", "Played live"];
    if (keys.length) return ["todo", "Playback in " + keys.join(", ") + (it.key ? ", needs " + it.key : "")];
    return ["none", "No playback yet"];
  }

  // ---- share / import a set via link --------------------------------------
  function shareSet() {
    const s = activeSet();
    if (!s) return;
    // compact payload: store each global song as its short numeric id (and only
    // fall back to the full title for device-only songs) -> much shorter link/QR
    const uidByTitle = new Map(songs.map((x) => [x.title, x.uid]));
    const v = s.songs.map((t) => {
      const u = uidByTitle.get(t);
      return u && /^g:\d+$/.test(u) ? +u.slice(2) : t;
    });
    const payload = encodeURIComponent(JSON.stringify({ n: s.name, v }));
    const url = location.origin + location.pathname + "#set=" + payload;
    $("share-name").textContent = s.name;
    $("share-link").value = url;
    // Generated locally (vendor/qrcode.min.js) rather than fetched from a QR web
    // service: the app is offline-first, and a set is most often shared in a
    // building with poor wifi. It also keeps the set off a third-party server.
    try {
      const qr = qrcode(0, "M"); // type 0 = auto-size, M = ~15% error correction
      qr.addData(url);
      qr.make();
      $("share-qr").src =
        "data:image/svg+xml;charset=utf-8," +
        encodeURIComponent(qr.createSvgTag({ cellSize: 4, scalable: true }));
    } catch (e) {
      $("share-qr").removeAttribute("src"); // link + Copy link still work
    }
    $("share-native").classList.toggle("hidden", !navigator.share);
    $("share").classList.remove("hidden");
    windowsChanged();
  }
  function closeShare() {
    $("share").classList.add("hidden");
    windowsChanged();
  }
  function importFromText(text) {
    let payload = (text || "").trim();
    const idx = payload.indexOf("#set=");
    if (idx >= 0) payload = payload.slice(idx + 5);
    try {
      const obj = JSON.parse(decodeURIComponent(payload));
      let titles;
      let missing = 0; // numeric song ids not in this device's catalog
      let shared = 0; // total song count in the shared set
      if (Array.isArray(obj.v)) {
        shared = obj.v.length;
        // new compact form: numeric ids resolve to titles via the catalog;
        // plain strings are already titles (device-only songs / old links)
        titles = obj.v
          .map((item) => {
            if (typeof item === "number" || /^\d+$/.test(item)) {
              const sg = songs.find((x) => x.uid === "g:" + item);
              if (!sg) { missing++; return null; } // not in this device's catalog
              return sg.title;
            }
            return item;
          })
          .filter(Boolean);
      } else if (Array.isArray(obj.s)) {
        shared = obj.s.length;
        titles = obj.s; // legacy: array of titles
      } else {
        return null;
      }
      const name = obj.n || "Imported set";
      pick = "own"; // show the imported set, not the next service
      const sets = getSets() || [];
      // don't duplicate: if a set with the same name AND the same song list
      // (order included) already exists, just switch to it instead of adding
      // another copy (re-scanning a QR / reopening a link used to pile up dupes)
      const sameSongs = (a, b) =>
        a.length === b.length && a.every((t, i) => t === b[i]);
      const existing = sets.find(
        (x) => x.name === name && sameSongs(x.songs || [], titles),
      );
      if (existing) {
        activeSetId = existing.id;
        store.set("activeSet", activeSetId);
        return { set: existing, dup: true, shared, missing };
      }
      const s = { id: uid(), name, songs: titles };
      sets.push(s);
      saveSets(sets);
      activeSetId = s.id;
      store.set("activeSet", activeSetId);
      return { set: s, dup: false, shared, missing };
    } catch {
      return null;
    }
  }
  async function importSetPrompt() {
    const text = await askPrompt("Import a set", "Paste a shared set link.", "");
    if (!text) return;
    const r = importFromText(text);
    if (r) {
      const s = r.set;
      setListMode("set");
      renderSetBar();
      if (r.dup) {
        await askNotice("Already imported", 'You already have "' + s.name + '" - switched to it.');
      } else {
        // count titles this device cannot resolve too (device-only / legacy links),
        // on top of the ids importFromText already could not resolve
        const unknown =
          s.songs.filter((t) => !songs.some((x) => x.title === t)).length + (r.missing || 0);
        const total = r.shared || s.songs.length;
        await askNotice(
          "Set imported",
          unknown
            ? 'Imported "' + s.name + '" with ' + (total - unknown) + " of " + total +
              " songs. " + unknown + " are not in your songbook yet - reconnect and reopen the app to sync, then import again."
            : 'Imported "' + s.name + '" - all ' + total + " songs found.",
        );
      }
    } else {
      await askNotice("Could not read that link", "Check that you copied the whole link, then try again.");
    }
  }
  // auto-import when the app is opened from a share link
  function checkHashImport() {
    if (!location.hash.startsWith("#set=")) return false;
    const r = importFromText(location.hash); // dedupes; switches to it if a dup
    history.replaceState(null, "", location.pathname + location.search);
    return !!r;
  }

  function renderSetBar() {
    const sel = $("set-select");
    if (!sel) return;
    const sets = getSets() || [];
    const now = service();
    sel.innerHTML = "";
    const group = (label) => {
      if (!plans.length) return sel;
      const g = document.createElement("optgroup");
      g.label = label;
      return sel.appendChild(g);
    };
    const option = (box, value, text, on) => {
      const o = document.createElement("option");
      o.value = value;
      o.textContent = text;
      o.selected = on;
      box.appendChild(o);
    };
    if (plans.length) {
      const g = group("Planning Center");
      plans.forEach((p) => option(g, "pc:" + p.id, serviceName(p), now === p));
    }
    const mine = group("My sets");
    sets.forEach((s) => option(mine, s.id, s.name, !now && s.id === activeSetId));
    // the service is changed in Planning Center, so nothing here offers to
    $("set-bar").classList.toggle("is-plan", !!now);
  }

  // ---- drag to reorder set rows ----
  // Shared clone-based core: a floating CLONE follows the pointer while the real
  // row stays in the DOM as a hidden travelling gap (no dashed placeholder, no
  // jumpy outline). Used by the grip handle (pointer) AND press-and-hold (touch).
  function beginCloneDrag(li, startY) {
    const rect = li.getBoundingClientRect();
    const offsetY = startY - rect.top;
    const clone = li.cloneNode(true);
    clone.classList.add("dragging");
    clone.style.cssText =
      "display:flex;position:fixed;margin:0;z-index:999;pointer-events:none;left:" +
      rect.left + "px;width:" + rect.width + "px;top:" + rect.top + "px;";
    listEl.appendChild(clone);
    li.style.visibility = "hidden";
    li.classList.add("drag-source");
    return {
      move(y) {
        clone.style.top = y - offsetY + "px";
        const sibs = [
          ...listEl.querySelectorAll("li:not(.dragging):not(.drag-source)"),
        ];
        let placed = false;
        for (const sib of sibs) {
          const r = sib.getBoundingClientRect();
          if (y < r.top + r.height / 2) {
            listEl.insertBefore(li, sib);
            placed = true;
            break;
          }
        }
        if (!placed) listEl.appendChild(li);
      },
      end() {
        li.style.visibility = "";
        li.classList.remove("drag-source");
        clone.remove();
        const order = [...listEl.querySelectorAll("li")]
          .map((el) => el.dataset.title)
          .filter(Boolean);
        saveSet(order);
        renumberSetRows(); // DOM order changed -> refresh the running-order numbers
      },
    };
  }
  // renumber the running-order position numbers from current DOM order (only
  // present in Set view). Called after a drag-reorder; remove re-renders list.
  function renumberSetRows() {
    const rows = listEl.querySelectorAll(".row-pos");
    rows.forEach((el, i) => {
      el.textContent = i + 1;
      el.setAttribute("aria-label", "Position " + (i + 1) + " in the set");
    });
  }
  // grip handle drag (mouse + touch on the handle itself).
  // We listen on `window`, NOT the handle, and skip setPointerCapture: the drag
  // hides the row (and the handle inside it), which would drop a captured
  // pointer on Android and freeze the drag. touch-action:none on the handle
  // stops the page scrolling while grabbing.
  function enableDrag(li, handle) {
    handle.style.touchAction = "none";
    handle.addEventListener("click", (e) => e.stopPropagation());
    handle.addEventListener("pointerdown", (e) => {
      if (e.button > 0) return; // ignore right/middle click
      e.preventDefault();
      e.stopPropagation();
      const drag = beginCloneDrag(li, e.clientY);
      const onMove = (ev) => drag.move(ev.clientY);
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        drag.end();
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
  }
  // press-and-hold ANYWHERE on the row (touch) to pick it up and reorder.
  // A short tap still opens the song; a quick drag still scrolls the list.
  function enableHoldDrag(li) {
    let timer = null,
      sx = 0,
      sy = 0,
      ly = 0,
      drag = null;
    const clearTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    li.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length !== 1) {
          clearTimer();
          return;
        }
        // taps on the row's own buttons shouldn't start a drag
        if (e.target.closest(".row-remove, .row-drag, .row-add, .row-fav")) return;
        const t = e.touches[0];
        sx = t.clientX;
        sy = t.clientY;
        ly = t.clientY;
        drag = null;
        clearTimer();
        timer = setTimeout(() => {
          drag = beginCloneDrag(li, ly);
          suppressSwipe = true; // don't let the drag double as a tab swipe
          if (navigator.vibrate) navigator.vibrate(15); // haptic "picked up"
        }, 320);
      },
      { passive: true },
    );
    li.addEventListener(
      "touchmove",
      (e) => {
        const t = e.touches[0];
        if (!t) return;
        ly = t.clientY;
        if (drag) {
          e.preventDefault(); // hijack the page scroll while dragging
          drag.move(t.clientY);
          return;
        }
        if (timer) {
          // still waiting for the hold: swallow tiny jitter so iOS doesn't start
          // scrolling and cancel the touch; a real scroll swipe (big first move)
          // falls through and scrolls normally.
          if (Math.abs(t.clientX - sx) <= 10 && Math.abs(t.clientY - sy) <= 10) {
            e.preventDefault();
          } else {
            clearTimer();
          }
        }
      },
      { passive: false },
    );
    const end = () => {
      clearTimer();
      if (!drag) return;
      drag.end();
      drag = null;
      // swallow the click + tab-swipe that follow this touchend
      li._suppressClick = true;
      setTimeout(() => {
        li._suppressClick = false;
        suppressSwipe = false;
      }, 100);
    };
    li.addEventListener("touchend", end);
    li.addEventListener("touchcancel", end);
  }
  function clearSet() {
    saveSet([]);
  }
  function updateSetCount() {
    const n = getSet().length;
    countEl && (countEl.dataset.set = n);
    const badge = $("set-count");
    if (badge) {
      badge.textContent = n;
      badge.classList.toggle("zero", n === 0);
    }
    const clear = $("set-clear");
    if (clear) {
      const empty = n === 0;
      // reserve the space so the tabs row height is identical empty vs
      // populated (the old display:none shifted #list down ~10px on the first
      // add); hide it from view, interaction AND assistive tech when empty.
      clear.classList.toggle("empty", empty);
      if (empty) {
        clear.setAttribute("aria-hidden", "true");
        clear.tabIndex = -1;
      } else {
        clear.removeAttribute("aria-hidden");
        clear.tabIndex = 0;
      }
    }
  }

  // ---- list ----
  let lastFilter = "";
  let activeTag = "";
  const TO_CHECK = "\u0000check"; // the "To check" filter; no real tag can be called that
  // ---- favorites (per device) ----
  function getFavs() {
    try {
      const a = JSON.parse(store.get("favs", "[]"));
      return Array.isArray(a) ? a : [];
    } catch {
      return [];
    }
  }
  function favHas(t) {
    return getFavs().includes(t);
  }
  function favToggle(t) {
    const a = getFavs();
    const i = a.indexOf(t);
    if (i >= 0) a.splice(i, 1);
    else a.push(t);
    store.set("favs", JSON.stringify(a));
  }
  // a renamed song keeps its favorite star (favorites are matched by title,
  // same as sets - see renameInSets)
  function renameInFavs(oldT, newT) {
    const a = getFavs();
    const i = a.indexOf(oldT);
    if (i < 0) return;
    a[i] = newT;
    store.set("favs", JSON.stringify(a));
  }
  function updateFavBtn() {
    if (current === null) return;
    const on = favHas(songs[current].title);
    $("fav-btn").classList.toggle("on", on);
    $("fav-btn").setAttribute("aria-pressed", String(on));
  }
  // split a bilingual title "Pri / Sub" into its two display lines, else null
  function splitTitle(title) {
    const parts = String(title || "").split(" / ");
    if (parts.length > 1 && parts[1].trim()) return { a: parts[0].trim(), b: parts[1].trim() };
    return null;
  }

  // one line under the search that says what the gesture does on THIS tab
  // (hidden by CSS where there is a mouse, which gets buttons instead)
  function syncSwipeHint(show, inSet) {
    const el = $("swipe-hint");
    if (!el) return;
    el.textContent = inSet
      ? "Swipe left to remove, hold to reorder"
      : listMode === "fav"
        ? "Swipe right to remove, left for your set"
        : "Swipe right to favorite, left for your set";
    el.classList.toggle("hidden", !show);
  }

  // ---- toast: what just happened, with Undo ----
  let toastTimer = null;
  function toast(text, undo) {
    $("toast-text").textContent = text;
    $("toast").classList.toggle("plain", !undo); // news only, nothing to undo
    $("toast-undo").onclick = () => {
      hideToast();
      if (undo) undo();
    };
    $("toast").classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, 4500);
  }
  function hideToast() {
    clearTimeout(toastTimer);
    $("toast").classList.remove("show");
  }
  // redraw without losing the place (the list is emptied for a moment)
  function redrawInPlace() {
    const y = window.scrollY;
    renderList();
    window.scrollTo(0, y);
  }

  // ---- the two things you can do to a song from any list ----
  function flipFav(s) {
    const before = store.get("favs", "[]");
    favToggle(s.title);
    toast(favHas(s.title) ? "Added to Favorites" : "Removed from Favorites", () => {
      store.set("favs", before);
      redrawInPlace();
    });
  }
  function flipSet(s) {
    const set = activeSet();
    if (!set) return;
    const before = set.songs.slice();
    setToggle(s.title);
    toast((setHas(s.title) ? "Added to " : "Removed from ") + set.name, () => {
      // put back THAT set, order included, even if another is chosen by now
      const sets = getSets() || [];
      const t = sets.find((x) => x.id === set.id);
      if (t) {
        t.songs = before;
        saveSets(sets);
      }
      updateSetCount();
      redrawInPlace();
    });
  }

  // ---- row swipe ----
  // right = favourite, left = set, on every list. The panel follows the finger;
  // past ARM it fills with colour (and ticks, where the phone can) and letting go
  // acts. Vertical movement always wins its own gesture, so scrolling is safe.
  function enableRowSwipe(li, s) {
    const content = li.querySelector(".row-content");
    const paneR = document.createElement("div");
    const paneL = document.createElement("div");
    li.append(paneR, paneL);
    li.style.touchAction = "pan-y";
    const MAX = 148,
      ARM = 72;
    let sx = 0,
      sy = 0,
      mode = ""; // "" undecided, "x" swiping, "y" scrolling
    const label = () => {
      const f = favHas(s.title),
        n = setHas(s.title);
      paneR.className = "swipe-pane right";
      paneR.innerHTML = "<span>" + ICON_STAR + (f ? "Unfavorite" : "Favorite") + "</span>";
      paneL.className = "swipe-pane left" + (n ? " remove" : "");
      paneL.innerHTML = "<span>" + (n ? ICON_MINUS : ICON_PLUS) + (n ? "Remove" : "Add to set") + "</span>";
    };
    li._labelPanes = label;
    const place = (x) => {
      content.style.transform = x ? "translateX(" + x + "px)" : "";
      paneR.style.width = x > 0 ? x + 8 + "px" : "0";
      paneL.style.width = x < 0 ? 8 - x + "px" : "0";
      // the side being closed stays painted while it slides shut
      if (x > 0) paneR.style.visibility = "visible";
      if (x < 0) paneL.style.visibility = "visible";
    };
    const settle = () => {
      li.classList.remove("swiping", "armed");
      place(0);
      setTimeout(() => {
        if (mode !== "x") paneR.style.visibility = paneL.style.visibility = "";
      }, 220);
    };
    li.addEventListener(
      "touchstart",
      (e) => {
        mode = "y";
        if (e.touches.length !== 1) return;
        if (e.target.closest(".row-desktop-actions, .row-drag")) return;
        sx = e.touches[0].clientX;
        sy = e.touches[0].clientY;
        mode = "";
      },
      { passive: true },
    );
    li.addEventListener(
      "touchmove",
      (e) => {
        if (mode === "y" || suppressSwipe) return; // scrolling, or being reordered
        const t = e.touches[0];
        if (!t) return;
        const dx = t.clientX - sx,
          dy = t.clientY - sy;
        if (!mode) {
          if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return; // still a tap
          mode = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
          if (mode === "y") return;
          li.classList.remove("nudge");
          label();
          li.classList.add("swiping");
        }
        e.preventDefault();
        const armed = Math.abs(dx) >= ARM;
        if (armed !== li.classList.contains("armed")) {
          li.classList.toggle("armed", armed);
          if (armed && navigator.vibrate) navigator.vibrate(10);
        }
        // past the end it still gives a little, so it never feels stuck
        const over = Math.max(0, Math.abs(dx) - MAX);
        place(Math.sign(dx) * (Math.min(Math.abs(dx), MAX) + over * 0.15));
      },
      { passive: false },
    );
    li.addEventListener("touchend", (e) => {
      if (mode !== "x") return;
      mode = "";
      const dx = e.changedTouches[0].clientX - sx;
      li._suppressClick = true; // a swipe never opens the song
      setTimeout(() => (li._suppressClick = false), 300);
      if (Math.abs(dx) < ARM) return settle();
      const act = dx > 0 ? flipFav : flipSet;
      const q = !!lastFilter.trim();
      const leaves =
        !q &&
        ((dx > 0 && listMode === "fav") || (dx < 0 && listMode === "set"));
      if (!leaves) {
        act(s);
        settle();
        syncRow(li, s);
        return;
      }
      // the row belongs to this tab no longer: slide it out, close the gap, act
      li.classList.remove("swiping");
      const w = li.offsetWidth;
      content.style.transform = "translateX(" + Math.sign(dx) * w + "px)";
      (dx > 0 ? paneR : paneL).style.width = w + 40 + "px";
      setTimeout(() => li.classList.add("leaving"), 140);
      setTimeout(() => {
        act(s);
        redrawInPlace();
      }, 340);
    });
    li.addEventListener("touchcancel", () => {
      if (mode === "x") settle();
      mode = "";
    });
  }
  // the marks on the right of a row (and a mouse user's buttons) say what is true
  function syncRow(li, s) {
    const f = favHas(s.title),
      n = setHas(s.title);
    // English is the default and needs no tag; anything else is worth saying
    // (in a set: the language chosen for it, since not every song has two titles)
    const own = langIn(s);
    const langs = own ? abbr(s.versions[own].lang) : (s.langAbbrs || []).join(" ");
    const inSets = listMode === "set" && !lastFilter.trim(); // there, every row is
    li.querySelector(".row-side").innerHTML =
      "<span>" + (langs === "EN" ? "" : escapeHtml(langs)) + "</span>" +
      (n && !inSets ? ICON_CHECK.replace("<svg", '<svg class="is-set" role="img" aria-label="In your set"') : "") +
      (f ? ICON_STAR.replace("<svg", '<svg class="is-fav" role="img" aria-label="Favorite"') : "");
    const fav = li.querySelector(".row-fav"),
      add = li.querySelector(".row-add");
    if (fav) fav.classList.toggle("on", f);
    if (add) {
      add.classList.toggle("in", n);
      add.innerHTML = n ? ICON_CHECK : ICON_PLUS;
      add.setAttribute("aria-label", n ? "Remove from set" : "Add to set");
    }
  }

  function renderList(filter = lastFilter) {
    lastFilter = filter;
    if (listMode === "settings") return; // nothing to list on that tab
    const q = deaccent(filter.trim().toLowerCase());

    // base list depends on the active tab. Universal search: a query searches
    // the whole catalog even from the Set tab; with no query the Set tab shows
    // just the set (in add-order, reorderable).
    const setView = listMode === "set" && !q;
    let base;
    if (setView) {
      // preserve the order songs were added to the set
      base = getSet()
        .map((t) => songs.find((s) => s.title === t))
        .filter(Boolean);
    } else {
      base = songs;
      if (listMode === "all") {
        if (activeTag === TO_CHECK) base = base.filter(songIssue);
        else if (activeTag)
          base = base.filter((s) =>
            (s.tags || []).some((t) => t.toLowerCase() === activeTag),
          );
      } else if (listMode === "fav" && !q) {
        base = base.filter((s) => favHas(s.title));
      }
    }
    renderTagBar();
    const plan = setView ? service() : null;
    $("service-meta").classList.toggle("hidden", !plan);
    if (plan) return renderService(plan);
    // a search looks in titles AND lyrics, but the song CALLED that comes first:
    // title starts with it, then title contains it, then only the words do
    const rank = (s) => {
      const parts = deaccent(s.title.toLowerCase()).split(" / ");
      return parts.some((t) => t.startsWith(q)) ? 0 : parts.some((t) => t.includes(q)) ? 1 : 2;
    };
    const matches = q
      ? base
          .filter((s) => s.searchText.includes(q))
          .map((s) => [rank(s), s])
          .sort((x, y) => x[0] - y[0])
          .map((x) => x[1])
      : base;
    currentMatches = matches; // swipe/next-prev follows the current view


    listEl.innerHTML = "";
    countEl.textContent =
      matches.length + (matches.length === 1 ? " song" : " songs");
    // only where the gesture exists: All view (Set rows use remove/drag instead)
    // Set view only offers reordering when the list is unfiltered -- a filtered
    // order does not map onto the stored set -- so do not teach it during a search.
    syncSwipeHint(
      matches.length > 0 && !q,
      setView,
    );

    if (!matches.length) {
      let msg;
      if (setView && !getSet().length) {
        msg =
          "<strong>No songs in this set yet</strong><span>Open a song and tap <b>Add to set</b>, or swipe it left in <b>Songs</b>.</span>";
      } else if (listMode === "fav" && !q) {
        msg =
          "<strong>No favorites yet</strong><span>Open a song and tap the star, or swipe it right in <b>Songs</b>.</span>";
      } else if (q) {
        msg =
          "<strong>Nothing found for &ldquo;" + escapeHtml(filter) +
          "&rdquo;</strong><span>Try part of a title, or a line from the lyrics.</span>";
      } else if (activeTag === TO_CHECK) {
        msg = "<strong>Every song fits the standard</strong><span>Tap <b>All</b> to see them.</span>";
      } else {
        msg =
          "<strong>Your songbook is empty</strong><span>Sign in under <b>Settings</b>, then tap <b>Add</b>.</span>";
      }
      listEl.innerHTML = '<div class="empty">' + msg + "</div>";
      return;
    }

    const frag = document.createDocumentFragment();
    matches.forEach((s, idx) => {
      const li = document.createElement("li");
      const content = document.createElement("div");
      content.className = "row-content";
      const tile = document.createElement("span");
      tile.className = "row-key-tile";
      tile.textContent = (s.key || "\u00B7").slice(0, 3);
      wearSky(tile, s.key);
      content.appendChild(tile);
      // title split into primary + secondary (bilingual) lines
      const main = document.createElement("div");
      main.className = "row-main";
      const titles = document.createElement("div");
      titles.className = "row-titles";
      main.appendChild(titles);
      const split = titleIn(s);
      const t = document.createElement("span");
      t.className = "song-title song-primary";
      t.textContent = split ? split.a : s.title;
      titles.appendChild(t);
      const issue = activeTag === TO_CHECK && listMode === "all" ? songIssue(s) : "";
      if (split || issue) {
        const t2 = document.createElement("span");
        t2.className = "song-title song-secondary" + (issue ? " song-issue" : "");
        t2.textContent = issue || split.b;
        titles.appendChild(t2);
      }
      const side = document.createElement("div");
      side.className = "row-side";
      main.appendChild(side);
      content.appendChild(main);
      if (!setView) {
        // a mouse cannot swipe, so it gets the same two actions as buttons
        // (CSS shows them only for hover + fine pointer)
        const acts = document.createElement("div");
        acts.className = "row-desktop-actions";
        const btn = (cls, label, icon, act) => {
          const b = document.createElement("button");
          b.className = cls;
          b.innerHTML = icon;
          b.setAttribute("aria-label", label);
          b.addEventListener("click", (e) => {
            e.stopPropagation();
            act(s);
            if (act === flipFav && listMode === "fav" && !q) redrawInPlace();
            else syncRow(li, s);
          });
          acts.appendChild(b);
        };
        btn("row-fav", "Favorite", ICON_STAR, flipFav);
        btn("row-add", "Add to set", ICON_PLUS, flipSet);
        main.appendChild(acts);
      }
      if (setView) {
        li.dataset.title = s.title;
        // 1-based position in the running order, leading the row (read as an
        // ordinal, not data). Quiet mono, subordinate to the title. Renumbered
        // on remove (re-render) and after a drag (see renumberSetRows).
        const pos = document.createElement("span");
        pos.className = "row-pos";
        pos.textContent = idx + 1;
        pos.setAttribute("aria-label", "Position " + (idx + 1) + " in the set");
        content.insertBefore(pos, content.firstChild);
        const tools = document.createElement("span");
        tools.className = "row-tools";
        const rm = document.createElement("button");
        rm.className = "row-remove";
        rm.innerHTML = "&times;";
        rm.setAttribute("aria-label", "Remove from set");
        rm.addEventListener("click", (e) => {
          e.stopPropagation();
          flipSet(s);
        });
        tools.appendChild(rm);
        // reorder - only when unfiltered, so order maps to the whole set.
        // Drag the grip (mouse) OR press-and-hold anywhere on the row (touch).
        if (!q) {
          const drag = document.createElement("button");
          drag.className = "row-drag";
          drag.innerHTML = ICON_GRIP;
          drag.setAttribute("aria-label", "Drag to reorder");
          enableDrag(li, drag);
          enableHoldDrag(li);
          tools.appendChild(drag);
        }
        main.appendChild(tools);
      }
      li.appendChild(content);
      li.addEventListener("click", () => {
        if (li._suppressClick) return; // just finished a hold-to-reorder/swipe
        openFromRow(s, tile);
      });
      enableRowSwipe(li, s);
      syncRow(li, s);
      frag.appendChild(li);
    });
    listEl.appendChild(frag);
    // show, do not tell: the first song plays the gesture on the first launches
    const seen = +store.get("nudges", "0");
    if (listMode === "all" && !q && !nudged && seen < 3 && matchMedia("(hover: none)").matches) {
      nudged = true;
      store.set("nudges", String(seen + 1));
      const li = listEl.firstElementChild;
      li._labelPanes();
      li.classList.add("nudge");
      setTimeout(() => li.classList.remove("nudge"), 3400);
    }
  }
  let nudged = false;

  // the next service, as it stands in Planning Center: order and keys are theirs,
  // so rows neither swipe away nor drag
  function renderService(plan) {
    const rows = serviceRows(plan);
    const editor = loggedIn();
    currentMatches = rows.map((r) => r.song).filter((s, i, all) => s && all.indexOf(s) === i);
    countEl.textContent = plan.songs.length + (plan.songs.length === 1 ? " song" : " songs");
    syncSwipeHint(false, true);
    const done = rows.filter((r) => /ok|live/.test(trackState(r.it, r.song)[0])).length;
    $("service-meta").textContent =
      editor && bandOn
        ? done === rows.length ? "All playbacks are done" : "Playbacks: " + done + " of " + rows.length + " done"
        : "Order and keys from Planning Center";
    listEl.innerHTML = "";
    rows.forEach(({ it, song }, i) => {
      const li = document.createElement("li");
      li.className = "from-plan" + (song ? "" : " no-song");
      const content = document.createElement("div");
      content.className = "row-content";
      const add = (box, cls, text) => {
        const e = document.createElement("span");
        e.className = cls;
        e.textContent = text;
        box.appendChild(e);
        return e;
      };
      add(content, "row-pos", i + 1);
      const key = it.key || (song && song.key) || "";
      const tile = add(content, "row-key-tile", (key || "\u00B7").slice(0, 3));
      wearSky(tile, key);
      const main = document.createElement("div");
      main.className = "row-main";
      const titles = document.createElement("div");
      titles.className = "row-titles";
      main.appendChild(titles);
      const two = song && titleIn(song);
      add(titles, "song-title song-primary", two ? two.a : song ? song.title : it.title);
      const was = keyWas(it);
      const st = editor && bandOn ? trackState(it, song) : null;
      // one line under the title, the most urgent thing first
      if (was) add(titles, "song-title song-secondary song-news", "Key changed from " + was + " to " + it.key);
      else if (!song) add(titles, "song-title song-secondary", editor ? "Tap to choose the song" : "Not in the songbook");
      else if (st) add(titles, "song-title song-secondary track-" + st[0], st[1]);
      else if (it.bpm) add(titles, "song-title song-secondary", it.bpm + " BPM");
      if (st) {
        const b = document.createElement("button");
        b.className = "row-track track-" + st[0];
        b.innerHTML = st[0] === "ok" ? ICON_CHECK : ICON_WAVE;
        b.setAttribute("aria-label", st[1] + ". Change playback for " + it.title);
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          openTrack(it, song);
        });
        main.appendChild(b);
      }
      content.appendChild(main);
      li.appendChild(content);
      li.addEventListener("click", () => {
        if (song) openFromRow(song, tile);
        else if (editor && bandOn && it.song) chooseSong(it);
        else toast("This song is not in the songbook yet");
      });
      listEl.appendChild(li);
    });
  }
  const ICON_WAVE =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 10v4M8 6v12M12 9v6M16 4v16M20 10v4"/></svg>';

  // ---- one song's playback: which keys are on the disk ----
  let trackOf = null;
  function openTrack(it, song) {
    trackOf = { it, song };
    drawTrack();
    $("track").classList.remove("hidden");
    windowsChanged();
  }
  function closeTrack() {
    $("track").classList.add("hidden");
    trackOf = null;
    windowsChanged();
    if (current === null && listMode === "set") renderList();
  }
  function drawTrack() {
    const { it, song } = trackOf;
    const t = band[trackId(it, song)] || {};
    const keys = t.keys || [];
    const bpm = it.bpm || (song && song.bpm) || 0;
    $("track-title").textContent = song ? (splitTitle(song.title) || { a: song.title }).a : it.title;
    $("track-need").textContent =
      [it.key ? "Needed in " + it.key : "No key in Planning Center", bpm ? bpm + " BPM" : "", it.meter].filter(Boolean).join(", ");
    const have = keys.some((k) => sameKey(k, it.key));
    $("track-done").textContent = have ? "Ready in " + it.key : "I have it in " + it.key;
    $("track-done").classList.toggle("hidden", !it.key || have);
    $("track-keys").innerHTML = "";
    $("track-none").classList.toggle("hidden", keys.length > 0);
    keys.forEach((k) => {
      const b = document.createElement("button");
      b.className = "chip" + (sameKey(k, it.key) ? " active" : "");
      b.innerHTML = escapeHtml(k) + " <span aria-hidden=\"true\">&times;</span>";
      b.setAttribute("aria-label", "Forget the playback in " + k);
      b.addEventListener("click", () => saveTrack({ keys: keys.filter((x) => x !== k), live: !!t.live }));
      $("track-keys").appendChild(b);
    });
    $("track-live").setAttribute("aria-checked", String(!!t.live));
    $("track-err").textContent = "";
  }
  let trackBusy = false;
  async function saveTrack(data) {
    if (trackBusy || !trackOf) return;
    trackBusy = true;
    const ok = await bandSave(trackId(trackOf.it, trackOf.song), data);
    trackBusy = false;
    if (!trackOf) return;
    if (ok) drawTrack();
    else $("track-err").textContent = "Not saved. Check that you are online and signed in.";
  }

  // ---- which of our songs is this one of theirs? asked once, then remembered ----
  function chooseSong(it) {
    linkOf = it;
    $("link-title").textContent = it.title;
    $("link-search").value = "";
    $("link-err").textContent = "";
    drawLink();
    $("link").classList.remove("hidden");
    windowsChanged();
  }
  let linkOf = null;
  function closeLink() {
    $("link").classList.add("hidden");
    linkOf = null;
    windowsChanged();
  }
  function drawLink() {
    const q = deaccent($("link-search").value.trim().toLowerCase());
    const words = titleNames(linkOf.title).join(" ").split(" ").filter((w) => w.length > 3 && w !== "song");
    // nothing typed yet: songs that share a word with it come first
    const like = (s) => words.filter((w) => s._names.join(" ").includes(w)).length;
    songs.forEach((s) => (s._names = s._names || titleNames(s.title)));
    const found = songs
      .filter((s) => /^g:/.test(s.uid || "") && (!q || deaccent(s.title.toLowerCase()).includes(q)))
      .map((s) => [q ? 0 : like(s), s])
      .sort((a, b) => b[0] - a[0])
      .slice(0, 40);
    const box = $("link-list");
    box.innerHTML = "";
    box.scrollTop = 0;
    found.forEach(([, s]) => {
      const b = document.createElement("button");
      b.className = "link-song";
      b.textContent = s.title;
      b.addEventListener("click", async () => {
        const it = linkOf;
        if (!it) return;
        if (!(await bandSave("link:" + it.song, { num: +s.uid.slice(2) }))) {
          $("link-err").textContent = "Not saved. Check that you are online and signed in.";
          return;
        }
        closeLink();
        renderList();
        toast("Linked. It will be found by itself from now on");
      });
      box.appendChild(b);
    });
    if (!found.length) box.textContent = "No song with that title";
  }
  // Settings, for editors: is it connected, and if not, what is wrong
  const SERVICE_ERR = {
    not_set: "Not connected yet",
    no_key: "The key is missing in Supabase",
    bad_key: "Planning Center did not accept the key",
    no_access: "This account cannot see the services",
    busy: "Planning Center is busy. Try again in a minute",
    no_answer: "No answer. Check the internet",
  };
  function showServiceState() {
    const n = plans[0];
    $("pc-sub").textContent = plansErr
      ? SERVICE_ERR[plansErr] || "Planning Center has a problem (" + plansErr + ")"
      : !n
        ? plansAt ? "Connected. No services with songs in the next 3 weeks" : "Not checked yet"
        : "Next: " + serviceName(n) + ", " + n.songs.length + (n.songs.length === 1 ? " song" : " songs") + (bandOn ? "" : ". Table for playbacks is missing");
  }

  // tag filter chips (All view): tap a tag to filter, tap again to clear
  function renderTagBar() {
    const bar = $("tag-bar");
    if (listMode !== "all") {
      bar.classList.add("hidden");
      return;
    }
    const all = new Set();
    songs.forEach((s) => (s.tags || []).forEach((t) => all.add(t)));
    if (!all.size && activeTag !== TO_CHECK) {
      bar.classList.add("hidden");
      return;
    }
    bar.classList.remove("hidden");
    bar.innerHTML = "";
    // "All": always first, the clear-any-filter control. Highlighted (and the
    // only highlighted chip) precisely when nothing else is selected.
    const ab = document.createElement("button");
    ab.className = "chip" + (!activeTag ? " active" : "");
    ab.textContent = "All";
    ab.addEventListener("click", () => {
      activeTag = "";
      renderList();
    });
    bar.appendChild(ab);
    if (activeTag === TO_CHECK) {
      const c = document.createElement("button");
      c.className = "chip active";
      c.textContent = "To check";
      bar.appendChild(c);
    }
    [...all]
      .sort((a, b) => a.localeCompare(b))
      .forEach((t) => {
        const b = document.createElement("button");
        b.className = "chip" + (activeTag === t.toLowerCase() ? " active" : "");
        b.textContent = t;
        b.addEventListener("click", () => {
          const key = t.toLowerCase();
          activeTag = activeTag === key ? "" : key;
          renderList();
        });
        bar.appendChild(b);
      });
  }


  let listInited = false;
  const TAB_TITLES = { all: APP_NAME, fav: "Favorites", set: "Sets", settings: "Settings" };
  const TABS = ["all", "fav", "set", "settings"]; // left to right, as on screen
  function closeSetMenu() {
    if (!shown("set-menu")) return;
    $("set-menu").classList.add("hidden");
    $("set-more").setAttribute("aria-expanded", "false");
    windowsChanged();
  }
  function setListMode(mode) {
    if (!TABS.includes(mode)) mode = "all";
    const changed = listInited && mode !== listMode;
    listInited = true;
    listMode = mode;
    const settings = mode === "settings";
    // Settings is a visit, not a place to come back to after a refresh
    if (!settings) store.set("listmode", mode);
    TABS.forEach((m) => {
      const t = $("tab-" + m);
      t.classList.toggle("active", m === mode);
      if (m === mode) t.setAttribute("aria-current", "page");
      else t.removeAttribute("aria-current");
    });
    closeSetMenu();
    $("set-bar").classList.toggle("hidden", mode !== "set");
    $("settings-view").classList.toggle("hidden", !settings);
    listView.classList.toggle("on-settings", settings);
    $("brand").textContent = TAB_TITLES[mode];
    if (settings) countEl.textContent = "";
    if (settings) $("service-meta").classList.add("hidden");
    hideToast();
    // clear any leftover search so the tab shows its full list (a stale filter
    // could otherwise hide newly-added songs until a reload)
    searchEl.value = "";
    const sc = $("search-clear");
    if (sc) sc.classList.remove("show");
    lastFilter = "";
    activeTag = "";
    if (mode === "set") {
      renderSetBar();
      refreshServices();
    }
    if (mode === "settings") showServiceState();
    updateSetCount();
    renderList();
    // slide/fade the list when actually switching tabs (Set = from the right,
    // All = from the left), so tap and swipe both feel directional
    if (changed) {
      window.scrollTo(0, 0);
      const cls = "list-anim-next";
      const anim = [listEl, $("set-bar"), $("tag-bar"), $("settings-view")];
      anim.forEach((el) => {
        if (el.classList.contains("hidden")) return;
        el.classList.remove("list-anim-next", "list-anim-prev");
        void el.offsetWidth; // restart the animation
        el.classList.add(cls);
      });
    }
  }

  function abbr(lang) {
    const map = {
      english: "EN",
      ukrainian: "UK",
      українською: "UK",
      russian: "RU",
      русский: "RU",
    };
    const low = lang.toLowerCase();
    if (map[low]) return map[low];
    return lang.length <= 4 ? lang : lang.slice(0, 2).toUpperCase();
  }

  // ---- song view ----
  const ENH = { Cb: "B", Fb: "E", "B#": "C", "E#": "F" };
  function fixEnharmonic(text) {
    return text.replace(/([A-G])(#|b)?/g, (m, L, acc) => ENH[L + (acc || "")] || m);
  }
  // ChordSheetJS's HtmlDivFormatter abbreviates a major-7 quality on render
  // ("Amaj7" -> "Ama7"); restore the conventional "maj" for display only (the
  // stored ChordPro keeps "maj7"). The "ma" it emits is always followed by a
  // digit, so this can't touch minor ("m7") or other qualities.
  function fixMaj(text) {
    return text
      .replace(/([A-G][#b]?)ma(?=\d)/g, "$1maj")
      .replace(/\((2|4|9|11|13)\)/g, "add$1"); // and it turns "Cadd9" into "C(9)"
  }
  function keyName(baseKey, d) {
    if (!baseKey) return null;
    try {
      return CS.Key.parse(baseKey).transpose(d).toString();
    } catch {
      return null;
    }
  }
  function trKey() {
    return "tr:" + songs[current].title + "|" + vi;
  }

  function renderTabs() {
    const s = songs[current];
    langTabsEl.innerHTML = "";
    if (s.versions.length < 2) {
      langTabsEl.classList.add("hidden");
      return;
    }
    langTabsEl.classList.remove("hidden");
    s.versions.forEach((v, i) => {
      const b = document.createElement("button");
      b.className = "lang-tab" + (i === vi ? " active" : "");
      // short code (EN / UK): both languages fit beside the title on a phone
      const full = v.lang || "Version " + (i + 1);
      b.textContent = v.lang ? abbr(v.lang) : String(i + 1);
      b.title = full;
      b.setAttribute("aria-label", full);
      b.setAttribute("aria-pressed", String(i === vi));
      b.addEventListener("click", () => {
        switchVersion(i);
      });
      langTabsEl.appendChild(b);
    });
  }

  function renderSheet() {
    // h1 shows ONLY the active-language version's title (the #lang-tabs already
    // carry the other languages), clamped to one line - never both joined, so
    // the header height is uniform across single and bilingual songs.
    const cs = songs[current];
    const cv = cs.versions[vi];
    // Per-version titles do not exist in the data (a bilingual song stores ONE
    // "English / Ukrainian" string), so the version-title branch always fell back
    // to the joined form and the one-line clamp just ellipsised it -- showing
    // neither title in full. Split the stored title on " / " and take the half
    // matching the active version, exactly as the list rows already do.
    const halves = cs.versions.length > 1 ? splitTitle(cs.title) : null;
    const vTitle = cv && cv.title ? String(cv.title).trim() : "";
    // A version title that merely REPEATS the combined string is not a per-version
    // title -- both versions' ChordPro carry the same {title:}, which is why the
    // naive "use cv.title" check always produced the joined form.
    const distinct = vTitle && vTitle !== String(cs.title || "").trim();
    titleEl.textContent = distinct
      ? vTitle
      : halves
        ? vi === 0
          ? halves.a
          : halves.b
        : cs.title;
    const v = cs.versions[vi];
    let song = ensureParsed(v);
    if (shift() !== 0 && song) {
      try {
        song = song.transpose(shift());
      } catch (e) {
        console.error(e);
      }
    }
    sheetEl.innerHTML = song
      ? formatter.format(song)
      : "<p>Could not render this song.</p>";
    // tidy chords: transpose parenthesised chords (ChordSheetJS leaves "(Fm)"
    // literal) and fix impossible enharmonics (Cb->B, Fb->E, B#->C, E#->F)
    closeChordPop(); // a re-render invalidates the tapped chord's index
    let ci = 0; // running index of non-empty chords; must match the order of
    // ChordLyricsPair items in v.parsed (see saveChordEdit)
    sheetEl.querySelectorAll(".chord").forEach((c) => {
      let t = c.textContent;
      const m = t.match(/^\((.+)\)$/);
      if (m && shift()) {
        try {
          t = "(" + CS.Chord.parse(m[1]).transpose(shift()).toString() + ")";
        } catch {}
      }
      c.textContent = fixMaj(fixEnharmonic(t));
      if (t.trim()) c.dataset.ci = ci++;
    });
    // Preserve inter-word spaces that sit at a chord boundary. ChordSheetJS
    // splits "Hold me[G] close" into columns "Hold me" + " close"; the browser
    // trims the leading/trailing space of each flex column, gluing the words
    // ("Hold meclose"). Convert those edge spaces to non-breaking spaces so the
    // gap survives (interior spaces stay breakable, so long lines still wrap).
    const NBSP = " ";
    sheetEl.querySelectorAll(".lyrics").forEach((l) => {
      const t = l.textContent;
      if (!t || !/^ | $/.test(t)) return;
      l.textContent = t.replace(/^ +| +$/g, (m) => NBSP.repeat(m.length));
    });
    // notes/annotations: "*..." inside a {comment:}. If it starts the comment
    // it's a standalone note (small italic block); if it follows a label
    // ("Chorus x4 *3rd accapella") the note renders INLINE next to the label.
    sheetEl.querySelectorAll(".comment").forEach((c) => {
      const txt = c.textContent;
      const star = txt.indexOf("*");
      if (star === 0) {
        c.classList.add("note");
        c.textContent = txt.replace(/^\s*\*\s*/, "");
      } else if (star > 0) {
        const label = txt.slice(0, star).replace(/\s+$/, "");
        const parts = txt.slice(star).split("*").map((s) => s.trim()).filter(Boolean);
        c.textContent = label;
        parts.forEach((n) => {
          c.appendChild(document.createTextNode(" "));
          const span = document.createElement("span");
          span.className = "note-inline";
          span.textContent = n;
          c.appendChild(span);
        });
      }
    });

    sheetEl.querySelectorAll(".row").forEach((r) => {
      const w = [...r.querySelectorAll(".lyrics")];
      // "x2" after a row of chords stands in that row, not on a line under it
      if (r.querySelector(".chord[data-ci]") && w.every((x) => /^\s*(?:x\d+|\([^)]*\))?\s*$/i.test(x.textContent)))
        w.filter((x) => x.textContent.trim()).forEach((x) => {
          const c = x.parentElement.querySelector(".chord");
          if (!c || c.textContent.trim()) return;
          c.textContent = x.textContent.trim();
          c.classList.add("rep");
          x.textContent = "";
        });
      if (w.length && w.every((x) => !x.textContent.trim())) r.classList.add("no-words");
    });

    let now = keyName(v.key, delta);
    if (now) now = fixEnharmonic(now);
    const keyLbl =
      now || (delta === 0 ? "\u2014" : delta > 0 ? "+" + delta : String(delta));
    // quick-transpose bar (song header)
    $("qt-key").textContent = keyLbl;
    wearSky(songView, now || v.key);
    titleEl.classList.toggle("long", titleEl.textContent.length > 22);
    // the whole transpose state lives in the pill: the reset control becomes a
    // +/- badge when transposed, and its tooltip/a11y label carry the original
    // key so it is never lost. Fixed 44x44 (a .qbtn) = constant height.
    const resetBtn = $("qt-reset");
    const transposed = delta !== 0;
    resetBtn.classList.toggle("hidden", !transposed);
    if (transposed) {
      resetBtn.innerHTML = (delta > 0 ? "+" : "") + delta;
      const orig = v && v.key ? " (" + v.key + ")" : "";
      resetBtn.setAttribute("aria-label", "Reset to original key" + orig);
      resetBtn.title = "Reset to original key" + orig;
    }
    showCapo(v);
    updateBpmDisplay(false);
    if (v.key) {
      const offset =
        delta === 0 ? "" : "  (" + (delta > 0 ? "+" + delta : delta) + ")";
      keylineEl.innerHTML =
        "Original key <b>" +
        escapeHtml(v.key) +
        "</b>" +
        (now && now !== v.key
          ? " &nbsp;&middot;&nbsp; now <b>" + escapeHtml(now) + "</b>" + offset
          : "");
      // the keyline is removed from layout (display:none); this flag toggle is
      // inert but kept so the element never leaks back into flow by accident.
      keylineEl.classList.toggle("hidden", delta === 0);
    } else {
      keylineEl.innerHTML =
        delta === 0
          ? "No key set"
          : "Transposed " + (delta > 0 ? "+" + delta : delta) + " semitone(s)";
      keylineEl.classList.remove("hidden");
    }
    // show "save key" only when transposed on a saved (DB) song
    $("key-save").classList.toggle(
      "hidden",
      delta === 0 || current === null || !loggedIn() || !(songs[current].uid || "").startsWith("g:"),
    );
    scheduleFitColumns();
    // Tag each section paragraph with its family so the sheet can style it
    // (chorus card, dashed lead-in, dotted instrumental). Match on the START of
    // each section's label comment, case-insensitive and order-sensitive so eg.
    // "Pre-Chorus" hits the lead rule before the chorus rule.
    const secFamily = [
      [/^pre-/, "sec-lead"],
      [/^(chorus|alt chorus|half-chorus|post-chorus|refrain)/, "sec-chorus"],
      [/^(verse|half-verse)/, "sec-verse"],
      [/^(bridge|channel|breakdown)/, "sec-bridge"],
      [/^(intro|instrumental|interlude|solo|turnaround|key change|outro|tag|vamp|hook)/, "sec-instr"],
    ];
    sheetEl.querySelectorAll(".paragraph").forEach((p) => {
      const label = p.querySelector(".comment");
      if (!label || label.classList.contains("note")) return;
      const txt = label.textContent.trim().toLowerCase();
      for (const [re, cls] of secFamily) {
        if (re.test(txt)) {
          p.classList.add(cls);
          // "Chorus" with nothing under it = play it again: a heading, not an empty card
          if (![...p.querySelectorAll(".row")].some((r) => !r.querySelector(".comment"))) p.classList.add("only-label");
          break;
        }
      }
    });
  }

  // ---- two-column landscape spread (see the html.fit2col CSS note) ----
  // Two columns halve the page height, but only help when the result then fits
  // on screen entirely. If it does not, the reader scrolls a whole column down
  // and must scroll all the way back UP for column two - worse than one column.
  // So measure per song: switch columns on, keep them only if nothing scrolls.
  // Add + measure + revert all happen inside one rAF callback, before paint, so
  // a rejected two-column layout is never shown.
  let fitRaf = 0;
  function fitColumns() {
    const root = document.documentElement;
    const cs = current !== null && sheetEl ? sheetEl.querySelector(".chord-sheet") : null;
    if (!cs) {
      root.classList.remove("fit2col");
      return;
    }
    root.classList.add("fit2col");
    // the media query (landscape, >=600x600) is the hard floor; if it did not
    // match, columnCount stays "auto" and there is nothing to decide
    if (getComputedStyle(cs).columnCount !== "2") {
      root.classList.remove("fit2col");
      return;
    }
    // Measure with LAYOUT offsets. Two earlier attempts were wrong:
    // document.scrollHeight lags a shrink while the page is scrolled down (so
    // mid-song re-measures always rejected), and getBoundingClientRect().top is
    // displaced by the song-open transform animation (animateSheet), which made
    // the result a race against that animation. offsetTop/offsetHeight ignore
    // both transforms and scroll position.
    let need = cs.offsetHeight;
    for (let el = cs; el; el = el.offsetParent) need += el.offsetTop;
    if (need > window.innerHeight) root.classList.remove("fit2col");
  }
  function scheduleFitColumns() {
    cancelAnimationFrame(fitRaf);
    fitRaf = requestAnimationFrame(fitColumns);
  }
  // text size, stage mode and rotation all change whether the sheet still fits
  window.addEventListener("resize", scheduleFitColumns);
  window.addEventListener("orientationchange", scheduleFitColumns);

  const ICON_PLAY =
    '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><polygon points="6 4 20 12 6 20"/></svg>';
  const ICON_PAUSE =
    '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>';
  const ICON_PLUS =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';
  const ICON_MINUS =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="5" y1="12" x2="19" y2="12"/></svg>';
  const ICON_CHECK =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
  const ICON_STAR =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15 9 22 9.3 17 14 18.5 21 12 17.3 5.5 21 7 14 2 9.3 9 9"/></svg>';
  const ICON_GRIP =
    '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>';

  function switchVersion(i) {
    vi = i;
    langKeep(songs[current], i);
    loadKey();
    renderTabs();
    renderSheet();
    window.scrollTo(0, 0);
  }

  let resumedOnce = false;
  function restoreOpen() {
    // Resume to the LIST, not the song. Auto-opening the last song at launch
    // put the app in the song view backed by a history entry created during
    // page load - which Android Chrome voids, so the first Back gesture exited
    // the app (worked only after a few seconds / an interaction). Landing on
    // the list keeps Back predictable. To preserve the resume feel we scroll
    // the remembered song into view and briefly highlight it (one-tap reopen).
    if (resumedOnce || current !== null) return;
    const t = store.get("opensong", "");
    if (!t) return;
    const idx = currentMatches.findIndex((s) => s.title === t);
    if (idx < 0) return; // not in the current tab/list yet; a later refresh retries
    const row = listEl.children[idx];
    if (!row) return;
    resumedOnce = true;
    row.classList.add("just-open");
    row.scrollIntoView({ block: "center" });
    setTimeout(() => row.classList.remove("just-open"), 2400);
  }
  // open from the list: set up the swipe sequence from the current view
  // which of the twelve skies a key wears; a minor key wears its relative major's
  function wearSky(el, key) {
    const m = /^([A-G])([#b]?)(m(?!aj))?/.exec(key || "C");
    let pc = m ? { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]] : 0;
    if (m) pc += m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0;
    const minor = !!(m && m[3]);
    pc = (pc + (minor ? 3 : 0) + 12) % 12;
    el.className = el.className.replace(/ ?\b(sky-\d+|minor)\b/g, "") + " sky-" + pc + (minor ? " minor" : "");
  }
  // the cover grows into the song's header, where the browser can do it
  let opening = false;
  function openFromRow(song, tile) {
    if (current !== null || opening) return; // a second tap while the first is on its way
    if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches)
      return openSong(song);
    // the page is entered at once, so a very quick Back finds it, not the app's exit
    enterPage({ view: "song" });
    opening = true;
    const head = songView.querySelector(".title-row");
    tile.style.viewTransitionName = "art";
    const t = document.startViewTransition(() => {
      tile.style.viewTransitionName = "";
      if (!opening) return; // Back came first
      opening = false;
      head.style.viewTransitionName = "art";
      openSong(song, true);
    });
    t.finished.finally(() => (head.style.viewTransitionName = ""));
  }
  function openSong(song, entered) {
    // push a history entry so the phone's Back gesture returns to the list
    // (instead of leaving the app); popstate closes the song.
    if (!entered) enterPage({ view: "song" });
    navList = currentMatches.slice();
    navPos = navList.indexOf(song);
    showSong(songs.indexOf(song));
  }
  // swipe / arrow navigation within the current sequence
  function gotoNav(d) {
    if (current === null) return;
    // self-heal: if the sequence got stale (e.g. after a catalog rebuild)
    if (navPos < 0 || navList.indexOf(songs[current]) < 0) syncNav();
    if (navPos < 0) return;
    const np = navPos + d;
    if (np < 0 || np >= navList.length) return;
    const idx = songs.indexOf(navList[np]);
    if (idx < 0) return;
    navPos = np;
    showSong(idx, d);
  }
  // rebuild the swipe sequence around the open song (after a catalog rebuild)
  function syncNav() {
    if (current === null) return;
    navList = currentMatches.slice();
    navPos = navList.indexOf(songs[current]);
  }
  function animateSheet(dir) {
    const name = dir > 0 ? "songNext" : dir < 0 ? "songPrev" : "songIn";
    [titleEl, keylineEl, sheetEl].forEach((el) => {
      el.style.animation = "none";
      void el.offsetWidth; // reflow so the animation re-runs
      el.style.animation = name + " var(--t-med) var(--ease)";
    });
  }
  function showSong(i, dir = 0) {
    if (current === null) listScrollY = window.scrollY;
    current = i;
    store.set("opensong", songs[i].title); // survive a page refresh
    vi = langIn(songs[i]);
    stopScroll();
    titleEl.textContent = songs[i].title;
    loadKey();
    renderTabs();
    renderSheet();
    syncSetFlow();
    updateSetBtn();
    updateFavBtn();
    // BOTH conditions: the song must be saved (uid) AND the viewer must be an
    // admin. This ran after updateAdminUI() and used to re-show Edit to signed-out
    // readers every time a song was opened, silently undoing the auth gate.
    $("edit-btn").classList.toggle("hidden", !songs[i].uid || !loggedIn());
    listView.classList.add("hidden");
    songView.classList.remove("hidden");
    fabWrap.classList.remove("hidden");
    closeControls(); // start with the bubble closed
    requestWakeLock();
    window.scrollTo(0, 0);
    progressEl.classList.remove("hidden");
    updateProgress();
    animateSheet(dir);
  }

  // Opened from a set, a song knows its place: the way back is named after the
  // set, and the next song waits at the end of this one.
  function syncSetFlow() {
    const plan = service();
    const set = listMode === "set" && !lastFilter.trim() ? (plan ? { name: serviceName(plan) } : activeSet()) : null;
    const now = serviceItem(songs[current]);
    if (now) keySeen(now); // it is open in the new key: no longer news
    const here = set && navPos >= 0;
    $("back").querySelector("span").textContent = here
      ? now // counted as in the list, where a song we do not have still takes a place
        ? plan.songs.indexOf(now) + 1 + " of " + plan.songs.length
        : navPos + 1 + " of " + navList.length
      : TAB_TITLES[listMode] === APP_NAME
        ? "Songs"
        : TAB_TITLES[listMode];
    $("back").setAttribute("aria-label", here ? "Back to " + set.name : "Back");
    const next = here ? navList[navPos + 1] : null;
    songView.classList.toggle("in-set", !!next);
    $("next-song").classList.toggle("hidden", !next);
    if (!next) return;
    const two = titleIn(next);
    const nextKey = (serviceItem(next) || {}).key || next.key;
    $("next-key").textContent = (nextKey || "\u00B7").slice(0, 3);
    wearSky($("next-key"), nextKey);
    $("next-pos").textContent = "Next in " + set.name;
    $("next-title").textContent = two ? two.a : next.title;
  }
  function closeSong() {
    store.set("opensong", "");
    document.documentElement.classList.remove("stage");
    $("stage-btn").setAttribute("aria-checked", "false");
    stopScroll();
    releaseWakeLock();
    current = null;
    scheduleFitColumns(); // drop html.fit2col; the list is never two-column
    songView.classList.add("hidden");
    listView.classList.remove("hidden");
    fabWrap.classList.add("hidden");
    closeControls();
    progressEl.classList.add("hidden");
    // reflect set changes made while the song was open, then restore place
    renderList();
    updateSetCount();
    window.scrollTo(0, listScrollY);
  }

  // ---- reading / autoscroll progress bar ----
  const progressEl = $("progress"),
    progressFill = $("progress-fill");
  function updateProgress() {
    const max = document.documentElement.scrollHeight - window.innerHeight;
    const pct = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
    progressFill.style.width = (pct * 100).toFixed(1) + "%";
  }
  window.addEventListener(
    "scroll",
    () => {
      if (current === null) return;
      updateProgress();
    },
    { passive: true },
  );

  // ---- keep screen awake while a song is open ----
  let wakeLock = null;
  async function requestWakeLock() {
    if (!("wakeLock" in navigator)) return;
    try {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => {
        wakeLock = null;
      });
    } catch {
      /* denied or unsupported - silently ignore */
    }
  }
  function releaseWakeLock() {
    try {
      if (wakeLock) wakeLock.release();
    } catch {}
    wakeLock = null;
  }
  // re-acquire after the tab/app returns to the foreground
  document.addEventListener("visibilitychange", () => {
    if (
      document.visibilityState === "visible" &&
      current !== null &&
      !wakeLock
    ) {
      requestWakeLock();
    }
  });

  function transpose(step) {
    delta = (delta + step) % 12; // twelve steps are the same key again, never a dead button
    store.set(trKey(), String(delta));
    renderSheet();
  }
  function resetTranspose() {
    if (delta === 0) return;
    delta = 0;
    store.set(trKey(), "0");
    renderSheet();
  }
  function setCapo(n) {
    if (current === null) return;
    capo = Math.min(9, Math.max(0, n));
    store.set("capo:" + songs[current].title, String(capo));
    renderSheet();
  }
  function showCapo(v) {
    const shape = capo && v.key ? fixEnharmonic(keyName(v.key, shift()) || "") : "";
    $("capo-now").textContent = capo ? String(capo) : "Off";
    $("capo-sub").textContent = !capo
      ? "For guitar"
      : shape
        ? "Play " + shape + " shapes"
        : "Chords show the shapes to play";
    $("capo-pill").textContent = "Capo " + capo;
    $("capo-pill").classList.toggle("hidden", !capo);
    $("quickbar").classList.toggle("has-capo", !!capo);
  }

  // our own short glide: native "smooth" is slow, and old Safari has none
  let glideId = 0;
  function glide(to) {
    const from = window.scrollY,
      id = ++glideId,
      t0 = performance.now();
    const step = (now) => {
      if (id !== glideId) return;
      const p = Math.min(1, (now - t0) / 260);
      window.scrollTo(0, Math.round(from + (to - from) * (1 - Math.pow(1 - p, 3))));
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  // Page turn, for Bluetooth foot pedals (they type arrow or page keys) and
  // keyboards: most of a screen at a time; past the last page, the next song.
  function turnPage(dir) {
    const max = document.documentElement.scrollHeight - window.innerHeight;
    const last = sheetEl.getBoundingClientRect().bottom - (parseFloat(getComputedStyle(sheetEl).paddingBottom) || 0);
    const atEnd = window.scrollY >= max - 2 || last <= window.innerHeight - 90;
    if (dir > 0 && atEnd) return gotoNav(1);
    if (dir < 0 && window.scrollY < 4) return gotoNav(-1);
    const page = window.innerHeight - 150; // keep a line or two in view
    glide(Math.min(max, Math.max(0, window.scrollY + dir * page)));
  }

  // ---- tempo / tap-tempo (song header) ----
  function injectTempo(cp, bpm) {
    const t = String(cp);
    if (!bpm) return t.replace(/\{tempo:[^}]*\}\s*\n?/i, "");
    return /\{tempo:/i.test(t)
      ? t.replace(/\{tempo:[^}]*\}/i, "{tempo: " + bpm + "}")
      : "{tempo: " + bpm + "}\n" + t;
  }
  function updateBpmDisplay(listening) {
    const el = $("qt-bpm");
    if (!el) return;
    const bpm = current !== null ? songs[current].bpm : 0;
    el.classList.toggle("tapping", !!listening);
    el.classList.toggle("has-bpm", !!bpm);
    // Idle with no tempo it is just a labelled control; once there IS a number
    // that number is the whole point, so show it big and nothing else.
    el.classList.toggle("big", !!bpm);
    el.textContent = bpm ? String(bpm) : listening ? "…" : "BPM";
  }
  let hdrTaps = [],
    bpmTimer = null;
  function qtTap() {
    if (current === null) return;
    const now = performance.now();
    if (hdrTaps.length && now - hdrTaps[hdrTaps.length - 1] > 2000) hdrTaps = [];
    hdrTaps.push(now);
    if (hdrTaps.length > 8) hdrTaps.shift();
    if (hdrTaps.length < 2) {
      updateBpmDisplay(true);
      return;
    }
    let sum = 0;
    for (let i = 1; i < hdrTaps.length; i++) sum += hdrTaps[i] - hdrTaps[i - 1];
    const bpm = Math.round(60000 / (sum / (hdrTaps.length - 1)));
    if (bpm < 30 || bpm > 300) return;
    songs[current].bpm = bpm; // live: autoscroll uses it immediately
    updateBpmDisplay(true);
    // persist a short moment after the last tap (admins/local; else session-only)
    clearTimeout(bpmTimer);
    bpmTimer = setTimeout(() => {
      updateBpmDisplay(false);
      persistBpm(bpm);
    }, 1600);
  }
  async function persistBpm(bpm) {
    if (current === null) return;
    const song = songs[current];
    const uid = song.uid || "";
    if (uid.startsWith("g:") && sbOn()) {
      const row = getGlobalCache().find(
        (x) => "g:" + (x.num != null ? x.num : x.id) === uid,
      );
      if (!row) return;
      let data = row.data;
      if (data && typeof data === "object" && data.versions) {
        data = JSON.parse(JSON.stringify(data));
        data.versions.forEach((v) => {
          v.text = injectTempo(v.text || v.chordpro || "", bpm);
        });
      } else {
        data = injectTempo(String(data), bpm);
      }
      const res = await sbWrite({ data, src: null }, uid.slice(2));
      if (res.ok) await refreshGlobal(); // not an admin -> stays session-only, no nag
    } else if (uid && !uid.startsWith("g:")) {
      const list = getUserSongs();
      const s = list.find((x) => x.id === uid);
      if (s) {
        s.chordpro = injectTempo(s.chordpro || "", bpm);
        s.bpm = String(bpm);
        saveUserSongs(list);
      }
    }
  }
  // admin: bake the current transpose into the song as its real key (for everyone)
  async function bakeTranspose() {
    if (current === null || delta === 0) return;
    const song = songs[current];
    if (!song.uid || !song.uid.startsWith("g:") || !sbOn()) return;
    const v = song.versions[vi];
    if (!ensureParsed(v)) return;
    if (!(await askConfirm("Save key for everyone", "This rewrites the song's chords.", { okLabel: "Save key" })))
      return;
    let cp;
    try {
      cp = new CS.ChordProFormatter().format(v.parsed.transpose(delta));
    } catch {
      await askNotice("Couldn't transpose", "This song could not be transposed.");
      return;
    }
    const newKey = fixEnharmonic(keyName(v.key, delta) || v.key || "");
    if (newKey)
      cp = /\{key:/i.test(cp)
        ? cp.replace(/\{key:[^}]*\}/i, "{key: " + newKey + "}")
        : "{key: " + newKey + "}\n" + cp;
    const row = getGlobalCache().find(
      (x) => "g:" + (x.num != null ? x.num : x.id) === song.uid,
    );
    if (!row) return;
    let data = row.data;
    if (data && typeof data === "object" && data.versions) {
      data = JSON.parse(JSON.stringify(data));
      if (data.versions[vi]) data.versions[vi].text = cp;
    } else {
      data = cp;
    }
    let res = await sbWrite({ data, src: null }, song.uid.slice(2));
    if (res.needLogin) {
      if (!(await promptLogin())) return;
      res = await sbWrite({ data, src: null }, song.uid.slice(2));
    }
    if (!res.ok) {
      await askNotice("Couldn't save the key", "Check your connection and that you're still signed in.");
      return;
    }
    store.set(trKey(), "0");
    const uid = song.uid;
    await refreshGlobal();
    delta = 0;
    rerenderOpen(uid, true);
    toast("Key saved for everyone");
  }

  // ---- place chords by tapping ----
  // The song as you will see it: every word is a target. Tap one, then a chord
  // from the song's key. It works on real positions (line, character), never on
  // spaces in a sheet, so a chord lands and stays on the syllable you chose.
  let pl = null; // { lines, sel:{li,pos,ci}, undo:[], ids }
  const PL_SPLIT = /(\[[^\]]*\])/g;
  function plParse(cp) {
    return cp.split("\n").map((raw) => {
      if (/^\s*\{/.test(raw) || !raw.trim()) return { raw };
      let text = "";
      const chords = [];
      raw.split(PL_SPLIT).forEach((p) => {
        const m = p.match(/^\[([^\]]*)\]$/);
        if (m) chords.push({ pos: text.length, sym: m[1] });
        else text += p;
      });
      return { text, chords };
    });
  }
  function plSerialize(lines) {
    return lines
      .map((l) => {
        if (l.raw !== undefined) return l.raw;
        let out = "",
          at = 0;
        l.chords.forEach((c) => {
          out += l.text.slice(at, c.pos) + "[" + c.sym + "]";
          at = c.pos;
        });
        return out + l.text.slice(at);
      })
      .join("\n");
  }
  const FLAT_KEYS = /^(F|Bb|Eb|Ab|Db|Gb|Cb|Dm|Gm|Cm|Fm|Bbm|Ebm)$/;
  const SHARPS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const FLATS = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
  // the chords a song in this key actually uses, then any others already in it
  function plPalette(key, lines) {
    const m = /^([A-G])([#b]?)(m(?!aj))?/.exec(key || "");
    const fam = [];
    if (m) {
      const names = FLAT_KEYS.test(m[1] + m[2] + (m[3] || "")) ? FLATS : SHARPS;
      const i = SHARPS.indexOf(m[1] + m[2]) >= 0 ? SHARPS.indexOf(m[1] + m[2]) : FLATS.indexOf(m[1] + m[2]);
      const n = (d) => names[(i + d + 12) % 12];
      if (i >= 0)
        fam.push(
          ...(m[3]
            ? [n(0) + "m", n(3), n(5) + "m", n(7) + "m", n(8), n(10), n(7)]
            : [n(0), n(2) + "m", n(4) + "m", n(5), n(7), n(9) + "m", n(0) + "/" + n(4), n(7) + "/" + n(11)]),
        );
    }
    const count = {};
    lines.forEach((l) => (l.chords || []).forEach((c) => (count[c.sym] = (count[c.sym] || 0) + 1)));
    const used = Object.keys(count).filter((c) => !fam.includes(c)).sort((x, y) => count[y] - count[x]);
    return fam.concat(used).slice(0, 14);
  }
  function openPlacer(n) {
    const id = (x) => x + (n === 2 ? "2" : "");
    const text = $(id("ed-text")).value;
    if (!text.trim()) {
      askNotice("Lyrics first", "Type or paste the words, then place the chords on them.");
      return;
    }
    const key = $(id("ed-key")).value.trim();
    const cp = restoreExact(buildChordPro("", "", "", text, $(id("ed-german")).checked, ""));
    const lines = plParse(cp.replace(/^\s+|\s+$/g, ""));
    pl = { lines, sel: null, undo: [], id, key: key || keyOf(cp) };
    document.activeElement && document.activeElement.blur();
    $("placer").classList.remove("hidden");
    windowsChanged();
    $("pl-body").scrollTop = 0;
    plDraw();
  }
  function plDraw() {
    const body = $("pl-body"),
      y = body.scrollTop;
    body.innerHTML = "";
    pl.lines.forEach((l, li) => {
      const row = document.createElement("div");
      if (l.raw !== undefined) {
        const c = l.raw.match(/^\s*\{(?:comment|c|ci)\s*:\s*(.+?)\}/i);
        if (!c) return;
        row.className = "pl-label";
        row.textContent = c[1];
        body.appendChild(row);
        return;
      }
      row.className = "pl-line";
      // cut the line at every word and at every chord
      const cuts = new Set();
      const words = /\S+\s*/g;
      let w;
      while ((w = words.exec(l.text))) cuts.add(w.index);
      l.chords.forEach((c) => cuts.add(c.pos));
      const at = [...cuts].filter((p) => p < l.text.length).sort((x, z) => x - z);
      const seg = (pos, end, ci, last) => {
        const b = document.createElement("button");
        const sel = pl.sel && pl.sel.li === li && pl.sel.ci === ci && pl.sel.pos === pos;
        b.className = "pl-seg" + (last ? " end" : "") + (sel ? " sel" : "");
        const top = document.createElement("b"),
          low = document.createElement("span");
        top.textContent = ci >= 0 ? l.chords[ci].sym : " ";
        low.textContent = last ? "+" : l.text.slice(pos, end) || " ";
        b.append(top, low);
        b.setAttribute("aria-label", (ci >= 0 ? l.chords[ci].sym + " on " : "") + (last ? "end of line" : low.textContent.trim()));
        b.addEventListener("click", () => {
          pl.sel = sel ? null : { li, pos, ci };
          plDraw();
        });
        row.appendChild(b);
      };
      at.forEach((pos, i) => {
        const end = i + 1 < at.length ? at[i + 1] : l.text.length;
        const here = l.chords.map((c, ci) => (c.pos === pos ? ci : -1)).filter((ci) => ci >= 0);
        // two chords on one spot: the first ones stand alone, the last has the word
        here.slice(0, -1).forEach((ci) => seg(pos, pos, ci));
        seg(pos, end, here.length ? here[here.length - 1] : -1);
      });
      l.chords.forEach((c, ci) => {
        if (c.pos >= l.text.length) seg(c.pos, c.pos, ci);
      });
      seg(l.text.length, l.text.length, -1, true);
      body.appendChild(row);
    });
    body.scrollTop = y;
    const s = pl.sel;
    const cur = s && s.ci >= 0 ? pl.lines[s.li].chords[s.ci].sym : "";
    $("pl-tools").classList.toggle("hidden", !s);
    $("pl-tip").classList.toggle("hidden", !!s);
    $("pl-tip").textContent = "Tap a word to put a chord on it";
    $("pl-undo").disabled = !pl.undo.length;
    ["pl-left", "pl-right", "pl-remove"].forEach((i) => ($(i).disabled = !cur));
    if (!s) return;
    const box = $("pl-chords");
    box.innerHTML = "";
    plPalette(pl.key, pl.lines).forEach((c) => {
      const b = document.createElement("button");
      b.textContent = c;
      if (c === cur) b.className = "on";
      b.addEventListener("click", () => plPut(c));
      box.appendChild(b);
    });
    $("pl-other").value = "";
    // the palette just took part of the screen: keep the chosen word above it
    const el = body.querySelector(".sel");
    if (el) {
      const r = el.getBoundingClientRect(),
        v = body.getBoundingClientRect();
      if (r.bottom > v.bottom - 12) body.scrollTop += r.bottom - v.bottom + 40;
      if (r.top < v.top) body.scrollTop -= v.top - r.top + 40;
    }
  }
  function plChange(fn) {
    pl.undo.push(JSON.stringify([pl.lines, pl.sel]));
    fn(pl.lines[pl.sel.li], pl.sel);
    plDraw();
  }
  function plPut(sym) {
    if (!pl.sel) return;
    plChange((l, s) => {
      if (s.ci >= 0) {
        l.chords[s.ci].sym = sym;
        return;
      }
      // the + at the end adds a beat after the last word (or the last chord)
      if (s.pos >= l.text.length && (l.text && !/\s$/.test(l.text) || l.chords.some((c) => c.pos >= l.text.length))) {
        l.text += " ";
        s.pos = l.text.length;
      }
      let i = l.chords.findIndex((c) => c.pos > s.pos);
      if (i < 0) i = l.chords.length;
      l.chords.splice(i, 0, { pos: s.pos, sym });
      s.ci = i;
    });
  }
  function plNudge(d) {
    if (!pl.sel || pl.sel.ci < 0) return;
    const l = pl.lines[pl.sel.li],
      c = l.chords[pl.sel.ci];
    const lo = pl.sel.ci ? l.chords[pl.sel.ci - 1].pos : 0;
    const hi = pl.sel.ci + 1 < l.chords.length ? l.chords[pl.sel.ci + 1].pos : l.text.length;
    const to = c.pos + d;
    if (to < lo || to > hi) return;
    plChange((_, s) => {
      c.pos = to;
      s.pos = to;
    });
  }
  function closePlacer() {
    if (!pl) return;
    if (pl.undo.length) {
      const cp = plSerialize(pl.lines);
      rememberExactFirst(cp);
      const ta = $(pl.id("ed-text"));
      ta.value = chordproToSheet(cp).text;
      $(pl.id("ed-german")).checked = false; // it is written in B now
      scheduleDraft();
    }
    pl = null;
    $("placer").classList.add("hidden");
    windowsChanged();
  }

  // ---- chord popover: tap a chord for its diagram; admins can edit it ----
  let cpCi = -1; // index of the tapped chord among the sheet's non-empty chords
  function canEditChord() {
    if (current === null) return false;
    const uid = songs[current].uid || "";
    if (!uid) return false; // seed songs can't be persisted
    return uid.startsWith("g:") ? loggedIn() : true; // local songs: no login
  }
  // The chord card lies at the bottom of the screen and nothing else moves: the
  // song keeps its place, may be scrolled, and the next chord is one tap away.
  let cpShapes = [],
    cpAt = 0;
  function openChordPop(chordEl) {
    const name = chordEl.textContent.trim();
    if (!name) return;
    const ci = parseInt(chordEl.dataset.ci, 10);
    if (shown("chordpop") && ci === cpCi) return closeChordPop(); // the same chord again
    cpCi = ci;
    markChord(chordEl);
    $("cp-name").textContent = name;
    const plain = name.replace(/^\((.*)\)$/, "$1");
    cpShapes = window.ChordDiagram ? ChordDiagram.shapes(plain) : [];
    cpAt = 0;
    $("cp-notes").textContent = cpShapes.length ? ChordDiagram.notes(plain).join("  ") : "";
    drawShape();
    $("cp-edit").classList.toggle("hidden", !canEditChord());
    $("cp-editrow").classList.add("hidden");
    $("cp-err").classList.add("hidden");
    $("chordpop").classList.remove("hidden");
    // at the top instead when it would cover the very chord that was tapped
    const pop = $("chordpop");
    const r = chordEl.getBoundingClientRect();
    pop.classList.remove("at-top");
    pop.classList.toggle("at-right", r.left < innerWidth / 2); // sideways phones
    const c = $("cp-card").getBoundingClientRect();
    pop.classList.toggle("at-top", r.bottom > c.top - 6 && r.right > c.left && r.left < c.right);
    windowsChanged();
  }
  function markChord(el) {
    sheetEl.querySelectorAll(".chord.tapped").forEach((x) => x.classList.remove("tapped"));
    if (el) el.classList.add("tapped");
  }
  function drawShape() {
    const s = cpShapes[cpAt];
    $("cp-body").innerHTML = s ? ChordDiagram.svg(s) : '<div class="cp-nodia">No diagram<br>for this chord</div>';
    if (s) {
      $("cp-body").setAttribute("role", "img");
      $("cp-body").setAttribute("aria-label", "Strings from low E: " + s.frets.map((f) => (f < 0 ? "not played" : f || "open")).join(", "));
    } else $("cp-body").removeAttribute("role");
    $("cp-pos").classList.toggle("hidden", cpShapes.length < 2);
    $("cp-count").textContent = cpAt + 1 + " of " + cpShapes.length;
  }
  function stepShape(by) {
    cpAt = (cpAt + by + cpShapes.length) % cpShapes.length;
    drawShape();
  }
  function closeChordPop() {
    cpCi = -1;
    if (!shown("chordpop")) return;
    markChord(null);
    $("chordpop").classList.add("hidden");
    windowsChanged();
  }
  function startChordEdit() {
    $("cp-editrow").classList.remove("hidden");
    $("chordpop").classList.add("at-top"); // clear of the keyboard
    const inp = $("cp-input");
    inp.value = $("cp-name").textContent;
    inp.focus();
    inp.select();
  }
  function cpError(msg) {
    const e = $("cp-err");
    e.textContent = msg;
    e.classList.remove("hidden");
  }
  async function saveChordEdit() {
    if (current === null || cpCi < 0) return closeChordPop();
    const song = songs[current];
    const v = song.versions[vi];
    if (!v || !ensureParsed(v)) return closeChordPop();
    let val = $("cp-input").value.trim();
    if (!val) return; // empty would silently drop the chord; require a value
    if (val === $("cp-name").textContent) return closeChordPop();
    val = canonChord(val); // saved in the one spelling, or not at all
    if (!val) {
      cpError("Chord not recognised. Check the spelling.");
      return;
    }
    const parens = /^\(.*\)$/.test(val);
    let core = parens ? val.slice(1, -1) : val;
    // the sheet may be shown transposed: store the chord untransposed so it
    // renders back to what was typed at the current offset
    if (shift() !== 0) {
      let ch = null;
      try {
        ch = CS.Chord.parse(core);
      } catch {}
      if (!ch) {
        cpError("Chord not recognised. Check the spelling.");
        return;
      }
      core = fixEnharmonic(ch.transpose(-shift()).toString());
    }
    const stored = parens ? "(" + core + ")" : core;
    // find the cpCi-th non-empty chord pair (same order as the rendered sheet)
    let n = 0,
      pair = null;
    v.parsed.lines.forEach((l) =>
      l.items.forEach((it) => {
        if (pair || !(it instanceof CS.ChordLyricsPair)) return;
        if (!(it.chords && it.chords.trim())) return;
        if (n === cpCi) pair = it;
        n++;
      }),
    );
    if (!pair) return closeChordPop();
    const oldChord = pair.chords;
    pair.chords = stored;
    let cp;
    try {
      cp = new CS.ChordProFormatter().format(v.parsed);
    } catch {
      pair.chords = oldChord;
      cpError("Couldn't rewrite the song.");
      return;
    }
    const uid = song.uid;
    if (uid && uid.startsWith("g:") && sbOn()) {
      const row = getGlobalCache().find(
        (x) => "g:" + (x.num != null ? x.num : x.id) === uid,
      );
      if (!row) {
        pair.chords = oldChord;
        return closeChordPop();
      }
      let data = row.data;
      if (data && typeof data === "object" && data.versions) {
        data = JSON.parse(JSON.stringify(data));
        // versions are shown sorted (English first): match by text, then lang
        const dv =
          data.versions.find((x) => (x.text || x.chordpro || "") === v.raw) ||
          data.versions.find((x) => (x.lang || "") === (v.lang || "")) ||
          data.versions[vi];
        if (!dv) {
          pair.chords = oldChord;
          return closeChordPop();
        }
        dv.text = cp;
      } else {
        data = cp;
      }
      const upd = { data, src: null };
      if (hasPrevCol) upd.prev = row.data; // keep "restore previous" working
      let res = await sbWrite(upd, uid.slice(2));
      if (res.needLogin) {
        if (!(await promptLogin())) {
          pair.chords = oldChord;
          return;
        }
        res = await sbWrite(upd, uid.slice(2));
      }
      if (!res.ok) {
        pair.chords = oldChord;
        cpError("Couldn't save. Check your connection / admin login.");
        return;
      }
      closeChordPop();
      await refreshGlobal();
      rerenderOpen(uid, true);
      toast("Chord saved for everyone");
    } else if (uid && !uid.startsWith("g:")) {
      const list = getUserSongs();
      const s = list.find((x) => x.id === uid);
      if (s) {
        s.chordpro = cp;
        saveUserSongs(list);
      }
      closeChordPop();
      build();
      renderList();
      rerenderOpen(uid);
    } else {
      pair.chords = oldChord;
      closeChordPop();
    }
  }

  // ---- lyrics-only (hide chords) ----
  function applyChords() {
    const on = store.get("chords", "1") !== "0";
    sheetEl.classList.toggle("lyrics-only", !on);
    // the same switch lives in Settings and in the song's Options
    $("chords-btn").setAttribute("aria-checked", String(on));
    $("set-chords").setAttribute("aria-checked", String(on));
    scheduleFitColumns();
  }
  function toggleChords() {
    store.set("chords", store.get("chords", "1") !== "0" ? "0" : "1");
    applyChords();
  }

  // ---- add/remove the open song to the set ----
  function updateSetBtn() {
    const btn = $("set-btn");
    if (!btn || current === null) return;
    const inSet = setHas(songs[current].title);
    btn.classList.toggle("on", inSet);
    btn.innerHTML =
      (inSet ? ICON_CHECK : ICON_PLUS) +
      "<span>" +
      (inSet ? "In set" : "Add to set") +
      "</span>";
    btn.setAttribute("aria-pressed", String(inSet));
  }
  function toggleSet() {
    if (current === null) return;
    setToggle(songs[current].title);
    updateSetBtn();
  }

  // ---- floating controls bubble (FAB) ----
  const fabWrap = $("fab-wrap");
  function openControls() {
    fabWrap.classList.add("open");
    $("fab").setAttribute("aria-expanded", "true");
    $("fab-label").textContent = "Close";
    windowsChanged();
  }
  function closeControls() {
    if (!fabWrap.classList.contains("open")) return;
    fabWrap.classList.remove("open");
    $("fab").setAttribute("aria-expanded", "false");
    $("fab-label").textContent = "Options";
    windowsChanged();
  }
  function toggleControls() {
    fabWrap.classList.contains("open") ? closeControls() : openControls();
  }

  // ---- font size ----
  let size = parseFloat(store.get("size", "1.0"));
  function applySize() {
    size = Math.min(2.2, Math.max(0.8, size));
    document.documentElement.style.setProperty(
      "--sheet-size",
      size.toFixed(2) + "rem",
    );
    store.set("size", size.toFixed(2));
    document.querySelectorAll("[data-size-now]").forEach((el) => {
      el.textContent = Math.round(size * 100) + "%";
    });
    scheduleFitColumns();
  }
  // ---- pinch-to-zoom the lyrics (two fingers, while a song is open) ----
  let pinchDist = 0,
    pinchSize = 1;
  const twoDist = (t) =>
    Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  window.addEventListener(
    "touchstart",
    (e) => {
      if (current !== null && e.touches.length === 2) {
        pinchDist = twoDist(e.touches);
        pinchSize = size;
      }
    },
    { passive: true },
  );
  window.addEventListener(
    "touchmove",
    (e) => {
      if (current !== null && e.touches.length === 2 && pinchDist) {
        e.preventDefault();
        size = pinchSize * (twoDist(e.touches) / pinchDist);
        applySize();
      }
    },
    { passive: false },
  );
  window.addEventListener(
    "touchend",
    (e) => {
      if (e.touches.length < 2) pinchDist = 0;
    },
    { passive: true },
  );

  // ---- theme ----
  function applyTheme(t) {
    document.documentElement.setAttribute("data-theme", t);
    // tell the browser the page is this scheme so phone "force dark" doesn't
    // override our light theme
    document.documentElement.style.colorScheme = t === "light" ? "light" : "dark";
    $("theme-btn").setAttribute("aria-checked", String(t !== "light"));
    document
      .querySelector('meta[name="theme-color"]')
      .setAttribute("content", "#463e80");
    store.set("theme", t);
  }

  // ---- autoscroll ----
  let scrolling = false,
    rafId = null,
    scrollAcc = 0;
  let scrollMult = parseFloat(store.get("scrollmult", "1")) || 1;
  let scrollLastTs = 0;
  const scrollBtn = $("scroll-btn");
  // effective auto-scroll speed in px/sec: BPM-derived when the song has a
  // tempo (faster songs scroll faster), else a sensible default; scaled by the
  // current text size and the user's slow/fast trim (scrollMult).
  function scrollPPS() {
    const bpm = current !== null ? songs[current].bpm : 0;
    const base = bpm ? bpm * 0.25 : 34; // px per second (gentle; slow/fast trims)
    return Math.max(6, base * (size || 1) * scrollMult);
  }
  function tick(ts) {
    if (!scrolling) return;
    if (!scrollLastTs) scrollLastTs = ts;
    const dt = Math.min(80, ts - scrollLastTs); // clamp big gaps (tab away)
    scrollLastTs = ts;
    scrollAcc += (scrollPPS() * dt) / 1000;
    if (scrollAcc >= 1) {
      const px = Math.floor(scrollAcc);
      window.scrollBy(0, px);
      scrollAcc -= px;
    }
    updateProgress();
    if (window.innerHeight + window.scrollY >= document.body.scrollHeight - 2) {
      stopScroll();
      return;
    }
    rafId = requestAnimationFrame(tick);
  }
  function drawScrollBtn() {
    scrollBtn.classList.toggle("on", scrolling);
    scrollBtn.setAttribute("aria-pressed", String(scrolling));
    scrollBtn.innerHTML = scrolling
      ? ICON_PAUSE + "<span>Pause</span>"
      : ICON_PLAY + "<span>Scroll</span>";
  }
  // fixed steps, so slower and faster always meet again at 1.0x
  const SPEEDS = [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.2, 1.4, 1.6, 1.8, 2, 2.5, 3, 3.5, 4];
  function setScrollMult(m) {
    scrollMult = Math.min(4, Math.max(0.3, m));
    store.set("scrollmult", String(scrollMult));
    $("scroll-now").textContent = scrollMult.toFixed(1) + "x";
  }
  function startScroll() {
    if (scrolling) return;
    scrolling = true;
    scrollLastTs = 0;
    scrollAcc = 0;
    drawScrollBtn();
    progressEl.classList.add("scrolling");
    rafId = requestAnimationFrame(tick);
  }
  function stopScroll() {
    scrolling = false;
    if (rafId) cancelAnimationFrame(rafId);
    drawScrollBtn();
    progressEl.classList.remove("scrolling");
  }

  // ---- utils ----
  function escapeHtml(s) {
    return String(s).replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  }

  // ---- init ----
  function init() {
    document.title = APP_NAME;
    build();
    initSets();
    loadServices();
    updateAdminUI(); // reflect session on first paint (hides + / Edit for readers)
    const imported = checkHashImport();
    // restore the tab you were on (All/Set); a shared link forces the Set tab
    setListMode(imported ? "set" : store.get("listmode", "all"));
    if (!imported) restoreOpen(); // reopen the song that was open before refresh
    refreshGlobal(); // pull the shared catalog (updates the list when it arrives)
    refreshServices();
    if (!loggedIn()) refreshSession().then((ok) => ok && updateAdminUI()); // remember-me
    const sysLight =
      window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: light)").matches;
    applyTheme(store.get("theme", sysLight ? "light" : "dark"));
    applySize();
    applyChords();
    updateSetCount();

    // never start a text selection inside the list (press-and-hold reorders)
    listEl.addEventListener("selectstart", (e) => e.preventDefault());

    const searchClear = $("search-clear");
    const updateSearchClear = () =>
      searchClear &&
      searchClear.classList.toggle("show", searchEl.value.length > 0);
    searchEl.addEventListener("input", (e) => {
      updateSearchClear();
      renderList(e.target.value);
    });
    if (searchClear)
      searchClear.addEventListener("click", () => {
        searchEl.value = "";
        updateSearchClear();
        renderList("");
        searchEl.focus();
      });
    $("theme-btn").addEventListener("click", () =>
      applyTheme(
        document.documentElement.getAttribute("data-theme") === "light"
          ? "dark"
          : "light",
      ),
    );
    // the in-app Back button uses history so it stays in sync with the
    // phone's Back gesture (both pop the entry pushed in openSong)
    $("back").addEventListener("click", () => {
      if (current !== null) leavePage(1);
    });
    $("brand").addEventListener("click", () => {
      if (current !== null) leavePage(1);
      else window.scrollTo(0, 0);
    });
    $("key-save").addEventListener("click", bakeTranspose);
    // quick transpose in the song header (mirrors the FAB key controls)
    $("qt-up").addEventListener("click", () => transpose(1));
    $("qt-down").addEventListener("click", () => transpose(-1));
    $("qt-reset").addEventListener("click", resetTranspose);
    $("qt-bpm").addEventListener("click", qtTap);
    // chord popover (diagram + admin edit)
    sheetEl.addEventListener("click", (e) => {
      const c = e.target.closest(".chord");
      if (c && c.dataset.ci != null) openChordPop(c);
    });
    document.addEventListener("click", (e) => {
      if (shown("chordpop") && !e.target.closest("#cp-card, .chord[data-ci]")) closeChordPop();
    });
    $("cp-close").addEventListener("click", closeChordPop);
    $("cp-prev").addEventListener("click", () => stepShape(-1));
    $("cp-next").addEventListener("click", () => stepShape(1));
    $("cp-edit").addEventListener("click", startChordEdit);
    $("cp-save").addEventListener("click", saveChordEdit);
    $("cp-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter") saveChordEdit();
      if (e.key === "Escape") { e.preventDefault(); closeChordPop(); }
    });
    $("add-btn").addEventListener("click", () => openEditor());
    $("ed-close").addEventListener("click", closeEditor);
    $("ed-save").addEventListener("click", saveEditor);
    $("ed-delete").addEventListener("click", deleteEditor);
    // "Format pasted text": convert whatever is in a text field (chords-above-
    // lyrics, ChordPro, or the mangled per-line copy) into the tidy
    // chords-OVER-lyrics layout the editor uses (same as editing an existing
    // song), moving a detected title/key into their fields. On save,
    // buildChordPro turns that layout back into ChordPro for storage.
    function formatEditorField(textId, nameId, keyId, germanId) {
      const ta = $(textId);
      const raw = ta.value;
      if (!raw.trim() || !window.ChordConvert) return;
      const cp = window.ChordConvert.smartImport(raw, {
        german: $(germanId).checked,
        title: nameId ? $(nameId).value.trim() : "",
        key: keyId ? $(keyId).value.trim() : "",
      });
      rememberExact(cp);
      const sheet = chordproToSheet(cp); // ChordPro -> chords-over-lyrics
      ta.value = sheet.text;
      if (nameId && sheet.name && !$(nameId).value.trim()) $(nameId).value = sheet.name;
      if (keyId && sheet.key && !$(keyId).value.trim()) $(keyId).value = sheet.key;
    }
    $("ed-place").addEventListener("click", () => openPlacer(1));
    $("ed-place2").addEventListener("click", () => openPlacer(2));
    $("pl-done").addEventListener("click", closePlacer);
    $("pl-undo").addEventListener("click", () => {
      [pl.lines, pl.sel] = JSON.parse(pl.undo.pop());
      plDraw();
    });
    $("pl-left").addEventListener("click", () => plNudge(-1));
    $("pl-right").addEventListener("click", () => plNudge(1));
    $("pl-remove").addEventListener("click", () =>
      plChange((l, s) => {
        l.chords.splice(s.ci, 1);
        s.ci = -1;
        pl.sel = null;
      }),
    );
    $("pl-other").addEventListener("keydown", (e) => {
      const v = e.target.value.trim().replace(/[\[\]{}]/g, "");
      if (e.key === "Enter" && v) {
        e.target.blur();
        plPut(v[0].toUpperCase() + v.slice(1));
      }
    });
    $("ed-format").addEventListener("click", () =>
      formatEditorField("ed-text", "ed-name", "ed-key", "ed-german"),
    );
    $("ed-format2").addEventListener("click", () =>
      formatEditorField("ed-text2", null, "ed-key2", "ed-german2"),
    );
    $("ed-biling").addEventListener("change", () =>
      $("ed-block2").classList.toggle("hidden", !$("ed-biling").checked),
    );
    $("ed-lang").addEventListener("input", syncLangLabels);
    $("ed-lang2").addEventListener("input", syncLangLabels);
    // --- draft autosave: one delegated listener, 600ms debounce, flush on hide
    const edDraftCard = $("editor").querySelector(".editor-card");
    edDraftCard.addEventListener("input", scheduleDraft);
    edDraftCard.addEventListener("change", scheduleDraft);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        clearTimeout(draftTimer);
        saveDraftNow();
      }
    });
    $("ed-draft-restore").addEventListener("click", () => {
      const d = JSON.parse(store.get(DRAFT_KEY, "null") || "null");
      if (d && d.f) fillEditor(d.f); // fills every field incl. toggling ed-block2
      $("ed-draft-bar").classList.add("hidden");
    });
    $("ed-draft-discard").addEventListener("click", () => {
      clearDraft();
      $("ed-draft-bar").classList.add("hidden");
    });
    $("ed-login").addEventListener("click", async () => {
      if (await promptLogin()) {
        updateAdminUI();
        refreshGlobal();
      }
    });
    $("ed-logout").addEventListener("click", logoutAdmin);
    // NB: no click-outside-to-close on the editor backdrop - a text selection
    // that ends on the dimmed backdrop would fire a click there and discard
    // unsaved edits. The editor closes only via the Close button (or Save).
    $("pdf-btn").addEventListener("click", () => {
      closeControls();
      setTimeout(() => window.print(), 80);
    });
    $("edit-btn").addEventListener("click", async () => {
      if (current === null || !songs[current].uid) return;
      closeControls();
      const uid = songs[current].uid;
      // start from the newest text: an app left open for days would otherwise
      // save its old copy over another editor's work. Never wait long for it.
      await Promise.race([refreshGlobal(), new Promise((ok) => setTimeout(ok, 1500))]);
      if (current !== null && songs[current].uid === uid) openEditor(uid);
    });
    $("stage-btn").addEventListener("click", () => {
      const on = document.documentElement.classList.toggle("stage");
      $("stage-btn").setAttribute("aria-checked", String(on));
      scheduleFitColumns(); // stage mode scales the sheet 1.5x
    });
    $("track-close").addEventListener("click", closeTrack);
    $("track").addEventListener("click", (e) => e.target === $("track") && closeTrack());
    $("track-done").addEventListener("click", () => {
      const t = band[trackId(trackOf.it, trackOf.song)] || {};
      saveTrack({ keys: [...(t.keys || []), trackOf.it.key], live: !!t.live });
    });
    $("track-live").addEventListener("click", () => {
      const t = band[trackId(trackOf.it, trackOf.song)] || {};
      saveTrack({ keys: t.keys || [], live: !t.live });
    });
    $("link-close").addEventListener("click", closeLink);
    $("link").addEventListener("click", (e) => e.target === $("link") && closeLink());
    $("link-search").addEventListener("input", drawLink);
    $("pc-btn").addEventListener("click", async () => {
      $("pc-sub").textContent = "Checking...";
      await refreshServices(true);
      showServiceState();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") refreshServices();
    });
    $("check-btn").addEventListener("click", () => {
      const n = songs.filter(songIssue).length;
      if (!n) return toast("All " + songs.length + " songs fit the standard");
      setListMode("all");
      activeTag = TO_CHECK;
      renderList();
      window.scrollTo(0, 0);
    });
    $("list-auth-btn").addEventListener("click", async () => {
      if (loggedIn()) {
        logoutAdmin();
      } else {
        await promptLogin();
      }
    });
    $("next-song").addEventListener("click", () => gotoNav(1));
    $("mark").addEventListener("click", () => window.scrollTo(0, 0));
    $("fav-btn").addEventListener("click", () => {
      if (current === null) return;
      favToggle(songs[current].title);
      updateFavBtn();
    });
    $("ed-restore").addEventListener("click", restorePrev);
    // back-to-top (list view only) - quick custom ease (native "smooth" is slow
    // and scales with distance; this is a fixed, snappy ~260ms)
    const totop = $("totop");
    function scrollToTopFast() {
      const start = window.scrollY;
      if (start <= 0) return;
      const dur = 260;
      const t0 = performance.now();
      const ease = (p) => 1 - Math.pow(1 - p, 3); // easeOutCubic
      const step = (now) => {
        const p = Math.min(1, (now - t0) / dur);
        window.scrollTo(0, Math.round(start * (1 - ease(p))));
        if (p < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }
    totop.addEventListener("click", scrollToTopFast);
    window.addEventListener(
      "scroll",
      () => {
        const show = current === null && window.scrollY > 400;
        totop.classList.toggle("hidden", !show);
      },
      { passive: true },
    );
    $("chords-btn").addEventListener("click", toggleChords);
    $("set-chords").addEventListener("click", toggleChords);
    $("set-btn").addEventListener("click", toggleSet);
    $("fab").addEventListener("click", toggleControls);
    // clicks inside the control panel never close it (a button may swap its own
    // icon mid-click, detaching the target and tricking the outside-check below)
    $("fab-panel").addEventListener("click", (e) => e.stopPropagation());
    // tap outside the bubble (on the song) closes it
    document.addEventListener("click", (e) => {
      if (fabWrap.classList.contains("open") && !fabWrap.contains(e.target)) {
        closeControls();
      }
    });
    document.addEventListener("keydown", (e) => {
      const top = topWindow();
      if (top) {
        // Escape = the phone's Back: the top window closes, nothing under it reacts
        if (e.key === "Escape" && !e.defaultPrevented) return top.close();
        if (!top.beside) return;
      }
      if (current === null) return;
      if (e.target.matches && e.target.matches("input, textarea, select")) return;
      if (!$("editor").classList.contains("hidden")) return;
      const dir = { ArrowRight: 1, PageDown: 1, ArrowLeft: -1, PageUp: -1 }[e.key];
      if (!dir) return;
      e.preventDefault();
      turnPage(dir);
    });
    TABS.forEach((m) =>
      $("tab-" + m).addEventListener("click", () => {
        // tapping the tab you are on goes back to the top, as in most apps
        if (m === listMode) window.scrollTo(0, 0);
        else setListMode(m);
      }),
    );

    // Swipe the docked tab bar itself to switch tabs. Deliberately bound
    // to the tab bar and NOT to the list container: build 71 removed a
    // list-container swipe because it fought the per-row favourite/set swipe.
    // The tab bar carries no row gestures, so there is nothing to collide with.
    const tabsEl = $("tabbar");
    if (tabsEl) {
      let tx = 0, ty = 0, tActive = false;
      tabsEl.addEventListener("touchstart", (e) => {
        if (e.touches.length !== 1) { tActive = false; return; }
        tx = e.touches[0].clientX; ty = e.touches[0].clientY; tActive = true;
      }, { passive: true });
      tabsEl.addEventListener("touchend", (e) => {
        if (!tActive) return;
        tActive = false;
        const t = e.changedTouches[0];
        const dx = t.clientX - tx, dy = t.clientY - ty;
        // horizontal-dominant, and far enough to be intentional
        if (Math.abs(dx) < 45 || Math.abs(dx) <= Math.abs(dy)) return;
        const next = TABS[TABS.indexOf(listMode) + (dx < 0 ? 1 : -1)];
        if (next) setListMode(next);
      }, { passive: true });
    }
    $("set-clear").addEventListener("click", async () => {
      if (!getSet().length) return;
      if (!(await askConfirm("Clear set", "Remove every song from this set?", { okLabel: "Clear", danger: true }))) return;
      clearSet();
      renderList();
    });
    // the set's "More" menu: closes on a choice, a tap elsewhere, or Escape
    $("set-more").addEventListener("click", (e) => {
      e.stopPropagation();
      const open = $("set-menu").classList.toggle("hidden") === false;
      $("set-more").setAttribute("aria-expanded", String(open));
      windowsChanged();
      // on a phone held sideways the menu is taller than what is left below it
      const m = $("set-menu");
      m.style.marginTop = "";
      if (open) m.style.marginTop = Math.min(0, innerHeight - 8 - m.getBoundingClientRect().bottom) + "px";
    });
    document.addEventListener("click", closeSetMenu);
    // iOS sends no click to the document from a plain element, only to its own listener
    $("scrim-list").addEventListener("click", closeSetMenu);
    $("scrim-song").addEventListener("click", closeControls);
    // named-set controls
    $("set-select").addEventListener("change", (e) => {
      const v = e.target.value;
      if (v.startsWith("pc:")) {
        pick = v.slice(3);
        renderSetBar();
        renderList();
      } else switchSet(v);
    });
    $("set-new").addEventListener("click", async () => {
      const name = await askPrompt("Name this set", "", "");
      if (name === null) return;
      createSet(name.trim() || "New set");
      renderSetBar();
      updateSetCount();
      renderList();
    });
    $("set-rename").addEventListener("click", async () => {
      const s = activeSet();
      if (!s) return;
      const name = await askPrompt("Rename set", "", s.name);
      if (name === null) return;
      renameSet(s.id, name.trim() || s.name);
      renderSetBar();
    });
    $("set-delete").addEventListener("click", async () => {
      const s = activeSet();
      if (!s) return;
      if (!(await askConfirm("Delete set", 'Delete the set "' + s.name + '"?', { okLabel: "Delete", danger: true }))) return;
      deleteSet(s.id);
      renderSetBar();
      updateSetCount();
      renderList();
    });
    $("set-share").addEventListener("click", shareSet);
    $("share-close").addEventListener("click", closeShare);
    $("share").addEventListener("click", (e) => {
      if (e.target.id === "share") closeShare();
    });
    $("share-copy").addEventListener("click", () => {
      const link = $("share-link").value;
      const said = (t) => ($("share-copy").textContent = t);
      // older iPads and in-app browsers have no clipboard access: copy the field itself
      const byHand = () => {
        const f = $("share-link");
        f.focus();
        f.setSelectionRange(0, link.length);
        let ok = false;
        try {
          ok = document.execCommand("copy");
        } catch {}
        said(ok ? "Copied!" : "Hold the link to copy");
      };
      if (navigator.clipboard) navigator.clipboard.writeText(link).then(() => said("Copied!"), byHand);
      else byHand();
      setTimeout(() => ($("share-copy").textContent = "Copy link"), 2500);
    });
    $("share-native").addEventListener("click", () => {
      if (navigator.share) navigator.share({ url: $("share-link").value }).catch(() => {});
    });
    $("set-import").addEventListener("click", importSetPrompt);
    // swipe anywhere (while a song is open) to move between songs. The list
    // view has NO horizontal-swipe gesture anymore: switching All <-> Set is
    // the bottom tabs only, so a list swipe can never fight the row actions.
    let sx = 0,
      sy = 0,
      swiping = false;
    function swipeStart(x, y, target) {
      swiping = false;
      // never while the editor is open
      if (!$("editor").classList.contains("hidden")) return;
      if (current === null) return; // list view: no swipe gesture
      // song view: no song-switching while the controls bubble is open
      const inChrome =
        target && target.closest && target.closest("#fab-wrap, #editor");
      if (fabWrap.classList.contains("open") || inChrome) return;
      sx = x;
      sy = y;
      swiping = true;
    }
    function swipeEnd(x, y) {
      if (!swiping) return;
      swiping = false;
      const dx = x - sx,
        dy = y - sy;
      if (!(Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.3)) return;
      if (current === null) return; // list view: no tab switch
      gotoNav(dx < 0 ? 1 : -1);
    }
    // touch (phones) - passive so vertical scrolling is unaffected
    window.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length !== 1) {
          swiping = false;
          return;
        }
        swipeStart(e.touches[0].clientX, e.touches[0].clientY, e.target);
      },
      { passive: true },
    );
    window.addEventListener(
      "touchend",
      (e) => {
        const t = e.changedTouches[0];
        if (t) swipeEnd(t.clientX, t.clientY);
      },
      { passive: true },
    );
    document.querySelectorAll("[data-size]").forEach((b) =>
      b.addEventListener("click", () => {
        size += parseFloat(b.dataset.size);
        applySize();
      }),
    );
    scrollBtn.addEventListener("click", () =>
      scrolling ? stopScroll() : startScroll(),
    );
    $("capo-up").addEventListener("click", () => setCapo(capo + 1));
    $("capo-down").addEventListener("click", () => setCapo(capo - 1));
    $("capo-pill").addEventListener("click", (e) => {
      e.stopPropagation(); // the outside-tap handler would close it again
      openControls();
    });
    $("scroll-fast").addEventListener("click", () => setScrollMult(SPEEDS.find((s) => s > scrollMult + 0.04) || 4));
    $("scroll-slow").addEventListener("click", () => setScrollMult([...SPEEDS].reverse().find((s) => s < scrollMult - 0.04) || 0.3));
    setScrollMult(scrollMult);
    drawScrollBtn();
    window.addEventListener("popstate", () => {
      if (backTakenByWindow()) return;
      if (opening) {
        opening = false;
        return;
      }
      // the phone's Back leaves the chord screen first, keeping what was placed
      if (pl) {
        closePlacer();
        history.pushState({ ed: 1 }, "");
        return;
      }
      if (!$("editor").classList.contains("hidden")) {
        if (editorClosing) {
          editorClosing = false;
          closeEditorUI();
          return;
        }
        // desktop: ignore a stray back gesture, keep the editor (and edits) up
        if (editKeepOpen) {
          history.pushState({ ed: 1 }, "");
          return;
        }
        closeEditorUI(); // phones: the back gesture closes the editor
        return;
      }
      if (current !== null) closeSong();
    });
  }
  document.addEventListener("DOMContentLoaded", init);
})();
