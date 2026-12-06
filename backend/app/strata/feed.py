"""Strata 官方签名更新头（strata-feed.json + .sig）的拉取、验签与选包。

签名格式与上游一致：.sig 是 JSON {"alg":"ed25519","key_id":"…","value":"<b64 64B>"}，
覆盖 feed 文件原始字节。受信任公钥内置（来源：strata-control 0.1.75.2 的
strata_control/update_keys.json），测试可 monkeypatch TRUSTED_KEYS。
"""
import base64
import datetime as dt
import json
import urllib.request

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from . import net

FEED_TIMEOUT = 15
USER_AGENT = "a4agent"

# key_id -> 32 字节公钥（ed25519）
TRUSTED_KEYS: dict[str, bytes] = {
    "5d1bc23abbeffd0d":
        base64.b64decode("KjnXZB0T1r3dmBNot8h+c4rTicRtllg1LH9fUlTw4ZY="),
}


class FeedError(Exception):
    """feed 不可信、过期、降级或无法读取。"""


def _open(url: str, proxy: str = ""):
    return net.open_url(url, FEED_TIMEOUT, proxy=proxy,
                        headers={"User-Agent": USER_AGENT})


def read_bytes(url: str, proxy: str = "") -> bytes:
    try:
        with _open(url, proxy) as resp:
            return resp.read()
    except OSError as e:
        raise FeedError(f"无法读取更新源：{e}") from None


def fetch(url: str, proxy: str = "") -> tuple[bytes, bytes]:
    """返回 (feed 原始字节, 签名文件原始字节)。"""
    payload = read_bytes(url, proxy)
    signature = read_bytes(url + ".sig", proxy)
    return payload, signature


def verify_signature(payload: bytes, sig_bytes: bytes,
                     trusted: dict | None = None) -> str:
    """校验 detached 签名，返回签名的 key_id；失败抛 FeedError。"""
    trusted = TRUSTED_KEYS if trusted is None else trusted
    if not trusted:
        raise FeedError("本版本没有内置任何更新公钥，拒绝更新")
    try:
        sig = json.loads(sig_bytes.decode("utf-8-sig"))
    except (ValueError, UnicodeError):
        raise FeedError("签名文件不是合法 JSON") from None
    if not isinstance(sig, dict) or sig.get("alg") != "ed25519":
        raise FeedError("签名不是 ed25519")
    key_id = sig.get("key_id")
    public = trusted.get(key_id) if isinstance(key_id, str) else None
    if public is None:
        raise FeedError(f"签名所用公钥不受信任：{key_id!r}")
    try:
        raw = base64.b64decode(str(sig.get("value") or ""), validate=True)
    except (ValueError, TypeError):
        raise FeedError("签名值不是合法 base64") from None
    try:
        Ed25519PublicKey.from_public_bytes(public).verify(raw, payload)
    except (InvalidSignature, ValueError):
        raise FeedError("签名与内容不匹配") from None
    return key_id


def parse(payload: bytes) -> dict:
    try:
        feed = json.loads(payload.decode("utf-8-sig"))
    except (ValueError, UnicodeError):
        raise FeedError("更新源不是合法 JSON") from None
    if not isinstance(feed, dict) or "schema_version" not in feed:
        raise FeedError("更新源结构异常")
    return feed


def check_guards(feed: dict, last_sequence: int | None = None) -> None:
    """过期与重放（降级）检查。"""
    expires = feed.get("expires_at")
    if isinstance(expires, str) and expires:
        try:
            when = dt.datetime.fromisoformat(expires.replace("Z", "+00:00"))
        except ValueError:
            when = None
        if when is not None and when < dt.datetime.now(dt.timezone.utc):
            raise FeedError(f"更新源已于 {expires} 过期，未下载任何内容")
    if last_sequence is not None and isinstance(feed.get("sequence"), int) \
            and feed["sequence"] < last_sequence:
        raise FeedError(
            f"更新源比本机已接受过的更旧（sequence {feed['sequence']} < "
            f"{last_sequence}），拒绝重放")


def load(url: str, last_sequence: int | None = None,
         trusted: dict | None = None, proxy: str = "") -> dict:
    payload, sig = fetch(url, proxy)
    key_id = verify_signature(payload, sig, trusted)
    feed = parse(payload)
    check_guards(feed, last_sequence)
    feed["_key_id"] = key_id
    return feed


def version_tuple(text: str) -> tuple:
    """'0.1.75.1' -> (0, 1, 75, 1)；无法解析返回 ()。"""
    try:
        return tuple(int(p) for p in str(text).split("."))
    except (ValueError, TypeError):
        return ()


def newer(a: str, b: str) -> bool:
    """a 是否比 b 新（数值比较）。"""
    ta, tb = version_tuple(a), version_tuple(b)
    return bool(ta) and bool(tb) and ta > tb


def asset_url(feed_url: str, name: str) -> str:
    return feed_url.rsplit("/", 1)[0] + "/" + name


def pick_control(feed: dict) -> dict | None:
    control = feed.get("control") or {}
    version = str(control.get("version") or "")
    for entry in control.get("packages") or []:
        if entry.get("platform") == "windows-x86_64":
            return {"version": version,
                    "asset": entry.get("url") or "",
                    "size": int(entry.get("size") or 0),
                    "sha256": str(entry.get("sha256") or "")}
    return None


def pick_engine(feed: dict, driver_major: int,
                prefer_variant: str = "cuda12") -> dict | None:
    """选 q4_lite × windows × cuda 引擎包；变体优先 cuda12，其次任一满足驱动。"""
    entries = [e for e in (feed.get("shape_engines") or {}).get("packages") or []
               if e.get("shape") == "q4_lite"
               and e.get("platform") == "windows-x86_64"
               and e.get("backend") == "cuda"]
    def driver_ok(e) -> bool:
        need = (e.get("min_driver") or {}).get("nvidia")
        try:
            return driver_major >= int(str(need).split(".")[0])
        except (ValueError, TypeError):
            return True
    ok = [e for e in entries if driver_ok(e)]
    if not ok:
        return None
    ok.sort(key=lambda e: (e.get("variant") != prefer_variant,))
    e = ok[0]
    return {"shape": e.get("shape"), "variant": e.get("variant") or "",
            "version": str(e.get("version") or ""),
            "asset": e.get("url") or "",
            "size": int(e.get("size") or 0),
            "sha256": str(e.get("sha256") or ""),
            "min_driver": (e.get("min_driver") or {}).get("nvidia")}


def nvidia_driver_major() -> int:
    """当前 NVIDIA 驱动大版本；探测失败返回 0（不满足任何 min_driver）。"""
    try:
        from ..llama import gpu as llama_gpu
        best = llama_gpu.best()
        return int(str(best.driver_version).split(".")[0]) if best else 0
    except Exception:
        return 0
