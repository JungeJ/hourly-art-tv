"""Draws the Hourly Art launcher icon: a small framed dusk landscape under a
gallery spotlight. Rendered at 4x and scaled down for smooth edges."""
import math
import random
import sys

from PIL import Image, ImageDraw, ImageFilter

W, H = 512, 423          # Samsung's TV app icon size
S = 4                    # supersampling
w, h = W * S, H * S


def lerp(a, b, t):
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))


def gradient(stops, n):
    """A list of n colours through (position, colour) stops."""
    out = []
    for i in range(n):
        t = i / max(1, n - 1)
        for (p0, c0), (p1, c1) in zip(stops, stops[1:]):
            if p0 <= t <= p1:
                out.append(lerp(c0, c1, (t - p0) / (p1 - p0)))
                break
    return out


# --- Wall: warm charcoal with a soft spotlight from above ---------------------
wall = Image.new("RGB", (w, h), (17, 15, 13))
glow = Image.new("L", (w, h), 0)
ImageDraw.Draw(glow).ellipse((w * 0.05, -h * 0.7, w * 0.95, h * 0.75), fill=255)
glow = glow.filter(ImageFilter.GaussianBlur(w * 0.12))
wall = Image.composite(Image.new("RGB", (w, h), (58, 49, 40)), wall, glow)

# --- Frame geometry ------------------------------------------------------------
fw, fh = round(w * 0.74), round(w * 0.74 / 1.36)
fx, fy = (w - fw) // 2, round(h * 0.48 - fh / 2)
frame_t = round(w * 0.030)          # gilt moulding
mat_t = round(w * 0.036)            # passe-partout
ax0, ay0 = fx + frame_t + mat_t, fy + frame_t + mat_t
ax1, ay1 = fx + fw - frame_t - mat_t, fy + fh - frame_t - mat_t
aw, ah = ax1 - ax0, ay1 - ay0

# Shadow on the wall, cast down by the spotlight
sh = Image.new("L", (w, h), 0)
ImageDraw.Draw(sh).rectangle((fx + 6 * S, fy + 22 * S, fx + fw - 6 * S, fy + fh + 18 * S), fill=200)
sh = sh.filter(ImageFilter.GaussianBlur(18 * S))
wall = Image.composite(Image.new("RGB", (w, h), (5, 4, 3)), wall, sh)

# --- The painting: dusk over hills and still water -----------------------------
art = Image.new("RGB", (aw, ah))
horizon = 0.62
sky = gradient([(0, (28, 36, 64)), (0.45, (92, 74, 104)), (0.78, (205, 128, 96)),
                (1, (238, 184, 112))], round(ah * horizon))
d = ImageDraw.Draw(art)
for y, c in enumerate(sky):
    d.line((0, y, aw, y), fill=c)
hy = len(sky)
# Sun, half set, with a soft halo
sx, sr = aw * 0.60, aw * 0.085
halo = Image.new("L", (aw, ah), 0)
ImageDraw.Draw(halo).ellipse((sx - sr * 3.2, hy - sr * 3.2, sx + sr * 3.2, hy + sr * 3.2), fill=110)
halo = halo.filter(ImageFilter.GaussianBlur(sr * 1.4))
art = Image.composite(Image.new("RGB", (aw, ah), (250, 214, 150)), art, halo)
d = ImageDraw.Draw(art)
d.ellipse((sx - sr, hy - sr, sx + sr, hy + sr), fill=(252, 226, 170))
# Water: the sky mirrored, darker
water = gradient([(0, (150, 100, 92)), (1, (30, 34, 52))], ah - hy)
for i, c in enumerate(water):
    d.line((0, hy + i, aw, hy + i), fill=c)
# Sun's reflection: short broken strokes
rnd = random.Random(4)
for i in range(6):
    y = hy + (i + 0.8) * (ah - hy) / 7
    half = sr * (1.1 - i * 0.14) * rnd.uniform(0.75, 1.0)
    d.line((sx - half, y, sx + half, y), fill=(240, 196, 132), width=round(S * (2.6 - i * 0.3)))


def ridge(x0, x1, peak, colour):
    """A rounded hill between x0 and x1 (fractions of the width)."""
    pts = [(x0 * aw, hy)]
    for i in range(101):
        t = i / 100
        bump = math.sin(t * math.pi) ** 0.8 * (1 + 0.12 * math.sin(t * 9))
        pts.append(((x0 + (x1 - x0) * t) * aw, hy - peak * ah * bump))
    pts.append((x1 * aw, hy))
    # Hills stop at the waterline
    mask = Image.new("L", (aw, ah), 0)
    ImageDraw.Draw(mask).polygon(pts, fill=255)
    ImageDraw.Draw(mask).rectangle((0, hy, aw, ah), fill=0)
    return Image.composite(Image.new("RGB", (aw, ah), colour), art, mask)


art = ridge(-0.08, 0.40, 0.20, (74, 60, 82))
art = ridge(-0.15, 0.24, 0.12, (38, 34, 50))
art = ridge(0.80, 1.25, 0.10, (52, 44, 62))
# Hills mirrored faintly in the water
refl = art.crop((0, hy - round(ah * 0.2), aw, hy)).transpose(Image.FLIP_TOP_BOTTOM)
mask = Image.new("L", refl.size, 0)
mask.paste(Image.linear_gradient("L").resize(refl.size).point(lambda v: 90 - v * 90 // 255))
art.paste(refl, (0, hy), mask)
# Brush texture
noise = Image.effect_noise((aw // 2, ah // 2), 22).resize((aw, ah)).filter(ImageFilter.GaussianBlur(S))
art = Image.blend(art, Image.merge("RGB", [noise] * 3), 0.05)

# --- Mat and gilt frame -------------------------------------------------------
img = wall
d = ImageDraw.Draw(img)
# Gilt: a gradient band, lit from the top-left
gold = Image.new("RGB", (fw, fh))
gd = ImageDraw.Draw(gold)
for i in range(fw + fh):
    t = i / (fw + fh)
    gd.line((i, 0, i - fh, fh), fill=lerp((236, 204, 140), (150, 108, 52), t))
img.paste(gold, (fx, fy))
d.rectangle((fx, fy, fx + fw - 1, fy + fh - 1), outline=(96, 70, 34), width=S)
d.rectangle((fx + frame_t - S, fy + frame_t - S, fx + fw - frame_t + S - 1, fy + fh - frame_t + S - 1),
            fill=(110, 80, 40))
# Mat, with a faint top shadow from the frame
d.rectangle((fx + frame_t, fy + frame_t, fx + fw - frame_t - 1, fy + fh - frame_t - 1),
            fill=(238, 232, 220))
d.rectangle((fx + frame_t, fy + frame_t, fx + fw - frame_t - 1, fy + frame_t + 2 * S), fill=(214, 206, 192))
# Bevel around the opening
bev = round(2.5 * S)
d.rectangle((ax0 - bev, ay0 - bev, ax1 + bev - 1, ay1 + bev - 1), fill=(250, 247, 240))
img.paste(art, (ax0, ay0))
# Thin gilt fillet inside the moulding
d.rectangle((fx + frame_t // 2, fy + frame_t // 2, fx + fw - frame_t // 2 - 1, fy + fh - frame_t // 2 - 1),
            outline=(250, 226, 170), width=max(1, S // 2))

out = img.resize((W, H), Image.LANCZOS)
out.save(sys.argv[1] if len(sys.argv) > 1 else "icon.png", optimize=True)
print("saved", out.size)
