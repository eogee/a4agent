import base64
import json

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from backend.app.strata import feed


def _keypair():
    priv = Ed25519PrivateKey.generate()
    pub = priv.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return priv, pub


def _sig(priv, key_id, payload):
    return json.dumps({
        "alg": "ed25519", "key_id": key_id,
        "value": base64.b64encode(priv.sign(payload)).decode(),
    }).encode("utf-8")


def _feed_doc():
    return {
        "schema_version": 1, "sequence": 149,
        "control": {"version": "0.1.75.2", "packages": [
            {"platform": "windows-x86_64", "size": 63516583,
             "sha256": "ab" * 32,
             "url": "strata-control-0.1.75.2-windows-x86_64.zip"},
            {"platform": "linux-x86_64", "size": 1, "sha256": "", "url": "x"},
        ]},
        "shape_engines": {"packages": [
            {"shape": "q4_lite", "platform": "windows-x86_64",
             "backend": "cuda", "variant": "cuda13", "version": "0.1.75.1",
             "min_driver": {"nvidia": "580.65"}, "size": 613451733,
             "sha256": "cd" * 32, "url": "engine-cuda13.tar.gz"},
            {"shape": "q4_lite", "platform": "windows-x86_64",
             "backend": "cuda", "variant": "cuda12", "version": "0.1.75.1",
             "min_driver": {"nvidia": "576.02"}, "size": 1029183555,
             "sha256": "ef" * 32, "url": "engine-cuda12.tar.gz"},
            {"shape": "hy4", "platform": "windows-x86_64", "backend": "cuda",
             "variant": "cuda12", "version": "0.1.67", "min_driver": {},
             "size": 1, "sha256": "", "url": "other.tar.gz"},
        ]},
    }


def test_verify_signature_ok(monkeypatch):
    priv, pub = _keypair()
    monkeypatch.setattr(feed, "TRUSTED_KEYS", {"testkey": pub})
    payload = b'{"schema_version": 1}'
    assert feed.verify_signature(payload, _sig(priv, "testkey", payload)) == "testkey"


def test_verify_signature_rejects_bad_and_unknown(monkeypatch):
    priv, pub = _keypair()
    other_priv, _ = _keypair()
    monkeypatch.setattr(feed, "TRUSTED_KEYS", {"testkey": pub})
    payload = b"content"
    # 签名不匹配
    try:
        feed.verify_signature(payload, _sig(other_priv, "testkey", payload))
        raise AssertionError("should fail")
    except feed.FeedError:
        pass
    # 未知 key
    try:
        feed.verify_signature(payload, _sig(priv, "nokey", payload))
        raise AssertionError("should fail")
    except feed.FeedError:
        pass


def test_sequence_downgrade_rejected():
    try:
        feed.check_guards({"schema_version": 1, "sequence": 10}, last_sequence=11)
        raise AssertionError("should fail")
    except feed.FeedError:
        pass
    feed.check_guards({"schema_version": 1, "sequence": 11}, last_sequence=11)


def test_pick_control_and_engine():
    doc = _feed_doc()
    control = feed.pick_control(doc)
    assert control["version"] == "0.1.75.2"
    assert control["asset"].endswith(".zip")
    engine = feed.pick_engine(doc, driver_major=610, prefer_variant="cuda12")
    assert engine["variant"] == "cuda12"
    assert engine["version"] == "0.1.75.1"
    # 驱动不足 580 时 cuda13 不可用但 cuda12 可用
    assert feed.pick_engine(doc, 610, prefer_variant="cuda13")["variant"] == "cuda13"
    only12 = {"shape_engines": {"packages": [
        p for p in doc["shape_engines"]["packages"] if p["variant"] == "cuda13"]}}
    assert feed.pick_engine(only12, 570) is None


def test_versions_and_asset_url():
    assert feed.version_tuple("0.1.75.1") == (0, 1, 75, 1)
    assert feed.newer("0.1.75.1", "0.1.73")
    assert not feed.newer("0.1.75.1", "0.1.75.1")
    assert feed.asset_url(
        "https://github.com/Niko1221/Strata/releases/latest/download/strata-feed.json",
        "a.zip") == \
        "https://github.com/Niko1221/Strata/releases/latest/download/a.zip"


def test_load_verifies_and_parses(monkeypatch):
    priv, pub = _keypair()
    monkeypatch.setattr(feed, "TRUSTED_KEYS", {"k": pub})
    payload = json.dumps(_feed_doc()).encode()
    monkeypatch.setattr(feed, "fetch",
                        lambda url, proxy="": (payload, _sig(priv, "k", payload)))
    doc = feed.load("http://x/strata-feed.json", last_sequence=100)
    assert doc["sequence"] == 149
    assert doc["_key_id"] == "k"
