/* Hourly Art without the Raspberry Pi ("This TV only · HD").
 *
 * The TV fetches artwork from the museums itself and composes each frame
 * on a canvas at 1920x1080, the resolution the TV draws web pages at. It
 * is a port of the helper's sources.py and frames.py, minus the 4K video
 * (a TV can't encode that), and answers the same small API as the helper,
 * so main.js treats both the same:
 *
 *   GET  /api/current   the artwork to show, or a 503 while preparing one
 *   POST /api/next      skip to another artwork
 *   GET  /api/catalogue?collection=&subject=  the works to choose from
 *        &search=       only the ones with these words in the title or artist's name
 *   GET  /api/work?id=  title, artist and preview of one of them
 *   POST /api/show      show a chosen work
 *   GET  /api/settings  interval, surround, collection, religious, subject
 *   POST /api/settings  change them
 *
 * Settings and work lists are kept in localStorage. A packaged Tizen app
 * may read any site, so the Cleveland and Van Gogh museums work here even
 * though their servers don't allow it for ordinary web pages.
 */
window.LocalArt = (function () {
  "use strict";

  var MET_API = "https://collectionapi.metmuseum.org/public/collection/v1";
  var MET_SEARCH = MET_API + ".1/search";
  var RIJKS_SEARCH = "https://data.rijksmuseum.nl/search/collection";
  var CLEVELAND_API = "https://openaccess-api.clevelandart.org/api/artworks/";
  var VGM = "https://www.vangoghmuseum.nl";
  var AAT_ENGLISH = "http://vocab.getty.edu/aat/300388277";

  var W = 1920, H = 1080;
  var MIN_WIDTH = 1440;          // at most a 1.33x upscale, as on the Pi
  var MIN_SATURATION = 12;       // below this it's a black-and-white photo
  var NEAR_FULL = 0.02;          // this close to 16:9 just fills the screen
  var POOL_DAYS = 7;             // work lists are refreshed weekly
  var TRIES = 20;

  var POOLS = ["paintings", "japanese", "european", "rijks", "cleveland", "vangogh", "nga", "posters"];
  var PORTRAIT_POOLS = { vangogh: true, nga: true, clevelandmodern: true, posters: true };
  var COLLECTIONS = {
    all: POOLS,
    paintings: ["paintings", "rijks", "cleveland", "vangogh", "nga"],
    modern: ["nga", "clevelandmodern"],   // the latter is part of cleveland
    posters: ["posters"],
    "met-paintings": ["paintings"],
    rijks: ["rijks"],
    cleveland: ["cleveland"],
    vangogh: ["vangogh"],
    prints: ["japanese", "european"],
    japanese: ["japanese"],
    european: ["european"]
  };
  // Cleveland's departments with Western modern art
  var CLEVELAND_MODERN = { "Modern European Painting and Sculpture": true, "American Painting and Sculpture": true };
  // The National Gallery of Art's modern paintings, a fixed list (nga.js)
  var NGA = {};
  (window.NGA_WORKS || []).forEach(function (w) {
    NGA[w[0]] = { image: w[1], title: w[2], artist: w[3], date: w[4], types: w[5] };
  });
  // Vintage posters from three of the museums, also a fixed list (posters.js)
  var POSTERS = {};
  (window.POSTER_WORKS || []).forEach(function (w) {
    POSTERS[w[0]] = { url: w[1], title: w[2], artist: w[3], date: w[4], types: w[5], museum: w[6] };
  });
  var INTERVALS = [15, 30, 60, 120, 180, 360];
  var SURROUNDS = ["blur", "mat", "solid"];
  var DEFAULTS = { interval_minutes: 60, surround: "blur", collection: "all", religious: "show",
                   subject: "all" };

  // --- Filters (the same as the helper's sources.py) -------------------------

  var JAPANESE_ARTISTS = ["Hokusai", "Hiroshige", "Kiyonaga", "Harunobu", "Kuniyoshi", "Kiyochika"];
  var EUROPEAN_ARTISTS = ["Dürer", "Rembrandt", "Piranesi", "Goya", "Whistler", "Canaletto"];
  var JAPANESE_EXCLUDE = ["shunga", "erotic", "erotica", "lovers", "couple", "embrace",
                          "making love", "pillow", "nude"];
  var JAPANESE_TITLE_EXCLUDE = /embrac|lover|erotic|shunga|making love|couple|pillow/i;
  var MET_TITLE_EXCLUDE = /\bnudes?\b|naked/i;
  var RIJKS_EXCLUDE = ["naakt", "naakte", "nude", "naked", "bloot"];
  var RIJKS_TITLE_EXCLUDE = new RegExp(
    "naakt|\\bnudes?\\b|naked|venus|dana[eë]|bath?sh?eba|susanna|leda|cleopatra|" +
    "lucretia|nymph|nimf|bathers|baders|adam (and|en) eva?", "i");
  var RIJKS_ICONCLASS_EXCLUDE = /iconclass\.org\/(31A[AB]|9[2-8])/;
  var RIJKS_ICONCLASS_RELIGIOUS = /iconclass\.org\/(11|7)/;
  var NUDE_TEXT = /\bnudes?\b|naked|naakt/i;
  var MET_TAG_RELIGIOUS = new RegExp(
    "christ|jesus|virgin|madonna|saint|apostle|holy family|bibl|angel|annunciation|" +
    "nativity|adoration|lamentation|piet[aà]|crucifi|prophet|resurrection|" +
    "buddh|bodhisattva|deit(y|ies)|\\bgod\\b|religio", "i");
  var RELIGIOUS_TITLE = new RegExp(
    "\\b(christ|jesus|virgin|madonna|magdalen\\w*|holy|crucifi\\w*|flight into egypt|" +
    "apostles?|annunciation|nativity|resurrection|lamentation|piet[aà]|adoration|magi|" +
    "baptism|evangelists?|prophets?|angels?|archangel|trinity|calvary|golgotha|" +
    "entombment|deposition|ascension|assumption|last supper|prodigal son|abraham|isaac|" +
    "moses|judith|samson|tobias|tobit|jonah|lazarus|john the baptist|pope|bishop|" +
    "monks?|nuns?|heilige|christus|kruisiging|aanbidding|bewening|graflegging|" +
    "apostel\\w*|engel\\w*|bijbel\\w*|vlucht naar egypte)\\b", "i");

  // Types of art, and how each museum marks them (see sources.py)
  var SUBJECTS = ["all", "landscapes", "sea", "portraits", "stilllife", "city", "animals"];
  var MET_DEPARTMENTS = { paintings: 11, japanese: 6, european: 9 };
  var MET_SUBJECT_TAGS = {
    landscapes: ["Landscapes", "Mountains"],
    sea: ["Seascapes", "Ships", "Boats"],
    portraits: ["Portraits"],
    stilllife: ["Still Life", "Flowers"],
    city: ["Cities", "Buildings"],
    animals: ["Animals"]
  };
  // The Met tags any horse in the background, so animals go by title as well
  var MET_SUBJECT_TITLES = {
    animals: ["horse", "horses", "bird", "birds", "dog", "dogs", "cat", "cats", "cattle", "cows", "sheep"]
  };
  var RIJKS_SUBJECT_TITLES = {
    landscapes: ["landscape", "river", "mountain", "forest"],
    sea: ["sea", "ship", "ships", "warship", "boats", "harbour", "beach"],
    portraits: ["portrait"],
    stilllife: ["still life", "flowers", "vase", "fruit"],
    city: ["city", "town", "street", "canal", "church"],
    animals: ["cattle", "cows", "horse", "horses", "birds", "dog", "sheep", "cat"]
  };
  var VGM_SUBJECT_GENRES = {
    landscapes: ["landscape (representation)", "river landscape"],
    sea: ["seascape", "coastal landscape", "marine (harbour view)"],
    portraits: ["self-portrait", "portrait", "heads"],
    stilllife: ["still life"],
    city: ["cityscape", "townscape", "street scene"],
    animals: ["animal art"]
  };
  var CLEVELAND_SUBJECT_TITLES = {
    landscapes: /\b(landscapes?|rivers?|mountains?|valley|forest|woods|hills|waterfall|meadows?)\b/i,
    sea: /\b(sea|seascape|ships?|warship|harbou?r|coast|boats?|shore|beach)\b/i,
    portraits: /\b(portraits?|self-portrait)\b/i,
    stilllife: /\b(still life|flowers?|bouquet|vase|blossoms?|peon(y|ies)|roses)\b/i,
    city: /\b(city|town|streets?|church|cathedral|palace|castle|bridge|square)\b/i,
    animals: /\b(animals?|dogs?|horses?|birds?|cats?|cattle|cows?|sheep|tigers?|cranes?|geese|ducks?)\b/i
  };

  function unsuitable(why) {
    var e = new Error(why);
    e.unsuitable = true;
    return e;
  }

  // --- Storage ----------------------------------------------------------------

  var PREFIX = "hourlyart.tv.";
  function load(key, fallback) {
    try {
      var v = localStorage.getItem(PREFIX + key);
      return v ? JSON.parse(v) : fallback;
    } catch (e) { return fallback; }
  }
  function save(key, value) {
    try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch (e) {
      console.warn("couldn't save " + key, e);
    }
  }

  var settings = Object.assign({}, DEFAULTS, load("settings", {}));

  // --- HTTP -------------------------------------------------------------------

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function getText(url, headers, timeout) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open("GET", url);
      x.timeout = timeout || 30000;
      Object.keys(headers || {}).forEach(function (k) { x.setRequestHeader(k, headers[k]); });
      x.onload = function () {
        if (x.status === 200) resolve(x.responseText);
        else reject(new Error(url.split("/")[2] + " replied " + x.status));
      };
      x.onerror = x.ontimeout = function () {
        var e = new Error("can't reach " + url.split("/")[2]);
        e.network = true;
        reject(e);
      };
      x.send();
    });
  }

  function getJSON(url, headers, timeout) {
    return getText(url, headers, timeout).then(JSON.parse);
  }

  function query(params) {
    return Object.keys(params).map(function (k) {
      return encodeURIComponent(k) + "=" + encodeURIComponent(params[k]);
    }).join("&");
  }

  // --- Building the work lists ------------------------------------------------

  async function metSearchIds(params, check) {
    var ids = [], off = 0;
    for (;;) {
      if (check) check();
      var res = await getJSON(MET_SEARCH + "?" + query(Object.assign({}, params, { limit: 500, offset: off })));
      if (typeof res.total !== "number") throw new Error("unexpected Met search reply");
      ids = ids.concat(res.objectIDs || []);
      off += 500;
      await sleep(1000);  // the Met blocks bursts
      if (off >= res.total || off >= 10000) return ids.map(String);
    }
  }

  async function metArtists(dept, artists, excluded) {
    var rows = [];
    for (var i = 0; i < artists.length; i++) {
      var ids = await metSearchIds({ q: artists[i], departmentId: dept, artistOrCulture: "true",
                                     isPublicDomain: "true", hasImages: "true" });
      ids.forEach(function (id) { if (!excluded[id]) rows.push([id, artists[i]]); });
    }
    return rows;
  }

  async function rijksSearch(url, check) {
    var ids = [];
    while (url) {
      if (check) check();
      var res = await getJSON(url);
      if (!res.orderedItems && res.partOf && res.partOf.totalItems === 0) return ids;
      if (!Array.isArray(res.orderedItems)) throw new Error("unexpected Rijksmuseum reply");
      res.orderedItems.forEach(function (item) { ids.push(item.id.split("/").pop()); });
      url = res.next && res.next.id;
      await sleep(1000);
    }
    return ids;
  }

  // Cleveland's paintings as [id, title]; fetched at most once a day
  var clevelandWorks = null;
  async function clevelandAll() {
    if (clevelandWorks && Date.now() - clevelandWorks.t < 86400000) return clevelandWorks.works;
    var works = [], skip = 0;
    for (;;) {
      var url = CLEVELAND_API + "?" + query({ type: "Painting", cc0: 1, has_image: 1,
                                              fields: "id,title", limit: 1000, skip: skip });
      var res = null;
      for (var attempt = 0; !res; attempt++) {   // these long lists time out now and then
        try { res = await getJSON(url, null, 120000); } catch (e) {
          if (attempt === 2) throw e;
          await sleep(5000);
        }
      }
      if (!Array.isArray(res.data)) throw new Error("unexpected Cleveland reply");
      res.data.forEach(function (a) { works.push([String(a.id), a.title || ""]); });
      skip += 1000;
      await sleep(1000);
      if (!res.data.length || skip >= res.info.total) {
        clevelandWorks = { t: Date.now(), works: works };
        return works;
      }
    }
  }
  async function clevelandList(title) {
    return (await clevelandAll())
      .filter(function (w) { return !title || title.test(w[1]); })
      .map(function (w) { return [w[0], ""]; });
  }

  async function vangoghList(genre, search) {
    var rows = [], start = 0;
    for (;;) {
      var params = { q: search || "", Type: "painting", Artist: "Vincent van Gogh", from: start };
      if (genre) params.Genre = genre;
      var res = await getJSON(VGM + "/en/collection/search?" + query(params));
      var re = /href="\/en\/collection\/([A-Za-z0-9]+)"/g, m, found = {};
      while ((m = re.exec(res.resultsHtml || ""))) found[m[1]] = true;
      var ids = Object.keys(found);
      ids.forEach(function (id) { rows.push([id, ""]); });
      start += 24;
      await sleep(1000);
      if (!ids.length || !res.hasMoreResults) return rows;
    }
  }

  // The IDs in a museum's collection that show a subject
  async function subjectIds(name, subject) {
    var ids = [], i;
    function first(rows) { return rows.map(function (r) { return r[0]; }); }
    if (MET_DEPARTMENTS[name]) {
      var searches = MET_SUBJECT_TAGS[subject].map(function (t) { return { q: t, tags: "true" }; })
        .concat((MET_SUBJECT_TITLES[subject] || []).map(function (t) { return { q: t, title: "true" }; }));
      for (i = 0; i < searches.length; i++) {
        ids = ids.concat(await metSearchIds(Object.assign({ departmentId: MET_DEPARTMENTS[name],
                                                            isPublicDomain: "true", hasImages: "true" }, searches[i])));
      }
    } else if (name === "rijks") {
      var words = RIJKS_SUBJECT_TITLES[subject];
      for (i = 0; i < words.length; i++) {
        ids = ids.concat(await rijksSearch(RIJKS_SEARCH + "?" + query({ type: "painting", imageAvailable: "true",
                                                                         title: words[i] })));
      }
    } else if (name === "posters") {
      ids = Object.keys(POSTERS).filter(function (id) { return POSTERS[id].types.indexOf(subject) >= 0; });
    } else if (name === "nga") {
      ids = Object.keys(NGA).filter(function (id) { return NGA[id].types.indexOf(subject) >= 0; });
    } else if (name === "cleveland" || name === "clevelandmodern") {
      ids = first(await clevelandList(CLEVELAND_SUBJECT_TITLES[subject]));
    } else {
      var genres = VGM_SUBJECT_GENRES[subject];
      for (i = 0; i < genres.length; i++) ids = ids.concat(first(await vangoghList(genres[i])));
    }
    return ids;
  }

  var BUILDERS = {
    paintings: async function () {
      var res = await getJSON(MET_API + "/objects?departmentIds=11", null, 60000);
      return res.objectIDs.map(function (id) { return [String(id), ""]; });
    },
    japanese: async function () {
      var excluded = {};
      for (var i = 0; i < JAPANESE_EXCLUDE.length; i++) {
        (await metSearchIds({ q: JAPANESE_EXCLUDE[i], departmentId: 6 }))
          .forEach(function (id) { excluded[id] = true; });
      }
      return metArtists(6, JAPANESE_ARTISTS, excluded);
    },
    european: function () { return metArtists(9, EUROPEAN_ARTISTS, {}); },
    rijks: async function () {
      var excluded = {};
      for (var i = 0; i < RIJKS_EXCLUDE.length; i++) {
        (await rijksSearch(RIJKS_SEARCH + "?type=painting&description=" + RIJKS_EXCLUDE[i]))
          .forEach(function (id) { excluded[id] = true; });
      }
      var ids = await rijksSearch(RIJKS_SEARCH + "?type=painting&imageAvailable=true");
      return ids.filter(function (id) { return !excluded[id]; }).map(function (id) { return [id, ""]; });
    },
    cleveland: function () { return clevelandList(); },
    vangogh: function () { return vangoghList(); },
    posters: async function () { return Object.keys(POSTERS).map(function (id) { return [id, ""]; }); },
    nga: async function () { return Object.keys(NGA).map(function (id) { return [id, ""]; }); },
    clevelandmodern: async function () {
      var res = await getJSON(CLEVELAND_API + "?" + query({
        type: "Painting", cc0: 1, has_image: 1, created_after: 1900,
        fields: "id,department,creation_date_earliest", limit: 1000 }), null, 120000);
      return res.data.filter(function (a) {
        return CLEVELAND_MODERN[a.department] && a.creation_date_earliest >= 1900;
      }).map(function (a) { return [String(a.id), ""]; });
    }
  };

  // One at a time per list, as the slideshow and the catalogue may both ask
  var building = {};
  function once(key, build) {
    if (!building[key]) {
      var done = function () { delete building[key]; };
      building[key] = build();
      building[key].then(done, done);
    }
    return building[key];
  }

  // A pool's work list, built the first time it's needed and then weekly
  function pool(name) { return once("pool." + name, function () { return buildPool(name); }); }
  async function buildPool(name) {
    var cached = load("pool." + name, null);
    var fresh = cached && Date.now() - cached.t < POOL_DAYS * 86400000;
    if (fresh && cached.rows.length) return cached.rows;
    status = "building the work list";
    try {
      var rows = await BUILDERS[name]();
      if (!rows.length) throw new Error("no works found");
      var seen = {};
      rows = rows.filter(function (r) { return !seen[r[0]] && (seen[r[0]] = true); });
      save("pool." + name, { t: Date.now(), rows: rows });
      return rows;
    } catch (e) {
      // An old list beats none while a museum is unreachable
      if (cached && cached.rows.length) return cached.rows;
      throw e;
    }
  }

  // The works in a pool that show a subject, as {id: true}; built when first
  // needed and then weekly, like the work lists
  function subjectWorks(name, subject) {
    return once("subject." + name + "." + subject, function () { return findSubject(name, subject); });
  }
  async function findSubject(name, subject) {
    var key = "subject." + name + "." + subject;
    var cached = load(key, null);
    if (!(cached && Date.now() - cached.t < POOL_DAYS * 86400000)) {
      var rows = await pool(name);
      status = "finding this type of art";
      try {
        var found = asSet(await subjectIds(name, subject));
        // A portrait with a dog or some flowers in it is still a portrait
        var not = subject === "portraits" ? {} : await subjectWorks(name, "portraits");
        var ids = rows.map(function (r) { return r[0]; })
          .filter(function (id) { return found[id] && !not[id]; });
        cached = { t: Date.now(), ids: ids };
        save(key, cached);
      } catch (e) {
        if (!cached) throw e;   // an old list beats none
      }
    }
    return asSet(cached.ids);
  }
  function asSet(ids) {
    var set = {};
    ids.forEach(function (id) { set[id] = true; });
    return set;
  }

  // A pool first, then (in pools built per artist) an artist, then a work
  async function pick() {
    var pools = COLLECTIONS[settings.collection] || POOLS;
    if (settings.subject !== "all") return pickSubject(pools, settings.subject);
    var name = pools[Math.floor(Math.random() * pools.length)];
    return pickFrom(name, await pool(name));
  }

  async function pickSubject(pools, subject) {
    var choices = [], total = 0, failed = null;
    for (var i = 0; i < pools.length; i++) {
      try {
        var works = await subjectWorks(pools[i], subject);
        var rows = (await pool(pools[i])).filter(function (r) { return works[r[0]]; });
        // Pools with under 50 works get fewer turns, so they don't repeat too often
        var weight = Math.min(rows.length, 50);
        if (weight) choices.push({ name: pools[i], rows: rows, weight: weight });
        total += weight;
      } catch (e) { failed = e; }  // the other museums still work
    }
    if (!choices.length) {
      if (failed) throw failed;
      var none = unsuitable("This collection has no works of this type");
      none.empty = true;
      throw none;
    }
    var at = Math.random() * total, k = 0;
    while (k < choices.length - 1 && (at -= choices[k].weight) >= 0) k++;
    return pickFrom(choices[k].name, choices[k].rows);
  }

  function pickFrom(name, rows) {
    var artists = {};
    rows.forEach(function (r) { if (r[1]) artists[r[1]] = true; });
    var names = Object.keys(artists);
    if (names.length) {
      var a = names[Math.floor(Math.random() * names.length)];
      rows = rows.filter(function (r) { return r[1] === a; });
    }
    var row = rows[Math.floor(Math.random() * rows.length)];
    return { pool: name, id: row[0], artist: row[1] };
  }

  // --- Looking up one work ----------------------------------------------------

  async function metObject(pool, id, artist) {
    var obj = await getJSON(MET_API + "/objects/" + id);
    if (!obj.isPublicDomain || !obj.primaryImage) throw unsuitable("not public domain or no image");
    if (artist && (obj.artistDisplayName || "").indexOf(artist) < 0) throw unsuitable("artist mismatch");
    var title = obj.title || "";
    var tags = (obj.tags || []).map(function (t) { return t.term || ""; });
    if (tags.some(function (t) { return /Nude/.test(t); }) || MET_TITLE_EXCLUDE.test(title)) throw unsuitable("nude");
    if (pool === "japanese" && JAPANESE_TITLE_EXCLUDE.test(title)) throw unsuitable("possible shunga");
    return {
      name: "met-" + id, url: obj.primaryImage, title: title,
      artist: obj.artistDisplayName || "", date: obj.objectDate || "",
      religious: RELIGIOUS_TITLE.test(title) || tags.some(function (t) { return MET_TAG_RELIGIOUS.test(t); })
    };
  }

  function english(items) {
    items = (items || []).filter(function (i) { return i && typeof i === "object"; });
    var eng = items.filter(function (i) {
      return (i.language || []).some(function (l) { return l.id === AAT_ENGLISH; });
    });
    var first = eng.concat(items)[0];
    return (first && first.content) || "";
  }

  async function rijksObject(id) {
    var ld = { Accept: "application/ld+json" };
    var obj = await getJSON("https://id.rijksmuseum.nl/" + id, ld);
    var url = null;
    (obj.subject_of || []).forEach(function (subj) {
      (subj.digitally_carried_by || []).forEach(function (dig) {
        if (url) return;
        var pd = (dig.referred_to_by || []).some(function (r) {
          return (r.content || "").indexOf("creativecommons.org/publicdomain/") >= 0;
        });
        if (pd) {
          (dig.access_point || []).forEach(function (a) {
            if (!url && (a.id || "").indexOf("iiif") >= 0) url = a.id;
          });
        }
      });
    });
    if (!url) throw unsuitable("no public-domain image");
    var produced = obj.produced_by || {};
    var title = english((obj.identified_by || []).filter(function (i) { return i.type === "Name"; }));
    if (RIJKS_TITLE_EXCLUDE.test(title)) throw unsuitable("nude by title");
    var religious = RELIGIOUS_TITLE.test(title);
    var shows = obj.shows && obj.shows[0] && obj.shows[0].id;
    if (shows) {
      var rec = await getJSON(shows, ld);
      (rec.represents_instance_of_type || []).forEach(function (t) {
        (t.equivalent || []).forEach(function (eq) {
          if (RIJKS_ICONCLASS_EXCLUDE.test(eq.id || "")) throw unsuitable("excluded subject");
          if (RIJKS_ICONCLASS_RELIGIOUS.test(eq.id || "")) religious = true;
        });
      });
    }
    // Works made in stages have a list; the first will do
    var timespan = [].concat(produced.timespan || {})[0];
    return {
      name: "rijks-" + id, url: url.replace(/\/full\/(max|full)\//, "/full/!1920,1920/"),
      title: title, artist: english(produced.referred_to_by).replace(/\s*\((mentioned on object|signed by artist)\)/, ""),
      date: english(timespan.identified_by), religious: religious
    };
  }

  async function clevelandObject(id) {
    var obj = (await getJSON(CLEVELAND_API + id)).data || {};
    if (obj.share_license_status !== "CC0") throw unsuitable("not CC0");
    var url = obj.images && obj.images.print && obj.images.print.url;
    if (!url) throw unsuitable("no image");
    var title = obj.title || "";
    var text = [title, obj.description, obj.did_you_know].filter(Boolean).join(" ");
    if (MET_TITLE_EXCLUDE.test(title) || RIJKS_TITLE_EXCLUDE.test(title) || NUDE_TEXT.test(text)) {
      throw unsuitable("nude");
    }
    var creator = ((obj.creators || [])[0] || {}).description || "";
    var artist = creator.replace(/\s*\(.*$/, "").trim();
    if (!artist && obj.culture) artist = Array.isArray(obj.culture) ? obj.culture[0] : String(obj.culture);
    return { name: "cma-" + id, url: url, title: title, artist: artist,
             date: obj.creation_date || "", religious: RELIGIOUS_TITLE.test(title) };
  }

  async function vangoghObject(id) {
    var page = await getText(VGM + "/en/collection/" + id);
    var doc = new DOMParser().parseFromString(page, "text/html");
    function meta(prop) {
      var el = doc.querySelector('meta[property="' + prop + '"]');
      return el ? el.getAttribute("content") : "";
    }
    // The page title reads 'Vincent van Gogh - The Potato Eaters - Van Gogh Museum'
    // (og:title comes in two layouts, so it can't be relied on)
    var heading = doc.title.trim().replace(/ - Van Gogh Museum$/, ""), cut = heading.indexOf(" - ");
    var artist = cut > 0 ? heading.slice(0, cut) : "", title = cut > 0 ? heading.slice(cut + 3) : "";
    var image = /iiif\.micr\.io\/([A-Za-z0-9]+)\//.exec(meta("og:image"));
    if (!title || !image) throw unsuitable("page without title or image");
    // og:image:alt reads 'Vincent van Gogh, The Potato Eaters, 1885'
    var alt = meta("og:image:alt").split(", ");
    if (MET_TITLE_EXCLUDE.test(title) || RIJKS_TITLE_EXCLUDE.test(title)) throw unsuitable("nude");
    return { name: "vgm-" + id, url: "https://iiif.micr.io/" + image[1] + "/full/!1920,1920/0/default.jpg",
             title: title, artist: artist, date: alt.length >= 3 ? alt[alt.length - 1] : "",
             religious: RELIGIOUS_TITLE.test(title) };
  }

  function posterObject(id) {
    var w = POSTERS[id];
    if (!w) throw unsuitable("no longer in the list");
    return { name: "poster-" + id, url: w.url.replace("SIZE,SIZE", "1920,1920"), title: w.title,
             artist: w.artist, date: w.date, museum: w.museum, religious: false };
  }

  function ngaObject(id) {
    var w = NGA[id];
    if (!w) throw unsuitable("no longer in the list");
    return { name: "nga-" + id, url: "https://api.nga.gov/iiif/" + w.image + "/full/!1920,1920/0/default.jpg",
             title: w.title, artist: w.artist, date: w.date, religious: RELIGIOUS_TITLE.test(w.title) };
  }

  async function lookup(row) {
    var info;
    if (row.pool === "rijks") info = await rijksObject(row.id);
    else if (row.pool === "posters") info = posterObject(row.id);
    else if (row.pool === "nga") info = ngaObject(row.id);
    else if (row.pool === "cleveland" || row.pool === "clevelandmodern") info = await clevelandObject(row.id);
    else if (row.pool === "vangogh") info = await vangoghObject(row.id);
    else info = await metObject(row.pool, row.id, row.artist);
    info.pool = row.pool;
    info.caption = info.title + " — " + (info.artist || "unknown") + (info.date ? " (" + info.date + ")" : "");
    return info;
  }

  // --- Composing a frame (a port of the helper's frames.py) --------------------

  function loadImg(url) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      // A browser preview may only read pixels of images that allow it; the
      // TV app (a file:// page) may read any
      if (location.protocol !== "file:") img.crossOrigin = "anonymous";
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error("the image didn't load")); };
      img.src = url;
    });
  }

  function canvas(w, h) {
    var c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    var ctx = c.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    return c;
  }

  function lum(c) { return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255; }
  function mix(a, b, t) { return a.map(function (x, i) { return Math.round(x + (b[i] - x) * t); }); }
  function rgb(c) { return "rgb(" + c[0] + "," + c[1] + "," + c[2] + ")"; }

  function meanColor(data) {
    var s = [0, 0, 0], n = data.length / 4;
    for (var i = 0; i < data.length; i += 4) { s[0] += data[i]; s[1] += data[i + 1]; s[2] += data[i + 2]; }
    return s.map(function (v) { return v / n; });
  }

  // PIL's HSV saturation (0-255) and Rec. 601 luma, per pixel
  function sat(r, g, b) { var mx = Math.max(r, g, b); return mx ? (mx - Math.min(r, g, b)) * 255 / mx : 0; }
  function luma(r, g, b) { return (r * 299 + g * 587 + b * 114) / 1000; }

  function isGreyScale(g) {
    if (Math.min.apply(null, g) > 70 || Math.max.apply(null, g) < 170) return false;
    var edges = [], i;
    for (i = 0; i < g.length - 2; i++) if (Math.abs(g[i + 2] - g[i]) > 6) edges.push(i);
    var steps = edges.filter(function (e, k) { return k === 0 || e - edges[k - 1] > 2; }).length;
    var flat = 0;
    for (i = 1; i < g.length; i++) if (Math.abs(g[i] - g[i - 1]) <= 2) flat++;
    return steps >= 8 && flat / g.length > 0.5;
  }

  // The y (in source pixels) where a calibration strip starts, or 0
  function stripTop(img) {
    var w = 400, h = Math.max(1, Math.round(img.naturalHeight * w / img.naturalWidth));
    var c = canvas(w, h), ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0, w, h);
    var d = ctx.getImageData(0, 0, w, h).data, hits = [];
    for (var y = Math.floor(h * 2 / 3); y < h; y++) {
      var start = 0;
      for (var x = 0; x <= w; x++) {
        var o = (y * w + x) * 4;
        if (x === w || (sat(d[o], d[o + 1], d[o + 2]) > 25 && luma(d[o], d[o + 1], d[o + 2]) > 60)) {
          if (x - start >= Math.floor(w / 6)) {
            var g = [];
            for (var i = start; i < x; i++) { var p = (y * w + i) * 4; g.push(luma(d[p], d[p + 1], d[p + 2])); }
            if (isGreyScale(g)) { hits.push(y); break; }
          }
          start = x + 1;
        }
      }
    }
    if (!hits.length) return 0;
    var bands = [], cur = [hits[0]];
    for (var k = 1; k < hits.length; k++) {
      if (hits[k] - cur[cur.length - 1] <= 2) cur.push(hits[k]); else { bands.push(cur); cur = [hits[k]]; }
    }
    bands.push(cur);
    var band = bands.reduce(function (a, b) { return b.length > a.length ? b : a; });
    return band.length >= h * 0.015 ? Math.floor(Math.max(0, band[0] - 3) * img.naturalHeight / h) : 0;
  }

  // Fit (sw x sh) into a box, returning the drawn size
  function fit(sw, sh, bw, bh) {
    var s = Math.min(bw / sw, bh / sh);
    return [Math.round(sw * s), Math.round(sh * s)];
  }

  var grainPattern = null;
  function grain(ctx, amount) {
    if (!grainPattern) {
      var n = canvas(256, 256), nc = n.getContext("2d"), id = nc.createImageData(256, 256);
      for (var i = 0; i < id.data.length; i += 4) {
        var v = 128 + (Math.random() - 0.5) * 2 * 48;
        id.data[i] = id.data[i + 1] = id.data[i + 2] = v;
        id.data[i + 3] = 255;
      }
      nc.putImageData(id, 0, 0);
      grainPattern = ctx.createPattern(n, "repeat");
    }
    ctx.save();
    ctx.globalCompositeOperation = "overlay";
    ctx.globalAlpha = amount / 48;
    ctx.fillStyle = grainPattern;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  function shadow(ctx, x, y, w, h, blur, opacity, offset) {
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0," + opacity + ")";
    ctx.shadowBlur = blur;
    ctx.shadowOffsetY = offset;
    ctx.fillStyle = "#000";
    ctx.fillRect(x, y, w, h);
    ctx.restore();
  }

  var SURROUND_STYLES = {
    solid: function (ctx, src, color) {
      ctx.fillStyle = rgb(color);
      ctx.fillRect(0, 0, W, H);
      var s = fit(src.sw, src.sh, W, H);
      ctx.drawImage(src.img, src.sx, src.sy, src.sw, src.sh, (W - s[0]) / 2 | 0, (H - s[1]) / 2 | 0, s[0], s[1]);
    },
    blur: function (ctx, src) {
      // Background: the work covering a small padded canvas, blurred there
      // (the padding keeps the blur from fading at the edges)
      var lw = 480, lh = 270, pad = 70;
      var b = canvas(lw + 2 * pad, lh + 2 * pad), bc = b.getContext("2d");
      var s = Math.max(b.width / src.sw, b.height / src.sh);
      bc.drawImage(src.img, src.sx, src.sy, src.sw, src.sh,
                   (b.width - src.sw * s) / 2, (b.height - src.sh * s) / 2, src.sw * s, src.sh * s);
      var blurred = canvas(lw, lh), blc = blurred.getContext("2d");
      blc.filter = "blur(22px) saturate(0.85)";
      blc.drawImage(b, -pad, -pad);
      // Aim for the same dimmed brightness whatever the work
      var l = lum(meanColor(blc.getImageData(0, 0, lw, lh).data));
      ctx.filter = "brightness(" + Math.min(2.5, Math.max(0.3, 0.2 / Math.max(l, 0.01))) + ")";
      ctx.drawImage(blurred, 0, 0, W, H);
      ctx.filter = "none";
      // A gentle vignette draws the eye to the work
      ctx.save();
      ctx.globalCompositeOperation = "multiply";
      ctx.setTransform(W / 256, 0, 0, H / 256, 0, 0);
      var g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
      g.addColorStop(0, "rgb(255,255,255)");
      g.addColorStop(1, "rgb(166,166,166)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 256, 256);
      ctx.restore();
      grain(ctx, 5);
      var m = Math.round(H * 0.05), a = fit(src.sw, src.sh, W - 2 * m, H - 2 * m);
      var x = (W - a[0]) / 2 | 0, y = (H - a[1]) / 2 | 0;
      shadow(ctx, x, y, a[0], a[1], 60, 0.6, 9);
      ctx.drawImage(src.img, src.sx, src.sy, src.sw, src.sh, x, y, a[0], a[1]);
    },
    mat: function (ctx, src, color) {
      var t = canvas(64, 64), tc = t.getContext("2d");
      tc.drawImage(src.img, src.sx, src.sy, src.sw, src.sh, 0, 0, 64, 64);
      var dark = lum(meanColor(tc.getImageData(0, 0, 64, 64).data)) < 0.3;
      var mat = mix(dark ? [36, 34, 32] : [240, 235, 226], color, 0.18);
      var bevel = mix(mat, [255, 255, 255], dark ? 0.25 : 0.55);
      var m = Math.round(H * 0.075), a = fit(src.sw, src.sh, W - 2 * m, H - 2 * m);
      var x = (W - a[0]) / 2 | 0, y = ((H - a[1]) / 2 | 0) - Math.round(H * 0.006), b = 6;
      ctx.fillStyle = rgb(mat);
      ctx.fillRect(0, 0, W, H);
      grain(ctx, 4);
      shadow(ctx, x - b, y - b, a[0] + 2 * b, a[1] + 2 * b, 10, 0.25, 2);
      ctx.fillStyle = rgb(bevel);
      ctx.fillRect(x - b, y - b, a[0] + 2 * b, a[1] + 2 * b);
      shadow(ctx, x, y, a[0], a[1], 8, 0.35, 1.5);
      ctx.drawImage(src.img, src.sx, src.sy, src.sw, src.sh, x, y, a[0], a[1]);
    }
  };

  // How text should look over part of the frame: light, dim or busy
  // (label24 and label30: for texts that end before 24% or 30% of the width)
  var AREAS = { label: [0.05, 0.77, 0.58, 0.94], label24: [0.05, 0.77, 0.24, 0.94],
                label30: [0.05, 0.77, 0.30, 0.94], clock: [0.72, 0.79, 0.95, 0.94] };
  function tones(frame) {
    var s = canvas(384, 216), sc = s.getContext("2d");
    sc.drawImage(frame, 0, 0, 384, 216);
    var out = {};
    Object.keys(AREAS).forEach(function (k) {
      var a = AREAS[k], x0 = Math.round(a[0] * 384), y0 = Math.round(a[1] * 216);
      var d = sc.getImageData(x0, y0, Math.round(a[2] * 384) - x0, Math.round(a[3] * 216) - y0).data;
      var vals = [];
      for (var i = 0; i < d.length; i += 4) vals.push(luma(d[i], d[i + 1], d[i + 2]) / 255);
      var mean = vals.reduce(function (p, v) { return p + v; }, 0) / vals.length;
      var sd = Math.sqrt(vals.reduce(function (p, v) { return p + (v - mean) * (v - mean); }, 0) / vals.length);
      out[k] = mean > 0.62 && sd < 0.12 ? "light" : mean < 0.25 && sd < 0.1 ? "dim" : "busy";
    });
    return out;
  }

  function median(vals) { vals.sort(function (a, b) { return a - b; }); return vals[vals.length >> 1]; }

  // chosen: the viewer picked this work, so nothing is rejected
  async function compose(img, surround, allowPortrait, chosen) {
    var w0 = img.naturalWidth, h0 = img.naturalHeight, portrait = w0 < h0;
    if (portrait && !allowPortrait && !chosen) throw unsuitable("portrait (" + w0 + "x" + h0 + ")");
    if (!chosen && (portrait ? h0 : w0) < (portrait ? H : MIN_WIDTH)) throw unsuitable("too small (" + w0 + "x" + h0 + ")");
    if (portrait) surround = "mat";

    var top = stripTop(img);
    var src = { img: img, sx: 0, sy: 0, sw: w0, sh: top || h0 };

    var small = canvas(200, 200), smc = small.getContext("2d");
    smc.drawImage(img, src.sx, src.sy, src.sw, src.sh, 0, 0, 200, 200);
    var d = smc.getImageData(0, 0, 200, 200).data, s = 0;
    for (var i = 0; i < d.length; i += 4) s += sat(d[i], d[i + 1], d[i + 2]);
    if (!chosen && s / (d.length / 4) < MIN_SATURATION) throw unsuitable("black and white");

    // The median colour of the edges the bars will touch
    var r = src.sw / src.sh, R = W / H;
    var boxes = r > R ? [[0, 0, 200, 4], [0, 196, 200, 4]] : [[0, 0, 4, 200], [196, 0, 4, 200]];
    var ch = [[], [], []];
    boxes.forEach(function (bx) {
      var e = smc.getImageData(bx[0], bx[1], bx[2], bx[3]).data;
      for (var j = 0; j < e.length; j += 4) { ch[0].push(e[j]); ch[1].push(e[j + 1]); ch[2].push(e[j + 2]); }
    });
    var color = ch.map(median);

    var loss = 1 - Math.min(r, R) / Math.max(r, R);
    if (loss < NEAR_FULL || !SURROUND_STYLES[surround]) surround = "solid";
    var frame = canvas(W, H);
    SURROUND_STYLES[surround](frame.getContext("2d"), src, color);
    return { frame: frame, fill: surround, tones: tones(frame), source_size: [w0, h0] };
  }

  function toURL(frame) {
    return new Promise(function (resolve) {
      frame.toBlob(function (blob) { resolve(URL.createObjectURL(blob)); }, "image/jpeg", 0.92);
    });
  }

  // --- Preparing and changing artworks ------------------------------------------

  var status = "starting";       // what the TV is doing, for the waiting screen
  var current = null;            // {info, image, changed_at, ...} on screen
  var next = null;               // the prepared next one
  var preparing = null;          // promise of the preparation under way
  var problem = null;            // the last network failure, if every try failed
  var notice = null;             // something the viewer should know (settings panel)
  var active = false;            // main.js switches this mode on and off

  function fits(item) {
    return item.surround === settings.surround &&
      (COLLECTIONS[settings.collection] || POOLS).indexOf(item.pool) >= 0 &&
      !(settings.religious === "hide" && item.religious) &&
      (settings.subject === "all" || item.subject === settings.subject);
  }

  // Fetch and compose a work; info given means that work, else a random one
  async function prepareOne(info) {
    if (!info) {
      var subject = settings.subject;
      info = await lookup(await pick());
      info.subject = subject;
      if (settings.religious === "hide" && info.religious) throw unsuitable("religious subject");
      if ((current && current.name === info.name) || (next && next.name === info.name)) {
        throw unsuitable("already showing");
      }
    }
    status = "preparing " + info.caption;
    var surround = settings.surround;
    var img = await loadImg(info.url);
    var layout = await compose(img, surround, !!PORTRAIT_POOLS[info.pool], info.chosen);
    var image = await toURL(layout.frame);
    return Object.assign({}, info, {
      image: image, fill: layout.fill, tones: layout.tones, source_size: layout.source_size,
      surround: surround
    });
  }

  async function prepare() {
    var lastNetwork = null;
    for (var attempt = 0; attempt < TRIES; attempt++) {
      if (attempt) await sleep(1000);
      status = "looking for an artwork (try " + (attempt + 1) + ")";
      try {
        var item = await prepareOne();
        problem = null;
        return item;
      } catch (e) {
        if (e.empty) { problem = notice = e.message; return null; }
        if (e.unsuitable) { console.info("skipped: " + e.message); continue; }
        console.warn("fetch failed", e);
        if (e.network || /replied|didn't load/.test(e.message)) lastNetwork = e;
        // Several network failures in a row: the TV is probably offline
        if (e.network && attempt >= 2) break;
      }
    }
    problem = lastNetwork ? lastNetwork.message : "no suitable artwork found";
    return null;
  }

  function release(item) {
    if (item && item.image) URL.revokeObjectURL(item.image);
  }

  // Keep one artwork on screen and the next one ready
  function work() {
    if (preparing || !active) return preparing;
    if (current && next) return null;
    preparing = (async function () {
      var item = null;
      if (!current) {
        // After a restart, show the artwork that was on screen again
        var saved = load("current", null);
        if (saved && saved.url) {
          status = "loading the artwork";
          try { item = await prepareOne(saved); item.changed_at = saved.changed_at; } catch (e) {
            console.warn("couldn't reload the last artwork", e);
          }
        }
      }
      if (!item) item = await prepare();
      if (item && !fits(item) && current) {
        release(item);   // settings changed meanwhile
        item = null;
      }
      if (item) {
        if (!current) {
          if (!item.changed_at) item.changed_at = Date.now() / 1000;
          setCurrent(item);
        } else {
          next = item;
        }
      }
      status = item ? "idle" : "waiting";
      preparing = null;
      if (item && api.onChange) api.onChange();
      // Prepare the next one too
      if (item && !next) setTimeout(work, 2000);
      else if (!item) setTimeout(work, 10 * 60000);
    })();
    return preparing;
  }

  function setCurrent(item) {
    if (current && current !== item) release(current);
    current = item;
    var keep = {};
    ["name", "pool", "url", "title", "artist", "date", "caption", "religious", "subject", "changed_at", "chosen", "museum"]
      .forEach(function (k) { keep[k] = item[k]; });
    save("current", keep);
  }

  function nextChange(now) {
    var step = settings.interval_minutes * 60;
    var t = new Date(now * 1000);
    var midnight = new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime() / 1000;
    return midnight + (Math.floor((now - midnight) / step) + 1) * step;
  }

  // When this artwork makes way. A chosen one stays for at least half an
  // interval, also when it was chosen just before a change
  function changeOf(item, now) {
    var step = settings.interval_minutes * 60, t = nextChange(now);
    while (item.chosen && t - item.changed_at < step / 2) t += step;
    return t;
  }

  function advance() {
    if (next) {
      next.changed_at = Date.now() / 1000;
      setCurrent(next);
      next = null;
      work();
      return true;
    }
    return false;
  }

  function describe(item) {
    var now = Date.now() / 1000;
    var keys = ["name", "pool", "museum", "title", "artist", "date", "caption", "image", "fill", "tones",
                "source_size", "changed_at"];
    var out = {};
    keys.forEach(function (k) { out[k] = item[k]; });
    out.next_change = changeOf(item, now);
    out.server_time = now;
    out.notice = notice;
    out.choice = publicChoice();
    return out;
  }

  // --- The catalogue: choosing an artwork ---------------------------------------

  var choice = null;      // picked but not on screen yet: {id, title, state}
  var works = {};         // details by id, for as long as the app runs
  var lists = {};         // work lists by "pool" or "pool.subject"
  var listFailed = {};    // when getting one last failed

  function publicChoice() { return choice && { id: choice.id, title: choice.title, state: choice.state }; }

  // A small version of a work's image
  function thumbURL(url) {
    return url.replace("/original/", "/web-large/")
      .replace(/_print\.(jpe?g)$/, "_web.$1")
      .replace(/\/full\/!\d+,\d+\//, "/full/!480,480/");
  }

  // Mixed, but in the same order every time
  function shuffleKey(id) {
    var h = 2166136261;
    for (var i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    return (h ^ (h >>> 13)) >>> 0;
  }

  // What's known so far; the rest is fetched meanwhile
  function catalogue(collection, subject, search) {
    var pending = false, failed = false, rows = [];
    var words = searchWords(search || "");
    // The lists that come with the app are instant, so get those first
    var pools = (COLLECTIONS[collection] || POOLS).slice().sort(function (a, b) {
      return (b === "nga" || b === "posters") - (a === "nga" || a === "posters");
    });
    pools.forEach(function (name) {
      var key = name + "." + subject;
      if (!lists[key]) {
        if (Date.now() - (listFailed[key] || 0) < 600000) return;
        pending = true;
        getList(name, subject, key);
        return;
      }
      if (!words.length) return rows.push(lists[key]);
      if (!lists[key].length) return;
      var found = searchPool(name, words);
      if (found.failed) failed = true;
      else if (!found.ids) pending = true;
      else {
        var inList = asSet(lists[key]);
        rows.push(found.ids.map(function (id) { return name + "/" + id; })
          .filter(function (id) { return inList[id]; }));
      }
    });
    var out = [], longest = Math.max.apply(null, [0].concat(rows.map(function (r) { return r.length; })));
    for (var n = 0; n < longest; n++) {
      for (var p = 0; p < rows.length; p++) if (n < rows[p].length) out.push(rows[p][n]);
    }
    return { works: out, pending: pending, incomplete: failed };
  }

  // --- Searching by title and artist (the same as the helper's sources.py) ---

  // Too common to search for, in the languages titles and artists' names come in
  var SEARCH_SKIP = asSet(("a an and at by for from in of on the to with " +
                           "de den der des die du el en het la le les ten ter van von").split(" "));
  // A search that hasn't been asked for in this long is abandoned
  var SEARCH_PATIENCE = 8000;
  var searches = {};      // by "pool words": {asked, ids, failed}
  var metSearches = Promise.resolve();  // one after the other, as the Met blocks bursts

  // The words of a text in lower case, without accents
  function fold(text) {
    return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").match(/[\p{L}\p{N}]+/gu) || [];
  }
  function searchWords(text) {
    var seen = {};
    var all = fold(text).filter(function (w) { return !seen["_" + w] && (seen["_" + w] = true); });
    var useful = all.filter(function (w) { return w.length > 1 && SEARCH_SKIP[w] !== true; });
    return (useful.length ? useful : all).slice(0, 6);
  }
  // Whether every word is in the text; "sunflower" also finds "Sunflowers", and the other way round
  function matches(words, text) {
    var have = fold(text);
    return words.every(function (word) {
      var stem = word.length > 4 && word.slice(-1) === "s" ? word.slice(0, -1) : word;
      return have.some(function (h) {
        return h === word || h === word + "s" || (stem.length >= 4 && h.indexOf(stem) === 0);
      });
    });
  }

  // What a search of one pool found; started when it's first asked for
  function searchPool(name, words) {
    var key = name + " " + words.join(" "), s = searches[key], now = Date.now();
    if (!s || (s.failed && now - s.failed > 60000)) {
      if (Object.keys(searches).length > 200) searches = {};
      s = searches[key] = { asked: now, ids: null, failed: 0 };
      var mine = s;
      var run = async function () {
        try {
          mine.ids = await searchIds(name, words, function () {
            if (Date.now() - mine.asked > SEARCH_PATIENCE) throw { abandoned: true };
          });
        } catch (e) {
          if (e.abandoned) {
            if (searches[key] === mine) delete searches[key];  // start again if it's asked for later
          } else {
            console.warn("searching " + name + " failed", e);
            mine.failed = Date.now();
          }
        }
      };
      if (MET_DEPARTMENTS[name]) metSearches = metSearches.then(run);
      else run();
    }
    s.asked = now;
    return s;
  }

  // The IDs in a museum's collection with all of the words in their title or
  // artist's name. check() throws once nobody is waiting for them any more
  async function searchIds(name, words, check) {
    check();
    function listed(works) {
      return Object.keys(works).filter(function (id) { return matches(words, works[id].title + " " + works[id].artist); });
    }
    if (name === "posters") return listed(POSTERS);
    if (name === "nga") return listed(NGA);
    if (name === "cleveland" || name === "clevelandmodern") return clevelandSearch(words, check);
    var rows = await pool(name);
    if (name === "vangogh") {
      words = words.filter(function (w) { return w !== "vincent" && w !== "gogh"; });  // they all are
      if (!words.length) return rows.map(function (r) { return r[0]; });
    }
    // The museums don't say how they combine words, so look for each by itself
    var ids = null;
    for (var i = 0; i < words.length && !(ids && !ids.length); i++) {
      check();
      var found = asSet([]), list = await wordIds(name, words[i], rows, check);
      list = list.filter(function (id) { return !found[id] && (found[id] = true); });
      ids = ids ? ids.filter(function (id) { return found[id]; }) : list;
    }
    return ids;
  }

  async function wordIds(name, word, rows, check) {
    var ids = [], i;
    if (name === "vangogh") {
      return (await vangoghList(null, word)).map(function (r) { return r[0]; });
    }
    if (name === "rijks") {
      var by = ["title", "creator"];
      for (i = 0; i < by.length; i++) {
        check();
        ids = ids.concat(await rijksSearch(RIJKS_SEARCH + "?type=painting&imageAvailable=true&" +
                                           by[i] + "=" + encodeURIComponent(word), check));
      }
      return ids;
    }
    // The Met's prints are listed by artist, so an artist's name needs no request
    rows.forEach(function (r) { if (r[1] && matches([word], r[1])) ids.push(r[0]); });
    if (ids.length) return ids;
    var fields = rows.some(function (r) { return r[1]; }) ? ["title"] : ["title", "artistOrCulture"];
    for (i = 0; i < fields.length; i++) {
      check();
      var params = { q: word, departmentId: MET_DEPARTMENTS[name], isPublicDomain: "true", hasImages: "true" };
      params[fields[i]] = "true";
      ids = ids.concat(await metSearchIds(params, check));
    }
    return ids;
  }

  // Its search covers more than titles and artists, so ask for one word and check them all here
  async function clevelandSearch(words, check) {
    var longest = words.reduce(function (a, b) { return b.length > a.length ? b : a; });
    var ids = [], skip = 0;
    for (;;) {
      check();
      var res = await getJSON(CLEVELAND_API + "?" + query({
        type: "Painting", cc0: 1, has_image: 1, q: longest, fields: "id,title,creators,culture",
        limit: 1000, skip: skip }), null, 60000);
      if (!Array.isArray(res.data)) throw new Error("unexpected Cleveland reply");
      res.data.forEach(function (a) {
        var names = (a.creators || []).map(function (c) { return c.description || ""; });
        if (matches(words, [a.title || ""].concat(names, a.culture || []).join(" "))) ids.push(String(a.id));
      });
      skip += 1000;
      if (!res.data.length || skip >= res.info.total) return ids;
      await sleep(1000);
    }
  }

  function getList(name, subject, key) {
    once("list." + key, async function () {
      try {
        var rows = await pool(name);
        if (subject !== "all") {
          var of = await subjectWorks(name, subject);
          rows = rows.filter(function (r) { return of[r[0]]; });
        }
        lists[key] = rows.map(function (r) { return { id: name + "/" + r[0], k: shuffleKey(r[0]) }; })
          .sort(function (a, b) { return a.k - b.k; })
          .map(function (r) { return r.id; });
      } catch (e) {
        console.warn("no list of " + key, e);
        listFailed[key] = Date.now();
      }
    });
  }

  async function rowOf(id) {
    var cut = id.indexOf("/"), name = id.slice(0, cut), oid = id.slice(cut + 1);
    var row = (await pool(name)).filter(function (r) { return r[0] === oid; })[0];
    if (!row) throw fail(404, "no such artwork");
    return { pool: name, id: oid, artist: row[1] };
  }

  // Bursts to the Met get an address blocked, so its requests are spaced out
  var metNext = 0;
  async function details(id) {
    if (!works[id]) {
      var row = await rowOf(id);
      if (MET_DEPARTMENTS[row.pool]) {
        var at = Math.max(Date.now(), metNext);
        metNext = at + 500;
        await sleep(at - Date.now());
      }
      try {
        var info = await lookup(row);
        works[id] = { id: id, info: info, title: info.title, artist: info.artist, date: info.date,
                      pool: info.pool, museum: info.museum, thumb: thumbURL(info.url), religious: info.religious };
      } catch (e) {
        if (!e.unsuitable && !/replied 404/.test(e.message)) throw fail(502, e.message);
        works[id] = { id: id, skip: true };
      }
    }
    var d = works[id];
    return d.religious && settings.religious === "hide" ? { id: id, skip: true } : d;
  }

  async function choose(id) {
    var d = await details(id);
    if (d.skip) throw fail(400, "this artwork can't be shown");
    if (current && current.name === d.info.name) {
      choice = null;
      current.chosen = true;
      current.changed_at = Date.now() / 1000;
      setCurrent(current);
      return describe(current);
    }
    var mine = choice = { id: id, title: d.title, state: "preparing" };
    prepareOne(Object.assign({}, d.info, { chosen: true })).then(function (item) {
      if (choice !== mine) return release(item);  // the viewer moved on
      item.changed_at = Date.now() / 1000;
      choice = null;
      if (next && next.name === item.name) { release(next); next = null; }
      setCurrent(item);
      work();
      if (api.onChange) api.onChange();
    }, function (e) {
      console.warn("couldn't show the chosen artwork", e);
      mine.state = "failed";
      if (api.onChange) api.onChange();
    });
    return current ? describe(current) : { choice: publicChoice() };
  }

  function fail(statusCode, message) {
    var e = new Error(message);
    e.status = statusCode;
    e.data = { status: message };
    return e;
  }

  function waiting() {
    if (problem && !preparing) return fail(0, problem);
    return fail(503, status);
  }

  function getSettings() {
    return Object.assign({}, settings, { intervals: INTERVALS, surrounds: SURROUNDS,
                                         collections: Object.keys(COLLECTIONS), subjects: SUBJECTS,
                                         catalogue: true, search: true });
  }

  function updateSettings(body) {
    var clean = {};
    if (INTERVALS.indexOf(Number(body.interval_minutes)) >= 0) clean.interval_minutes = Number(body.interval_minutes);
    if (SURROUNDS.indexOf(body.surround) >= 0) clean.surround = body.surround;
    if (COLLECTIONS[body.collection]) clean.collection = body.collection;
    if (body.religious === "show" || body.religious === "hide") clean.religious = body.religious;
    if (SUBJECTS.indexOf(body.subject) >= 0) clean.subject = body.subject;
    Object.assign(settings, clean);
    save("settings", settings);
    // The prepared next one may no longer fit
    if (next && !fits(next)) {
      release(next);
      next = null;
    }
    problem = notice = null;
    work();
    return getSettings();
  }

  var api = {
    onChange: null,
    activate: function (on) {
      active = on;
      if (on) work();
    },
    request: function (method, path, body) {
      var args = {};
      (path.split("?")[1] || "").split("&").forEach(function (p) {
        var kv = p.split("=");
        args[kv[0]] = decodeURIComponent(kv[1] || "");
      });
      path = path.split("?")[0];
      if (path === "/api/catalogue") return Promise.resolve(catalogue(args.collection, args.subject || "all", args.search));
      if (path === "/api/work") return details(args.id);
      if (path === "/api/show" && method === "POST") return choose(body.id);
      if (path === "/api/settings") {
        return Promise.resolve(method === "POST" ? updateSettings(body || {}) : getSettings());
      }
      if (path === "/api/next" && method === "POST") {
        choice = null;  // the viewer moved on
        if (advance()) return Promise.resolve(describe(current));
        work();
        return Promise.reject(waiting());
      }
      if (path === "/api/current") {
        if (current && Date.now() / 1000 >= changeOf(current, current.changed_at)) advance();
        work();
        if (current) return Promise.resolve(describe(current));
        return Promise.reject(waiting());
      }
      return Promise.reject(fail(404, "not found"));
    }
  };
  return api;
})();
