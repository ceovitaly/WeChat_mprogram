// Compiles src/*.ts to the CommonJS runtime files in THIS folder (the code the
// cloud function actually runs: index.js + one file per domain module).
//
//   node build.mjs            compile in place (overwrites the generated *.js)
//   node build.mjs --check    compile to a temp dir and exit 1 if any generated
//                            *.js in this folder differs from the sources
//
// Prerequisite: `npm run build:core` at the repository root, so ./core/*.js
// and ./core/*.d.ts exist. TypeScript resolves the declarations through the
// rootDirs configuration. Never hand-edit generated *.js.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tsc = join(here, '..', '..', '..', '..', 'node_modules', 'typescript', 'bin', 'tsc');
const check = process.argv.includes('--check');

// Every top-level runtime JS file is generated from src/*.ts.
const SHARED_RUNTIME = [];

if (!existsSync(tsc)) {
  console.error('typescript is not installed at the repository root; run npm install with owner approval');
  process.exit(1);
}
const coreDir = join(here, 'core');
if (!existsSync(join(coreDir, 'eventTime.js'))) {
  console.error('Shared Core is not generated in ./core; run `npm run build:core` at the repository root first');
  process.exit(1);
}

const sources = readdirSync(join(here, 'src'), { recursive: true })
  .map(String)
  .filter(name => name.endsWith('.ts') && !name.endsWith('.d.ts') && !name.startsWith('core' + '/') && !name.startsWith('core\\'))
  .map(name => name.replace(/\.(ts)$/, '.js').replace(/\\/g, '/'));
const generated = sources.sort();

function run(outDir) {
  execFileSync(process.execPath, [tsc, '-p', join(here, 'tsconfig.json'), '--outDir', outDir], { stdio: 'inherit' });
  // tsc preserves one trailing space from a physically extracted source line.
  // Keep the emitted runtime clean without changing that source algorithm.
  for (const name of generated) {
    const file = join(outDir, name);
    const text = readFileSync(file, 'utf8');
    writeFileSync(file, text.replace(/[\t ]+$/gm, ''));
  }
}

function walk(dir) {
  return readdirSync(dir).sort().flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

if (!check) {
  run(here);
  const stale = readdirSync(here).filter(name => name.endsWith('.js') && !SHARED_RUNTIME.includes(name) && !generated.includes(name));
  for (const name of stale) rmSync(join(here, name));
  console.log('Compiled ' + generated.length + ' modules from src/ to ' + here + (stale.length ? '; removed stale ' + stale.join(', ') : ''));
} else {
  const out = mkdtempSync(join(tmpdir(), 'manageApplicationsV5-build-'));
  try {
    run(out);
    const emitted = walk(out).map(path => path.slice(out.length + 1)).sort();
    const expected = generated;
    const problems = [];
    if (emitted.join('\n') !== expected.join('\n')) {
      problems.push('emitted set ' + emitted.join(',') + ' != expected ' + expected.join(','));
    }
    for (const name of expected) {
      const trackedPath = join(here, name);
      if (!existsSync(trackedPath)) { problems.push(name + ': missing runtime file'); continue; }
      if (readFileSync(trackedPath).compare(readFileSync(join(out, name))) !== 0) problems.push(name + ': runtime file differs from TypeScript output');
    }
    const untracked = readdirSync(here).filter(name => name.endsWith('.js') && !SHARED_RUNTIME.includes(name) && !expected.includes(name));
    for (const name of untracked) problems.push(name + ': runtime file has no src/ source');
    if (problems.length) {
      console.error('manageApplicationsV5 runtime JS is out of date with src/*.ts — run `node build.mjs`:\n  ' + problems.join('\n  '));
      process.exit(1);
    }
    console.log('manageApplicationsV5 runtime JS matches src/*.ts (' + expected.length + ' files)');
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
