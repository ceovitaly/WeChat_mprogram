"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.db = exports.cloud = void 0;
// Extracted verbatim from manageApplicationsV5/index.js (Stage 2 split).
// Single wx-server-sdk initialisation shared by every domain module.
const cloud = require("wx-server-sdk");
exports.cloud = cloud;
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
exports.db = db;
