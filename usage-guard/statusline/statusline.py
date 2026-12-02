#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""usage-guard status line.

Reads the Claude Code status line JSON on stdin, merges rate_limits (five_hour / seven_day)
into the shared cache <tempdir>/claude-statusline/rate_limits.json, and prints one line,
e.g. "5h 42% . 7d 63% (resets 12-04 10:00)".

A session only gets fresh numbers when it talks to the API, so every session merges what
it saw into one cache file (newest observation wins; lock file + atomic write).

Env USAGE_GUARD_STATUSLINE_NEXT = a command run with the same stdin; its output is shown
first, then " | " and the usage text, so you can keep your existing status line.
"""
import json
import os
import subprocess
import sys
import tempfile
import time

LIMITS = (("five_hour", "5h"), ("seven_day", "7d"))
SHOW_RESET = {"seven_day"}


def cache_path():
    tmp = tempfile.gettempdir()
    if len(tmp) == 2 and tmp.endswith(":"):  # "R:" alone would be a relative path
        tmp += "\\"
    return os.path.join(tmp, "claude-statusline", "rate_limits.json")


def newer(a, b):
    """True if limit record a is fresher than b. Within one window usage only grows;
    a later reset time means a newer window (small jitter is the same window)."""
    if not b:
        return True
    ra, rb = a.get("resets_at") or 0, b.get("resets_at") or 0
    if abs(ra - rb) > 120:
        return ra > rb
    return (a.get("used_percentage") or 0) > (b.get("used_percentage") or 0)


def read_cache(path):
    try:
        with open(path, "rb") as f:
            c = json.loads(f.read().decode("utf-8"))
        return c if isinstance(c, dict) else {}
    except Exception:
        return {}


def merge_seen(cache, seen, sid, now, tx=None):
    """Fold this session's input into cache. An input that differs from this session's previous
    input is a fresh server observation and replaces the global value (even if lower). An unchanged
    input is a replay: ignored, unless the transcript moved (tx = its mtime), which means a new API
    response confirmed the same values: then only the observation time is renewed. A session seen
    for the first time falls back to newer()."""
    changed = False
    by_sid = cache.get("by_sid")
    if not isinstance(by_sid, dict):
        by_sid = {}
    mine = by_sid.get(sid) if sid else None
    if not isinstance(mine, dict):
        mine = {}
    moved = tx is not None and "tx" in mine and mine.get("tx") != tx
    if tx is not None and mine.get("tx") != tx:
        mine["tx"] = tx
        changed = True
    for key, _ in LIMITS:
        rec = seen.get(key) if isinstance(seen, dict) else None
        if not (isinstance(rec, dict) and rec.get("used_percentage") is not None):
            continue
        cur = {"used_percentage": rec.get("used_percentage"), "resets_at": rec.get("resets_at")}
        prev = mine.get(key)
        if prev is None:
            take = newer(cur, cache.get(key))
        else:
            take = prev != cur or moved
        if prev != cur:
            mine[key] = cur
            changed = True
        if take:
            cache[key] = dict(cur, observed_at=now)
            changed = True
    if changed and sid:
        mine["t"] = now
        by_sid[sid] = mine
        for k in [k for k, v in by_sid.items() if not isinstance(v, dict) or now - (v.get("t") or 0) > 86400]:
            del by_sid[k]
        cache["by_sid"] = by_sid
    return changed


def write_cache(path, cache):
    part = "%s.%d.tmp" % (path, os.getpid())
    try:
        with open(part, "wb") as f:
            f.write(json.dumps(cache).encode("utf-8"))
            f.flush()
            os.fsync(f.fileno())
        for i in range(5):
            try:
                os.replace(part, path)
                return
            except OSError:
                if i == 4:
                    raise
                time.sleep(0.02)
    finally:
        try:
            os.remove(part)  # gone after a successful replace; litter if it failed
        except OSError:
            pass


def lock_acquire(lock):
    """Best-effort lock file. A lock older than 2 s is void (holder died). Returns fd or None."""
    for _ in range(30):
        try:
            return os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            try:
                age = time.time() - os.path.getmtime(lock)
                if age > 2 or age < -2:
                    os.remove(lock)
                    continue
            except OSError:
                continue
            time.sleep(0.01)
        except OSError:
            return None
    return None


def merged_limits(seen, sid="", transcript=None):
    path = cache_path()
    cache = read_cache(path)
    if not isinstance(seen, dict) or not seen:
        return cache
    tx = None
    if transcript:
        try:
            tx = os.path.getmtime(transcript)
        except OSError:
            pass
    if merge_seen(json.loads(json.dumps(cache)), seen, sid, time.time(), tx):
        lock = path + ".lock"
        fd = None
        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            fd = lock_acquire(lock)
            cache = read_cache(path)  # re-read under the lock so a parallel update is not lost
            if merge_seen(cache, seen, sid, time.time(), tx):
                write_cache(path, cache)
        except Exception:
            pass
        finally:
            if fd is not None:
                try:
                    os.close(fd)
                    os.remove(lock)
                except OSError:
                    pass
    return cache


def usage_text(cache):
    now = time.time()
    parts = []
    for key, label in LIMITS:
        rec = cache.get(key)
        if not isinstance(rec, dict):
            continue
        reset = rec.get("resets_at")
        if reset and reset <= now:  # window already rolled over
            parts.append("%s 0%%" % label)
            continue
        used = rec.get("used_percentage")
        if isinstance(used, float):
            used = int(used + 0.5)
        text = "%s %s%%" % (label, used)
        if reset and key in SHOW_RESET:
            text += " (resets %s)" % time.strftime("%m-%d %H:%M", time.localtime(reset))
        obs = rec.get("observed_at")
        if isinstance(obs, (int, float)) and now - obs > 600:
            text += " (%dm ago)" % int((now - obs) // 60)
        parts.append(text)
    return " · ".join(parts)


def main():
    raw = sys.stdin.buffer.read()
    try:
        data = json.loads(raw.decode("utf-8") or "{}")
    except Exception:
        data = {}
    usage = ""
    try:
        usage = usage_text(merged_limits(data.get("rate_limits") or {}, data.get("session_id") or "",
                                         data.get("transcript_path")))
    except Exception:
        pass
    line = usage
    nxt = os.environ.get("USAGE_GUARD_STATUSLINE_NEXT")
    if nxt:
        try:
            r = subprocess.run(nxt, shell=True, input=raw, stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL, timeout=10)
            extra = r.stdout.decode("utf-8", "replace").strip()
            if extra:
                line = (extra + " | " + usage) if usage else extra
        except Exception:
            pass
    sys.stdout.buffer.write(line.encode("utf-8"))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
