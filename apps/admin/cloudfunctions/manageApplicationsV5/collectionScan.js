"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.scanCollection = scanCollection;
// Cursor-based scan for bounded, admin-only maintenance previews.
// A scan is not a snapshot: callers must re-read candidates before mutation.
const BATCH = 1000;
const MAX = 1000000;
async function scanCollection(db, name, projection, onRow) {
    let total = 0;
    let cursor = null;
    while (total < MAX) {
        const query = db.collection(name);
        const rows = await (cursor === null ? query : query.where({ _id: db.command.gt(cursor) }))
            .field(Object.assign({}, projection, { _id: true }))
            .orderBy('_id', 'asc').limit(Math.min(BATCH, MAX - total)).get();
        if (!rows || !Array.isArray(rows.data))
            throw new Error('Incomplete ' + name + ' scan');
        for (const row of rows.data) {
            if (!row || typeof row._id !== 'string' || (cursor !== null && row._id <= cursor))
                throw new Error('Invalid ' + name + ' scan cursor');
            onRow(row);
            cursor = row._id;
        }
        total += rows.data.length;
        if (rows.data.length < BATCH)
            return total;
    }
    // At exactly MAX rows there might still be more; never claim completeness.
    throw new Error('Incomplete ' + name + ' scan');
}
