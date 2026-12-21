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
  const target = path.resolve(base, name);
  if (target !== base && !isInside(base, target)) throw new Error('非法路径');
  return target;
}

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
  const name = `${stamp()}-${label}`;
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
    JSON.stringify({ name, createdAt: Date.now(), label, kinds, worldsDir, playersDir, copied }, null, 2),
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
      if (!fs.statSync(full).isFile()) continue;
      entries.push({ name: `${name}/${kind}/${f}`, data: fs.readFileSync(full) });
    }
  }
  return buildZip(entries);
}

/**
 * 从备份还原单个文件；还原前会把现有文件另存一份 .before-restore-时间戳
 */
function restoreFile({ backupRoot, backupName, kind, fileName, worldsDir, playersDir }) {
  const dir = safeJoin(backupRoot, backupName);
  const source = safeJoin(path.join(dir, kind), fileName);
  if (!fs.existsSync(source)) throw new Error('备份里没有这个文件');

  const destDir = kind === 'worlds' ? worldsDir : playersDir;
  if (!destDir) throw new Error('还没有配置对应的存档目录');
  const dest = safeJoin(destDir, fileName);

  let safety = null;
  if (fs.existsSync(dest)) {
    safety = `${fileName}.before-restore-${stamp()}`;
    fs.copyFileSync(dest, path.join(destDir, safety));
  }
  fs.copyFileSync(source, dest);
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
  ensureDir,
  stamp
};
