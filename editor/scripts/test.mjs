// `npm test`: bundle the tests with esbuild (vscode is replaced by a test double) and run them with node's
// built-in runner. controller.test.ts also needs the guide webview bundle; metrics.test.ts is pure.
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';

const TESTS = ['controller', 'metrics'];
const dir = mkdtempSync(join(tmpdir(), 'groundwork-editor-tests-'));
try {
  await build({
    entryPoints: TESTS.map((t) => `tests/${t}.test.ts`), outdir: dir, bundle: true, platform: 'node',
    format: 'cjs', outExtension: { '.js': '.cjs' },
    plugins: [{ name: 'vscode-test-double', setup(b) {
      b.onResolve({ filter: /^vscode$/ }, () => ({ path: resolve('tests/vscodeMock.ts') }));
    } }],
  });
  const guide = join(dir, 'guide.js');
  await build({ entryPoints: ['webview/guide/main.ts'], outfile: guide, bundle: true, platform: 'browser', loader: { '.css': 'empty' } });
  const result = spawnSync(process.execPath, ['--test', ...TESTS.map((t) => join(dir, `${t}.test.cjs`))], {
    stdio: 'inherit', env: { ...process.env, GROUNDWORK_GUIDE_TEST_BUNDLE: guide },
  });
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
