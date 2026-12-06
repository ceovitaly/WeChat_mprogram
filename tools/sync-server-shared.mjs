// Canonical sources for byte-identical V5 server helper files.
// Every V5 cloud function must stay a self-contained folder for CloudBase
// upload, so each shared file physically lives in its target function too;
// this sync copies it from the canonical source and detects drift offline.
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const admin = (...parts) => join(root, 'apps', 'admin', 'cloudfunctions', ...parts);
const guest = (...parts) => join(root, 'apps', 'guest', 'cloudfunctions', ...parts);

// Hand-written CommonJS twins of the Guest V5 package (clientAuthV5). They are
// not compiled from src/*.ts (typed there through src/*.d.ts shims) and must
// stay byte-identical to the Admin `clientAuth` bundle — the deployed Alpha
// function, which is read-only here — until a shared server package exists.
const CLIENTAUTH_TWINS = [
  'checkinTokens.js', 'freeRegistrationPolicy.js', 'switchFreeRegistration.js',
  'guestGeofence.js', 'geofence.js', 'wechatConfig.js'
];

const shared = [
  // Staff password helper (scrypt hash/verify/rehash) for both V5 staff functions.
  { canonical: admin('manageStaffV5', 'passwords.js'), generated: admin('loginStaffV5', 'passwords.js') },
  ...CLIENTAUTH_TWINS.map(name => ({ canonical: admin('clientAuth', name), generated: guest('clientAuth', name) }))
];

const check = process.argv.includes('--check');
const show = file => relative(root, file);
const read = file => {
  try { return readFileSync(file); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
};
if (check) {
  const drift = [];
  for (const { canonical, generated } of shared) {
    const source = read(canonical), target = read(generated);
    if (!source) drift.push(`${show(canonical)} (canonical source) is missing`);
    else if (!target) drift.push(`${show(generated)} is missing`);
    else if (!source.equals(target)) drift.push(`${show(generated)} differs from ${show(canonical)}`);
  }
  if (drift.length) {
    throw new Error(`V5 shared server files out of sync (${drift.length} of ${shared.length}); run npm run sync:server-shared\n  ${drift.join('\n  ')}`);
  }
  console.log(`V5 shared server files match their canonical sources (${shared.length} pairs)`);
} else {
  let synced = 0;
  for (const { canonical, generated } of shared) {
    const source = readFileSync(canonical);
    const target = read(generated);
    if (target && target.equals(source)) continue;
    mkdirSync(dirname(generated), { recursive: true });
    copyFileSync(canonical, generated);
    console.log(`Synced ${show(generated)} from ${show(canonical)}`);
    synced += 1;
  }
  console.log(`${synced} file(s) synced, ${shared.length - synced} already up to date`);
}
