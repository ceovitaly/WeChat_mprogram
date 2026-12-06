// Offline, reproducible source bundles for owner-operated manual deployment.
// Never invokes CloudBase or reads secrets; generated output stays under dist/.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const output = join(root, 'dist', 'v5-functions');
const functions = ['manageApplicationsV5', 'checkInGuestV5', 'manageStaffV5', 'loginStaffV5'];
const sources = functions.map(name => ({ name, dir: join(root, 'apps', 'admin', 'cloudfunctions', name) }))
  .concat({ name: 'clientAuthV5', dir: join(root, 'apps', 'guest', 'cloudfunctions', 'clientAuth') });
for (const { name, dir } of sources) {
  if (!existsSync(join(dir, 'core', 'eventTime.js')) || !existsSync(join(dir, 'package.json')))
    throw new Error('Missing compiled Core or package manifest in ' + name + '; run npm run build:core');
}
// Every packaged TypeScript function must contain the exact generated runtime.
// Do not upload a stale index.js after changing a domain module.
for (const { name, dir } of sources) {
  if (name === 'manageApplicationsV5' || name === 'clientAuthV5') {
    execFileSync(process.execPath, [join(dir, 'build.mjs'), '--check'], { stdio: 'inherit' });
  }
}
execFileSync(process.execPath, [join(root, 'tools', 'sync-server-shared.mjs'), '--check'], { stdio: 'inherit' });
rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
const manifest = { format: 1, functions: {} };
function files(dir) {
  return readdirSync(dir).sort().flatMap(name => {
    const path = join(dir, name);
    if (name === 'node_modules' || name.startsWith('.')) return [];
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}
for (const { name, dir } of sources) {
  const target = join(output, name);
  cpSync(dir, target, { recursive: true, filter: path => !/(^|\/)node_modules(\/|$)/.test(path) && !/(^|\/)\./.test(relative(dir, path)) });
  const hashes = {};
  for (const file of files(target)) {
    const rel = relative(target, file).split('\\').join('/');
    hashes[rel] = createHash('sha256').update(readFileSync(file)).digest('hex');
  }
  manifest.functions[name] = hashes;
}
writeFileSync(join(output, 'SHA256.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log('Packaged ' + sources.length + ' offline source folders in dist/v5-functions');
