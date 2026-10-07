"""SoreCrawling wire-action guard for x-tweet-fetcher.

Inactive unless SORC_X_WIRE_STATE is set. The guard accounts actual upstream
HTTP/browser navigations rather than CLI wrapper invocations. State contains
timestamps and action kinds only; URLs, cookies, tokens, and credentials are
never persisted.
"""
from __future__ import annotations

import json
import os
import secrets
import time
from pathlib import Path

from .exceptions import LocalCircuitBreaker


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, str(default)))
    except (TypeError, ValueError):
        return default


def _state_path() -> Path | None:
    raw = os.environ.get("SORC_X_WIRE_STATE", "").strip()
    return Path(raw) if raw else None


def _lock_path(state: Path) -> Path:
    return state.with_suffix(state.suffix + ".lock")


def _atomic_json(path: Path, obj: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp-{os.getpid()}-{secrets.token_hex(5)}")
    payload = json.dumps(obj, ensure_ascii=True, indent=2)
    with open(tmp, "x", encoding="utf-8") as fh:
        fh.write(payload)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)


def _read_state(path: Path) -> dict:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            raise ValueError("not object")
        events = raw.get("events")
        if not isinstance(events, list):
            events = []
        return {"schemaVersion": 1, "events": events, "lastSignal": raw.get("lastSignal")}
    except Exception:
        return {"schemaVersion": 1, "events": [], "lastSignal": None}


def _acquire_lock(lock: Path, timeout_s: float = 5.0) -> None:
    deadline = time.monotonic() + timeout_s
    lock.parent.mkdir(parents=True, exist_ok=True)
    while True:
        try:
            fd = os.open(str(lock), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            try:
                os.write(fd, f"{os.getpid()} {time.time()}".encode("ascii"))
                os.fsync(fd)
            finally:
                os.close(fd)
            return
        except FileExistsError:
            stale = False
            try:
                parts = lock.read_text(encoding="ascii", errors="ignore").split()
                stamp = float(parts[1]) if len(parts) > 1 else 0.0
                stale = time.time() - stamp > 30.0
            except Exception:
                stale = True
            if stale:
                tomb = lock.with_name(f"{lock.name}.stale-{os.getpid()}-{secrets.token_hex(4)}")
                try:
                    os.replace(lock, tomb)
                    try:
                        tomb.unlink(missing_ok=True)
                    except Exception:
                        pass
                    continue
                except FileNotFoundError:
                    continue
                except PermissionError:
                    pass
            if time.monotonic() >= deadline:
                raise LocalCircuitBreaker("wire guard lock timeout")
            time.sleep(0.025)


def _release_lock(lock: Path) -> None:
    try:
        lock.unlink(missing_ok=True)
    except Exception:
        pass


def _jitter() -> None:
    if os.environ.get("SORC_X_WIRE_DISABLE_DELAYS") == "1":
        return
    lo = max(0, _env_int("SORC_X_WIRE_MIN_DELAY_MS", 1000))
    hi = max(lo, _env_int("SORC_X_WIRE_MAX_DELAY_MS", 5000))
    span = hi - lo + 1
    delay_ms = lo + (secrets.randbelow(span) if span > 1 else 0)
    if delay_ms:
        time.sleep(delay_ms / 1000.0)


def before_wire(kind: str = "upstream_request") -> dict:
    """Account and pace one actual upstream action before it is executed."""
    state_path = _state_path()
    if state_path is None:
        return {"active": False}

    _jitter()
    lock = _lock_path(state_path)
    soft_1m = max(0, _env_int("SORC_X_WIRE_SOFT_PER_MINUTE", 10))
    hard_1m = max(1, _env_int("SORC_X_WIRE_HARD_PER_MINUTE", 20))
    hard_10m = max(1, _env_int("SORC_X_WIRE_HARD_PER_10_MINUTES", 120))

    while True:
        _acquire_lock(lock)
        wait_s = 0.0
        try:
            now_ms = int(time.time() * 1000)
            state = _read_state(state_path)
            events = []
            for event in state.get("events", []):
                if isinstance(event, dict):
                    at = int(event.get("at", 0) or 0)
                    ekind = str(event.get("kind", "upstream_request"))
                else:
                    at = int(event or 0)
                    ekind = "upstream_request"
                if at and now_ms - at < 600_000:
                    events.append({"at": at, "kind": ekind})
            minute = [e for e in events if now_ms - e["at"] < 60_000]

            if len(minute) >= hard_1m:
                state = {
                    "schemaVersion": 1,
                    "events": events,
                    "lastSignal": {
                        "type": "LOCAL_CIRCUIT_BREAKER",
                        "window": "1m",
                        "count": len(minute),
                        "limit": hard_1m,
                        "at": now_ms,
                    },
                }
                _atomic_json(state_path, state)
                raise LocalCircuitBreaker(f"wire budget 1m {len(minute)}/{hard_1m}")
            if len(events) >= hard_10m:
                state = {
                    "schemaVersion": 1,
                    "events": events,
                    "lastSignal": {
                        "type": "LOCAL_CIRCUIT_BREAKER",
                        "window": "10m",
                        "count": len(events),
                        "limit": hard_10m,
                        "at": now_ms,
                    },
                }
                _atomic_json(state_path, state)
                raise LocalCircuitBreaker(f"wire budget 10m {len(events)}/{hard_10m}")

            if soft_1m and len(minute) >= soft_1m:
                wait_s = max(0.025, (60_000 - (now_ms - minute[0]["at"]) + 25) / 1000.0)
            else:
                events.append({"at": now_ms, "kind": str(kind)[:80]})
                _atomic_json(state_path, {
                    "schemaVersion": 1,
                    "events": events,
                    "lastSignal": state.get("lastSignal"),
                })
                return {
                    "active": True,
                    "lastMinute": len(minute) + 1,
                    "last10Minutes": len(events),
                }
        finally:
            _release_lock(lock)
        if wait_s:
            time.sleep(wait_s)
