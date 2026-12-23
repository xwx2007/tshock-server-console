'use strict';

/**
 * 服务器库（Server Library）
 *
 * 一条记录 = 一套服务端文件所在的那个文件夹。面板<b>不</b>复制这些文件，只登记路径和版本；
 * 实例（config.servers）通过 libraryId 引用库条目，所以同一套文件可以给多个实例用，
 * 但每个实例的世界目录必须自己一份（见 Worlds 规则）。
 *
 * 数据落在 data/library.json，结构：
 *   { items: [ { id, kind:"tshock"|"vanilla", version, dir, exe, sizeBytes, detectedBy, createdAt } ] }
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { listZipEntries, isSafeEntryName } = require('./zipread');

const KINDS = {
  vanilla: {
    label: '原版',
    linux: ['TerrariaServer.bin.x86_64'],
    win: ['TerrariaServer.exe'],
  },
  tshock: {
    label: 'TShock',
    linux: ['TShock.Server'],
    win: ['TShock.Server.exe'],
  },
};

let LIB_PATH = '';
let cache = null;

function init(dataDir) {
  LIB_PATH = path.join(dataDir, 'library.json');
  cache = null;
}

function readAll() {
  if (cache) return cache;
  let db = { items: [] };
  try {
    db = JSON.parse(fs.readFileSync(LIB_PATH, 'utf8'));
  } catch {
    db = { items: [] };
  }
  if (!Array.isArray(db.items)) db.items = [];
  cache = db;
  return db;
}

function writeAll(db) {
  cache = db;
  fs.mkdirSync(path.dirname(LIB_PATH), { recursive: true });
  fs.writeFileSync(LIB_PATH, JSON.stringify(db, null, 2), 'utf8');
}

function list() {
  return readAll().items.slice();
}

function get(id) {
  return readAll().items.find((x) => x.id === id) || null;
}

/* ------------------------------ 大小与磁盘 ------------------------------ */

/** 目录占用（最多数 20 万个文件，够用又不至于卡死） */
async function dirSize(dir) {
  let total = 0;
  let n = 0;
  const stack = [dir];
  while (stack.length && n < 200000) {
    const cur = stack.pop();
    let ents;
    try {
      ents = await fs.promises.readdir(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      const p = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) {
        n++;
        try {
          total += (await fs.promises.stat(p)).size;
        } catch {
          /* 忽略读不到的文件 */
        }
      }
    }
  }
  return total;
}

/** 目标目录所在分区的剩余空间（字节），拿不到就返回 null */
async function freeSpace(dir) {
  try {
    const probe = await nearestExisting(dir);
    const st = await fs.promises.statfs(probe);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return null;
  }
}

async function nearestExisting(p) {
  let cur = path.resolve(p || '.');
  for (let i = 0; i < 24; i++) {
    try {
      const st = await fs.promises.stat(cur);
      if (st.isDirectory()) return cur;
    } catch {
      /* 往上找 */
    }
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return '.';
}

/* ------------------------------ 识别 ------------------------------ */

function findExe(dir, strict) {
  for (const kind of Object.keys(KINDS)) {
    for (const name of KINDS[kind].linux.concat(KINDS[kind].win)) {
      const p = path.join(dir, name);
      if (fs.existsSync(p)) return { kind, exe: p, exeName: name };
    }
  }
  if (strict) return null; // 扫描时只认本层，别把父目录也算成一套服务端
  // TShock 的 Windows 包有时主程序叫 TShock.Server.exe 但放在子目录里，兜底看一层
  try {
    for (const name of fs.readdirSync(dir)) {
      const sub = path.join(dir, name);
      if (!fs.statSync(sub).isDirectory()) continue;
      for (const kind of Object.keys(KINDS)) {
        for (const exe of KINDS[kind].linux.concat(KINDS[kind].win)) {
          const p = path.join(sub, exe);
          if (fs.existsSync(p)) return { kind, exe: p, exeName: exe, nested: true };
        }
      }
    }
  } catch {
    /* 目录读不了就算了 */
  }
  return null;
}

/** 从二进制里捞版本号（只读头尾各 6MB，够覆盖 .NET 的字符串堆） */
async function versionFromBinary(file) {
  let fh;
  try {
    fh = await fs.promises.open(file, 'r');
    const st = await fh.stat();
    const chunk = 6 * 1024 * 1024;
    const bufs = [];
    bufs.push((await fh.read(Buffer.alloc(Math.min(chunk, st.size)), 0, Math.min(chunk, st.size), 0)).buffer);
    if (st.size > chunk) {
      const start = Math.max(0, st.size - chunk);
      bufs.push((await fh.read(Buffer.alloc(st.size - start), 0, st.size - start, start)).buffer);
    }
    const hay = Buffer.concat(bufs).toString('latin1');
    // 优先 "Terraria Server v1.4.6.1" 这种明确写法
    let m = /Terraria Server v(\d+\.\d+(?:\.\d+){0,2})/.exec(hay);
    if (m) return m[1];
    m = /1\.4\.\d+(?:\.\d+){0,2}/.exec(hay);
    return m ? m[0] : '';
  } catch {
    return '';
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

async function detectVersion(dir, kind) {
  const exeInfo = findExe(dir);
  // 1) 目录里的小文本（官方包有 changelog.txt / version.txt）
  for (const name of ['changelog.txt', 'CHANGELOG.txt', 'version.txt', 'Version.txt']) {
    const p = path.join(dir, name);
    try {
      const head = (await fs.promises.readFile(p, 'utf8')).slice(0, 4000);
      const m = head.match(/1\.4\.\d+(?:\.\d+){0,2}/);
      if (m) return { version: m[0], source: 'file:' + name };
    } catch {
      /* 没这个文件 */
    }
  }
  // 2) TShock：先看日志里的 "TShock 6.2.1.0 now running"，再看 deps
  if (kind === 'tshock') {
    for (const name of ['ServerLog.txt', 'log/ServerLog.txt']) {
      try {
        const txt = (await fs.promises.readFile(path.join(dir, name), 'utf8')).slice(-200000);
        const m = txt.match(/TShock\s+(\d+\.\d+\.\d+)/);
        if (m) return { version: m[1], source: 'log' };
      } catch {
        /* 没日志 */
      }
    }
    const deps = path.join(dir, 'ServerPlugins', 'TShockAPI.deps.json');
    try {
      const j = JSON.parse(await fs.promises.readFile(deps, 'utf8'));
      for (const k of Object.keys(j.libraries || {})) {
        const m = /^TShock\/(\d+\.\d+\.\d+)/.exec(k);
        if (m) return { version: m[1], source: 'deps' };
      }
    } catch {
      /* 没 deps */
    }
  }
  // 3) 二进制字符串
  if (exeInfo) {
    const v = await versionFromBinary(exeInfo.exe);
    if (v) return { version: v, source: 'binary' };
  }
  // 4) 目录名（/opt/terraria-1461、TShock-6.2.1-for-Terraria-1.4.5.8）
  const base = path.basename(dir);
  let m = /(?:^|[^\d])(\d)_(\d)_(\d)(?:_(\d))?(?:[^\d]|$)/.exec(base);
  if (m) return { version: `${m[1]}.${m[2]}.${m[3]}${m[4] ? '.' + m[4] : ''}`, source: 'dirname' };
  m = /(\d+\.\d+\.\d+)/.exec(base);
  if (m) return { version: m[1], source: 'dirname' };
  return { version: '', source: '' };
}

/* ------------------------------ 校验 ------------------------------ */

const MIN_FREE = 2 * 1024 * 1024 * 1024; // 2GB

/**
 * 入库 / 建实例前的体检。任何一条不合格都不许继续（前端按 checks 逐条显示）。
 * opts.busyDirs：正在被运行中实例占用的目录集合
 */
async function inspect(dir, opts = {}) {
  const abs = path.resolve(String(dir || ''));
  const checks = [];
  const push = (key, ok, msg, fatal = true) => checks.push({ key, ok, msg, fatal });

  const exists = fs.existsSync(abs);
  push('exists', exists, exists ? '目录存在' : `目录不存在：${abs}`);
  if (!exists) return { dir: abs, ok: false, checks, kind: '', version: '', exe: '', sizeBytes: 0 };

  const st = fs.statSync(abs);
  push('isDir', st.isDirectory(), st.isDirectory() ? '是个文件夹' : '给的是个文件，不是文件夹');
  if (!st.isDirectory()) return { dir: abs, ok: false, checks, kind: '', version: '', exe: '', sizeBytes: 0 };

  const found = findExe(abs);
  push(
    'exe',
    !!found,
    found ? `找到服务端：${path.basename(found.exe)}` : '没找到 TerrariaServer(.bin.x86_64/.exe) 或 TShock.Server'
  );

  let writable = false;
  try {
    const probe = path.join(abs, '.plaza-write-test');
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    writable = true;
  } catch {
    writable = false;
  }
  push('writable', writable, writable ? '目录可写' : '目录不可写（权限不够，实例存不了档）');

  // 集中数据布局：世界存 <root>/data/worlds，程序目录不再建 Worlds。
  const worlds = opts.worldsDir ? path.resolve(String(opts.worldsDir)) : '';
  let worldsOk = true;
  if (worlds) {
    try { fs.mkdirSync(worlds, { recursive: true }); worldsOk = fs.existsSync(worlds); } catch { worldsOk = false; }
  }
  push('worlds', worldsOk, worlds ? (worldsOk ? '集中世界目录可用：' + worlds : '建不出集中世界目录：' + worlds) : '世界将存集中数据区', !!worlds);

  const free = await freeSpace(abs);
  if (free === null) push('space', true, '磁盘空间读不到（跳过）', false);
  else push('space', free > MIN_FREE, `剩余 ${(free / 1024 ** 3).toFixed(1)} GB${free > MIN_FREE ? '' : '（低于 2 GB）'}`);

  const busy = (opts.busyDirs || new Set()).has(abs);
  push('busy', !busy, busy ? '这个目录正被一个运行中的实例占用' : '没有运行中的实例占着');

  let version = '';
  let vSource = '';
  let kind = found ? found.kind : opts.kind || '';
  if (opts.kind && found && opts.kind !== found.kind) {
    push('kindMatch', false, `目录里是 ${KINDS[found.kind].label} 的服务端，和选的类型不一致`);
  }
  if (found || opts.kind) {
    const v = await detectVersion(abs, kind);
    version = v.version;
    vSource = v.source;
  }
  const sizeBytes = await dirSize(abs).catch(() => 0);

  return {
    dir: abs,
    ok: checks.every((c) => c.ok || !c.fatal),
    kind,
    exe: found ? found.exe : '',
    exeName: found ? found.exeName : '',
    version,
    versionSource: vSource,
    sizeBytes,
    freeBytes: free,
    checks,
  };
}

/* ------------------------------ 扫描 ------------------------------ */

/**
 * 扫一个根目录，往下 depth 层，找含服务端的文件夹。
 * 只读，不改任何东西；结果交给用户勾选再入库。
 */
async function scan(root, depth = 2) {
  const abs = path.resolve(String(root || '/'));
  const out = [];
  const seen = new Set();
  async function walk(dir, level) {
    if (level > depth) return;
    let ents;
    try {
      ents = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const hit = seen.has(dir) ? null : findExe(dir, true);
    if (hit) {
      seen.add(dir);
      const v = await detectVersion(dir, hit.kind);
      out.push({
        dir,
        kind: hit.kind,
        exe: hit.exe,
        version: v.version,
        versionSource: v.source,
        sizeBytes: await dirSize(dir).catch(() => 0),
      });
    }
    // 命中的目录照样下探：一套服务端里可能还套着别的版本，父目录也不能把子目录吃掉
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      const name = e.name;
      if (name === 'node_modules' || name === '.git' || name === 'Worlds' || name.startsWith('.')) continue;
      await walk(path.join(dir, name), level + 1);
    }
  }
  await walk(abs, 0);
  return out;
}

/* ------------------------------ 入库 ------------------------------ */

function newId(kind, version) {
  const base = `${kind}-${(version || 'x').replace(/\./g, '')}`;
  const taken = new Set(list().map((x) => x.id));
  let id = base;
  let n = 2;
  while (taken.has(id)) id = `${base}-${n++}`;
  return id;
}

/** 幂等入库：同一个 dir 不会重复登记 */
async function add({ dir, kind, version, detectedBy, exe }) {
  const abs = path.resolve(String(dir || ''));
  const exist = list().find((x) => path.resolve(x.dir) === abs);
  if (exist) return { item: exist, existed: true };
  const info = await inspect(abs, { kind });
  const finalKind = kind || info.kind;
  const finalVersion = info.version || version || '';
  const item = {
    id: newId(finalKind, finalVersion),
    kind: finalKind,
    version: finalVersion,
    dir: abs,
    exe: exe || info.exe || '',
    sizeBytes: info.sizeBytes || 0,
    detectedBy: detectedBy || 'import',
    createdAt: Date.now(),
  };
  const db = readAll();
  db.items.push(item);
  writeAll(db);
  return { item, existed: false };
}

async function redetect(id) {
  const db = readAll();
  const it = db.items.find((x) => x.id === id);
  if (!it) return null;
  const info = await inspect(it.dir, { kind: it.kind });
  it.version = info.version || it.version || '';
  it.kind = info.kind || it.kind;
  it.sizeBytes = info.sizeBytes || it.sizeBytes || 0;
  it.detectedAt = Date.now();
  writeAll(db);
  return it;
}

function rename(id, name) {
  const db = readAll();
  const it = db.items.find((x) => x.id === id);
  if (!it) return null;
  const clean = String(name == null ? '' : name).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 40);
  if (clean) it.name = clean;
  else delete it.name;
  it.updatedAt = Date.now();
  writeAll(db);
  return it;
}

function remove(id, refCount) {
  if (refCount > 0) {
    const e = new Error(`还有 ${refCount} 个实例在用这个文件夹，先删实例`);
    e.code = 'IN_USE';
    throw e;
  }
  const db = readAll();
  const i = db.items.findIndex((x) => x.id === id);
  if (i < 0) return false;
  db.items.splice(i, 1);
  writeAll(db);
  return true;
}

/* ------------------------------ 下载 ------------------------------ */

/** 官方 Linux 服务端最高到 1.4.6.1；1.4.6.2 起只发 Windows */
const LAST_LINUX_VANILLA = [1, 4, 6, 1];

function cmpVer(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

/** 能不能下 Linux 版原版；不能就给一句人话 */
function vanillaLinuxSupported(version) {
  const v = String(version || '').trim();
  if (!/^\d+(\.\d+){1,3}$/.test(v)) return { ok: false, reason: `版本号写成 1.4.6.1 这种格式，收到的是「${v}」` };
  if (cmpVer(v, LAST_LINUX_VANILLA.join('.')) > 0) {
    return {
      ok: false,
      reason: `该版本无 Linux 服务端：官方从 1.4.6.2 起只发 Windows 包，Linux 最高到 ${LAST_LINUX_VANILLA.join('.')}`,
    };
  }
  return { ok: true };
}

function which(cmd) {
  return new Promise((resolve) => {
    execFile(process.platform === 'win32' ? 'where' : 'which', [cmd], (err, stdout) => {
      resolve(err ? '' : String(stdout).split(/\r?\n/)[0].trim());
    });
  });
}

/** 用一个外部命令解压（zip / tar），跨平台挑能用的 */
async function extract(archive, dest) {
  // zip-slip 预检：外部解压器（unzip/PowerShell）行为不一，条目名/符号链接先自己验一遍
  if (/\.zip$/i.test(archive)) {
    let entries = null;
    try { entries = listZipEntries(fs.readFileSync(archive)); } catch { entries = null; }
    if (entries) {
      const bad = entries.find((e) => !isSafeEntryName(e.name) || e.isSymlink);
      if (bad) throw new Error('压缩包里有不安全的条目（路径穿越或符号链接）：' + bad.name.slice(0, 120));
    }
  }
  fs.mkdirSync(dest, { recursive: true });
  if (process.platform === 'win32') {
    const pwsh = await which('pwsh');
    const ps = pwsh || (await which('powershell'));
    if (!ps) throw new Error('没找到 PowerShell，解压不了');
    await run(ps, [
      '-NoProfile',
      '-Command',
      `Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`,
    ]);
    return;
  }
  if (/\.zip$/i.test(archive)) {
    const unzip = await which('unzip');
    if (unzip) return run(unzip, ['-oq', archive, '-d', dest]);
    const py = (await which('python3')) || (await which('python'));
    if (py) return run(py, ['-m', 'zipfile', '-e', archive, dest]);
    throw new Error('这台机器没有 unzip / python3，装一个或者手动解压');
  }
  return run('tar', ['-xzf', archive, '-C', dest, '--no-absolute-filenames']);
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 10 * 60 * 1000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message).slice(0, 400)));
      resolve(stdout);
    });
  });
}

const ALL_EXE = ['TerrariaServer.bin.x86_64', 'TerrariaServer.exe', 'TShock.Server', 'TShock.Server.exe', 'TShock.Server.dll'];

/**
 * 官方包层层套娃：terraria-server-1461/1461/Windows/*。
 * 把真正含服务端的那层整体提到 dest 根，空壳留着不管（里面可能还有别的平台文件）。
 */
function flattenToServerDir(dest) {
  const hasExe = (d) => ALL_EXE.some((n) => fs.existsSync(path.join(d, n)));
  if (hasExe(dest)) return { dir: dest, moved: false };
  const walk = (dir, depth) => {
    if (depth > 3) return null;
    let ents;
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    const names = ents.filter((e) => e.isDirectory()).map((e) => e.name);
    const plat = process.platform === 'win32' ? /^windows$/i : /^linux$/i;
    names.sort((a, b) => (plat.test(b) ? 1 : 0) - (plat.test(a) ? 1 : 0));
    for (const name of names) {
      const sub = path.join(dir, name);
      if (hasExe(sub)) return sub;
      const deeper = walk(sub, depth + 1);
      if (deeper) return deeper;
    }
    return null;
  };
  const src = walk(dest, 0);
  if (!src || src === dest) return { dir: dest, moved: false };
  for (const name of fs.readdirSync(src)) {
    const from = path.join(src, name);
    const to = path.join(dest, name);
    if (fs.existsSync(to)) continue;
    fs.renameSync(from, to);
  }
  // 自底向上清掉变空的外壳
  const rel = path.relative(dest, src).split(path.sep).filter(Boolean);
  for (let i = rel.length; i >= 1; i--) {
    const p = path.join(dest, ...rel.slice(0, i));
    try {
      if (!fs.readdirSync(p).length) fs.rmdirSync(p);
    } catch {
      /* 还有东西就留着 */
    }
  }
  return { dir: dest, moved: true, from: src };
}

module.exports = {
  init,
  list,
  get,
  rename,
  inspect,
  scan,
  add,
  redetect,
  remove,
  dirSize,
  freeSpace,
  detectVersion,
  findExe,
  flattenToServerDir,
  vanillaLinuxSupported,
  extract,
  which,
  run,
  KINDS,
};
