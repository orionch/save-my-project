# usage-guard

Saves your work before a Claude Code usage limit cuts the session off.

## What it does
- **Before**: you hit the 5-hour or weekly limit in the middle of a task. The session stops with nothing written down about where it was.
- **After**: at 97% the model is told once (per session and limit window) to stop and save its state: "Save your progress notes / hand-off file now". At 99% every tool is denied except saving ones: read and search tools, Write/Edit under your save folders, and shell commands you whitelist. The model finishes the save and ends the turn.

How it works: Claude Code passes `rate_limits` (`five_hour`, `seven_day`: used percentage and reset time) to the status line script. The bundled `statusline.py` caches them in `<tempdir>/claude-statusline/rate_limits.json`, merging across sessions (newest observation wins, lock file, atomic write). The hook reads that cache on `PreToolUse`, `PostToolUse` and `UserPromptSubmit`. Old values (older than `stale_min`) and windows that already reset are ignored, and a 5-hour window that resets within `five_hour_min_left_h` hours is ignored too (just wait). Any error in the hook means it passes silently.

## Install
1. Install the plugin (hooks):

       claude plugin marketplace add ./path/to/save-my-project
       claude plugin install usage-guard@save-my-project

   Or for one session: `claude --plugin-dir ./usage-guard`.

2. **Required**: set the status line yourself in `~/.claude/settings.json`. Plugins cannot set the status line, and without it nothing writes the cache, so the hook never fires:

       {
         "statusLine": {
           "type": "command",
           "command": "python /path/to/usage-guard/statusline/statusline.py"
         }
       }

   To keep an existing status line, set the env var `USAGE_GUARD_STATUSLINE_NEXT` to its command. It gets the same stdin and its output is shown first, followed by ` | 5h 42% · 7d 63% (resets 12-04 10:00)`.

Needs Python 3.8+ (standard library only) on Windows, macOS or Linux, with `python` on the PATH.

## Config
`hooks/usage_guard.json` next to the script, or any file named by env `USAGE_GUARD_CONFIG`. Missing keys use the defaults.

| Key | Default | Meaning |
|---|---|---|
| `warn_pct` | 97 | At or above this, inject the "save now" context once per session and limit window. |
| `block_pct` | 99 | At or above this, deny every tool that is not a saving tool. |
| `five_hour_min_left_h` | 2 | Ignore the 5-hour limit when it resets within this many hours. |
| `stale_min` | 30 | Ignore values observed longer ago than this. |
| `allow_tools` | Read, Glob, Grep, TodoWrite, SendMessage, ListAgents, ToolSearch, Skill, TaskStop | Tools that always pass while blocked. |
| `write_tools` | Write, Edit, MultiEdit, NotebookEdit | Pass only when the file is under a save root. |
| `save_roots` | `[]` | Extra folders for `write_tools`. `~` and environment variables are expanded. `~/.claude/projects` (the per-project memory dirs) and the guard state dir are always allowed. |
| `allow_cmd_regex` | `[]` | Bash/PowerShell commands matching one of these pass while blocked. |
| `deny_cmd_regex` | `[]` | Commands matching one of these are denied even if an allow regex matches (case-insensitive). Use it so a chained command cannot ride along on a saving command. |

## Credits open
If you enable extra usage and want to keep working, tell the model, or write the file yourself:

    <tempdir>/claude-usage-guard/credits_open.json   ->   {"until": 1767225600}

`until` is an epoch time in seconds. While it is in the future the hook neither warns nor blocks. The block message includes the exact path and a suggested value (the end of the current window). The state dir is always writable while blocked.

## Limitations
- The numbers only refresh when some session renders its status line after an API response. If all sessions are idle the cache goes stale and the hook does nothing (by design).
- Values are for the whole account. All sessions on all projects share one budget; the cache is per PC, so other machines are not seen.
- It is a guard rail, not a guarantee: a single long tool call can still cross the limit, and the hook sees whole percents.
- Hook exit is always 0; a broken config or cache silently disables the guard.

## Tests
    python -m pytest usage-guard/tests -q
