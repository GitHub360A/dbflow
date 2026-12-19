'use strict';

/**
 * 极简 ZIP 打包 / 解包（零第三方依赖）：
 *   - makeZip(files, { deflate: true })：支持 store(0) 与 deflate(8)
 *   - extractZip(buf, destDir)：解析中央目录并安全解压（拒绝路径穿越/加密/ZIP64/超限）
 * 仅用于导出任务 JSON 与更新包暂存解压，不追求 ZIP 全特性。
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

let CRC_TABLE = null;
function crcTable() {
  if (CRC_TABLE) return CRC_TABLE;
  CRC_TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    CRC_TABLE[n] = c >>> 0;
  }
  return CRC_TABLE;
}

function crc32(buf) {
  const table = crcTable();
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/** 校验 ZIP 条目名：拒绝绝对路径、盘符、反斜杠、NUL 与 .. 段 */
function assertSafeZipName(rawName) {
  const raw = String(rawName == null ? '' : rawName);
  if (!raw || raw.indexOf('\\') !== -1 || raw.indexOf('\0') !== -1 ||
      raw.startsWith('/') || /^[A-Za-z]:/.test(raw) ||
      raw.split('/').some(function (seg) { return seg === '..'; })) {
    throw new Error('ZIP 条目文件名不合法: ' + raw);
  }
  return raw;
}

/**
 * files: [{ name: 'a.json', data: string|Buffer }]
 * opts: { deflate?: boolean }
 * 返回 ZIP Buffer。
 */
function makeZip(files, opts) {
  opts = opts || {};
  const useDeflate = !!opts.deflate;
  const chunks = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const time = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xFFFF;
  const date = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xFFFF;

  files.forEach(function (f) {
    const rawName = assertSafeZipName(f.name);
    const nameBuf = Buffer.from(rawName, 'utf8');
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data), 'utf8');
    const crc = crc32(data);
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? zlib.deflateRawSync(data) : data;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, payload);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);

    offset += local.length + nameBuf.length + payload.length;
  });

  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([Buffer.concat(chunks), cdBuf, eocd]);
}

/**
 * 安全解压 ZIP Buffer 到 destDir（仅 store/deflate，无加密）。
 * 返回 { files, dirs, bytes, names }。
 */
function extractZip(buf, destDir, opts) {
  opts = opts || {};
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('ZIP 内容为空或损坏');
  const maxFiles = opts.maxFiles || 2000;
  const maxTotalBytes = opts.maxTotalBytes || 400 * 1024 * 1024;

  // 1) 找 EOCD（末尾最多 65557 字节）
  let eocdPos = -1;
  const minPos = Math.max(0, buf.length - 22 - 0xFFFF);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocdPos = i; break; }
  }
  if (eocdPos < 0) throw new Error('ZIP 缺少目录结尾记录（EOCD）');
  const diskNo = buf.readUInt16LE(eocdPos + 4);
  const cdDisk = buf.readUInt16LE(eocdPos + 6);
  let totalEntries = buf.readUInt16LE(eocdPos + 10);
  const cdSize = buf.readUInt32LE(eocdPos + 12);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);
  if (diskNo !== 0 || cdDisk !== 0) throw new Error('不支持分卷 ZIP');
  if (totalEntries === 0xFFFF || cdOffset === 0xFFFFFFFF || cdSize === 0xFFFFFFFF) throw new Error('不支持 ZIP64 更新包');
  if (totalEntries > maxFiles) throw new Error('ZIP 条目过多: ' + totalEntries);
  if (cdOffset + cdSize > buf.length) throw new Error('ZIP 中央目录越界');

  // 2) 解析中央目录
  const entries = [];
  let p = cdOffset;
  for (let n = 0; n < totalEntries; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('ZIP 中央目录损坏');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const extAttr = buf.readUInt32LE(p + 38);
    const localOffset = buf.readUInt32LE(p + 42);
    if (p + 46 + nameLen > buf.length) throw new Error('ZIP 条目名越界');
    const name = assertSafeZipName(buf.slice(p + 46, p + 46 + nameLen).toString('utf8'));
    const isDir = /\/$/.test(name);
    const unixMode = (extAttr >>> 16) & 0o170000;
    if (unixMode === 0o120000) throw new Error('ZIP 包含符号链接，已拒绝: ' + name);
    if (flags & 0x0001) throw new Error('不支持加密 ZIP 条目: ' + name);
    if (method !== 0 && method !== 8) throw new Error('不支持的压缩方式 ' + method + ': ' + name);
    if (uncompSize > maxTotalBytes) throw new Error('ZIP 条目解压后过大: ' + name);
    entries.push({ name: name, dir: isDir, method: method, crc: crc, compSize: compSize, uncompSize: uncompSize, localOffset: localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }

  // 3) 解压写入（先校验总量，再写）
  let totalBytes = 0;
  const names = [];
  for (const e of entries) totalBytes += e.uncompSize;
  if (totalBytes > maxTotalBytes) throw new Error('ZIP 解压后总体积过大');

  fs.mkdirSync(destDir, { recursive: true });
  const root = path.resolve(destDir);
  let files = 0;
  let dirs = 0;
  for (const e of entries) {
    const target = path.resolve(root, e.name);
    if (target !== root && !target.startsWith(root + path.sep)) throw new Error('ZIP 条目路径越界: ' + e.name);
    if (e.dir) { fs.mkdirSync(target, { recursive: true }); dirs++; continue; }
    const lo = e.localOffset;
    if (lo + 30 > buf.length || buf.readUInt32LE(lo) !== 0x04034b50) throw new Error('ZIP 本地头损坏: ' + e.name);
    const lNameLen = buf.readUInt16LE(lo + 26);
    const lExtraLen = buf.readUInt16LE(lo + 28);
    const dataStart = lo + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + e.compSize;
    if (dataEnd > buf.length) throw new Error('ZIP 条目数据越界: ' + e.name);
    const raw = buf.slice(dataStart, dataEnd);
    let out;
    if (e.method === 0) {
      out = raw;
    } else {
      try {
        out = zlib.inflateRawSync(raw, { maxOutputLength: Math.min(e.uncompSize + 1024, maxTotalBytes) });
      } catch (err) {
        throw new Error('ZIP 解压失败 ' + e.name + '：' + err.message);
      }
    }
    if (out.length !== e.uncompSize) throw new Error('ZIP 条目大小不符: ' + e.name);
    if (crc32(out) !== (e.crc >>> 0)) throw new Error('ZIP 条目 CRC 校验失败: ' + e.name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, out);
    names.push(e.name);
    files++;
  }
  return { files: files, dirs: dirs, bytes: totalBytes, names: names };
}

module.exports = { makeZip: makeZip, extractZip: extractZip, crc32: crc32, assertSafeZipName: assertSafeZipName };
