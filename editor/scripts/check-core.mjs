// Offline checks for editor behavior that can be exercised without launching VS Code.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = await mkdtemp(path.join(tmpdir(), 'groundwork-editor-check-'));
const uri = (file) => ({ scheme: 'file', fsPath: file, path: file, toString: () => `file://${file}` });
globalThis.__groundworkVscode = {
  Uri: { joinPath: (base, ...parts) => uri(path.resolve(base.fsPath, ...parts)) },
  workspace: {
    workspaceFolders: [{ uri: uri(tmp) }],
    textDocuments: [],
    fs: { readFile: async (file) => readFile(file.fsPath) },
    getConfiguration: () => ({ get: () => undefined }),
  },
};

const entry = [
  'src/agent/runner.ts', 'src/context/files.ts', 'src/context/snippets.ts',
  'src/game/city.ts', 'webview/guide/markdown.ts',
].map((file) => `export * from ${JSON.stringify(path.join(root, file))};`).join('\n');
const compiled = await build({
  stdin: { contents: entry, resolveDir: root, loader: 'ts' }, bundle: true, write: false,
  platform: 'node', format: 'cjs', plugins: [{
    name: 'vscode-test-surface',
    setup(builder) {
      builder.onResolve({ filter: /^vscode$/ }, () => ({ path: 'vscode', namespace: 'mock' }));
      builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents:
        'export const workspace = globalThis.__groundworkVscode.workspace; export const Uri = globalThis.__groundworkVscode.Uri;' }));
    },
  }],
});
const bundle = path.join(tmp, 'core-check.cjs');
await writeFile(bundle, compiled.outputFiles[0].text);
const { default: api } = await import(pathToFileURL(bundle).href);
let passed = 0;
const check = async (name, fn) => { await fn(); passed++; console.log(`PASS ${name}`); };

try {
  await check('file references stay inside the workspace', async () => {
    for (const file of ['../outside.py', '/tmp/outside.py', 'C:\\outside.py', 'file:///etc/passwd', '.git/config']) {
      assert.throws(() => api.toUri(file), /inside the project/);
    }
    assert.equal(api.toUri('app/task.py').fsPath, path.join(tmp, 'app/task.py'));
  });
  await check('invalid numeric anchors are rejected', async () => {
    await writeFile(path.join(tmp, 'anchor.py'), 'x = 1\n');
    assert.equal(await api.validateAnchor({ file: 'anchor.py', start: NaN, end: 1 }), undefined);
    assert.equal(await api.validateAnchor({ file: '../outside.py', start: 1, end: 1 }), undefined);
  });
  await check('stale test results do not count as verified fixes', async () => {
    const event = { kind: 'turn', turn: 1, edited: true, revision: 2, files_changed: ['app.py'],
      files_read: [], tests: [{ ok: true, revision: 1 }], previous_check: 'none', asked_question: false };
    assert.equal(api.computeCity([event], 'lenient').points, 15);
    event.tests[0].revision = 2;
    assert.equal(api.computeCity([event], 'lenient').points, 30);
  });
  await check('streamed UTF-8 is preserved across byte boundaries', async () => {
    const run = new api.AgentRun();
    const code = "const b=Buffer.from('café 🐧'); process.stdout.write(b.subarray(0,8)); setTimeout(()=>process.stdout.end(b.subarray(8)),20)";
    const result = await run.run({ cmd: process.execPath, args: ['-e', code], cwd: tmp }, '', process.env, () => {});
    assert.equal(result.code, 0);
    assert.equal(result.stdout, 'café 🐧');
  });
  await check('spawn failures are reported without crashing the editor', async () => {
    const result = await new api.AgentRun().run({ cmd: path.join(tmp, 'missing-command'), args: [], cwd: tmp }, 'hello', process.env, () => {});
    assert.equal(result.code, -1);
    assert.match(result.stderr, /ENOENT/);
  });
  await check('per-turn commits exclude unrelated user files and secrets', async () => {
    await rm(bundle);
    const git = (...args) => execFileSync('git', args, { cwd: tmp, encoding: 'utf8' }).trim();
    git('init', '-q');
    git('add', 'anchor.py');
    git('-c', 'user.name=Offline Test', '-c', 'user.email=offline@example.invalid', 'commit', '-qm', 'initial');
    assert.equal(await api.isCleanGitRepo(tmp), true);
    await writeFile(path.join(tmp, 'agent-change.py'), 'x = 2\n');
    await writeFile(path.join(tmp, '.env'), 'DUMMY_PLACEHOLDER=not-a-real-key\n');
    await writeFile(path.join(tmp, 'user-notes.txt'), 'unfinished user work\n');
    assert.equal(await api.isCleanGitRepo(tmp), false);
    await api.commitTurn(tmp, 1, ['agent-change.py']);
    assert.equal(git('log', '-1', '--format=%s'), 'groundwork: message 1');
    assert.match(git('status', '--porcelain'), /user-notes/);
    assert.match(git('status', '--porcelain'), /\.env/);
    assert.equal(git('ls-files', '.env'), '');
  });
  await check('agent markdown escapes executable HTML', async () => {
    const result = api.markdown('<img src=x onerror=alert(1)>\n\n`app/task.py:2`');
    assert.ok(!result.includes('<img'));
    assert.ok(result.includes('&lt;img'));
    assert.ok(result.includes('data-ref="app/task.py:2"'));
  });
  console.log(`${passed} editor checks passed`);
} finally {
  await rm(tmp, { recursive: true, force: true });
  delete globalThis.__groundworkVscode;
}
