"""Turn a downloaded artwork into a 4K frame and a short 4K HEVC clip.

The analysis (calibration-strip trim, saturation check, median edge colour)
is ported from the Pillow code in ErwinJunge/hourly-art. Instead of handing
the result to a wallpaper, it is drawn onto a 3840x2160 canvas here, then
encoded as a short HEVC video: a Samsung TV draws web-app graphics at
1920x1080, but plays video at full 4K.

Works that aren't 16:9 are never cropped. The space around them is filled
in one of three styles:
  blur   the work floats, with a soft shadow, on a darkened, heavily
         blurred enlargement of itself
  mat    a gallery passe-partout in a tone taken from the work's paper or
         edges, with a thin bevelled cut around the opening
  solid  flat bars in the median colour of the work's edges
"""
import logging
import os
import subprocess

from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFilter, ImageStat

log = logging.getLogger("frames")
Image.MAX_IMAGE_PIXELS = None  # museum scans are routinely >100 megapixels

SCREEN_W = int(os.environ.get("SCREEN_WIDTH", 3840))
SCREEN_H = int(os.environ.get("SCREEN_HEIGHT", 2160))
# Works narrower than this are skipped; 2880 means at most a 1.33x upscale
# on a 4K screen
MIN_WIDTH = int(os.environ.get("MIN_WIDTH", 2880))
# Crop to fill when that loses less than this share of the work. 0 (the
# default) never crops: every work is shown whole, on bars where needed
CROP_THRESHOLD = float(os.environ.get("CROP_THRESHOLD", 0))
MIN_SATURATION = 12  # below this it's a black-and-white archival photo
# A work within this share of 16:9 just fills the screen (slivers of
# surround would look like a mistake)
NEAR_FULL = 0.02


class Rejected(Exception):
    pass


def _is_grey_scale(g):
    """A row through a grey-scale strip: dark to light in many flat steps."""
    if min(g) > 70 or max(g) < 170:
        return False
    edges = [i for i in range(len(g) - 2) if abs(g[i + 2] - g[i]) > 6]
    steps = sum(1 for k, i in enumerate(edges) if k == 0 or i - edges[k - 1] > 2)
    flat = sum(1 for i in range(1, len(g)) if abs(g[i] - g[i - 1]) <= 2) / len(g)
    return steps >= 8 and flat > 0.5


def _strip_top(im):
    """Return the y where a grey-scale strip starts in the bottom third, or None."""
    W = 400
    sm = im.resize((W, max(1, round(im.height * W / im.width))))
    H = sm.height
    sat = sm.convert("HSV").getchannel("S").load()
    px = sm.convert("L").load()
    hits = []
    for y in range(H * 2 // 3, H):
        start = 0
        for x in range(W + 1):
            # saturation is meaningless for near-black pixels; count them as grey
            if x == W or (sat[x, y] > 25 and px[x, y] > 60):
                if x - start >= W // 6 and _is_grey_scale([px[i, y] for i in range(start, x)]):
                    hits.append(y)
                    break
                start = x + 1
    # require a band of near-consecutive strip rows at least 1.5% of the height
    if not hits:
        return None
    bands, cur = [], [hits[0]]
    for y in hits[1:]:
        if y - cur[-1] <= 2:
            cur.append(y)
        else:
            bands.append(cur)
            cur = [y]
    bands.append(cur)
    band = max(bands, key=len)
    # cut a few rows above the first detected row, which can lag the strip edge
    return int(max(0, band[0] - 3) * im.height / H) if len(band) >= H * 0.015 else None


def _pixels(im):
    flat = getattr(Image.Image, "get_flattened_data", None) or Image.Image.getdata
    return list(flat(im))


def compose(src, out_jpg, out_png, surround="blur", allow_portrait=False, chosen=False):
    """Check the work in src and draw it on a 4K canvas.

    Writes the frame as a JPEG (for previews and the fallback player) and a
    PNG (lossless input for the encoder). surround is blur, mat or solid
    (see the module docstring). chosen: the viewer picked this work, so
    nothing is rejected. Raises Rejected for portrait
    works (unless allow_portrait), low-resolution scans and black-and-white
    photos. Portrait works always get the mat: hung on a passe-partout they
    look like a framed painting rather than a strip down the middle.
    """
    with Image.open(src) as orig:
        w0, h0 = orig.size
        portrait = w0 < h0
        if portrait and not (allow_portrait or chosen):
            # Portrait works look poor on a 16:9 screen
            raise Rejected(f"portrait ({w0}x{h0})")
        # A portrait work is shown about as tall as the screen
        if not chosen and (h0 if portrait else w0) < (SCREEN_H if portrait else MIN_WIDTH):
            raise Rejected(f"too small ({w0}x{h0})")
        if portrait:
            surround = "mat"
        # Let the JPEG decoder skip detail we'd throw away anyway: it decodes
        # at the smallest scale that still covers the screen
        if orig.format == "JPEG":
            orig.draft("RGB", (SCREEN_W, SCREEN_H))
        im = orig.convert("RGB")

    top = _strip_top(im)
    if top:
        log.info("trimming calibration strip at y=%d of %d", top, im.height)
        im = im.crop((0, 0, im.width, top))
    w, h = im.size

    small = im.resize((200, 200))
    sat = ImageStat.Stat(small.convert("HSV")).mean[1]
    if sat < MIN_SATURATION and not chosen:
        raise Rejected(f"black and white (saturation {sat:.0f})")

    r, R = w / h, SCREEN_W / SCREEN_H
    loss = 1 - min(r, R) / max(r, R)
    # Bars go top/bottom for works wider than the screen, left/right otherwise
    strips = ([(0, 0, 200, 4), (0, 196, 200, 200)] if r > R
              else [(0, 0, 4, 200), (196, 0, 200, 200)])
    px = [p for box in strips for p in _pixels(small.crop(box))]
    color = tuple(sorted(c)[len(c) // 2] for c in zip(*px))

    if loss < CROP_THRESHOLD and CROP_THRESHOLD > 0:
        # Fill the screen, cropping the overflow evenly from both sides
        scale = max(SCREEN_W / w, SCREEN_H / h)
        sw, sh = round(w * scale), round(h * scale)
        im = im.resize((sw, sh), Image.LANCZOS)
        x, y = (sw - SCREEN_W) // 2, (sh - SCREEN_H) // 2
        frame = im.crop((x, y, x + SCREEN_W, y + SCREEN_H))
        fill = "crop"
    else:
        if loss < NEAR_FULL or surround not in SURROUND_STYLES:
            surround = "solid"
        frame = SURROUND_STYLES[surround](im, color)
        fill = surround

    frame.save(out_jpg, quality=92)
    frame.save(out_png, compress_level=1)
    return {"source_size": [w0, h0], "fill": fill, "bar_color": "#%02x%02x%02x" % color,
            "tones": overlay_tones(frame)}


# Where the TV app draws its label and clock, as fractions of the screen
LABEL_AREA = (0.05, 0.77, 0.58, 0.94)
# For label texts that end before 24% or 30% of the width
LABEL_AREA_24 = (0.05, 0.77, 0.24, 0.94)
LABEL_AREA_30 = (0.05, 0.77, 0.30, 0.94)
CLOCK_AREA = (0.72, 0.79, 0.95, 0.94)


def _tone(frame, area):
    """How text should look over this part of the frame.

    light: a light, calm area (a pale mat, paper): dark text, no shade
    dim:   a dark, calm area: white text, barely any shade
    busy:  anything else: white text on a soft shade
    """
    small = frame.resize((384, 216), Image.BILINEAR).convert("L")
    x0, y0, x1, y1 = (round(v * s) for v, s in zip(area, (384, 216, 384, 216)))
    st = ImageStat.Stat(small.crop((x0, y0, x1, y1)))
    mean, std = st.mean[0] / 255, st.stddev[0] / 255
    if mean > 0.62 and std < 0.12:
        return "light"
    if mean < 0.25 and std < 0.1:
        return "dim"
    return "busy"


def overlay_tones(frame):
    return {"label": _tone(frame, LABEL_AREA), "label24": _tone(frame, LABEL_AREA_24),
            "label30": _tone(frame, LABEL_AREA_30), "clock": _tone(frame, CLOCK_AREA)}


FFMPEG = os.environ.get("FFMPEG", "ffmpeg")
# --- Surrounds -----------------------------------------------------------------

def _fit(im, box_w, box_h):
    scale = min(box_w / im.width, box_h / im.height)
    return im.resize((round(im.width * scale), round(im.height * scale)), Image.LANCZOS)


def _mix(a, b, t):
    """Blend colour a towards b by t (0..1)."""
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))


def _luminance(c):
    return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255


def _grain(frame, amount):
    """Add fine noise: hides banding in smooth gradients and gives a mat texture."""
    W, H = frame.size
    noise = Image.effect_noise((W // 2, H // 2), amount).resize((W, H), Image.BICUBIC)
    return ImageChops.add(frame, Image.merge("RGB", [noise] * 3), scale=1, offset=-128)


def _shadow(frame, box, radius, opacity, offset):
    """Darken frame under a soft shadow of rectangle box (at half resolution, for speed)."""
    W, H = frame.size
    x0, y0, x1, y1 = box
    mask = Image.new("L", (W // 2, H // 2), 0)
    ImageDraw.Draw(mask).rectangle(
        [(x0) // 2, (y0 + offset) // 2, (x1) // 2, (y1 + offset) // 2], fill=round(255 * opacity))
    mask = mask.filter(ImageFilter.GaussianBlur(radius / 2)).resize((W, H), Image.BICUBIC)
    return Image.composite(Image.new("RGB", (W, H), (0, 0, 0)), frame, mask)


def surround_solid(im, color):
    """Flat bars in the median colour of the work's edges (the original's look)."""
    art = _fit(im, SCREEN_W, SCREEN_H)
    frame = Image.new("RGB", (SCREEN_W, SCREEN_H), color)
    frame.paste(art, ((SCREEN_W - art.width) // 2, (SCREEN_H - art.height) // 2))
    return frame


def surround_blur(im, color):
    """The work floating on a darkened, blurred enlargement of itself."""
    W, H = SCREEN_W, SCREEN_H
    # Background: the work scaled to cover the screen, blurred at low
    # resolution (cheap, and smoother), then enlarged
    lw, lh = 480, 270
    scale = max(lw / im.width, lh / im.height)
    bg = im.resize((max(lw, round(im.width * scale)), max(lh, round(im.height * scale))), Image.BILINEAR)
    x, y = (bg.width - lw) // 2, (bg.height - lh) // 2
    bg = bg.crop((x, y, x + lw, y + lh)).filter(ImageFilter.GaussianBlur(22))
    bg = ImageEnhance.Color(bg).enhance(0.85)
    # Aim for the same dimmed brightness whatever the work: light prints
    # are toned down, dark oil paintings lifted so their colours still show
    lum = _luminance(ImageStat.Stat(bg).mean)
    bg = ImageEnhance.Brightness(bg).enhance(min(2.5, max(0.3, 0.2 / max(lum, 0.01))))
    bg = bg.resize((W, H), Image.BICUBIC)
    # A gentle vignette draws the eye to the work
    vig = Image.radial_gradient("L").resize((W, H), Image.BICUBIC)
    vig = vig.point(lambda v: 255 - round(v * 0.35))
    bg = ImageChops.multiply(bg, Image.merge("RGB", [vig] * 3))
    bg = _grain(bg, 5)

    m = round(H * 0.05)
    art = _fit(im, W - 2 * m, H - 2 * m)
    x, y = (W - art.width) // 2, (H - art.height) // 2
    frame = _shadow(bg, (x, y, x + art.width, y + art.height), radius=60, opacity=0.6, offset=18)
    frame.paste(art, (x, y))
    return frame


MAT_LIGHT = (240, 235, 226)   # museum off-white
MAT_DARK = (36, 34, 32)       # charcoal, for dark works


def surround_mat(im, color):
    """A gallery passe-partout: a mat toned to the work, with a bevelled opening."""
    W, H = SCREEN_W, SCREEN_H
    # Light works (most prints and drawings) get an off-white mat warmed by
    # their paper; dark works (many oil paintings) get a charcoal one
    mean = tuple(round(v) for v in ImageStat.Stat(im.resize((64, 64))).mean)
    dark = _luminance(mean) < 0.3
    mat = _mix(MAT_DARK if dark else MAT_LIGHT, color, 0.18)
    bevel = _mix(mat, (255, 255, 255), 0.55 if not dark else 0.25)

    m = round(H * 0.075)
    art = _fit(im, W - 2 * m, H - 2 * m)
    # Mats are weighted: a little more mat below than above
    x, y = (W - art.width) // 2, (H - art.height) // 2 - round(H * 0.006)
    frame = _grain(Image.new("RGB", (W, H), mat), 4)
    b = 12  # the bevel's visible width at 4K
    box = (x - b, y - b, x + art.width + b, y + art.height + b)
    # The mat's cut edge casts a faint shadow onto the bevel and work
    frame = _shadow(frame, box, radius=10, opacity=0.25, offset=4)
    ImageDraw.Draw(frame).rectangle([box[0], box[1], box[2] - 1, box[3] - 1], fill=bevel)
    frame = _shadow(frame, (x, y, x + art.width, y + art.height), radius=8, opacity=0.35, offset=3)
    frame.paste(art, (x, y))
    return frame


SURROUND_STYLES = {"blur": surround_blur, "mat": surround_mat, "solid": surround_solid}


ENCODE_FPS = os.environ.get("ENCODE_FPS", "25")
ENCODE_SECONDS = os.environ.get("ENCODE_SECONDS", "2")
ENCODE_CRF = os.environ.get("ENCODE_CRF", "14")
ENCODE_PRESET = os.environ.get("ENCODE_PRESET", "faster")


def encode(png, out_mp4):
    """Encode a still frame as a short 4K HEVC clip the TV's player can hold.

    10-bit (Main10) keeps smooth gradients in skies and shadows free of
    banding; if the ffmpeg build can't do 10-bit it falls back to 8-bit.
    The player pauses on the clip's frame, so the clip only needs to be a
    couple of seconds long; identical frames cost almost nothing.
    """
    tmp = out_mp4 + ".part.mp4"
    for pix_fmt, profile in (("yuv420p10le", "main10"), ("yuv420p", "main")):
        cmd = [
            FFMPEG, "-hide_banner", "-loglevel", "error", "-y",
            "-loop", "1", "-framerate", ENCODE_FPS, "-i", png, "-t", ENCODE_SECONDS,
            "-vf", f"scale=out_color_matrix=bt709:out_range=tv,format={pix_fmt}",
            "-c:v", "libx265", "-preset", ENCODE_PRESET, "-crf", ENCODE_CRF,
            "-profile:v", profile, "-x265-params", "log-level=error:keyint=250:colorprim=bt709:transfer=bt709:colormatrix=bt709:range=limited",
            "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
            "-color_range", "tv", "-tag:v", "hvc1", "-movflags", "+faststart", "-an", tmp,
        ]
        res = subprocess.run(cmd, capture_output=True, text=True)
        if res.returncode == 0:
            os.replace(tmp, out_mp4)
            return profile
        log.warning("ffmpeg %s encode failed: %s", profile, res.stderr.strip()[-500:])
    if os.path.exists(tmp):
        os.remove(tmp)
    raise RuntimeError("ffmpeg could not encode the clip")
