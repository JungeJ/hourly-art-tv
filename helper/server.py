"""hourly-art helper: prepares a 4K artwork each hour and serves it to the TV.

Endpoints
  GET  /api/current   the artwork to show now, as JSON
  POST /api/next      switch to the next artwork straight away
  GET  /api/settings  change interval, surround style and collection
  POST /api/settings  update them (JSON body; changes apply from the next work)
  GET  /api/status    pools, cache and worker state, for troubleshooting
  GET  /media/<file>  4K clips (.mp4) and frames (.jpg), with Range support
  GET  /              the TV app itself, as a browser preview of what the TV shows
"""
import datetime as dt
import json
import logging
import os
import random
import re
import shutil
import tempfile
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import frames
import sources

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
log = logging.getLogger("helper")

DATA = Path(os.environ.get("DATA_DIR", "/data"))
MEDIA = DATA / "media"
POOLS = DATA / "pools.tsv"
POOLS_FAILED = DATA / "pools.failed"
EXTRAS_TRIED = DATA / "pools.extras-tried"
SUBJECT_LISTS = DATA / "subjects.json"
STATE = DATA / "state.json"
PORT = int(os.environ.get("PORT", 8080))
# Keep a week of hourly works for offline use (roughly 1-2 GB at 4K)
KEEP = int(os.environ.get("KEEP", 168))
SETTINGS = DATA / "settings.json"
INTERVALS = (15, 30, 60, 120, 180, 360)
SURROUNDS = ("blur", "mat", "solid")
# Which of the helper's pools each collection choice draws from
COLLECTIONS = {
    "all": tuple(p for p in sources.POOLS if p != "clevelandmodern"),  # already in cleveland
    "paintings": ("paintings", "rijks", "cleveland", "vangogh", "nga"),
    "modern": ("nga", "clevelandmodern"),
    "posters": ("posters",),
    "met-paintings": ("paintings",),
    "rijks": ("rijks",),
    "cleveland": ("cleveland",),
    "vangogh": ("vangogh",),
    "prints": ("japanese", "european"),
    "japanese": ("japanese",),
    "european": ("european",),
}
# Defaults; changes made on the TV are kept in settings.json and win
DEFAULT_SETTINGS = {
    # Minutes between changes; 60 changes on the hour, like the original
    "interval_minutes": int(os.environ.get("INTERVAL_MINUTES", 60)),
    # What fills the space around a work that isn't 16:9
    "surround": os.environ.get("SURROUND", "blur"),
    # Which works to choose from (see COLLECTIONS)
    "collection": os.environ.get("COLLECTION", "all"),
    # show or hide religious scenes (Bible stories, saints, the Virgin...)
    "religious": os.environ.get("RELIGIOUS", "show"),
    # Type of art: all, landscapes, sea... (see sources.SUBJECTS)
    "subject": os.environ.get("SUBJECT", "all"),
}
settings = dict(DEFAULT_SETTINGS)
# The TV app's files, served at / so a browser can preview what the TV shows
STATIC = Path(os.environ.get("STATIC_DIR", Path(__file__).resolve().parent.parent / "tv"))
STATIC_TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
                ".css": "text/css; charset=utf-8", ".png": "image/png", ".ttf": "font/ttf"}

lock = threading.Lock()
wake = threading.Event()  # nudges the worker to prepare the next work
state = {"current": None, "next": None, "changed_at": None}
# notice: something the viewer should know, shown in the TV's settings
worker_status = {"activity": "starting", "last_error": None, "notice": None}
# Works per pool and type of art: {"rijks/landscapes": {"built": time, "ids": set}}
subject_lists = {}


# --- State and cache ----------------------------------------------------------

def save_state():
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state), encoding="utf-8")
    tmp.replace(STATE)


def load_settings():
    if SETTINGS.exists():
        try:
            update_settings(json.loads(SETTINGS.read_text(encoding="utf-8")), save=False)
        except ValueError as e:
            log.warning("ignoring settings file: %s", e)


def update_settings(new, save=True):
    """Validate and apply a dict of settings; raises ValueError on bad input."""
    clean = {}
    if "interval_minutes" in new:
        v = int(new["interval_minutes"])
        if v not in INTERVALS:
            raise ValueError(f"interval_minutes must be one of {INTERVALS}")
        clean["interval_minutes"] = v
    if "surround" in new:
        if new["surround"] not in SURROUNDS:
            raise ValueError(f"surround must be one of {SURROUNDS}")
        clean["surround"] = new["surround"]
    if "collection" in new:
        if new["collection"] not in COLLECTIONS:
            raise ValueError(f"collection must be one of {tuple(COLLECTIONS)}")
        clean["collection"] = new["collection"]
    if "religious" in new:
        if new["religious"] not in ("show", "hide"):
            raise ValueError("religious must be show or hide")
        clean["religious"] = new["religious"]
    if "subject" in new:
        if new["subject"] not in sources.SUBJECTS:
            raise ValueError(f"subject must be one of {sources.SUBJECTS}")
        clean["subject"] = new["subject"]
    affects_next = any(clean.get(k, settings[k]) != settings[k]
                       for k in ("surround", "collection", "religious", "subject"))
    settings.update(clean)
    if save:
        SETTINGS.write_text(json.dumps(settings), encoding="utf-8")
        log.info("settings changed: %s", clean)
    if affects_next:
        worker_status["notice"] = None
        # The prepared next work no longer fits the settings; prepare it again
        with lock:
            if state.get("next"):
                stale, state["next"] = state["next"], None
                for ext in (".json", ".jpg", ".mp4"):
                    (MEDIA / f"{stale}{ext}").unlink(missing_ok=True)
                save_state()
        wake.set()
    return settings


def load_state():
    if STATE.exists():
        try:
            state.update(json.loads(STATE.read_text(encoding="utf-8")))
        except ValueError:
            log.warning("ignoring unreadable state file")
    for key in ("current", "next"):
        if state.get(key) and not entry_ready(state[key]):
            state[key] = None
    # A prepared next work that no longer fits the settings is prepared again
    if state.get("next") and not fits_settings(state["next"]):
        state["next"] = None


def fits_settings(name):
    """Whether a prepared work matches the current settings for what to show and how."""
    meta = entry(name)
    return (meta.get("surround", settings["surround"]) == settings["surround"]
            and meta.get("pool") in COLLECTIONS[settings["collection"]]
            and not (settings["religious"] == "hide" and meta.get("religious"))
            and (settings["subject"] == "all" or name.split("-", 1)[1] in
                 subject_lists.get(f"{meta.get('pool')}/{settings['subject']}", {}).get("ids", ())))


def entry_ready(name):
    return all((MEDIA / f"{name}{ext}").exists() for ext in (".json", ".jpg", ".mp4"))


def entry(name):
    meta = json.loads((MEDIA / f"{name}.json").read_text(encoding="utf-8"))
    return {**meta, "video": f"/media/{name}.mp4", "image": f"/media/{name}.jpg"}


def cached_names():
    """Ready works, newest first."""
    metas = sorted(MEDIA.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    return [p.stem for p in metas if entry_ready(p.stem)]


def prune_cache():
    keep = set(cached_names()[:KEEP]) | {state.get("current"), state.get("next")}
    for p in MEDIA.iterdir():
        stem = p.name.split(".")[0]
        if stem not in keep and p.suffix in (".json", ".jpg", ".mp4"):
            p.unlink(missing_ok=True)


# --- Pools ------------------------------------------------------------------

def read_pools():
    if not POOLS.exists():
        return []
    rows = [tuple((line.split("\t") + ["", "", ""])[:3]) for line in POOLS.read_text(encoding="utf-8").splitlines() if line]
    return rows


def age_days(path):
    return (time.time() - path.stat().st_mtime) / 86400 if path.exists() else float("inf")


def write_pools(rows):
    tmp = POOLS.with_suffix(".tmp")
    tmp.write_text("".join("\t".join(r) + "\n" for r in rows), encoding="utf-8")
    tmp.replace(POOLS)


def refresh_pools():
    """Rebuild the work list weekly; after a failed build wait a day."""
    rows = read_pools()
    present = {r[0] for r in rows}
    complete = present >= set(sources.REQUIRED_POOLS)
    if rows and complete and age_days(POOLS) < 7:
        # Extra pools missing (new in this version, or their site was down
        # at the last build): fetch just those, new ones straight away and
        # others at most once a day
        missing = [p for p in sources.EXTRA_BUILDERS if p not in present]
        tried = EXTRAS_TRIED.read_text().split() if EXTRAS_TRIED.exists() else []
        if missing and (age_days(EXTRAS_TRIED) >= 1 or set(missing) - set(tried)):
            EXTRAS_TRIED.write_text("\n".join(missing))
            worker_status["activity"] = "adding collections to the work list"
            extra = sources.build_extras(missing)
            if extra:
                rows = rows + extra
                write_pools(rows)
                log.info("work list extended: %s",
                         {p: sum(1 for r in extra if r[0] == p) for p in missing})
        return rows
    if age_days(POOLS_FAILED) < 1:
        return rows
    worker_status["activity"] = "building the work list (takes a few minutes)"
    try:
        new = sources.build_pools()
    except Exception as e:  # network trouble, rate limiting, API changes
        log.warning("building pools failed: %s", e)
        POOLS_FAILED.touch()
        return rows
    write_pools(new)
    POOLS_FAILED.unlink(missing_ok=True)
    EXTRAS_TRIED.unlink(missing_ok=True)
    counts = {p: sum(1 for r in new if r[0] == p) for p in sources.POOLS}
    log.info("work list built: %s", counts)
    return new


def load_subjects():
    if SUBJECT_LISTS.exists():
        try:
            for key, v in json.loads(SUBJECT_LISTS.read_text(encoding="utf-8")).items():
                subject_lists[key] = {"built": v["built"], "ids": set(v["ids"])}
        except (ValueError, KeyError, TypeError, AttributeError):
            log.warning("ignoring unreadable subject lists")


def subject_works(rows, pool, subject):
    """The IDs in a pool that show a subject; built when first needed, then weekly."""
    key = f"{pool}/{subject}"
    have = subject_lists.get(key)
    if have and time.time() - have["built"] < 7 * 86400:
        return have["ids"]
    in_pool = {r[1] for r in rows if r[0] == pool}
    if not in_pool:
        return set()
    worker_status["activity"] = f"finding {subject} ({pool})"
    try:
        ids = sources.subject_ids(pool, subject) & in_pool
        if subject != "portraits":
            # A portrait with a dog or some flowers in it is still a portrait
            ids -= subject_works(rows, pool, "portraits")
    except Exception as e:  # an old list beats none while a museum is unreachable
        log.warning("finding %s in %s failed: %s", subject, pool, e)
        worker_status["last_error"] = str(e)
        if have:
            return have["ids"]
        raise
    log.info("found %d %s in %s", len(ids), subject, pool)
    subject_lists[key] = {"built": time.time(), "ids": ids}
    tmp = SUBJECT_LISTS.with_suffix(".tmp")
    tmp.write_text(json.dumps({k: {"built": v["built"], "ids": sorted(v["ids"])}
                               for k, v in subject_lists.items()}), encoding="utf-8")
    tmp.replace(SUBJECT_LISTS)
    return ids


def of_subject(rows, subject):
    """The rows that show a subject, and whether every museum could be asked."""
    keep, complete = [], True
    for pool in sorted({r[0] for r in rows}):
        try:
            ids = subject_works(rows, pool, subject)
        except Exception:  # logged above; the other museums still work
            complete = False
            continue
        keep += [r for r in rows if r[0] == pool and r[1] in ids]
    return keep, complete


# --- Preparing a work -------------------------------------------------------

def prepare_one(rows):
    """Fetch, check, compose and encode one random work; return its name."""
    row = sources.pick(rows, by_size=settings["subject"] != "all")
    info = sources.lookup(row)
    if settings["religious"] == "hide" and info["religious"]:
        raise sources.Unsuitable(f"religious subject: {info['title'][:60]}")
    name = info["name"]
    if entry_ready(name) or name in (state.get("current"), state.get("next")):
        raise sources.Unsuitable("already cached")
    surround = settings["surround"]
    with tempfile.TemporaryDirectory(dir=DATA) as tmp:
        src = os.path.join(tmp, "src")
        sources.download(info["url"], src)
        png = os.path.join(tmp, "frame.png")
        jpg_tmp = os.path.join(tmp, "frame.jpg")
        layout = frames.compose(src, jpg_tmp, png, surround=surround,
                                allow_portrait=info["pool"] in sources.PORTRAIT_POOLS)
        os.remove(src)
        worker_status["activity"] = f"encoding 4K clip of {info['caption']}"
        started = time.time()
        mp4_tmp = os.path.join(tmp, "frame.mp4")
        profile = frames.encode(png, mp4_tmp)
        log.info("encoded %s (%s) in %.0fs", name, profile, time.time() - started)
        shutil.move(jpg_tmp, MEDIA / f"{name}.jpg")
        shutil.move(mp4_tmp, MEDIA / f"{name}.mp4")
    meta = {
        "name": name, "pool": info["pool"], "museum": info.get("museum", ""), "caption": info["caption"],
        "title": info["title"], "artist": info["artist"] or "unknown", "date": info["date"],
        "credit": info["caption"].split(" — ", 1)[1] if " — " in info["caption"] else "",
        "source_url": info["url"], "hevc_profile": profile, "surround": surround,
        "religious": info["religious"], **layout,
    }
    # Written last: a work counts as ready once its JSON exists
    (MEDIA / f"{name}.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    return name


def prepare():
    """Try up to 20 random works; return a ready work's name or None."""
    rows = refresh_pools()
    if not rows:
        worker_status["last_error"] = "no work list available (museum APIs unreachable?)"
        return None
    wanted = COLLECTIONS[settings["collection"]]
    rows = [r for r in rows if r[0] in wanted] or rows
    subject = settings["subject"]
    if subject != "all":
        rows, complete = of_subject(rows, subject)
        if not rows:
            if complete and subject == settings["subject"]:
                worker_status["notice"] = "This collection has no works of this type"
            return None
        # With few works to choose from, don't waste tries on ones already here;
        # once all of them are, the cached ones simply take turns
        have = {n.split("-", 1)[1] for n in cached_names()}
        rows = [r for r in rows if r[1] not in have]
        if not rows:
            return None
    for attempt in range(20):
        if attempt:
            time.sleep(1)
        worker_status["activity"] = f"looking for an artwork (try {attempt + 1})"
        try:
            name = prepare_one(rows)
            worker_status["last_error"] = None
            return name
        except (sources.Unsuitable, frames.Rejected) as e:
            log.info("skipped %s", e)
        except Exception as e:  # network errors, broken images
            log.warning("fetch failed: %s", e, exc_info=True)
            worker_status["last_error"] = str(e)
    return None


def fallback(exclude):
    """A random cached work other than the one on screen."""
    names = [n for n in cached_names() if n != exclude]
    # Prefer cached works from the chosen collection
    matching = [n for n in names if fits_settings(n)]
    names = matching or names
    return random.choice(names) if names else None


def advance():
    """Show the prepared next work (or a cached one); returns the new name."""
    with lock:
        new = state.get("next") if state.get("next") and entry_ready(state["next"]) else None
        if not new:
            new = fallback(state.get("current"))
            if new:
                log.info("no fresh artwork ready; using cached %s", new)
        if new:
            state["current"] = new
            state["changed_at"] = time.time()
            state["next"] = None
            save_state()
            log.info("now showing: %s", entry(new)["caption"])
    wake.set()
    return new


def next_change(now=None):
    """Epoch seconds of the next change, aligned to the clock (e.g. on the hour)."""
    now = now or time.time()
    step = settings["interval_minutes"] * 60
    local = dt.datetime.fromtimestamp(now).astimezone()
    midnight = local.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
    return midnight + ((now - midnight) // step + 1) * step


def worker():
    """Keep a next work prepared, so the change itself is instant."""
    while True:
        wake.clear()
        if not state.get("next"):
            name = prepare()
            if name and state.get("current") and not fits_settings(name):
                # The settings changed while this one was prepared
                log.info("discarding %s: prepared for old settings", name)
                for ext in (".json", ".jpg", ".mp4"):
                    (MEDIA / f"{name}{ext}").unlink(missing_ok=True)
                continue
            with lock:
                if name:
                    state["next"] = name
                    if not state.get("current"):
                        state["current"], state["next"] = name, None
                        state["changed_at"] = time.time()
                    save_state()
                prune_cache()
            if not name or not state.get("next"):
                # Either it failed (retry in 10 minutes) or it became the
                # first current work (prepare a next one right away)
                if not name:
                    worker_status["activity"] = "waiting to retry"
                    wake.wait(600)
                continue
        worker_status["activity"] = "idle; next artwork ready"
        wake.wait(3600)


def scheduler():
    while True:
        target = next_change()
        # Re-read the target as we wait: the interval may change meanwhile
        while (left := target - time.time()) > 0:
            time.sleep(min(left, 15))
            target = min(target, next_change())
        advance()


# --- HTTP -------------------------------------------------------------------

class Handler(BaseHTTPRequestHandler):
    server_version = "hourly-art-helper/1.0"

    def log_message(self, fmt, *args):
        if not self.path.startswith("/api/current"):
            log.debug("%s %s", self.address_string(), fmt % args)

    def cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

    def send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.cors()
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.cors()
        self.end_headers()

    def current_payload(self):
        name = state.get("current")
        if not name or not entry_ready(name):
            return None
        return {**entry(name), "changed_at": state.get("changed_at"),
                "next_change": next_change(), "server_time": time.time(),
                "notice": worker_status["notice"]}

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/current":
            payload = self.current_payload()
            if payload:
                return self.send_json(payload)
            return self.send_json({"error": "no artwork ready yet", "status": worker_status["activity"]}, 503)
        if path == "/api/status":
            counts = {}
            for r in read_pools():
                counts[r[0]] = counts.get(r[0], 0) + 1
            return self.send_json({
                "current": state.get("current"), "next": state.get("next"),
                "worker": worker_status, "pools": counts,
                "cached": len(cached_names()), "next_change": next_change(),
            })
        if path == "/api/settings":
            return self.send_json({**settings, "intervals": INTERVALS, "surrounds": SURROUNDS,
                                   "collections": list(COLLECTIONS), "subjects": sources.SUBJECTS})
        if path.startswith("/media/"):
            return self.send_media(path[len("/media/"):])
        static = STATIC / ("index.html" if path == "/" else path.lstrip("/"))
        if re.fullmatch(r"/(fonts/)?[\w.-]*", path) and static.suffix in STATIC_TYPES and static.is_file():
            body = static.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", STATIC_TYPES[static.suffix])
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-cache")
            self.cors()
            self.end_headers()
            return self.wfile.write(body)
        self.send_error(404)

    def do_POST(self):
        if self.path.split("?", 1)[0] == "/api/next":
            advance()
            payload = self.current_payload()
            return self.send_json(payload or {"error": "nothing cached yet"}, 200 if payload else 503)
        if self.path.split("?", 1)[0] == "/api/settings":
            try:
                length = int(self.headers.get("Content-Length") or 0)
                if length > 10000:
                    raise ValueError("body too large")
                new = json.loads(self.rfile.read(length) or b"{}")
                if not isinstance(new, dict):
                    raise ValueError("expected a JSON object")
                return self.send_json(update_settings(new))
            except (ValueError, TypeError) as e:
                return self.send_json({"error": str(e)}, 400)
        self.send_error(404)

    def send_media(self, name):
        if not re.fullmatch(r"[\w-]+\.(mp4|jpg)", name):
            return self.send_error(404)
        path = MEDIA / name
        if not path.exists():
            return self.send_error(404)
        size = path.stat().st_size
        ctype = "video/mp4" if name.endswith(".mp4") else "image/jpeg"
        start, end = 0, size - 1
        rng = self.headers.get("Range")
        m = re.fullmatch(r"bytes=(\d*)-(\d*)", rng or "")
        if m and (m.group(1) or m.group(2)):
            if m.group(1):
                start = int(m.group(1))
                end = min(int(m.group(2)), size - 1) if m.group(2) else size - 1
            else:  # suffix range: the last N bytes
                start = max(0, size - int(m.group(2)))
            if start > end:
                self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                self.send_header("Content-Range", f"bytes */{size}")
                return self.end_headers()
            self.send_response(206)
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        else:
            self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        # Names are unique per work, so the TV may cache them for good
        self.send_header("Cache-Control", "public, max-age=604800, immutable")
        self.cors()
        self.end_headers()
        if self.command == "HEAD":
            return
        with open(path, "rb") as f:
            f.seek(start)
            left = end - start + 1
            try:
                while left > 0 and (chunk := f.read(min(1 << 20, left))):
                    self.wfile.write(chunk)
                    left -= len(chunk)
            except (BrokenPipeError, ConnectionResetError):
                pass

    do_HEAD = do_GET


def main():
    MEDIA.mkdir(parents=True, exist_ok=True)
    load_settings()
    load_subjects()
    load_state()
    if not state.get("current"):
        # Fresh start, or the shown work was pruned: show a cached one if any
        state["current"] = fallback(None)
    threading.Thread(target=worker, daemon=True, name="worker").start()
    threading.Thread(target=scheduler, daemon=True, name="scheduler").start()
    log.info("listening on port %d; changing every %d minutes, %s surround, collection %s, "
             "religious scenes %s, type of art %s", PORT, settings["interval_minutes"], settings["surround"],
             settings["collection"], settings["religious"], settings["subject"])
    ThreadingHTTPServer(("", PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
