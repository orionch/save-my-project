# save-my-project

Claude Code mods that keep long sessions from losing work: compact early, save before the usage limit, keep the transcript readable.

One folder per mod, each with `.claude-plugin/plugin.json`, `hooks/` and `tests/` (diff-oneline and compact-relay also have `contract/` state types).

| Mod | What it does |
|---|---|
| [`diff-oneline`](diff-oneline/) | Compact tool rows and diffs. |
| [`compact-relay`](compact-relay/) | Early context compaction for hand-off (unattended) sessions. |
| [`usage-guard`](usage-guard/) | Saves state at 97% of the usage limit, blocks non-saving tools at 99%. |

## diff-oneline
- **Before**: every tool call prints a multi-line block (command, output, full diff).
- **After**: one line per call: `● Bash  list the folder`; errors add their first line; Edit/Write rows end with `· +3 -1` or `· new file, 12 lines`. `/tools` toggles back to the full view.

## compact-relay
- **Before**: a long job you leave running fills the context, the engine compacts at a bad moment (or not at all), and the session may stall.
- **After**: when you hand work off ("going home, finish it on your own"), the model is asked to end a small step with a marker line, the mod compacts between turns, then sends a resume message. Your recent instructions are saved to a file the summary points back to, and every compaction gets a keep-list instruction. Any input from you cancels a pending compaction. See its README for details and settings.

## usage-guard
- **Before**: you hit the 5-hour or weekly usage limit mid-task and the session stops with nothing saved about where it was.
- **After**: at 97% the model is asked once to stop and save its state (progress notes, hand-off file); at 99% every tool is denied except saving ones (read/search, Write/Edit under your save folders, commands you whitelist). Needs a one-line `statusLine` setting; see its README.

## Install
Requires a Claude Code version with plugin support (checked against 2.1.334).

Load one mod for a single session (flag listed in `claude --help`):

    claude --plugin-dir ./diff-oneline

Or add this repo as a local marketplace (`.claude-plugin/marketplace.json`) and install from it:

    claude plugin marketplace add ./path/to/save-my-project
    claude plugin install diff-oneline@save-my-project
    claude plugin install compact-relay@save-my-project
    claude plugin install usage-guard@save-my-project

From GitHub: `claude plugin marketplace add orionch/save-my-project`

## Tests
From a mod folder:

    claude plugin test .
    claude plugin validate .

Results when this repo was assembled: diff-oneline 10 pass / 0 fail, compact-relay 63 pass / 0 fail. No `npm install` is needed; the test runner is built into Claude Code.

usage-guard is plain Python (standard library only); its tests use pytest:

    python -m pytest usage-guard/tests -q

Result: 20 passed.

## License
MIT, see [LICENSE](LICENSE).

## 한국어
Claude Code 모드(플러그인) 모음입니다. `diff-oneline`은 도구 호출을 한 줄로 줄여 보여 주고 diff를 `+추가 -삭제`로 요약하며(`/tools`로 전체 보기 전환), `compact-relay`는 작업을 맡기고 자리를 비운 세션에서 문맥을 미리 압축하고 작업을 자동으로 이어 가게 합니다. 설치는 `claude --plugin-dir ./diff-oneline` 또는 로컬 마켓플레이스(`claude plugin marketplace add <경로>`)로 하고, 시험은 각 폴더에서 `claude plugin test .` 를 실행합니다. `usage-guard`는 사용량 한도 97%에서 모델에게 작업 상태를 저장하라고 한 번 알리고, 99%에서는 저장용 도구 말고는 모두 막습니다. 사용량 기록용 상태줄 스크립트를 `settings.json`의 `statusLine`에 등록해야 하며(자세한 내용은 `usage-guard/README.md`), 시험은 `python -m pytest usage-guard/tests -q` 입니다.
