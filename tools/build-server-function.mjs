// One implementation of the TypeScript -> CommonJS runtime build shared by the
// V5 server functions converted after manageApplicationsV5 and the Guest
// clientAuth (those two keep their own build.mjs). A function folder wires
// itself in with a two-line build.mjs:
//
//   buildFunction({ dir, shared: ['passwords.js'] })
//
//   node build.mjs            compile src/*.ts in place (overwrites generated *.js)
//   node build.mjs --check    compile to a temp dir and exit 1 if any generated
//                            *.js in the function folder differs from the sources
//
// `shared` names hand-written runtime files that are NOT produced from src/
// (e.g. a byte-identical helper synced by tools/sync-server-shared.mjs). Every
// other top-level *.js in the folder must be generated from src/*.ts; a stale
// one is removed by the build and reported by --check.
//
// Prerequisite: `npm run build:core` at the repository root so ./core exists
// for the packaged function. Never hand-edit generated *.js.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');

export function buildFunction({ dir, shared = [] }) {
  const here = dir;
  const name = basename(here);
  const check = process.argv.includes('--check');
  const tsconfig = join(here, 'tsconfig.json');

  if (!existsSync(tsc)) {
    console.error('typescript is not installed at the repository root; run npm install with owner approval');
    process.exit(1);
  }
  if (!existsSync(join(here, 'core', 'eventTime.js'))) {
    console.error('Shared Core is not generated in ' + name + '/core; run `npm run build:core` at the repository root first');
    process.exit(1);
  }
  if (!existsSync(tsconfig)) {
    console.error(name + ': tsconfig.json is missing');
    process.exit(1);
  }

  const sources = readdirSync(join(here, 'src'), { recursive: true })
    .map(String)
    .filter(file => file.endsWith('.ts') && !file.endsWith('.d.ts'))
    .map(file => file.replace(/\.ts$/, '.js').replace(/\\/g, '/'));
  const generated = sources.sort();
  if (!generated.length) {
    console.error(name + ': no src/*.ts sources found');
    process.exit(1);
  }
  const stale = () => readdirSync(here)
    .filter(file => file.endsWith('.js') && !shared.includes(file) && !generated.includes(file));

  function run(outDir) {
    execFileSync(process.execPath, [tsc, '-p', tsconfig, '--outDir', outDir], { stdio: 'inherit' });
  }

  function walk(dir) {
    return readdirSync(dir).sort().flatMap(file => {
      const path = join(dir, file);
      return statSync(path).isDirectory() ? walk(path) : [path];
    });
  }

  if (!check) {
    run(here);
    const removed = stale();
    for (const file of removed) rmSync(join(here, file));
    console.log('Compiled ' + generated.length + ' modules from src/ to ' + here + (removed.length ? '; removed stale ' + removed.join(', ') : ''));
    return;
  }

  const out = mkdtempSync(join(tmpdir(), name + '-build-'));
  try {
    run(out);
    const emitted = walk(out).map(path => path.slice(out.length + 1)).sort();
    const problems = [];
    if (emitted.join('\n') !== generated.join('\n')) {
      problems.push('emitted set ' + emitted.join(',') + ' != expected ' + generated.join(','));
    }
    for (const file of generated) {
      const tracked = join(here, file);
      if (!existsSync(tracked)) { problems.push(file + ': missing runtime file'); continue; }
      if (readFileSync(tracked).compare(readFileSync(join(out, file))) !== 0) problems.push(file + ': runtime file differs from TypeScript output');
    }
    for (const file of stale()) problems.push(file + ': runtime file has no src/ source');
    if (problems.length) {
      console.error(name + ' runtime JS is out of date with src/*.ts — run `node build.mjs` in ' + name + ':\n  ' + problems.join('\n  '));
      process.exit(1);
    }
    console.log(name + ' runtime JS matches src/*.ts (' + generated.length + ' files)');
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
