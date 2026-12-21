"""Repeat the four phone-clip rows of the README: .venv/bin/python docs/phone_test.py

Downloads four phone videos (250 MB) from the Spectacular AI smartphone dataset (Seiskari and Ylilammi,
CC BY-SA 4.0), builds each scene with the default settings, and prints how well it redraws the
frames it never trained on. Reads only the four videos out of the dataset's large zips.
"""
import io, json, shutil, subprocess, sys, zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))
from get_demo import RemoteFile

URL = "https://zenodo.org/api/records/10848124/files/{}/content"
CLIPS = [("spectacular-rec.zip", "pixel5-plant/data.mp4"), ("spectacular-rec.zip", "iphone-pots2/data.mov"),
         ("spectacular-rec.zip", "s20-bike/data.mp4"),
         ("spectacular-rec-extras.zip", "difficult_colmap_fail/s20-coffee/data.mp4")]  # the fast, shaky one


def download(zip_name, member):
    member = Path(member)
    to = HERE / "data/phone" / (member.parent.name + member.suffix)
    if not to.exists():
        to.parent.mkdir(parents=True, exist_ok=True)
        part = to.with_suffix(".part")  # so a broken download isn't taken for a finished one
        remote = io.BufferedReader(RemoteFile(URL.format(zip_name)), 4 << 20)
        with zipfile.ZipFile(remote) as z, z.open(str(member)) as r, open(part, "wb") as f:
            shutil.copyfileobj(r, f, 8 << 20)
        part.rename(to)
    return to


if __name__ == "__main__":
    for zip_name, member in CLIPS:
        video = download(zip_name, member)
        subprocess.run([sys.executable, HERE / "splat.py", video, "--no-serve"], check=True)
        m = json.load(open(HERE / "scenes" / video.stem / "metrics.json"))
        print(f"{video.stem}: {m['psnr']:.1f} dB PSNR, {m['ssim']:.3f} SSIM on {m['held_out']} frames it never saw")
