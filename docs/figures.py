"""Draw the pictures in README.md from the garden scenes. Build those first:

    .venv/bin/python docs/make_demo.py
    .venv/bin/python sparse.py data/garden --counts 3 6 12 24 50
"""
import json
import sys
from pathlib import Path

import cv2
import numpy as np
import pycolmap
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE / "docs"))
from make_demo import look_at, orbit
from splat import poses_of

W, H = 860, 560  # one panel, drawn at twice the size it is shown
THEMES = {"light": ((255, 255, 255), (31, 35, 40), (89, 99, 110), (9, 105, 218)),
          "dark": ((13, 17, 23), (240, 246, 252), (145, 152, 161), (88, 166, 255))}  # paper, ink, mute, accent


def font(size, bold=False):
    return ImageFont.truetype("/System/Library/Fonts/HelveticaNeue.ttc", size, index=1 if bold else 0)


def load(path, w=W, h=H):
    """Read a picture and fill w x h with it, cutting off what doesn't fit."""
    img = cv2.cvtColor(cv2.imread(str(path)), cv2.COLOR_BGR2RGB)
    s = max(w / img.shape[1], h / img.shape[0])
    img = cv2.resize(img, None, fx=s, fy=s, interpolation=cv2.INTER_AREA if s < 1 else cv2.INTER_CUBIC)
    y, x = (img.shape[0] - h) // 2, (img.shape[1] - w) // 2
    return img[y:y + h, x:x + w].copy()


def project(points, view, focal):
    q = (view @ np.c_[points, np.ones(len(points))].T)[:3].T
    z = -q[:, 2]
    with np.errstate(divide="ignore", invalid="ignore"):
        return np.c_[W / 2 + focal * q[:, 0] / z, H / 2 - focal * q[:, 1] / z], z


def dots(canvas, xy, z, colors, radius):
    for i in np.argsort(-z):
        if z[i] > 0 and np.abs(xy[i]).max() < 4000:
            cv2.circle(canvas, tuple(int(v) for v in xy[i]), radius, tuple(int(c) for c in colors[i]), -1, cv2.LINE_AA)


def read_splats(path):
    with open(path, "rb") as f:
        fields, count = [], 0
        while (line := f.readline().decode().strip()) != "end_header":
            count = int(line.split()[-1]) if line.startswith("element vertex") else count
            fields += [(line.split()[-1], "<f4")] if line.startswith("property") else []
        return np.memmap(path, fields, "r", f.tell(), count)


def blobs(canvas, splats, view, focal):
    """Draw a sample of the splats as solid ovals, at their real places, shapes and colors."""
    s = np.array(splats[::4])
    s = s[s["opacity"] > 1]
    xy, z = project(np.stack([s["x"], s["y"], s["z"]], 1), view, focal)
    keep = (z > 0.2) & (xy > -50).all(1) & (xy[:, 0] < W + 50) & (xy[:, 1] < H + 50)
    s, xy, z = s[keep], xy[keep], z[keep]
    w, x, y, q = (np.stack([s[f"rot_{i}"] for i in range(4)]) / np.sqrt(sum(s[f"rot_{i}"] ** 2 for i in range(4))))
    R = np.stack([1 - 2 * (y * y + q * q), 2 * (x * y - w * q), 2 * (x * q + w * y),
                  2 * (x * y + w * q), 1 - 2 * (x * x + q * q), 2 * (y * q - w * x),
                  2 * (x * q - w * y), 2 * (y * q + w * x), 1 - 2 * (x * x + y * y)], 1).reshape(-1, 3, 3)
    axes = view[:3, :3] @ (R * np.exp(np.stack([s[f"scale_{i}"] for i in range(3)], 1))[:, None, :])
    flat = axes[:, :2] * (focal / z)[:, None, None] * np.array([1, -1])[None, :, None]
    size, turn = np.linalg.eigh(flat @ flat.transpose(0, 2, 1))
    size = np.sqrt(np.maximum(size, 0.2))
    rgb = np.clip(0.5 + 0.28209 * np.stack([s[f"f_dc_{i}"] for i in range(3)], 1), 0, 1) * 255
    for i in np.argsort(-z):
        a, b = min(size[i, 1], 60) * 1.3, min(size[i, 0], 60) * 1.3
        cv2.ellipse(canvas, (tuple(map(float, xy[i])), (2 * a, 2 * b), float(np.degrees(np.arctan2(turn[i, 1, 1], turn[i, 0, 1])))),
                    tuple(map(int, rgb[i])), -1, cv2.LINE_AA)


def tag(img, text, x, y, right=False):
    """White text on a photo, with a soft shadow so it reads on light ground. x is its left edge, or its right edge."""
    f = font(30, True)
    x = x - ImageDraw.Draw(img).textlength(text, f) if right else x
    shadow = Image.new("L", img.size)
    ImageDraw.Draw(shadow).text((x, y + 23), text, 255, f, anchor="lm", stroke_width=4)
    img.paste((0, 0, 0), mask=shadow.filter(ImageFilter.GaussianBlur(5)).point(lambda v: v * 0.75))
    ImageDraw.Draw(img).text((x, y + 23), text, (255, 255, 255), f, anchor="lm")


scenes = HERE / "scenes"
dense = scenes / "garden_demo/dense"
rec = pycolmap.Reconstruction(dense / "sparse")
poses = poses_of(rec)
assert len(poses) == 185, "the README says 185 photos"
results = {r["views"]: r for r in json.load(open(scenes / "garden/sparse_views/results.json"))["runs"] if r["pick"] == "a"}
assert round(results[161]["psnr"], 1) == 29.3, "the README says 29.3 dB"
points = [p for p in rec.points3D.values() if p.track.length() >= 4]
where, color = np.array([p.xyz for p in points]), np.array([p.color for p in points])
HELD = "00096.jpg"  # one of the photos no model in the test was trained on

# 1: nine of the photos
names = list(poses)
tiles = np.zeros((H, W, 4), np.uint8)
tw, th = (W - 16) // 3, (H - 16) // 3
for k, i in enumerate(np.linspace(0, len(names) - 1, 9)):
    y, x = (k // 3) * (th + 8), (k % 3) * (tw + 8)
    tiles[y:y + th, x:x + tw] = np.dstack([load(dense / "images" / names[int(i)], tw, th), np.full((th, tw), 255, np.uint8)])

# 2: the points and cameras it found, seen from higher up than any photo
lap = orbit(poses, 8)
centre = np.mean([p[:3, 3] for p in lap], 0)
up = np.mean([p[:3, 1] for p in poses.values()], 0)
up /= np.linalg.norm(up)
out = lap[0][:3, 3] - centre
above = np.linalg.inv(look_at(lap[0][:3, 3] + out * 1.1 + up * np.linalg.norm(out) * 2.2, centre - up * np.linalg.norm(out) * 0.3, up))

# 3: the demo's first frame three ways. demo/still.jpg was drawn from this same place
camera = next(iter(rec.cameras.values()))
first, zoom = np.linalg.inv(lap[0]), max(W / camera.width, H / camera.height)
splats = read_splats(scenes / "garden_demo/splat.ply")
oval = np.full((H, W, 3), (40, 46, 34), np.uint8)
blobs(oval, splats, first, camera.focal_length_x * zoom)
finished = load(HERE / "demo/still.jpg")

# 4: half the real photo, half the drawing of it
check = load(scenes / "garden/dense/images" / HELD)
check[:, W // 2:] = load(scenes / "garden/sparse_views/161a/renders" / HELD)[:, W // 2:]

for theme, (paper, ink, mute, accent) in THEMES.items():
    photos = Image.new("RGB", (W, H), paper)
    photos.paste(Image.fromarray(tiles[:, :, :3]), mask=Image.fromarray(tiles[:, :, 3]))

    lift = color if theme == "light" else np.clip(color * 1.35 + 12, 0, 255)  # dark leaves vanish on a dark page
    cloud = np.full((H, W, 3), paper, np.uint8)
    dots(cloud, *project(where, above, 720), lift, 1)
    eyes, depth = project(np.array([p[:3, 3] for p in poses.values()]), above, 720)
    dots(cloud, eyes, depth, [paper] * len(eyes), 8)
    dots(cloud, eyes, depth, [accent] * len(eyes), 6)

    grow = np.full((H, W, 3), paper, np.uint8)
    dots(grow, *project(where, first, camera.focal_length_x * zoom), lift, 1)
    slant = np.arange(W)[None] + (np.arange(H)[:, None] - H / 2) * 0.25
    grow[slant > W * 0.33] = oval[slant > W * 0.33]
    grow[slant > W * 0.66] = finished[slant > W * 0.66]
    for f in (0.33, 0.66):
        grow[np.abs(slant - W * f) < 3] = paper
    grow = Image.fromarray(grow)
    tag(grow, "points", 20, H - 62)
    tag(grow, "blobs", W // 2 - 48, H - 62)
    tag(grow, "scene", W - 20, H - 62, right=True)

    pair = check.copy()
    pair[:, W // 2 - 3:W // 2 + 3] = paper
    pair = Image.fromarray(pair)
    tag(pair, "real photo", 20, H - 62)
    tag(pair, f"drawn, {results[161]['held_out'][HELD]['psnr']:.1f} dB", W - 20, H - 62, right=True)

    panels = list(zip(("Pick sharp frames", "Find the camera", "Grow the scene", "Check it"), (photos, Image.fromarray(cloud), grow, pair)))
    for name, cols, width, gap, head, size in (("", 2, W, 40, 64, 34), ("-phone", 1, 720, 36, 56, 32)):
        h = H * width // W
        rows = 4 // cols
        sheet = Image.new("RGB", (cols * width + (cols - 1) * gap, rows * (h + head) + (rows - 1) * gap), paper)
        d = ImageDraw.Draw(sheet)
        for k, (title, panel) in enumerate(panels):
            x, y = (k % cols) * (width + gap), (k // cols) * (h + head + gap)
            d.text((x, y + size), str(k + 1), accent, font(size, True), anchor="ls")
            d.text((x + size, y + size), title, ink, font(size, True), anchor="ls")
            sheet.paste(panel.resize((width, h), Image.LANCZOS), (x, y + head))
        sheet.save(HERE / f"docs/how-it-works{name}-{theme}.webp", quality=84, method=6)

# the same unseen view, drawn from scenes built with more and more photos
for name, cols, w in (("", 4, 440), ("-phone", 2, 360)):
    h, gap = w * 560 // 860, 8
    sheet = Image.new("RGBA", (cols * w + (cols - 1) * gap, 4 // cols * h + (4 // cols - 1) * gap))
    for k, n in enumerate((3, 6, 12, 24)):
        tile = Image.fromarray(load(scenes / f"garden/sparse_views/{n:03d}a/renders" / HELD, w, h))
        tag(tile, f"{n} photos", 14, h - 56)
        sheet.paste(tile, ((k % cols) * (w + gap), (k // cols) * (h + gap)))
    sheet.save(HERE / f"docs/how-many-photos{name}.webp", quality=84, method=6)
