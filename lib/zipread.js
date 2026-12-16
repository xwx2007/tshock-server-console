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
  const total = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out = [];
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
        data = zlib.inflateRawSync(raw);
      } catch {
        continue; // 破坏的条目直接跳过，别让整包失败
      }
    } else continue;

    out.push({ name, size: rawSize || data.length, data });
  }
  return out;
}

module.exports = { readZip };
