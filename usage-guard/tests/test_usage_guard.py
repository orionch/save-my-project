"""Tests for usage-guard. Run: python -m pytest usage-guard/tests -q
Each test uses a fake temp dir and fake home, writes rate_limits.json there and runs the hook
(or the status line) as a child process. No network."""
import importlib.util
import json
import os
import subprocess
import sys
import time

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOK = os.path.join(ROOT, "hooks", "usage_guard.py")
STATUS = os.path.join(ROOT, "statusline", "statusline.py")
NOW = time.time()


def win(pct, rs_in=86400 * 3, ob_ago=10):
    return {"used_percentage": pct, "resets_at": NOW + rs_in, "observed_at": NOW - ob_ago}


class Env:
    def __init__(self, base):
        self.tmp = str(base / "tmp")
        self.home = str(base / "home")
        os.makedirs(os.path.join(self.tmp, "claude-statusline"))
        os.makedirs(self.home)
        self.cache = os.path.join(self.tmp, "claude-statusline", "rate_limits.json")

    def env(self, extra=None):
        e = dict(os.environ, TEMP=self.tmp, TMP=self.tmp, TMPDIR=self.tmp,
                 HOME=self.home, USERPROFILE=self.home)
        for k in ("CLAUDE_CONFIG_DIR", "USAGE_GUARD_CONFIG", "USAGE_GUARD_STATUSLINE_NEXT"):
            e.pop(k, None)
        e.update(extra or {})
        return e

    def put(self, cache=None, raw=None):
        if raw is not None:
            with open(self.cache, "w") as f:
                f.write(raw)
        elif cache is not None:
            with open(self.cache, "w") as f:
                json.dump(cache, f)

    def run(self, cache, ev, tool="Bash", tin=None, sid="S1", extra=None, raw=None):
        self.put(cache, raw)
        d = {"hook_event_name": ev, "session_id": sid, "cwd": self.home, "tool_name": tool, "tool_input": tin or {}}
        r = subprocess.run([sys.executable, HOOK], input=json.dumps(d).encode(),
                           capture_output=True, env=self.env(extra), timeout=20)
        assert r.returncode == 0
        return r.stdout.decode("utf-8", "replace")


@pytest.fixture
def ug(tmp_path):
    return Env(tmp_path)


def deny(out):
    return '"deny"' in out


C99 = {"seven_day": win(99)}
C97 = {"seven_day": win(97)}


def test_no_cache_passes(ug):
    assert ug.run(None, "PreToolUse") == ""


def test_broken_cache_passes(ug):
    assert ug.run(None, "PreToolUse", raw="{broken") == ""


def test_50_percent_silent(ug):
    assert ug.run({"seven_day": win(50), "five_hour": win(10, 3600)}, "PostToolUse") == ""


def test_97_warns_once_per_session(ug):
    o1 = ug.run(C97, "PostToolUse", sid="A")
    o2 = ug.run(C97, "PostToolUse", sid="A")
    assert "additionalContext" in o1 and "save your state" in o1
    assert o2 == ""
    assert "additionalContext" in ug.run(C97, "UserPromptSubmit", sid="B")


def test_97_does_not_block(ug):
    assert not deny(ug.run(C97, "PreToolUse"))


def test_99_denies_bash_outside_allow(ug):
    assert deny(ug.run(C99, "PreToolUse", "Bash", {"command": "ls"}))
    ug.put(C99)
    cfg = os.path.join(ug.tmp, "cfg.json")
    with open(cfg, "w") as f:
        json.dump({"allow_cmd_regex": ["save_notes\\.sh"]}, f)
    x = {"USAGE_GUARD_CONFIG": cfg}
    assert not deny(ug.run(C99, "PreToolUse", "Bash", {"command": "./save_notes.sh now"}, extra=x))
    assert deny(ug.run(C99, "PreToolUse", "Bash", {"command": "rm -rf build"}, extra=x))


def test_99_denies_agent_allows_read(ug):
    assert deny(ug.run(C99, "PreToolUse", "Agent", {}))
    assert not deny(ug.run(C99, "PreToolUse", "Read", {"file_path": "/x.py"}))
    assert not deny(ug.run(C99, "PreToolUse", "SendMessage", {}))


def test_99_write_under_save_root(ug):
    root = os.path.join(ug.home, "notes")
    cfg = os.path.join(ug.tmp, "cfg.json")
    with open(cfg, "w") as f:
        json.dump({"save_roots": ["~/notes"]}, f)
    x = {"USAGE_GUARD_CONFIG": cfg}
    assert not deny(ug.run(C99, "PreToolUse", "Write", {"file_path": os.path.join(root, "a.md")}, extra=x))
    assert deny(ug.run(C99, "PreToolUse", "Write", {"file_path": os.path.join(ug.home, "code", "x.py")}, extra=x))
    assert deny(ug.run(C99, "PreToolUse", "Write", {"file_path": root + "2" + os.sep + "a.md"}, extra=x))


def test_99_write_to_project_memory_dir(ug):
    p = os.path.join(ug.home, ".claude", "projects", "proj", "memory", "x.md")
    assert not deny(ug.run(C99, "PreToolUse", "Edit", {"file_path": p}))


def test_deny_regex_beats_allow(ug):
    cfg = os.path.join(ug.tmp, "cfg.json")
    with open(cfg, "w") as f:
        json.dump({"allow_cmd_regex": ["save_notes"], "deny_cmd_regex": ["\\bgit\\s+push\\b"]}, f)
    x = {"USAGE_GUARD_CONFIG": cfg}
    assert not deny(ug.run(C99, "PreToolUse", "Bash", {"command": "save_notes"}, extra=x))
    assert deny(ug.run(C99, "PreToolUse", "Bash", {"command": "save_notes && git push"}, extra=x))


def test_99_first_post_announces_block(ug):
    assert "Block threshold" in ug.run(C99, "PostToolUse", sid="A")


def test_stale_observation_ignored(ug):
    assert not deny(ug.run({"seven_day": win(99, ob_ago=2400)}, "PreToolUse"))


def test_already_reset_ignored(ug):
    assert not deny(ug.run({"seven_day": win(99, rs_in=-10)}, "PreToolUse"))


def test_five_hour_soon_reset_ignored(ug):
    assert not deny(ug.run({"five_hour": win(99, rs_in=3600)}, "PreToolUse"))
    assert deny(ug.run({"five_hour": win(99, rs_in=3 * 3600)}, "PreToolUse"))


def test_credits_switch_disables(ug):
    assert deny(ug.run(C99, "PreToolUse"))
    d = os.path.join(ug.tmp, "claude-usage-guard")
    os.makedirs(d, exist_ok=True)
    sw = os.path.join(d, "credits_open.json")
    with open(sw, "w") as f:
        json.dump({"until": NOW + 3600}, f)
    assert not deny(ug.run(C99, "PreToolUse"))
    assert ug.run(C99, "PostToolUse", sid="Z") == ""
    with open(sw, "w") as f:
        json.dump({"until": NOW - 5}, f)
    assert deny(ug.run(C99, "PreToolUse"))


def test_credits_switch_writable_while_blocked(ug):
    p = os.path.join(ug.tmp, "claude-usage-guard", "credits_open.json")
    assert not deny(ug.run(C99, "PreToolUse", "Write", {"file_path": p}))


# ---- status line ----

def load_status():
    spec = importlib.util.spec_from_file_location("ug_statusline", STATUS)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def run_status(ug, payload, extra=None):
    r = subprocess.run([sys.executable, STATUS], input=json.dumps(payload).encode(),
                       capture_output=True, env=ug.env(extra), timeout=20)
    assert r.returncode == 0
    return r.stdout.decode("utf-8")


def test_statusline_writes_cache_and_prints(ug):
    out = run_status(ug, {"session_id": "s1", "rate_limits": {
        "five_hour": {"used_percentage": 42, "resets_at": NOW + 7200},
        "seven_day": {"used_percentage": 63, "resets_at": NOW + 86400}}})
    assert "5h 42%" in out and "7d 63%" in out and "resets" in out
    with open(ug.cache) as f:
        assert json.load(f)["seven_day"]["used_percentage"] == 63


def test_statusline_merge_keeps_newest(ug):
    m = load_status()
    cache = {}
    a = {"seven_day": {"used_percentage": 50, "resets_at": 1000000}}
    b = {"seven_day": {"used_percentage": 60, "resets_at": 1000000}}
    assert m.merge_seen(cache, a, "s1", 100)
    assert m.merge_seen(cache, b, "s2", 200)            # new session: higher usage in same window wins
    assert cache["seven_day"]["used_percentage"] == 60
    low = {"seven_day": {"used_percentage": 40, "resets_at": 1000000}}
    m.merge_seen(cache, low, "s3", 300)
    assert cache["seven_day"]["used_percentage"] == 60  # a stale lower first-seen value does not win
    nxt = {"seven_day": {"used_percentage": 5, "resets_at": 1000000 + 604800}}
    m.merge_seen(cache, nxt, "s1", 400)                  # s1 saw a new value: a new window replaces it
    assert cache["seven_day"]["used_percentage"] == 5
    assert cache["seven_day"]["observed_at"] == 400


def test_statusline_replay_ignored(ug):
    m = load_status()
    cache = {}
    seen = {"seven_day": {"used_percentage": 50, "resets_at": 1000000}}
    m.merge_seen(cache, seen, "s1", 100)
    assert not m.merge_seen(cache, seen, "s1", 900)      # same input again = replay
    assert cache["seven_day"]["observed_at"] == 100


def test_statusline_next_command_appended(ug):
    cmd = '"%s" -c "print(\'hello\')"' % sys.executable
    out = run_status(ug, {"session_id": "s1", "rate_limits": {
        "seven_day": {"used_percentage": 10, "resets_at": NOW + 86400}}},
        extra={"USAGE_GUARD_STATUSLINE_NEXT": cmd})
    assert out.startswith("hello | ") and "7d 10%" in out
