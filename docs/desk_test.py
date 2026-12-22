"""Repeat the desk-video rows of the README: .venv/bin/python docs/desk_test.py

Downloads an 87 s handheld video and the true path of its camera (27 MB, TUM RGB-D benchmark, CC BY 4.0),
builds the scene with the default settings, then compares the camera path it found with the true one.
"""
import shutil, subprocess, sys, urllib.request
from pathlib import Path

import numpy as np
import pycolmap

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))
from get_clips import TLS
from splat import poses_of

URL = "https://cvg.cit.tum.de/rgbd/dataset/freiburg3/rgbd_dataset_freiburg3_long_office_household-"
FPS = 30


def download(url, to):
    if not to.exists():
        to.parent.mkdir(parents=True, exist_ok=True)
        part = to.with_suffix(".part")  # so a broken download isn't taken for a finished one
        with urllib.request.urlopen(url, context=TLS) as r, open(part, "wb") as f:
            shutil.copyfileobj(r, f)
        part.rename(to)
    return to


def path_error(found, true):
    """Distance from each found position to the true one, after the best shift, turn and scale."""
    a, b = found - found.mean(0), true - true.mean(0)
    U, S, V = np.linalg.svd(b.T @ a)
    D = np.diag([1, 1, np.sign(np.linalg.det(U @ V))])
    return np.linalg.norm(b - (S * np.diag(D)).sum() / (a**2).sum() * a @ (U @ D @ V).T, axis=1)


if __name__ == "__main__":
    video = download(URL + "rgb.avi", HERE / "data/desk/desk.avi")
    truth = np.loadtxt(download(URL + "groundtruth.txt", HERE / "data/desk/groundtruth.txt"))  # time, x, y, z, rotation
    subprocess.run([sys.executable, HERE / "splat.py", video, "--no-serve"], check=True)

    poses = poses_of(pycolmap.Reconstruction(HERE / "scenes/desk/dense/sparse"))
    seconds = np.array([int(Path(n).stem) for n in poses]) / FPS
    found = np.array([p[:3, 3] for p in poses.values()])
    errors = []
    for start in truth[0, 0] + np.arange(-3, 5, 0.02):  # the video doesn't say when it started, so try every start
        t = start + seconds
        inside = (t > truth[0, 0]) & (t < truth[-1, 0])
        errors.append(path_error(found[inside], np.stack([np.interp(t[inside], truth[:, 0], truth[:, k]) for k in (1, 2, 3)], 1)))
    best = min(errors, key=lambda e: np.sqrt((e**2).mean()))
    print(f"Camera path: {100 * np.sqrt((best**2).mean()):.1f} cm typical error (RMS), {100 * best.max():.0f} cm worst, "
          f"{len(best)} of {len(poses)} photos")
