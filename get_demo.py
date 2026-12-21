"""Download the demo scene, 185 photos of a garden table: .venv/bin/python get_demo.py

The photos are from Mip-NeRF 360 (Barron et al., 2022), CC BY 4.0. They sit inside a 3 GB zip,
so this reads only the part of the file that holds the size we need.
"""
import argparse, http.client, io, ssl, time, urllib.request, zipfile
from pathlib import Path

import certifi

HERE = Path(__file__).resolve().parent
URL = "https://storage.googleapis.com/gresearch/refraw360/{}.zip"
TLS = ssl.create_default_context(cafile=certifi.where())  # python.org's Mac build comes without certificates


def ask(request):
    """The answer to a web request and its contents. Servers can stall for a moment, so try up to five times."""
    for wait in (2, 5, 15, 30, None):
        try:
            with urllib.request.urlopen(request, context=TLS, timeout=60) as r:
                return r, r.read()
        except (OSError, http.client.HTTPException) as e:  # timeouts and broken connections included
            if wait is None or getattr(e, "code", 500) < 500:  # a 4xx answer won't change
                raise
            time.sleep(wait)


class RemoteFile(io.RawIOBase):
    """A file on a web server that can be read from any position."""

    def __init__(self, url):
        self.url, self.pos = url, 0
        self.size = int(ask(urllib.request.Request(url, method="HEAD"))[0].headers["Content-Length"])

    def seekable(self):
        return True

    def readable(self):
        return True

    def seek(self, offset, whence=io.SEEK_SET):
        self.pos = offset + (0, self.pos, self.size)[whence]
        return self.pos

    def tell(self):
        return self.pos

    def readinto(self, buf):
        end = min(self.pos + len(buf), self.size)
        if end <= self.pos:
            return 0
        req = urllib.request.Request(self.url, headers={"Range": f"bytes={self.pos}-{end - 1}"})
        r, data = ask(req)
        if r.status != 206:
            raise OSError("the server no longer supports partial downloads")
        buf[:len(data)] = data
        self.pos += len(data)
        return len(data)


def fetch(scene, folder):
    out = HERE / "data" / scene
    out.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(io.BufferedReader(RemoteFile(URL.format(scene)), 4 << 20)) as z:
        photos = [i for i in z.infolist() if f"{folder}/" in i.filename and not i.is_dir()]
        print(f"{len(photos)} photos, {sum(i.file_size for i in photos) / 1e6:.0f} MB, into {out}")
        for i in photos:
            to = out / Path(i.filename).name
            if not to.exists() or to.stat().st_size != i.file_size:
                to.write_bytes(z.read(i))


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--scene", default="garden", help="garden, room, kitchen, bonsai, counter, ...")
    ap.add_argument("--folder", default="images_4", help="photo size inside the zip: images, images_2, images_4, images_8")
    a = ap.parse_args()
    fetch(a.scene, a.folder)
