"""Video or photo folder -> camera poses -> Gaussian splat -> browser viewer.

    ./splat my_room.mov
    ./splat my_photos/ --iters 15000
    ./splat --view my_room          # reopen a finished scene
"""
import argparse, contextlib, ctypes, functools, http.server, json, os, shutil, subprocess, tempfile, time, webbrowser
from collections import Counter
from itertools import groupby
from pathlib import Path
from urllib.parse import quote

import cv2
import msplat
import numpy as np
import pycolmap

HERE = Path(__file__).resolve().parent
PHOTO = {".jpg", ".jpeg", ".png", ".tif", ".tiff", ".webp", ".heic"}
BLURRY = 60  # sharp clips measured 185 to 2500; heavy motion blur pulls an ordinary room to about 70 and a plain one to 25
GL = np.diag([1.0, -1, -1, 1])  # COLMAP cameras look down +z with y down; renderers use -z with y up


# ---------- 1. frames ----------
def sharpness(img):
    """Variance of the Laplacian: blur wipes out fine edges, so a blurred frame scores low."""
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    return cv2.Laplacian(cv2.resize(gray, (640, 640 * gray.shape[0] // gray.shape[1])), cv2.CV_64F).var()


def pick_sharpest(scores, want):
    """Cut the clip into `want` equal time slots and keep the sharpest frame of each: sharp and evenly spread."""
    return [int(s[np.argmax(np.asarray(scores)[s])]) for s in np.array_split(np.arange(len(scores)), want) if len(s)]


def shrink(img, size):
    s = size / max(img.shape[:2])
    return cv2.resize(img, None, fx=s, fy=s, interpolation=cv2.INTER_AREA) if s < 1 else img


def read_video(path):
    """Yields (seconds, frame). OpenCV turns phone clips upright by itself."""
    cap = cv2.VideoCapture(str(path))
    while True:
        ok, frame = cap.read()
        if not ok:
            return
        yield cap.get(cv2.CAP_PROP_POS_MSEC) / 1000, frame


def read_photo(path):
    if path.suffix.lower() != ".heic":
        return cv2.imread(str(path))
    with tempfile.TemporaryDirectory() as d:  # OpenCV can't read iPhone HEIC files, but macOS can
        subprocess.run(["sips", "-s", "format", "jpeg", path, "--out", f"{d}/a.jpg"], capture_output=True)
        return cv2.imread(f"{d}/a.jpg")


def extract_frames(src, out, want, size):
    """Fill `out` with numbered images. Returns what to call each one in messages: a time, or the photo's own name."""
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    if src.is_dir():
        photos = [(p.name, read_photo(p)) for p in sorted(src.iterdir()) if p.suffix.lower() in PHOTO]
        photos = [(name, shrink(im, size)) for name, im in photos if im is not None]
        if not photos:
            raise SystemExit(f"No readable photos in {src}")
        # one shared lens model needs one image size, so the odd ones out are dropped
        common = Counter(im.shape for _, im in photos).most_common(1)[0][0]
        kept = [(name, im) for name, im in photos if im.shape == common]
        if len(kept) < len(photos):
            print(f"Left out {len(photos) - len(kept)} photos whose size or orientation differs from the rest")
        for i, (_, im) in enumerate(kept):
            cv2.imwrite(str(out / f"{i:05d}.jpg"), im, [cv2.IMWRITE_JPEG_QUALITY, 95])
        print(f"Using {len(kept)} photos")
        warn_if_unpromising(len(kept), np.median([sharpness(im) for _, im in kept]))
        return [name for name, _ in kept]
    print("Looking for the sharpest frames...", flush=True)
    scores = [sharpness(f) for _, f in read_video(src)]
    if not scores:
        raise SystemExit(f"Could not read any video from {src}")
    picked, labels = set(pick_sharpest(scores, want)), []
    for i, (sec, f) in enumerate(read_video(src)):
        if i in picked:
            cv2.imwrite(str(out / f"{i:05d}.jpg"), shrink(f, size), [cv2.IMWRITE_JPEG_QUALITY, 95])
            labels.append(f"{int(sec // 60)}:{int(sec % 60):02d}")
    chosen = np.median([scores[i] for i in picked])
    print(f"Kept {len(picked)} of {len(scores)} frames; sharpness {np.median(scores):.0f} before, {chosen:.0f} after")
    warn_if_unpromising(len(picked), chosen)
    return labels


def warn_if_unpromising(count, sharp):
    if count < 20:
        print(f"WARNING: {count} images is very few. Aim for a minute of video, or 60 photos or more.")
    if sharp < BLURRY:
        print("WARNING: these images are blurry, or show mostly plain surfaces. If the result is poor, film again "
              "more slowly with more light.")


# ---------- 2. Structure-from-Motion ----------
def film_pairs(names, near=15, every=5):
    """Pairs of frames worth comparing in one long shot: neighbors, and every few frames all others, to notice a return"""
    n = len(names)
    return [(names[i], names[j]) for i in range(n) for j in range(i + 1, n) if j - i <= near or i % every == j % every == 0]


def run_sfm(frames, work, names=(), in_order=False):
    """Work out where each photo was taken from. Returns the largest model that fits together, or None.
    `in_order` is much faster and is for frames of one continuous shot."""
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True)
    db = work / "colmap.db"
    pycolmap.set_random_seed(0)
    pycolmap.logging.minloglevel = int(pycolmap.logging.ERROR)
    pycolmap.extract_features(db, frames, image_names=list(names), camera_mode=pycolmap.CameraMode.SINGLE)
    if in_order:
        (work / "pairs.txt").write_text("\n".join(map(" ".join, film_pairs(sorted(names or (f.name for f in frames.iterdir()))))))
        pycolmap.match_image_pairs(db, pairing_options=pycolmap.ImportedPairingOptions(match_list_path=work / "pairs.txt"))
    else:
        pycolmap.match_exhaustive(db)
    models = pycolmap.incremental_mapping(db, frames, work)
    return max(models.values(), key=lambda m: m.num_reg_images(), default=None)


def missing(labels, placed):
    """Runs of images that could not be placed, as text: ["0:32 to 0:41 (12)", "1:05 (1)"]"""
    runs = [[labels[i] for i, _ in g] for ok, g in groupby(enumerate(placed), key=lambda x: x[1]) if not ok]
    return [f"{r[0]} to {r[-1]} ({len(r)})" if r[0] != r[-1] else f"{r[0]} ({len(r)})" for r in runs]


def poses_of(rec):
    """{image name: 4x4 camera-to-world, OpenGL axes}"""
    out = {}
    for i in rec.reg_image_ids():
        im = rec.images[i]
        w2c = np.vstack([im.cam_from_world().matrix(), [0, 0, 0, 1]])
        out[im.name] = np.linalg.inv(w2c) @ GL
    return dict(sorted(out.items()))


# ---------- 3. split, train, score ----------
def split(names, every=8):
    """Every `every`-th photo is held out: never trained on, only used for scoring."""
    names = sorted(names)
    test = names[::every]
    return [n for n in names if n not in test], test


def write_training_set(dense, names, out):
    """Copy only `names` into `out`, with the 3D points that at least two of those photos saw."""
    shutil.rmtree(out, ignore_errors=True)
    (out / "images").mkdir(parents=True)
    (out / "sparse/0").mkdir(parents=True)
    rec = pycolmap.Reconstruction(dense / "sparse")
    for i in list(rec.reg_image_ids()):
        if rec.images[i].name not in names:
            rec.deregister_frame(rec.images[i].frame_id)
    assert {rec.images[i].name for i in rec.reg_image_ids()} == set(names), "a photo kept for scoring is in the training set"
    for n in names:
        shutil.copy(dense / "images" / n, out / "images" / n)
    rec.write(out / "sparse/0")
    return rec.num_points3D()


@contextlib.contextmanager
def quiet():
    """Hide what msplat's compiled code prints. Yields a stream that still reaches the terminal."""
    flush = ctypes.CDLL(None).fflush
    with os.fdopen(os.dup(1), "w") as screen, open(os.devnull, "w") as nowhere:
        flush(None)
        os.dup2(nowhere.fileno(), 1)
        try:
            yield screen
        finally:
            flush(None)
            os.dup2(screen.fileno(), 1)


def train(folder, iters, peek=None, at=None, **options):
    """Train on every photo in `folder`. `peek(step, trainer)` is called after the steps in `at`, or four times.
    `options` go to msplat's TrainingConfig."""
    data = msplat.load_dataset(str(folder))
    cfg = msplat.TrainingConfig(iterations=iters, num_downscales=0, bg_color=[0.0, 0.0, 0.0], keep_crs=True, **options)
    trainer = msplat.GaussianTrainer(data, cfg)

    at = set(at or range(max(iters // 4, 1), iters + 1, max(iters // 4, 1)))
    with quiet() as screen:
        for i in range(1, iters + 1):
            s = trainer.step()
            if i % max(iters // 20, 1) == 0:
                print(f"\r  {100 * i // iters:3d}%  {s.splat_count:,} splats", end="", file=screen, flush=True)
            if peek and i in at:
                peek(i, trainer)
        print(file=screen)
    return trainer


def render(trainer, pose, train_poses):
    """Render from a pose in COLMAP units. msplat re-centres and scales the scene by its training cameras."""
    t = np.array([p[:3, 3] for p in train_poses])
    pose = pose.copy()
    pose[:3, 3] = (pose[:3, 3] - t.mean(0)) / np.abs(t - t.mean(0)).max()
    return np.clip(trainer.render_from_pose(np.ascontiguousarray(pose, np.float32)), 0, 1)


def load_rgb(path):
    return cv2.cvtColor(cv2.imread(str(path)), cv2.COLOR_BGR2RGB).astype(np.float32) / 255


def save_rgb(path, img):
    cv2.imwrite(str(path), cv2.cvtColor((img * 255).round().astype(np.uint8), cv2.COLOR_RGB2BGR))


def psnr(a, b):
    """Pixel error in decibels, higher is better. Below ~20 looks wrong, 25-30 looks good."""
    mse = np.mean((np.asarray(a, np.float64) - b) ** 2)
    return float("inf") if mse == 0 else float(-10 * np.log10(mse))


def ssim(a, b):
    """Structural similarity (Wang 2004, 11x11 Gaussian window): 1.0 means identical local structure."""
    a, b = np.asarray(a, np.float64), np.asarray(b, np.float64)
    blur = lambda x: cv2.GaussianBlur(x, (11, 11), 1.5)
    ma, mb = blur(a), blur(b)
    va, vb, cov = blur(a * a) - ma**2, blur(b * b) - mb**2, blur(a * b) - ma * mb
    c1, c2 = 0.01**2, 0.03**2
    return float(np.mean((2 * ma * mb + c1) * (2 * cov + c2) / ((ma**2 + mb**2 + c1) * (va + vb + c2))))


# ---------- 4. viewer ----------
def write_scene(scene, poses, train_names, splats):
    """scene.json is what viewer/index.html loads. `splats` is [(label, file, [training photo names])]."""
    rec_cam = next(iter(pycolmap.Reconstruction(scene / "dense/sparse").cameras.values()))
    json.dump({
        "fov": float(np.degrees(2 * np.arctan(rec_cam.height / 2 / rec_cam.focal_length_y))),
        "cameras": [{"name": n, "pose": p.tolist(), "held_out": n not in train_names} for n, p in poses.items()],
        "splats": [{"label": l, "file": f, "trained_on": sorted(t)} for l, f, t in splats],
    }, open(scene / "scene.json", "w"))


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")  # otherwise a retrained splat can show as the old one
        super().end_headers()

    def log_message(self, *args):
        pass

    def do_PUT(self):
        """The viewer saves Turn upright here, so it stays with the scene, whatever port the viewer gets."""
        name = self.path.removeprefix("/scenes/").removesuffix("/turned")
        body = self.rfile.read(1) if self.headers.get("Content-Length") == "1" else b""
        # PUT needs a preflight from other sites, which this server never answers; Host stops DNS rebinding
        ok = (self.path == f"/scenes/{name}/turned" and (HERE / "scenes" / name).is_dir() and name not in ("", ".", "..")
              and "/" not in name and body in (b"0", b"1", b"2", b"3")
              and self.headers.get("Host") == f"127.0.0.1:{self.server.server_port}")
        if ok:
            (HERE / "scenes" / name / "turned").write_bytes(body)
        self.send_response(204 if ok else 403)
        self.end_headers()


def serve(scene):
    handler = functools.partial(Handler, directory=HERE)
    try:
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 8011), handler)
    except OSError:  # another viewer is open
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    url = f"http://127.0.0.1:{srv.server_port}/viewer/?scene=/{quote(scene.relative_to(HERE).as_posix())}"
    print(f"Viewer: {url}   (Ctrl-C to stop)", flush=True)
    webbrowser.open(url)
    with srv, contextlib.suppress(KeyboardInterrupt):
        srv.serve_forever()


# ---------- one command ----------
def prepare(src, scene, want=200, size=1000, in_order=False):
    """Frames, poses and undistorted images in scene/dense. Reused if made from the same files and settings."""
    files = sorted(src.iterdir()) if src.is_dir() else [src]
    source = [want, size] + [[p.name, p.stat().st_size, int(p.stat().st_mtime)] for p in files]
    note = scene / "source.json"
    if note.exists() and json.loads(note.read_text()) == source:
        print(f"Same input as last time, so reusing the camera positions in {scene}")
        return
    shutil.rmtree(scene, ignore_errors=True)
    labels = extract_frames(src, scene / "frames", want, size)
    n = len(labels)
    print(f"Working out where the camera was for {n} images. This is the slow step...", flush=True)
    t = time.time()
    rec = run_sfm(scene / "frames", scene / "sfm", in_order=in_order)
    if rec is None or rec.num_reg_images() < 3:
        raise SystemExit("These images could not be lined up. Usual causes: too dark or blurry, turning on the spot "
                         "instead of walking, or bare walls. The filming guide in README.md shows what works.")
    print(f"Placed {rec.num_reg_images()} of {n}, {rec.num_points3D():,} points, "
          f"{rec.compute_mean_reprojection_error():.2f} px error, {time.time() - t:.0f} s")
    found = {rec.images[i].name for i in rec.reg_image_ids()}
    gaps = missing(labels, [f.name in found for f in sorted((scene / "frames").iterdir())])
    if gaps:
        print(f"Could not place {n - len(found)} images: {', '.join(gaps)}")
        if len(found) < 0.8 * n:
            print("WARNING: those parts will be missing from the scene. Film them again more slowly, starting from "
                  "somewhere the rest of the video has seen.")
    (scene / "sfm/best").mkdir()
    rec.write(scene / "sfm/best")
    pycolmap.undistort_images(scene / "dense", scene / "sfm/best", scene / "frames")
    note.write_text(json.dumps(source))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("input", nargs="?", type=Path, help="video file or folder of photos")
    ap.add_argument("--view", help="open a finished scene: its name or folder")
    ap.add_argument("--name", help="scene name (default: the input's name)")
    ap.add_argument("--frames", type=int, default=200, help="frames to keep from a video")
    ap.add_argument("--size", type=int, default=1000, help="longest image side in pixels")
    ap.add_argument("--iters", type=int, default=7000, help="training steps")
    ap.add_argument("--no-serve", action="store_true", help="stop after training")
    a = ap.parse_args()
    if a.view:
        scene = HERE / "scenes" / Path(a.view).name
        if not (scene / "scene.json").exists():
            done = sorted(p.parent.name for p in HERE.glob("scenes/*/scene.json"))
            ap.error(f"no finished scene called {scene.name}. Finished: {', '.join(done) or 'none yet'}")
        return serve(scene)
    if not a.input or not a.input.exists():
        ap.error("give a video file or a folder of photos that exists")

    for flag, value, least in (("--frames", a.frames, 3), ("--size", a.size, 100), ("--iters", a.iters, 1)):
        if value < least:
            ap.error(f"{flag} must be at least {least}")

    name = a.name or a.input.resolve().stem
    if name != Path(name).name or name == "..":  # an old scene of this name gets cleared, so stay inside scenes/
        ap.error("--name must be a plain name, not a path")
    scene = HERE / "scenes" / name
    prepare(a.input, scene, a.frames, a.size)

    poses = poses_of(pycolmap.Reconstruction(scene / "dense/sparse"))
    train_names, test_names = split(poses)
    write_training_set(scene / "dense", train_names, scene / "train")
    print(f"Training on {len(train_names)} images, {len(test_names)} held out for scoring", flush=True)
    t = time.time()
    trainer = train(scene / "train", a.iters)
    print(f"Trained in {time.time() - t:.0f} s")
    trainer.export_ply(str(scene / "splat.ply"))

    tp = [poses[n] for n in train_names]
    (scene / "renders").mkdir(exist_ok=True)
    scores = []
    for n in test_names:
        real, fake = load_rgb(scene / "dense/images" / n), render(trainer, poses[n], tp)
        scores.append((psnr(fake, real), ssim(fake, real)))
        save_rgb(scene / "renders" / n, np.hstack([real, fake]))
    p, s = np.mean(scores, 0)
    json.dump({"psnr": p, "ssim": s, "splats": trainer.splat_count, "train": len(train_names),
               "held_out": len(test_names), "iters": a.iters}, open(scene / "metrics.json", "w"), indent=1)
    print(f"Held-out views: PSNR {p:.2f} dB, SSIM {s:.3f}  (photo | render pairs in {scene / 'renders'})")
    write_scene(scene, poses, train_names, [(f"{len(train_names)} views", "splat.ply", train_names)])
    if not a.no_serve:
        serve(scene)


if __name__ == "__main__":
    main()
