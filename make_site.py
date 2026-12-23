"""Build the website's scenes from stock clips: .venv/bin/python make_site.py [name ...]

For every clip in CLIPS this finds the camera path, trains the scene, scores it on frames it never trained on, and writes
web/scenes/NAME.bin (the splats), NAME.json (camera path, points, scores), NAME.mp4 (the clip) and NAME.jpg (its thumbnail).
Clips are downloaded when missing. Took 15 to 70 minutes a video on an M4 Pro, and more than two hours for the photos.
"""
import argparse, gzip, json, shutil, subprocess
from pathlib import Path

import cv2
import imageio_ffmpeg
import numpy as np
import pycolmap

from get_clips import download, download_photos
from splat import HERE, load_rgb, poses_of, prepare, psnr, read_video, read_photo, render, save_rgb, split, ssim, train, write_training_set

OUT = HERE / "web/scenes"
PHONE = "10848124"  # Seiskari and Ylilammi, Gaussian Splatting on the Move - Smartphone Dataset, CC BY-SA 4.0
DRONE = "22787920"  # Hermann, Boehmer, Hinz and Weinmann, JB3D, CC BY 4.0
HOMES = "https://storage.googleapis.com/gresearch/refraw360/zipnerf-undistorted/"  # Barron and others, Zip-NeRF, CC BY 4.0
# room: how far the page lets a visitor go from the filmed path, sideways, up and down, as a share of the distance to the subject.
# Picked by looking at every scene from further and further away.
CLIPS = {
    "home": {"photos": (HOMES + "berlin.zip", "berlin/images_2", [(1132, 1223), (1260, 1394)]), "start": "01168", "fps": 3, "crf": 33, "tall": 540, "grow": .0004,
             "room": [.1, .1, .1], "ship_all": True},
    "trolley": {"from": (PHONE, "spectacular-rec.zip", "pixel5-table/data.mp4"), "room": [.25, .22, .1]},
    "stage": {"from": (DRONE, "Main_stage_I.zip", "video.MP4"), "cut": {"speed": 3}, "crf": 33, "grow": .0004, "room": [.25, .6, .15]},
    "pots": {"from": (PHONE, "spectacular-rec.zip", "iphone-pots2/data.mov"), "room": [.15, .3, .06]},
}
GROWTH = sorted({int(v) for v in np.geomspace(1, 3000, 130)}) + list(range(6000, 30001, 3000))  # training steps to photograph
SMALL, LARGE = -12, 4  # log sizes, as in web/view.js


# ---------- splats ----------
def read_ply(path):
    """{property: values} of a binary PLY file that holds only float properties"""
    with open(path, "rb") as f:
        names, count = [], 0
        while (line := f.readline().decode().strip()) != "end_header":
            if line.startswith("element vertex"):
                count = int(line.split()[-1])
            elif line.startswith("property"):
                assert line.split()[1] == "float", line
                names.append(line.split()[-1])
        data = np.fromfile(f, np.float32).reshape(count, len(names))
    return {n: data[:, i] for i, n in enumerate(names)}


def morton(p):
    """Numbers that are close for points close in space"""
    q = np.sign(p) * np.log1p(np.abs(p))
    q = ((q - q.min(0)) / np.maximum(np.ptp(q, axis=0), 1e-9) * 65535).astype(np.uint64)
    code = np.zeros(len(p), np.uint64)
    for bit in range(16):
        for k in range(3):
            code |= (q[:, k] >> np.uint64(bit) & np.uint64(1)) << np.uint64(3 * bit + k)
    return code


def pack(place, size, turn, color, opacity):
    """16 bytes a splat in columns, so gzip finds the repeats. web/view.js unpacks it. size: log, turn: x y z w"""
    order = np.argsort(morton(place), kind="stable")
    place, size, turn, color, opacity = (a[order] for a in (place, size, turn, color, opacity))
    n, byte = len(place), lambda a: np.clip(np.round(a), 0, 255).astype(np.uint8)
    turn = turn / np.linalg.norm(turn, axis=1, keepdims=True)
    turn = np.where(turn[:, 3:] < 0, -turn, turn)
    box, place16 = [], np.empty((n, 3), np.uint16)
    for i in range(0, n, 256):
        b = place[i:i + 256]
        low, wide = b.min(0), np.maximum(np.ptp(b, axis=0), 1e-9)
        box.append(np.r_[low, wide])
        place16[i:i + 256] = np.round((b - low) / wide * 65535)
    columns = []
    for k in range(3):
        columns += [(place16[:, k] & 255).astype(np.uint8), (place16[:, k] >> 8).astype(np.uint8)]
    for values in ((size - SMALL) / (LARGE - SMALL) * 255, (turn[:, :3] + 1) * 127.5, color * 170, opacity[:, None] * 255):
        columns += list(byte(values).T)
    return gzip.compress(np.uint32(n).tobytes() + np.float32(box).tobytes() + b"".join(c.tobytes() for c in columns), 9, mtime=0)


def splats_from(ply, scale, limit):
    p = read_ply(ply)
    grab = lambda *names: np.stack([p[n] for n in names], 1).astype(np.float64)
    opacity = 1 / (1 + np.exp(-p["opacity"].astype(np.float64)))
    size = np.sort(grab("scale_0", "scale_1", "scale_2"), 1)
    seen = opacity * np.exp(size[:, 1] + size[:, 2])  # opacity times area: what a splat adds to the picture
    keep = np.argsort(-np.where(opacity > .02, seen, 0))[:min(limit, int((opacity > .02).sum()))]
    return [a[keep] for a in (grab("x", "y", "z") * scale, grab("scale_0", "scale_1", "scale_2") + np.log(scale),
                              grab("rot_1", "rot_2", "rot_3", "rot_0"),
                              np.clip(.5 + .28209479 * grab("f_dc_0", "f_dc_1", "f_dc_2"), 0, 1.5), opacity)]


# ---------- the clip and the camera path ----------
def cut(src, out, speed, width=1920):
    """The video played `speed` times as fast, at 30 frames a second"""
    if out.exists():
        return out
    out.parent.mkdir(parents=True, exist_ok=True)
    part = out.with_name("part.mp4")
    ffmpeg("-i", src, "-vf", f"setpts=PTS/{speed},fps=30,scale='min({width},iw)':-2:flags=lanczos", "-an", "-map_metadata", "-1",
           "-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv420p", part)
    return part.rename(out)


def ffmpeg(*args, **options):
    subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-loglevel", "error", *map(str, args)], check=True, **options)


def matrix(cam):
    return np.array([[cam.focal_length_x, 0, cam.principal_point_x], [0, cam.focal_length_y, cam.principal_point_y], [0, 0, 1]])


def write_clip(pictures, lens, straight, out, fps, crf, height=720):
    """The clip through the same straightened lens as the scene, shrunk, and with a key frame every 8 so it seeks fast"""
    h, w = height, round(height * straight.width / straight.height / 2) * 2
    maps, folder = None, out.with_suffix("")
    folder.mkdir(exist_ok=True)
    count = 0
    for count, frame in enumerate(pictures, 1):
        if maps is None:
            H, W = frame.shape[:2]
            assert lens.model.name == "SIMPLE_RADIAL", lens.model
            maps = cv2.initUndistortRectifyMap(np.diag([W / lens.width, H / lens.height, 1]) @ matrix(lens),
                                               np.array([lens.params[3], 0, 0, 0]), None,
                                               np.diag([W / straight.width, H / straight.height, 1]) @ matrix(straight), (W, H), cv2.CV_32FC1)
        cv2.imwrite(str(folder / f"{count:05d}.jpg"), cv2.resize(cv2.remap(frame, *maps, cv2.INTER_CUBIC), (w, h), interpolation=cv2.INTER_AREA),
                    [cv2.IMWRITE_JPEG_QUALITY, 98])
    ffmpeg("-framerate", fps, "-i", folder / "%05d.jpg", "-vf", "scale=in_range=pc:out_range=tv", "-c:v", "libx264", "-crf", crf, "-preset", "veryslow", "-r", max(fps, 12), "-g", 8,
           "-pix_fmt", "yuv420p", "-movflags", "+faststart", out)
    shutil.rmtree(folder)
    return count


def upright(right, up):
    """Which way is up? A camera is mostly held level, so up is square to the left-right axis of every frame. Where the
    camera hardly turned that leaves a choice, and the frames' own upward axes settle it."""
    mean = up.mean(0) / np.linalg.norm(up.mean(0))
    _, axes = np.linalg.eigh(right.T @ right / len(right) + .01 * (np.eye(3) - np.outer(mean, mean)))
    return axes[:, 0] * np.sign(axes[:, 0] @ mean)


def tour(rec, start):
    """Names of photos that were taken one by one, in an order that moves smoothly from one to the next"""
    images = [rec.images[i] for i in rec.reg_image_ids()]
    poses = np.array([im.cam_from_world().matrix() for im in images])
    eyes = -np.einsum("nji,nj->ni", poses[:, :, :3], poses[:, :, 3])
    depth = np.median([(im.cam_from_world() * rec.points3D[p.point3D_id].xyz)[2] for im in images for p in im.get_observation_points2D()[::20]])
    # a tenth of the distance to the scene counts as much as a turn of 6 degrees
    place = np.hstack([eyes / depth * 10, poses[:, 1, :3] * 10, poses[:, 2, :3] * 10])
    return [images[i].name for i in shortest(np.linalg.norm(place[:, None] - place[None], axis=2), [im.name for im in images].index(start))]


def shortest(far, start):
    """A short way past every point, from `start`: always on to the nearest one, then turn stretches around while that helps"""
    order, left = [start], set(range(len(far))) - {start}
    while left:
        order.append(min(left, key=lambda j: far[order[-1], j]))
        left.remove(order[-1])
    better = True
    while better:
        better = False
        for i in range(1, len(order) - 1):
            for j in range(i + 1, len(order)):
                a, b, c, d = order[i - 1], order[i], order[j], order[j + 1] if j + 1 < len(order) else None
                if far[a, c] + (0 if d is None else far[b, d]) < far[a, b] + (0 if d is None else far[c, d]) - 1e-9:
                    order[i:j + 1], better = order[i:j + 1][::-1], True
    return order


def camera_path(rec, number_of, frames, fps, test):
    """What the page needs to know about the filming, with the usual distance to the scene as the unit of length"""
    images = sorted((rec.images[i] for i in rec.reg_image_ids()), key=lambda im: number_of(im.name))
    depths = [float(np.median([(im.cam_from_world() * rec.points3D[p.point3D_id].xyz)[2] for p in im.get_observation_points2D()]))
              for im in images]
    scale = 1 / float(np.median(depths))
    best = sorted(rec.points3D, key=lambda i: -rec.points3D[i].track.length())[:10000]
    number = {i: n for n, i in enumerate(best)}
    poses = [im.cam_from_world().matrix() for im in images]
    up = upright(np.array([m[0, :3] for m in poses]), np.array([-m[1, :3] for m in poses]))
    cam = next(iter(rec.cameras.values()))
    return scale, {
        "frames": frames, "fps": fps, "height": cam.height, "aspect": round(cam.width / cam.height, 5), "lens": round(cam.focal_length_y / cam.height, 5),
        "up": np.round(up, 5).tolist(),
        "shots": [{"frame": number_of(im.name), "pose": np.round([*m[:, :3].ravel(), *(m[:, 3] * scale)], 5).tolist(),
                   "depth": round(d * scale, 4), "held_out": im.name in test,
                   "sees": sorted(number[p.point3D_id] for p in im.get_observation_points2D() if p.point3D_id in number)}
                  for im, m, d in zip(images, poses, depths)],
        "points": [v for i in best for v in (*np.round(rec.points3D[i].xyz * scale, 4).tolist(), *map(int, rec.points3D[i].color))],
    }


def build(name, iters, frames, size, limit):
    clip, scene = CLIPS[name], HERE / "scenes" / f"site-{name}"
    src = download_photos(*clip["photos"]) if "photos" in clip else download(*clip["from"])
    fps = clip.get("fps", 30)
    if "cut" in clip:
        src = cut(src, HERE / "data/site" / f"{name}.mp4", **clip["cut"])
    prepare(src, scene, frames, size, in_order="photos" not in clip)
    rec = pycolmap.Reconstruction(scene / "dense/sparse")
    poses = poses_of(rec)
    train_names, test_names = split(poses)
    ply = scene / "splat.ply"
    if not ply.exists():
        write_training_set(scene / "dense", train_names, scene / "train")
        train_poses = [poses[n] for n in train_names]
        # the growth is filmed from the unseen frame that shows the most points
        fullest = max((im for im in rec.images.values() if im.name in test_names), key=lambda im: im.num_points3D).name
        shutil.rmtree(scene / "growth", ignore_errors=True)
        (scene / "growth").mkdir()
        # One color per splat, because the page has no room for more. Degree 1 that never switches on, because with
        # sh_degree=0 msplat 1.1.4 stops adding splats.
        trainer = train(scene / "train", iters, sh_degree=1, sh_degree_interval=10**8, at=GROWTH,
                        densify_grad_thresh=clip.get("grow", .0002),  # higher adds fewer splats, so they all fit the page's file
                        peek=lambda i, t: save_rgb(scene / "growth" / f"{i:05d}.jpg", render(t, poses[fullest], train_poses)))
        trainer.export_ply(str(ply))
        (scene / "renders").mkdir(exist_ok=True)
        scores = []
        for n in test_names:
            real, fake = load_rgb(scene / "dense/images" / n), render(trainer, poses[n], train_poses)
            scores.append((psnr(fake, real), ssim(fake, real)))
            save_rgb(scene / "renders" / n, np.hstack([real, fake]))
        p, s = np.mean(scores, 0)
        (scene / "metrics.json").write_text(json.dumps({"psnr": p, "ssim": s, "splats": trainer.splat_count, "train": len(train_names),
                                                        "held_out": len(test_names), "iters": iters, "size": size}))
    if clip.get("ship_all"):  # the scene is scored as above, then made again from every photo
        if not (scene / "all.ply").exists():
            write_training_set(scene / "dense", sorted(poses), scene / "train")
            train(scene / "train", iters, sh_degree=1, sh_degree_interval=10**8, densify_grad_thresh=clip.get("grow", .0002)).export_ply(str(scene / "all.ply"))
        ply = scene / "all.ply"
    metrics = json.loads((scene / "metrics.json").read_text())
    OUT.mkdir(exist_ok=True)
    lens = next(iter(pycolmap.Reconstruction(scene / "sfm/best").cameras.values()))
    if "photos" in clip:
        photos = sorted(src.iterdir())
        order = tour(rec, f"{[p.stem for p in photos].index(clip['start']):05d}.jpg")
        pictures, number_of = (read_photo(photos[int(n[:5])]) for n in order), order.index
    else:
        pictures, number_of = (frame for _, frame in read_video(src)), lambda n: int(n[:5])
    count = write_clip(pictures, lens, next(iter(rec.cameras.values())), OUT / f"{name}.mp4", fps, clip.get("crf", 25), clip.get("tall", 720))
    ffmpeg("-ss", count / 2 / fps, "-i", OUT / f"{name}.mp4", "-frames:v", 1, "-vf", "crop='min(iw,ih*4/3)':ih,scale=320:240", "-q:v", 4, OUT / f"{name}.jpg")
    scale, path = camera_path(rec, number_of, count, fps, set(test_names))
    packed = splats_from(ply, scale, limit)
    (OUT / f"{name}.bin").write_bytes(pack(*packed))
    path |= {"room": clip["room"], "psnr": round(metrics["psnr"], 1), "ssim": round(metrics["ssim"], 3), "splats": len(packed[0])}
    (OUT / f"{name}.json").write_text(json.dumps(path, separators=(",", ":")))
    print(f"{name}: {len(path['shots'])} of {len(list((scene / 'frames').iterdir()))} frames placed, {len(packed[0]):,} of {metrics['splats']:,} splats, "
          f"{path['psnr']} dB on {len(test_names)} unseen frames, {(OUT / f'{name}.bin').stat().st_size / 1e6:.1f} MB", flush=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("names", nargs="*", default=list(CLIPS), help=", ".join(CLIPS))
    ap.add_argument("--iters", type=int, default=30000)
    ap.add_argument("--frames", type=int, default=230)
    ap.add_argument("--size", type=int, default=1600)
    ap.add_argument("--limit", type=int, default=700000, help="splats kept for the page, the most visible first")
    a = ap.parse_args()
    for n in a.names:
        build(n, a.iters, a.frames, a.size, a.limit)
