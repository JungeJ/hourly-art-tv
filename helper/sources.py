"""Public-domain artwork from the Met, the Rijksmuseum, the Cleveland
Museum of Art, the Van Gogh Museum and the National Gallery of Art.

The Met and Rijksmuseum pools are a port of the selection logic in
ErwinJunge/hourly-art (bin/hourly-art): the same four pools, the same
nudity and shunga filters, and the same spacing of requests (about a second
apart; bursts to the Met get an IP blocked for a while).

Cleveland releases its public-domain images as CC0. The Van Gogh Museum has
no API: its works are read from the website's own collection search, and
its images may be used for free for non-commercial purposes, such as a
private art screen. The National Gallery of Art's modern paintings are a
fixed list (tv/nga.js, made by tools/make_nga_list.py), and so are the vintage posters
(tv/posters.js, from three of these museums).
"""
import html
import json
import logging
import random
import re
import time
import unicodedata
import urllib.parse
import urllib.request
from pathlib import Path

log = logging.getLogger("sources")

MET_API = "https://collectionapi.metmuseum.org/public/collection/v1"
# The v1.1 search pages its results (limit/offset); v1 does not
MET_SEARCH = MET_API + ".1/search"
RIJKS_SEARCH = "https://data.rijksmuseum.nl/search/collection"
AAT_ENGLISH = "http://vocab.getty.edu/aat/300388277"
USER_AGENT = "hourly-art-tv/1.0 (personal art display)"

# clevelandmodern is the part of cleveland that belongs in "Modern art"
POOLS = ("paintings", "japanese", "european", "rijks", "cleveland", "vangogh", "nga", "posters",
         "clevelandmodern")
# The pools of the original; a build without one of these counts as failed.
# The others are extras: if their site is down, the rest still works
REQUIRED_POOLS = ("paintings", "japanese", "european", "rijks")
# Works that may be portrait-format (shown on a mat instead of skipped)
PORTRAIT_POOLS = ("vangogh", "nga", "clevelandmodern", "posters")

CLEVELAND_API = "https://openaccess-api.clevelandart.org/api/artworks/"
VGM = "https://www.vangoghmuseum.nl"
# Ask for at most 4400px: plenty for 4K, and under the image server's
# 20-megapixel limit
VGM_IMAGE = "https://iiif.micr.io/{}/full/!4400,4400/0/default.jpg"

POSTER_LIST = Path(__file__).resolve().parent.parent / "tv" / "posters.js"
NGA_LIST = Path(__file__).resolve().parent.parent / "tv" / "nga.js"
# Its server gives at most 4096px
NGA_IMAGE = "https://api.nga.gov/iiif/{}/full/!4096,4096/0/default.jpg"
# Cleveland's departments with Western modern art
CLEVELAND_MODERN = ("Modern European Painting and Sculpture", "American Painting and Sculpture")

JAPANESE_ARTISTS = ["Hokusai", "Hiroshige", "Kiyonaga", "Harunobu", "Kuniyoshi", "Kiyochika"]
EUROPEAN_ARTISTS = ["Dürer", "Rembrandt", "Piranesi", "Goya", "Whistler", "Canaletto"]
# The Met's Asian Art department has a lot of shunga, and its tags don't
# reliably mark it, so prints matching these searches are left out
JAPANESE_EXCLUDE = ["shunga", "erotic", "erotica", "lovers", "couple", "embrace",
                    "making love", "pillow", "nude"]
JAPANESE_TITLE_EXCLUDE = re.compile(r"embrac|lover|erotic|shunga|making love|couple|pillow", re.I)
MET_TITLE_EXCLUDE = re.compile(r"\bnudes?\b|naked", re.I)
# Rijksmuseum paintings whose descriptions mention nudity are left out, and
# at pick time so are ones with these words in the title or these Iconclass
# subjects: the nude figure (31AA, 31AB) and classical mythology and history
# (92-98), where most of the collection's nudes are
RIJKS_EXCLUDE = ["naakt", "naakte", "nude", "naked", "bloot"]
RIJKS_TITLE_EXCLUDE = re.compile(
    r"naakt|\bnudes?\b|naked|venus|dana[eë]|bath?sh?eba|susanna|leda|cleopatra|"
    r"lucretia|nymph|nimf|bathers|baders|adam (and|en) eva?", re.I)
RIJKS_ICONCLASS_EXCLUDE = re.compile(r"iconclass\.org/(31A[AB]|9[2-8])")

# Religious subjects, for the "Religious scenes: Hide" setting. Like the
# nudity filters these work from keywords and subject codes, so they are
# not airtight.
# Rijksmuseum: Iconclass 11 (Christian religion) and 7 (the Bible)
RIJKS_ICONCLASS_RELIGIOUS = re.compile(r"iconclass\.org/(11|7)")
# Met: its subject tags
MET_TAG_RELIGIOUS = re.compile(
    r"christ|jesus|virgin|madonna|saint|apostle|holy family|bibl|angel|annunciation|"
    r"nativity|adoration|lamentation|piet[aà]|crucifi|prophet|resurrection|"
    r"buddh|bodhisattva|deit(y|ies)|\bgod\b|religio", re.I)
# Both: titles (English, plus Dutch for the Rijksmuseum). "Saint", "St." and
# "church" are left out: they also name places (St. Mark's Square, church
# interiors), and the subject tags already catch pictures of saints
RELIGIOUS_TITLE = re.compile(
    r"\b(christ|jesus|virgin|madonna|magdalen\w*|holy|crucifi\w*|flight into egypt|"
    r"apostles?|annunciation|nativity|resurrection|lamentation|piet[aà]|adoration|magi|"
    r"baptism|evangelists?|prophets?|angels?|archangel|trinity|calvary|golgotha|"
    r"entombment|deposition|ascension|assumption|last supper|prodigal son|abraham|isaac|"
    r"moses|judith|samson|tobias|tobit|jonah|lazarus|john the baptist|pope|bishop|"
    r"monks?|nuns?|heilige|christus|kruisiging|aanbidding|bewening|graflegging|"
    r"apostel\w*|engel\w*|bijbel\w*|vlucht naar egypte)\b", re.I)


# Types of art, for the "Type of art" setting. Each museum has its own way of
# saying what a work shows: the Met has subject tags, the Van Gogh Museum has
# genres, and for the others the titles are the best guide
SUBJECTS = ("all", "landscapes", "sea", "portraits", "stilllife", "city", "animals")
MET_DEPARTMENTS = {"paintings": 11, "japanese": 6, "european": 9}
MET_SUBJECT_TAGS = {
    "landscapes": ["Landscapes", "Mountains"],
    "sea": ["Seascapes", "Ships", "Boats"],
    "portraits": ["Portraits"],
    "stilllife": ["Still Life", "Flowers"],
    "city": ["Cities", "Buildings"],
    "animals": ["Animals"],
}
# The Met tags any horse in the background, so animals go by title as well
MET_SUBJECT_TITLES = {
    "animals": ["horse", "horses", "bird", "birds", "dog", "dogs", "cat", "cats", "cattle", "cows", "sheep"],
}
RIJKS_SUBJECT_TITLES = {
    "landscapes": ["landscape", "river", "mountain", "forest"],
    "sea": ["sea", "ship", "ships", "warship", "boats", "harbour", "beach"],
    "portraits": ["portrait"],
    "stilllife": ["still life", "flowers", "vase", "fruit"],
    "city": ["city", "town", "street", "canal", "church"],
    "animals": ["cattle", "cows", "horse", "horses", "birds", "dog", "sheep", "cat"],
}
VGM_SUBJECT_GENRES = {
    "landscapes": ["landscape (representation)", "river landscape"],
    "sea": ["seascape", "coastal landscape", "marine (harbour view)"],
    "portraits": ["self-portrait", "portrait", "heads"],
    "stilllife": ["still life"],
    "city": ["cityscape", "townscape", "street scene"],
    "animals": ["animal art"],
}
CLEVELAND_SUBJECT_TITLES = {k: re.compile(rf"\b({v})\b", re.I) for k, v in {
    "landscapes": r"landscapes?|rivers?|mountains?|valley|forest|woods|hills|waterfall|meadows?",
    "sea": r"sea|seascape|ships?|warship|harbou?r|coast|boats?|shore|beach",
    "portraits": r"portraits?|self-portrait",
    "stilllife": r"still life|flowers?|bouquet|vase|blossoms?|peon(y|ies)|roses",
    "city": r"city|town|streets?|church|cathedral|palace|castle|bridge|square",
    "animals": r"animals?|dogs?|horses?|birds?|cats?|cattle|cows?|sheep|tigers?|cranes?|geese|ducks?",
}.items()}


class Unsuitable(Exception):
    """The work can't be used (not public domain, filtered out, no image)."""


# --- HTTP -------------------------------------------------------------------

def http_get(url, headers=None, timeout=60):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as res:
        return res.read()


def get_json(url, headers=None, timeout=60):
    # A 200 with an HTML challenge page or truncated JSON is a failure
    return json.loads(http_get(url, headers, timeout))


def download(url, path, timeout=180):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as res, open(path, "wb") as f:
        while chunk := res.read(1 << 20):
            f.write(chunk)


# --- Building the pools -----------------------------------------------------

def met_search_ids(**params):
    """Every object ID a Met search finds, 500 a page (the API stops at 10000)."""
    off = 0
    while True:
        q = urllib.parse.urlencode({**params, "limit": 500, "offset": off})
        res = get_json(f"{MET_SEARCH}?{q}")
        total = res.get("total")
        if not isinstance(total, int):
            raise ValueError("unexpected Met search reply")
        yield from res.get("objectIDs") or []
        off += 500
        time.sleep(1)
        if off >= total or off >= 10000:
            return


def met_search_artist(pool, dept, artist):
    return [(pool, str(i), artist) for i in met_search_ids(
        q=artist, departmentId=dept, artistOrCulture="true",
        isPublicDomain="true", hasImages="true")]


def rijks_search(url):
    """Every Rijksmuseum object ID a search URL finds; 100 a page, linked."""
    while url:
        res = get_json(url)
        items = res.get("orderedItems")
        if items is None and (res.get("partOf") or {}).get("totalItems") == 0:
            return
        if not isinstance(items, list):
            raise ValueError("unexpected Rijksmuseum search reply")
        for item in items:
            yield item["id"].rsplit("/", 1)[-1]
        url = (res.get("next") or {}).get("id")
        time.sleep(1)


def build_pools():
    """Return [(pool, id, artist)] for all four pools; raises on any failure."""
    rows = []
    log.info("building pools: Met European paintings")
    ids = get_json(f"{MET_API}/objects?departmentIds=11")["objectIDs"]
    rows += [("paintings", str(i), "") for i in ids]
    time.sleep(1)

    log.info("building pools: Met Japanese prints")
    excluded = set()
    for term in JAPANESE_EXCLUDE:
        excluded.update(str(i) for i in met_search_ids(q=term, departmentId=6))
    for a in JAPANESE_ARTISTS:
        rows += [r for r in met_search_artist("japanese", 6, a) if r[1] not in excluded]

    log.info("building pools: Met European prints")
    for a in EUROPEAN_ARTISTS:
        rows += met_search_artist("european", 9, a)

    log.info("building pools: Rijksmuseum paintings")
    excluded = set()
    for term in RIJKS_EXCLUDE:
        excluded.update(rijks_search(f"{RIJKS_SEARCH}?type=painting&description={term}"))
    rows += [("rijks", i, "") for i in rijks_search(f"{RIJKS_SEARCH}?type=painting&imageAvailable=true")
             if i not in excluded]

    rows += build_extras(EXTRA_BUILDERS)

    # A build missing a whole pool (say, an empty reply) counts as failed
    missing = set(REQUIRED_POOLS) - {r[0] for r in rows}
    if missing:
        raise ValueError(f"pools missing after build: {', '.join(sorted(missing))}")
    # Keep one row per work: an artist search can match the same work twice
    return list(dict.fromkeys(rows))


_cleveland_list = {"fetched": 0, "works": []}


def cleveland_works():
    """(id, title) of every CC0 painting with an image; fetched at most once a day."""
    if time.time() - _cleveland_list["fetched"] < 86400:
        return _cleveland_list["works"]
    works, skip = [], 0
    while True:
        q = urllib.parse.urlencode({"type": "Painting", "cc0": 1, "has_image": 1,
                                    "fields": "id,title", "limit": 1000, "skip": skip})
        for attempt in range(3):  # these long lists time out now and then
            try:
                res = get_json(f"{CLEVELAND_API}?{q}", timeout=120)
                break
            except Exception:
                if attempt == 2:
                    raise
                time.sleep(5)
        data = res.get("data")
        if not isinstance(data, list):
            raise ValueError("unexpected Cleveland reply")
        works += [(str(a["id"]), a.get("title") or "") for a in data]
        skip += 1000
        time.sleep(1)
        if not data or skip >= res["info"]["total"]:
            _cleveland_list.update(fetched=time.time(), works=works)
            return works


def cleveland_ids(title=None):
    """The Cleveland Museum of Art's CC0 paintings; with title (a pattern), the matching ones."""
    return [i for i, t in cleveland_works() if not title or title.search(t)]


def cleveland_modern_ids():
    """Cleveland's European and American CC0 paintings from 1900 on."""
    q = urllib.parse.urlencode({"type": "Painting", "cc0": 1, "has_image": 1, "created_after": 1900,
                                "fields": "id,department,creation_date_earliest", "limit": 1000})
    data = get_json(f"{CLEVELAND_API}?{q}", timeout=120)["data"]
    return [str(a["id"]) for a in data
            if a.get("department") in CLEVELAND_MODERN and (a.get("creation_date_earliest") or 0) >= 1900]


def _list_works(path):
    """{id: rest of the row} from a list that comes with the app."""
    text = path.read_text(encoding="utf-8")
    return {w[0]: w[1:] for w in json.loads(text[text.index("\n[") + 1:])}


def nga_works():
    """{id: (image, title, artist, date, types of art)}"""
    return _list_works(NGA_LIST)


def poster_works():
    """{id: (image url, title, artist, date, types of art, museum)}"""
    return _list_works(POSTER_LIST)


def poster_ids():
    return list(poster_works())


def nga_ids():
    return list(nga_works())


def vangogh_ids(genre=None, query=""):
    """Every painting by Vincent van Gogh in the Van Gogh Museum's collection, or in one genre,
    or the ones its search finds."""
    start = 0
    while True:
        q = urllib.parse.urlencode({"q": query, "Type": "painting", "Artist": "Vincent van Gogh",
                                    "from": start, **({"Genre": genre} if genre else {})})
        res = get_json(f"{VGM}/en/collection/search?{q}")
        found = list(dict.fromkeys(re.findall(r'href="/en/collection/([A-Za-z0-9]+)"',
                                              res.get("resultsHtml") or "")))
        yield from found
        start += 24
        time.sleep(1)
        if not found or not res.get("hasMoreResults"):
            return


EXTRA_BUILDERS = {"cleveland": cleveland_ids, "vangogh": vangogh_ids, "nga": nga_ids, "posters": poster_ids,
                  "clevelandmodern": cleveland_modern_ids}


def build_extras(pools):
    """Rows for the extra pools named; one whose site fails is left out."""
    rows = []
    for pool in pools:
        log.info("building pools: %s", pool)
        try:
            ids = list(EXTRA_BUILDERS[pool]())
            if not ids:
                raise ValueError("no works found")
            rows += [(pool, i, "") for i in ids]
        except Exception as e:  # an extra source down doesn't stop the rest
            log.warning("skipping %s for now: %s", pool, e)
    return rows


def subject_ids(pool, subject):
    """The IDs in a museum's collection that show a subject; raises on failure.

    May include works that aren't in the pool; the caller keeps the overlap.
    """
    if pool in MET_DEPARTMENTS:
        searches = ([(tag, "tags") for tag in MET_SUBJECT_TAGS[subject]]
                    + [(word, "title") for word in MET_SUBJECT_TITLES.get(subject, [])])
        return {str(i) for q, field in searches for i in met_search_ids(
            q=q, departmentId=MET_DEPARTMENTS[pool], **{field: "true"},
            isPublicDomain="true", hasImages="true")}
    if pool == "rijks":
        return {i for word in RIJKS_SUBJECT_TITLES[subject] for i in rijks_search(
            f"{RIJKS_SEARCH}?" + urllib.parse.urlencode(
                {"type": "painting", "imageAvailable": "true", "title": word}))}
    if pool == "posters":
        return {i for i, w in poster_works().items() if subject in w[4]}
    if pool == "nga":
        return {i for i, w in nga_works().items() if subject in w[4]}
    if pool in ("cleveland", "clevelandmodern"):
        return set(cleveland_ids(CLEVELAND_SUBJECT_TITLES[subject]))
    return {i for genre in VGM_SUBJECT_GENRES[subject] for i in vangogh_ids(genre)}


# --- Searching by title and artist -------------------------------------------

# Too common to search for, in the languages titles and artists' names come in
SEARCH_SKIP = frozenset("a an and at by for from in of on the to with "
                        "de den der des die du el en het la le les ten ter van von".split())
MAX_SEARCH_WORDS = 6


class Abandoned(Exception):
    """Nobody is waiting for this search any more."""


def _fold(text):
    """The words of a text in lower case, without accents: 'Dürer' -> ['durer']."""
    plain = "".join(c for c in unicodedata.normalize("NFD", text.lower()) if not unicodedata.combining(c))
    return re.findall(r"[^\W_]+", plain)


def search_words(text):
    """The words of a search that matter: 'The Night Watch' -> ['night', 'watch']."""
    words = list(dict.fromkeys(_fold(text)))
    useful = [w for w in words if len(w) > 1 and w not in SEARCH_SKIP]
    return (useful or words)[:MAX_SEARCH_WORDS]


def matches(words, *texts):
    """Whether every word is in the texts; 'sunflower' also finds 'Sunflowers', and the other way round."""
    have = _fold(" ".join(filter(None, texts)))

    def found(word):
        stem = word[:-1] if len(word) > 4 and word.endswith("s") else word
        return any(h == word or h == word + "s" or (len(stem) >= 4 and h.startswith(stem)) for h in have)
    return all(found(w) for w in words)


def search_ids(pool, words, rows, wanted=lambda: True):
    """The IDs in a museum's collection with all of the words in their title or artist's name.

    rows is the pool's work list. The result may include works that aren't in
    it; the caller keeps the overlap. Raises on failure, and Abandoned once
    wanted() says that nobody is waiting any more.
    """
    def collect(ids):
        out = []
        for i in ids:
            if not wanted():
                raise Abandoned
            out.append(str(i))
        return out

    if pool == "posters":
        return [i for i, w in poster_works().items() if matches(words, w[1], w[2])]
    if pool == "nga":
        return [i for i, w in nga_works().items() if matches(words, w[1], w[2])]
    if pool in ("cleveland", "clevelandmodern"):
        # Its search covers more than titles and artists, so ask for one word and check them all here
        return collect(_cleveland_search(words))
    if pool == "vangogh":
        words = [w for w in words if w not in ("vincent", "gogh")]  # they all are
        if not words:
            return [r[1] for r in rows]

    def word_ids(word):
        if pool == "vangogh":
            return collect(vangogh_ids(query=word))
        if pool == "rijks":
            search = f"{RIJKS_SEARCH}?type=painting&imageAvailable=true&"
            return [i for field in ("title", "creator")
                    for i in collect(rijks_search(search + urllib.parse.urlencode({field: word})))]
        # The Met's prints are listed by artist, so an artist's name needs no request
        by_artist = [r[1] for r in rows if r[2] and matches([word], r[2])]
        if by_artist:
            return by_artist
        fields = ("title",) if any(r[2] for r in rows) else ("title", "artistOrCulture")
        return [i for field in fields for i in collect(met_search_ids(
            q=word, departmentId=MET_DEPARTMENTS[pool], **{field: "true"},
            isPublicDomain="true", hasImages="true"))]

    # The museums don't say how they combine words, so look for each by itself
    ids = None
    for word in words:
        found = dict.fromkeys(word_ids(word))
        ids = list(found) if ids is None else [i for i in ids if i in found]
        if not ids:
            break
    return ids or []


def _cleveland_search(words):
    skip = 0
    while True:
        q = urllib.parse.urlencode({"type": "Painting", "cc0": 1, "has_image": 1, "q": max(words, key=len),
                                    "fields": "id,title,creators,culture", "limit": 1000, "skip": skip})
        res = get_json(f"{CLEVELAND_API}?{q}", timeout=60)
        data = res.get("data")
        if not isinstance(data, list):
            raise ValueError("unexpected Cleveland reply")
        for a in data:
            culture = a.get("culture") or ""
            names = [c.get("description") for c in a.get("creators") or []]
            if matches(words, a.get("title"), *names, *(culture if isinstance(culture, list) else [str(culture)])):
                yield a["id"]
        skip += 1000
        if not data or skip >= res["info"]["total"]:
            return
        time.sleep(1)


# --- Looking up one work ----------------------------------------------------

def make_caption(title, artist, date):
    artist = artist or "unknown"
    return f"{title} — {artist}" + (f" ({date})" if date else "")


def met_object(pool, oid, artist):
    """Return (image url, title, artist, date, religious) for a Met work, or raise Unsuitable."""
    obj = get_json(f"{MET_API}/objects/{oid}", timeout=30)
    if not obj.get("isPublicDomain") or not obj.get("primaryImage"):
        raise Unsuitable("not public domain or no image")
    # The search matches loosely, so check the artist
    if artist and artist not in (obj.get("artistDisplayName") or ""):
        raise Unsuitable("artist mismatch")
    title = obj.get("title") or ""
    if any("Nude" in (t.get("term") or "") for t in obj.get("tags") or []) \
            or MET_TITLE_EXCLUDE.search(title):
        raise Unsuitable("nude")
    if pool == "japanese" and JAPANESE_TITLE_EXCLUDE.search(title):
        raise Unsuitable("possible shunga")
    religious = bool(RELIGIOUS_TITLE.search(title)) or any(
        MET_TAG_RELIGIOUS.search(t.get("term") or "") for t in obj.get("tags") or [])
    return (obj["primaryImage"], title, obj.get("artistDisplayName") or "",
            obj.get("objectDate") or "", religious)


def _english(items):
    """The English text of a list of Linked Art statements, else the first."""
    items = [i for i in items if isinstance(i, dict)]
    eng = [i for i in items if any(l.get("id") == AAT_ENGLISH for l in i.get("language") or [])]
    return ((eng + items)[:1] or [{}])[0].get("content") or ""


def rijks_object(oid):
    """Return (image url, title, artist, date, religious) for a Rijksmuseum work, or raise Unsuitable."""
    ld = {"Accept": "application/ld+json"}
    obj = get_json(f"https://id.rijksmuseum.nl/{oid}", ld, timeout=30)
    # Only images marked public domain (Public Domain Mark or CC0)
    url = None
    for subj in obj.get("subject_of") or []:
        for dig in subj.get("digitally_carried_by") or []:
            texts = [r.get("content") or "" for r in dig.get("referred_to_by") or []]
            if any("creativecommons.org/publicdomain/" in t for t in texts):
                url = next((a["id"] for a in dig.get("access_point") or []
                            if "iiif" in (a.get("id") or "")), None)
            if url:
                break
        if url:
            break
    if not url:
        raise Unsuitable("no public-domain image")
    produced = obj.get("produced_by") or {}
    title = _english([i for i in obj.get("identified_by") or [] if i.get("type") == "Name"])
    artist = _english(produced.get("referred_to_by") or [])
    artist = re.sub(r"\s*\((mentioned on object|signed by artist)\)", "", artist)
    timespan = produced.get("timespan") or {}
    if isinstance(timespan, list):  # made in stages; the first will do
        timespan = timespan[0]
    date = _english(timespan.get("identified_by") or [])
    if RIJKS_TITLE_EXCLUDE.search(title):
        raise Unsuitable("nude by title")
    # The Iconclass subjects are on the separate depicted-image record
    religious = bool(RELIGIOUS_TITLE.search(title))
    shows = (obj.get("shows") or [{}])[0].get("id")
    if shows:
        rec = get_json(shows, ld, timeout=30)
        for t in rec.get("represents_instance_of_type") or []:
            for eq in t.get("equivalent") or []:
                code = eq.get("id") or ""
                if RIJKS_ICONCLASS_EXCLUDE.search(code):
                    raise Unsuitable("excluded subject")
                if RIJKS_ICONCLASS_RELIGIOUS.search(code):
                    religious = True
    # Ask the IIIF server for at most 7680px: plenty for 4K, and spares the
    # Pi from decoding 15000px originals
    url = re.sub(r"/full/(max|full)/", "/full/!7680,7680/", url)
    return url, title, artist, date, religious


def pick(pools, by_size=False):
    """Return a random (pool, id, artist) row.

    First a pool, then, in pools built per artist (the prints), an artist,
    then a work. Each artist gets an equal turn, so the 800 Dürers don't
    crowd out the 19 Canalettos.

    by_size gives pools with under 50 works fewer turns, so a type of art
    that a museum has little of doesn't keep showing the same few works.
    """
    counts = {}
    for r in pools:
        counts[r[0]] = counts.get(r[0], 0) + 1
    names = sorted(counts)
    pool = random.choices(names, [min(counts[n], 50) if by_size else 1 for n in names])[0]
    rows = [r for r in pools if r[0] == pool]
    artists = sorted({r[2] for r in rows if r[2]})
    if artists:
        artist = random.choice(artists)
        rows = [r for r in rows if r[2] == artist]
    return random.choice(rows)


NUDE_TEXT = re.compile(r"\bnudes?\b|naked|naakt", re.I)


def _artist_name(desc):
    """'Paul Gauguin (French, 1848–1903)' -> 'Paul Gauguin'."""
    return re.sub(r"\s*\(.*$", "", desc or "").strip()


def cleveland_object(oid):
    """Return (image url, title, artist, date, religious) for a Cleveland work, or raise Unsuitable."""
    obj = get_json(f"{CLEVELAND_API}{oid}", timeout=30).get("data") or {}
    if obj.get("share_license_status") != "CC0":
        raise Unsuitable("not CC0")
    # The 'print' JPEG is 3400px on its long side; the 'full' TIFFs are up
    # to 500 MB, far more than 4K needs
    url = (((obj.get("images") or {}).get("print") or {}).get("url"))
    if not url:
        raise Unsuitable("no image")
    title = obj.get("title") or ""
    text = " ".join(filter(None, [title, obj.get("description"), obj.get("did_you_know")]))
    if MET_TITLE_EXCLUDE.search(title) or RIJKS_TITLE_EXCLUDE.search(title) or NUDE_TEXT.search(text):
        raise Unsuitable("nude")
    creators = obj.get("creators") or [{}]
    artist = _artist_name(creators[0].get("description"))
    if not artist and obj.get("culture"):
        # Unattributed works: 'China, Qing dynasty' and the like
        artist = obj["culture"][0] if isinstance(obj["culture"], list) else str(obj["culture"])
    return url, title, artist, obj.get("creation_date") or "", bool(RELIGIOUS_TITLE.search(title))


def nga_object(oid):
    """Return (image url, title, artist, date, religious) for a National Gallery of Art work."""
    if oid not in (works := nga_works()):
        raise Unsuitable("no longer in the list")
    image, title, artist, date, _ = works[oid]
    return NGA_IMAGE.format(image), title, artist, date, bool(RELIGIOUS_TITLE.search(title))


def _meta(page, prop):
    m = re.search(r'<meta (?:property|name)="%s" content="([^"]*)"' % re.escape(prop), page)
    return html.unescape(m.group(1)) if m else ""


def vangogh_object(oid):
    """Return (image url, title, artist, date, religious) for a Van Gogh Museum work, or raise Unsuitable."""
    page = http_get(f"{VGM}/en/collection/{oid}", timeout=30).decode("utf-8", "replace")
    # <title> reads 'Vincent van Gogh - The Potato Eaters - Van Gogh Museum'.
    # (og:title comes in two layouts, so it can't be relied on)
    m = re.search(r"<title>([^<]*)</title>", page)
    heading = re.sub(r" - Van Gogh Museum\s*$", "", html.unescape(m.group(1)).strip()) if m else ""
    artist, _, title = heading.partition(" - ")
    image = re.search(r"iiif\.micr\.io/([A-Za-z0-9]+)/", _meta(page, "og:image"))
    if not title or not image:
        raise Unsuitable("page without title or image")
    # og:image:alt reads 'Vincent van Gogh, The Potato Eaters, 1885'
    alt = _meta(page, "og:image:alt")
    date = alt.rsplit(", ", 1)[1] if alt.count(", ") >= 2 else ""
    if MET_TITLE_EXCLUDE.search(title) or RIJKS_TITLE_EXCLUDE.search(title):
        raise Unsuitable("nude")
    return VGM_IMAGE.format(image.group(1)), title, artist, date, bool(RELIGIOUS_TITLE.search(title))


NAME_PREFIXES = {"rijks": "rijks", "posters": "poster", "nga": "nga", "cleveland": "cma",
                 "clevelandmodern": "cma", "vangogh": "vgm"}


def work_name(pool, oid):
    """The name a work's files get, the same as lookup() gives it."""
    return f"{NAME_PREFIXES.get(pool, 'met')}-{oid}"


def thumb_url(url):
    """A small version of a work's image, for the catalogue."""
    url = url.replace("/original/", "/web-large/")                  # the Met
    url = re.sub(r"_print\.(jpe?g)$", r"_web.\1", url)               # Cleveland
    return re.sub(r"/full/!\d+,\d+/", "/full/!480,480/", url)      # the others


def lookup(row):
    """Return a dict describing the work in row, or raise Unsuitable."""
    pool, oid, artist = row
    museum = ""
    if pool == "rijks":
        url, title, artist_name, date, religious = rijks_object(oid)
        name = f"rijks-{oid}"
    elif pool == "posters":
        if oid not in (works := poster_works()):
            raise Unsuitable("no longer in the list")
        url, title, artist_name, date, _, museum = works[oid]
        url, religious, name = url.replace("SIZE", "4096"), False, f"poster-{oid}"
    elif pool == "nga":
        url, title, artist_name, date, religious = nga_object(oid)
        name = f"nga-{oid}"
    elif pool in ("cleveland", "clevelandmodern"):
        url, title, artist_name, date, religious = cleveland_object(oid)
        name = f"cma-{oid}"
    elif pool == "vangogh":
        url, title, artist_name, date, religious = vangogh_object(oid)
        name = f"vgm-{oid}"
    else:
        url, title, artist_name, date, religious = met_object(pool, oid, artist)
        name = f"met-{oid}"
    return {"name": name, "pool": pool, "museum": museum, "url": url, "title": title,
            "artist": artist_name, "date": date, "religious": religious,
            "caption": make_caption(title, artist_name, date)}
