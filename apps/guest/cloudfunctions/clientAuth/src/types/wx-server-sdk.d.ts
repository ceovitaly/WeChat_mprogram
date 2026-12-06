// Structural types for the subset of `wx-server-sdk` this function calls.
// The SDK ships no declarations and is not installed in the repository, so
// `import cloud = require('wx-server-sdk')` resolves here. Shapes mirror the
// calls actually made by the modules in this folder — nothing more.
declare module 'wx-server-sdk' {
  export interface WXContext {
    OPENID?: string;
    FROM_OPENID?: string;
    FROM_APPID?: string;
    APPID?: string;
    UNIONID?: string;
  }

  /** Operator object produced by `db.command.*`. Opaque to callers, but it is
   *  also accepted directly as a `where` filter (e.g. `_.or([...])`). */
  export type Command = {
    [key: string]: unknown;
    and(other: Command): Command;
    or(clauses: Record<string, unknown>[]): Command;
    neq(value: unknown): Command;
    gte(value: unknown): Command;
    lte(value: unknown): Command;
    in(values: unknown[]): Command;
  };

  export type ServerDate = object;

  export interface Query {
    where(filter: Record<string, unknown> | Command): Query;
    field(fields: Record<string, true>): Query;
    limit(count: number): Query;
    skip(count: number): Query;
    orderBy(field: string, direction: 'asc' | 'desc'): Query;
    get(): Promise<{ data: Record<string, any>[] }>;
    count(): Promise<{ total: number }>;
    update(options: { data: Record<string, unknown> }): Promise<{ stats?: { updated?: number } }>;
  }

  export interface Document {
    get(): Promise<{ data: Record<string, any> | null }>;
    set(options: { data: Record<string, unknown> }): Promise<unknown>;
    update(options: { data: Record<string, unknown> }): Promise<unknown>;
    remove(): Promise<unknown>;
  }

  export interface Collection extends Query {
    doc(id: string): Document;
  }

  export interface Transaction {
    collection(name: string): Collection;
    commit(): Promise<void>;
    rollback(): Promise<void>;
  }

  export interface Database {
    command: Command;
    collection(name: string): Collection;
    serverDate(): ServerDate;
    runTransaction<T>(handler: (tx: Transaction) => Promise<T>): Promise<T>;
    startTransaction(): Promise<Transaction>;
  }

  export interface PhoneInfo {
    phoneNumber?: string;
    purePhoneNumber?: string;
    [key: string]: unknown;
  }

  export interface OpenApi {
    (options?: { appid?: string }): OpenApi;
    phonenumber: {
      getPhoneNumber(options: { code: string }): Promise<{
        phoneInfo?: PhoneInfo;
        phone_info?: PhoneInfo;
        errMsg?: string;
        errmsg?: string;
      }>;
    };
  }

  export interface Cloud {
    DYNAMIC_CURRENT_ENV: string;
    init(options: { env: string }): void;
    database(config?: { throwOnNotFound?: boolean }): Database;
    getWXContext(): WXContext;
    openapi: OpenApi;
    getTempFileURL(options: { fileList: string[] }): Promise<{
      fileList: Array<{ fileID: string; tempFileURL?: string }>;
    }>;
  }

  export const DYNAMIC_CURRENT_ENV: string;
  export function init(options: { env: string }): void;
  export function database(config?: { throwOnNotFound?: boolean }): Database;
  export function getWXContext(): WXContext;
  export const openapi: OpenApi;
  export function getTempFileURL(options: { fileList: string[] }): Promise<{
    fileList: Array<{ fileID: string; tempFileURL?: string }>;
  }>;
}

// Node's crypto, used only for operation ids and the hashed guest actor id.
declare module 'crypto' {
  export interface Hash {
    update(data: string | undefined): Hash;
    digest(encoding: string): string;
  }
  export interface RandomBytes {
    toString(encoding: string): string;
  }
  export function createHash(algorithm: string): Hash;
  export function randomBytes(size: number): RandomBytes;
}
