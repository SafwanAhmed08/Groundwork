# Groundwork

**A coding agent that knows who it's talking to, and makes sure they understand what they ship.**
Built during HackTheBurgh 2026 for the InstaLILY challenge. This standalone edition uses your own model provider and does not require the competition infrastructure.

## What it does

- **Fixes real bugs** with the smallest change, runs the tests, and reports honestly what it changed.
- **Reads the person**: beginner, engineer or vibe coder, and changes
  how much it explains, whether it edits or only gives hints, and whether it ends with a check question.
- **In the editor**: the reply streams into a side panel, the code it talks about is highlighted
  step by step, Pip the buddy reacts, and a city grows as you answer its check questions and fix bugs.

## How one message works

The CLI runs `./agent` once per user message (stdin → stdout, memory in `STATE_DIR`). Inside one run, several
agents built with the OpenAI Agents SDK, using Gemini directly through Google's OpenAI-compatible API, take turns:

```
user message ─▶ ./agent  (prints "On it." / "Let me check." at once; not in the editor)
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

| Path | Purpose |
|---|---|
| `agent`, `agent_core/` | CLI, multi-agent workflow, tools and session memory |
| `editor/` | VS Code extension, guide, code map, and learning city |
| `editor/demo/` | Small original Python project with an intentionally failing test |
| `tests/` | Offline agent regression tests |
| `scripts/try_session.py` | Run a multi-turn session in a temporary workspace |
| `docs/metrics.md` | How learning and model cost are estimated |
| `Dockerfile` | Optional standalone CLI container |

## Running locally

Requirements: Python 3.12 (3.11 also supported by the agent), Git, and optionally VS Code 1.90+ and Node.js/npm to build the extension.

From this repository:

```bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-agent.txt -r requirements-dev.txt
cp .env.example .env
```

Edit your local `.env` to provide your own API key. Never commit it. On Windows activate with `.venv\Scripts\activate`.

- `MODEL_BASE_URL`: OpenAI-compatible Chat Completions endpoint.
- `MODEL_API_KEY`: your provider's key, never a shared team credential.
- `MODEL_NAME`, `MODEL_NAME_FAST`: model IDs available on your provider account. Defaults are configured for Gemini; override both when using another provider or if a default model is unavailable. Tool calling is required.
- Environment variables override the local `.env`. Requests go directly to the configured provider.

Run offline tests (no model key required):

```bash
python -B -m unittest discover -s tests -v
```

Try a session in a disposable copy of the demo project:

```bash
python scripts/try_session.py --repo editor/demo --tests tests \
  "I'm learning Python. Why does the average calculation fail? Give me hints first."
```

Model calls may incur provider charges. For your own project, set `WORKSPACE`, `STATE_DIR` and `SESSION_ID`; send each message to `python agent` on stdin. Reuse the same session ID to continue.

### Run the editor

```bash
cd editor && npm ci && npm run build
npm run demo        # copies the original demo project into ../../groundwork-demo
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
`requirements-agent.txt` or the Dockerfile, and normal CLI usage is unchanged.

After the local setup above, install the optional ACP SDK in the same virtual environment:

```bash
.venv/bin/python -m pip install -r requirements-acp.txt
```

Add an entry to `~/.jetbrains/acp.json` (create the file if it doesn't exist; on Windows `%USERPROFILE%\.jetbrains\acp.json`).
Both paths must be absolute:

```json
{
  "agent_servers": {
    "Groundwork": {
      "command": "/absolute/path/to/Groundwork/.venv/bin/python",
      "args": ["/absolute/path/to/Groundwork/agent", "--acp"]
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

## Build the VS Code extension

```bash
cd editor
npm ci
npm run check
npm test
npm run demo
```

Launch with F5 from VS Code using the repository's existing launch configuration. Set `groundwork.python` to the virtual environment Python. Or package the extension with `npx @vscode/vsce package --no-dependencies --allow-missing-repository --skip-license` and install the resulting VSIX. The old binary is intentionally not distributed here.

## Optional Docker CLI

```bash
docker build -t groundwork .
docker run --rm -i --env-file .env -v "$PWD/editor/demo:/workspace" groundwork
```

Type a message and end stdin (Ctrl+D). Mount a separate state directory at `/state` to persist sessions. The container runs unprivileged; make writable workspace/state mounts accessible to the container user.

## Credits

Groundwork was developed by Team SteveHTB at HackTheBurgh 2026. It uses the [OpenAI Agents SDK](https://github.com/openai/openai-agents-python) for the model/tool loop and the [VS Code Extension API](https://github.com/microsoft/vscode) for the editor. The original challenge starter was the starting point; the competition evaluator, sample tasks, credentials, and private infrastructure are not included in this edition.

This project has not been assigned an open-source license. Obtain the team's permission before redistributing it.
