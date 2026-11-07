// Creates ../../groundwork-demo (next to the team repo, outside git): a copy of a project to try the editor on,
// as its own git repo, like the harness workspace.
// Usage: npm run demo [-- <path to a project folder>]   (default: the kit's sample shop)
// Note: the sample shop is only for trying things out. Never hard-code anything about it in the agent.
import { cpSync, existsSync, rmSync } from 'fs';
import { execFileSync } from 'child_process';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const team = resolve(here, '..', '..');
const source = resolve(process.argv[2] ?? resolve(team, 'kit', 'probes', 'sample', 'repo'));
const target = resolve(team, '..', 'groundwork-demo');

if (!existsSync(source)) {
  console.error(`No such folder: ${source}`);
  process.exit(1);
}
rmSync(target, { recursive: true, force: true });
cpSync(source, target, { recursive: true });
const git = (...args) => execFileSync('git', args, { cwd: target, stdio: 'ignore' });
git('init', '-q');
git('add', '-A');
git('-c', 'user.name=Groundwork', '-c', 'user.email=groundwork@localhost', 'commit', '-q', '-m', 'demo start');
console.log(`Demo workspace ready: ${target}`);
