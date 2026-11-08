import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';

const dir = mkdtempSync(join(tmpdir(), 'groundwork-editor-tests-'));
try {
  await build({
    entryPoints: ['tests/controller.test.ts'], outdir: dir, bundle: true, platform: 'node',
    format: 'cjs', outExtension: { '.js': '.cjs' },
    plugins: [{ name: 'vscode-test-double', setup(b) {
      b.onResolve({ filter: /^vscode$/ }, () => ({ path: resolve('tests/vscodeMock.ts') }));
    } }],
  });
  const guide = join(dir, 'guide.js');
  await build({ entryPoints: ['webview/guide/main.ts'], outfile: guide, bundle: true, platform: 'browser', loader: { '.css': 'empty' } });
  const result = spawnSync(process.execPath, ['--test', join(dir, 'controller.test.cjs')], {
    stdio: 'inherit', env: { ...process.env, GROUNDWORK_GUIDE_TEST_BUNDLE: guide },
  });
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
