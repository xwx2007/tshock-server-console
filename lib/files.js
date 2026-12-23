'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { buildZip } = require('./zip');

const WORLD_EXT = ['.wld'];
const PLAYER_EXT = ['.plr'];

function defaultWorldsDir() {
  return path.join(os.homedir(), 'Documents', 'My Games', 'Terraria', 'Worlds');
}
function defaultPlayersDir() {
  return path.join(os.homedir(), 'Documents', 'My Games', 'Terraria', 'Players');
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function isInside(parent, candidate) {
  const rel = path.relative(path.resolve(parent), path.resolve(candidate));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function safeJoin(dir, name) {
  const base = path.resolve(dir);
  const target = path.resolve(base, String(name == null ? '' : name));
  if (target !== base && !isInside(base, target)) throw new Error('非法路径');
  // 符号链接防逃逸：把已存在的最长前缀 realpath 解析后，必须仍在 base 的真实路径内。
  // base 本身是链接（如用户把存档目录软链到别的盘）时以其真实路径为准，不误伤；
  // base 内部某一级被换成指向外面的链接时直接拒绝。目标还不存在（新建文件）则查父级。
  try {
    const realBase = fs.realpathSync(base);
    let probe = target;
    while (probe !== base && !fs.existsSync(probe)) probe = path.dirname(probe);
    const realProbe = fs.realpathSync(probe);
    const suffix = path.relative(probe, target);
    const realTarget = suffix ? path.join(realProbe, suffix) : realProbe;
    if (realTarget !== realBase && !isInside(realBase, realTarget)) throw new Error('非法路径（符号链接指向目录外）');
  } catch (e) {
    if (e && /非法路径/.test(e.message)) throw e;
    // base 不存在等情况：词法校验已过，交给调用方处理不存在
  }
  return target;
}
/** 存档文件名：只要纯文件名（无路径分隔/控制字符/隐藏文件），扩展名必须对 kind。 */
function validSaveName(name, kind) {
  const n = String(name || '');
  const ext = kind === 'players' ? '.plr' : '.wld';
  return n.length > ext.length && n.length <= 180 && !/[\\/:*?"<>|\u0000-\u001f\u007f]/.test(n)
    && !n.startsWith('.') && !n.includes('..') && n.toLowerCase().endsWith(ext);
}
function isSymlink(p) { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } }

function listFiles(dir, exts) {
  if (!dir) return { exists: false, dir: null, files: [] };
  let exists = false;
  try {
    exists = fs.statSync(dir).isDirectory();
  } catch {
    exists = false;
  }
  if (!exists) return { exists: false, dir, files: [] };
  const files = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && exts.includes(path.extname(d.name).toLowerCase()))
    .map((d) => {
      const stat = fs.statSync(path.join(dir, d.name));
      return { name: d.name, size: stat.size, mtime: stat.mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  return { exists: true, dir, files };
}

function stamp(date = new Date()) {
  const p = (n, l = 2) => String(n).padStart(l, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

/**
 * 备份世界 / 角色文件到 data/backups/<时间戳>-<标签>/
 */
function createBackup({ backupRoot, worldsDir, playersDir, kinds = ['worlds', 'players'], label = 'manual' }) {
  // label 来自请求体：只留安全字符，防 ../ 把备份写到备份根目录外
  const safeLabel = String(label || 'manual').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^\.+/, '').slice(0, 40) || 'manual';
  kinds = (Array.isArray(kinds) ? kinds : []).filter((k) => k === 'worlds' || k === 'players');
  if (!kinds.length) kinds = ['worlds', 'players'];
  const name = `${stamp()}-${safeLabel}`;
  const target = ensureDir(path.join(backupRoot, name));
  const copied = [];

  const jobs = [];
  if (kinds.includes('worlds') && worldsDir) jobs.push({ kind: 'worlds', dir: worldsDir, exts: WORLD_EXT });
  if (kinds.includes('players') && playersDir) jobs.push({ kind: 'players', dir: playersDir, exts: PLAYER_EXT });

  for (const job of jobs) {
    const sub = ensureDir(path.join(target, job.kind));
    const listed = listFiles(job.dir, job.exts);
    for (const f of listed.files) {
      fs.copyFileSync(path.join(job.dir, f.name), path.join(sub, f.name));
      copied.push({ kind: job.kind, name: f.name, size: f.size });
    }
  }

  fs.writeFileSync(
    path.join(target, 'backup.json'),
    JSON.stringify({ name, createdAt: Date.now(), label: safeLabel, kinds, worldsDir, playersDir, copied }, null, 2),
    'utf8'
  );
  return { name, dir: target, copied };
}

function listBackups(backupRoot) {
  try {
    if (!fs.existsSync(backupRoot)) return [];
    return fs
      .readdirSync(backupRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => {
        const dir = path.join(backupRoot, d.name);
        let meta = {};
        try {
          meta = JSON.parse(fs.readFileSync(path.join(dir, 'backup.json'), 'utf8'));
        } catch {
          meta = {};
        }
        let size = 0;
        let count = 0;
        for (const kind of ['worlds', 'players']) {
          const sub = path.join(dir, kind);
          if (!fs.existsSync(sub)) continue;
          for (const f of fs.readdirSync(sub)) {
            size += fs.statSync(path.join(sub, f)).size;
            count += 1;
          }
        }
        return { name: d.name, mtime: fs.statSync(dir).mtimeMs, size, count, labeledAt: meta.createdAt || null, label: meta.label || '', source: meta.source || null };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}

function zipBackup(backupRoot, name) {
  const dir = safeJoin(backupRoot, name);
  if (!fs.existsSync(dir)) throw new Error('备份不存在');
  const entries = [];
  for (const kind of ['worlds', 'players']) {
    const sub = path.join(dir, kind);
    if (!fs.existsSync(sub)) continue;
    for (const f of fs.readdirSync(sub)) {
      const full = path.join(sub, f);
      // 符号链接不跟随：备份目录里被塞一个指向任意文件的链接，下载不能把它带出去
      if (isSymlink(full) || !fs.statSync(full).isFile()) continue;
      if (!validSaveName(f, kind)) continue;
      entries.push({ name: `${name}/${kind}/${f}`, data: fs.readFileSync(full) });
    }
  }
  return buildZip(entries);
}

/**
 * 从备份还原单个文件；还原前会把现有文件另存一份 .before-restore-时间戳
 */
function restoreFile({ backupRoot, backupName, kind, fileName, worldsDir, playersDir }) {
  if (kind !== 'worlds' && kind !== 'players') throw new Error('备份类型不合法');
  if (!validSaveName(fileName, kind)) throw new Error('文件名不合法，只接受 ' + (kind === 'players' ? '.plr' : '.wld') + ' 文件');
  if (!backupName || /[\\/]/.test(String(backupName)) || String(backupName).includes('..')) throw new Error('备份名不合法');
  const dir = safeJoin(backupRoot, backupName);
  const source = safeJoin(path.join(dir, kind), fileName);
  if (isSymlink(source) || !fs.existsSync(source) || !fs.statSync(source).isFile()) throw new Error('备份里没有这个文件');

  const destDir = kind === 'worlds' ? worldsDir : playersDir;
  if (!destDir) throw new Error('还没有配置对应的存档目录');
  const dest = safeJoin(destDir, fileName);
  if (isSymlink(dest)) throw new Error('目标文件是符号链接，为安全没覆盖，先手动处理它');

  let safety = null;
  if (fs.existsSync(dest)) {
    safety = `${fileName}.before-restore-${stamp()}`;
    fs.copyFileSync(dest, path.join(destDir, safety));
  }
  // 临时文件 + rename：不跟随目标处预埋的链接，也不留半截文件
  const tmp = dest + '.panel-restore-' + process.pid + '-' + Date.now();
  fs.copyFileSync(source, tmp, fs.constants.COPYFILE_EXCL);
  fs.renameSync(tmp, dest);
  return { restored: fileName, safetyCopy: safety, destDir };
}

module.exports = {
  WORLD_EXT,
  PLAYER_EXT,
  defaultWorldsDir,
  defaultPlayersDir,
  listFiles,
  listBackups,
  createBackup,
  zipBackup,
  restoreFile,
  safeJoin,
  validSaveName,
  isSymlink,
  ensureDir,
  stamp
};
