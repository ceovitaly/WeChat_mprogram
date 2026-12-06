// Phone identity lookup for guest sign-up. Query-shaped, never a collection
// scan: equality on the indexed `phoneKey`, plus exact-string matches on the
// legacy `phone` field for rows written before phoneKey existed.
const { phoneKey, legacyPhoneVariants } = require('./core/phoneKey');

const LOOKUP_LIMIT = 20; // duplicates beyond this are still "taken"

async function findPhoneMatches(db, phone) {
  const key = phoneKey(phone);
  if (!key) return [];
  const _ = db.command;
  const res = await db.collection('guests')
    .field({ _openid: true, phone: true, phoneKey: true })
    .where(_.or([{ phoneKey: key }, { phone: _.in(legacyPhoneVariants(phone)) }]))
    .limit(LOOKUP_LIMIT)
    .get();
  return (res && res.data) || [];
}

// True when the phone is claimed by an account OTHER than the caller. The
// caller's own record never counts as taken (sign-in, not a clash).
async function phoneTakenByOther(db, phone, callerOpenid) {
  const matches = await findPhoneMatches(db, phone);
  if (matches.length === 0) return false;
  // A page containing both this account and another must still be rejected.
  // A full page may hide further owners: fail closed rather than treating
  // the first 20 matches as an exhaustive uniqueness proof.
  return matches.length >= LOOKUP_LIMIT || matches.some(m => m._openid !== callerOpenid);
}

module.exports = { findPhoneMatches, phoneTakenByOther, LOOKUP_LIMIT };
