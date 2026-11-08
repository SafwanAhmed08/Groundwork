// `npm test`: bundle test/*.test.ts with esbuild (no extra dependencies) and run them with node's built-in runner.
import * as esbuild from 'esbuild';
import { readdirSync } from 'fs';
import { spawnSync } from 'child_process';

const files = readdirSync('test').filter((f) => f.endsWith('.test.ts'));
await esbuild.build({
  entryPoints: files.map((f) => `test/${f}`),
  outdir: 'dist-test',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  logLevel: 'warning',
});
const r = spawnSync(process.execPath, ['--test', ...files.map((f) => `dist-test/${f.replace(/\.ts$/, '.cjs')}`)], { stdio: 'inherit' });
process.exit(r.status ?? 1);
