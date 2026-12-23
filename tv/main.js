/*
 * Hourly Art for Samsung Tizen TVs.
 *
 * The Raspberry Pi helper picks, checks and prepares each artwork; this app
 * shows it. On the TV each artwork is a short 4K HEVC clip played on the
 * video plane (web graphics on these TVs are only 1920x1080) and paused on
 * its frame. Changes crossfade: the new artwork's still fades in over the
 * old one, the 4K clip is swapped in underneath, then the still fades away.
 * In a browser the 4K JPEG is shown instead.
 *
 * Remote: OK shows or hides the label, Right skips to the next artwork,
 * Up opens settings, Back closes settings or the app.
 *
 * Written for the Chromium in Tizen 5.5 (2020 TVs): no optional chaining,
 * no nullish coalescing.
 */
(function () {
  "use strict";

  // Your Raspberry Pi's address, such as "http://192.168.1.50:8095". Left
  // empty, the app starts in HD mode and the address can be set on the TV
  var DEFAULT_HELPER = "";
  var POLL_MS = 30000;
  var HOLD_AFTER_MS = 400;   // pause this far into the clip; all frames are the same
  var FADE_MS = 2000;        // keep in step with .still's transition in style.css
  var HINT_MS = 9000;

  var COLLECTIONS = {
    paintings: "The Met · European Paintings",
    japanese: "The Met · Japanese Prints",
    european: "The Met · European Prints",
    rijks: "Rijksmuseum",
    cleveland: "Cleveland Museum of Art",
    vangogh: "Van Gogh Museum",
    nga: "National Gallery of Art",
    clevelandmodern: "Cleveland Museum of Art",
    posters: "Vintage posters"
  };
  var LABEL_MODES = [
    { id: "60", text: "1 minute after a change", ms: 60000 },
    { id: "300", text: "5 minutes after a change", ms: 300000 },
    { id: "always", text: "Always", ms: Infinity },
    { id: "off", text: "Off", ms: 0 }
  ];
  // How far the picture is dimmed
  var SHADES = { bright: 0, soft: 0.2, calm: 0.38, dim: 0.55 };
  var BRIGHTNESS_NAMES = { auto: "Follows the time of day", bright: "Bright", soft: "Soft", calm: "Calm", dim: "Dim" };
  var SURROUND_NAMES = { blur: "Blurred artwork", mat: "Gallery mat", solid: "Solid colour" };
  var COLLECTION_NAMES = {
    all: "Everything",
    paintings: "Paintings",
    modern: "Modern art",
    posters: "Vintage posters",
    "met-paintings": "Met · European paintings",
    rijks: "Rijksmuseum paintings",
    cleveland: "Cleveland Museum of Art",
    vangogh: "Van Gogh Museum",
    prints: "Prints",
    japanese: "Japanese woodblock prints",
    european: "European prints"
  };

  var SUBJECT_NAMES = {
    all: "All types",
    landscapes: "Landscapes",
    sea: "Sea and ships",
    portraits: "Portraits",
    stilllife: "Still lifes and flowers",
    city: "Cities and buildings",
    animals: "Animals"
  };

  // The layout is designed for 1920x1080. TVs differ in the page size they
  // give web apps (the Q95T gives 2560x1440), so scale it to fill the screen
  function fitScreen() {
    var z = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    document.documentElement.style.zoom = Math.abs(z - 1) < 0.01 ? "" : String(z);
  }
  fitScreen();
  window.addEventListener("resize", fitScreen);

  var hasAVPlay = typeof webapis !== "undefined" && !!webapis.avplay;
  var $ = function (id) { return document.getElementById(id); };
  if (!hasAVPlay) document.body.classList.add("browser");

  // --- Local preferences -------------------------------------------------------

  function pref(key, fallback) {
    try {
      var v = localStorage.getItem("hourlyart." + key);
      return v === null ? fallback : v;
    } catch (e) { return fallback; }
  }
  function setPref(key, value) {
    try { localStorage.setItem("hourlyart." + key, value); } catch (e) { /* ignore */ }
  }

  function helperAddress() {
    var m = /[?&]helper=([^&]+)/.exec(location.search);
    if (m) return decodeURIComponent(m[1]);
    var saved = pref("helper", "");
    if (saved) return saved;
    if (/^https?:$/.test(location.protocol)) return location.origin;
    return DEFAULT_HELPER;
  }
  function normalise(addr) {
    addr = String(addr || "").replace(/\s+/g, "").replace(/,/g, ".").replace(/\/+$/, "");
    if (!addr) return "";
    if (!/^https?:\/\//.test(addr)) addr = "http://" + addr;
    if (!/:\d+$/.test(addr)) addr += ":8095";
    return addr;
  }

  var HELPER = normalise(helperAddress());
  var labelMode = pref("label", "60");
  var clockOn = pref("clock", "on") === "on";
  var brightness = pref("brightness", "auto");
  if (!BRIGHTNESS_NAMES[brightness]) brightness = "auto";
  var server = null; // settings from the helper: interval_minutes, surround, ...
  // Where the artwork comes from: "pi" (the helper, up to 4K) or "tv" (the
  // TV fetches it from the museums itself, in HD; see local.js)
  var mode = pref("mode", HELPER ? "pi" : "tv") === "tv" ? "tv" : "pi";
  var MODE_NAMES = { pi: "Raspberry Pi · up to 4K", tv: "This TV only · HD" };

  // --- State --------------------------------------------------------------------

  var shown = null;        // the artwork on screen (object from /api/current)
  var loading = null;      // name of the artwork being loaded
  var frontStill = "still-a";
  var holdTimer = null;
  var changeTimer = null;
  var labelTimer = null;
  var labelVisible = false;
  var lastError = null;
  var lastStatus = null;

  // --- TV setup -----------------------------------------------------------------

  function setupTV() {
    try {
      // Keep the TV's screensaver from taking over a paused video
      webapis.appcommon.setScreenSaver(
        webapis.appcommon.AppCommonScreenSaverState.SCREEN_SAVER_OFF,
        function () {}, function (e) { console.warn("screensaver", e); });
    } catch (e) { console.warn("screensaver", e); }
    try {
      tizen.tvinputdevice.registerKeyBatch(["Info", "ColorF0Red", "ChannelUp", "ChannelDown"]);
    } catch (e) { console.warn("keys", e); }

    document.addEventListener("visibilitychange", function () {
      if (document.hidden) {
        // Free the video decoder while another app is on screen
        stopVideo();
        shown = null;
      } else {
        refresh();
      }
    });
  }

  function uhdPanel() {
    try { return webapis.productinfo.isUdPanelSupported(); } catch (e) { return true; }
  }

  // --- Video plane -------------------------------------------------------------

  function stopVideo() {
    clearInterval(holdTimer);
    try { webapis.avplay.stop(); } catch (e) { /* not playing */ }
    try { webapis.avplay.close(); } catch (e) { /* not open */ }
  }

  function playVideo(item) {
    return new Promise(function (resolve, reject) {
      stopVideo();
      var av = webapis.avplay;
      try {
        av.open(HELPER + item.video);
        av.setListener({
          onerror: function (e) { reject(new Error("AVPlay error: " + e)); },
          onstreamcompleted: function () {
            // Shouldn't happen (we pause first), but never leave a black screen
            try { av.seekTo(0); av.play(); } catch (e) { /* ignore */ }
          }
        });
        if (uhdPanel()) av.setStreamingProperty("SET_MODE_4K", "TRUE");
        // Coordinates are in the 1920x1080 page space; the video itself is
        // decoded and shown at the panel's full 3840x2160
        av.setDisplayRect(0, 0, 1920, 1080);
        av.setDisplayMethod("PLAYER_DISPLAY_MODE_LETTER_BOX");
        av.prepareAsync(function () {
          try { av.play(); } catch (e) { return reject(e); }
          var started = Date.now();
          holdTimer = setInterval(function () {
            var t = 0;
            try { t = av.getCurrentTime(); } catch (e) { /* ignore */ }
            if (t >= HOLD_AFTER_MS || Date.now() - started > 5000) {
              clearInterval(holdTimer);
              try { av.pause(); } catch (e) { /* ignore */ }
              resolve();
            }
          }, 50);
        }, function (e) { reject(new Error("prepare failed: " + e)); });
      } catch (e) {
        reject(e);
      }
    });
  }

  // --- Stills -----------------------------------------------------------------

  function loadImage(img, src) {
    return new Promise(function (resolve, reject) {
      img.onload = function () { resolve(); };
      img.onerror = function () { reject(new Error("the artwork image didn't load")); };
      img.src = src;
    });
  }

  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  // Fade the new artwork's still in over whatever is showing
  function fadeInStill(item) {
    var backId = frontStill === "still-a" ? "still-b" : "still-a";
    var back = $(backId), front = $(frontStill);
    var src = /^(blob:|https?:)/.test(item.image) ? item.image : HELPER + item.image;
    return loadImage(back, src).then(function () {
      back.classList.add("front");
      front.classList.remove("front");
      // Force a layout first, so the transition runs from opacity 0
      void back.offsetWidth;
      back.classList.add("shown");
      frontStill = backId;
      return wait(FADE_MS);
    }).then(function () {
      front.classList.remove("shown");
    });
  }

  // --- Showing an artwork ------------------------------------------------------

  function show(item) {
    if (item.name === loading) return;
    if (shown && item.name === shown.name) {
      // The same artwork, but the next change or a notice may be new
      shown.next_change = item.next_change;
      shown.notice = item.notice;
      if (settingsOpen) renderStatus();
      return;
    }
    loading = item.name;
    hideLabel();

    fadeInStill(item).then(function () {
      if (!hasAVPlay || !item.video) return stopVideo();
      // The still now covers the screen; swap the 4K clip in underneath,
      // then let the still fade away to reveal it
      return playVideo(item).then(function () {
        return wait(300);
      }).then(function () {
        $(frontStill).classList.remove("shown");
      }, function (e) {
        console.warn("4K video failed; showing the image instead", e);
        stopVideo();
      });
    }).then(function () {
      if (loading !== item.name) return; // a newer one took over
      shown = item;
      loading = null;
      lastError = null;
      console.info("showing " + item.name + " after " + Math.round(performance.now()) + " ms");
      setLabel(item);  // before the tones, which depend on its length
      applyTones(item);
      hideSplash();
      showLabel(true);
    }, function (e) {
      loading = null;
      lastError = e.message;
      if (!shown) showSplash("error");
    });
  }

  // --- Label --------------------------------------------------------------------

  // Where the label's text ends, as a part of the screen's width
  function labelEnd() {
    var end = 0;
    ["label-title", "label-meta", "label-source"].forEach(function (id) {
      var range = document.createRange();
      range.selectNodeContents($(id));
      end = Math.max(end, range.getBoundingClientRect().right);
    });
    return end / window.innerWidth;
  }

  // The helper measures how light the frame is under the label and clock
  function applyTones(item) {
    var measured = item.tones || {};
    // A short text may stay clear of an artwork that a long one would touch
    var end = labelEnd();
    var tones = { clock: measured.clock,
                  label: (end < 0.235 && measured.label24) || (end < 0.295 && measured.label30) || measured.label };
    ["label", "clock"].forEach(function (id) {
      var el = $(id);
      el.classList.remove("tone-light", "tone-dim");
      if (tones[id] === "light" || tones[id] === "dim") el.classList.add("tone-" + tones[id]);
    });
  }

  function setLabel(item) {
    $("label-title").textContent = item.title || "Untitled";
    var meta = item.artist || "Unknown artist";
    if (item.date) meta += "  ·  " + item.date;
    $("label-meta").textContent = meta;
    $("label-source").textContent = item.museum || COLLECTIONS[item.pool] || "";
  }

  function labelDuration() {
    for (var i = 0; i < LABEL_MODES.length; i++) {
      if (LABEL_MODES[i].id === labelMode) return LABEL_MODES[i].ms;
    }
    return 60000;
  }

  // After a change the label shows for the chosen time; OK shows it again
  // for that time (or a minute, if the label is set to off)
  function showLabel(automatic) {
    var ms = labelDuration();
    if (automatic && ms === 0) return;
    if (!ms) ms = 60000;
    clearTimeout(labelTimer);
    labelVisible = true;
    // Let the crossfade settle before the label appears
    setTimeout(function () { if (labelVisible) $("label").classList.add("visible"); }, automatic ? 600 : 0);
    if (ms !== Infinity) labelTimer = setTimeout(hideLabel, ms);
  }

  function hideLabel() {
    clearTimeout(labelTimer);
    labelVisible = false;
    $("label").classList.remove("visible");
  }

  // --- Clock ----------------------------------------------------------------------

  // Apps can't read the TV's light sensor, so "auto" goes by the clock
  function shadeFor(level) {
    if (level === "auto") {
      var hour = new Date().getHours();
      level = hour >= 9 && hour < 17 ? "soft" : hour >= 17 && hour < 22 ? "calm" : "dim";
    }
    return SHADES[level];
  }

  function applyShade(level) {
    $("shade").style.opacity = shadeFor(level || brightness);
  }

  function tick() {
    var now = new Date();
    if (!menu) applyShade();
    $("clock-time").textContent = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    $("clock-date").textContent = now.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  }

  function applyClock() {
    $("clock").classList.toggle("visible", clockOn && !!shown);
  }

  // --- Splash -----------------------------------------------------------------------

  function friendlyStatus(status) {
    if (!status) return "This only takes a moment.";
    if (/work list/.test(status)) {
      return "Gathering artworks from the museums.\nThe first time this takes a few minutes.";
    }
    var m = /encoding 4K clip of (.*)/.exec(status);
    if (m) return "Preparing a 4K version of\n" + m[1].replace(/ — .*/, "");
    m = /^preparing (.*)/.exec(status);
    if (m) return "Preparing\n" + m[1].replace(/ — .*/, "");
    if (/loading the artwork/.test(status)) return "Loading the artwork…";
    if (/looking for an artwork/.test(status)) return "Choosing an artwork…";
    return status;
  }

  function showSplash(kind) {
    var splash = $("splash");
    splash.classList.remove("gone");
    splash.classList.toggle("error", kind === "error");
    if (kind === "error" && mode === "tv") {
      $("splash-message").textContent = "Can't reach the museums";
      $("splash-detail").textContent = (lastError || "") + "\nCheck the TV's internet connection; trying again shortly";
      $("splash-hint").innerHTML = 'Press <span class="key">▲</span> for settings';
    } else if (kind === "connecting" && mode === "tv") {
      $("splash-message").textContent = "Preparing your first artwork";
      $("splash-detail").textContent = "Straight from the museums, in HD";
      $("splash-hint").textContent = "";
    } else if (mode === "pi" && !HELPER) {
      $("splash-message").textContent = "Set up the Raspberry Pi";
      $("splash-detail").textContent = "Enter its address in the settings,\nor choose artwork from this TV only";
      $("splash-hint").innerHTML = 'Press <span class="key">▲</span> for settings';
    } else if (kind === "error") {
      $("splash-message").textContent = "Can't reach the Raspberry Pi";
      $("splash-detail").textContent = "Looking for it at " + HELPER.replace(/^https?:\/\//, "") +
        "\nTrying again every 30 seconds";
      $("splash-hint").innerHTML = 'Press <span class="key">▲</span> to change the address';
    } else if (kind === "connecting") {
      $("splash-message").textContent = "Connecting to the Raspberry Pi…";
      $("splash-detail").textContent = HELPER.replace(/^https?:\/\//, "");
      $("splash-hint").textContent = "";
    } else {
      $("splash-message").textContent = "Preparing your first artwork";
      $("splash-detail").textContent = friendlyStatus(lastStatus);
      $("splash-hint").textContent = "";
    }
    $("splash-detail").innerHTML = $("splash-detail").innerHTML.replace(/\n/g, "<br>");
  }

  function hideSplash() {
    $("splash").classList.add("gone");
    applyClock();
  }

  // --- Remote hint -------------------------------------------------------------------

  var hintTimer = null;
  function showHint() {
    $("hint").classList.add("visible");
    clearTimeout(hintTimer);
    hintTimer = setTimeout(function () { $("hint").classList.remove("visible"); }, HINT_MS);
  }

  // --- Talking to the helper -----------------------------------------------------------

  function request(method, path, body) {
    if (mode === "tv") return LocalArt.request(method, path, body);
    if (!HELPER) {
      var unset = new Error("no Raspberry Pi address set");
      unset.status = 0;
      return Promise.reject(unset);
    }
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open(method, HELPER + path);
      xhr.timeout = 8000;
      if (body) xhr.setRequestHeader("Content-Type", "application/json");
      xhr.onload = function () {
        var data = null;
        try { data = JSON.parse(xhr.responseText); } catch (e) { /* not JSON */ }
        if (xhr.status === 200 && data) resolve(data);
        else {
          var err = new Error((data && (data.status || data.error)) || "the helper replied " + xhr.status);
          err.status = xhr.status;
          err.data = data;
          reject(err);
        }
      };
      xhr.onerror = function () {
        var err = new Error("can't reach " + HELPER);
        err.status = 0;
        reject(err);
      };
      xhr.ontimeout = xhr.onerror;
      xhr.send(body ? JSON.stringify(body) : null);
    });
  }

  function handle(item) {
    show(item);
    // Check again just after the helper's next change, using the helper's
    // clock so a TV clock that's a little off doesn't matter
    clearTimeout(changeTimer);
    var ms = (item.next_change - item.server_time) * 1000 + 3000;
    if (ms > 0 && ms < 24 * 3600 * 1000) changeTimer = setTimeout(refresh, ms);
  }

  function refresh() {
    request("GET", "/api/current").then(function (item) {
      lastError = null;
      handle(item);
    }, function (e) {
      if (e.status === 503) {
        // The helper is up but has nothing ready yet
        lastError = null;
        lastStatus = e.data && e.data.status;
        if (!shown) showSplash("waiting");
      } else {
        lastError = e.message;
        if (!shown) showSplash("error");
      }
      if (settingsOpen) renderStatus();
    });
  }

  function next() {
    request("POST", "/api/next").then(handle, function (e) {
      if (e.status === 503) showHint(); // not ready yet; it shows when it is
      else lastError = e.message;
    });
  }

  // --- Settings ---------------------------------------------------------------------

  var settingsOpen = false;
  var focusIndex = 0;
  var saveTimer = null;
  var allRows = Array.prototype.slice.call(document.querySelectorAll("#settings .row"));
  var rows = allRows;

  var OPTIONS = {
    mode: function () { return ["pi", "tv"]; },
    brightness: function () { return Object.keys(BRIGHTNESS_NAMES); },
    label: function () { return LABEL_MODES.map(function (m) { return m.id; }); },
    clock: function () { return ["on", "off"]; },
    interval: function () { return server ? server.intervals.map(String) : []; },
    surround: function () { return server ? server.surrounds : []; },
    collection: function () { return server && server.collections ? server.collections : []; },
    subject: function () { return server && server.subjects ? server.subjects : []; },
    religious: function () { return server && server.religious ? ["show", "hide"] : []; }
  };
  // Settings kept on the Pi, by row
  var SERVER_KEYS = { interval: "interval_minutes", surround: "surround", collection: "collection",
                      religious: "religious", subject: "subject" };
  function current(key) {
    if (key === "mode") return mode;
    if (key === "label") return labelMode;
    if (key === "brightness") return brightness;
    if (key === "clock") return clockOn ? "on" : "off";
    if (key === "interval") return server ? String(server.interval_minutes) : "";
    if (key === "surround") return server ? server.surround : "";
    if (key === "collection") return server ? server.collection : "";
    if (key === "religious") return server ? server.religious : "";
    if (key === "subject") return server ? server.subject : "";
  }
  function describe(key, v) {
    if (key === "label") {
      for (var i = 0; i < LABEL_MODES.length; i++) if (LABEL_MODES[i].id === v) return LABEL_MODES[i].text;
    }
    if (key === "clock") return v === "on" ? "On" : "Off";
    if (key === "mode") return MODE_NAMES[v];
    if (key === "interval") {
      if (!v) return "—";
      var n = Number(v);
      return n < 60 ? n + " minutes" : n === 60 ? "Hour, on the hour" : n / 60 + " hours";
    }
    if (key === "surround") return SURROUND_NAMES[v] || "—";
    if (key === "brightness") return BRIGHTNESS_NAMES[v];
    if (key === "collection") return COLLECTION_NAMES[v] || (v ? v : "—");
    if (key === "subject") {
      // A helper from before this setting existed doesn't know it
      return SUBJECT_NAMES[v] || (server && !server.subjects ? "Update the Raspberry Pi first" : "—");
    }
    if (key === "religious") return v === "hide" ? "Hide" : v === "show" ? "Show" : "—";
    return v;
  }

  function renderSettings() {
    $("settings").classList.toggle("tv-mode", mode === "tv");
    rows = allRows.filter(function (row) {
      return !(mode === "tv" && row.getAttribute("data-key") === "helper");
    });
    focusIndex = Math.min(focusIndex, rows.length - 1);
    rows.forEach(function (row, i) {
      row.classList.toggle("focused", i === focusIndex);
      var key = row.getAttribute("data-key");
      var value = row.querySelector(".value");
      if (value) value.textContent = describe(key, current(key));
    });
    renderStatus();
  }

  function renderStatus() {
    var el = $("settings-status");
    if (lastError) {
      el.className = "problem";
      el.innerHTML = '<span class="dot"></span>' + escapeHtml("Not connected: " + lastError);
      return;
    }
    if (shown && shown.notice) {
      el.className = "problem";
      el.innerHTML = '<span class="dot"></span>' + escapeHtml(shown.notice);
      return;
    }
    var text = mode === "tv" ? "Artwork straight from the museums, in HD" : "Connected to the Raspberry Pi";
    if (shown && shown.next_change) {
      var t = new Date(shown.next_change * 1000);
      text += " · next artwork at " + t.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    }
    el.className = "";
    el.innerHTML = '<span class="dot"></span>' + escapeHtml(text);
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }

  function openSettings() {
    settingsOpen = true;
    $("hint").classList.remove("visible");
    showAddress();
    $("settings").classList.add("open");
    $("settings").setAttribute("aria-hidden", "false");
    renderSettings();
    request("GET", "/api/settings").then(function (s) {
      server = s;
      renderSettings();
    }, function () { renderSettings(); });
  }

  function closeSettings() {
    settingsOpen = false;
    closeMenu();
    $("settings").classList.remove("open");
    $("settings").setAttribute("aria-hidden", "true");
  }

  // --- The drop-down list of a setting ---

  var menu = null; // while open: {key, options, index}

  function openMenu() {
    var row = rows[focusIndex];
    var key = row.getAttribute("data-key");
    var opts = OPTIONS[key] ? OPTIONS[key]() : [];
    if (!opts.length) return;
    menu = { key: key, options: opts, index: Math.max(0, opts.indexOf(current(key))) };
    var el = $("menu");
    el.innerHTML = opts.map(function (v) {
      return '<div class="option' + (v === current(key) ? " chosen" : "") + '" role="option">' +
        escapeHtml(describe(key, v)) + "</div>";
    }).join("");
    el.classList.add("open");
    // Under the row, or higher up where it wouldn't fit on the screen
    var below = row.offsetTop + row.offsetHeight - 6;
    el.style.top = Math.max(40, Math.min(below, $("settings").offsetHeight - el.offsetHeight - 40)) + "px";
    renderMenu();
  }
  function renderMenu() {
    var items = $("menu").children;
    for (var i = 0; i < items.length; i++) items[i].classList.toggle("focused", i === menu.index);
    if (menu.key === "brightness") applyShade(menu.options[menu.index]); // try it out
  }
  function closeMenu() {
    menu = null;
    $("menu").classList.remove("open");
    applyShade();
  }
  function menuKey(k) {
    if (k === KEY.UP) menu.index = Math.max(0, menu.index - 1);
    else if (k === KEY.DOWN) menu.index = Math.min(menu.options.length - 1, menu.index + 1);
    else if (k === KEY.ENTER) {
      var key = menu.key, v = menu.options[menu.index];
      closeMenu();
      if (v !== current(key)) choose(key, v);
      return;
    } else if (k === KEY.BACK || k === KEY.ESC || k === KEY.LEFT) return closeMenu();
    renderMenu();
  }

  // Left and right step through the choices without opening the list
  function change(dir) {
    var key = rows[focusIndex].getAttribute("data-key");
    var opts = OPTIONS[key] ? OPTIONS[key]() : [];
    if (!opts.length) return;
    var i = opts.indexOf(current(key));
    choose(key, opts[(i + dir + opts.length) % opts.length]);
  }

  function choose(key, v) {
    if (key === "mode") {
      setMode(v);
    } else if (key === "label") {
      labelMode = v;
      setPref("label", v);
      if (v === "off") hideLabel(); else if (shown) showLabel(true);
    } else if (key === "brightness") {
      brightness = v;
      setPref("brightness", v);
      applyShade();
    } else if (key === "clock") {
      clockOn = v === "on";
      setPref("clock", v);
      applyClock();
    } else {
      server[SERVER_KEYS[key]] = key === "interval" ? Number(v) : v;
      // Save once the viewer stops flicking through values
      clearTimeout(saveTimer);
      saveTimer = setTimeout(function () {
        request("POST", "/api/settings", {
          interval_minutes: server.interval_minutes, surround: server.surround,
          collection: server.collection, religious: server.religious, subject: server.subject
        }).then(function (s) {
          server.interval_minutes = s.interval_minutes;
          server.surround = s.surround;
          server.collection = s.collection;
          server.religious = s.religious;
          server.subject = s.subject;
          renderSettings();
          refresh(); // pick up the new change time
        }, function (e) { lastError = e.message; renderSettings(); });
      }, 700);
    }
    renderSettings();
  }

  function setMode(v) {
    mode = v;
    setPref("mode", v);
    LocalArt.activate(v === "tv");
    clearTimeout(changeTimer);
    clearTimeout(saveTimer);
    stopVideo();
    server = null;
    shown = null;
    lastError = null;
    lastStatus = null;
    showSplash("connecting");
    refresh();
    request("GET", "/api/settings").then(function (s) {
      server = s;
      renderSettings();
    }, function () { renderSettings(); });
  }

  function showAddress() {
    $("helper-input").value = HELPER.replace(/^http:\/\//, "").replace(/:8095$/, "");
  }

  // TV keyboards close in different ways (Done, OK, Back, or just losing
  // focus). All of them save the address; only Cancel keeps the old one
  var editing = false;
  function startEditing() {
    editing = true;
    $("helper-input").focus();
  }
  function endEditing(save) {
    if (!editing) return;
    editing = false;
    var addr = normalise($("helper-input").value);
    $("helper-input").blur();
    if (save && addr) {
      HELPER = addr;
      setPref("helper", addr);
      setMode(mode); // connect again
    }
    showAddress();
    renderSettings();
  }
  $("helper-input").addEventListener("input", function () { editing = true; });
  $("helper-input").addEventListener("blur", function () { endEditing(true); });

  // --- Keys -------------------------------------------------------------------------

  var KEY = { LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, ENTER: 13, BACK: 10009, ESC: 27,
              INFO: 457, RED: 403, CH_UP: 427,
              DONE: 65376, CANCEL: 65385 }; // the TV's on-screen keyboard

  document.addEventListener("keydown", function (e) {
    var k = e.keyCode;
    var inputFocused = document.activeElement === $("helper-input");

    if (settingsOpen) {
      if (inputFocused) {
        if (k === KEY.ENTER || k === KEY.DONE || k === KEY.BACK) { endEditing(true); e.preventDefault(); }
        else if (k === KEY.CANCEL || k === KEY.ESC) { endEditing(false); e.preventDefault(); }
        return; // other keys go to the text field
      }
      e.preventDefault();
      if (menu) return menuKey(k);
      if (k === KEY.UP) focusIndex = Math.max(0, focusIndex - 1);
      else if (k === KEY.DOWN) focusIndex = Math.min(rows.length - 1, focusIndex + 1);
      else if (k === KEY.LEFT) return change(-1);
      else if (k === KEY.RIGHT) return change(1);
      else if (k === KEY.ENTER) {
        if (rows[focusIndex].getAttribute("data-key") === "helper") return startEditing();
        return openMenu();
      } else if (k === KEY.BACK || k === KEY.ESC) return closeSettings();
      return renderSettings();
    }

    switch (k) {
      case KEY.ENTER:
      case KEY.INFO:
      case KEY.RED:
        if (labelVisible) hideLabel(); else if (shown) showLabel(false);
        break;
      case KEY.RIGHT:
      case KEY.CH_UP:
        next();
        break;
      case KEY.UP:
        openSettings();
        break;
      case KEY.BACK:
        if (hasAVPlay) {
          stopVideo();
          try { tizen.application.getCurrentApplication().exit(); } catch (err) { /* browser */ }
        }
        break;
      default:
        // An unused key: remind the viewer what the keys do
        if (k !== KEY.ESC) showHint();
    }
  });

  // --- Start ------------------------------------------------------------------------

  if (hasAVPlay) setupTV();
  LocalArt.onChange = function () { if (mode === "tv") refresh(); };
  LocalArt.activate(mode === "tv");
  tick();
  setInterval(tick, 1000);
  showSplash("connecting");
  refresh();
  setInterval(refresh, POLL_MS);
  // Keep the status line in the settings up to date
  setInterval(function () { if (settingsOpen) refresh(); }, 5000);
  if (pref("hintSeen", "") !== "yes") {
    setTimeout(showHint, 2500);
    setPref("hintSeen", "yes");
  }
})();
