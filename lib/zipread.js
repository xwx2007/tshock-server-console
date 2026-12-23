'use strict';
/**
 * 最小可用的 ZIP 读取器（只做解包，不依赖任何第三方库）。
 *
 * 为什么自己写：安装包要求「下载即用」，不能带 node_modules；Node 内置只有 zlib，
 * 没有 zip 容器解析。插件包（Plugins.zip 等）基本都是 deflate/store 两种方法，
 * 这里按中央目录读条目，再用 zlib.inflateRawSync 解压，够用且不会因为路径穿越写出目录外。
 */

const zlib = require('zlib');

const SIG_EOCD = 0x06054b50;
const SIG_CEN = 0x02014b50;
const MAX_OUTPUT = 256 * 1024 * 1024; // 单条目/总解压上限，防 zip 炸弹把内存撑爆
const MAX_ENTRIES = 10000;

/** 条目名是否安全：拒绝绝对路径、盘符、.. 穿越段（zip-slip） */
function isSafeEntryName(name) {
  const n = String(name || '').replace(/\\/g, '/');
  if (!n || n.startsWith('/') || /^[A-Za-z]:/.test(n)) return false;
  return !n.split('/').some((seg) => seg === '..');
}

/** 只读中央目录列条目（不解压），给外部解压前做 zip-slip / 符号链接预检 */
function listZipEntries(buf) {
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error('不是有效的 zip（找不到中央目录）');
  const total = Math.min(buf.readUInt16LE(eocd + 10), MAX_ENTRIES);
  let off = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < total; i++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== SIG_CEN) break;
    const flags = buf.readUInt16LE(off + 8);
    const rawSize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const extAttr = buf.readUInt32LE(off + 38);
    const name = decodeName(buf.slice(off + 46, off + 46 + nameLen), flags);
    off += 46 + nameLen + extraLen + commentLen;
    out.push({ name, size: rawSize, isSymlink: ((extAttr >>> 16) & 0o170000) === 0o120000 });
  }
  return out;
}

/** 从尾部找中央目录结束记录（有注释时不一定在最后 22 字节） */
function findEocd(buf) {
  const max = Math.min(buf.length, 65557);
  for (let i = buf.length - 22; i >= buf.length - max; i--) {
    if (i < 0) break;
    if (buf.readUInt32LE(i) === SIG_EOCD) return i;
  }
  return -1;
}

/** 名字编码：bit 11 = UTF-8，否则多半是 GBK/CP437，只能尽力而为 */
function decodeName(raw, flags) {
  if (flags & 0x800) return raw.toString('utf8');
  try {
    const s = raw.toString('utf8');
    if (!s.includes('\uFFFD')) return s;
  } catch {
    /* 落到下面 */
  }
  return raw.toString('latin1');
}

/**
 * @param {Buffer} buf zip 文件内容
 * @returns {Array<{name:string,size:number,data:Buffer}>}
 */
function readZip(buf) {
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error('不是有效的 zip（找不到中央目录）');
  const total = Math.min(buf.readUInt16LE(eocd + 10), MAX_ENTRIES);
  let off = buf.readUInt32LE(eocd + 16);
  const out = [];
  let totalOut = 0;
  for (let i = 0; i < total; i++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== SIG_CEN) break;
    const flags = buf.readUInt16LE(off + 8);
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const rawSize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = decodeName(buf.slice(off + 46, off + 46 + nameLen), flags);
    off += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue; // 目录项
    if (!isSafeEntryName(name)) continue; // zip-slip 条目直接跳过，绝不落盘
    if (rawSize > MAX_OUTPUT) continue; // 声明大小就超限，跳过
    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const start = localOff + 30 + lNameLen + lExtraLen;
    const raw = buf.slice(start, start + compSize);
    if (raw.length !== compSize) continue;

    let data;
    if (method === 0) data = raw;
    else if (method === 8) {
      try {
        data = zlib.inflateRawSync(raw, { maxOutputLength: MAX_OUTPUT });
      } catch {
        continue; // 破坏的条目直接跳过，别让整包失败
      }
    } else continue;

    if (data.length > MAX_OUTPUT || totalOut + data.length > MAX_OUTPUT) continue;
    totalOut += data.length;
    out.push({ name, size: rawSize || data.length, data });
  }
  return out;
}

module.exports = { readZip, listZipEntries, isSafeEntryName, MAX_OUTPUT };
