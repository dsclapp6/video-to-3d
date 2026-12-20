"""How few cameras are enough? Train on 3 to 50 views and on all of them, score every model on the same held-out photos.

    .venv/bin/python sparse.py data/tandt_db/db/playroom/images data/tandt_db/tandt/truck/images
"""
import argparse, json, shutil, time
from pathlib import Path

import numpy as np
import pycolmap

from splat import HERE, load_rgb, poses_of, prepare, psnr, render, run_sfm, save_rgb, split, ssim, train, \
    write_scene, write_training_set

OFFSETS = (0, 1 / 3, 2 / 3)  # each view count is repeated with three different picks of cameras


def spread(names, n, offset=0.0):
    """n photos evenly spaced along the capture path; `offset` shifts the pick by a fraction of one gap."""
    return [names[int((i + offset) * len(names) / n)] for i in range(n)]


def angle_to_nearest(pose, train_poses):
    """Degrees between this camera's viewing direction and the closest training camera's."""
    cos = max(float(pose[:3, 2] @ p[:3, 2]) for p in train_poses)
    return float(np.degrees(np.arccos(np.clip(cos, -1, 1))))


def swing_up(pose, depth, up, degrees):
    """Swing the camera upward around the point `depth` in front of it, still looking at that point."""
    focus, a = pose[:3, 3] - pose[:3, 2] * depth, np.radians(degrees)
    axis = np.cross(up, pose[:3, 2])
    axis /= np.linalg.norm(axis)
    K = np.cross(np.eye(3), axis)
    R = np.eye(3) - np.sin(a) * -K + (1 - np.cos(a)) * K @ K
    if (R @ pose[:3, 2]) @ up < pose[:3, 2] @ up:
        R = R.T
    out = pose.copy()
    out[:3, :3] = R @ pose[:3, :3]
    out[:3, 3] = focus + R @ (pose[:3, 3] - focus)
    return out


def run(src, iters, counts):
    scene = HERE / "scenes" / (src.parent.name if src.name == "images" else src.stem)
    prepare(src, scene)
    rec = pycolmap.Reconstruction(scene / "dense/sparse")
    poses = poses_of(rec)
    pool, test = split(poses)
    real = {n: load_rgb(scene / "dense/images" / n) for n in test}
    up = np.mean([p[:3, 1] for p in poses.values()], 0)
    up /= np.linalg.norm(up)

    # off-path views: swing three held-out cameras up and over, to places nobody photographed from
    off_path = {}
    for n in spread(test, 3, 0.5):
        im = rec.find_image_with_name(n)
        z = [(im.cam_from_world() * rec.points3D[p.point3D_id].xyz)[2] for p in im.get_observation_points2D()]
        for deg in (25, 50):
            off_path[f"{Path(n).stem}_up{deg}"] = swing_up(poses[n], float(np.median(z)), up, deg)

    # finished runs are kept, so more view counts can be added later
    out, runs = scene / "sparse_views", []
    if (out / "results.json").exists():
        old = json.load(open(out / "results.json"))
        runs = old["runs"] if old["iters"] == iters else []
    finished = {(r["views"], r["pick"]) for r in runs}
    for count in [*counts, len(pool)]:
        for k, offset in enumerate(OFFSETS if count < len(pool) else (0,)):
            if (count, "abc"[k]) in finished:
                continue
            chosen = spread(pool, count, offset)
            assert not set(chosen) & set(test)
            d = out / f"{count:03d}{'abc'[k]}"
            points = write_training_set(scene / "dense", chosen, d / "train")
            tp = [poses[n] for n in chosen]
            print(f"\n{scene.name}: {count} views, pick {'abc'[k]}, {points:,} starting points", flush=True)

            # could these photos have been placed on their own, without help from the rest?
            alone = None
            if count < len(pool):
                m = run_sfm(scene / "frames", d / "sfm_alone", chosen)
                alone = m.num_reg_images() if m else 0

            curve = []
            def peek(step, tr):
                curve.append([step, float(np.mean([psnr(render(tr, poses[n], tp), real[n]) for n in test]))])

            t = time.time()
            tr = train(d / "train", iters, peek)
            views = {}
            shutil.rmtree(d / "renders", ignore_errors=True)
            (d / "renders").mkdir()
            for n in test:
                img = render(tr, poses[n], tp)
                save_rgb(d / "renders" / n, img)
                views[n] = {"psnr": psnr(img, real[n]), "ssim": ssim(img, real[n]), "angle": angle_to_nearest(poses[n], tp)}
            for n, p in off_path.items():
                save_rgb(d / "renders" / f"{n}.jpg", render(tr, p, tp))
            if k == 0:
                tr.export_ply(str(d / "splat.ply"))
            runs.append({"views": count, "pick": "abc"[k], "trained_on": chosen, "placed_alone": alone, "start_points": points,
                         "splats": tr.splat_count, "seconds": round(time.time() - t), "curve": curve, "held_out": views,
                         "psnr": float(np.mean([v["psnr"] for v in views.values()])),
                         "ssim": float(np.mean([v["ssim"] for v in views.values()]))})
            print(f"  PSNR {runs[-1]['psnr']:.2f}  SSIM {runs[-1]['ssim']:.3f}  placed on their own: {alone}/{count}", flush=True)
            runs.sort(key=lambda r: (r["views"], r["pick"]))
            json.dump({"scene": scene.name, "iters": iters, "off_path": list(off_path), "runs": runs},
                      open(out / "results.json", "w"), indent=1)
    write_scene(scene, poses, pool, [(f"{r['views']} views", f"sparse_views/{r['views']:03d}a/splat.ply", r["trained_on"])
                                     for r in reversed(runs) if r["pick"] == "a"])


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("photos", nargs="+", type=Path)
    ap.add_argument("--iters", type=int, default=7000)
    ap.add_argument("--counts", type=int, nargs="+", default=[3, 6, 12, 24, 36, 50])
    a = ap.parse_args()
    for src in a.photos:
        run(src, a.iters, a.counts)
