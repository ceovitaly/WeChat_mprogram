// Minimal runtime declarations for the V5 server sources. The repository has
// no owner-approved @types/node or wx-server-sdk types, so this declares only
// the surface the server code actually uses. `strict` stays off because the
// CloudBase SDK and its documents are untyped (see MASTER_EXECUTION_PLAN 2C).
declare const process: { env: Record<string, string | undefined> };
declare const console: { log(...args: any[]): void; warn(...args: any[]): void; error(...args: any[]): void };
declare function require(moduleName: string): any;
declare class Buffer {
  readonly length: number;
  [index: number]: number;
  static from(data: any, encoding?: string): Buffer;
  static alloc(size: number): Buffer;
  static concat(list: Buffer[]): Buffer;
  static isBuffer(x: any): x is Buffer;
  static byteLength(s: string, encoding?: string): number;
  slice(start?: number, end?: number): Buffer;
  subarray(start?: number, end?: number): Buffer;
  toString(encoding?: string): string;
  writeUInt16LE(value: number, offset?: number): number;
  writeUInt32LE(value: number, offset?: number): number;
  readUInt16LE(offset?: number): number;
  readUInt32LE(offset?: number): number;
  copy(target: Buffer, targetStart?: number, sourceStart?: number, sourceEnd?: number): number;
}
declare module 'crypto' {
  function randomBytes(size: number): Buffer;
  function createHash(algorithm: string): { update(data: any): any; digest(encoding: string): string };
  function createHmac(algorithm: string, key: any): { update(data: any): any; digest(encoding: string): string };
  function scrypt(password: any, salt: any, keylen: number, callback: (err: Error | null, derived: Buffer) => void): void;
  function timingSafeEqual(a: Buffer, b: Buffer): boolean;
}
declare module 'util' {
  function promisify(fn: any): (...args: any[]) => Promise<any>;
}
declare module 'zlib' {
  function deflateRawSync(buf: Buffer, options?: any): Buffer;
  function inflateRawSync(buf: Buffer): Buffer;
}
declare module 'wx-server-sdk' {
  const cloud: any;
  export = cloud;
}
