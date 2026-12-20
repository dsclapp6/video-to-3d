"""Draw docs/how-it-works.jpg from the garden demo scene (run docs/make_demo.py first)."""
import sys
from pathlib import Path

import cv2
import numpy as np
import pycolmap

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE / "docs"))
from make_demo import look_at, orbit
from splat import poses_of

H, W, GAP, TOP = 420, 620, 20, 44

dense = HERE / "scenes/garden_demo/dense"
rec = pycolmap.Reconstruction(dense / "sparse")
poses = poses_of(rec)
assert len(poses) == 185, "the README says 185 photos"

names = list(poses)
tiles = [cv2.resize(cv2.imread(str(dense / "images" / names[int(i)])), ((W - 8) // 3, (H - 8) // 3), interpolation=cv2.INTER_AREA)
         for i in np.linspace(0, len(names) - 1, 9)]
photos = np.full((H, W, 3), 255, np.uint8)
for k, t in enumerate(tiles):
    y, x = (k // 3) * (t.shape[0] + 4), (k % 3) * (t.shape[1] + 4)
    photos[y:y + t.shape[0], x:x + t.shape[1]] = t

# the points and cameras that step 2 found, seen from higher up than any photo
lap = orbit(poses, 8)
centre = np.mean([p[:3, 3] for p in lap], 0)
up = np.mean([p[:3, 1] for p in poses.values()], 0)
up /= np.linalg.norm(up)
reach = np.linalg.norm(lap[0][:3, 3] - centre)
view = np.linalg.inv(look_at(lap[0][:3, 3] + (lap[0][:3, 3] - centre) * 1.1 + up * reach * 2.2, centre - up * reach * 0.3, up))


def project(points):
    q = (view @ np.c_[points, np.ones(len(points))].T)[:3].T
    z = -q[:, 2]
    return np.c_[W / 2 + 520 * q[:, 0] / z, H / 2 - 520 * q[:, 1] / z], z


cloud = np.full((H, W, 3), 255, np.uint8)
pts = [p for p in rec.points3D.values() if p.track.length() >= 4]
xy, z = project(np.array([p.xyz for p in pts]))
for i in np.argsort(-z):
    if z[i] > 0:
        cv2.circle(cloud, tuple(int(v) for v in xy[i]), 1, tuple(int(c) for c in pts[i].color[::-1]), -1)
for x, y in project(np.array([p[:3, 3] for p in poses.values()]))[0]:
    cv2.circle(cloud, (int(x), int(y)), 4, (218, 105, 9), -1, cv2.LINE_AA)

still = cv2.imread(str(HERE / "demo/still.jpg"))
s = max(W / still.shape[1], H / still.shape[0])
still = cv2.resize(still, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
y, x = (still.shape[0] - H) // 2, (still.shape[1] - W) // 2
panels = [("1  Sharp pictures", photos), ("2  Where each was taken", cloud), ("3  The finished scene", still[y:y + H, x:x + W])]
sheet = np.full((H + TOP, 3 * W + 2 * GAP, 3), 255, np.uint8)
for k, (title, panel) in enumerate(panels):
    sheet[TOP:, k * (W + GAP):k * (W + GAP) + W] = panel
    cv2.putText(sheet, title, (k * (W + GAP), 29), cv2.FONT_HERSHEY_SIMPLEX, 0.85, (40, 35, 31), 2, cv2.LINE_AA)
cv2.imwrite(str(HERE / "docs/how-it-works.jpg"), sheet, [cv2.IMWRITE_JPEG_QUALITY, 90])
