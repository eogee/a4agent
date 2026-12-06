import hashlib
import io
import zipfile

from backend.app.strata import downloader


class _Resp:
    def __init__(self, data: bytes):
        self._buf = io.BytesIO(data)
        self.headers = {"Content-Length": str(len(data))}

    def read(self, n=-1):
        return self._buf.read(n)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def test_download_sha_ok_and_mismatch(monkeypatch):
    data = b"hello-strata"
    monkeypatch.setattr(downloader, "_open",
                        lambda url, proxy="": _Resp(data))
    dl = downloader.Downloader()
    import tempfile
    from pathlib import Path
    with tempfile.TemporaryDirectory() as td:
        dest = Path(td) / "f.bin"
        got = dl.download("http://x/f", dest, len(data),
                          hashlib.sha256(data).hexdigest())
        assert got == len(data)
        try:
            dl.download("http://x/f", dest, len(data), "00" * 32)
            raise AssertionError("should fail")
        except IOError:
            pass
        try:
            dl.download("http://x/f", dest, len(data) + 1)
            raise AssertionError("should fail")
        except IOError:
            pass


def test_extract_zip_rejects_traversal(tmp_path):
    archive = tmp_path / "a.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("ok/hello.txt", "hi")
        zf.writestr("../evil.txt", "bad")
    dest = tmp_path / "out"
    downloader.extract(archive, dest)
    assert (dest / "ok" / "hello.txt").read_text() == "hi"
    assert not (tmp_path / "evil.txt").exists()


def test_downloader_task_lifecycle(monkeypatch):
    data = b"abc"
    monkeypatch.setattr(downloader, "_open",
                        lambda url, proxy="": _Resp(data))
    dl = downloader.Downloader()
    import tempfile
    from pathlib import Path
    events = {}

    def task(d):
        d.report(stage="下载中")
        with tempfile.TemporaryDirectory() as td:
            d.download("http://x/f", Path(td) / "f.bin")

    def on_done(error):
        events["error"] = error

    result = dl.start(task, on_done)
    assert result["ok"]
    dl._thread.join(timeout=10)
    progress = dl.progress()
    assert progress["done"] and not progress["running"]
    assert events["error"] == ""
