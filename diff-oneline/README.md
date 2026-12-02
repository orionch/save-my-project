# diff-oneline

Draws each tool row as one line: tool name plus the call's own description (Bash/Agent `description`, else file name, pattern, skill, ...). The result block is hidden; an error shows its first line, a file change shows `+added -removed` or `new file, N lines`. Only the drawing changes; what the model reads is untouched. `/tools` switches the session between this view and the engine's full view. TodoWrite, ExitPlanMode and AskUserQuestion rows are left alone.

Test: `claude plugin test .` (10 tests).

Install: `claude plugin install diff-oneline@claude-code-mods` (after adding this repo as a marketplace, see the root README).
