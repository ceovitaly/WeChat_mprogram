// One canonical source for the byte-identical V5 staff password helper.
// loginStaffV5 must still contain its own file for self-contained CloudBase
// uploads; this sync copies it from manageStaffV5 and detects drift offline.
import { copyFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const canonical = join(root, 'apps/admin/cloudfunctions/manageStaffV5/passwords.js');
const generated = join(root, 'apps/admin/cloudfunctions/loginStaffV5/passwords.js');
const check = process.argv.includes('--check');
if (check) {
  if (!readFileSync(canonical).equals(readFileSync(generated))) {
    throw new Error('loginStaffV5/passwords.js differs from canonical manageStaffV5/passwords.js; run npm run sync:server-shared');
  }
  console.log('V5 password helper matches its canonical source');
} else {
  copyFileSync(canonical, generated);
  console.log('Synced loginStaffV5/passwords.js from manageStaffV5');
}
