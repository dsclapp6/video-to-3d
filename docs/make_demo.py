"""Rebuild demo/ from the garden photos. Needs one extra package, to write a small video file.

    .venv/bin/python -m pip install av==19.1.0
    .venv/bin/python get_demo.py && .venv/bin/python docs/make_demo.py

Trains on every photo and flies once around the table, at viewpoints nobody photographed from.
"""
import sys
from pathlib import Path

import numpy as np
import pycolmap
from PIL import Image

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))
from splat import poses_of, prepare, render, train, write_training_set

SECONDS, FPS, LOOP = 16, 30, 8


def look_at(eye, target, up):
    back = (eye - target) / np.linalg.norm(eye - target)
    right = np.cross(up, back)
    right /= np.linalg.norm(right)
    pose = np.eye(4)
    pose[:3] = np.stack([right, np.cross(back, right), back, eye], 1)
    return pose


def orbit(poses, frames):
    """One loop around the point the photographer aimed at, rising and sinking within the heights they used."""
    p = np.array(list(poses.values()))
    eye, ahead = p[:, :3, 3], -p[:, :3, 2]
    off_axis = np.eye(3) - ahead[:, :, None] * ahead[:, None, :]
    centre = np.linalg.solve(off_axis.sum(0), (off_axis @ eye[:, :, None]).sum(0))[:, 0]
    up = p[:, :3, 1].mean(0)
    up /= np.linalg.norm(up)
    height = (eye - centre) @ up
    flat = np.linalg.norm(eye - centre - height[:, None] * up, axis=1)
    side = np.cross(up, eye[0] - centre)
    side /= np.linalg.norm(side)
    front = np.cross(side, up)
    low, high = np.percentile(height, [10, 85])
    out = []
    for a in np.linspace(0, 2 * np.pi, frames, endpoint=False):
        h = low + (high - low) * (0.5 - 0.5 * np.cos(a))
        r = np.median(flat[np.abs(height - h) <= np.percentile(np.abs(height - h), 25)]) * 0.9
        out.append(look_at(centre + r * (np.cos(a) * front + np.sin(a) * side) + h * up, centre, up))
    return out


def write(frames, demo):
    import av  # only needed here, so docs/figures.py runs without it

    h, w = frames[0].shape[:2]
    with av.open(str(demo / "demo.mp4"), "w", options={"movflags": "faststart"}) as out:
        video = out.add_stream("h264", rate=FPS, options={"crf": "27", "preset": "slow"})
        video.width, video.height, video.pix_fmt = w, h, "yuv420p"
        for f in frames:
            out.mux(video.encode(av.VideoFrame.from_ndarray(f, format="rgb24")))
        out.mux(video.encode())
    Image.fromarray(frames[0]).save(demo / "still.jpg", quality=92)
    # the loop plays the same lap faster
    small = [Image.fromarray(f).resize((720, 720 * h // w), Image.LANCZOS) for f in frames[:: len(frames) // (LOOP * 15)]]
    small[0].save(demo / "demo.webp", save_all=True, append_images=small[1:], duration=1000 // 15, loop=0, quality=60, method=6)
    for f in sorted(demo.iterdir()):
        print(f.name, f"{f.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    scene, demo = HERE / "scenes/garden_demo", HERE / "demo"
    demo.mkdir(exist_ok=True)
    prepare(HERE / "data/garden", scene, size=1297)
    poses = poses_of(pycolmap.Reconstruction(scene / "dense/sparse"))
    write_training_set(scene / "dense", list(poses), scene / "train")
    trainer = train(scene / "train", 20000)
    trainer.export_ply(str(scene / "splat.ply"))

    path = orbit(poses, SECONDS * FPS)
    cameras, frames = list(poses.values()), []
    for p in path:
        f = (render(trainer, p, cameras) * 255).round().astype(np.uint8)
        h, w = f.shape[0] // 2 * 2, f.shape[1] // 2 * 2  # H.264 needs even sides
        frames.append(f[:h, :w].copy())
    write(frames, demo)
