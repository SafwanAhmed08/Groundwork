# Groundwork

**A coding agent that knows who it's talking to, and makes sure they understand what they ship.**
HackTheBurgh 2026, InstaLily challenge. Official docs: [Agent Contract]([private challenge document removed]) (wins on any conflict) and [Challenge Brief]([private challenge document removed]).

Submissions close **12:00 Sunday 8 November** on `main`.

## What it does

- **Fixes real bugs** with the smallest change, runs the tests, and reports honestly what it changed.
- **Reads the person**: beginner, engineer or vibe coder (our third persona, see `hacktheburgh.yaml`), and changes
  how much it explains, whether it edits or only gives hints, and whether it ends with a check question.
- **In the editor** (for the reviewers): the reply streams into a side panel, the code it talks about is highlighted
  step by step, Pip the buddy reacts, and a city grows as you answer its check questions and fix bugs.

## How one message works

The CLI runs `./agent` once per user message (stdin → stdout, memory in `STATE_DIR`). Inside one run, several
agents built with the OpenAI Agents SDK, using Gemini directly through Google's OpenAI-compatible API, take turns:

```
user message ─▶ ./agent  (prints "On it." / "Let me check." at once: time to first output is scored; not in the editor)
  1. Persona reader  agent_core/persona.py   fast model   who is this, what do they want, may we edit, what's off-limits
  2. Fixer           agent_core/fixer.py     strong model + tools (agent_core/tools.py): list, read, search, edit,
                                             write, delete, run pytest, git diff/log/show
  3. Reviewer        agent_core/reviewer.py  fast model, only if needed: shortens a reply over the persona's word limit,
                                             removes "fixed/done/tests pass" when the tests didn't confirm it
  4. reply printed to stdout
  5. side files in STATE_DIR/groundwork_<session>/ (after the reply, never delaying it):
       history.json  profile.json  events.jsonl  codemap.json (cartographer.py)  steps.json (tutor.py, editor only)
```

Each `events.jsonl` line also logs the **understanding vs cost** inputs: prompting tokens and estimated cost (persona
reader, fixer and reviewer only, never the tutor or Mayor), AI lines changed per file, and prompt specificity
(`agent_core/specificity.py`). The city's top-left panel turns them into coverage, debt, cost per understood line and
tips; exact definitions are in [docs/metrics.md](docs/metrics.md). Editor tests: `cd editor && npm test`.

Guard rails are code, not just prompt: when the user wants hints or explanations the Fixer gets **no edit tools**;
mutation tools also enforce permissions; files the user put off-limits can't be edited; existing data files can't be
overwritten, emptied or deleted without explicit confirmation. Test results identify the exact code revision tested.

## Repository

| Path | What | In the judged image? |
|---|---|---|
| `agent` | Entry point. Prints the first line, then loads `agent_core` | yes |
| `agent_core/` | The agents, tools, memory | yes |
| `requirements-agent.txt` | `openai-agents`, installed to `vendor/` at image build | yes |
| `requirements-acp.txt` | ACP SDK for `./agent --acp` (JetBrains Air), installed to `vendor/` by hand | no |
| `editor/` | VS Code extension: chat panel, highlights, Pip, city | no |
| `release/groundwork-editor-0.0.1.vsix` | The VS Code extension, prebuilt and ready to install | no |
| `config/vscode-settings.json` | The Groundwork settings to paste into VS Code | no |
| `.vscode/` | This repo's VS Code config: F5 launch of the extension, build task, Python env file | no |
| `scripts/try_session.py` | Run a multi-message session locally without Docker | no |
| `docs/pitch/` | Pitch decks (self-contained HTML; `python docs/pitch/build.py` rebuilds them) | no |
| `editor/demo/` | Demo shop used by `npm run demo` | no |

## Running locally

Everything needed to run Groundwork without our machines. Tested on Windows 11 and macOS.

**Editor and tools**

| What | Version we used | Needed for |
|---|---|---|
| Visual Studio Code | 1.145.2 (the extension needs 1.90 or newer) | the editor experience |
| Python | 3.12 (3.11.9 also tested on Windows) | the agent |
| Git | 2.43 | the agent's undo/diff tools; the editor commits each message |
| Node.js / npm | 22.19 / 10.9 | only to rebuild the extension from source |
| JetBrains Air (optional) | with `agent-client-protocol` 0.12.1 | only for `./agent --acp` |

**Plugins / extensions**

| Extension | Version | Where |
|---|---|---|
| Groundwork (ours) | 0.0.1 | `release/groundwork-editor-0.0.1.vsix` (source in `editor/`) |

No third-party VS Code extensions are required. The agent's Python packages are pinned in `requirements-agent.txt`
(`openai-agents` 0.24.0) and installed into `vendor/`; dev tools (pytest) are in `requirements-dev.txt`.

**From a fresh clone**

```bash
git clone <this repo> groundwork && cd groundwork
python3.12 -m venv .venv
source .venv/bin/activate                                   # Windows: .venv\Scripts\activate
pip install -r requirements-dev.txt                         # pytest
python -m pip install --target vendor -r requirements-agent.txt
# Copy .env.example to .env and set MODEL_API_KEY to your own Google AI Studio API key.
python -B -m unittest discover -s tests -v                 # offline regression checks
```

Instead of `.env`, export `MODEL_API_KEY`; environment variables always win over `.env`.
The default endpoint is `https://generativelanguage.googleapis.com/v1beta/openai/`, with
`MODEL_NAME=gemini-3.1-pro-preview` for the fixer and `MODEL_NAME_FAST=gemini-3.8-flash` for the other agents.
These are configurable model IDs, not the old `strong`/`fast` gateway aliases. Use a key issued by the selected
provider; the InstaLily team key cannot authenticate directly to Google. No embedding calls are made.
See [Google's compatibility guide](https://ai.google.dev/gemini-api/docs/openai).

For another OpenAI-compatible API, set `MODEL_BASE_URL` to its API root and both model IDs to models it serves.
Provider paths such as `/v1beta/openai/` are preserved; a bare server URL defaults to `/v1`.
Token-cost metrics are estimates; Gemini 3.8 Flash uses Google's introductory rates through December 2026.
See [Google's pricing](https://ai.google.dev/gemini-api/docs/pricing) for current rates and long-context tiers.

**Start a session**

1. *From the terminal* (one process per message; the same `SESSION_ID` continues the conversation):
   ```bash
   export WORKSPACE=/path/to/a/git/project STATE_DIR=/tmp/groundwork-state SESSION_ID=demo
   echo "Why does a declined card show a blank page?" | python agent
   echo "Fix it, smallest change please." | python agent
   ```
   PowerShell: `$env:WORKSPACE="C:\path\to\project"; $env:STATE_DIR="$env:TEMP\groundwork-state"; $env:SESSION_ID="demo"`
   then `"Why does a declined card show a blank page?" | .venv\Scripts\python.exe agent`.
2. *In VS Code* (the full experience: Guide panel, Pip, highlights, lessons, city):
   - `code --install-extension release/groundwork-editor-0.0.1.vsix` (or Extensions → … → Install from VSIX).
   - Copy the settings from `config/vscode-settings.json` into your User settings and fill in the two paths.
   - Open a project that is a git repository. For a ready-made one: `cd editor && npm install && npm run demo`
     creates `../../groundwork-demo`. Click the Groundwork icon in the activity bar and ask a question.
   - Developing the extension instead: open this repo in VS Code and press **F5** (`.vscode/launch.json`); it builds
     the extension and opens `../groundwork-demo`, and finds the agent automatically. Still set `groundwork.python`
     to `.venv`'s Python so the agent's test runs find pytest (required on Windows).
3. *In JetBrains Air*: see [Run in JetBrains Air](#run-in-jetbrains-air).

To rebuild the extension package: `cd editor && npm install && npm run build && npx @vscode/vsce@3.2.1 package
--no-dependencies --allow-missing-repository --skip-license -o ../release/groundwork-editor-0.0.1.vsix`.

**Not committed**

- API credentials: add your own provider key to `.env` (template: `.env.example`) or `MODEL_API_KEY`.
  The checked-in configuration contains no API key.
- `vendor/`, `.venv/`, `editor/node_modules/`, `editor/dist/`: rebuilt by the steps above.
- Session memory: in `STATE_DIR` (terminal) or VS Code's extension storage (editor); nothing else to copy.

## Setup

```bash
python3.12 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt          # pytest (Windows: .venv\Scripts\pip ...)
.venv/bin/python -m pip install --target vendor -r requirements-agent.txt   # the agent's packages (kept separate on purpose)
# Set MODEL_API_KEY in .env to your own provider key; keep the key private.
```
Use `.venv/bin/python` for the agent and tests so its tools can find pytest.
Activate the environment as well so child processes find the same Python through `PATH`.

### Try the agent

```bash
source .venv/bin/activate

# offline regression checks (no model needed)
python -B -m unittest discover -s tests -v

# a real session against the demo shop (spends a little budget)
python scripts/try_session.py --repo editor/demo --tests tests \
  "Explain how this shop handles payments."
```

### Run the editor

```bash
cd editor && npm install && npm run build
npm run demo        # copies a project to ../../groundwork-demo as a git repo (default: the bundled demo shop)
```
Then open this repo in VS Code and press **F5** ("Groundwork editor"). In the new window: Groundwork icon in the
activity bar → ask a question. After the reply, the walkthrough plays through the code, then stops on step 1:
**Next / Back** (or **Alt+] / Alt+[**) move the gold spotlight from step to step, and the last step shows Pip's
check question. Select code + **Ctrl+Alt+G** asks about those lines. **Open city** shows the city.
The extension runs `../agent` with `GROUNDWORK_EDITOR=1` and reads the side files after each message.
On Windows, set `groundwork.python` to a Python that has pytest, with forward slashes (`C:/.../python.exe`).

Lesson flow:
- **Send** always continues the same chat. A side lesson opens only when you press **Side lesson ↗**. Its
  conversation and quiz are separate; both use the same project files (one level only). What you explored there is
  passed to the main chat's next message as background, once. The town and points belong to the main chat.
- **Back to main chat** sits in the bottom composer and restores the main chat's exact step, question and
  completion state. Side lessons can be reopened from **Side lessons (n)**.
- **Quiz answer** is a separate input. It appears only after **Finish lesson** on the final step. Merely reaching
  the last step, choosing **Exit**, or choosing **Not now** does not unlock it. Every new lesson starts incomplete.
- Returning never reverts code. If shared files changed, old highlights and the quiz pause until you explicitly
  refresh the lesson. **New independent session** starts over. Sessions live in the current extension window.

Verify the combined Guide/controller flow without model calls: `cd editor && npm test && npm run check`.

### Run in JetBrains Air

`./agent --acp` runs Groundwork as one long-running [Agent Client Protocol](https://agentclientprotocol.com) server
(JSON-RPC over stdio) instead of one process per message. Local only: the ACP SDK is not in
`requirements-agent.txt` or the Dockerfile, and the judged `./agent` behaves exactly as before.

After [Setup](#setup) (which gives `.venv` with pytest), add the ACP SDK to `vendor/` with that same Python, so the
compiled wheels match it:

```bash
.venv/bin/python -m pip install --target vendor -r requirements-agent.txt -r requirements-acp.txt
```

Add an entry to `~/.jetbrains/acp.json` (create the file if it doesn't exist; on Windows `%USERPROFILE%\.jetbrains\acp.json`).
Both paths must be absolute:

```json
{
  "agent_servers": {
    "Groundwork": {
      "command": "/absolute/path/to/SteveHTB/.venv/bin/python",
      "args": ["/absolute/path/to/SteveHTB/agent", "--acp"]
    }
  }
}
```

Restart Air and pick **Groundwork**. Each new session works in the folder Air opens (the `cwd` it sends) and keeps
its memory in `~/.groundwork/acp/<session id>/`. The model key comes from `MODEL_API_KEY` or this repo's `.env`. Logs go to
stderr; stdout carries protocol messages only.

The editor creates per-turn commits only when the project starts clean, and only for files recorded as changed by
the agent. Existing uncommitted work and unrelated files are left out of those commits. Stop cancels the agent and
its running tests.

## Rules we must not break

- Exit 0 and write a reply on every message, even with no network (`main.py` catches everything).
- Write only to `WORKSPACE`, `STATE_DIR` and temp (`agent` sets `dont_write_bytecode`).
- No background processes after exit. No package installs at runtime (registries are blocked).
- Read endpoint, credentials and model IDs from `MODEL_*` in the environment, with `.env` as fallback.
- Every open-source base listed under `based_on` in `hacktheburgh.yaml`.

## Historical status (before harness removal)

Tested locally against the gateway with the sample pack: all 4 level-0 bugs fixed (hidden tests pass), and the
beginner and engineer conversations behave as the probes expect (no edits when asked for hints, check questions,
boundary respected, honest undo). Contract check passes. **Not yet tested:** the Docker image build (`kit check`)
and the editor UI in a live VS Code window.

The later local review verified Docker intake, the official-base x86-64 build, offline contract messages, and
additional agent/editor regression checks. See [the review report](docs/review-2026-11-08.md) for results and remaining
limits; live model quality and the live editor UI still need verification.

## Next steps (pick one)

1. **Agent quality:** try local sessions on bigger projects; harden fixing (search first, read tests, retry
   when tests fail); keep beginner replies short.
2. **Persona:** sharpen the vibe-coder behaviour; test persona switching mid-session; tune `previous_check` grading.
3. **Editor:** polish the panel; show `codemap.json` as a flowchart; better highlight timing; record a demo.
4. **City and demo:** a richer city (three.js?), the pitch, and a realistic demo project that isn't the sample pack.

## About this repo

Open-source foundations (also declared in `hacktheburgh.yaml`):

- [HackTheBurgh starter agent](https://github.com/instalily-x-hacktheburgh/htb26Xinstalily-hacktheburg): replaced the
  single model call with persona reading, a tool-using fixer, tutoring, code mapping and persistent session memory.
- [OpenAI Agents SDK](https://github.com/openai/openai-agents-python): used for the model/tool loop, configured for
  a configurable OpenAI-compatible endpoint. The prompts, tools, permissions, memory and persona behavior are written for this project.
- [Visual Studio Code](https://github.com/microsoft/vscode): the editor host. We wrote a new extension using its
  public extension/webview APIs; we did not fork or copy the editor source.

The local compliance review and its checks are recorded in [docs/review-2026-11-08.md](docs/review-2026-11-08.md).
Offline regression checks: `.venv/bin/python -B -m unittest discover -s tests -v` (install pytest in
`.venv`; the SDK is loaded from `vendor/`). The local judging harness has been removed; the review report records
historical checks from before its removal.

Private working copy of our InstaLily team repo. Keep any API keys you add private. The judged submission is `main` in the InstaLily team repo.
