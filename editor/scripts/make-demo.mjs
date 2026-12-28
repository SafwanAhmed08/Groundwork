// Creates ../../groundwork-demo (next to the project, outside git): a copy of a project to try the editor on,
// as its own git repo.
// Usage: npm run demo [-- <path to a project folder>]   (default: the bundled demo project)
// Note: the demo project is only for trying things out. Never hard-code anything about it in the agent.
import { cpSync, existsSync } from 'fs';
import { execFileSync } from 'child_process';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const team = resolve(here, '..', '..');
const source = resolve(process.argv[2] ?? resolve(team, 'editor', 'demo'));
const target = resolve(team, '..', 'groundwork-demo');

if (!existsSync(source)) {
  console.error(`No such folder: ${source}`);
  process.exit(1);
}
if (existsSync(target)) {
  console.error(`Demo target already exists: ${target}. Move it aside first.`);
  process.exit(1);
}
cpSync(source, target, { recursive: true });
const git = (...args) => execFileSync('git', args, { cwd: target, stdio: 'ignore' });
git('init', '-q');
git('add', '-A');
git('-c', 'user.name=Groundwork', '-c', 'user.email=groundwork@localhost', 'commit', '-q', '-m', 'demo start');
console.log(`Demo workspace ready: ${target}`);
