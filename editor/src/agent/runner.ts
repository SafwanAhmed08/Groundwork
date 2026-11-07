// Runs ./agent exactly like the InstaLily harness does: one process per user message, message on stdin, reply on
// stdout, memory in STATE_DIR. Adds GROUNDWORK_EDITOR=1 so the agent also writes the walkthrough (steps.json).
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { execFile, spawn } from 'child_process';
import { StringDecoder } from 'string_decoder';

export type AgentSpec = { cmd: string; args: string[]; cwd: string; agentFile: string };
export type RunResult = { code: number | null; stdout: string; stderr: string; ms: number; stopped: boolean };

/** The team repo is the parent of editor/, unless groundwork.agentPath says otherwise. */
export function findAgent(ctx: vscode.ExtensionContext): AgentSpec | undefined {
  const cfg = vscode.workspace.getConfiguration('groundwork');
  const dir = cfg.get<string>('agentPath')?.trim() || path.resolve(ctx.extensionUri.fsPath, '..');
  const agentFile = path.join(dir, 'agent');
  if (!fs.existsSync(agentFile)) return undefined;
  const python = cfg.get<string>('python')?.trim();
  if (python) return { cmd: python, args: [agentFile], cwd: dir, agentFile };
  // The vendored agent dependencies include native wheels. Prefer the same
  // Python minor version used by the project setup instructions on macOS.
  if (process.platform === 'darwin') return { cmd: 'python3.12', args: [agentFile], cwd: dir, agentFile };
  if (process.platform === 'win32') return { cmd: 'python', args: [agentFile], cwd: dir, agentFile };
  return { cmd: agentFile, args: [], cwd: dir, agentFile };
}

/** Same rule as agent_core/config.py safe_session. */
export function sideDir(stateDir: string, sessionId: string): string {
  const safe = sessionId.replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^_+|_+$/g, '') || 'default';
  return path.join(stateDir, `groundwork_${safe}`);
}

export class AgentRun {
  private child?: ReturnType<typeof spawn>;
  private stopped = false;

  run(spec: AgentSpec, message: string, env: NodeJS.ProcessEnv, onOutput: (soFar: string) => void, timeoutMs = 11 * 60_000): Promise<RunResult> {
    const started = Date.now();
    return new Promise((resolve) => {
      const child = spawn(spec.cmd, spec.args, { cwd: spec.cwd, env, windowsHide: true });
      this.child = child;
      const out = new StringDecoder('utf8');
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => this.stop(), timeoutMs);
      child.stdout?.on('data', (b: Buffer) => {
        stdout += out.write(b);
        onOutput(stdout);
      });
      child.stderr?.on('data', (b: Buffer) => (stderr += b.toString('utf8')));
      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({ code: -1, stdout, stderr: `${stderr}\n${err.message}`, ms: Date.now() - started, stopped: this.stopped });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        stdout += out.end();
        resolve({ code, stdout, stderr, ms: Date.now() - started, stopped: this.stopped });
      });
      child.stdin?.end(message, 'utf8');
    });
  }

  stop(): void {
    this.stopped = true;
    this.child?.kill();
  }
}

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, windowsHide: true }, (err, stdout) => resolve(err ? '' : stdout.trim()));
  });
}

export async function headSha(cwd: string): Promise<string> {
  return git(cwd, ['rev-parse', 'HEAD']);
}

/** Files changed between two commits, with added/removed line counts. */
export async function changedFiles(cwd: string, from: string, to: string): Promise<{ file: string; added: number; removed: number }[]> {
  if (!from || !to || from === to) return [];
  const out = await git(cwd, ['diff', '--numstat', from, to]);
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [a, r, ...f] = line.split('\t');
      return { file: f.join('\t'), added: Number(a) || 0, removed: Number(r) || 0 };
    });
}

/** A file's content at a commit ('' if it didn't exist then). */
export function fileAt(cwd: string, sha: string, file: string): Promise<string> {
  return new Promise((resolve) => {
    execFile('git', ['show', `${sha}:${file}`], { cwd, windowsHide: true, maxBuffer: 20 * 1024 * 1024 }, (err, stdout) => resolve(err ? '' : stdout));
  });
}

export async function isGitRepo(cwd: string): Promise<boolean> {
  return (await git(cwd, ['rev-parse', '--is-inside-work-tree'])) === 'true';
}

/** The harness commits the workspace after every message; we do the same so the agent's undo/diff tools work. */
export async function commitTurn(cwd: string, turn: number): Promise<void> {
  if (!(await isGitRepo(cwd))) return;
  if (!(await git(cwd, ['status', '--porcelain']))) return;
  await git(cwd, ['add', '-A']);
  await git(cwd, ['-c', 'user.name=Groundwork', '-c', 'user.email=groundwork@localhost', 'commit', '-q', '-m', `groundwork: message ${turn}`]);
}
