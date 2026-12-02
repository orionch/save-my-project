#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""usage-guard: save your work before the Claude Code usage limit hits.

  PostToolUse / UserPromptSubmit  at warn_pct (97%) or more, once per session and limit window,
                                  inject a "stop and save your state now" context. Also once when
                                  block_pct (99%) is first reached.
  PreToolUse                      at block_pct (99%) or more, deny every tool except saving ones
                                  (read/search tools, Write/Edit under save roots, allowed commands).

Input = the cache written by statusline/statusline.py: <tempdir>/claude-statusline/rate_limits.json
(account-wide values the server sends, integer %).
  - seven_day is always considered. five_hour only when its reset is more than
    five_hour_min_left_h away (if it resets soon, just wait).
  - Observations older than stale_min, or windows already reset, are ignored.
Config = usage_guard.json next to this script, or the file named by env USAGE_GUARD_CONFIG.
Any error = silent pass (exit 0). Standard library only.
"""
import json
import os
import re
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULTS = {
    "warn_pct": 97,
    "block_pct": 99,
    "five_hour_min_left_h": 2,
    "stale_min": 30,
    "allow_tools": ["Read", "Glob", "Grep", "TodoWrite", "SendMessage", "ListAgents", "ToolSearch", "Skill", "TaskStop"],
    "write_tools": ["Write", "Edit", "MultiEdit", "NotebookEdit"],
    "save_roots": [],
    "allow_cmd_regex": [],
    "deny_cmd_regex": [],
}
LABEL = {"five_hour": "5-hour", "seven_day": "7-day"}


def _conf():
    c = dict(DEFAULTS)
    path = os.environ.get("USAGE_GUARD_CONFIG") or os.path.join(HERE, "usage_guard.json")
    try:
        with open(path, encoding="utf-8-sig") as f:
            c.update(json.load(f) or {})
    except Exception:
        pass
    return c


def _tmp():
    t = tempfile.gettempdir()
    if len(t) == 2 and t.endswith(":"):  # "R:" alone would be a relative path
        t += "\\"
    return t


def _cache_path():
    return os.path.join(_tmp(), "claude-statusline", "rate_limits.json")  # same place as statusline.py


def _state_dir():
    return os.path.join(_tmp(), "claude-usage-guard")


def level(conf, now=None, cache=None):
    """-> (pct, window name, resets_at) of the highest usable value, or None."""
    now = time.time() if now is None else now
    if cache is None:
        try:
            with open(_cache_path(), encoding="utf-8") as f:
                cache = json.load(f)
        except Exception:
            return None
    best = None
    for win in ("seven_day", "five_hour"):
        r = cache.get(win) if isinstance(cache, dict) else None
        if not isinstance(r, dict):
            continue
        pct, rs, ob = r.get("used_percentage"), r.get("resets_at"), r.get("observed_at")
        if not isinstance(pct, (int, float)) or not isinstance(rs, (int, float)):
            continue
        if rs <= now:
            continue  # already reset: stale value
        if not isinstance(ob, (int, float)) or now - ob > float(conf["stale_min"]) * 60:
            continue
        if win == "five_hour" and rs - now <= float(conf["five_hour_min_left_h"]) * 3600:
            continue
        if best is None or pct > best[0]:
            best = (float(pct), win, rs)
    return best


def _credit_path():
    return os.path.join(_state_dir(), "credits_open.json")


def credits_open(now=None):
    """Switch file {"until": epoch}: while it is in the future, neither warn nor block."""
    now = time.time() if now is None else now
    try:
        with open(_credit_path(), encoding="utf-8") as f:
            return float(json.load(f).get("until") or 0) > now
    except Exception:
        return False


def _norm(p):
    return os.path.normcase(os.path.abspath(os.path.expanduser(p))) if p else ""


def _save_roots(conf):
    cfg = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".claude")
    roots = [os.path.join(cfg, "projects"), os.path.join(os.path.expanduser("~"), ".claude", "projects")]
    roots += [os.path.expandvars(os.path.expanduser(r)) for r in conf.get("save_roots") or []]
    roots.append(_state_dir())  # so the credits switch can be written while blocked
    return [_norm(r) for r in roots]


def _under(p, root):
    return p == root or p.startswith(root.rstrip("\\/") + os.sep)


def tool_allowed(conf, tool, tin):
    if tool in conf["allow_tools"]:
        return True
    if tool in conf["write_tools"]:
        p = _norm((tin or {}).get("file_path") or (tin or {}).get("notebook_path") or "")
        return bool(p) and any(_under(p, r) for r in _save_roots(conf))
    if tool in ("Bash", "PowerShell"):
        cmd = str((tin or {}).get("command") or "")
        # deny wins: a chained command that merely mentions a saving tool must not ride through
        if any(re.search(rx, cmd, re.IGNORECASE) for rx in conf.get("deny_cmd_regex") or []):
            return False
        return any(re.search(rx, cmd) for rx in conf.get("allow_cmd_regex") or [])
    return False


def _when(ts):
    return time.strftime("%m-%d %H:%M", time.localtime(ts))


def _seen_path(sid):
    return os.path.join(_state_dir(), re.sub(r"[^A-Za-z0-9_-]", "_", sid or "nosid") + ".json")


def _once(sid, key):
    """True the first time this session sees key (and records it). On write failure False (never repeat)."""
    p = _seen_path(sid)
    try:
        with open(p, encoding="utf-8") as f:
            seen = json.load(f)
    except Exception:
        seen = {}
    if key in seen:
        return False
    seen[key] = time.time()
    try:
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p + ".tmp", "w", encoding="utf-8") as f:
            json.dump(seen, f)
        os.replace(p + ".tmp", p)
        return True
    except Exception:
        return False


def warn_text(conf, pct, win, rs, blocked):
    head = "[usage guard] %s usage limit at %d%% (resets %s)." % (LABEL.get(win, win), int(pct), _when(rs))
    if blocked:
        return (head + " Block threshold %d%% reached: only saving tools are allowed now (read/search, Write/Edit under "
                "the allowed save folders, allowed commands). Do not continue the task. Save your progress notes / "
                "hand-off file now, then end the turn. If the user has enabled extra usage, write "
                "{\"until\": %d} to %s to lift the block until this window resets."
                % (int(conf["block_pct"]), int(rs), _credit_path()))
    return (head + " Stop what you are doing and save your state now (progress notes, hand-off file, "
            "what is done and what is next). At %d%% every tool except saving ones is blocked." % int(conf["block_pct"]))


def main():
    try:
        data = json.loads(sys.stdin.buffer.read().decode("utf-8", "replace") or "{}")
    except Exception:
        return
    conf = _conf()
    if credits_open():
        return
    lv = level(conf)
    if lv is None or lv[0] < float(conf["warn_pct"]):
        return
    pct, win, rs = lv
    ev = data.get("hook_event_name") or ""
    blocked = pct >= float(conf["block_pct"])
    if ev == "PreToolUse":
        if blocked and not tool_allowed(conf, data.get("tool_name") or "", data.get("tool_input") or {}):
            sys.stdout.write(json.dumps({"hookSpecificOutput": {
                "hookEventName": "PreToolUse", "permissionDecision": "deny",
                "permissionDecisionReason": warn_text(conf, pct, win, rs, True)}}))
        return
    if ev in ("PostToolUse", "UserPromptSubmit"):
        key = "%s:%d:%s" % (win, int(rs), "block" if blocked else "warn")
        if _once(data.get("session_id"), key):
            sys.stdout.write(json.dumps({"hookSpecificOutput": {
                "hookEventName": ev, "additionalContext": warn_text(conf, pct, win, rs, blocked)}}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
