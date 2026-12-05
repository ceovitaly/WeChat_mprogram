// Deterministic packaging of the Shared Core into V5 cloud functions.
// Compiles packages/core TypeScript once and copies the CommonJS output into
// every V5 function package. Run: node tools/sync-core.mjs
// Requires an owner-approved `npm install` first (typescript is dev-only).
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, cpSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tsc = join(root, 'node_modules', '.bin', 'tsc');
if (!existsSync(tsc)) {
  console.error('tsc is not installed; run npm install with owner approval');
  process.exit(1);
}
execFileSync(tsc, ['-p', join(root, 'packages', 'core', 'tsconfig.json')], { stdio: 'inherit' });
const dist = join(root, 'dist', 'core');
const targets = ['manageApplicationsV5', 'checkInGuestV5', 'manageStaffV5', 'loginStaffV5']
  .map(name => join(root, 'apps', 'admin', 'cloudfunctions', name, 'core'));
for (const target of targets) {
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync(dist, target, { recursive: true });
  // Pin CommonJS for the deployed folder regardless of surrounding scope.
  writeFileSync(join(target, 'package.json'), JSON.stringify({ type: 'commonjs' }, null, 2) + '\n');
  copyFileSync(join(root, 'packages', 'core', 'README.md'), join(target, 'README.md'));
}
console.log('Shared Core copied to ' + targets.length + ' V5 function packages');
