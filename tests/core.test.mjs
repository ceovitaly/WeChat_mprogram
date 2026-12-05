import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { canWorkEvent } = require('../dist/core/staffAssignment.js');
const { diagnostic } = require('../dist/core/diagnostics.js');
const { eventRange, eventEndMs, eventHasEnded, businessDate, shanghaiLabel } = require('../dist/core/eventTime.js');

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

test('event clock treats Shanghai midnight crossing and 06:00 business day', () => {
  const late = eventRange({ date: '2026-12-05', startTime: '22:00', endTime: '04:00' });
  assert.equal(late.end - late.start, 6 * 3600000);
  assert.equal(shanghaiLabel(late.start), '2026-12-05 22:00');
  assert.equal(shanghaiLabel(late.end), '2026-12-06 04:00');
  const day = eventRange({ date: '2026-12-05', startTime: '20:00', endTime: '23:30' });
  assert.equal(day.end - day.start, 210 * 60000);
  assert.equal(eventEndMs({ date: 'bad', endTime: '23:00' }), 0);
  assert.equal(eventHasEnded({ date: '2026-12-05', endTime: '23:30' }, day.end), true);
  assert.equal(eventHasEnded({ date: '2026-12-05', endTime: '23:30' }, day.end - 1), false);
  assert.equal(eventHasEnded({ date: '2026-12-05', endTime: '23:30', status: 'cancelled' }, 0), true);
  assert.equal(businessDate(Date.parse('2026-12-06T01:00:00+08:00')), '2026-12-05');
  assert.equal(businessDate(Date.parse('2026-12-06T07:00:00+08:00')), '2026-12-06');
});
