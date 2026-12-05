import assert from 'node:assert/strict';
import test from 'node:test';
import { canWorkEvent } from '../dist/core/staffAssignment.js';
import { diagnostic } from '../dist/core/diagnostics.js';

const counter = { staffId: 's1', role: 'counter', active: true };
const assignment = { staffId: 's1', eventId: 'e1', status: 'active' };

test('only an active assigned staff member can work the event', () => {
  assert.deepEqual(canWorkEvent(counter, 'e1', [assignment]), { allowed: true });
  assert.equal(canWorkEvent(counter, 'e2', [assignment]).allowed, false);
  assert.equal(canWorkEvent({ ...counter, active: false }, 'e1', [assignment]).allowed, false);
  assert.equal(canWorkEvent(counter, 'e1', [{ ...assignment, status: 'revoked' }]).allowed, false);
  assert.equal(canWorkEvent({ ...counter, role: 'admin' }, 'e1', [assignment]).allowed, false);
});

test('diagnostics do not disclose unsafe request identifiers', () => {
  assert.deepEqual(diagnostic('EVENT_UNASSIGNED', 'a_123'), {
    success: false, code: 'EVENT_UNASSIGNED', message: 'Event not assigned', requestId: 'a_123'
  });
  assert.equal(diagnostic('INTERNAL_ERROR', 'secret:payload').requestId, undefined);
});
