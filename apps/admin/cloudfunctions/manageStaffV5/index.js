"use strict";
// @ts-nocheck — mechanical CommonJS source migration; retain runtime contracts.
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const crypto = require('crypto');
const counterSession = require('./counterSession');
const { hashPassword } = require('./passwords');
const generatePassword = (length = 12) => {
    const charset = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let result = "";
    const bytes = crypto.randomBytes(length);
    for (let i = 0; i < length; i++) {
        result += charset[bytes[i] % charset.length];
    }
    return result;
};
async function getCallerStaff(db) {
    const wxContext = cloud.getWXContext();
    const openid = wxContext.OPENID;
    if (!openid)
        return null;
    // Duplicate OpenID mappings are ambiguous; fail closed instead of preferring
    // a role. A Counter must have consumed a one-time invitation.
    const res = await db.collection('staff').where({ lastOpenid: openid }).limit(5).get();
    const rows = res.data || [];
    if (rows.length !== 1)
        return null;
    return rows[0].accessBlocked !== true && (rows[0].role === 'admin' || (rows[0].role === 'counter' && rows[0].identityBound === true))
        ? rows[0] : null;
}
async function changeStaffAndRevoke(staffId, admin, update) {
    const active = await db.collection('venues').where({ 'counterSession.staffId': staffId }).limit(101).get();
    if ((active.data || []).length > 100)
        throw new Error('Too many active sessions');
    const auditIds = (active.data || []).map(() => crypto.randomBytes(16).toString('hex'));
    const staffAuditId = crypto.randomBytes(16).toString('hex');
    await db.runTransaction(async (tx) => {
        const staff = (await tx.collection('staff').doc(staffId).get()).data;
        if (!staff)
            throw new Error('Staff not found');
        for (const [i, snapshot] of (active.data || []).entries()) {
            const venue = (await tx.collection('venues').doc(snapshot._id).get()).data;
            const session = venue && venue.counterSession;
            if (!session || session.staffId !== staffId)
                continue;
            await tx.collection('venues').doc(venue._id).update({ data: { counterSession: db.command.remove() } });
            await tx.collection('counter_session_history').doc(auditIds[i]).set({ data: {
                    type: 'COUNTER_ACCESS_REVOKED', at: db.serverDate(), venueId: venue._id,
                    venueName: venue.name || '', eventId: session.eventId || '', eventTitle: session.eventTitle || '',
                    staffId, staffName: session.staffName || '', adminId: admin._id,
                    adminName: admin.name || '', role: 'admin', actorId: admin._id, actorName: admin.name || '',
                    actorRole: 'admin', sessionId: session.idHash, reason: 'access_revoked', result: 'success'
                } });
        }
        if ((!update || update.lastOpenid === '') && staff.lastOpenid) {
            const identityId = crypto.createHash('sha256').update(staff.lastOpenid).digest('hex');
            const identity = (await tx.collection('staff_identity').doc(identityId).get()).data;
            if (identity && identity.staffId === staffId)
                await tx.collection('staff_identity').doc(identityId).remove();
        }
        if (update)
            await tx.collection('staff').doc(staffId).update({ data: update });
        else
            await tx.collection('staff').doc(staffId).remove();
        const roleChanged = update && Object.prototype.hasOwnProperty.call(update, 'role') && staff.role !== update.role;
        await tx.collection('counter_session_history').doc(staffAuditId).set({ data: {
                type: update ? (roleChanged ? 'STAFF_ROLE_CHANGED' : 'STAFF_UPDATED') : 'STAFF_REMOVED',
                at: db.serverDate(), venueId: '', venueName: '', eventId: '', eventTitle: '',
                actorId: admin._id, actorName: admin.name || '', actorRole: 'admin',
                targetId: staffId, targetName: staff.name || '', sessionId: '', result: 'success',
                details: roleChanged ? { role: { from: staff.role || '', to: update.role } } : {}
            } });
    });
}
const handle = async (event, context) => {
    const { action, id, name, password, role, phone } = event;
    const caller = await getCallerStaff(db);
    if (!caller) {
        return { success: false, message: 'Unauthorized' };
    }
    // Roster mutations are admin-only — counters may only read (getAll, field-restricted below).
    const ADMIN_ONLY_ACTIONS = ['add', 'update', 'delete', 'getPassword', 'block', 'restore'];
    if (caller.role !== 'admin' && ADMIN_ONLY_ACTIONS.includes(action)) {
        return { success: false, message: 'Forbidden' };
    }
    if (action === 'block' || action === 'restore') {
        if (typeof id !== 'string' || !id || id === caller._id)
            return { success: false, message: 'Invalid staff ID' };
        try {
            await changeStaffAndRevoke(id, caller, { accessBlocked: action === 'block', updatedAt: db.serverDate() });
            return { success: true };
        }
        catch (_) {
            return { success: false, code: 'STAFF_UPDATE_FAILED', message: 'Unable to update staff access' };
        }
    }
    // Read one managed credential only after resolving the authenticated admin.
    // Keep credentials out of roster responses and reference caches.
    if (action === 'getPassword') {
        if (caller.role !== 'admin')
            return { success: false, message: 'Forbidden' };
        if (typeof id !== 'string' || !id.trim()) {
            return { success: false, message: 'Missing staff ID' };
        }
        try {
            const res = await db.collection('staff').where({ _id: id })
                .field({ _id: true, password: true }).limit(1).get();
            const member = (res.data || [])[0];
            if (!member)
                return { success: false, message: 'Staff member not found' };
            const value = member.password;
            // Never display a hash as if it were the employee's original password.
            if (typeof value !== 'string' || !value || value.startsWith('scrypt$')) {
                return {
                    success: true, password: '', passwordAvailable: false,
                    code: 'PASSWORD_NOT_RECOVERABLE'
                };
            }
            return { success: true, password: value, passwordAvailable: true };
        }
        catch (_) {
            return { success: false, message: 'Unable to load password' };
        }
    }
    // GET ALL STAFF
    if (action === 'getAll') {
        try {
            if (caller.role === 'counter' &&
                !(await counterSession.valid(db, caller, event.counterSession))) {
                return { success: false, code: 'COUNTER_SESSION_INVALID', message: 'Session expired' };
            }
            if (caller.role === 'admin') {
                const res = await db.collection('staff')
                    .orderBy('createdAt', 'desc')
                    .field({
                    _id: true,
                    name: true,
                    role: true,
                    phone: true,
                    accessBlocked: true,
                    workedEventIds: true,
                    createdAt: true,
                    updatedAt: true,
                    lastLogin: true
                })
                    .get();
                return { success: true, data: res.data };
            }
            // Counter callers (e.g. work.js's phoneMatch.buildInternalRoleMap) only need
            // name/role/phone/workedEventIds — never leak password/lastOpenid to them.
            const res = await db.collection('staff')
                .orderBy('createdAt', 'desc')
                .field({ _id: true, name: true, role: true, phone: true, workedEventIds: true })
                .get();
            return { success: true, data: res.data };
        }
        catch (e) {
            return { success: false, error: e.message };
        }
    }
    // ADD NEW STAFF
    if (action === 'add') {
        try {
            const isCounter = (role || 'counter') === 'counter';
            const finalPassword = isCounter ? generatePassword() : (password ? String(password) : generatePassword());
            const normalizedPhone = String(phone || '').replace(/[\s()+-]/g, '');
            if (isCounter && !/^\d{7,15}$/.test(normalizedPhone))
                return { success: false, message: 'Valid phone required' };
            if (isCounter) {
                const duplicates = await db.collection('staff').where({ phone: normalizedPhone }).limit(1).get();
                if ((duplicates.data || []).length)
                    return { success: false, message: 'Phone already assigned' };
            }
            const invitationHash = isCounter ? await hashPassword(finalPassword) : '';
            if (finalPassword.startsWith('scrypt$')) {
                return { success: false, message: 'Password uses a reserved format' };
            }
            const auditId = crypto.randomBytes(16).toString('hex');
            await db.runTransaction(async (tx) => {
                const created = await tx.collection('staff').add({ data: {
                        name: name.trim(),
                        // Preserve the deployed login format, explicitly requested by the admin.
                        password: isCounter ? '' : finalPassword,
                        role: role || 'counter',
                        phone: isCounter ? normalizedPhone : (phone || '').trim(),
                        ...(isCounter ? { temporaryPasswordHash: invitationHash,
                            temporaryPasswordExpiresAt: Date.now() + 24 * 60 * 60 * 1000,
                            invitationFailures: 0 } : {}),
                        createdAt: db.serverDate(),
                        updatedAt: db.serverDate()
                    } });
                await tx.collection('counter_session_history').doc(auditId).set({ data: {
                        type: 'STAFF_ADDED', at: db.serverDate(), venueId: '', venueName: '', eventId: '', eventTitle: '',
                        actorId: caller._id, actorName: caller.name || '', actorRole: 'admin',
                        targetId: created._id, targetName: name.trim(), sessionId: '', result: 'success',
                        details: { role: role || 'counter' }
                    } });
            });
            return { success: true, password: finalPassword };
        }
        catch (e) {
            return { success: false, error: e.message };
        }
    }
    // UPDATE STAFF
    if (action === 'update') {
        try {
            const isCounter = (role || 'counter') === 'counter';
            const normalizedPhone = String(phone || '').replace(/[\s()+-]/g, '');
            if (isCounter && !/^\d{7,15}$/.test(normalizedPhone))
                return { success: false, message: 'Valid phone required' };
            if (isCounter) {
                const duplicates = await db.collection('staff').where({ phone: normalizedPhone }).limit(2).get();
                if ((duplicates.data || []).some(row => row._id !== id))
                    return { success: false, message: 'Phone already assigned' };
            }
            const updateData = {
                name: name.trim(),
                role: role || 'counter',
                phone: isCounter ? normalizedPhone : (phone || '').trim(),
                updatedAt: db.serverDate()
            };
            if (password) {
                if (String(password).startsWith('scrypt$')) {
                    return { success: false, message: 'Password uses a reserved format' };
                }
                if (isCounter) {
                    updateData.temporaryPasswordHash = await hashPassword(password);
                    updateData.temporaryPasswordExpiresAt = Date.now() + 24 * 60 * 60 * 1000;
                    updateData.invitationFailures = 0;
                    // Do not clear Alpha's password or OpenID during coexistence.
                    updateData.identityBound = false;
                }
                else
                    updateData.password = String(password);
                updateData.passwordChangedAt = db.serverDate();
            }
            await changeStaffAndRevoke(id, caller, updateData);
            return { success: true };
        }
        catch (e) {
            return { success: false, error: e.message };
        }
    }
    // DELETE STAFF
    if (action === 'delete') {
        try {
            await changeStaffAndRevoke(id, caller, null);
            return { success: true };
        }
        catch (e) {
            return { success: false, error: e.message };
        }
    }
    return { success: false, message: 'Unknown action' };
};
exports.main = async (event, context) => {
    const requestId = typeof context?.requestId === 'string' && /^[\w-]{1,128}$/.test(context.requestId)
        ? context.requestId : crypto.randomBytes(12).toString('hex');
    const operation = typeof event?.action === 'string' && /^[a-zA-Z]{1,64}$/.test(event.action)
        ? event.action : 'unknown';
    try {
        const response = await handle(event || {}, context);
        if (response.success !== false)
            return response;
        const { error, ...safe } = response;
        const message = error ? 'Staff operation unavailable' : safe.message || 'Staff operation unavailable';
        return { ...safe, code: safe.code || 'STAFF_OPERATION_FAILED', module: 'manageStaffV5',
            operation, requestId, message, diagnosticMessage: message };
    }
    catch (_) {
        console.error('[manageStaffV5] request failed', requestId, operation);
        return { success: false, code: 'STAFF_OPERATION_FAILED', module: 'manageStaffV5',
            operation, requestId, message: 'Staff operation unavailable', diagnosticMessage: 'Staff operation unavailable' };
    }
};
