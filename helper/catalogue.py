"""Details and previews for the catalogue, where viewers choose an artwork.

The work lists only hold the museums' own numbers, so a work's title, artist
and preview are looked up when it scrolls into view, then remembered.
"""
import hashlib
import json
import logging
import threading
import time
import urllib.error

import sources

log = logging.getLogger("catalogue")

KEEP_DAYS = 90
# Seconds between requests to one museum; bursts to the Met get an IP blocked
SPACING = {"met": 0.5}
DEFAULT_SPACING = 0.1
# After a museum refuses, leave it alone for this long
PAUSE = 120

_details = {}       # id -> {"t": time, "title": ..., ...} or {"t": time, "skip": True}
_file = None
_write_lock = threading.Lock()
_museums = {}       # museum -> {"lock", "last", "paused_until"}
_museums_lock = threading.Lock()


def load(path):
    """Read the remembered details, leaving out old ones."""
    global _file
    _file = path
    if not path.exists():
        return
    oldest, lines = time.time() - KEEP_DAYS * 86400, 0
    for line in path.read_text(encoding="utf-8").splitlines():
        lines += 1
        try:
            d = json.loads(line)
            if d["t"] > oldest:
                _details[d["id"]] = d
        except (ValueError, KeyError, TypeError):  # a line cut short by a power cut
            continue
    if len(_details) < lines:
        tmp = path.with_suffix(".tmp")
        tmp.write_text("".join(json.dumps(d, ensure_ascii=False) + "\n" for d in _details.values()),
                       encoding="utf-8")
        tmp.replace(path)


def _remember(d):
    with _write_lock:
        _details[d["id"]] = d
        if _file:
            with open(_file, "a", encoding="utf-8") as f:
                f.write(json.dumps(d, ensure_ascii=False) + "\n")


def _museum(pool):
    name = "met" if pool in sources.MET_DEPARTMENTS else pool
    with _museums_lock:
        return name, _museums.setdefault(name, {"lock": threading.Lock(), "last": 0, "paused_until": 0})


def details(row):
    """{id, title, artist, date, museum, thumb, religious} of a work, or {id, skip} if it can't be shown.

    Raises when the museum can't be reached.
    """
    pool, oid, _ = row
    wid = f"{pool}/{oid}"
    if pool in ("nga", "posters"):  # lists that come with the app
        return _describe(wid, sources.lookup(row))
    if wid in _details:
        return _details[wid]
    name, m = _museum(pool)
    if time.time() < m["paused_until"]:
        raise ConnectionError(f"{name} is taking a break")
    with m["lock"]:
        time.sleep(max(0, m["last"] + SPACING.get(name, DEFAULT_SPACING) - time.time()))
        m["last"] = time.time()
    try:
        d = _describe(wid, sources.lookup(row))
    except sources.Unsuitable:
        d = {"id": wid, "skip": True}
    except urllib.error.HTTPError as e:
        if e.code in (403, 429):
            log.warning("%s refused a request (%d); pausing its previews", name, e.code)
            m["paused_until"] = time.time() + PAUSE
        if e.code not in (404, 410):
            raise
        d = {"id": wid, "skip": True}
    _remember({**d, "t": round(time.time())})
    return d


def _describe(wid, info):
    return {"id": wid, "title": info["title"], "artist": info["artist"], "date": info["date"],
            "pool": info["pool"], "museum": info["museum"], "thumb": sources.thumb_url(info["url"]),
            "religious": info["religious"]}


def arrange(rows):
    """The works' ids, mixed but always in the same order, with the museums taking turns."""
    pools = {}
    for pool, oid, _ in rows:
        pools.setdefault(pool, []).append(oid)
    for ids in pools.values():
        ids.sort(key=lambda i: hashlib.md5(i.encode()).digest())
    return take_turns(pools)


def take_turns(pools):
    """The ids of works in {pool: [oid]}, one from each pool in turn."""
    out = []
    for n in range(max(map(len, pools.values()), default=0)):
        out += [f"{pool}/{ids[n]}" for pool, ids in pools.items() if n < len(ids)]
    return out
