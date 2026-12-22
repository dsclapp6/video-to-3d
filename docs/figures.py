"""Draw the pictures and the recording under "How it's built" from a finished scene:  .venv/bin/python docs/figures.py

Run make_site.py first. Everything shown is that scene's own data.
"""
import shutil
import sys
from pathlib import Path

import cv2
import numpy as np
import pycolmap

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))
from make_site import ffmpeg, upright
from splat import poses_of, sharpness, split

W, H, BLUE = 800, 500, (255, 140, 26)


def fill(img, w=W, h=H):
    """Scale and crop a picture to w x h"""
    s = max(w / img.shape[1], h / img.shape[0])
    img = cv2.resize(img, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
    y, x = (img.shape[0] - h) // 2, (img.shape[1] - w) // 2
    return img[y:y + h, x:x + w]


def frames(images, names):
    """Nine of the frames that were kept"""
    picks = [fill(cv2.imread(str(images / names[int(i)])), W // 3 - 2, H // 3 - 2) for i in np.linspace(0, len(names) - 1, 9)]
    page = np.full((H, W, 3), 255, np.uint8)
    for i, p in enumerate(picks):
        y, x = i // 3 * (H // 3 + 1), i % 3 * (W // 3 + 1)
        page[y:y + p.shape[0], x:x + p.shape[1]] = p
    return page


def matches(rec, images, most=60):
    """Two frames far apart in time, and the details that were recognized in both"""
    ims = sorted((rec.images[i] for i in rec.reg_image_ids()), key=lambda im: im.name)
    found = lambda im: {p.point3D_id: p.xy for p in im.get_observation_points2D()}
    a = ims[len(ims) // 3]
    b = max((im for im in ims if np.degrees(2 * np.arccos(min(1, abs((im.cam_from_world().rotation * a.cam_from_world().rotation.inverse()).quat[3])))) > 18),
            key=lambda im: len(found(a).keys() & found(im).keys()))
    pages, spots, w = [], [], W // 2 - 2
    for im in (a, b):
        img = cv2.imread(str(images / im.name))
        s = max(w / img.shape[1], H / img.shape[0])
        off = np.array([(img.shape[1] * s - w) / 2, (img.shape[0] * s - H) / 2])
        pages.append(fill(img, w, H))
        spots.append({k: xy * s - off for k, xy in found(im).items()})
    page = np.hstack([pages[0], np.full((H, 4, 3), 255, np.uint8), pages[1]])
    inside = [k for k in spots[0].keys() & spots[1].keys() if all(4 < p[k][0] < w - 4 and 4 < p[k][1] < H - 4 for p in spots)]
    for k in np.random.default_rng(0).permutation(sorted(inside))[:most]:
        p, q = [tuple(int(v) for v in xy) for xy in (spots[0][k], spots[1][k] + [w + 4, 0])]
        cv2.line(page, p, q, BLUE, 1, cv2.LINE_AA)
        for c in (p, q):
            cv2.circle(page, c, 4, BLUE, -1, cv2.LINE_AA)
            cv2.circle(page, c, 4, (255, 255, 255), 1, cv2.LINE_AA)
    return page


def path(rec):
    """The points in space and the path of the camera, seen from behind and above"""
    poses = [rec.images[i].cam_from_world().matrix() for i in sorted(rec.reg_image_ids(), key=lambda i: rec.images[i].name)]
    eyes = np.array([-m[:, :3].T @ m[:, 3] for m in poses])
    up = upright(np.array([m[0, :3] for m in poses]), np.array([-m[1, :3] for m in poses]))
    points = [p for p in rec.points3D.values() if p.track.length() >= 5]
    xyz, color = np.array([p.xyz for p in points]), np.array([p.color for p in points])
    middle = np.median(xyz, 0)
    flat = eyes.mean(0) - middle
    flat -= up * (flat @ up)
    flat /= np.linalg.norm(flat)
    out = flat * .75 + np.cross(up, flat) * .45 + up * .5
    out /= np.linalg.norm(out)
    right = np.cross(-out, up)
    right /= np.linalg.norm(right)
    view = np.stack([right, np.cross(-out, right), -out])
    eye = middle + out * 2.4 * np.linalg.norm(eyes - middle, axis=1).max()
    def flatten(p):
        c = (p - eye) @ view.T
        return np.stack([c[:, 0] / c[:, 2], c[:, 1] / c[:, 2]], 1), c[:, 2]
    (a, depth), (b, _) = flatten(xyz), flatten(eyes)
    low, high = np.minimum(np.percentile(a, 3, 0), b.min(0)), np.maximum(np.percentile(a, 97, 0), b.max(0))
    s = min((W - 60) / (high - low)[0], (H - 60) / (high - low)[1])
    place = lambda p: ((p - (low + high) / 2) * s + [W / 2, H / 2])
    page = np.full((H, W, 3), (20, 19, 17), np.uint8)
    for i in np.argsort(-depth):
        x, y = place(a[i:i + 1])[0]
        if depth[i] > 0 and 0 <= x < W and 0 <= y < H:
            cv2.circle(page, (int(x), int(y)), 1, tuple(int(v) for v in color[i][::-1]), -1, cv2.LINE_AA)
    cv2.polylines(page, [np.int32(place(b))], False, BLUE, 2, cv2.LINE_AA)
    return page


def halves(pair):
    """Left half of the filmed frame, right half of the same view drawn from the scene"""
    img = cv2.imread(str(pair))
    w = img.shape[1] // 2
    page = np.hstack([img[:, :w // 2], img[:, w + w // 2:]])
    page = fill(page)
    cv2.line(page, (W // 2, 0), (W // 2, H), (255, 255, 255), 2)
    return page


def growth(scene, out):
    """The pictures make_site.py took while the scene was trained, as a video that rests on the last one"""
    part = scene / "growth-labeled"
    part.mkdir(exist_ok=True)
    shots = sorted((scene / "growth").glob("*.jpg"))
    for i, shot in enumerate(shots + shots[-1:] * 40):
        page = fill(cv2.imread(str(shot)))
        cv2.rectangle(page, (0, 0), (215, 40), (20, 19, 17), -1)
        cv2.putText(page, f"Step {int(shot.stem):,}", (14, 28), cv2.FONT_HERSHEY_SIMPLEX, .8, (255, 255, 255), 2, cv2.LINE_AA)
        cv2.imwrite(str(part / f"{i:04d}.jpg"), page, [cv2.IMWRITE_JPEG_QUALITY, 98])
    ffmpeg("-framerate", 20, "-i", part / "%04d.jpg", "-vf", "scale=in_range=pc:out_range=tv", "-c:v", "libx264", "-crf", 24, "-preset", "veryslow", "-g", 10,
           "-pix_fmt", "yuv420p", "-movflags", "+faststart", out / "growth.mp4")
    shutil.copy(part / f"{len(shots) // 3:04d}.jpg", out / "growth.jpg")
    shutil.rmtree(part)


if __name__ == "__main__":
    scene, out = HERE / "scenes" / f"site-{sys.argv[1] if len(sys.argv) > 1 else 'trolley'}", HERE / "web/steps"
    rec, images = pycolmap.Reconstruction(scene / "dense/sparse"), scene / "dense/images"
    names = sorted(poses_of(rec))
    test = split(names)[1]
    out.mkdir(exist_ok=True)
    for name, page in {"frames": frames(images, names), "matches": matches(rec, images), "path": path(rec),
                       "halves": halves(scene / "renders" / max(test, key=lambda n: sharpness(cv2.imread(str(images / n)))))}.items():
        cv2.imwrite(str(out / f"{name}.jpg"), page, [cv2.IMWRITE_JPEG_QUALITY, 86])
    growth(scene, out)
