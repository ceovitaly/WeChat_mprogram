"use strict";
// @ts-nocheck — mechanical CommonJS source migration; retain runtime contracts.
const cloud = require('wx-server-sdk');
cloud.init({
    env: cloud.DYNAMIC_CURRENT_ENV
});
const db = cloud.database();
const crypto = require('crypto');
const { hashPassword, verifyPassword, needsRehash } = require('./passwords');
const MAX_INVITATION_ATTEMPTS = 5;
const escapeRegExp = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * Функция авторизации персонала
 * @param {string} username - Имя пользователя из инпута
 * @param {string} password - Пароль из инпута
 */
const handle = async (event, context) => {
    const { username, password, phone, action } = event;
    const wxContext = cloud.getWXContext();
    if (!wxContext.OPENID)
        return { success: false, message: 'Unauthorized' };
    const cleanUsername = (username || '').trim();
    try {
        if (action === 'auto') {
            const bound = await db.collection('staff').where({ lastOpenid: wxContext.OPENID }).limit(2).get();
            if (!bound.data || bound.data.length !== 1)
                return { success: false, code: 'STAFF_NOT_BOUND', message: 'Sign in with your invitation' };
            const member = bound.data[0];
            if (member.accessBlocked === true)
                return { success: false, code: 'STAFF_BLOCKED', message: 'Staff access blocked' };
            if (member.role !== 'admin' && (member.role !== 'counter' || member.identityBound !== true))
                return { success: false, code: 'STAFF_NOT_BOUND', message: 'Sign in with your invitation' };
            return { success: true, data: { _id: member._id, name: member.name,
                    role: member.role || 'counter', openid: wxContext.OPENID } };
        }
        if (action === 'claimInvitation') {
            const normalizedPhone = String(phone || '').replace(/[\s()+-]/g, '');
            if (!/^\d{7,15}$/.test(normalizedPhone) || typeof password !== 'string')
                return { success: false, message: 'Invalid phone or invitation code' };
            const found = await db.collection('staff').where({ phone: normalizedPhone }).limit(2).get();
            if (!found.data || found.data.length !== 1)
                return { success: false, message: 'Invalid phone or invitation code' };
            const member = found.data[0];
            if (member.accessBlocked === true || !member.temporaryPasswordHash || !member.temporaryPasswordExpiresAt ||
                Date.now() >= Number(member.temporaryPasswordExpiresAt) ||
                Number(member.invitationFailures || 0) >= MAX_INVITATION_ATTEMPTS)
                return { success: false, message: 'Invalid or expired invitation code' };
            if (!(await verifyPassword(password, member.temporaryPasswordHash))) {
                await db.runTransaction(async (tx) => {
                    const live = (await tx.collection('staff').doc(member._id).get()).data;
                    if (!live || live.temporaryPasswordHash !== member.temporaryPasswordHash ||
                        Date.now() >= Number(live.temporaryPasswordExpiresAt) ||
                        Number(live.invitationFailures || 0) >= MAX_INVITATION_ATTEMPTS)
                        return;
                    await tx.collection('staff').doc(member._id).update({ data: {
                            invitationFailures: Number(live.invitationFailures || 0) + 1
                        } });
                });
                return { success: false, message: 'Invalid or expired invitation code' };
            }
            const identityId = crypto.createHash('sha256').update(wxContext.OPENID).digest('hex');
            const bound = await db.runTransaction(async (tx) => {
                const identity = (await tx.collection('staff_identity').doc(identityId).get()).data;
                if (identity && identity.staffId !== member._id)
                    throw new Error('Already bound');
                const live = (await tx.collection('staff').doc(member._id).get()).data;
                if (!live || live.accessBlocked === true || live.phone !== normalizedPhone || live.role !== 'counter' ||
                    live.lastOpenid && live.lastOpenid !== wxContext.OPENID ||
                    live.temporaryPasswordHash !== member.temporaryPasswordHash ||
                    Number(live.invitationFailures || 0) >= MAX_INVITATION_ATTEMPTS ||
                    Date.now() >= Number(live.temporaryPasswordExpiresAt))
                    throw new Error('Invitation expired');
                const sameOpenid = await tx.collection('staff').where({ lastOpenid: wxContext.OPENID }).limit(2).get();
                if ((sameOpenid.data || []).some(row => row._id !== member._id))
                    throw new Error('Already bound');
                if (!identity)
                    await tx.collection('staff_identity').add({ data: {
                            _id: identityId, staffId: member._id, boundAt: db.serverDate()
                        } });
                await tx.collection('staff').doc(member._id).update({ data: {
                        lastOpenid: wxContext.OPENID, temporaryPasswordHash: db.command.remove(),
                        temporaryPasswordExpiresAt: db.command.remove(), invitationFailures: db.command.remove(),
                        identityBound: true, lastLogin: db.serverDate()
                    } });
                return { _id: live._id, name: live.name, role: live.role, openid: wxContext.OPENID };
            });
            return { success: true, data: bound };
        }
        if (action && action !== 'password')
            return { success: false, message: 'Unknown action' };
        // Query by the case-insensitive whole username, then verify the password in
        // application code. New records use scrypt; a successful login upgrades a
        // legacy plaintext record in place without forcing a password reset.
        const staffRes = await db.collection('staff').where({
            name: db.RegExp({ regexp: '^' + escapeRegExp(cleanUsername) + '$', options: 'i' })
        }).limit(5).get();
        let user = null;
        for (const candidate of (staffRes.data || [])) {
            if (candidate.role !== 'admin' || candidate.accessBlocked === true)
                continue; // Counter uses one-time phone invitation only.
            if (await verifyPassword(password, candidate.password)) {
                user = candidate;
                break;
            }
        }
        if (!user) {
            return {
                success: false,
                message: 'Неверный логин или пароль'
            };
        }
        // ЛОГИКА ОПРЕДЕЛЕНИЯ РОЛИ:
        // 1. Если в базе явно прописано user.role (например, 'admin'), берем её.
        // 2. Во всех остальных случаях — 'counter' (безопасный дефолт с наименьшими правами).
        let role = user.role || 'counter';
        // A verified WeChat identity must not silently move between staff accounts.
        // Legacy duplicate mappings fail closed; an administrator must revoke the
        // old invitation/session before binding another account.
        const existing = await db.collection('staff')
            .where({ lastOpenid: wxContext.OPENID, _id: db.command.neq(user._id) })
            .limit(1).get();
        if ((existing.data || []).length)
            return { success: false, code: 'IDENTITY_ALREADY_BOUND', message: 'WeChat account already linked to another staff member' };
        // Обновляем openid пользователя при входе, чтобы привязать устройство
        const loginPatch = {
            lastOpenid: wxContext.OPENID,
            lastLogin: db.serverDate()
        };
        if (needsRehash(user.password)) {
            loginPatch.password = await hashPassword(password);
            loginPatch.passwordMigratedAt = db.serverDate();
        }
        await db.collection('staff').doc(user._id).update({ data: loginPatch });
        return {
            success: true,
            data: {
                _id: user._id,
                name: user.name,
                role: role,
                openid: wxContext.OPENID
            }
        };
    }
    catch (err) {
        console.error('[loginStaff] request unavailable');
        return { success: false, code: 'AUTH_UNAVAILABLE', message: 'Authentication unavailable' };
    }
};
exports.main = async (event, context) => {
    const requestId = typeof context?.requestId === 'string' && /^[\w-]{1,128}$/.test(context.requestId)
        ? context.requestId : crypto.randomBytes(12).toString('hex');
    const operation = ['auto', 'claimInvitation', 'password'].includes(event?.action) ? event.action : 'password';
    try {
        const response = await handle(event || {}, context);
        if (response.success !== false)
            return response;
        return { ...response, code: response.code || 'AUTH_FAILED', module: 'loginStaffV5',
            operation, requestId, diagnosticMessage: response.message };
    }
    catch (_) {
        console.error('[loginStaffV5] request failed', requestId, operation);
        return { success: false, code: 'AUTH_UNAVAILABLE', module: 'loginStaffV5', operation,
            requestId, message: 'Authentication unavailable', diagnosticMessage: 'Authentication unavailable' };
    }
};
