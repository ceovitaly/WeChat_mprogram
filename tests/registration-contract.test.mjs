// Prepared for the TypeScript build output; do not run before build approval.
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { classifyRegistration } from '../dist/contracts/registration.js';

test('legacy success:true policy refusal never issues a ticket', () => {
  for (const code of ['EVENT_DATE_UNAVAILABLE', 'EVENT_DATE_CHANGED', 'EVENT_OVER', 'FREE_SOLD_OUT']) {
    assert.equal(classifyRegistration({ success: true, code }).kind, 'refused');
  }
});

test('confirmation requires named consequences and a token', () => {
  assert.equal(classifyRegistration({ success: true, code: 'REGISTRATION_CONFIRMATION_REQUIRED' }).kind, 'refused');
  assert.equal(classifyRegistration({ success: true, code: 'REGISTRATION_CONFIRMATION_REQUIRED',
    replacementConfirmation: 'opaque', previousRegistrations: [{ registrationId: 'old', eventId: 'event',
      eventTitle: 'Previous', outcome: 'cancelled' }] }).kind, 'confirm');
});

test('only successful no-code response or already-registered confirms issuance', () => {
  assert.equal(classifyRegistration({ success: true }).kind, 'issued');
  assert.equal(classifyRegistration({ success: true, code: 'ALREADY_REGISTERED' }).kind, 'already');
  assert.equal(classifyRegistration({ success: false }).kind, 'refused');
});
