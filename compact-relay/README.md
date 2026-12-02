# compact-relay

For sessions where you hand a job off and walk away. When the context grows, the mod asks the model to finish its small step, compacts between turns, then sends one "continue" message so the session does not sit idle. Every compaction of the main conversation also gets a keep-list instruction.

## What it does
1. **Saves your input**: only prompts a person typed (terminal or remote client) are appended verbatim to `<data dir>/<session id>.md`. The last 10 entries are kept, 200k chars total (one entry up to 20k). Lines starting with `[auto-resume]`, slash commands and notifications are not person input.
2. **Person input cancels a pending yield** at once; a running compaction cycle stops at its next checkpoint and no resume line is sent.
3. **Away detection**: if a prompt contains a hand-off word ("going home", "on your own", "until done" ...), a small model (haiku) is asked yes/no whether the user is leaving. On failure a conservative regex decides. A later plain terminal prompt (after a 3 minute grace window) switches away mode off; remote prompts can switch it on but never off.
4. **Yield request**: when away and the context is over the threshold, a note is appended to a tool result asking the model to end its turn with the exact last line `[compact-relay ready]`. Re-asked every 50k more tokens if ignored.
5. **Compaction**: only if the turn ended with that exact marker line, 1.5 s later, up to 3 tries 30 s apart. A toast reports `Context compacted (unattended): 312k tokens`.
6. **Resume**: one `[auto-resume]` message is submitted afterwards (retried once; a toast on failure). If the resumed turn ends with no tool call and no marker, one nudge is sent.
7. **Keep-list**: every main-conversation compaction gets a `[compact-relay keep]` instruction (task, progress, next steps, files, background tasks, pending decisions, constraints, collaborators). Subagent compactions are untouched.

## Settings
Constants at the top of `hooks/register.ts`: `MIN_FRACTION` 0.25 x window / `MIN_TOKENS` 150,000 (larger wins), `MIN_GROWTH` 100,000 over the post-compaction baseline, `REASK_GROWTH` 50,000, `GRACE_MS` 3 min, `COMPACT_DELAY_MS`, `RETRY_MS`, `MAX_TRIES`. The candidate/fallback regexes and the classifier prompt are English; edit them for other languages.

Data (`<session id>.md`, `log.txt`) goes to `$COMPACT_RELAY_DIR`, else `%LOCALAPPDATA%/compact-relay` or `$XDG_DATA_HOME/compact-relay`. With none set, saving and logging are skipped.

Test overrides (env): `COMPACT_RELAY_TEST_MIN_TOKENS`, `COMPACT_RELAY_TEST_MIN_GROWTH`, `COMPACT_RELAY_TEST_FORCE_ON=1`.

## Limits
Saying "build this" without any leave-taking is treated as chat. If the model does not write the marker, nothing is compacted (the safe side). Esc between turns is invisible to the mod.

Test: `claude plugin test .` (63 tests).

Install: `claude plugin install compact-relay@claude-code-mods` (after adding this repo as a marketplace, see the root README).
