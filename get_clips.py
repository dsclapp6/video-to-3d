"""Fetch the stock clips from open datasets on zenodo.org. Single files come out of large zips without downloading the whole zip."""
import http.client, io, shutil, ssl, tarfile, tempfile, time, urllib.request, zipfile
from pathlib import Path

import certifi

HERE = Path(__file__).resolve().parent
URL = "https://zenodo.org/api/records/{}/files/{}/content"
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


def download(record, zip_name, member):
    """`member` of a zip on zenodo.org, saved as data/clips/FOLDER.mp4 (or .mov) after the folder it sits in"""
    member = Path(member)
    to = HERE / "data/clips" / ((member.parent.name or Path(zip_name).stem).lower() + member.suffix.lower())
    if not to.exists():
        to.parent.mkdir(parents=True, exist_ok=True)
        part = to.with_suffix(".part")  # so a broken download isn't taken for a finished one
        with zipfile.ZipFile(io.BufferedReader(RemoteFile(URL.format(record, zip_name)), 4 << 20)) as z, \
                z.open(str(member)) as r, open(part, "wb") as f:
            shutil.copyfileobj(r, f, 8 << 20)
        part.rename(to)
    return to


def download_photos(record, tar_name, member, first, last):
    """Photos number `first` to `last` of the folder `member` in a .tar.gz on zenodo.org, saved in data/clips/NAME"""
    to = HERE / "data/clips" / tar_name.split(".")[0].lower()
    if not to.exists():
        to.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=to.parent) as part, \
                tarfile.open(fileobj=io.BufferedReader(RemoteFile(URL.format(record, tar_name)), 4 << 20), mode="r|gz") as tar:
            for item in tar:  # only the pixels are kept, under a name of our own
                path = Path(item.name)
                if item.isfile() and path.parent == Path(member) and first <= int(path.stem.split("_")[-1]) <= last:
                    (Path(part) / path.name).write_bytes(tar.extractfile(item).read())
            assert len(list(Path(part).iterdir())) == last - first + 1, "some photos are missing"
            shutil.copytree(part, to)
    return to
