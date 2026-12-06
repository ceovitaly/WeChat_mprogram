// Extracted verbatim from manageApplicationsV5/index.js (Stage 2 split).
// Typed boundary of the V5 admin server. The CloudBase SDK ships no type
// declarations, so `cloud`/`db` stay `any` at the SDK edge; documents are
// dynamic by design (whitelisted per read model).
export interface StaffRow {
  _id: string;
  role?: string;
  name?: string;
  identityBound?: boolean;
  lastOpenid?: string;
  [field: string]: any;
}

export interface ActionEvent {
  action?: string;
  id?: string;
  eventId?: string;
  status?: string;
  [field: string]: any;
}

export interface ActionContext {
  cloud: any;
  db: any;
  caller: StaffRow;
  event: ActionEvent;
  context: any;
}
