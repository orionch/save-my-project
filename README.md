# claude-code-mods

Small [Claude Code](https://claude.com/claude-code) mods (plugins with hooks modules). One folder per mod, each with `.claude-plugin/plugin.json`, `hooks/`, `contract/` (state types) and `tests/`.

| Mod | What it does |
|---|---|
| [`diff-oneline`](diff-oneline/) | Compact tool rows and diffs. |
| [`compact-relay`](compact-relay/) | Early context compaction for hand-off (unattended) sessions. |

## diff-oneline
- **Before**: every tool call prints a multi-line block (command, output, full diff).
- **After**: one line per call: `● Bash  list the folder`; errors add their first line; Edit/Write rows end with `· +3 -1` or `· new file, 12 lines`. `/tools` toggles back to the full view.

## compact-relay
- **Before**: a long job you leave running fills the context, the engine compacts at a bad moment (or not at all), and the session may stall.
- **After**: when you hand work off ("going home, finish it on your own"), the model is asked to end a small step with a marker line, the mod compacts between turns, then sends a resume message. Your recent instructions are saved to a file the summary points back to, and every compaction gets a keep-list instruction. Any input from you cancels a pending compaction. See its README for details and settings.

## Install
Requires a Claude Code version with plugin support (checked against 2.1.334).

Load one mod for a single session (flag listed in `claude --help`):

    claude --plugin-dir ./diff-oneline

Or add this repo as a local marketplace (`.claude-plugin/marketplace.json`) and install from it:

    claude plugin marketplace add ./path/to/claude-code-mods
    claude plugin install diff-oneline@claude-code-mods
    claude plugin install compact-relay@claude-code-mods

If published on GitHub: `claude plugin marketplace add <owner>/<repo>`. The `marketplace add` / `install plugin@marketplace` forms come from `claude plugin --help`; I did not run the install step itself.

## Tests
From a mod folder:

    claude plugin test .
    claude plugin validate .

Results when this repo was assembled: diff-oneline 10 pass / 0 fail, compact-relay 63 pass / 0 fail. No `npm install` is needed; the test runner is built into Claude Code.

## License
MIT, see [LICENSE](LICENSE).

## 한국어
Claude Code 모드(플러그인) 모음입니다. `diff-oneline`은 도구 호출을 한 줄로 줄여 보여 주고 diff를 `+추가 -삭제`로 요약하며(`/tools`로 전체 보기 전환), `compact-relay`는 작업을 맡기고 자리를 비운 세션에서 문맥을 미리 압축하고 작업을 자동으로 이어 가게 합니다. 설치는 `claude --plugin-dir ./diff-oneline` 또는 로컬 마켓플레이스(`claude plugin marketplace add <경로>`)로 하고, 시험은 각 폴더에서 `claude plugin test .` 를 실행합니다.
