"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getTempFileURLs = getTempFileURLs;
// Extracted verbatim from manageApplicationsV5/index.js (Stage 2 split).
// Temporary file URLs (cloud:// resolution).
const errors_1 = require("./errors");
// GET TEMP FILE URLS (resolves cloud:// IDs server-side for any user)
async function getTempFileURLs(ctx) {
    const { cloud, event } = ctx;
    try {
        const { fileList } = event;
        if (!fileList || fileList.length === 0)
            return { success: true, urlMap: {} };
        const res = await cloud.getTempFileURL({ fileList });
        const urlMap = {};
        res.fileList.forEach(f => { if (f.tempFileURL)
            urlMap[f.fileID] = f.tempFileURL; });
        return { success: true, urlMap };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
