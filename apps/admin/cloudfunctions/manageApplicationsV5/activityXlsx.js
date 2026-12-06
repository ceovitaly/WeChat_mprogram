"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.esc = void 0;
exports.buildWorkbook = buildWorkbook;
exports.readSheetRowCounts = readSheetRowCounts;
exports.unzip = unzip;
exports.zip = zip;
exports.crc32 = crc32;
exports.excelSerial = excelSerial;
exports.colLetter = colLetter;
// Dependency-free .xlsx (OOXML) writer + structural reader for Report 3.
//
// manageApplications has no spreadsheet dependency (and must not grow one
// without a redeploy with dependency installation), so this mirrors the
// admin client's utils/xlsx.js: an .xlsx is a ZIP of XML parts. Differences:
//   * multi-sheet workbooks, a styles part (bold header, datetime format) and
//     real datetime cells, so Excel/WPS/Numbers can sort and filter by time;
//   * entries are DEFLATE-compressed through Node's zlib when available, since
//     a 10k-row activity sheet is far larger than the client's exports;
//   * a ZIP reader, so the server can re-open the workbook it just stored and
//     confirm the sheets and row counts survived the round trip.
// Nothing here depends on the runtime's local timezone: datetimes are written
// as Asia/Shanghai wall-clock serials, which is what the file displays
// wherever it is opened.
const zlib = require('zlib');
const MAX_TEXT = 2000; // Excel caps a cell at 32,767 chars; keep JSON details far below
const STYLE_HEADER = 1;
const STYLE_DATETIME = 2;
const SHANGHAI_OFFSET_MS = 8 * 3600000;
// ---------------------------------------------------------------- XML helpers
// Strip chars illegal in XML 1.0 (control chars < 0x20 except tab/LF/CR), then escape.
const esc = value => String(value)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
exports.esc = esc;
// 0 -> A, 25 -> Z, 26 -> AA (bijective base-26).
function colLetter(i) {
    let s = '';
    for (let n = i; n >= 0; n = Math.floor(n / 26) - 1)
        s = String.fromCharCode(65 + (n % 26)) + s;
    return s;
}
// Excel serial for a UTC instant, shifted to Asia/Shanghai wall-clock. Serials carry
// no timezone, so the viewer shows exactly the Shanghai time written here.
function excelSerial(ms) {
    const shifted = Number(ms) + SHANGHAI_OFFSET_MS;
    if (!Number.isFinite(shifted) || shifted <= 0)
        return null;
    const days = Math.floor(shifted / 86400000);
    return 25569 + days + (shifted - days * 86400000) / 86400000; // 25569 = 1970-01-01 in serial days
}
// Cell values: plain strings/booleans -> text, plain numbers -> numeric cells,
// { date: ms } -> styled datetime cell, { n: number } -> forced numeric cell.
function cell(value, ref, style) {
    const s = style ? ' s="' + style + '"' : '';
    if (value === null || value === undefined || value === '')
        return '';
    if (typeof value === 'object') {
        if ('date' in value) {
            const serial = excelSerial(value.date);
            if (serial === null)
                return '';
            return '<c r="' + ref + '" s="' + STYLE_DATETIME + '"><v>' + serial + '</v></c>';
        }
        if ('n' in value) {
            const n = Number(value.n);
            return Number.isFinite(n) ? '<c r="' + ref + '"' + s + '><v>' + n + '</v></c>' : '';
        }
        value = JSON.stringify(value);
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
        return '<c r="' + ref + '"' + s + '><v>' + value + '</v></c>';
    }
    if (typeof value === 'boolean')
        value = value ? 'Yes' : 'No';
    // Inline strings: no sharedStrings.xml part, and text can never be read as a formula.
    let text = String(value);
    if (text.length > MAX_TEXT)
        text = text.slice(0, MAX_TEXT - 1) + '…';
    return '<c r="' + ref + '"' + s + ' t="inlineStr"><is><t xml:space="preserve">' + esc(text) + '</t></is></c>';
}
function sheetXml(rows, widths) {
    const body = rows.map((row, r) => {
        if (!Array.isArray(row))
            return '';
        const header = r === 0 ? STYLE_HEADER : 0;
        return '<row r="' + (r + 1) + '">' + row.map((v, c) => cell(v, colLetter(c) + (r + 1), header)).join('') + '</row>';
    }).join('');
    const cols = Array.isArray(widths) && widths.length
        ? '<cols>' + widths.map((w, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + Number(w || 10) +
            '" customWidth="1"/>').join('') + '</cols>'
        : '';
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<sheetPr><pagePr orientation="landscape"/></sheetPr>' + cols +
        '<sheetData>' + body + '</sheetData></worksheet>';
}
const stylesXml = () => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd hh:mm:ss"/></numFmts>' +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
    '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFE7E6E6"/><bgColor indexed="64"/></patternFill></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="3">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
    '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
// ------------------------------------------------------------ bytes and CRC-32
const CRC_TABLE = (() => {
    const t = new Int32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++)
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        t[i] = c;
    }
    return t;
})();
function crc32(bytes) {
    let c = -1;
    for (let i = 0; i < bytes.length; i++)
        c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
}
// ---------------------------------------------------------------- ZIP writer
//
//   [local header + name + data] x N   signature 0x04034b50
//   [central directory header + name]  signature 0x02014b50
//   [end of central directory]         signature 0x06054b50
// Sizes and CRCs are known up front (no data descriptors). Method 8 (deflate)
// when zlib is present, otherwise method 0 (stored); both are legal ZIP.
function zip(files) {
    const parts = [];
    const central = [];
    let offset = 0;
    for (const f of files) {
        const name = Buffer.from(String(f.name), 'utf8');
        const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data), 'utf8');
        let method = 0;
        let data = raw;
        if (zlib && typeof zlib.deflateRawSync === 'function') {
            try {
                data = zlib.deflateRawSync(raw, { level: 6 });
                method = 8;
            }
            catch (_) {
                data = raw;
                method = 0;
            }
        }
        const crc = crc32(raw);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4); // version needed to extract
        local.writeUInt16LE(0x0800, 6); // bit 11: UTF-8 names
        local.writeUInt16LE(method, 8);
        local.writeUInt16LE(0, 10);
        local.writeUInt16LE(0, 12); // DOS time/date: 0 is legal
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(raw.length, 22);
        local.writeUInt16LE(name.length, 26);
        local.writeUInt16LE(0, 28);
        parts.push(local, name, data);
        central.push({ name, crc, csize: data.length, usize: raw.length, method, offset });
        offset += local.length + name.length + data.length;
    }
    const cdStart = offset;
    let cdSize = 0;
    for (const e of central) {
        const h = Buffer.alloc(46);
        h.writeUInt32LE(0x02014b50, 0);
        h.writeUInt16LE(20, 4);
        h.writeUInt16LE(20, 6);
        h.writeUInt16LE(0x0800, 8);
        h.writeUInt16LE(e.method, 10);
        h.writeUInt16LE(0, 12);
        h.writeUInt16LE(0, 14);
        h.writeUInt32LE(e.crc, 16);
        h.writeUInt32LE(e.csize, 20);
        h.writeUInt32LE(e.usize, 24);
        h.writeUInt16LE(e.name.length, 28);
        h.writeUInt16LE(0, 30);
        h.writeUInt16LE(0, 32); // extra len, comment len
        h.writeUInt16LE(0, 34); // disk number start
        h.writeUInt16LE(0, 36); // internal attributes
        h.writeUInt32LE(0, 38); // external attributes
        h.writeUInt32LE(e.offset, 42);
        parts.push(h, e.name);
        cdSize += h.length + e.name.length;
    }
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(central.length, 8);
    eocd.writeUInt16LE(central.length, 10);
    eocd.writeUInt32LE(cdSize, 12);
    eocd.writeUInt32LE(cdStart, 16);
    eocd.writeUInt16LE(0, 20);
    parts.push(eocd);
    return Buffer.concat(parts);
}
// ---------------------------------------------------------------- ZIP reader
// Verifying read: walks the central directory, inflates every entry and checks
// its CRC and size. Throws on anything that is not a well-formed archive.
function unzip(bytes) {
    if (!Buffer.isBuffer(bytes) || bytes.length < 22)
        throw new Error('XLSX_ZIP_INVALID');
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
        if (bytes.readUInt32LE(i) === 0x06054b50) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0)
        throw new Error('XLSX_ZIP_INVALID');
    const count = bytes.readUInt16LE(eocd + 10);
    let p = bytes.readUInt32LE(eocd + 16);
    const out = {};
    for (let i = 0; i < count; i++) {
        if (p + 46 > bytes.length || bytes.readUInt32LE(p) !== 0x02014b50)
            throw new Error('XLSX_ZIP_INVALID');
        const method = bytes.readUInt16LE(p + 10);
        const crc = bytes.readUInt32LE(p + 16);
        const csize = bytes.readUInt32LE(p + 20);
        const usize = bytes.readUInt32LE(p + 24);
        const nameLen = bytes.readUInt16LE(p + 28);
        const extraLen = bytes.readUInt16LE(p + 30);
        const commentLen = bytes.readUInt16LE(p + 32);
        const localOffset = bytes.readUInt32LE(p + 42);
        const name = bytes.slice(p + 46, p + 46 + nameLen).toString('utf8');
        if (localOffset + 30 > bytes.length || bytes.readUInt32LE(localOffset) !== 0x04034b50)
            throw new Error('XLSX_ZIP_INVALID');
        const start = localOffset + 30 + bytes.readUInt16LE(localOffset + 26) + bytes.readUInt16LE(localOffset + 28);
        const data = bytes.slice(start, start + csize);
        let raw = data;
        if (method === 8) {
            if (!zlib || typeof zlib.inflateRawSync !== 'function')
                throw new Error('XLSX_ZIP_INVALID');
            try {
                raw = zlib.inflateRawSync(data);
            }
            catch (_) {
                throw new Error('XLSX_ZIP_CORRUPT');
            } // damaged deflate stream
        }
        else if (method !== 0)
            throw new Error('XLSX_ZIP_INVALID');
        if (raw.length !== usize || crc32(raw) !== crc)
            throw new Error('XLSX_ZIP_CORRUPT');
        out[name] = raw;
        p += 46 + nameLen + extraLen + commentLen;
    }
    return out;
}
// ------------------------------------------------------------------ workbook
// sheets: [{ name, rows: [[cell...]], widths?: [n...] }] — rows[0] is the header.
function buildWorkbook(sheets) {
    const list = (sheets || []).map((s, i) => ({ name: String(s.name || 'Sheet' + (i + 1)).slice(0, 31), rows: s.rows || [], widths: s.widths, index: i }));
    if (!list.length)
        throw new Error('XLSX_NO_SHEETS');
    const sheetOverrides = list.map(s => '<Override PartName="/xl/worksheets/sheet' + (s.index + 1) +
        '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('');
    const sheetEntries = list.map(s => '<sheet name="' + esc(s.name) + '" sheetId="' + (s.index + 1) + '" r:id="rId' + (s.index + 1) + '"/>').join('');
    const sheetRels = list.map(s => '<Relationship Id="rId' + (s.index + 1) +
        '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (s.index + 1) + '.xml"/>').join('');
    const files = [
        { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
                '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
                '<Default Extension="xml" ContentType="application/xml"/>' +
                '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
                sheetOverrides +
                '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
                '</Types>' },
        { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
                '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
                '</Relationships>' },
        { name: 'xl/workbook.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
                '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
                'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
                '<sheets>' + sheetEntries + '</sheets></workbook>' },
        { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + sheetRels +
                '<Relationship Id="rId' + (list.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
                '</Relationships>' },
        { name: 'xl/styles.xml', data: stylesXml() }
    ].concat(list.map(s => ({ name: 'xl/worksheets/sheet' + (s.index + 1) + '.xml', data: sheetXml(s.rows, s.widths) })));
    const bytes = zip(files);
    return { bytes, sheetRows: list.map(s => ({ name: s.name, rows: Array.isArray(s.rows) ? s.rows.length : 0 })) };
}
// Re-opens a stored workbook and reports each sheet's physical row count in
// workbook order. Any structural damage (bad ZIP, CRC, missing sheet) throws.
function readSheetRowCounts(bytes) {
    const parts = unzip(bytes);
    const workbook = parts['xl/workbook.xml'];
    if (!workbook)
        throw new Error('XLSX_WORKBOOK_MISSING');
    const names = [];
    const re = /<sheet [^>]*name="([^"]*)"[^>]*r:id="rId(\d+)"/g;
    let m;
    while ((m = re.exec(workbook.toString('utf8'))) !== null)
        names.push({ name: m[1], rel: Number(m[2]) });
    if (!names.length)
        throw new Error('XLSX_WORKBOOK_MISSING');
    const rels = parts['xl/_rels/workbook.xml.rels'];
    if (!rels)
        throw new Error('XLSX_WORKBOOK_MISSING');
    const relText = rels.toString('utf8');
    return names.map(n => {
        const rm = new RegExp('<Relationship [^>]*Id="rId' + n.rel + '"[^>]*Target="([^"]*)"').exec(relText) ||
            new RegExp('<Relationship [^>]*Target="([^"]*)"[^>]*Id="rId' + n.rel + '"').exec(relText);
        if (!rm)
            throw new Error('XLSX_WORKBOOK_MISSING');
        const target = rm[1].replace(/^\//, '').replace(/^xl\//, '');
        const path = target.startsWith('worksheets/') ? 'xl/' + target : target;
        const sheet = parts[path];
        if (!sheet)
            throw new Error('XLSX_SHEET_MISSING');
        let count = 0;
        const text = sheet.toString('utf8');
        for (let i = 0; (i = text.indexOf('<row r=', i)) !== -1; i += 7)
            count++;
        return { name: n.name.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"'), rows: count };
    });
}
