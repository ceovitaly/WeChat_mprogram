// Extracted verbatim from manageApplicationsV5/index.js (Stage 2 split).
// Temporary file URLs (cloud:// resolution).
import { safeError } from './errors';
import type { ActionContext } from './types';
// GET TEMP FILE URLS (resolves cloud:// IDs server-side for any user)
export async function getTempFileURLs(ctx: ActionContext): Promise<any> {
  const { cloud, event } = ctx;
  try {
    const { fileList } = event;
    if (!fileList || fileList.length === 0) return { success: true, urlMap: {} };
    const res = await cloud.getTempFileURL({ fileList });
    const urlMap = {};
    res.fileList.forEach(f => { if (f.tempFileURL) urlMap[f.fileID] = f.tempFileURL; });
    return { success: true, urlMap };
  } catch (e) {
    return safeError(e);
  }
}
