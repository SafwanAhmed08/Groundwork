// Runs ./agent exactly like the InstaLily harness does: one process per user message, message on stdin, reply on
// stdout, memory in STATE_DIR. Adds GROUNDWORK_EDITOR=1 so the agent also writes the walkthrough (steps.json).
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { execFile, execFileSync, spawn } from 'child_process';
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
  if (python || process.platform === 'win32') return { cmd: python || 'python', args: [agentFile], cwd: dir, agentFile };
  for (const candidate of ['python3.12', 'python']) {
    try {
      execFileSync(candidate, ['--version'], { cwd: dir, stdio: 'ignore', windowsHide: true });
      return { cmd: candidate, args: [agentFile], cwd: dir, agentFile };
    } catch { /* try the next installed interpreter */ }
  }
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
      // On Linux/macOS the agent gets its own process group so Stop can end it and everything it started (pytest...).
      const child = spawn(spec.cmd, spec.args, { cwd: spec.cwd, env, windowsHide: true, detached: process.platform !== 'win32' });
      this.child = child;
      const out = new StringDecoder('utf8');
      let stdout = '';
      let stderr = '';
      let done = false;
      const finish = (code: number | null, extraErr = '') => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        stdout += out.end();
        resolve({ code, stdout, stderr: stderr + extraErr, ms: Date.now() - started, stopped: this.stopped });
      };
      const timer = setTimeout(() => this.stop(), timeoutMs);
      this.onStopped = () => finish(null); // Stop must free the panel now, even if a grandchild still holds the pipes
      child.stdout?.on('data', (b: Buffer) => {
        if (done) return;
        stdout += out.write(b);
        onOutput(stdout);
      });
      child.stderr?.on('data', (b: Buffer) => (stderr += b.toString('utf8')));
      child.stdin?.on('error', (err) => { stderr += `\n${err.message}`; });
      child.on('error', (err) => finish(-1, `\n${err.message}`));
      child.on('close', (code) => finish(code));
      child.stdin?.end(message, 'utf8');
    });
  }

  private onStopped?: () => void;

  /** Ends the agent and everything it started, then frees the caller straight away. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    const pid = this.child?.pid;
    if (pid) {
      if (process.platform === 'win32') execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => undefined);
      else {
        try {
          process.kill(-pid, 'SIGTERM');
          const cleanup = setTimeout(() => {
            try { process.kill(-pid, 'SIGKILL'); } catch { /* already exited */ }
          }, 2000);
          cleanup.unref();
          this.child?.once('exit', () => clearTimeout(cleanup));
        } catch {
          this.child?.kill('SIGTERM');
        }
      }
    }
    this.child?.kill();
    this.onStopped?.();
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

export async function isCleanGitRepo(cwd: string): Promise<boolean> {
  return (await isGitRepo(cwd)) && !(await git(cwd, ['status', '--porcelain']));
}

/** The harness commits the workspace after every message; we do the same so the agent's undo/diff tools work. */
export async function commitTurn(cwd: string, turn: number, files: string[]): Promise<void> {
  if (!(await isGitRepo(cwd))) return;
  const paths = [...new Set(files)].filter((file) => file && !path.isAbsolute(file) &&
    !file.replace(/\\/g, '/').split('/').some((part) => part === '..' || part === '.git'));
  if (!paths.length) return;
  if (!(await git(cwd, ['status', '--porcelain']))) return;
  await git(cwd, ['add', '-A', '--', ...paths]);
  await git(cwd, ['-c', 'user.name=Groundwork', '-c', 'user.email=groundwork@localhost',
    'commit', '--only', '-q', '-m', `groundwork: message ${turn}`, '--', ...paths]);
}
