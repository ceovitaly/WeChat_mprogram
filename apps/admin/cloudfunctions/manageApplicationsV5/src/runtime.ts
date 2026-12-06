// Extracted verbatim from manageApplicationsV5/index.js (Stage 2 split).
// Single wx-server-sdk initialisation shared by every domain module.
import cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
export { cloud, db };
