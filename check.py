"""Fast checks, no downloads or GPU: .venv/bin/python check.py"""
import functools, gzip, http.server, json, tempfile, threading, urllib.request
from pathlib import Path

import cv2
import numpy as np
import pycolmap

from make_site import pack, upright
from sparse import angle_to_nearest, spread
import splat
from splat import extract_frames, film_pairs, missing, pick_sharpest, poses_of, psnr, render, sharpness, split, ssim, write_scene, \
    write_training_set

rng = np.random.default_rng(0)
img = cv2.GaussianBlur(rng.random((240, 320, 3)).astype(np.float32), (0, 0), 2)
img = (img - img.min()) / (img.max() - img.min())
photo = (img * 255).astype(np.uint8)

# frame selection: blurred copies lose, one frame per time slot, order kept
blurred = cv2.GaussianBlur(photo, (0, 0), 4)
assert sharpness(photo) > 2 * sharpness(blurred)
assert pick_sharpest([1, 9, 2, 3, 1, 8, 7, 0, 0], 3) == [1, 5, 6]
assert pick_sharpest([5, 6], 10) == [0, 1]
with tempfile.TemporaryDirectory() as d:
    d = Path(d)
    vid = cv2.VideoWriter(str(d / "v.mp4"), cv2.VideoWriter_fourcc(*"mp4v"), 30, (320, 240))
    for i in range(30):
        vid.write(photo if i % 10 == 4 else blurred)
    vid.release()
    assert extract_frames(d / "v.mp4", d / "out", 3, 1000) == ["0:00"] * 3
    assert [p.stem for p in sorted((d / "out").iterdir())] == ["00004", "00014", "00024"]
    # photo folder: the odd-sized one is dropped, big ones are shrunk
    (d / "in").mkdir()
    for i in range(3):
        cv2.imwrite(str(d / f"in/{i}.png"), photo)
    cv2.imwrite(str(d / "in/portrait.png"), photo.transpose(1, 0, 2))
    assert extract_frames(d / "in", d / "out", 99, 160) == ["0.png", "1.png", "2.png"]
    assert cv2.imread(str(d / "out/00000.jpg")).shape == (120, 160, 3)

# the message about footage that could not be placed
assert missing(["0:01", "0:02", "0:03", "0:04", "0:05"], [1, 0, 0, 1, 0]) == ["0:02 to 0:03 (2)", "0:05 (1)"]
assert missing(["0:01", "0:02"], [1, 1]) == []

# frames of one shot: neighbors are compared, and so is the start with the end, each pair once
film = [f"{i:05d}.jpg" for i in range(101)]
pairs = film_pairs(film)
assert len(set(pairs)) == len(pairs) < 101 * 100 / 2 and all(a < b for a, b in pairs)
assert (film[3], film[4]) in pairs and (film[0], film[100]) in pairs and (film[3], film[90]) not in pairs

# split: disjoint, complete, every 8th; sparse picks never touch the held-out set
names = [f"{i:05d}.jpg" for i in range(100)]
tr, te = split(names)
assert not set(tr) & set(te) and set(tr) | set(te) == set(names) and te == names[::8]
for n in (3, 6, 12, 50):
    for offset in (0, 1 / 3, 2 / 3):
        chosen = spread(tr, n, offset)
        assert len(set(chosen)) == n and not set(chosen) & set(te)

# metrics against values worked out by hand
assert psnr(img, img) == float("inf") and abs(ssim(img, img) - 1) < 1e-9
assert abs(psnr(np.zeros((32, 32, 3)), np.full((32, 32, 3), 0.1)) - 20) < 1e-9
a, b = np.full((32, 32, 3), 0.2), np.full((32, 32, 3), 0.6)   # flat images: only the brightness term is left
assert abs(ssim(a, b) - (2 * 0.2 * 0.6 + 1e-4) / (0.2**2 + 0.6**2 + 1e-4)) < 1e-9
assert ssim(img, cv2.GaussianBlur(img, (0, 0), 3)) < 0.9
# the same formula worked out the slow way, one 11x11 window at a time
bell = np.exp(-np.arange(-5, 6) ** 2 / (2 * 1.5**2))
window = np.outer(bell, bell) / bell.sum() ** 2
def mean(x):
    return (np.lib.stride_tricks.sliding_window_view(np.pad(x, 5, mode="reflect"), (11, 11)) * window).sum((2, 3))
a = np.float64(img[:40, :40, 0])
b = np.clip(a + rng.normal(0, 0.1, a.shape), 0, 1)
ma, mb = mean(a), mean(b)
slow = (2 * ma * mb + 1e-4) * (2 * (mean(a * b) - ma * mb) + 9e-4) / \
    ((ma**2 + mb**2 + 1e-4) * (mean(a * a) - ma**2 + mean(b * b) - mb**2 + 9e-4))
assert abs(ssim(a, b) - slow.mean()) < 1e-9

# angle between viewing directions
def facing(deg):
    c, s, p = np.cos(np.radians(deg)), np.sin(np.radians(deg)), np.eye(4)
    p[:3, :3] = [[c, 0, s], [0, 1, 0], [-s, 0, c]]
    return p
assert abs(angle_to_nearest(facing(30), [facing(0), facing(50)]) - 20) < 1e-6

# a made-up scene where every camera and point is known
options = pycolmap.SyntheticDatasetOptions()
options.num_frames_per_rig = 10
rec = pycolmap.synthesize_dataset(options)
poses = poses_of(rec)
for im in rec.images.values():   # each point must land where that photo saw it: x right, y up, looking along -z
    seen = im.get_observation_points2D()
    xyz = np.array([[*rec.points3D[p.point3D_id].xyz, 1] for p in seen]) @ np.linalg.inv(poses[im.name]).T
    assert (xyz[:, 2] < 0).all()
    assert np.allclose(im.camera.img_from_cam(xyz[:, :3] * [1, -1, -1]), [p.xy for p in seen], atol=1e-3)

with tempfile.TemporaryDirectory() as d:
    d = Path(d)
    (d / "dense/images").mkdir(parents=True)
    (d / "dense/sparse").mkdir()
    rec.write(d / "dense/sparse")
    for n in poses:
        (d / "dense/images" / n).touch()
    # no photo kept for scoring may reach the training folder, as a picture or as a camera position
    tr, te = split(poses)
    write_training_set(d / "dense", tr, d / "train")
    used = pycolmap.Reconstruction(d / "train/sparse/0")
    assert {used.images[i].name for i in used.reg_image_ids()} == set(tr)
    assert {p.name for p in (d / "train/images").iterdir()} == set(tr)
    # the viewer is told which photos were never trained on
    write_scene(d, {f"{deg}": facing(deg) for deg in (0, 40, 90)}, ["0"], [])
    told = json.loads((d / "scene.json").read_text())
    assert [c["held_out"] for c in told["cameras"]] == [False, True, True]

# msplat trains in its own units: training cameras centered on zero, the farthest at 1 along an axis
class Recorder:
    def render_from_pose(self, pose):
        self.at = pose[:3, 3]
        return pose
recorder, tp, at = Recorder(), [poses[n] for n in tr], {}
for n in poses:
    render(recorder, poses[n], tp)
    at[n] = recorder.at
inside = np.array([at[n] for n in tr])
assert np.allclose(inside.mean(0), 0, atol=1e-6) and abs(np.abs(inside).max() - 1) < 1e-6
assert np.allclose((at[te[0]] - at[tr[0]]) * np.abs(np.array(tp)[:, :3, 3] - np.array(tp)[:, :3, 3].mean(0)).max(),
                   poses[te[0]][:3, 3] - poses[tr[0]][:3, 3], atol=1e-5)

# the page's scene file: every value comes back within one step of its scale (web/view.js unpacks it the same way)
n = 1000
place, size = rng.normal(0, 3, (n, 3)).astype(np.float32), rng.uniform(-11, 3, (n, 3)).astype(np.float32)
turn, color, opacity = rng.normal(size=(n, 4)), rng.random((n, 3)), rng.random(n)
turn /= np.linalg.norm(turn, axis=1, keepdims=True)
data = gzip.decompress(pack(place, size, turn, color, opacity))
blocks = -(-n // 256)
assert np.frombuffer(data, np.uint32, 1)[0] == n and len(data) == 4 + blocks * 24 + n * 16
boxes, cols = np.frombuffer(data, np.float32, blocks * 6, 4).reshape(-1, 6), np.frombuffer(data, np.uint8, offset=4 + blocks * 24).reshape(16, n)
box = boxes[np.arange(n) // 256]
back = box[:, :3] + (cols[:6:2] + 256.0 * cols[1:6:2]).T / 65535 * box[:, 3:]
nearest = np.linalg.norm(place[:, None] - back[None], axis=2)   # packing changes the order
assert nearest.min(1).max() < 1e-3
order = nearest.argmin(0)
assert np.abs(cols[6:9].T / 255 * 16 - 12 - size[order]).max() < .04
assert np.abs(cols[12:15].T / 255 - color[order]).max() < .003 and np.abs(cols[15] / 255 - opacity[order]).max() < .003

# up is found from level frames, even when the camera looks well below the horizon
tilt = np.radians(35)
sides = np.array([[np.cos(a), np.sin(a), 0] for a in np.linspace(0, 1.5, 20)])
tops = np.array([[np.sin(a) * -np.sin(tilt), np.cos(a) * np.sin(tilt), np.cos(tilt)] for a in np.linspace(0, 1.5, 20)])
assert upright(sides, tops)[2] > .999

# Turn upright is saved only as one digit 0-3, only into a scene that exists, and only from this computer
with tempfile.TemporaryDirectory() as t:
    splat.HERE = Path(t)
    (splat.HERE / "scenes/bike").mkdir(parents=True)
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(splat.Handler, directory=t))
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    def put(path, body, host=None):
        req = urllib.request.Request(f"http://127.0.0.1:{srv.server_port}{path}", body, {"Host": host} if host else {},
                                     method="PUT")
        try:
            return urllib.request.urlopen(req).status
        except urllib.error.HTTPError as e:
            return e.code
    assert put("/scenes/bike/turned", b"2") == 204 and (splat.HERE / "scenes/bike/turned").read_text() == "2"
    for path, body, host in [("/scenes/bike/turned", b"7", None), ("/scenes/bike/turned", b"23", None),
                             ("/scenes/../turned", b"1", None), ("/scenes/car/turned", b"1", None),
                             ("/check.py", b"1", None), ("/scenes/bike/turned", b"1", "evil.example")]:
        assert put(path, body, host) == 403, (path, body, host)
    assert (splat.HERE / "scenes/bike/turned").read_text() == "2" and len(list(Path(t).rglob("*"))) == 3
    srv.shutdown()
print("all checks passed")
