'use strict';
/**
 * 自动环境检测 —— 打开面板就体检一遍，不用手动点「检测」
 *
 * 检查链：找服务器目录 → 读 config → REST 端口 → 令牌 → 进程 → 世界/插件/玩家 → 备份 → 安全
 * 每一项给出 ok / warn / fail / skip 和一句人话结论 + 能点的修复动作。
 */

const fs = require('fs');
const path = require('path');
const net = require('net');
const os = require('os');

// Windows 是 TShock.Server.exe；Linux 是 TShock.Server（apphost），少数包只给 TShock.Server.dll
const SERVER_NAMES =
  process.platform === 'win32' ? ['TShock.Server.exe'] : ['TShock.Server', 'TShock.Server.dll'];
const EXE = SERVER_NAMES[0];

function hasServer(dir) {
  return SERVER_NAMES.some((n) => isFile(path.join(dir, n)));
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}
function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}
function countExt(dir, ext) {
  try {
    return fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith(ext)).length;
  } catch {
    return -1;
  }
}
function sizeOf(p) {
  try {
    return fs.statSync(p).size;
  } catch {
    return 0;
  }
}
function fmtSize(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return (i === 0 ? n : n.toFixed(1)) + ' ' + u[i];
}

/** 盘符列表（Windows）；非 Windows 返回 ['/'] */
function drives() {
  if (process.platform !== 'win32') return ['/'];
  const out = [];
  for (let c = 67; c <= 90; c++) {
    const p = String.fromCharCode(c) + ':\\';
    if (isDir(p)) out.push(p);
  }
  return out;
}

/**
 * 找出所有含 TShock.Server.exe 的目录
 * 只扫"根目录本身 + 一层子目录"，不递归深挖，避免卡死
 *
 * opts.wide = false 时只扫传进来的已知目录（AI 自己调体检时用这个），
 * 不去翻盘符根和用户的桌面/下载/文档 —— 那是用户手动点「检测」才做的事。
 */
function findTShockDirs(seedDirs = [], opts = {}) {
  const wide = opts.wide !== false;
  const found = [];
  const seen = new Set();
  const roots = [];

  for (const d of seedDirs) {
    if (!d) continue;
    const clean = String(d).replace(/[\\/]+$/, '');
    if (isDir(clean)) {
      roots.push(clean);
      const parent = path.dirname(clean);
      if (parent && parent !== clean) roots.push(parent);
    }
  }
  if (wide) {
    for (const d of drives()) roots.push(d);
    const home = process.env.USERPROFILE || os.homedir();
    for (const sub of ['Desktop', 'Downloads', 'Documents']) {
      roots.push(path.join(home, sub));
    }
  }

  for (const root of roots) {
    if (seen.has(root)) continue;
    seen.add(root);
    // 根目录本身
    if (hasServer(root)) {
      if (!found.includes(root)) found.push(root);
      continue;
    }
    // 一层子目录
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    let budget = 300;
    for (const e of entries) {
      if (budget-- <= 0) break;
      if (!e.isDirectory()) continue;
      const p = path.join(root, e.name);
      if (hasServer(p)) {
        if (!found.includes(p)) found.push(p);
      }
    }
    if (found.length >= 8) break;
  }
  return found;
}

/** TCP 端口是否有人监听 */
function probePort(port, host = '127.0.0.1', timeout = 900) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(v);
    };
    sock.setTimeout(timeout);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
    sock.connect(port, host);
  });
}

/** 读 tshock/config.json 的 Settings */
function readTshockConfig(dir) {
  const p = path.join(dir, 'tshock', 'config.json');
  if (!isFile(p)) return { ok: false, path: p, reason: 'missing' };
  try {
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    const s = j.Settings || j;
    return { ok: true, path: p, settings: s, nested: !!j.Settings };
  } catch (err) {
    return { ok: false, path: p, reason: 'parse', error: err.message };
  }
}

/**
 * 跑完整体检
 * @param {object} ctx { config, procStatus, restProbe }
 *   restProbe: async () => ({ ok, error })   —— 用当前令牌打一次 REST
 */
async function run(ctx = {}) {
  const config = ctx.config || {};
  const items = [];
  const push = (key, label, status, detail, extra = {}) =>
    items.push(Object.assign({ key, label, status, detail }, extra));

  const searchDirs = [];
  if (config.tshock && config.tshock.dir) searchDirs.push(config.tshock.dir);
  if (config.paths) {
    if (config.paths.worlds) searchDirs.push(path.dirname(String(config.paths.worlds).replace(/[\\/]+$/, '')));
    if (config.paths.plugins) searchDirs.push(String(config.paths.plugins).replace(/[\\/]+$/, ''));
  }

  /* --- 1. 服务器目录 --- */
  // ctx.wide === false 时只认已经配好的路径，不扫盘符、不翻桌面/下载/文档
  const dirs = findTShockDirs(searchDirs, { wide: ctx.wide !== false });
  const configured = config.tshock && config.tshock.dir ? String(config.tshock.dir) : '';
  let serverDir = '';

  if (configured && hasServer(configured)) {
    serverDir = configured;
    push('dir', '服务器目录', 'ok', configured, { dir: configured, dirs });
  } else if (dirs.length === 1) {
    serverDir = dirs[0];
    push('dir', '服务器目录', 'ok', `自动找到：${dirs[0]}`, { dir: dirs[0], dirs, suggest: dirs[0] });
  } else if (dirs.length > 1) {
    push('dir', '服务器目录', 'warn', `找到 ${dirs.length} 个 TShock 目录，请选一个`, { dirs });
  } else {
    push('dir', '服务器目录', 'fail', '没找到 ' + EXE + '。把下载好的服务端解压到任意位置后点「重新检测」。', { dirs });
  }

  /* --- 2. 配置文件 --- */
  let settings = null;
  if (serverDir) {
    const c = readTshockConfig(serverDir);
    if (c.ok) {
      settings = c.settings;
      push('cfg', '服务器配置', 'ok', 'tshock/config.json 可读', { configPath: c.path });
    } else if (c.reason === 'missing') {
      push('cfg', '服务器配置', 'warn', '还没有 tshock/config.json —— 说明这服还没成功启动过一次。先把 ' + EXE + ' 跑一次，让它自动生成。', { configPath: c.path });
    } else {
      push('cfg', '服务器配置', 'fail', 'config.json 解析失败：' + (c.error || ''), { configPath: c.path });
    }
  } else {
    push('cfg', '服务器配置', 'skip', '需要先确定服务器目录');
  }

  /* --- 3. REST 接口 --- */
  const restPort = Number((settings && settings.RestApiPort) || (config.tshock && config.tshock.restPort) || 7878);
  const restEnabled = !!(settings && settings.RestApiEnabled);
  if (settings) {
    if (restEnabled) push('rest-enable', 'REST 开关', 'ok', `已开启，端口 ${restPort}`);
    else push('rest-enable', 'REST 开关', 'fail', 'REST 接口是关的，面板读不到任何数据。点「一键开启 REST」然后重启服务器。', { fix: 'enable-rest' });
  } else {
    push('rest-enable', 'REST 开关', 'skip', '需要先读到服务器配置');
  }

  const restUp = await probePort(restPort);
  if (restUp) push('rest-port', 'REST 端口', 'ok', `127.0.0.1:${restPort} 已监听`);
  else if (restEnabled) push('rest-port', 'REST 端口', 'warn', `端口 ${restPort} 没在监听 —— 服务器可能没启动，或改了端口没重启。`, { fix: 'start-server' });
  else push('rest-port', 'REST 端口', 'skip', 'REST 未开启，无需检测端口');

  /* --- 4. 服务器进程 --- */
  let gamePort = Number((settings && settings.ServerPort) || (config.tshock && config.tshock.serverPort) || 7777);
  const gameUp = await probePort(gamePort);
  let procStatus = null;
  try {
    procStatus = ctx.procStatus ? await ctx.procStatus() : null;
  } catch {
    procStatus = null;
  }
  const running = procStatus && (procStatus.running || procStatus.pid);
  if (running) {
    push('proc', '游戏服务器', 'ok', `面板托管中${procStatus.pid ? '，PID ' + procStatus.pid : ''}，端口 ${gamePort}${gameUp ? ' 已监听' : ' 未监听（可能还在生成世界）'}`, { running: true, pid: procStatus.pid, port: gamePort });
  } else if (gameUp) {
    push('proc', '游戏服务器', 'ok', `端口 ${gamePort} 已监听（由外部启动，不是面板托管的）`, { running: false, port: gamePort });
  } else {
    push('proc', '游戏服务器', 'warn', '没在跑。到「控制台」页点「启动服务器」，或双击 启动服务器.bat。', { fix: 'start-server' });
  }

  /* --- 5. 令牌 --- */
  const hasToken = !!(config.tshock && config.tshock.token);
  if (!hasToken) {
    push('token', 'REST 令牌', 'warn', '还没有令牌，点「连接并保存」用服务器账号换一个。', { fix: 'connect' });
  } else if (restUp) {
    let probe = null;
    try {
      probe = ctx.restProbe ? await ctx.restProbe() : null;
    } catch (err) {
      probe = { ok: false, error: err.message };
    }
    if (probe && probe.ok) push('token', 'REST 令牌', 'ok', '令牌有效，面板能读到服务器数据');
    else if (probe) push('token', 'REST 令牌', 'warn', '令牌失效（重启服务器就会失效）。点「重新取令牌」即可。', { fix: 'refresh-token' });
    else push('token', 'REST 令牌', 'skip', '未探测');
  } else {
    push('token', 'REST 令牌', 'skip', 'REST 端口没开，令牌无法验证');
  }

  /* --- 6. 世界 --- */
  let worldsDir = (config.paths && config.paths.worlds) || (serverDir ? path.join(serverDir, 'Worlds') : '');
  if (!worldsDir && serverDir) worldsDir = path.join(serverDir, 'Worlds');
  if (worldsDir && isDir(worldsDir)) {
    const n = countExt(worldsDir, '.wld');
    let biggest = null;
    try {
      biggest = fs
        .readdirSync(worldsDir)
        .filter((f) => f.toLowerCase().endsWith('.wld'))
        .map((f) => ({ f, s: sizeOf(path.join(worldsDir, f)) }))
        .sort((a, b) => b.s - a.s)[0];
    } catch {
      biggest = null;
    }
    if (n > 0) push('worlds', '世界存档', 'ok', `${n} 个世界${biggest ? `，最大 ${biggest.f}（${fmtSize(biggest.s)}）` : ''}`, { dir: worldsDir, count: n });
    else push('worlds', '世界存档', 'warn', '世界目录是空的，去「控制台 → 新建世界」生成一个。', { dir: worldsDir, count: 0, fix: 'create-world' });
  } else {
    push('worlds', '世界存档', 'warn', '世界目录不存在：' + (worldsDir || '未设置'), { dir: worldsDir, fix: 'settings' });
  }

  /* --- 7. 插件 --- */
  const pluginsDir = (config.paths && config.paths.plugins) || (serverDir ? path.join(serverDir, 'ServerPlugins') : '');
  if (pluginsDir && isDir(pluginsDir)) {
    const n = countExt(pluginsDir, '.dll');
    push('plugins', '插件目录', 'ok', `已装 ${n} 个插件`, { dir: pluginsDir, count: n });
  } else {
    push('plugins', '插件目录', 'warn', '插件目录不存在：' + (pluginsDir || '未设置'), { dir: pluginsDir, fix: 'settings' });
  }

  /* --- 8. 玩家存档 --- */
  const playersDir = (config.paths && config.paths.players) || '';
  if (playersDir && isDir(playersDir)) {
    const n = countExt(playersDir, '.plr');
    push('players', '玩家存档', 'ok', `${n} 个角色存档`, { dir: playersDir, count: n });
  } else {
    push('players', '玩家存档', 'warn', '玩家存档目录不存在：' + (playersDir || '未设置'), { dir: playersDir, fix: 'settings' });
  }

  /* --- 9. 备份 --- */
  const backupDir = config.paths && config.paths.backups;
  if (backupDir && isDir(backupDir)) {
    let list = [];
    try {
      // 面板自己建的是目录（<时间戳>-<标签>/），也兼容手动丢进来的 zip
      list = fs
        .readdirSync(backupDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() || d.name.toLowerCase().endsWith('.zip'))
        .filter((d) => !d.name.startsWith('.'))
        .map((d) => d.name);
    } catch {
      list = [];
    }
    if (list.length) {
      let newest = null;
      try {
        newest = list
          .map((f) => ({ f, t: fs.statSync(path.join(backupDir, f)).mtimeMs }))
          .sort((a, b) => b.t - a.t)[0];
      } catch {
        newest = null;
      }
      const ago = newest ? Math.round((Date.now() - newest.t) / 60000) : null;
      const human = ago == null ? '' : ago < 60 ? `${ago} 分钟前` : ago < 1440 ? `${Math.round(ago / 60)} 小时前` : `${Math.round(ago / 1440)} 天前`;
      push('backup', '存档备份', ago != null && ago > 1440 ? 'warn' : 'ok', `${list.length} 个备份${newest ? `，最近一次 ${human}` : ''}`, { dir: backupDir, count: list.length, newest: newest && newest.f });
    } else {
      push('backup', '存档备份', 'warn', '还没备份过。世界存档一旦损坏就找不回来，建议现在就备一份。', { dir: backupDir, count: 0, fix: 'backup' });
    }
  } else {
    push('backup', '存档备份', 'skip', '备份目录未设置');
  }

  /* --- 10. .NET 运行时 --- */
  if (serverDir) {
    const bundled = isDir(path.join(serverDir, 'dotnet-runtime-9.0.0-win-x64')) || isDir(path.join(serverDir, 'dotnet'));
    if (bundled) push('dotnet', '.NET 运行时', 'ok', '服务端目录自带运行时，面板启动时会自动指向它');
    else push('dotnet', '.NET 运行时', 'warn', '服务端目录没找到自带运行时。如果启动报缺少 .NET，需要装 .NET 6/8 运行时。');
  } else {
    push('dotnet', '.NET 运行时', 'skip', '需要先确定服务器目录');
  }

  /* --- 11. 面板密码 --- */
  const pwd = String(config.panelPassword || '');
  if (!pwd) push('password', '面板密码', 'fail', '面板没设密码，任何人打开这个地址都能控制服务器。', { fix: 'password' });
  else if (pwd.length < 8) push('password', '面板密码', 'warn', `密码只有 ${pwd.length} 位，建议换成 8 位以上。`, { fix: 'password' });
  else push('password', '面板密码', 'ok', `已设置（${pwd.length} 位）`);

  /* --- 12. 局域网可达 --- */
  const ifaces = os.networkInterfaces();
  const lanIps = [];
  for (const name of Object.keys(ifaces)) {
    for (const a of ifaces[name] || []) {
      // 169.254.x.x 是链路本地地址，别人连不上，直接排除
      if (a.family !== 'IPv4' || a.internal || /^169\.254\./.test(a.address)) continue;
      const isPrivate = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address);
      lanIps.push({ name, ip: a.address, private: isPrivate });
    }
  }
  lanIps.sort((x, y) => Number(y.private) - Number(x.private));
  if (lanIps.length) {
    push('lan', '局域网地址', 'ok', `服务器地址 ${lanIps[0].ip}:${gamePort}，同一个 WiFi 下的朋友用这个 IP 就能连进来`, { ips: lanIps, port: gamePort });
  } else {
    push('lan', '局域网地址', 'warn', '没有检测到局域网网卡（只看到回环或链路本地地址），现在只能本机玩');
  }

  /* --- 汇总 --- */
  const counts = { ok: 0, warn: 0, fail: 0, skip: 0 };
  for (const it of items) counts[it.status] = (counts[it.status] || 0) + 1;
  const total = counts.ok + counts.warn + counts.fail;
  const score = total ? Math.round(((counts.ok + counts.warn * 0.5) / total) * 100) : 0;

  return {
    ok: true,
    at: Date.now(),
    score,
    counts,
    items,
    serverDir,
    tshock: {
      restEnabled,
      restPort,
      serverPort: gamePort,
      hasToken
    },
    candidates: dirs
  };
}

module.exports = { run, findTShockDirs, probePort, readTshockConfig, EXE };
