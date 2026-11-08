# Understanding vs cost: metric definitions

These are the numbers shown in the city view's top-left panel. Every metric is a pure function of the side files
in `STATE_DIR/groundwork_<session>/` (`events.jsonl`, `history.json`, `editor_events.jsonl`), computed in
`editor/src/game/metrics.ts`. Nothing here calls a model. The per-turn inputs are written by `agent_core/main.py`
in `_after()`, after the reply is printed, so they never delay the first output.

**Cost covers prompting only, not Groundwork's teaching.** It counts the calls that answer the user's request
(persona reader, fixer, reviewer). Groundwork's own teaching calls (the tutor/walkthrough and the Mayor/observer)
are our cost, not the user's, and are never counted.

The one-line definitions in quotes below are shown in the HUD word for word; a unit test
(`editor/test/metrics.test.ts`) fails if they drift apart from this file.

## Inputs (one `turn` line in `events.jsonl` per user message)

| Field | Written by | Meaning |
|---|---|---|
| `tokens` | `main.prompting_metrics` | `{role: {in, out, cost_usd_est}}` for roles `persona`, `fixer`, `reviewer`, from the Agents SDK run results' `context_wrapper.usage` |
| `tokens_in`, `tokens_out` | same | sums over those roles |
| `cost_usd_est` | same | `sum(tokens x price)` using `PRICES_PER_1M_USD` in `agent_core/config.py` (USD per 1M tokens, per model name; **estimates**, unknown models use the `default` row) |
| `ai_lines_changed` | `tools.py` edit tools | `{file: {added, removed}}`, counted with `difflib` inside `edit_file`, `write_file`, `delete_file`, `restore_file` |
| `specificity` | `agent_core/specificity.py` | `{score, names_real_symbol, has_error, expected_vs_actual, has_hypothesis, has_constraint}` |
| `pasted_code_lines`, `prompt_chars` | same | size of pasted code (inside ``` fences, or runs of 3+ code-looking lines) and of the message |
| `previous_check`, `asked_question`, `files_read`, `files_changed`, `tests`, `intent` | existing | as before |

Notation: `lines(f, t)` = `added + removed` for file `f` in turn `t`.

## Coverage (Population)

> "Share of the AI-changed lines you have shown you understand: understood AI lines / AI lines changed."

```
coverage = understood / changed            (shown as n/a when changed = 0)
changed    = sum over turns t, files f of lines(f, t)
understood = sum over chunks (f, t) of lines(f, t) x credit(f, t)
```

Each `(file, turn)` with AI lines is a **chunk** with a `credit` between 0 and 1:

1. A new chunk starts at **0**, unless its turn asked no check question (`asked_question = false`) and its last test
   run passed. Then it starts at **0.5**, so engineers, who get few checks, are not penalised for tested fixes.
2. The check question asked at turn `k` covers the files turn `k` read or changed. The next turn's
   `previous_check` grades the answer: `correct` → **1**, `partly` → **0.5**, `wrong` / `not_answered` / skipped →
   no change. A graded answer raises (never lowers) the credit of every chunk of a covered file from turns `<= k`.
3. Lines changed in a file after its check passed form a new chunk at 0: new code needs a new check.

Edge cases: turns logged before this feature (no `ai_lines_changed`) count 0 lines. Lines in test files count like
any other AI line. A fixer run that crashed or timed out records its line changes, but its token usage may be
missing (the cost is then an underestimate).

## Debt (Pollution)

> "AI-changed lines you have not yet shown you understand: AI lines changed minus understood AI lines."

```
debt = changed - understood
```

Debt per district (top-level folder of the file, `(root)` for files at the top) drives the smog. Fires are separate:
in strict mode a skipped or unanswered check question sets that exchange's building on fire, and the next correct
answer puts out the oldest fire.

## Cost (Treasury)

> "Estimated prompting cost this session, for the calls that answer your requests (not Groundwork's teaching)."

```
cost = sum over turns of cost_usd_est
```

Shown in USD to 4 decimals and always labelled "est.": prices are list-price estimates for the gateway aliases.

## Efficiency

> "Estimated prompting cost per AI line you understood: cost / understood AI lines."

```
cost_per_understood_line = cost / understood      (n/a when understood = 0)
```

Road quality follows it: below $0.02 per line the town gets paved roads with power lines, below $0.08 paved roads,
otherwise (or n/a) dirt tracks.

## Specificity (Approval)

> "How specific your recent messages were: mean prompt specificity (0-5) over your last 10 messages."

One point for each feature present in the message (pattern based, `agent_core/specificity.py`):

| Feature | True when the message... |
|---|---|
| `names_real_symbol` | names a file path, function or class that exists in WORKSPACE (paths checked on disk; identifiers searched as `def`/`class`/`function`/... definitions in source files) |
| `has_error` | contains error text: a traceback, an `...Error`/`...Exception` name, `error:`, an exit code, a failed assertion |
| `expected_vs_actual` | says what should happen and what happens instead ("instead of", "expected ... got", "should ... but") |
| `has_hypothesis` | offers a guess at the cause ("I think", "maybe it's", "probably", "I suspect") |
| `has_constraint` | sets a limit: "smallest fix", "don't touch", "leave X alone", "keep the API", or names a path the persona reader recorded as off-limits |

```
specificity = mean(score) over the last 10 turns that have a score     (n/a when none)
trend       = mean(last 5 scores) - mean(the up to 5 scores before those)   (n/a with fewer than 6 scores)
```

Below 2.5 the town shows grumbling citizens, asking for whatever is most often missing.

## Tips

Rules on the user's own logs. A tip is shown only when the behaviour it suggests is not already there:

| Tip | Shown when | Not shown when |
|---|---|---|
| Start a new chat and bring context in a notes file (+ "Save session notes") | 12+ turns, or 6+ turns and the mean `tokens_in` of the last 3 turns is 1.5x that of the first 3 | the session is short and tokens per turn are flat |
| Say what you usually leave out (+ your last prompt rewritten) | specificity < 2.5; lists only features missing from at least half of the last 10 messages | no feature is missing that often |
| Reference the file path instead of pasting code | a message in the last 5 pasted 15+ lines of code | messages that paste nothing |
| A faster, cheaper model is enough for explanation-only questions | 3+ of the last 6 turns were explain/question/hints with no edits | most turns edit code |
| Re-open the walkthrough | the same file was read for explain/question turns 3+ times | each file was asked about fewer than 3 times |

"Save session notes" writes a markdown summary (files, decisions, open questions) to a folder the user picks in VS
Code's save dialog, for example an Obsidian vault. The editor writes it, never the agent, and never into WORKSPACE.
