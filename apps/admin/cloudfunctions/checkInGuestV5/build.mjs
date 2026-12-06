import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFunction } from '../../../../tools/build-server-function.mjs';

buildFunction({ dir: dirname(fileURLToPath(import.meta.url)), shared: ["freeRegistrationPolicy.js"] });
