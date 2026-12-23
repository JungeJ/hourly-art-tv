"""Make tv/nga.js, the National Gallery of Art's part of the Modern art collection.

The gallery publishes its collection data (CC0) as large tables, too heavy
for a TV, so the works are picked here once: open-access paintings from 1900
on, without nudes, imitations and formal portraits. The types of art are
assigned by hand.

  curl -LO https://raw.githubusercontent.com/NationalGalleryOfArt/opendata/main/data/objects.csv
  curl -LO https://raw.githubusercontent.com/NationalGalleryOfArt/opendata/main/data/published_images.csv
  python tools/make_nga_list.py objects.csv published_images.csv
"""
import csv
import json
import sys
from pathlib import Path

IMITATIONS = "61 62 3200 3204 46539 46628 51144 52168 52177"
NUDES = ("46521 46532 46550 46552 46559 46594 46615 46631 56109 57458 57459 61354 76206 92988 108617 "
         "121097 134485 177903 194944 195149 195201 195531")
# Society portraits and history paintings: from the period, but not modern art
FORMAL = ("1240 33250 34065 41577 41608 42286 42854 43674 43679 45604 52350 55783 67347 69591 69592 72164 "
          "72165 110274 126136 176974 177912 178348 195105 195106 195513 195567 219336")
SKIP = set(" ".join([IMITATIONS, NUDES, FORMAL]).split())

TYPES = {
    "landscapes": "42927 45866 46677 52221 54131 61253 46688 66406 66439 73835 89677 121104 130842 130843 166471 "
                  "166476 166498 166500 176886 176904 177895 195805",
    "sea": "46595 52244 66431 93047 166452",
    "portraits": "30742 30743 34637 37005 42925 43586 45877 46519 46520 46522 46545 46551 46573 46646 46647 46648 "
                 "46649 46650 46651 46678 56662 57491 61351 61352 61353 176558 195727 195829",
    "stilllife": "45867 45986 46553 46616 52200 52223 52243 53123 56101 71556 130841 163527 166434 166491 195635 "
                 "195647",
    "city": "30115 42929 46523 46557 46558 46657 46658 52199 52446 52624 53579 54132 61377 61378 69392 71458 89677 "
            "106394 150903 195433 195490 195580 195681 195850 206651",
    "animals": "39763 46688 61253 62640 121096",
}
types_of = {}
for name, ids in TYPES.items():
    for i in ids.split():
        types_of.setdefault(i, []).append(name)

csv.field_size_limit(10 ** 8)
images = {}
with open(sys.argv[2], encoding="utf-8") as f:
    for row in csv.DictReader(f):
        if row["openaccess"] == "1" and row["viewtype"] == "primary":
            images[row["depictstmsobjectid"]] = row
works = []
with open(sys.argv[1], encoding="utf-8") as f:
    for o in csv.DictReader(f):
        image, year = images.get(o["objectid"]), o["beginyear"]
        if (image and o["classification"] == "Painting" and year.isdigit() and int(year) >= 1900
                and o["objectid"] not in SKIP and max(int(image["width"]), int(image["height"])) >= 2880):
            title = o["title"].replace(" [obverse]", "").replace(" [reverse]", "")
            works.append([o["objectid"], image["iiifurl"].rsplit("/", 1)[-1], title, o["attribution"],
                          o["displaydate"], types_of.get(o["objectid"], [])])
works.sort(key=lambda w: int(w[0]))
missing = set(types_of) - {w[0] for w in works}
assert not missing, missing
out = Path(__file__).resolve().parent.parent / "tv" / "nga.js"
# One array of [id, image, title, artist, date, types]; the helper reads it as
# JSON from the first bracket on, so keep it plain
out.write_text("// Modern paintings in the National Gallery of Art, Washington; made by tools/make_nga_list.py\n"
               "window.NGA_WORKS =\n[\n" + ",\n".join(json.dumps(w, ensure_ascii=False) for w in works) + "\n]\n",
               encoding="utf-8", newline="\n")
print(len(works), "works")
