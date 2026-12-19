'use strict';
/**
 * 服务器控制台 · 泰拉瑞亚 TShock 网页管理面板
 * 零依赖 Node 服务：静态页面 + TShock REST 代理 + 存档备份
 *
 * 启动：node server.js  [--demo] [--port 8787]
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');

// 服务端文件名按平台换：Windows 是 exe，Linux 是 dll（dotnet 跑）、原版服是 bin.x86_64
const IS_WIN = process.platform === 'win32';
// Linux 的 TShock 发布包主文件叫 TShock.Server（apphost），少数只给 dll
const TS_EXE_NAME = IS_WIN ? 'TShock.Server.exe' : 'TShock.Server';
function hasTsServer(dir) {
  if (!dir) return false;
  return fs.existsSync(path.join(dir, TS_EXE_NAME)) || (!IS_WIN && fs.existsSync(path.join(dir, 'TShock.Server.dll')));
}
const VANILLA_EXE_NAME = IS_WIN ? 'TerrariaServer.exe' : 'TerrariaServer.bin.x86_64';

const { TShockClient } = require('./lib/rest');
const store = require('./lib/files');
const demo = require('./lib/demo');
const { Store } = require('./lib/store');
const proc = require('./lib/proc');
const vanilla = require('./lib/vanilla');
const detect = require('./lib/detect');
const { Translator } = require('./lib/translate');
const aiLib = require('./lib/ai');
const { AI } = aiLib;
const { Agent } = require('./lib/agent');
const dialog = require('./lib/dialog');
const netlan = require('./lib/netlan');
const online = require('./lib/online');
const access = require('./lib/access');
const endpoints = require('./lib/aiendpoints');
const probeAll = require('./lib/aiprobe');
const diag = require('./lib/diag');
const updater = require('./lib/update');
const { createManager } = require('./lib/panelplugins');
const { createBuiltinPlugins } = require('./lib/builtinplugins');
const library = require('./lib/library');
const ownerAccount = require('./lib/owner');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const CONFIG_PATH = path.join(ROOT, 'config.json');
const AUDIT_PATH = path.join(DATA_DIR, 'audit.log');
const VERSION = '1.2.8';

/* ---- 兜底：任何一处没接住的异常都不许把整个面板（连带两个游戏服）带走 ---- */
const PANEL_LOG = path.join(DATA_DIR, 'panel.log');
function logLine(tag, text) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    // 跨天就换文件名，只留 14 天；同一天超过 2MB 再 .1 轮转。
    // 这样「上周三的日志」不会被今天刷掉，用户翻旧账有东西可翻。
    try {
      const st = fs.statSync(PANEL_LOG);
      const day = new Date(st.mtimeMs).toISOString().slice(0, 10);
      const today = new Date().toISOString().slice(0, 10);
      if (day !== today) fs.renameSync(PANEL_LOG, path.join(DATA_DIR, `panel-${day}.log`));
      else if (st.size > 2 * 1024 * 1024) fs.renameSync(PANEL_LOG, PANEL_LOG + '.1');
    } catch {
      /* 第一次写，没有旧文件 */
    }
    fs.appendFileSync(PANEL_LOG, `[${new Date().toISOString()}] [${tag}] ${text}\n`, 'utf8');
    const olds = fs
      .readdirSync(DATA_DIR)
      .filter((f) => /^panel-\d{4}-\d{2}-\d{2}\.log$/.test(f))
      .sort();
    while (olds.length > 14) {
      try {
        fs.unlinkSync(path.join(DATA_DIR, olds.shift()));
      } catch {
        break;
      }
    }
  } catch {
    /* 日志都写不了就算了，别二次抛 */
  }
}
process.on('uncaughtException', (e) => {
  logLine('uncaught', (e && (e.stack || e.message)) || String(e));
  try {
    console.error('[未捕获异常，已记录并继续运行]', e && e.message);
  } catch {
    /* ignore */
  }
});
process.on('unhandledRejection', (e) => {
  logLine('reject', (e && (e.stack || e.message)) || String(e));
});

const CLI = parseArgs(process.argv.slice(2));

/* ------------------------------------------------------------------ */
/* 配置                                                                */
/* ------------------------------------------------------------------ */

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--demo') out.demo = true;
    else if (a === '--port') out.port = Number(argv[++i]);
    else if (a === '--password') out.password = argv[++i];
  }
  return out;
}

function randomPassword() {
  // 去掉容易看错的 0/O/1/l/I
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  const bytes = crypto.randomBytes(16);
  for (let i = 0; i < 16; i++) s += alphabet[bytes[i] % alphabet.length];
  return s;
}

/* 游戏域名清洗：只留主机名（去协议/路径/端口），非法返回 ''。
   游戏地址和面板地址是两回事：面板常挂 panel. 子域名，玩家填的应是游戏域名。 */
function cleanHost(raw) {
  let h = String(raw || '').trim().toLowerCase();
  if (!h) return '';
  h = h.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  h = h.split('/')[0].split('?')[0].split('#')[0];
  if (h.startsWith('[')) { const e = h.indexOf(']'); h = e > 0 ? h.slice(1, e) : ''; }
  else if ((h.match(/:/g) || []).length === 1) h = h.split(':')[0];
  h = h.replace(/\.+$/, '');
  if (!h || h.length > 253) return '';
  if (/^[0-9a-f]*:[0-9a-f:]+$/.test(h)) return h; // IPv6
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(h)) return '';
  return h;
}

function writeConfigFile(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(CONFIG_PATH, 0o600); } catch {}
}

function loadConfig() {
  let cfg = null;
  try {
    cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch {
    cfg = null;
  }
  const fresh = !cfg;
  cfg = cfg || {};
  // 命令行 --port 优先级最高：演示脚本靠它跟正式面板（8791）错开端口，
  // 以前这里写成「config 优先」，于是 --port 8793 被 config.json 的 8791 盖掉，
  // 演示模式实际起在 8792，脚本打开的 8793 是空的。
  cfg.panelPort = Number(CLI.port || cfg.panelPort || 8787);
  // 默认放开到局域网：这个面板是给「自己手机、自己另一台电脑、远程桌面」开的，
  // 只绑 127.0.0.1 的话人在外面就完全进不来。密码默认是随机的强密码，
  // 真要收紧成只本机，设置页「面板安全」里一键切回 127.0.0.1。
  cfg.panelHost = String(cfg.panelHost || '0.0.0.0');
  // 游戏域名默认取旧配置 publicHost；两者都没有时前端自动推导，绝不拿面板子域名当游戏地址
  cfg.publicHost = cleanHost(cfg.publicHost);
  cfg.gameHost = cleanHost(cfg.gameHost) || cfg.publicHost;
  // 首次使用强制设置密码：示例里的占位值/空密码都不可登录，换成随机密码，
  // 登录后（启动窗口或 config.json 里看）强制弹出设置自己的密码，设完 panelPasswordSet=true。
  // 已有配置里是非占位的正式密码时视为已设置（线上老用户绝不被弹、绝不被锁）。
  const PLACEHOLDER_PASSWORDS = new Set(['', '换成你自己的密码', 'change-me', 'changeme', 'password']);
  const rawPassword = String(cfg.panelPassword || '');
  if (typeof cfg.panelPasswordSet !== 'boolean') {
    cfg.panelPasswordSet = !fresh && !PLACEHOLDER_PASSWORDS.has(rawPassword);
  }
  if (CLI.password) { cfg.panelPassword = CLI.password; cfg.panelPasswordSet = true; }
  else if (PLACEHOLDER_PASSWORDS.has(rawPassword)) {
    cfg.panelPassword = randomPassword();
    cfg.panelPasswordSet = false;
  }
  // panelPasswordSet=false 且已有随机临时密码时保留原临时密码，重启不换，免得窗口里记的失效
  cfg.homeUrl = String(cfg.homeUrl || '').trim();
  cfg.trustedProxy = cfg.trustedProxy === true;
  // 面板密码开关：关掉之后打开页面直接进，不用输密码（家里自用方便）
  // 但「开到局域网 + 不要密码」等于把服务器交给整个网段，所以这种组合下面会被强制打开
  cfg.panelPasswordEnabled = cfg.panelPasswordEnabled !== false;
  if (!cfg.panelPasswordEnabled && String(cfg.panelHost) !== '127.0.0.1') {
    cfg.panelPasswordEnabled = true;
    console.log('[面板] 监听范围是局域网却关着密码，已自动把密码打开（不然同网段谁都能管这台服）');
  }
  cfg.tshock = Object.assign({ host: '127.0.0.1', restPort: 7878, serverPort: 7777, token: '', mode: 'auto', dir: '' }, cfg.tshock || {});
  cfg.paths = Object.assign({ worlds: '', players: '', plugins: '', backups: path.join(DATA_DIR, 'backups') }, cfg.paths || {});
  cfg.autoBackup = Object.assign({ enabled: true, everyHours: 6, keep: 12 }, cfg.autoBackup || {});
  // 定时自动重启：长时间跑的 TShock 会劣化（CPU 顶满、握手变慢），到点空服重启一次最省事
  // idleOnly 默认开：只有没人在线才真重启，有人就往后顺延
  cfg.autoRestart = Object.assign({ enabled: true, everyHours: 6, idleOnly: true }, cfg.autoRestart || {});
  cfg.ai = Object.assign(
    {
      enabled: false,
      protocol: 'openai',
      baseUrl: '',
      apiKey: '',
      model: '',
      timeoutMs: 60000,
      temperature: 0.3,
      // 代理的权限档位：readonly 只查 / confirm 改要确认 / full 全放行
      permission: 'confirm',
      maxSteps: 8,
      // 自动选优：定时把网关下所有模型测一遍，自动切到最快可用的那个
      autoBest: true,
      autoBestEveryMin: 180,
      autoBestAt: 0,
    },
    cfg.ai || {}
  );
  cfg.ai.protocol = aiLib.normProtocol(cfg.ai.protocol);
  cfg.pollMs = Number(cfg.pollMs || 5000);
  // AI 引擎（1.2 GB）永远不打进主包：这里只存下载源，装没装看目录
  // 更新检查：feed 留空＝关掉（本地自用不发版就不该有网络请求）
  cfg.update = Object.assign({ feed: '', accept: 'stable' }, cfg.update || {});
  // 首启向导走过一次就不再弹（用户在设置里能重新打开）
  cfg.onboarded = !!cfg.onboarded;
  // 原版服（1.4.6+ 官方跨平台）：TShock 跟不上版本时，手机/PC 同版本可以连这个
  cfg.vanilla = Object.assign(
    { enabled: true, dir: '', exe: VANILLA_EXE_NAME, configFile: 'serverconfig.txt', port: 7778 },
    cfg.vanilla || {}
  );
  if (!cfg.vanilla.dir) {
    const guess = path.join(path.dirname(ROOT), 'Terraria-1.4.6.2-Server');
    if (fs.existsSync(guess)) cfg.vanilla.dir = guess;
  }
  if (CLI.demo) cfg.tshock.mode = 'demo';
  if (!cfg.paths.backups) cfg.paths.backups = path.join(DATA_DIR, 'backups');
  // 打包成 exe 换台机器后，写死的盘符路径会全指错。
  // 配置里写相对路径时一律按面板根目录解析；写绝对路径就原样用。
  const resolvePath = (p) => (!p ? p : path.isAbsolute(p) ? p : path.resolve(ROOT, p));
  cfg.tshock.dir = resolvePath(cfg.tshock.dir);
  cfg.vanilla.dir = resolvePath(cfg.vanilla.dir);
  cfg.paths.worlds = resolvePath(cfg.paths.worlds);
  cfg.paths.players = resolvePath(cfg.paths.players);
  cfg.paths.plugins = resolvePath(cfg.paths.plugins);
  cfg.paths.backups = resolvePath(cfg.paths.backups);
  store.ensureDir(cfg.paths.backups);
  // 多服务器：servers[] 是权威清单，tshock/vanilla 两段只是「当前选中那条」的投影，
  // 这样原来那 100 多处 config.tshock / config.vanilla 的引用一行都不用改。
  const migrated = migrateServers(cfg);
  // 服务器根目录：用户自己选一个文件夹，之后选版本/建实例/扫描都只能在这个文件夹里面。
  // 没设置时默认取现有实例目录的共同上级（本机即 /opt/terraria-backends），保持现有位置不变。
  let rootChanged = false;
  cfg.rootDir = resolvePath(String(cfg.rootDir || '').trim());
  const isDir = (p) => { try { return !!p && fs.statSync(p).isDirectory(); } catch { return false; } };
  if (!isDir(cfg.rootDir)) {
    const dirs = (cfg.servers || []).map((x) => x.dir).filter(Boolean).map((p) => path.resolve(p));
    let common = dirs.length ? dirs[0].split(path.sep) : [];
    for (const d of dirs.slice(1)) {
      const parts = d.split(path.sep);
      let i = 0;
      while (i < common.length && i < parts.length && common[i] === parts[i]) i++;
      common = common.slice(0, i);
    }
    let derived = common.join(path.sep) || path.dirname(ROOT);
    if (derived === path.parse(derived).root || derived === ROOT) derived = path.dirname(ROOT);
    cfg.rootDir = derived;
    rootChanged = true;
  }
  const dirsChanged = ensureInstanceWorldDirs(cfg);
  applyActiveServer(cfg);
  // 世界 / 人物存档位置都可选，没设置时用根目录下的默认位置
  if (!cfg.paths.worlds) { cfg.paths.worlds = centralWorldsDir(cfg); rootChanged = true; }
  if (!cfg.paths.players) { cfg.paths.players = centralPlayersDir(cfg); rootChanged = true; }
  for (const p of [cfg.paths.worlds, cfg.paths.players]) {
    try {
      const rel = path.relative(cfg.rootDir, p);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) fs.mkdirSync(p, { recursive: true });
    } catch {}
  }
  if (fresh || migrated || dirsChanged || rootChanged || !cfg.panelPasswordSet) writeConfigFile(cfg);
  return cfg;
}

/** 老配置没有 servers 时，把它现有的 tshock / vanilla 两段各转成一条；返回是否真的迁移过 */
function migrateServers(cfg) {
  let changed = false;
  if (!Array.isArray(cfg.servers) || !cfg.servers.length) {
    changed = true;
    cfg.servers = [
      {
        id: 'tshock-1',
        name: 'TShock 主服',
        type: 'tshock',
        host: cfg.tshock.host || '127.0.0.1',
        serverPort: Number(cfg.tshock.serverPort || 7777),
        restPort: Number(cfg.tshock.restPort || 7878),
        token: cfg.tshock.token || '',
        dir: cfg.tshock.dir || '',
      },
      {
        id: 'vanilla-1',
        name: '原版服',
        type: 'vanilla',
        host: '127.0.0.1',
        port: Number(cfg.vanilla.port || 7778),
        dir: cfg.vanilla.dir || '',
        exe: cfg.vanilla.exe || '',
        configFile: cfg.vanilla.configFile || 'serverconfig.txt',
      },
    ];
    cfg.activeServer = 'tshock-1';
  }
  if (!cfg.servers.some((s) => s.id === cfg.activeServer)) {
    cfg.activeServer = cfg.servers[0].id;
    changed = true;
  }
  return changed;
}

function activeServerOf(cfg) {
  const list = cfg.servers || [];
  return list.find((s) => s.id === cfg.activeServer) || list[0] || null;
}

/** 实例自己的世界存档目录（实际的 Worlds 文件夹，里面放 .wld）。
 *  多实例共用一套服务端文件时，每个实例各用各的 Worlds，地图不会混。
 *  s.worldsDir 兼容两种写法：写到 Worlds 这一层，或者写到上一级（自动补 /Worlds）。 */
function normalizeWorldsDir(dir) {
  let raw = String(dir || '').trim();
  if (!raw) return '';
  raw = raw.replace(/[\\/]+$/, '');
  const abs = path.isAbsolute(raw) ? raw : path.resolve(ROOT, raw);
  return /[\\/]Worlds$/i.test(abs) ? abs : path.join(abs, 'Worlds');
}
function instanceWorldsDir(s) {
  if (!s) return '';
  return normalizeWorldsDir(s.worldsDir) || (s.dir ? path.join(s.dir, 'Worlds') : '');
}
function centralDataDir(cfg) {
  return path.join((cfg && cfg.rootDir) || DATA_DIR, 'data');
}
function centralWorldsDir(cfg) {
  return path.join(centralDataDir(cfg), 'worlds');
}
function centralPlayersDir(cfg) {
  return path.join(centralDataDir(cfg), 'players');
}
function instanceDataDirOf(cfg, s) {
  if (s && s.dataDir) return path.resolve(String(s.dataDir));
  return path.join(centralDataDir(cfg), 'instances', (s && s.id) || 'default');
}
function instanceSaveDir(s) {
  if (s && s.dataDir) return path.resolve(String(s.dataDir));
  const wd = instanceWorldsDir(s);
  return wd ? path.dirname(wd) : '';
}
/** 集中数据布局：程序目录只引用，数据全在 <root>/data 下。
 *  data/worlds、data/players 全实例共用；data/instances/<id> 放该实例的
 *  tshock 配置/数据库链接/插件/日志，里面的 Worlds、Players 是指向集中区的链接，
 *  这样 -savedirectory 指实例目录时，世界和人物仍落进集中区。 */
function ensureInstanceLayout(cfg, s) {
  const dataDir = instanceDataDirOf(cfg, s);
  const worlds = centralWorldsDir(cfg);
  const players = centralPlayersDir(cfg);
  for (const d of [worlds, players, dataDir]) {
    try { fs.mkdirSync(d, { recursive: true }); } catch {}
  }
  for (const [name, target] of [['Worlds', worlds], ['Players', players]]) {
    const link = path.join(dataDir, name);
    try {
      const st = fs.lstatSync(link);
      if (st.isSymbolicLink()) continue;
      continue; // 已有真实目录就不动（老布局兼容）
    } catch {}
    try { fs.symlinkSync(target, link, 'junction'); } catch {}
  }
  return dataDir;
}
function ensureInstanceWorldDirs(cfg) {
  let changed = false;
  for (const s of cfg.servers || []) {
    if (!s.id) continue;
    const dataDir = instanceDataDirOf(cfg, s);
    if (String(s.dataDir || '') !== dataDir) { s.dataDir = dataDir; changed = true; }
    if (!s.worldsDir) { s.worldsDir = centralWorldsDir(cfg); changed = true; }
    else {
      const wd = normalizeWorldsDir(s.worldsDir);
      if (wd && wd !== s.worldsDir) { s.worldsDir = wd; changed = true; }
    }
    if (!s.playersDir) { s.playersDir = centralPlayersDir(cfg); changed = true; }
    ensureInstanceLayout(cfg, s);
  }
  return changed;
}

/** 把「当前选中那条」投影进 tshock / vanilla 两段 */
function applyActiveServer(cfg) {
  const s = activeServerOf(cfg);
  if (!s) return;
  const resolvePath = (p) => (!p ? p : path.isAbsolute(p) ? p : path.resolve(ROOT, p));
  s.dir = resolvePath(s.dir);
  if (s.type === 'vanilla') {
    if (s.dir) cfg.vanilla.dir = s.dir;
    cfg.vanilla.port = Number(s.port || cfg.vanilla.port || 7778);
    if (s.exe) cfg.vanilla.exe = s.exe;
    if (s.configFile) cfg.vanilla.configFile = s.configFile;
    cfg.vanilla.dataDir = s.dataDir || '';
    cfg.vanilla.worldsDir = s.worldsDir || '';
  } else {
    cfg.tshock.host = s.host || '127.0.0.1';
    cfg.tshock.serverPort = Number(s.serverPort || 7777);
    cfg.tshock.restPort = Number(s.restPort || 7878);
    cfg.tshock.token = s.token || '';
    if (s.dir) {
      cfg.tshock.dir = s.dir;
      cfg.paths.plugins = s.dataDir ? path.join(s.dataDir, 'ServerPlugins') : path.join(s.dir, 'ServerPlugins');
    }
  }
  if (s.dir || s.worldsDir) cfg.paths.worlds = instanceWorldsDir(s);
  if (s.playersDir) cfg.paths.players = s.playersDir;
}

let config = loadConfig();
library.init(DATA_DIR);
// 固定服主：已有实例先各补一次（新实例在新增/启动时再补）
try { ownerAccount.ensureOwnerForServers(config.servers, DATA_DIR, logLine); } catch {}
/* 首次启动：把已经配好的 TShock / 原版目录自动登记进服务器库（按目录幂等，不会重复登记） */
(async () => {
  for (const s of config.servers || []) {
    if (!s.dir || !fs.existsSync(s.dir)) continue;
    try {
      await library.add({ dir: s.dir, kind: s.type === 'vanilla' ? 'vanilla' : 'tshock', detectedBy: 'scan' });
    } catch (err) {
      logLine('[库] 自动登记 ' + s.dir + ' 失败：' + err.message);
    }
  }
})();
let panelPlugins = null;
let builtinPlugins = null; // 内置插件（主题/快捷命令/定时广播/上线提醒/状态挂件） // 面板原生插件（worker 线程），initPanelPlugins() 里创建
let client = new TShockClient(config.tshock);

function saveConfig() {
  // 反向同步：任何地方改了 tshock / vanilla 两段，都落回「当前选中那台」的条目上
  syncActiveServer(config);
  writeConfigFile(config);
  client = new TShockClient(config.tshock);
}

function syncActiveServer(cfg) {
  const s = activeServerOf(cfg);
  if (!s) return;
  if (s.type === 'vanilla') {
    s.dir = cfg.vanilla.dir;
    s.port = cfg.vanilla.port;
    s.exe = cfg.vanilla.exe;
    s.configFile = cfg.vanilla.configFile;
    if (cfg.vanilla.dataDir) s.dataDir = cfg.vanilla.dataDir;
  } else {
    s.host = cfg.tshock.host;
    s.serverPort = cfg.tshock.serverPort;
    s.restPort = cfg.tshock.restPort;
    s.token = cfg.tshock.token;
    s.dir = cfg.tshock.dir;
  }
  if (cfg.paths && cfg.paths.worlds) {
    const wd = normalizeWorldsDir(cfg.paths.worlds);
    if (wd && wd !== s.worldsDir) s.worldsDir = wd;
  }
  if (cfg.paths && cfg.paths.players) s.playersDir = cfg.paths.players;
}

function initPanelPlugins() {
  panelPlugins = createManager({
    root: ROOT,
    log: logLine,
    state: async () => {
      let running = false;
      let players = 0;
      let world = '';
      try {
        const st = await proc.status(config.tshock.dir || '', {
          host: config.tshock.host || '127.0.0.1',
          restPort: Number(config.tshock.restPort || 7878),
          serverPort: Number(config.tshock.serverPort || 7777),
        });
        running = !!st.running;
        world = st.world || '';
      } catch {
        /* 服务端没配也算正常 */
      }
      try {
        const rr = await callTs('/v2/server/status', { players: true });
        if (rr.ok && rr.data) players = Number(rr.data.playercount || 0);
      } catch {
        /* REST 没通就是 0 */
      }
      return { running, players, world, port: Number(config.tshock.serverPort || 7777), mode: currentMode() };
    },
  });
  panelPlugins.startAll();
  return panelPlugins;
}

/**
 * 用记住的账号密码换一张新令牌。
 * 为什么要这个：TShock 的 REST 令牌只活在**当前服务器进程**里，服务器一重启就全失效，
 * 以前每次重启完都得手动去「设置」里再点一次连接。现在有凭据就自动续。
 */
async function refreshToken() {
  const user = String(config.tshock.user || '').trim();
  const secret = config.tshock.secret ? Buffer.from(config.tshock.secret, 'base64').toString('utf8') : '';
  if (!user || !secret) return { ok: false, error: '没记住 TShock 账号密码：去「设置」里连接一次，之后重启服务器会自动续令牌' };
  const { host, restPort } = config.tshock;
  const url = `http://${host}:${restPort}/v2/token/create?username=${encodeURIComponent(user)}&password=${encodeURIComponent(secret)}`;
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'tshock-plaza' }, signal: AbortSignal.timeout(8000) });
    const text = await r.text();
    if (r.status === 401) return { ok: false, error: '记住的账号密码不对了，去「设置」里重连一次' };
    if (!r.ok) return { ok: false, error: `换令牌失败：HTTP ${r.status}` };
    let j = null;
    try {
      j = JSON.parse(text);
    } catch {
      /* ignore */
    }
    const token = (j && (j.token || (j.response && j.response.token))) || '';
    if (!token) return { ok: false, error: '换令牌失败：TShock 没返回 token' };
    config.tshock.token = token;
    saveConfig();
    return { ok: true };
  } catch (err) {
    const code = (err && err.cause && err.cause.code) || '';
    return { ok: false, error: `换令牌失败：${code || (err && err.message) || err}` };
  }
}

let lastAutoRefresh = 0;
async function autoRefreshToken() {
  if (!config.tshock.user || !config.tshock.secret) return false;
  if (Date.now() - lastAutoRefresh < 10000) return false;
  lastAutoRefresh = Date.now();
  const r = await refreshToken();
  return !!r.ok;
}

/* ------------------------------------------------------------------ */
/* 会话                                                                */
/* ------------------------------------------------------------------ */

/* 会话保持：7 天滑动续期 + 落盘持久化。
   以前会话只存内存、12 小时过期，面板一重启（更新/自查）全员掉线，
   手机挂后台回来还要重输密码。现在 sid 只存哈希到 data/sessions.json（600），
   重启不掉线；每次活动距上次续期超过 1 小时就顺延 7 天并刷新 cookie。 */
const sessions = new Map(); // sha256(sid) -> {expires, ip, renewedAt}
const SESSION_TTL = 7 * 24 * 60 * 60 * 1000;
const SESSION_ABS_TTL = 30 * 24 * 60 * 60 * 1000; // 续期绝对上限：再活跃 30 天也要重新登录
const SESSION_FILE = path.join(DATA_DIR, 'sessions.json');
const sessionKey = (sid) => crypto.createHash('sha256').update(String(sid)).digest('hex');

function saveSessions() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = SESSION_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(sessions)), { mode: 0o600 });
    fs.renameSync(tmp, SESSION_FILE);
    try { fs.chmodSync(SESSION_FILE, 0o600); } catch {}
  } catch {}
}
try {
  const saved = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
  const now = Date.now();
  for (const [k, v] of Object.entries(saved || {})) {
    if (v && v.expires > now) sessions.set(k, v);
  }
} catch {}

function createSession(ip) {
  if (sessions.size > 200) {
    const oldest = Array.from(sessions.entries()).sort((x, y) => x[1].expires - y[1].expires);
    oldest.slice(0, sessions.size - 200).forEach(([k]) => sessions.delete(k));
  }
  const sid = crypto.randomBytes(24).toString('hex');
  sessions.set(sessionKey(sid), { expires: Date.now() + SESSION_TTL, ip, createdAt: Date.now(), renewedAt: Date.now() });
  saveSessions();
  return sid;
}

function getSession(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const sid = cookies.plaza_sid;
  if (!sid) return null;
  const key = sessionKey(sid);
  const s = sessions.get(key);
  if (!s) return null;
  const now = Date.now();
  const createdAt = Number(s.createdAt || s.renewedAt || (s.expires - SESSION_TTL));
  if (s.expires < now || now - createdAt > SESSION_ABS_TTL) {
    sessions.delete(key);
    saveSessions();
    return null;
  }
  // 滑动续期：距上次续期超过 1 小时，顺延到 7 天后（不越过 30 天绝对上限），cookie 由分发层刷新
  if (now - (s.renewedAt || 0) > 60 * 60 * 1000) {
    s.expires = Math.min(now + SESSION_TTL, createdAt + SESSION_ABS_TTL);
    s.renewedAt = now;
    s.renewCookie = true;
    saveSessions();
  }
  return { sid, key, ...s };
}

function parseCookies(str) {
  const out = {};
  str.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx < 0) return;
    try { out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim()); } catch { /* 坏 cookie 忽略 */ }
  });
  return out;
}

function passwordOk(input) {
  // 先哈希再定长比较：不泄露密码长度，时序恒定
  const a = crypto.createHash('sha256').update(String(input || ''), 'utf8').digest();
  const b = crypto.createHash('sha256').update(String(config.panelPassword || ''), 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

/* 登录限流：同 IP 10 分钟内失败 5 次锁定 15 分钟，重复锁定翻倍（上限 2 小时）。
   面板在 Caddy 后面时 remoteAddress 是 127.0.0.1，此时才信任 X-Forwarded-For。 */
const loginFails = new Map(); // ip -> {count, firstAt, lockUntil, locks}
function clientIp(req) {
  const ra = (req.socket && req.socket.remoteAddress) || '';
  const loopback = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
  // 只在反代场景信任 XFF，且取最后一段：Caddy 是 append 写法，最后一段才是它亲眼看到的真实 IP，
  // 攻击者自带的伪造段在前面，轮换伪造段绕不过登录限流。trustedProxy 显式开启时同理。
  if (loopback || (config && config.trustedProxy)) {
    const parts = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
    const last = parts[parts.length - 1] || '';
    if (/^[0-9a-fA-F:.]+$/.test(last)) return last;
  }
  return ra;
}
function loginLockLeft(ip) {
  const e = loginFails.get(ip);
  if (!e || !e.lockUntil) return 0;
  return Math.max(0, e.lockUntil - Date.now());
}
function noteLoginFail(ip) {
  const now = Date.now();
  let e = loginFails.get(ip);
  if (!e || now - e.firstAt > 10 * 60 * 1000) e = { count: 0, firstAt: now, lockUntil: 0, locks: (e && e.locks) || 0 };
  e.count++;
  if (e.count >= 5) {
    e.locks++;
    e.lockUntil = now + Math.min(15 * 60 * 1000 * Math.pow(2, e.locks - 1), 2 * 60 * 60 * 1000);
    e.count = 0;
    e.firstAt = now;
  }
  loginFails.set(ip, e);
  if (loginFails.size > 5000) loginFails.clear();
}
function isHttpsReq(req) {
  const ra = (req.socket && req.socket.remoteAddress) || '';
  const local = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
  return !!(req.socket && req.socket.encrypted) ||
    (local && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https');
}

/** 面板密码是否生效（关掉之后接口不再要登录态） */
function passwordOn() {
  return config.panelPasswordEnabled !== false;
}

/* ------------------------------------------------------------------ */
/* 审计日志                                                            */
/* ------------------------------------------------------------------ */

function audit(req, action, detail, result) {
  const line = JSON.stringify({
    at: Date.now(),
    ip: req ? clientIp(req) : '',
    action,
    detail: detail || null,
    result: result === undefined ? null : result
  });
  try {
    // 超过 2MB 就转存一份（只留最近一份旧文件），不然这个文件会一直长
    try {
      const st = fs.statSync(AUDIT_PATH);
      if (st.size > 2 * 1024 * 1024) {
        fs.renameSync(AUDIT_PATH, AUDIT_PATH + '.1');
      }
    } catch {
      /* 文件还不存在 */
    }
    fs.appendFileSync(AUDIT_PATH, line + '\n', 'utf8');
  } catch {
    /* 审计失败不影响主流程 */
  }
}

function readAudit(limit = 200) {
  try {
    const lines = fs.readFileSync(AUDIT_PATH, 'utf8').trim().split('\n');
    return lines
      .slice(-limit)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .reverse();
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------------ */
/* 连接状态                                                            */
/* ------------------------------------------------------------------ */

const conn = { connected: false, checkedAt: 0, error: '', latency: null, mode: 'live' };


function activeIsVanilla(){ const a=activeServerOf(config); return !!(a && a.type==='vanilla'); }
function vanillaPlayerStatus(){
  const port=Number(config.vanilla.port||7778);
  const st=vanilla.status({port});
  const players=(st.players||[]).map(x=>({nickname:x.name,name:x.name,username:'',group:'原版',since:x.since}));
  let maxplayers=8;
  try{ const t=fs.readFileSync(vanillaConfPath(),'utf8'); const m=t.match(/^maxplayers=(\d+)/m); if(m) maxplayers=Number(m[1]); }catch{}
  return {running:!!st.running,players,playercount:players.length,maxplayers,port,servername:'原版服',vanilla:true};
}
function currentMode() {
  if (config.tshock.mode === 'demo') return 'demo';
  if (!config.tshock.token) return 'live';
  return 'live';
}

async function callTs(pathname, params) {
  if (currentMode() === 'demo') {
    return demoCall(pathname, params);
  }
  if (!config.tshock.token) {
    return {
      ok: false,
      status: 0,
      error: '还没有配置 REST 令牌。点右上角「连接服务器」，用管理员账号密码换一个令牌，或在下方设置里填 ApplicationRestTokens。',
      data: null
    };
  }
  const result = await client.call(pathname, params);
  conn.connected = !!result.ok;
  conn.checkedAt = Date.now();
  conn.error = result.ok ? '' : result.error || '';
  conn.latency = result.ms;
  return result;
}

function demoCall(pathname, params = {}) {
  switch (pathname) {
    case '/v2/server/status':
      return demo.status();
    case '/world/read':
      return demo.world();
    case '/v2/players/list':
    case '/lists/players':
      return demo.players();
    case '/v3/players/read':
    case '/v2/players/read':
      return demo.player(params.player);
    case '/v2/users/list':
      return demo.users();
    case '/v2/groups/list':
      return demo.groups();
    case '/v2/groups/read':
      return demo.group(params.group);
    case '/v2/bans/list':
      return demo.bans();
    case '/v3/server/rawcmd':
      return demo.rawcmd(params.cmd || '');
    case '/v2/world/save':
      return { ok: true, data: { response: '世界已保存（演示）', _demo: true } };
    case '/v2/world/butcher':
      return { ok: true, data: { response: '已清理 NPC（演示）', _demo: true } };
    case '/world/meteor':
      return { ok: true, data: { response: '陨石即将落下（演示）', _demo: true } };
    default:
      return { ok: true, data: { response: `[演示模式] ${pathname} 已执行`, _demo: true } };
  }
}

/* ------------------------------------------------------------------ */
/* HTTP 工具                                                           */
/* ------------------------------------------------------------------ */

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

function fileKindDir(kind) {
  if (kind === 'worlds') return config.paths.worlds;
  if (kind === 'players') return config.paths.players;
  return '';
}

function extOf(kind) {
  return kind === 'worlds' ? store.WORLD_EXT : store.PLAYER_EXT;
}

/* ------------------------------------------------------------------ */
/* 路由                                                                */
/* ------------------------------------------------------------------ */

const routes = [];
function route(method, pathname, handler, opts = {}) {
  routes.push({ method, pathname, handler, auth: opts.auth !== false });
}

/* ---- 公开 ---- */
route('POST', '/api/login', async (req, res) => {
  const ip = clientIp(req);
  const lockLeft = loginLockLeft(ip);
  if (lockLeft > 0) {
    audit(req, 'login.locked', { ip }, 'locked');
    return sendJson(res, 429, { ok: false, error: `登录失败次数太多，已锁定，请 ${Math.ceil(lockLeft / 60000)} 分钟后再试` });
  }
  const body = await readBody(req);
  const input = typeof body.password === 'string' ? body.password : '';
  if (!input || input.length > 256 || !passwordOk(input)) {
    noteLoginFail(ip);
    audit(req, 'login.fail', { ip }, 'bad-password');
    await new Promise((r) => setTimeout(r, 600)); // 失败延迟，拖慢爆破
    return sendJson(res, 401, { ok: false, error: '面板密码不正确' });
  }
  loginFails.delete(ip);
  const sid = createSession(ip);
  res.setHeader('Set-Cookie', `plaza_sid=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL / 1000}` + (isHttpsReq(req) ? '; Secure' : ''));
  audit(req, 'login.ok', null, 'ok');
  sendJson(res, 200, { ok: true, mustSetPassword: !config.panelPasswordSet });
}, { auth: false });

route('GET', '/api/info', async (req, res) => {
  const session = getSession(req);
  // 参观模式收口：未登录只给公开字段 + 一套演示实例，真实实例/端口/路径一律不外露
  if (passwordOn() && !session) {
    return sendJson(res, 200, {
      ok: true,
      version: VERSION,
      needsLogin: true,
      passwordEnabled: true,
      guestView: true,
      mustSetPassword: !config.panelPasswordSet,
      homeUrl: config.homeUrl || '',
      mode: 'demo',
      pollMs: config.pollMs,
      activeServer: 'demo-1',
      tshock: { host: '127.0.0.1', serverPort: 7777, restPort: 7878, hasToken: false, longTerm: false, localDb: false, mode: 'demo', dir: '', hasDir: false },
      paths: { worlds: '', players: '', plugins: '', backups: '' },
      rootDir: '',
      defaultPaths: { worlds: '', players: '' },
      gameHost: '',
      publicHost: '',
      lanOpen: false,
      servers: [{ id: 'demo-1', name: '示例服务器（演示）', type: 'tshock', dir: '', port: 7777, restPort: 7878, host: '127.0.0.1', active: true, worldsDir: '' }],
    });
  }
  sendJson(res, 200, {
    ok: true,
    version: VERSION,
    platform: process.platform,
    needsLogin: passwordOn() && !session,
    passwordEnabled: passwordOn(),
    guestView: true,
    mustSetPassword: !config.panelPasswordSet,
    homeUrl: config.homeUrl || '',
    mode: currentMode(),
    tshock: {
      host: config.tshock.host,
      serverPort: Number(config.tshock.serverPort || 7777),
      restPort: config.tshock.restPort,
      hasToken: !!config.tshock.token,
      longTerm: currentLongTermState(),
      localDb: !!localTshockDbPath(''),
      mode: config.tshock.mode,
      // 前端靠这个判断「服务端装好没」——之前没带，开服台永远显示“还没配好服务端”
      dir: config.tshock.dir || '',
      hasDir: !!(config.tshock.dir && fs.existsSync(config.tshock.dir)),
    },
    paths: config.paths,
    rootDir: config.rootDir || '',
    defaultPaths: {
      worlds: centralWorldsDir(config),
      players: centralPlayersDir(config),
    },
    // 自动放行名单只给登录后看，未登录/参观不带（候选端口与名单都不外露）
    ...((!passwordOn() || session) ? {
      autoFirewallMode: autoFirewallMode(),
      autoFirewallPorts: autoFirewallPorts(),
      autoFirewallCandidates: autoFirewallCandidates(),
    } : {}),
    panelPort: config.panelPort,
    panelHost: config.panelHost,
    gameHost: config.gameHost || config.publicHost || '',
    publicHost: config.gameHost || config.publicHost || '',
    lanOpen: String(config.panelHost || '127.0.0.1') !== '127.0.0.1' && String(config.panelHost) !== 'localhost',
    pollMs: config.pollMs,
    activeServer: config.activeServer || '',
    servers: (config.servers || []).map((s) => ({
      id: s.id,
      name: s.name,
      type: s.type,
      dir: s.dir || '',
      port: s.type === 'vanilla' ? Number(s.port || 7778) : Number(s.serverPort || 7777),
      restPort: s.type === 'vanilla' ? 0 : Number(s.restPort || 7878),
      host: s.host || '127.0.0.1',
      active: s.id === config.activeServer,
      worldsDir: instanceWorldsDir(s),
    }))
  });
}, { auth: false });

/* ---- 多服务器：清单 / 切换 / 增删 ---- */
/** 端口探测：本机看监听表，远程真连一次 */
async function probeServerPort(host, port) {
  const h = String(host || '127.0.0.1');
  const p = Number(port || 0);
  if (!p) return false;
  if (h === '127.0.0.1' || h === 'localhost') {
    try {
      return await proc.portOpen(h, p);
    } catch {
      return false;
    }
  }
  const net = require('net');
  return new Promise((resolve) => {
    const s = net.connect({ host: h, port: p }, () => {
      s.destroy();
      resolve(true);
    });
    s.setTimeout(1500, () => {
      s.destroy();
      resolve(false);
    });
    s.on('error', () => resolve(false));
  });
}

route('GET', '/api/servers', async (req, res) => {
  const list = config.servers || [];
  const out = await Promise.all(
    list.map(async (s) => {
      const port = s.type === 'vanilla' ? Number(s.port || 7778) : Number(s.serverPort || 7777);
      const lib = s.libraryId ? library.get(s.libraryId) : null;
      return {
        id: s.id,
        name: s.name,
        type: s.type,
        dir: s.dir || '',
        host: s.host || '127.0.0.1',
        port,
        restPort: s.type === 'vanilla' ? 0 : Number(s.restPort || 7878),
        running: await serverRunningNow(s),
        machine: String(s.machine || ''),
        remote: !!s.remote,
        canRemoteControl: canRemoteControl(s),
        active: s.id === config.activeServer,
        libraryId: s.libraryId || '',
        version: lib ? lib.version : '',
        sharedDir: !!(s.dir && (config.servers || []).filter((o) => o.dir && path.resolve(o.dir) === path.resolve(s.dir)).length > 1),
        worldsDir: instanceWorldsDir(s),
      };
    })
  );
  sendJson(res, 200, { ok: true, data: { servers: out, active: config.activeServer || '' } });
});

/* ---- 多服务器总览：每台实例的机器 / 世界 / 在线玩家 / 账号 / 能不能启停 ----
 * 远程实例（世界在别的机器上）靠隧道转发过来的 REST 看状态和角色；
 * REST 不通时，有 remoteControl 配置的再经受限 SSH 问 systemd 是停了还是机器连不上，
 * 没有的只能报「连不上（机器暂停或世界已停）」，不编造。
 * remoteControl 形如 { sshHost, sshUser, sshPort, sshKey, service }，
 * 对端 authorized_keys 应配 command= 强制命令，只放行该 service 的 start/stop/is-active。
 */
/* 远程机器：设置页可增删，实例绑定一台机器后，启停/自动重启走机器的 SSH 命令。
 * 私钥存 data/keys/<机器id>.pem（目录 700、文件 600），不进 config.json，接口永不回显。
 * 命令模板可用占位符 {service}（实例 serviceName）、{world}（实例 worldKey）、{instance}。
 * 旧版实例上的 remoteControl 配置继续兼容。 */
const KEYS_DIR = path.join(DATA_DIR, 'keys');
function machineKeyPath(id) { return path.join(KEYS_DIR, String(id).replace(/[^A-Za-z0-9_-]/g, '') + '.pem'); }
function remoteMachines() { return Array.isArray(config.remoteMachines) ? config.remoteMachines : []; }
function machineOf(s) {
  if (!s || !s.remoteMachineId) return null;
  return remoteMachines().find((m) => m.id === s.remoteMachineId) || null;
}
function keyFingerprint(publicKey) {
  const parts = String(publicKey || '').trim().split(/\s+/);
  if (parts.length < 2) return '';
  try {
    const hash = crypto.createHash('sha256').update(Buffer.from(parts[1], 'base64')).digest('base64').replace(/=+$/, '');
    return 'SHA256:' + hash;
  } catch { return ''; }
}
function publicMachine(m) {
  const keyPath = machineKeyPath(m.id);
  return {
    id: m.id, name: m.name || m.id, host: m.host || '', port: Number(m.port || 22), user: m.user || 'root',
    startCmd: m.startCmd || '', stopCmd: m.stopCmd || '', statusCmd: m.statusCmd || '', proxy: m.proxy || '',
    hasKey: fs.existsSync(keyPath), publicKey: m.publicKey || '', fingerprint: keyFingerprint(m.publicKey),
  };
}
function fillCmd(tpl, s) {
  const vals = {
    service: String((s && s.serviceName) || ''),
    world: String((s && s.worldKey) || ''),
    instance: String((s && s.id) || ''),
  };
  for (const v of Object.values(vals)) if (v && !/^[A-Za-z0-9_.@-]+$/.test(v)) return '';
  return String(tpl || '').replace(/\{(service|world|instance)\}/g, (m, k) => vals[k]);
}
/** 实例的远程启停通道：绑定机器优先，旧 remoteControl 兜底；没有启动命令或私钥视为没通道 */
function remoteChannelOf(s) {
  const m = machineOf(s);
  if (m && m.host) {
    const keyPath = machineKeyPath(m.id);
    return {
      kind: 'machine', machineId: m.id, machineName: m.name || m.id,
      host: String(m.host), user: String(m.user || 'root'), port: Number(m.port || 22), proxy: String(m.proxy || ''),
      keyPath: fs.existsSync(keyPath) ? keyPath : '',
      commands: { start: fillCmd(m.startCmd, s), stop: fillCmd(m.stopCmd, s), status: fillCmd(m.statusCmd, s) },
    };
  }
  const rc = s && s.remoteControl;
  if (rc && rc.sshHost && rc.service && /^[A-Za-z0-9_.@-]+$/.test(String(rc.service))) {
    return {
      kind: 'legacy', machineName: String(s.machine || ''),
      host: String(rc.sshHost), user: String(rc.sshUser || 'root'), port: Number(rc.sshPort || 22),
      keyPath: String(rc.sshKey || ''),
      commands: {
        start: `systemctl start ${rc.service}`,
        stop: `systemctl stop ${rc.service}`,
        status: `systemctl is-active ${rc.service}`,
      },
    };
  }
  return null;
}
function canRemoteControl(s) {
  const ch = remoteChannelOf(s);
  return !!(ch && ch.keyPath && ch.commands.start);
}
const SSH_HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9_.-]*[A-Za-z0-9])?$/;
const SSH_USER_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;
function sshRun(ch, cmd, timeoutMs) {
  if (!ch || !cmd) return Promise.resolve({ ok: false, error: '没配命令' });
  if (!SSH_HOST_RE.test(String(ch.host || '')) || !SSH_USER_RE.test(String(ch.user || ''))) {
    return Promise.resolve({ ok: false, error: 'SSH 地址或账号格式不对（地址只许字母数字点横线，账号不能以 - 开头）' });
  }
  const args = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'StrictHostKeyChecking=accept-new'];
  // 代理：目标机只在内网/组网里时（如 Tailscale 用户空间模式的 SOCKS5）经代理连。
  // proxy 填 socks5://主机:端口 走 nc 转发；填带 %h %p 的命令则原样作 ProxyCommand（管理员自配，同启动命令的信任级别）。
  const proxy = String(ch.proxy || '').trim();
  if (proxy) {
    const sm = proxy.match(/^socks5?:\/\/([A-Za-z0-9_.-]+):(\d{1,5})$/);
    if (sm) args.push('-o', `ProxyCommand=nc -x ${sm[1]}:${sm[2]} -X 5 %h %p`);
    else if (/^[A-Za-z0-9_.\/:%@+=,-]+( [A-Za-z0-9_.\/:%@+=,-]+)*$/.test(proxy)) args.push('-o', 'ProxyCommand=' + proxy);
    else return Promise.resolve({ ok: false, error: '代理格式不对：填 socks5://主机:端口，或带 %h %p 的 ProxyCommand' });
  }
  if (ch.keyPath) args.push('-i', ch.keyPath);
  if (ch.port && ch.port !== 22) args.push('-p', String(ch.port));
  args.push(`${ch.user}@${ch.host}`, cmd);
  return new Promise((resolve) => {
    execFile('ssh', args, { timeout: timeoutMs || 30000 }, (err, stdout, stderr) => {
      const out = String(stdout || '').trim();
      if (err && !out) return resolve({ ok: false, error: String(stderr || err.message || '').trim().slice(0, 300), state: out });
      resolve({ ok: !err, state: out, error: err ? String(stderr || '').trim().slice(0, 300) : '' });
    });
  });
}
function channelAction(s, action) {
  const ch = remoteChannelOf(s);
  if (!ch) return Promise.resolve({ ok: false, error: '这台没有远程启停通道' });
  const cmd = ch.commands[action];
  if (!cmd) return Promise.resolve({ ok: false, error: `没配${action === 'start' ? '启动' : action === 'stop' ? '停止' : '状态'}命令` });
  return sshRun(ch, cmd, action === 'status' ? 20000 : 60000);
}
async function instanceOverview(s) {
  const ch = remoteChannelOf(s);
  const base = {
    id: s.id,
    name: s.name || s.id,
    type: s.type === 'vanilla' ? 'vanilla' : 'tshock',
    machine: String(s.machine || ''),
    active: s.id === config.activeServer,
    canRemoteControl: canRemoteControl(s),
    controlNote: String(s.controlNote || ''),
    state: 'unreachable',
    world: '',
    playercount: null,
    maxplayers: Number(s.maxPlayers || 0) || null,
    players: [],
    accounts: [],
  };
  if (base.type === 'vanilla') { base.state = 'unknown'; return base; }
  const token = s.token || '';
  const clientOf = () => new TShockClient({ host: s.host || '127.0.0.1', restPort: Number(s.restPort || 7878), token, timeoutMs: 3000 });
  const st = token ? await clientOf().call('/v2/server/status', { players: true }).catch(() => null) : null;
  if (st && st.ok && st.data) {
    base.state = 'running';
    base.world = String(st.data.world || '');
    base.playercount = Number(st.data.playercount || 0);
    base.maxplayers = Number(st.data.maxplayers || base.maxplayers || 0) || null;
    base.players = (Array.isArray(st.data.players) ? st.data.players : []).map((p) => ({
      nickname: String(p.nickname || p.username || ''),
      username: String(p.username || ''),
      group: String(p.group || ''),
    }));
    const ul = await clientOf().call('/v2/users/list').catch(() => null);
    if (ul && ul.ok && ul.data && Array.isArray(ul.data.users)) {
      base.accounts = ul.data.users.map((u) => ({ name: String(u.name || ''), group: String(u.group || '') }));
    }
    return base;
  }
  if (ch && ch.commands.status) {
    const r = await channelAction(s, 'status').catch(() => null);
    const out = String((r && r.state) || '').toLowerCase();
    if (out.includes('active') && !out.includes('inactive')) base.state = 'starting';
    else if (out.includes('inactive') || out.includes('failed')) base.state = 'stopped';
    else base.state = 'unreachable';
  }
  return base;
}
let overviewCache = { at: 0, data: null };
route('GET', '/api/servers/overview', async (req, res) => {
  const now = Date.now();
  if (overviewCache.data && now - overviewCache.at < 8000 && !String(req.url || '').includes('fresh=1')) {
    return sendJson(res, 200, { ok: true, data: overviewCache.data, cached: true });
  }
  const items = await Promise.all((config.servers || []).map((s) => instanceOverview(s).catch(() => null)));
  const data = { servers: items.filter(Boolean), active: config.activeServer || '' };
  overviewCache = { at: now, data };
  sendJson(res, 200, { ok: true, data });
});

/** 远程启停（绑定了远程机器或旧 remoteControl 的实例）：停前广播+存档，有人在线必须二次确认。
 * 没配停止命令时用 REST /exit 停（启动命令必须先就绪，绝不只停不拉）。 */
async function remoteStop(s) {
  const ch = remoteChannelOf(s);
  if (ch && ch.commands.stop) return channelAction(s, 'stop');
  if (!s.token) return { ok: false, error: '没配停止命令，也没有 REST 令牌，停不了' };
  const c = new TShockClient({ host: s.host || '127.0.0.1', restPort: Number(s.restPort || 7878), token: s.token, timeoutMs: 4000 });
  const r = await c.call('/v3/server/rawcmd', { cmd: '/exit' }).catch(() => null);
  return r && r.ok ? { ok: true } : { ok: false, error: 'REST /exit 没成功，世界可能没在跑或令牌失效' };
}
route('POST', '/api/servers/remote-control', async (req, res) => {
  const body = await readBody(req);
  const id = String(body.id || '');
  const action = String(body.action || '');
  const s = (config.servers || []).find((x) => x.id === id);
  if (!s) return sendJson(res, 404, { ok: false, error: '面板里没有这台服务器' });
  if (!canRemoteControl(s)) return sendJson(res, 403, { ok: false, error: '这台没有配远程启停（去设置页「远程机器」绑定并配好启动命令和私钥），面板开不了它' });
  if (!['start', 'stop'].includes(action)) return sendJson(res, 400, { ok: false, error: '动作只允许 start / stop' });
  if (action === 'stop') {
    const ov = await instanceOverview(s).catch(() => null);
    const n = ov && ov.playercount != null ? ov.playercount : 0;
    if (n > 0 && !body.confirmPlayers) {
      return sendJson(res, 409, { ok: false, error: `还有 ${n} 人在线，确认要停吗`, data: { playercount: n, needConfirm: true } });
    }
    if (ov && ov.state === 'running' && s.token) {
      const c = new TShockClient({ host: s.host || '127.0.0.1', restPort: Number(s.restPort || 7878), token: s.token, timeoutMs: 4000 });
      await c.call('/v2/server/broadcast', { msg: '服务器即将关闭，先存档了' }).catch(() => null);
      await c.call('/v2/world/save').catch(() => null);
    }
  }
  const r = action === 'start' ? await channelAction(s, 'start') : await remoteStop(s);
  overviewCache = { at: 0, data: null };
  audit(req, 'servers.remote-control', { id: s.id, action, ok: !!r.ok }, r.ok ? 'ok' : 'warn');
  if (!r.ok) return sendJson(res, 500, { ok: false, error: `远程${action === 'start' ? '启动' : '停止'}失败：${r.error || 'SSH 没通'}` });
  sendJson(res, 200, { ok: true, data: { id: s.id, action }, note: action === 'start' ? `「${s.name || s.id}」已发送启动，世界加载要一会儿` : `「${s.name || s.id}」已停止` });
});

/* ---- 远程机器设置：增删改、密钥生成/粘贴、测试连接、实例绑定 ---- */
function ensureKeysDir() {
  fs.mkdirSync(KEYS_DIR, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(KEYS_DIR, 0o700); } catch {}
}
route('GET', '/api/remote-machines', async (req, res) => {
  sendJson(res, 200, {
    ok: true,
    data: {
      machines: remoteMachines().map(publicMachine),
      instances: (config.servers || []).map((s) => ({
        id: s.id, name: s.name || s.id, remote: !!s.remote,
        remoteMachineId: s.remoteMachineId || '', serviceName: s.serviceName || '', worldKey: s.worldKey || '',
      })),
    },
  });
});
route('POST', '/api/remote-machines', async (req, res) => {
  const body = await readBody(req);
  if (!Array.isArray(config.remoteMachines)) config.remoteMachines = [];
  let m = body.id ? config.remoteMachines.find((x) => x.id === String(body.id)) : null;
  if (!m) {
    const id = 'm' + Date.now().toString(36);
    m = { id, publicKey: '' };
    config.remoteMachines.push(m);
  }
  const hostIn = String(body.host || '').trim().slice(0, 200);
  const userIn = String(body.user || 'root').trim().slice(0, 60);
  if (hostIn && !SSH_HOST_RE.test(hostIn)) return sendJson(res, 400, { ok: false, error: 'SSH 地址格式不对：填 IP 或域名，只许字母、数字、点和横线' });
  if (!SSH_USER_RE.test(userIn)) return sendJson(res, 400, { ok: false, error: 'SSH 账号格式不对：以字母或下划线开头，只许字母、数字、横线、下划线' });
  m.name = String(body.name || m.name || '远程机器').slice(0, 60);
  m.host = hostIn;
  m.port = Math.min(65535, Math.max(1, Number(body.port || 22)));
  m.user = userIn;
  m.startCmd = String(body.startCmd || '').slice(0, 500);
  m.stopCmd = String(body.stopCmd || '').slice(0, 500);
  m.statusCmd = String(body.statusCmd || '').slice(0, 500);
  m.proxy = String(body.proxy || '').trim().slice(0, 300);
  if (body.privateKey) {
    const key = String(body.privateKey).trim() + '\n';
    if (!key.includes('PRIVATE KEY')) return sendJson(res, 400, { ok: false, error: '粘贴的不是 SSH 私钥（应以 -----BEGIN ... PRIVATE KEY----- 开头）' });
    ensureKeysDir();
    const kp = machineKeyPath(m.id);
    fs.writeFileSync(kp, key, { mode: 0o600 });
    try { fs.chmodSync(kp, 0o600); } catch {}
    const pub = await new Promise((resolve) => execFile('ssh-keygen', ['-y', '-f', kp], { timeout: 10000 }, (err, stdout) => resolve(err ? '' : String(stdout).trim())));
    if (!pub) {
      try { fs.unlinkSync(kp); } catch {}
      return sendJson(res, 400, { ok: false, error: '这把私钥读不出来（带密码的私钥面板用不了，请用无密码的）' });
    }
    m.publicKey = pub + ' panel-' + m.id;
  }
  saveConfig();
  audit(req, 'remote-machines.save', { id: m.id, name: m.name, host: m.host }, 'ok');
  sendJson(res, 200, { ok: true, data: { machine: publicMachine(m) } });
});
route('POST', '/api/remote-machines/generate-key', async (req, res) => {
  const body = await readBody(req);
  const m = remoteMachines().find((x) => x.id === String(body.id || ''));
  if (!m) return sendJson(res, 404, { ok: false, error: '先保存这台远程机器，再生成密钥' });
  ensureKeysDir();
  const kp = machineKeyPath(m.id);
  try { fs.unlinkSync(kp); } catch {}
  try { fs.unlinkSync(kp + '.pub'); } catch {}
  const r = await new Promise((resolve) => execFile('ssh-keygen', ['-t', 'ed25519', '-N', '', '-C', 'panel-' + m.id, '-f', kp], { timeout: 15000 }, (err, stdout, stderr) => resolve({ err, stderr })));
  if (r.err) return sendJson(res, 500, { ok: false, error: '生成密钥失败：' + String(r.stderr || r.err.message).slice(0, 200) });
  try { fs.chmodSync(kp, 0o600); } catch {}
  m.publicKey = fs.readFileSync(kp + '.pub', 'utf8').trim();
  try { fs.unlinkSync(kp + '.pub'); } catch {}
  saveConfig();
  audit(req, 'remote-machines.generate-key', { id: m.id }, 'ok');
  sendJson(res, 200, { ok: true, data: { machine: publicMachine(m) }, note: '把公钥加到目标机的 ~/.ssh/authorized_keys 里，面板就能用这把钥匙登录了' });
});
route('POST', '/api/remote-machines/test', async (req, res) => {
  const body = await readBody(req);
  const m = remoteMachines().find((x) => x.id === String(body.id || ''));
  if (!m) return sendJson(res, 404, { ok: false, error: '没有这台远程机器' });
  const kp = machineKeyPath(m.id);
  if (!fs.existsSync(kp)) return sendJson(res, 400, { ok: false, error: '还没配私钥：先生成密钥对把公钥装到目标机，或粘贴已有私钥' });
  const ch = { host: m.host, user: m.user || 'root', port: Number(m.port || 22), keyPath: kp, proxy: m.proxy || '' };
  const r = await sshRun(ch, 'echo panel-ok', 20000);
  if (!r.ok || !String(r.state).includes('panel-ok')) {
    const why = /permission denied/i.test(r.error || '') ? 'SSH 登录被拒：公钥还没装到目标机的 authorized_keys，或账号不对'
      : /timed out|timeout|connection refused|no route/i.test(r.error || '') ? '连不上：检查地址、端口和目标机防火墙'
      : (r.error || 'SSH 没通');
    audit(req, 'remote-machines.test', { id: m.id, ok: false }, 'warn');
    return sendJson(res, 200, { ok: false, error: why });
  }
  let statusOut = '';
  const bound = (config.servers || []).find((s) => s.remoteMachineId === m.id);
  if (m.statusCmd && bound) {
    const sr = await channelAction(bound, 'status').catch(() => null);
    statusOut = String((sr && (sr.state || sr.error)) || '').slice(0, 200);
  }
  audit(req, 'remote-machines.test', { id: m.id, ok: true }, 'ok');
  sendJson(res, 200, { ok: true, data: { statusOut }, note: 'SSH 通了' + (statusOut ? `，状态命令输出：${statusOut}` : '') });
});
route('POST', '/api/remote-machines/delete', async (req, res) => {
  const body = await readBody(req);
  const id = String(body.id || '');
  config.remoteMachines = remoteMachines().filter((m) => m.id !== id);
  for (const s of config.servers || []) if (s.remoteMachineId === id) s.remoteMachineId = '';
  try { fs.unlinkSync(machineKeyPath(id)); } catch {}
  saveConfig();
  audit(req, 'remote-machines.delete', { id }, 'ok');
  sendJson(res, 200, { ok: true });
});
route('POST', '/api/remote-machines/bind', async (req, res) => {
  const body = await readBody(req);
  const bindings = body.bindings || {};
  for (const s of config.servers || []) {
    const b = bindings[s.id];
    if (!b) continue;
    s.remoteMachineId = String(b.machineId || '');
    if (b.serviceName !== undefined) s.serviceName = String(b.serviceName || '').slice(0, 80);
    if (b.worldKey !== undefined) s.worldKey = String(b.worldKey || '').slice(0, 80);
    if (s.remoteMachineId) s.remote = true;
  }
  saveConfig();
  overviewCache = { at: 0, data: null };
  audit(req, 'remote-machines.bind', { ids: Object.keys(bindings) }, 'ok');
  sendJson(res, 200, { ok: true });
});

/** 关闭某一台实例（只动这一台）：TShock 先走这台自己的 REST /exit 存档退出，不行再只结束这一台的进程 */
async function stopInstance(s, force) {
  const name = s.name || s.id;
  if (s.remote) {
    // 本机关闭逻辑对远程世界是坑：REST /exit 关得掉、面板拉不回来。统一拒绝，远程启停走 remote-control。
    return { ok: false, error: canRemoteControl(s) ? '这台是远程世界，请用总览卡片上的停止按钮' : '这台世界在别的机器上，面板只能看状态和角色，关掉后开不回来，所以不给关' };
  }
  const port = serverPortOf(s);
  if (s.type === 'vanilla') {
    try {
      const r = await vanilla.stop(!!force);
      await autoFirewallPort(port, false).catch(() => {});
      return { ok: true, data: { id: s.id, type: 'vanilla', via: (r && r.via) || '' }, note: `「${name}」已关闭` };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  const pidsOf = async () => (await instanceProcs(s)).map((p) => p.pid);
  let pids = await pidsOf();
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

  if (!force) {
    // 先试 graceful：用「这台实例自己的 restPort」发 /exit
    let via = '';
    try {
      const token = s.token || config.tshock.token || '';
      if (token) {
        const rc = new TShockClient({ host: s.host || '127.0.0.1', restPort: Number(s.restPort || 7878), token });
        const r = await rc.call('/v3/server/rawcmd', { cmd: '/exit' }).catch(() => ({ ok: false }));
        if (r && r.ok) via = 'rest';
      }
    } catch { /* 继续走别的路 */ }
    // 面板自己拉起的子进程（当前这台）：可以直接往控制台写 /exit
    if (!via && s.id === config.activeServer && pids.length) {
      try {
        const st = await proc.status(s.dir || '');
        if (st && st.managed && st.running && proc.sendInput('/exit')) via = 'stdin';
      } catch { /* 没接管进程就走结束进程 */ }
    }
    if (via) {
      for (let i = 0; i < 25; i++) {
        await sleep(800);
        pids = await pidsOf();
        if (!pids.length) break;
      }
      if (!pids.length) {
        await autoFirewallPort(port, false).catch(() => {});
        return { ok: true, data: { id: s.id, via, forced: false }, note: `「${name}」已关闭，世界已存档` };
      }
    }
  }

  if (!pids.length) {
    await autoFirewallPort(port, false).catch(() => {});
    return { ok: true, data: { id: s.id, killed: [], via: 'none' }, note: `「${name}」本来就没在跑` };
  }

  await proc.killPids(pids);
  for (let i = 0; i < 15; i++) {
    await sleep(300);
    if (!(await pidsOf()).length) break;
  }
  let left = await pidsOf();
  if (left.length) {
    await proc.killPids(left, true);
    for (let i = 0; i < 10; i++) {
      await sleep(300);
      if (!(await pidsOf()).length) break;
    }
    left = await pidsOf();
  }
  await autoFirewallPort(port, false).catch(() => {});
  if (left.length) {
    return {
      ok: false,
      error: `「${name}」没停下来（可能被系统服务托管，退出后又被拉起来了）`,
      data: { id: s.id, killed: pids, left },
      note: `「${name}」没关掉`,
    };
  }
  return { ok: true, data: { id: s.id, killed: pids, forced: true, via: 'kill' }, note: `「${name}」已关闭` };
}

/** 关闭某一台实例（总控制台每台服务器都有自己的「关闭」按钮） */
route('POST', '/api/servers/stop', async (req, res) => {
  const body = await readBody(req);
  const id = String(body.id || config.activeServer || '');
  const s = (config.servers || []).find((x) => x.id === id);
  if (!s) return sendJson(res, 404, { ok: false, error: '面板里没有这台服务器' });
  if (s.remote) {
    // 远程世界不能走本机关闭逻辑：能 REST 关掉却开不回来是坑，走 remote-control 或明确拒绝
    const why = canRemoteControl(s) ? '这台是远程世界，请用总览卡片上的停止按钮' : '这台世界在别的机器上，面板只能看状态和角色，关掉后开不回来，所以不给关';
    return sendJson(res, 403, { ok: false, error: why });
  }
  const r = await stopInstance(s, !!body.force);
  audit(req, 'servers.stop', { id: s.id, type: s.type || 'tshock', force: !!body.force, ok: !!r.ok }, r.ok ? 'ok' : 'warn');
  if (!r.ok) return sendJson(res, 500, r);
  sendJson(res, 200, r);
});

/** 切到某一台：投影 → 重建 REST 客户端 → 落盘 */
route('POST', '/api/servers/active', async (req, res) => {
  const body = await readBody(req);
  const id = String(body.id || '');
  const s = (config.servers || []).find((x) => x.id === id);
  if (!s) return sendJson(res, 404, { ok: false, error: '没有这台服务器' });
  config.activeServer = id;
  applyActiveServer(config);
  saveConfig();
  audit(req, 'servers.active', { id, type: s.type }, 'ok');
  sendJson(res, 200, { ok: true, data: { active: id, type: s.type } });
});

/** 端口自动避让：从 7777（TShock）/ 7778（原版）往上找第一个没被别的实例占的 */
function pickPort(type, taken) {
  const start = type === 'vanilla' ? 7778 : 7777;
  for (let p = start; p < start + 40; p++) {
    if (!taken.has(p)) return p;
  }
  return start;
}

/** 新增一台实例（同一个面板底下可以挂 N 台 TShock / 原版；能从服务器库引用一套服务端文件） */
route('POST', '/api/servers/add', async (req, res) => {
  const body = await readBody(req);
  const libId = String(body.libraryId || '').trim();
  const lib = libId ? library.get(libId) : null;
  if (libId && !lib) return sendJson(res, 404, { ok: false, error: '服务器库里没有这条记录' });
  const type = lib ? lib.kind : body.type === 'vanilla' ? 'vanilla' : 'tshock';
  const dir = lib ? lib.dir : path.resolve(String(body.dir || '').trim());
  if (!dir) return sendJson(res, 400, { ok: false, error: '要选服务器库条目，或者填服务端目录' });
  if (!fs.existsSync(dir)) return sendJson(res, 400, { ok: false, error: `目录不存在：${dir}` });
  if (!inServerRoot(dir)) return sendJson(res, 403, { ok: false, code: 'OUT_OF_SCOPE', error: `新建实例只能选服务器根目录（${serverRootDir()}）里面的服务端文件夹` });

  // 入库体检（不通过不许建实例）
  const info = await library.inspect(dir, { kind: type, busyDirs: await busyDirs(), worldsDir: centralWorldsDir(config) });
  if (!info.ok) {
    return sendJson(res, 400, {
      ok: false,
      error: '这套服务端文件体检没过：' + info.checks.filter((c) => c.fatal && !c.ok).map((c) => c.msg).join('；'),
      data: info,
    });
  }

  const taken = new Set((config.servers || []).map((s) => s.id));
  let n = (config.servers || []).length + 1;
  let id = `${type}-${n}`;
  while (taken.has(id)) id = `${type}-${++n}`;

  const usedPorts = new Set(
    (config.servers || []).map((s) => Number(s.type === 'vanilla' ? s.port || 7778 : s.serverPort || 7777))
  );
  const port = Number(body.port || body.serverPort || 0) || pickPort(type, usedPorts);
  if (usedPorts.has(port)) {
    return sendJson(res, 409, {
      ok: false,
      error: `端口 ${port} 已经被另一个实例占着，换一个（面板自动挑的是 ${pickPort(type, usedPorts)}）`,
      code: 'PORT_TAKEN',
    });
  }

  // 集中数据布局：新实例数据进 <root>/data/instances/<id>，
  // 世界默认进集中区 <root>/data/worlds（手动填写则按填的目录用）。
  const worldsDir = body.worldsDir
    ? normalizeWorldsDir(body.worldsDir)
    : centralWorldsDir(config);
  const dataDir = path.join(centralDataDir(config), 'instances', id);
  const playersDir = centralPlayersDir(config);
  if (worldsDir && !inServerRoot(worldsDir)) {
    return sendJson(res, 403, { ok: false, code: 'OUT_OF_SCOPE', error: `世界存档目录只能放在服务器根目录（${serverRootDir()}）里面，留空则用默认位置` });
  }
  if (worldsDir) {
    try { fs.mkdirSync(worldsDir, { recursive: true }); } catch {}
  }
  const item =
    type === 'vanilla'
      ? {
          id,
          name: String(body.name || '').trim() || lib?.name || `原版服 ${n}`,
          type: 'vanilla',
          host: '127.0.0.1',
          port,
          dir,
          libraryId: lib ? lib.id : '',
          worldsDir,
          dataDir,
          playersDir,
          exe: String(body.exe || '').trim() || info.exeName || '',
          configFile: String(body.configFile || '').trim() || 'serverconfig.txt',
        }
      : {
          id,
          name: String(body.name || '').trim() || lib?.name || `TShock ${n}`,
          type: 'tshock',
          host: String(body.host || '').trim() || '127.0.0.1',
          serverPort: port,
          restPort: Number(body.restPort || 0) || port + 100,
          token: String(body.token || '').trim() || (lib ? config.tshock.token || '' : ''),
          maxPlayers: Math.min(255, Math.max(1, Number(body.maxPlayers || 16) || 16)),
          serverPassword: String(body.serverPassword || '').slice(0, 64),
          dir,
          libraryId: lib ? lib.id : '',
          worldsDir,
          dataDir,
          playersDir,
        };
  ensureInstanceLayout(config, item);
  config.servers.push(item);
  saveConfig();
  if (type !== 'vanilla') { try { ownerAccount.ensureOwnerAccount(dir, DATA_DIR, logLine, dataDir); } catch {} }
  audit(req, 'servers.add', { id, type, dir, port, lib: lib ? lib.id : '' }, 'ok');
  const { serverPassword: _sp, token: _tk, ...safeItem } = item;
  sendJson(res, 200, { ok: true, data: { id, type, port, item: { ...safeItem, hasServerPassword: !!item.serverPassword } } });
});

route('POST', '/api/servers/update', async (req, res) => {
  const body = await readBody(req);
  const s = (config.servers || []).find((x) => x.id === String(body.id || ''));
  if (!s) return sendJson(res, 404, { ok: false, error: '面板里没有这个实例' });
  if (s.type !== 'tshock') return sendJson(res, 400, { ok: false, error: '原版实例暂不支持在面板里改开服人数/密码' });
  if (body.maxPlayers !== undefined) {
    const n = Number(body.maxPlayers);
    if (!Number.isInteger(n) || n < 1 || n > 255) {
      return sendJson(res, 400, { ok: false, error: '玩家上限要填 1 到 255 之间的整数' });
    }
    s.maxPlayers = n;
  }
  if (body.serverPassword !== undefined) {
    s.serverPassword = String(body.serverPassword || '').slice(0, 64);
  }
  saveConfig();
  audit(req, 'servers.update', { id: s.id, maxPlayers: s.maxPlayers, hasPassword: !!s.serverPassword }, 'ok');
  sendJson(res, 200, {
    ok: true,
    data: { id: s.id, maxPlayers: Number(s.maxPlayers || 16), hasServerPassword: !!String(s.serverPassword || '') },
  });
});

route('POST', '/api/servers/remove', async (req, res) => {
  const body = await readBody(req);
  const id = String(body.id || '');
  const list = config.servers || [];
  if (list.length <= 1) return sendJson(res, 409, { ok: false, error: '至少要留一台，不能全删' });
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) return sendJson(res, 404, { ok: false, error: '没有这台服务器' });
  list.splice(i, 1);
  if (config.activeServer === id) config.activeServer = list[0].id;
  applyActiveServer(config);
  saveConfig();
  audit(req, 'servers.remove', { id }, 'ok');
  sendJson(res, 200, { ok: true, data: { active: config.activeServer } });
});

/* ---- 服务器库（一套服务端文件 = 一条记录，实例只引用不复制） ---- */

/** 有多少个实例正引用这条库记录（按目录比，老实例没写 libraryId 也能算上） */
function libRefs(item) {
  const abs = path.resolve(item.dir);
  return (config.servers || []).filter((s) => s.libraryId === item.id || (s.dir && path.resolve(s.dir) === abs));
}

/** 正在跑的目录集合，用于「这个文件夹已被运行中实例占用」的判断 */
async function busyDirs() {
  const set = new Set();
  for (const s of config.servers || []) {
    if (!s.dir) continue;
    const port = s.type === 'vanilla' ? Number(s.port || 7778) : Number(s.serverPort || 7777);
    if (await probeServerPort('127.0.0.1', port)) set.add(path.resolve(s.dir));
  }
  return set;
}

function worldNameFor(ref, item) {
  // 世界名优先：后端 tshock/config.json 的 ServerName（已同步为世界名），
  // 其次实例 worldsDir 里的 .wld 文件名，最后实例名。
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(item.dir, 'tshock', 'config.json'), 'utf8'));
    const n = cfg && cfg.Settings && cfg.Settings.ServerName;
    if (n) return String(n);
  } catch {}
  try {
    const w = fs.readdirSync(ref.worldsDir || '').find((f) => f.endsWith('.wld'));
    if (w) return w.replace(/\.wld$/, '');
  } catch {}
  return ref.name || ref.id;
}


/** TShock 真实版本：库记录里常是空/泰拉版本，从最新日志头识别（如 6.2.2） */
function tshockVersionFor(item) {
  if (!item || item.kind === 'vanilla') return item ? (item.version || '') : '';
  try {
    const logDir = path.join(item.dir, 'tshock', 'logs');
    const logs = fs.readdirSync(logDir).filter((f) => f.endsWith('.log')).sort();
    for (const f of logs.slice(-3).reverse()) {
      const fd = fs.openSync(path.join(logDir, f), 'r');
      const buf = Buffer.alloc(65536);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      const m = buf.toString('utf8', 0, n).match(/TShock\s+(\d+\.\d+\.\d+)/);
      if (m) return m[1];
    }
  } catch {}
  return item.version || '';
}

route('GET', '/api/library', async (req, res) => {
  const items = library.list();
  const busy = await busyDirs();
  const out = items.map((it) => {
    const refs = libRefs(it);
    const refInfo = refs.map((r) => ({
      id: r.id,
      name: r.name || r.id,
      port: r.type === 'vanilla' ? Number(r.port || 7778) : Number(r.serverPort || 7777),
      worldName: worldNameFor(r, it),
    }));
    return {
      ...it,
      // 有实例引用时按世界名命名（如 Terraria / 测试），后端文件折叠在实例下展开
      displayName: refInfo.length ? refInfo[0].worldName : (it.name || it.version || ''),
      refs: refInfo,
      refCount: refs.length,
      refNames: refs.map((r) => r.name || r.id),
      version: tshockVersionFor(it),
      running: busy.has(path.resolve(it.dir)),
      exists: fs.existsSync(it.dir),
    };
  });
  sendJson(res, 200, { ok: true, data: { items: out, roots: defaultScanRoots() } });
});

function defaultScanRoots() {
  return [serverRootDir()];
}

route('POST', '/api/library/scan', async (req, res) => {
  const body = await readBody(req);
  const root = String(body.root || '').trim() || defaultScanRoots()[0];
  const depth = Math.min(4, Math.max(1, Number(body.depth || 2)));
  if (!inServerRoot(root)) return sendJson(res, 403, { ok: false, code: 'OUT_OF_SCOPE', error: `只能扫描服务器根目录（${serverRootDir()}）里面的文件夹` });
  if (!fs.existsSync(root)) return sendJson(res, 400, { ok: false, error: `根目录不存在：${root}` });
  try {
    const found = await library.scan(root, depth);
    const known = new Set(library.list().map((x) => path.resolve(x.dir)));
    sendJson(res, 200, {
      ok: true,
      data: {
        root,
        depth,
        items: found.map((f) => ({ ...f, inLibrary: known.has(path.resolve(f.dir)) })),
      },
    });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message });
  }
});

route('POST', '/api/library/check', async (req, res) => {
  const body = await readBody(req);
  if (!inServerRoot(String(body.dir || ''))) return sendJson(res, 403, { ok: false, code: 'OUT_OF_SCOPE', error: `只能选服务器根目录（${serverRootDir()}）里面的服务端文件夹` });
  try {
    const info = await library.inspect(String(body.dir || ''), {
      kind: body.kind === 'vanilla' ? 'vanilla' : body.kind === 'tshock' ? 'tshock' : '',
      busyDirs: await busyDirs(),
    });
    sendJson(res, 200, { ok: true, data: info });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message });
  }
});

route('POST', '/api/library/import', async (req, res) => {
  const body = await readBody(req);
  const dir = String(body.dir || '').trim();
  if (!dir) return sendJson(res, 400, { ok: false, error: '要填文件夹路径' });
  if (!inServerRoot(dir)) return sendJson(res, 403, { ok: false, code: 'OUT_OF_SCOPE', error: `只能入库服务器根目录（${serverRootDir()}）里面的服务端文件夹` });
  try {
    const info = await library.inspect(dir, {
      kind: body.kind === 'vanilla' ? 'vanilla' : body.kind === 'tshock' ? 'tshock' : '',
      busyDirs: await busyDirs(),
    });
    if (!info.ok) {
      return sendJson(res, 400, {
        ok: false,
        error: '体检没过，先修好再来：' + info.checks.filter((c) => c.fatal && !c.ok).map((c) => c.msg).join('；'),
        data: info,
      });
    }
    const { item, existed } = await library.add({
      dir: info.dir,
      kind: info.kind || body.kind,
      version: String(body.version || '').trim() || info.version,
      detectedBy: body.detectedBy || 'import',
      exe: info.exe,
    });
    audit(req, 'library.import', { id: item.id, dir: item.dir }, 'ok');
    sendJson(res, 200, { ok: true, data: { item, existed, info } });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message });
  }
});

route('POST', '/api/library/redetect', async (req, res) => {
  const body = await readBody(req);
  const it = await library.redetect(String(body.id || ''));
  if (!it) return sendJson(res, 404, { ok: false, error: '没有这条库记录' });
  sendJson(res, 200, { ok: true, data: it });
});

route('POST', '/api/library/rename', async (req, res) => {
  const body = await readBody(req);
  const id = String(body.id || '');
  const raw = String(body.name == null ? '' : body.name).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 40);
  const it = library.rename(id, raw);
  if (!it) return sendJson(res, 404, { ok: false, error: '没有这条库记录' });
  audit(req, 'library.rename', { id, name: raw }, 'ok');
  sendJson(res, 200, { ok: true, data: it });
});

route('POST', '/api/library/remove', async (req, res) => {
  const body = await readBody(req);
  const id = String(body.id || '');
  const it = library.get(id);
  if (!it) return sendJson(res, 404, { ok: false, error: '没有这条库记录' });
  const refs = libRefs(it);
  if (refs.length) {
    return sendJson(res, 409, {
      ok: false,
      error: `还有 ${refs.length} 个实例在用这个文件夹（${refs.map((r) => r.name || r.id).join('、')}），先把实例删掉再来`,
      code: 'IN_USE',
    });
  }
  library.remove(id, 0);
  audit(req, 'library.remove', { id, dir: it.dir }, 'ok');
  sendJson(res, 200, { ok: true, data: { id } });
});

route('POST', '/api/library/reveal', async (req, res) => {
  const body = await readBody(req);
  const it = library.get(String(body.id || ''));
  const dir = it ? it.dir : String(body.dir || '');
  if (!dir || !fs.existsSync(dir)) return sendJson(res, 404, { ok: false, error: '目录不存在' });
  try {
    if (IS_WIN) execFile('explorer.exe', [dir.replace(/\//g, '\\')]);
    else if (fs.existsSync('/usr/bin/xdg-open')) execFile('xdg-open', [dir]);
    else return sendJson(res, 200, { ok: true, data: { dir, note: '这台机器没有图形界面，路径已复制' } });
    sendJson(res, 200, { ok: true, data: { dir } });
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err.message });
  }
});

/** 简单 https 下载（跟随跳转），返回临时文件路径 */
function httpDownload(url, dest) {
  const https = require('https');
  const http = require('http');
  return new Promise((resolve, reject) => {
    const go = (u, hops) => {
      if (hops > 6) return reject(new Error('跳转太多次'));
      const mod = u.startsWith('https:') ? https : http;
      const req = mod.get(u, { timeout: 60000 }, (r) => {
        if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
          r.resume();
          return go(new URL(r.headers.location, u).toString(), hops + 1);
        }
        if (r.statusCode !== 200) {
          r.resume();
          return reject(new Error(`下载失败 HTTP ${r.statusCode}`));
        }
        const ws = fs.createWriteStream(dest);
        r.pipe(ws);
        ws.on('finish', () => resolve(dest));
        ws.on('error', reject);
      });
      req.on('error', reject);
      req.on('timeout', () => req.destroy(new Error('下载超时')));
    };
    go(url, 0);
  });
}

route('POST', '/api/library/download', async (req, res) => {
  const body = await readBody(req);
  const kind = body.kind === 'vanilla' ? 'vanilla' : 'tshock';
  const version = String(body.version || '').trim();
  const root = String(body.root || '').trim() || serverRootDir();
  if (!inServerRoot(root)) return sendJson(res, 403, { ok: false, code: 'OUT_OF_SCOPE', error: `只能下载到服务器根目录（${serverRootDir()}）里面` });
  if (!version) return sendJson(res, 400, { ok: false, error: '要给版本号，例如 1.4.6.1' });

  if (kind === 'vanilla') {
    const sup = library.vanillaLinuxSupported(version);
    if (process.platform !== 'win32' && !sup.ok) {
      return sendJson(res, 400, { ok: false, error: sup.reason, code: 'NO_LINUX_BUILD' });
    }
    const digits = version.replace(/\./g, '');
    const url = `https://terraria.org/api/download/pc-dedicated-server/terraria-server-${digits}.zip`;
    const dest = path.join(root, `terraria-${version.replace(/\./g, '')}`);
    if (fs.existsSync(dest)) return sendJson(res, 409, { ok: false, error: `目标目录已存在：${dest}` });
    const tmp = path.join(DATA_DIR, `dl-terraria-${digits}.zip`);
    try {
      logLine(`[库] 下载原版 ${version} → ${url}`);
      await httpDownload(url, tmp);
      await library.extract(tmp, dest);
      library.flattenToServerDir(dest);
      for (const bin of ['TerrariaServer.bin.x86_64', 'TerrariaServer']) {
        const p = path.join(dest, bin);
        if (fs.existsSync(p)) fs.chmodSync(p, 0o755);
      }
      fs.rmSync(tmp, { force: true });
      const chk = await library.inspect(dest, { kind: 'vanilla' });
      if (!chk.ok) {
        throw new Error('解压出来不对：' + chk.checks.filter((c) => c.fatal && !c.ok).map((c) => c.msg).join('；'));
      }
      const { item } = await library.add({ dir: dest, kind: 'vanilla', version, detectedBy: 'download' });
      audit(req, 'library.download', { kind, version, dir: dest }, 'ok');
      sendJson(res, 200, { ok: true, data: { item } });
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      // 半成品别留在磁盘上，下次还能重下
      try {
        if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
      } catch {
        /* 删不掉就留着，反正不会再登记 */
      }
      sendJson(res, 502, { ok: false, error: '下载/解压失败：' + err.message });
    }
    return;
  }

  // TShock：从 GitHub releases 找对应版本的 linux-x64 包
  try {
    const rels = await new Promise((resolve, reject) => {
      httpsGetJson('https://api.github.com/repos/Pryaxis/TShock/releases?per_page=30', resolve, reject);
    });
    const want = version.replace(/^v/, '');
    let hit = null;
    let asset = null;
    for (const rel of rels) {
      for (const a of rel.assets || []) {
        if (!/linux/i.test(a.name)) continue;
        if (!/\.(tar\.gz|tgz|zip)$/i.test(a.name)) continue;
        if (rel.tag_name.replace(/^v/, '').startsWith(want) || a.name.includes(want)) {
          hit = rel;
          asset = a;
          break;
        }
      }
      if (hit) break;
    }
    if (!hit) {
      return sendJson(res, 404, {
        ok: false,
        error: `TShock 的 releases 里没找到 ${version} 的 Linux 包（可能只发了 Windows，或者版本号对不上）`,
        code: 'NOT_FOUND',
      });
    }
    const dest = path.join(root, `tshock-${want}`);
    if (fs.existsSync(dest)) return sendJson(res, 409, { ok: false, error: `目标目录已存在：${dest}` });
    const tmp = path.join(DATA_DIR, `dl-tshock-${want}${path.extname(asset.name)}`);
    await httpDownload(asset.browser_download_url, tmp);
    await library.extract(tmp, dest);
    library.flattenToServerDir(dest);
    for (const bin of ['TShock.Server', 'TShock.Server.exe']) {
      const p = path.join(dest, bin);
      if (fs.existsSync(p)) fs.chmodSync(p, 0o755);
    }
    fs.rmSync(tmp, { force: true });
    const chk = await library.inspect(dest, { kind: 'tshock' });
    if (!chk.ok) {
      throw new Error('解压出来不对：' + chk.checks.filter((c) => c.fatal && !c.ok).map((c) => c.msg).join('；'));
    }
    const { item } = await library.add({ dir: dest, kind: 'tshock', version: want, detectedBy: 'download' });
    audit(req, 'library.download', { kind, version: want, dir: dest }, 'ok');
    sendJson(res, 200, { ok: true, data: { item, release: hit.tag_name, asset: asset.name } });
  } catch (err) {
    sendJson(res, 502, { ok: false, error: 'TShock 下载失败：' + err.message });
  }
});

function httpsGetJson(url, resolve, reject) {
  require('https')
    .get(url, { headers: { 'User-Agent': 'tshock-server-console' }, timeout: 30000 }, (r) => {
      if (r.statusCode !== 200) {
        r.resume();
        return reject(new Error(`GitHub API HTTP ${r.statusCode}`));
      }
      let buf = '';
      r.setEncoding('utf8');
      r.on('data', (d) => (buf += d));
      r.on('end', () => {
        try {
          resolve(JSON.parse(buf));
        } catch (e) {
          reject(e);
        }
      });
    })
    .on('error', reject);
}


/* ---- 面板会话 ---- */
route('POST', '/api/logout', async (req, res) => {
  const session = getSession(req);
  if (session) { sessions.delete(session.key); saveSessions(); }
  res.setHeader('Set-Cookie', 'plaza_sid=; Path=/; Max-Age=0');
  sendJson(res, 200, { ok: true });
});

route('POST', '/api/password', async (req, res) => {
  const body = await readBody(req);
  if (!body.password || String(body.password).length < 4) return sendJson(res, 400, { ok: false, error: '新密码至少 4 位' });
  config.panelPassword = String(body.password);
  config.panelPasswordSet = true;
  saveConfig();
  audit(req, 'panel.password', null, 'ok');
  sendJson(res, 200, { ok: true });
});

/**
 * 面板密码开关。
 * 关掉 = 打开页面直接进（本机自用方便）；打开 = 回到要输密码。
 * 打开时顺手把其它会话踢掉，免得之前免密进来的人还挂着。
 */
route('POST', '/api/password/enabled', async (req, res) => {
  const body = await readBody(req);
  const on = !!body.enabled;
  const me = getSession(req);
  if (!on && String(config.panelHost) !== '127.0.0.1') {
    return sendJson(res, 409, {
      ok: false,
      error: '面板现在对整个局域网开着，不能关密码。要么先把「监听范围」改成「只有本机」，要么就留着密码。'
    });
  }
  config.panelPasswordEnabled = on;
  saveConfig();
  let kicked = 0;
  if (on) {
    for (const [key] of sessions) {
      if (me && key === me.key) continue;
      sessions.delete(key);
      kicked++;
    }
    if (kicked) saveSessions();
  }
  audit(req, 'panel.passwordSwitch', { enabled: on, kicked }, 'ok');
  sendJson(res, 200, { ok: true, enabled: on, kicked });
});

/** 关掉密码时给前端一句实话：现在谁能碰到这个端口，谁就能管这台服 */
route('GET', '/api/password/state', async (req, res) => {
  sendJson(res, 200, {
    ok: true,
    enabled: passwordOn(),
    hasPassword: !!config.panelPassword,
    lanOpen: String(config.panelHost || '127.0.0.1') !== '127.0.0.1' && String(config.panelHost) !== 'localhost',
    host: config.panelHost
  });
});

/* ---- 参观模式（没登录也能先看看界面） ----
 * 打开面板还没输密码时，可以先点「先参观看看」进来把各个页面都翻一遍：
 * 只读接口照常放行，任何会改东西的请求（启动/停止、改配置、删文件、发命令…）
 * 在服务端这一层直接挡掉（401 needLogin），不是靠前端把按钮变灰装样子。
 * 想动手就点右上角「登录」输入面板密码，登录后参观限制自动解除。
 * 下面这几个只读接口会看到比较私密的东西（环境信息、审计记录、文件内容、目录浏览、本机网络、
 * AI Key 配置），参观模式下也不放行，登录后才有。
 */
const GUEST_DENY = new Set([
  '/api/diag',
  '/api/diag/export',
  '/api/audit',
  '/api/files/download',
  '/api/backups/download',
  '/api/fs/list',
  '/api/net/lan',
  '/api/net/ip',
  '/api/ai/endpoints',
  '/api/update/config',
  '/api/tshock/access',
  '/api/vanilla/access',
  '/api/server/proc/log',
  '/api/server/proc/files',
  '/api/vanilla/log',
  '/api/users',
  '/api/servers/overview',
  '/api/remote-machines',
  '/api/owner/default',
  '/api/characters',
  '/api/bans',
  '/api/files',
  '/api/backups',
  '/api/panel/firewall',
  '/api/ai/status',
  '/api/ai/agent/info',
  '/api/detect/auto',
  '/api/tshock/detect',
  '/api/onboard/status',
  '/api/net/check',
  // 真实数据接口：参观模式一律不给真数据（下面 guestDemo 用演示数据填充界面）
  '/api/servers',
  '/api/state',
  '/api/status',
  '/api/world',
  '/api/players',
  '/api/player',
  '/api/server/rules',
  '/api/server/proc',
  '/api/groups',
  '/api/group',
  '/api/library',
  '/api/world/instances',
  '/api/store/installed',
  '/api/autobackup',
  '/api/autorestart',
  '/api/vanilla/status',
  '/api/vanilla/worlds',
  '/api/password/state',
  '/api/stats/online',
  '/api/panel-plugins',
  '/api/panel-plugins/example',
  '/api/store/unpack/progress',
  '/api/store/translate/stats',
  '/api/ai/models',
  '/api/ai/autobest',
  '/api/ai/probe-all/status'
]);

/* 参观模式演示数据：真实接口收口后，界面靠这套假数据把各页走一遍，不碰真服务器。 */
function guestDemo(pathname, url) {
  const demoServer = { id: 'demo-1', name: '示例服务器（演示）', type: 'tshock', dir: '', host: '127.0.0.1', port: 7777, restPort: 7878, running: true, machine: '', remote: false, canRemoteControl: false, active: true, libraryId: '', version: '', sharedDir: false, worldsDir: '' };
  switch (pathname) {
    case '/api/servers': return { ok: true, data: { servers: [demoServer], active: 'demo-1' } };
    case '/api/servers/overview': return { ok: true, data: { servers: [{ id: 'demo-1', name: demoServer.name, type: 'tshock', machine: '', active: true, canRemoteControl: false, controlNote: '', state: 'running', world: '示例世界', playercount: demo.status().data.playercount, maxplayers: 16, players: demo.status().data.players.map((x) => ({ nickname: x.nickname, username: x.username, group: x.group })), accounts: demo.users().data.users.map((u) => ({ name: u.name, group: u.group })) }], active: 'demo-1' } };
    case '/api/state': return { ok: true, mode: 'demo', conn: { connected: true, error: '', checkedAt: Date.now(), latency: null }, status: demo.status().data, world: demo.world().data, files: { worlds: { dir: '', exists: true, count: 1, latest: { name: '示例世界.wld' } }, players: { dir: '', exists: true, count: 0, latest: null } }, backups: [] };
    case '/api/status': return { ok: true, data: demo.status().data };
    case '/api/world': return { ok: true, data: demo.world().data };
    case '/api/players': return demo.players();
    case '/api/player': return demo.player(url.searchParams.get('name') || '服主');
    case '/api/server/rules': return { ok: true, data: { rules: demo.status().data.rules } };
    case '/api/server/proc': return { ok: true, mode: 'demo', data: { running: true, pid: 0, dir: '', worldsDir: '', world: '示例世界', worldList: [{ name: '示例世界', file: '示例世界.wld' }], instanceId: 'demo-1', instanceName: demoServer.name, maxPlayers: 16, hasServerPassword: false } };
    case '/api/groups': return demo.groups();
    case '/api/group': return demo.group(url.searchParams.get('name') || 'default');
    case '/api/users': return demo.users();
    case '/api/bans': return demo.bans();
    case '/api/characters': return { ok: true, characters: [], note: '演示模式' };
    case '/api/library': return { ok: true, data: { items: [{ id: 'demo-lib', kind: 'tshock', name: 'TShock 示例', displayName: '示例世界', dir: '', version: '6.2.2', running: true, exists: true, refs: [{ id: 'demo-1', name: demoServer.name, port: 7777, worldName: '示例世界' }], refCount: 1, refNames: [demoServer.name], sizeBytes: 0, detectedBy: 'demo', createdAt: Date.now() }], roots: [] } };
    case '/api/world/instances': return { ok: true, data: { active: 'demo-1', items: [{ id: 'demo-1', name: demoServer.name, type: 'tshock', port: 7777, running: true, isActive: true, worldsDir: '', worlds: [{ name: '示例世界', file: '示例世界.wld' }] }] } };
    case '/api/files': return { ok: true, dir: '', exists: true, files: url.searchParams.get('kind') === 'players' ? [] : [{ name: '示例世界.wld', size: 0, mtime: Date.now() }] };
    case '/api/backups': return { ok: true, backups: [], root: '' };
    case '/api/store/installed': return { ok: true, exists: false, dir: '', plugins: [] };
    case '/api/autobackup': return { ok: true, settings: { enabled: true, everyHours: 6, keep: 12 }, lastRun: 0, nextAt: 0, total: 0, count: 0, recent: [] };
    case '/api/autorestart': return { ok: true, settings: { enabled: true, everyHours: 6, idleOnly: true }, lastRestart: 0, lastRestartMode: '', nextAt: 0, count: 0, lastSkip: '', lastSkipAt: 0 };
    case '/api/vanilla/status': return { ok: true, data: { running: false, port: 7778, portOpen: false, exe: '', dirExists: false, address: '', players: [], playercount: 0 } };
    case '/api/vanilla/worlds': return { ok: true, dir: '', current: '', worlds: [] };
    case '/api/stats/online': return { ok: true, data: { points: [] } };
    case '/api/panel-plugins': return { ok: true, data: { apiVersion: 1, dir: '', list: [] } };
    default: return null;
  }
}

/* ---- 连接管理 ---- */
route('POST', '/api/connect', async (req, res) => {
  const body = await readBody(req);
  if (body.host) config.tshock.host = String(body.host).trim();
  if (body.restPort) config.tshock.restPort = Number(body.restPort) || 7878;
  if (body.token !== undefined) config.tshock.token = String(body.token).trim();
  if (body.mode) config.tshock.mode = body.mode === 'demo' ? 'demo' : 'auto';
  saveConfig();
  const test = config.tshock.mode === 'demo' ? { ok: true, data: { response: '演示模式' } } : await client.call('/tokentest').catch(() => ({ ok: false }));
  audit(req, 'connect', { host: config.tshock.host, restPort: config.tshock.restPort, mode: config.tshock.mode }, test.ok ? 'ok' : test.error);
  sendJson(res, 200, { ok: true, tested: !!test.ok, message: test.ok ? '连接正常' : test.error || '连接失败', mode: currentMode() });
});

route('POST', '/api/token', async (req, res) => {
  const body = await readBody(req);
  if (!body.username || !body.password) return sendJson(res, 400, { ok: false, error: '请填写 TShock 管理员账号和密码' });
  const result = await client.call('/v2/token/create', { username: body.username, password: body.password });
  const token = result.data && result.data.token;
  if (!result.ok || !token) {
    audit(req, 'token.create', { username: body.username }, 'fail');
    return sendJson(res, 401, { ok: false, error: result.error || '账号或密码不对，或者该账号没有登录权限' });
  }
  config.tshock.token = token;
  config.tshock.mode = 'auto';
  saveConfig();
  audit(req, 'token.create', { username: body.username }, 'ok');
  sendJson(res, 200, { ok: true, token, message: '已获取令牌并保存' });
});

route('GET', '/api/state', async (req, res) => {
  const mode = currentMode();
  let status = null;
  let world = null;
  if (activeIsVanilla()) {
    status = vanillaPlayerStatus();
    conn.connected = !!status.running;
    conn.error = status.running ? '' : '原版服未运行';
  } else if (mode === 'demo') {
    status = demo.status().data;
    world = demo.world().data;
    conn.connected = true;
    conn.error = '';
  } else if (config.tshock.token || (config.tshock.user && config.tshock.secret)) {
    // 令牌可能在服务器重启后失效了，先试着自动续一张
    const [s0, w0] = config.tshock.token
      ? await Promise.all([callTs('/v2/server/status', { players: true, rules: false }), callTs('/world/read')])
      : [{ ok: false }, { ok: false }];
    let s = s0;
    let w = w0;
    if (!s0.ok && (await autoRefreshToken())) {
      [s, w] = await Promise.all([callTs('/v2/server/status', { players: true, rules: false }), callTs('/world/read')]);
    }
    status = s.ok ? s.data : null;
    world = w.ok ? w.data : null;
    if (!s.ok) conn.connected = false;
    if (!s.ok) conn.error = s.error;
  } else {
    conn.connected = false;
    conn.error = '还没接入真服：先启动 TShock 服务器，再到「设置」里用账号换令牌';
  }

  const worlds = store.listFiles(config.paths.worlds, store.WORLD_EXT);
  const players = store.listFiles(config.paths.players, store.PLAYER_EXT);

  sendJson(res, 200, {
    ok: true,
    mode,
    conn: { connected: conn.connected, error: conn.error, checkedAt: conn.checkedAt, latency: conn.latency },
    status,
    world,
    files: {
      worlds: { dir: config.paths.worlds, exists: worlds.exists, count: worlds.files.length, latest: worlds.files[0] || null },
      players: { dir: config.paths.players, exists: players.exists, count: players.files.length, latest: players.files[0] || null }
    },
    backups: store.listBackups(config.paths.backups).slice(0, 8)
  });
});

route('GET', '/api/status', async (req, res) => {
  const r = await callTs('/v2/server/status', { players: true, rules: true });
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data, ms: r.ms } : { ok: false, error: r.error });
});

route('GET', '/api/world', async (req, res) => {
  const r = await callTs('/world/read');
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});


/* ---- 物品图标代理 ----
 * 背包格子以前根本没渲染图片。图源 terraria.wiki.gg 直连会 403（防盗链），
 * 带浏览器 UA + Referer 由服务端取图并落盘缓存，前端只请求同源 /api/item-icon。
 */
const ITEM_ICON_DIR = path.join(DATA_DIR, 'item-icons');
function fetchItemIcon(file) {
  return new Promise((resolve) => {
    const go = (u, hops) => {
      if (hops > 4) return resolve(null);
      const req = require('https').get(u, {
        timeout: 15000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
          Referer: 'https://terraria.wiki.gg/wiki/' + file.replace(/\.png$/i, ''),
          Accept: 'image/png,image/*',
        },
      }, (r) => {
        if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
          r.resume();
          return go(new URL(r.headers.location, u).toString(), hops + 1);
        }
        if (r.statusCode !== 200 || !/^image\//i.test(r.headers['content-type'] || '')) {
          r.resume();
          return resolve(null);
        }
        const chunks = [];
        let size = 0;
        r.on('data', (d) => { size += d.length; if (size > 2 * 1024 * 1024) req.destroy(); else chunks.push(d); });
        r.on('end', () => resolve(size && size <= 2 * 1024 * 1024 ? Buffer.concat(chunks) : null));
        r.on('error', () => resolve(null));
      });
      req.on('error', () => resolve(null));
      req.on('timeout', () => { req.destroy(); resolve(null); });
    };
    go('https://terraria.wiki.gg/images/' + encodeURIComponent(file), 0);
  });
}
route('GET', '/api/item-icon', async (req, res, url) => {
  const name = String(url.searchParams.get('name') || '').trim().slice(0, 80);
  // 只允许物品名常见字符，防路径穿越/SSRF 拼 URL
  if (!name || !/^[A-Za-z0-9][A-Za-z0-9 '\-\.()&]*$/.test(name)) {
    res.writeHead(404); return res.end();
  }
  const ICON_ALIAS = { 'Fallen Star': 'Star.png' };
  const file = ICON_ALIAS[name] || name.replace(/\s+/g, '_') + '.png';
  const key = crypto.createHash('sha1').update(file).digest('hex');
  const cacheFile = path.join(ITEM_ICON_DIR, key + '.png');
  const missFile = path.join(ITEM_ICON_DIR, key + '.miss');
  const serve = (buf) => {
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=604800', 'Content-Length': buf.length });
    res.end(buf);
  };
  try {
    if (fs.existsSync(cacheFile)) return serve(fs.readFileSync(cacheFile));
    if (fs.existsSync(missFile) && Date.now() - fs.statSync(missFile).mtimeMs < 86400000) {
      res.writeHead(404); return res.end();
    }
  } catch { /* 缓存读失败就重新取 */ }
  const buf = await fetchItemIcon(file);
  try {
    fs.mkdirSync(ITEM_ICON_DIR, { recursive: true });
    if (buf) fs.writeFileSync(cacheFile, buf);
    else fs.writeFileSync(missFile, '');
  } catch { /* 写缓存失败不影响出图 */ }
  if (!buf) { res.writeHead(404); return res.end(); }
  serve(buf);
});

route('GET', '/api/players', async (req, res) => {
  if (activeIsVanilla()) { const st=vanillaPlayerStatus(); return sendJson(res,200,{ok:true,data:{players:st.players,playercount:st.playercount,vanilla:true,running:st.running}}); }
  const r = await callTs('/v2/players/list');
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('GET', '/api/player', async (req, res, url) => {
  const name = url.searchParams.get('name');
  if (!name) return sendJson(res, 400, { ok: false, error: '缺少玩家名' });
  let r = await callTs('/v3/players/read', { player: name });
  if (!r.ok) {
    const fallback = await callTs('/v2/players/read', { player: name });
    if (fallback.ok) r = fallback;
  }
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('POST', '/api/cmd', async (req, res) => {
  const body = await readBody(req);
  const cmd = String(body.cmd || '').trim();
  if (!cmd) return sendJson(res, 400, { ok: false, error: '命令不能为空' });
  const r = await callTs('/v3/server/rawcmd', { cmd });
  audit(req, 'console.cmd', { cmd }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('POST', '/api/broadcast', async (req, res) => {
  const body = await readBody(req);
  const msg = String(body.msg || '').trim();
  if (!msg) return sendJson(res, 400, { ok: false, error: '广播内容不能为空' });
  const r = currentMode() === 'demo' ? demo.broadcast({ msg }) : await callTs('/v2/server/broadcast', { msg });
  audit(req, 'server.broadcast', { msg }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('POST', '/api/server/reload', async (req, res) => {
  const r = await callTs('/v3/server/reload');
  audit(req, 'server.reload', null, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('GET', '/api/server/rules', async (req, res) => {
  const r = await callTs('/v3/server/rules');
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

/* ---- 真服务器进程（本机 TShock.Server.exe） ---- */

route('GET', '/api/server/proc', async (req, res) => {
  const dir = config.tshock.dir || '';
  const act = activeServerOf(config);
  const worldsDir = instanceWorldsDir(act) || config.paths.worlds || (dir ? path.join(dir, 'Worlds') : '');
  const st = await proc.status(dir, {
    host: config.tshock.host || '127.0.0.1',
    restPort: Number(config.tshock.restPort || 7878),
    serverPort: Number(config.tshock.serverPort || 7777),
    worldsDir,
  });
  st.instanceId = act ? act.id : '';
  st.instanceName = act ? act.name || act.id : '';
  st.maxPlayers = Number((act && act.maxPlayers) || 16);
  st.hasServerPassword = !!String((act && act.serverPassword) || '');
  sendJson(res, 200, { ok: true, data: st, mode: currentMode() });
});

route('GET', '/api/server/proc/files', async (req, res) => {
  const act = activeServerOf(config);
  const dir = config.tshock.dir || '';
  const worldsDir = instanceWorldsDir(act) || config.paths.worlds || (dir ? path.join(dir, 'Worlds') : '');
  const list = worldsDir ? store.listFiles(worldsDir, store.WORLD_EXT) : { exists: false, files: [] };
  sendJson(res, 200, { ok: true, data: { worldsDir, worlds: list.files } });
});

/** 启动前把 TShock 的 REST 端口对齐到当前实例配置（共用一份服务端目录时端口按当前实例生效） */
function syncTshockRestPort(dir, port) {
  try {
    const p = path.join(dir, 'tshock', 'config.json');
    if (!fs.existsSync(p)) return;
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    const cfg = j.Settings || j;
    const want = Number(port || 7878);
    if (cfg.RestApiEnabled === true && Number(cfg.RestApiPort) === want) return;
    fs.copyFileSync(p, p + '.bak-panel');
    cfg.RestApiEnabled = true;
    cfg.RestApiPort = want;
    fs.writeFileSync(p, JSON.stringify(j, null, 2), 'utf8');
  } catch { /* 配置改不动不影响起服，面板会提示连不上 REST */ }
}

/** 执行一个系统命令（不抛异常），给防火墙自动放行/关闭用 */
function runSystemCmd(file, args, timeout = 8000) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        out: String(stdout || '').trim(),
        err: String(stderr || '').trim() || (err ? err.message : ''),
      });
    });
  });
}

const FW_COMMENT = 'tshock-panel auto';

/**
 * 受限防火墙助手：面板不用 root 跑，只给它一条路改 ufw。
 * root 时直跑 ufw；非 root 且装了助手（scripts/tshock-panel-fw 装到
 * /usr/local/sbin 并配免密 sudo）时，经 `sudo -n <助手> <子命令>` 操作，
 * 助手只认 status / status-numbered / version / allow <端口> / delete-number <编号>，
 * 且删除只允许删带 FW_COMMENT 注释的规则。没装助手保持原行为（多半会因没权限失败）。
 * 路径可用环境变量 TSHOCK_PANEL_FW_HELPER 覆盖。
 */
const FW_HELPER_PATH = process.env.TSHOCK_PANEL_FW_HELPER || '/usr/local/sbin/tshock-panel-fw';

function fwHelperPath() {
  if (process.platform !== 'linux') return '';
  try {
    fs.accessSync(FW_HELPER_PATH, fs.constants.X_OK);
    return FW_HELPER_PATH;
  } catch {
    return '';
  }
}

function isRootUser() {
  return typeof process.getuid === 'function' && process.getuid() === 0;
}

/** 统一的 ufw 入口：把面板用到的 ufw 调用翻译成助手子命令，其余一律拒绝 */
function runUfw(args, timeout = 8000) {
  const helper = isRootUser() ? '' : fwHelperPath();
  if (!helper) return runSystemCmd('ufw', args, timeout);
  let sub = null;
  if (args.length === 2 && args[0] === 'show' && args[1] === 'added') sub = ['list'];
  else if (args.length === 1 && args[0] === 'status') sub = ['status'];
  else if (args.length === 1 && args[0] === '--version') sub = ['version'];
  else if (args[0] === 'allow') {
    const m = /^(\d+)\/tcp$/.exec(String(args[1] || ''));
    if (m) sub = ['allow', m[1]];
  } else if (args[0] === 'delete' && args[1] === 'allow') {
    const m = /^(\d+)\/tcp$/.exec(String(args[2] || ''));
    if (m) sub = ['delete-port', m[1]];
  }
  if (!sub) return Promise.resolve({ ok: false, out: '', err: '受限助手不支持这个 ufw 操作' });
  return runSystemCmd('sudo', ['-n', helper].concat(sub), timeout);
}

/** ufw 现状：哪些端口放行了、哪些规则是面板自己加的（按注释认，别误删用户手动加的） */
async function ufwSnapshot() {
  const r = await runUfw(['show', 'added'], 6000);
  if (!r.ok) return null;
  const allowed = new Set();
  const auto = new Set();
  for (const line of String(r.out || '').split(/\r?\n/)) {
    // ufw show added 形如：ufw allow 7777/tcp comment 'tshock-panel auto'
    // （ufw 未启用时 status 不列规则，只有 show added 看得到已加的规则）
    const m = line.match(/allow\s+(\d+)\/(?:tcp|udp)\b/i) ||
      line.match(/^\[\s*\d+\]\s+(\d+)(?:\/(?:tcp|udp))?\s*(?:\(v6\))?\s+ALLOW\b/i);
    if (!m) continue;
    const port = Number(m[1]);
    allowed.add(port);
    if (line.includes(FW_COMMENT)) auto.add(port);
  }
  return { allowed, auto };
}

/** 按编号删 ufw 规则：编号必须从大到小删，不然删掉一条后面的编号就错位了 */
async function deleteUfwPort(port) {
  const r = await runUfw(['delete', 'allow', port + '/tcp'], 8000);
  return r.ok;
}

/** 自动放行三档，由使用者在设置页先选，没选过默认不自动放行：
 *  none = 不自动放行；selected = 只放行 autoFirewallPorts 名单里的；
 *  all = 放行全部游戏端口。旧配置只有名单没模式时按 selected 理解。 */
function autoFirewallPorts() {
  const list = Array.isArray(config.autoFirewallPorts) ? config.autoFirewallPorts : [];
  return [...new Set(list.map(Number).filter((p) => Number.isInteger(p) && p >= 1 && p <= 65535))].sort((a, b) => a - b);
}
function autoFirewallMode() {
  const m = String(config.autoFirewallMode || '');
  if (m === 'none' || m === 'selected' || m === 'all') return m;
  return autoFirewallPorts().length ? 'selected' : 'none';
}
function autoFirewallAllowed(port) {
  const mode = autoFirewallMode();
  if (mode === 'all') return true;
  if (mode === 'selected') return autoFirewallPorts().includes(Number(port));
  return false;
}
/** 候选端口：各实例游戏端口去重，带实例名，给设置页勾选列表用 */
function autoFirewallCandidates() {
  const byPort = new Map();
  for (const s of config.servers || []) {
    const p = serverPortOf(s);
    if (!p) continue;
    const names = byPort.get(p) || [];
    if (s.name && !names.includes(s.name)) names.push(s.name);
    byPort.set(p, names);
  }
  return [...byPort.entries()].sort((a, b) => a[0] - b[0]).map(([port, names]) => ({ port, names }));
}

/** 开服自动放行游戏端口 / 关服自动收回。只在面板本机有权限改防火墙时生效 */
async function autoFirewallPort(port, open) {
  const p = Number(port || 0);
  if (!p) return { ok: false, changed: false, note: '没有游戏端口' };
  // 开服放行先看使用者选的档位；关服收回不受档位限制，只删面板自己加的规则
  if (open && !autoFirewallAllowed(p)) {
    return { ok: true, changed: false, note: '端口 ' + p + ' 不在自动放行选择里，跳过（设置页「自动放行端口」里选）' };
  }
  if (IS_WIN) {
    if (open) {
      try {
        const r = await online.openPorts([p]);
        return { ok: !!r.ok, changed: !!r.ok, note: (r && r.note) || '' };
      } catch (err) {
        return { ok: false, changed: false, note: err.message };
      }
    }
    const r = await runSystemCmd('netsh', ['advfirewall', 'firewall', 'delete', 'rule', 'name=TerrariaServerConsole-' + p], 6000);
    return { ok: r.ok, changed: r.ok, note: r.ok ? 'Windows 防火墙规则已移除' : '没有找到对应规则' };
  }
  if (process.platform !== 'linux') return { ok: false, changed: false, note: '当前系统不支持自动改防火墙' };

  const ufwVer = await runUfw(['--version'], 3000);
  if (ufwVer.ok) {
    const box = await ufwSnapshot();
    if (open) {
      if (box && box.allowed.has(p)) return { ok: true, changed: false, note: 'ufw 里已经放行 ' + p + '/tcp，不重复加' };
      const r = await runUfw(['allow', p + '/tcp', 'comment', FW_COMMENT], 8000);
      return { ok: r.ok, changed: r.ok, note: r.ok ? 'ufw 已放行 ' + p + '/tcp' : (r.err || 'ufw 放行失败').slice(0, 160) };
    }
    if (!box) return { ok: false, changed: false, note: '读不到 ufw 规则（没权限？）' };
    if (!box.allowed.has(p)) return { ok: true, changed: false, note: '端口 ' + p + ' 本来就没放行' };
    if (!box.auto.has(p)) return { ok: true, changed: false, note: '端口 ' + p + ' 的规则不是面板加的，保留不动' };
    const ok = await deleteUfwPort(p);
    return { ok, changed: ok, note: ok ? 'ufw 已收回 ' + p + '/tcp' : 'ufw 收回 ' + p + '/tcp 失败' };
  }

  const fwd = await runSystemCmd('firewall-cmd', ['--state'], 3000);
  if (fwd.ok) {
    if (open) {
      const r = await runSystemCmd('firewall-cmd', ['--permanent', '--add-port=' + p + '/tcp'], 8000);
      if (r.ok) await runSystemCmd('firewall-cmd', ['--reload'], 8000);
      return { ok: r.ok, changed: r.ok, note: r.ok ? 'firewalld 已放行 ' + p + '/tcp' : 'firewalld 放行失败' };
    }
    const r = await runSystemCmd('firewall-cmd', ['--permanent', '--remove-port=' + p + '/tcp'], 8000);
    if (r.ok) await runSystemCmd('firewall-cmd', ['--reload'], 8000);
    return { ok: r.ok, changed: r.ok, note: r.ok ? 'firewalld 已关闭 ' + p + '/tcp' : 'firewalld 关闭失败' };
  }
  return { ok: false, changed: false, note: '没找到 ufw / firewalld' };
}

/** 端口对账：跑着的本机实例必须放行，停了的把面板加过的规则收回。
 *  为什么需要这一层：服务器可能是 systemd / 计划任务拉起来的（不是面板自己 spawn 的），
 *  那种情况下面板的「开服钩子」根本不会触发，端口就一直没放行（1.2.6 的 7779 就是这么丢的）。 */
let fwReconciling = false;
async function firewallReconcile(reason) {
  if (IS_WIN || process.platform !== 'linux') return { ok: false, skipped: true, note: '只有 Linux 需要这么管' };
  if (fwReconciling) return { ok: false, skipped: true, note: '上一轮还没跑完' };
  fwReconciling = true;
  try {
    const ufwVer = await runUfw(['--version'], 3000);
    if (!ufwVer.ok) return { ok: false, skipped: true, note: '没装 ufw' };
    const box = await ufwSnapshot();
    if (!box) return { ok: false, note: '读不到 ufw 规则（没权限？）' };
    const wanted = new Set();
    for (const s of config.servers || []) {
      const host = String(s.host || '127.0.0.1');
      if (!['127.0.0.1', 'localhost', '::1'].includes(host)) continue;
      let running = false;
      try { running = await serverRunningNow(s); } catch { running = false; }
      if (!running) continue;
      const p = serverPortOf(s);
      if (p && autoFirewallAllowed(p)) wanted.add(p);
    }
    const changed = [];
    for (const p of wanted) {
      if (box.allowed.has(p)) continue;
      const r = await runUfw(['allow', p + '/tcp', 'comment', FW_COMMENT], 8000);
      if (r.ok) changed.push('放行 ' + p);
    }
    for (const p of box.auto) {
      // 取消选择 / 切到不自动放行后，面板自己加的规则要收回；手动规则不在 auto 里，不动
      if (wanted.has(p)) continue;
      if (await deleteUfwPort(p)) changed.push('收回 ' + p);
    }
    if (changed.length) logLine(`[防火墙] ${reason || '对账'}：${changed.join('，')}`);
    return { ok: true, wanted: [...wanted], changed };
  } finally {
    fwReconciling = false;
  }
}

/* 面板起来先对一次表，之后每 2 分钟看一次 */
setTimeout(() => { firewallReconcile('启动自检').catch(() => {}); }, 6000);
const FW_TIMER = setInterval(() => { firewallReconcile('定时对账').catch(() => {}); }, 2 * 60 * 1000);
if (FW_TIMER.unref) FW_TIMER.unref();

/* ---------------------------- 定时自动重启 ---------------------------- */
const AUTORESTART_STATE = path.join(DATA_DIR, 'autorestart.json');
function readArState() {
  try { return JSON.parse(fs.readFileSync(AUTORESTART_STATE, 'utf8')) || {}; } catch { return {}; }
}
function writeArState(s) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(AUTORESTART_STATE, JSON.stringify(s, null, 2), 'utf8');
  } catch { /* 写不进去就下次再说 */ }
}
const waitMs = (ms) => new Promise((done) => setTimeout(done, ms));

/** REST 问一下在线人数和当前世界；拿不到就返回 null（宁可不重启，也别把人踢下线） */
async function instanceRuntime(s) {
  if (!s || s.type === 'vanilla') return null;
  const token = s.remote ? (s.token || '') : (s.token || config.tshock.token || '');
  if (!token) return null;
  try {
    const rc = new TShockClient({ host: s.host || '127.0.0.1', restPort: Number(s.restPort || 7878), token, timeoutMs: 3000 });
    const r = await rc.call('/v2/server/status');
    if (!r || !r.ok) return null;
    return { players: Number((r.data && r.data.playercount) || 0), world: String((r.data && r.data.world) || '') };
  } catch {
    return null;
  }
}

/** 实例进程若在 systemd unit 的 cgroup 里，返回 unit 名（面板自己 spawn 的不在 system.slice 下） */
async function systemdUnitOfInstance(s) {
  if (process.platform !== 'linux') return '';
  let procs = [];
  try { procs = await instanceProcs(s); } catch { return ''; }
  for (const pr of procs) {
    try {
      const cg = fs.readFileSync('/proc/' + pr.pid + '/cgroup', 'utf8');
      const m = cg.match(/system\.slice\/([\w@.\-]+\.service)/);
      if (m) return m[1];
    } catch { /* 进程刚退出，试下一个 */ }
  }
  return '';
}

/**
 * 重启当前选中的这台服务器。
 * 流程：确认在跑 → 看在线人数（idleOnly 时有人在就跳过）→ REST /exit 优雅存档退出
 * → 等它回来（systemd 托管的会自己重启；不是的话面板重新拉起）→ 重新放行端口。
 */
async function restartOneInstance(s, force) {
  if (!s) return { ok: false, error: '面板里还没有服务器' };
  if (!(await serverRunningNow(s))) {
    const prev = readArState();
    // 到点了可服务器本来就没开：重新开始计时，别每 5 分钟刷一次；手动点的话只记一笔跳过
    const next = Object.assign({}, prev, { lastSkip: '服务器没在跑', lastSkipAt: Date.now() });
    if (!force) next.timerFrom = Date.now();
    writeArState(next);
    return { ok: false, skipped: true, note: '服务器没在跑，跳过这次' };
  }
  const rt = await instanceRuntime(s);
  const players = rt ? rt.players : null;
  if (!force && config.autoRestart.idleOnly && players !== 0) {
    const note = players === null ? '拿不到在线人数（令牌可能失效），先不动' : `还有 ${players} 人在线，等人走光再重启`;
    writeArState(Object.assign({}, readArState(), { lastSkip: note, lastSkipAt: Date.now() }));
    return { ok: false, skipped: true, note };
  }

  const port = serverPortOf(s);
  const name = s.name || s.id;
  const worldName = (rt && rt.world) || '';

  // 远程实例绝不能走本机重启流程：REST /exit 能把它停掉，面板却拉不回来
  // （2026-12-20 04:31 天顶被这样停了近 2 小时）。拉起通道（绑定机器+私钥+启动命令）
  // 没就绪的宁可跳过告警，绝不先停；就绪的走真远程重启：
  // 广播存档 → 停（停止命令或 REST /exit）→ 确认 REST 真断 → SSH 起 → 确认 REST 真恢复。
  if (s.remote) {
    if (!canRemoteControl(s)) {
      const note = `「${name}」是远程世界，拉起通道没就绪（去设置页「远程机器」绑定并配启动命令和私钥），自动重启跳过，不停它`;
      logLine(`[自动重启] 告警：${note}`);
      audit(null, 'autorestart.skip-no-channel', { id: s.id, name }, 'warn');
      return { ok: false, skipped: true, noChannel: true, note };
    }
    logLine(`[自动重启] ${force ? '手动触发' : '定时到点'}：${name}（远程，经 SSH 重启）`);
    if (s.token) {
      const c = new TShockClient({ host: s.host || '127.0.0.1', restPort: Number(s.restPort || 7878), token: s.token, timeoutMs: 4000 });
      await c.call('/v2/server/broadcast', { msg: '服务器定时重启，先存档了，马上回来' }).catch(() => null);
      await c.call('/v2/world/save').catch(() => null);
    }
    const stopR = await remoteStop(s);
    if (!stopR.ok) {
      logLine(`[自动重启] 远程停止 ${name} 失败：${stopR.error || ''}`);
      audit(null, 'autorestart.remote-stop-fail', { id: s.id, error: stopR.error || '' }, 'warn');
      return { ok: false, error: `远程停止「${name}」失败：${stopR.error || 'SSH 没通'}` };
    }
    for (let i = 0; i < 30; i++) { if (!(await instanceRuntime(s).catch(() => null))) break; await waitMs(2000); }
    let back = false;
    for (let attempt = 0; attempt < 2 && !back; attempt++) {
      const startR = await channelAction(s, 'start');
      if (!startR.ok) logLine(`[自动重启] 远程启动 ${name} 第 ${attempt + 1} 次失败：${startR.error || ''}`);
      for (let i = 0; i < 45; i++) {
        await waitMs(2000);
        const rt2 = await instanceRuntime(s).catch(() => null);
        if (rt2) { back = true; break; }
      }
    }
    if (!back) {
      const note = `「${name}」远程重启后 REST 一直没恢复，请人工检查它所在的机器`;
      logLine(`[自动重启] 告警：${note}`);
      audit(null, 'autorestart.remote-not-back', { id: s.id, name }, 'warn');
      return { ok: false, error: note };
    }
    logLine(`[自动重启] 完成：${name}（远程 SSH 重启，REST 已恢复）`);
    audit(null, 'autorestart.remote-ok', { id: s.id, name }, 'ok');
    return { ok: true, note: `「${name}」已远程重启`, viaRemote: true };
  }
  logLine(`[自动重启] ${force ? '手动触发' : '定时到点'}：${name}（端口 ${port}${players ? '，' + players + ' 人在线' : ''}）`);

  let worldBefore = worldName;
  if (!worldBefore) {
    try {
      const st = await proc.status(s.dir || config.tshock.dir || '', {
        host: s.host || '127.0.0.1',
        restPort: Number(s.restPort || 7878),
        serverPort: port,
        worldsDir: instanceWorldsDir(s),
      });
      worldBefore = String((st && st.world) || '');
    } catch { /* 拿不到就让它自己挑世界里唯一的那个 */ }
  }

  // systemd 托管的实例必须用 systemctl restart：/exit 是干净退出（code 0），
  // Restart=on-failure 不会把它拉回来；面板再 spawn 会抢对外端口且不带 -world，
  // 世界根本没加载（2026-12-19 实测主世界被这样弄停约 9 分钟）。
  const unit = await systemdUnitOfInstance(s).catch(() => '');
  let stopped = { ok: true };
  let back = false;
  if (unit) {
    logLine(`[自动重启] ${name} 由 systemd 单元 ${unit} 托管，用 systemctl restart`);
    const r = await runSystemCmd('systemctl', ['restart', unit], 180000);
    if (!r.ok) {
      logLine(`[自动重启] systemctl restart ${unit} 失败：${r.err}`);
      return { ok: false, error: 'systemctl restart ' + unit + ' 失败：' + r.err };
    }
    for (let i = 0; i < 90; i++) {
      await waitMs(1000);
      if (await serverRunningNow(s)) { back = true; break; }
    }
    if (!back) {
      logLine(`[自动重启] ${unit} 重启后 90 秒内还没就绪，不另行 spawn 抢端口`);
      audit(null, 'autorestart.local-not-back', { id: s.id, name, unit }, 'warn');
      return { ok: false, error: unit + ' 已重启但 90 秒内还没就绪，请看该单元日志' };
    }
  } else {
    stopped = await stopInstance(s, false).catch((err) => ({ ok: false, error: err.message }));
    // 等它回来：被外部守护拉起来的话就没必要面板再 spawn 一个
    for (let i = 0; i < 60; i++) {
      await waitMs(1000);
      if (await serverRunningNow(s)) { back = true; break; }
    }
  }
  let launched = null;
  if (!back) {
    const dir = s.dir || config.tshock.dir || '';
    const wdir = instanceWorldsDir(s) || path.join(dir, 'Worlds');
    try {
      launched = proc.launch(dir, {
        port,
        maxPlayers: Number(s.maxPlayers || 8),
        password: String(s.serverPassword || ''),
        worldPath: wdir,
        worldsDir: wdir,
        savedir: instanceSaveDir(s) || path.dirname(wdir),
        dataDir: instanceSaveDir(s) || path.dirname(wdir),
        world: worldBefore && !/\.wld$/i.test(worldBefore) ? worldBefore + ".wld" : worldBefore,
        name,
        debug: false,
      });
    } catch (err) {
      logLine(`[自动重启] 没起来：${err.message}（${stopped.error || ''}）`);
      audit(null, 'autorestart.local-fail', { id: s.id, name, error: err.message }, 'warn');
      return { ok: false, error: '停掉了但没能重新拉起来：' + err.message };
    }
  }
  await autoFirewallPort(port, true).catch(() => {});
  const prev = readArState();
  const now = Date.now();
  writeArState({
    lastRestart: now,
    lastRestartMode: force ? 'manual' : 'auto',
    timerFrom: now,
    count: Number(prev.count || 0) + 1,
    lastSkip: '',
    lastSkipAt: 0,
  });
  logLine(`[自动重启] 完成：${name}${launched ? '（PID ' + launched.pid + '）' : '（被 systemd 自己拉回来了）'}`);
  audit(null, 'autorestart.local-ok', { id: s.id, name, viaSystemd: !launched }, 'ok');
  return { ok: true, note: `「${name}」已重启`, pid: launched ? launched.pid : 0, viaSystemd: !launched };
}

/** 手动「现在重启一次」：只重启当前选中的那台 */
async function runAutoRestart(force) {
  return restartOneInstance(activeServerOf(config), force);
}

let arRunning = false;
/** 每 5 分钟看一次：逐台到点逐台重启，一次只动一台（错峰），下一台至少隔一个 tick。
 * 每台独立计时（data/autorestart.json 的 instances），首次启用按实例顺序每台错开 20 分钟。 */
async function autoRestartTick() {
  const c = config.autoRestart || {};
  if (!c.enabled || arRunning) return;
  const everyMs = Math.max(1, Number(c.everyHours || 6)) * 3600 * 1000;
  const st = readArState();
  if (!st.instances || typeof st.instances !== 'object') {
    const base = Number(st.timerFrom || st.lastRestart || Date.now());
    st.instances = {};
    (config.servers || []).forEach((sv, i) => {
      st.instances[sv.id] = { nextDue: base + everyMs + i * 20 * 60 * 1000 };
    });
    writeArState(st);
    return;
  }
  const now = Date.now();
  const due = (config.servers || [])
    .filter((sv) => sv.type !== 'vanilla')
    .map((sv) => ({ sv, rec: st.instances[sv.id] || (st.instances[sv.id] = { nextDue: now + everyMs }) }))
    .filter((x) => Number(x.rec.nextDue || 0) <= now)
    .sort((a, b) => Number(a.rec.nextDue) - Number(b.rec.nextDue));
  if (!due.length) { writeArState(st); return; }
  const { sv, rec } = due[0];
  arRunning = true;
  try {
    const r = await restartOneInstance(sv, false);
    const after = readArState();
    if (!after.instances) after.instances = st.instances;
    const rec2 = after.instances[sv.id] || (after.instances[sv.id] = {});
    if (r.ok) {
      rec2.lastRestart = Date.now();
      rec2.nextDue = Date.now() + everyMs;
      rec2.lastSkip = '';
      after.lastRestart = rec2.lastRestart;
      after.count = Number(after.count || 0) + 1;
    } else if (r.noChannel || (r.skipped && /没在跑/.test(r.note || ''))) {
      // 没通道/机器暂停没在跑：记一笔，下个周期再看，不刷屏、不停服
      rec2.lastSkip = r.note || r.error || '';
      rec2.lastSkipAt = Date.now();
      rec2.nextDue = Date.now() + everyMs;
    } else {
      // 有人在线/拿不到人数/失败：30 分钟后重试
      rec2.lastSkip = r.note || r.error || '';
      rec2.lastSkipAt = Date.now();
      rec2.nextDue = Date.now() + 30 * 60 * 1000;
    }
    writeArState(after);
  } finally {
    arRunning = false;
  }
}
setTimeout(() => { autoRestartTick().catch(() => {}); }, 60000);
const AR_TIMER = setInterval(() => { autoRestartTick().catch(() => {}); }, 5 * 60 * 1000);
if (AR_TIMER.unref) AR_TIMER.unref();

/** 关服时把当前实例的游戏端口从防火墙收回 */
async function closeActiveGamePort() {
  const act = activeServerOf(config) || {};
  const p = Number(act.type === 'vanilla' ? act.port || 7778 : act.serverPort || config.tshock.serverPort || 7777);
  const r = await autoFirewallPort(p, false).catch((err) => ({ ok: false, changed: false, note: err.message }));
  if (r && r.ok && r.changed) logLine(`[防火墙] 关服自动关闭端口 ${p}：${r.note}`);
  return r;
}

/* 面板拉起的服务器进程退出（正常退出 / 强杀 / 控制台敲 exit）都会触发，自动收回端口 */
proc.onExit((info) => {
  const p = Number((info && info.port) || 0);
  if (!p) return;
  autoFirewallPort(p, false)
    .then((r) => {
      if (r && r.ok && r.changed) logLine(`[防火墙] 服务器已退出，自动关闭端口 ${p}：${r.note}`);
    })
    .catch(() => {});
});

route('POST', '/api/server/proc/launch', async (req, res) => {
  const body = await readBody(req);
  const dir = body.dir || config.tshock.dir || '';
  const creating = !!body.createWorld;
  const act = activeServerOf(config);
  const worldsDir = instanceWorldsDir(act) || centralWorldsDir(config);
  const savedir = instanceSaveDir(act) || path.dirname(worldsDir);
  const st = await proc.status(dir, {
    host: config.tshock.host || '127.0.0.1',
    restPort: Number(config.tshock.restPort || 7878),
    serverPort: Number(config.tshock.serverPort || 7777),
    worldsDir,
  });
  if (st.running) {
    return sendJson(res, 409, {
      ok: false,
      error: `服务器已经在跑了，别再开一个（会抢 ${Number(config.tshock.serverPort || 7777)} 端口）。要换世界先点「停止」。`,
      code: 'RUNNING',
    });
  }
  try {
    const name = String(body.name || '').trim();
    try { ownerAccount.ensureOwnerAccount(dir, DATA_DIR, logLine, savedir); } catch {}
    syncTshockRestPort(savedir, config.tshock.restPort || 7878);
    const wantMax = body.maxPlayers !== undefined ? Number(body.maxPlayers) : Number((act && act.maxPlayers) || 16);
    const maxPlayers = Number.isInteger(wantMax) && wantMax >= 1 && wantMax <= 255 ? wantMax : 16;
    const serverPassword = body.password !== undefined ? String(body.password) : String((act && act.serverPassword) || '');
    const r = proc.launch(dir, {
      port: Number(config.tshock.serverPort || 7777),
      maxPlayers,
      password: serverPassword,
      worldPath: worldsDir,
      worldsDir,
      savedir,
      dataDir: savedir,
      createWorld: creating,
      world: String(body.world || '').trim(),
      size: Number(body.size || 2),
      diff: Number(body.diff || 1),
      evil: Number(body.evil || 2),
      name: name || 'Terraria',
      seed: body.seed ? String(body.seed) : '',
      seedType: body.seedType === undefined ? '1' : String(body.seedType),
      debug: !!body.debug,
    });
    config.tshock.dir = dir;
    saveConfig();
    // 开服自动放行游戏端口（关服时由退出回调 / stop 路由自动收回）
    const gamePort = Number(config.tshock.serverPort || 7777);
    const fw = await autoFirewallPort(gamePort, true);
    if (fw.ok) logLine(`[防火墙] 开服自动放行端口 ${gamePort}：${fw.note}`);
    else logLine(`[防火墙] 自动放行端口 ${gamePort} 失败：${fw.note}`);
    // 服务器起来后 7878 才可用，令牌又随进程重建，所以隔一会儿自动续几张试试
    [8000, 18000, 32000, 50000].forEach((ms) => {
      setTimeout(() => {
        autoRefreshToken().catch(() => {});
      }, ms);
    });
    audit(req, 'server.proc.launch', { dir, pid: r.pid, creating, fw: fw.ok }, fw.ok ? 'ok' : 'warn');
    const fwNote = fw.ok ? `；已自动放行端口 ${gamePort}/tcp` : `；端口自动放行失败（${fw.note}）`;
    sendJson(res, 200, {
      ok: true,
      data: Object.assign({ firewall: fw }, r),
      note: (creating
        ? `开始生成世界「${name || 'Terraria'}」（PID ${r.pid}）。面板会自动替你回答菜单，进度打在下面的服务器输出里。中小世界通常几十秒到两分钟。`
        : `已启动（PID ${r.pid}），服务器输出会实时打到下面的窗口。等它把世界载完、7878 起来，面板就能连了。`) + fwNote,
    });
  } catch (err) {
    audit(req, 'server.proc.launch', { dir, code: err.code || '' }, err.message);
    sendJson(res, err.code === 'ALREADY' ? 409 : 400, { ok: false, error: err.message, code: err.code || '' });
  }
});

route('POST', '/api/server/proc/input', async (req, res) => {
  const body = await readBody(req);
  const line = String(body.line == null ? '' : body.line);
  try {
    proc.sendInput(line);
    audit(req, 'server.proc.input', { line: line.slice(0, 120) }, 'ok');
    sendJson(res, 200, { ok: true });
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err.message, code: err.code || '' });
  }
});

route('GET', '/api/server/proc/log', async (req, res, url) => {
  const since = Number(url.searchParams.get('since') || 0);
  const d = proc.log(since);
  sendJson(res, 200, { ok: true, data: d });
});

route('POST', '/api/server/proc/window', async (req, res) => {
  const dir = config.tshock.dir || '';
  try {
    const r = proc.openWindow(dir, {
      port: Number(config.tshock.serverPort || 7777),
      maxPlayers: 8,
    });
    audit(req, 'server.proc.window', { dir }, 'ok');
    sendJson(res, 200, {
      ok: true,
      data: r,
      note: '已开一个黑窗口。第一次没有存档时它会问你用哪个世界：敲 n 回车新建，再选大小 / 难度 / 邪恶 / 名字，等它把世界存到 Worlds 里。这个窗口也能看服务器输出，只是面板这边抓不到。',
    });
  } catch (err) {
    audit(req, 'server.proc.window', { dir }, err.message);
    sendJson(res, 400, { ok: false, error: err.message });
  }
});

route('POST', '/api/server/proc/stop', async (req, res) => {
  const body = await readBody(req);
  const s = activeServerOf(config);
  if (!s) return sendJson(res, 404, { ok: false, error: '面板里没有服务器' });
  const r = await stopInstance(s, !!body.force);
  audit(req, 'server.proc.stop', { id: s.id, via: (r.data && r.data.via) || '', ok: !!r.ok }, r.ok ? 'ok' : 'warn');
  if (!r.ok) return sendJson(res, 500, r);
  sendJson(res, 200, { ok: true, data: r.data, note: r.note });
});

route('POST', '/api/world/save', async (req, res) => {
  const r = await callTs('/v2/world/save');
  audit(req, 'world.save', null, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('POST', '/api/world/butcher', async (req, res) => {
  const r = await callTs('/v2/world/butcher');
  audit(req, 'world.butcher', null, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('POST', '/api/world/meteor', async (req, res) => {
  const r = await callTs('/world/meteor');
  audit(req, 'world.meteor', null, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('POST', '/api/world/bloodmoon', async (req, res) => {
  const body = await readBody(req);
  const state = body.state ? 'true' : 'false';
  const r = await callTs(`/world/bloodmoon/${state}`);
  audit(req, 'world.bloodmoon', { state }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('POST', '/api/world/autosave', async (req, res) => {
  const body = await readBody(req);
  const state = body.enabled ? 'true' : 'false';
  const r = await callTs(`/v2/world/autosave/state/${state}`);
  audit(req, 'world.autosave', { enabled: !!body.enabled }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('POST', '/api/player/action', async (req, res) => {
  const body = await readBody(req);
  const map = {
    kick: '/v2/players/kick',
    ban: '/v2/players/ban',
    kill: '/v2/players/kill',
    mute: '/v2/players/mute',
    unmute: '/v2/players/unmute'
  };
  const endpoint = map[body.action];
  if (!endpoint) return sendJson(res, 400, { ok: false, error: '不支持的操作' });
  if (!body.player) return sendJson(res, 400, { ok: false, error: '缺少玩家名' });
  const r =
    currentMode() === 'demo'
      ? demo.playerAction(body)
      : await callTs(endpoint, { player: body.player, reason: body.reason || '' });
  audit(req, `player.${body.action}`, { player: body.player, reason: body.reason || '' }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

/* ---- 账号 ---- */
route('GET', '/api/users', async (req, res) => {
  if (activeIsVanilla()) return sendJson(res,200,{ok:true,data:{users:[],vanilla:true},note:'原版服没有账号系统'});
  const r = await callTs('/v2/users/list');
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('POST', '/api/users/create', async (req, res) => {
  const body = await readBody(req);
  const r =
    currentMode() === 'demo'
      ? demo.userCreate(body)
      : await callTs('/v2/users/create', { user: body.user, group: body.group || 'default', password: body.password });
  audit(req, 'user.create', { user: body.user, group: body.group }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('POST', '/api/users/update', async (req, res) => {
  const body = await readBody(req);
  const r =
    currentMode() === 'demo'
      ? demo.userUpdate(body)
      : await callTs('/v2/users/update', { user: body.user, type: body.type || 'name', password: body.password, group: body.group });
  audit(req, 'user.update', { user: body.user, group: body.group, password: body.password ? '***' : '' }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('POST', '/api/users/destroy', async (req, res) => {
  const body = await readBody(req);
  const r =
    currentMode() === 'demo'
      ? demo.userDestroy(body)
      : await callTs('/v2/users/destroy', { user: body.user, type: body.type || 'name' });
  audit(req, 'user.destroy', { user: body.user }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

/* ---- 权限组 ---- */
route('GET', '/api/groups', async (req, res) => {
  if (activeIsVanilla()) return sendJson(res,200,{ok:true,data:{groups:[],vanilla:true},note:'原版服没有权限组'});
  const r = await callTs('/v2/groups/list');
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('GET', '/api/group', async (req, res, url) => {
  const group = url.searchParams.get('name');
  if (!group) return sendJson(res, 400, { ok: false, error: '缺少组名' });
  const r = await callTs('/v2/groups/read', { group });
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('POST', '/api/group/update', async (req, res) => {
  const body = await readBody(req);
  const r =
    currentMode() === 'demo'
      ? demo.groupUpdate(body)
      : await callTs('/v2/groups/update', {
          group: body.group,
          parent: body.parent || '',
          chatcolor: body.chatcolor || '',
          permissions: body.permissions
        });
  audit(req, 'group.update', { group: body.group }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('POST', '/api/group/create', async (req, res) => {
  const body = await readBody(req);
  const r = await callTs('/v2/groups/create', {
    group: body.group,
    parent: body.parent || '',
    chatcolor: body.chatcolor || '',
    permissions: body.permissions || ''
  });
  audit(req, 'group.create', { group: body.group }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('POST', '/api/group/destroy', async (req, res) => {
  const body = await readBody(req);
  const r = await callTs('/v2/groups/destroy', { group: body.group });
  audit(req, 'group.destroy', { group: body.group }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

/* ---- 封禁 ---- */
route('GET', '/api/bans', async (req, res) => {
  if (activeIsVanilla()) return sendJson(res,200,{ok:true,data:{bans:[],vanilla:true},note:'原版服没有封禁系统'});
  const r = await callTs('/v2/bans/list');
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('POST', '/api/bans/create', async (req, res) => {
  const body = await readBody(req);
  if (!body.ip && !body.name) return sendJson(res, 400, { ok: false, error: 'IP 和名称至少填一个' });
  const r =
    currentMode() === 'demo'
      ? demo.banCreate(body)
      : await callTs('/bans/create', { ip: body.ip, name: body.name, reason: body.reason || '' });
  audit(req, 'ban.create', { ip: body.ip, name: body.name }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('POST', '/api/bans/destroy', async (req, res) => {
  const body = await readBody(req);
  const r =
    currentMode() === 'demo'
      ? demo.banDestroy(body)
      : await callTs('/v2/bans/destroy', { ban: body.ban, type: body.type || 'name', caseinsensitive: 'false' });
  audit(req, 'ban.destroy', { ban: body.ban, type: body.type }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});


/* ---- 人物存档（SSC，存在 tshock.sqlite 的 tsCharacter 表） ---- */
route('GET', '/api/characters', async (req, res) => {
  if (activeIsVanilla()) return sendJson(res,200,{ok:true,characters:[],note:'原版服没有 SSC 人物存档'});
  const act = activeServerOf(config);
  const candidates = [
    act && act.dir ? path.join(act.dir,'tshock','tshock.sqlite') : '',
    config.tshock.dir ? path.join(config.tshock.dir,'tshock','tshock.sqlite') : ''
  ].filter(Boolean);
  const dbPath = candidates.find(p=>{try{return fs.existsSync(p)}catch{return false}});
  if(!dbPath) return sendJson(res,200,{ok:true,characters:[],note:'没找到 tshock.sqlite'});
  try{
    const {DatabaseSync}=require('node:sqlite');
    const db=new DatabaseSync(dbPath,{readOnly:true});
    const rows=db.prepare(`SELECT u.Username name,u.Usergroup grp,u.LastAccessed last,c.Health health,c.MaxHealth maxHealth,c.Mana mana,c.MaxMana maxMana,c.Inventory inv,c.deathsPVE deathsPVE,c.deathsPVP deathsPVP FROM Users u LEFT JOIN tsCharacter c ON c.Account=u.ID ORDER BY u.ID`).all();
    db.close();
    const characters=rows.map(r=>({name:r.name,group:r.grp,lastAccessed:r.last,health:r.health??'-',maxHealth:r.maxHealth??'-',mana:r.mana??'-',maxMana:r.maxMana??'-',deathsPVE:r.deathsPVE??0,deathsPVP:r.deathsPVP??0,items:r.inv?String(r.inv).split('~').filter(x=>x&&!x.startsWith('0,')).length:0}));
    sendJson(res,200,{ok:true,characters});
  }catch(e){ sendJson(res,200,{ok:true,characters:[],note:'读取人物存档失败：'+e.message}); }
});

/* ---- 存档文件 ---- */
route('GET', '/api/files', async (req, res, url) => {
  const kind = url.searchParams.get('kind') === 'players' ? 'players' : 'worlds';
  const listed = store.listFiles(fileKindDir(kind), extOf(kind));
  sendJson(res, 200, { ok: true, kind, ...listed });
});

route('GET', '/api/files/download', async (req, res, url) => {
  const kind = url.searchParams.get('kind') === 'players' ? 'players' : 'worlds';
  const name = url.searchParams.get('name') || '';
  const dir = fileKindDir(kind);
  if (!dir) return sendJson(res, 400, { ok: false, error: '还没有配置存档目录' });
  try {
    const full = store.safeJoin(dir, name);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return sendJson(res, 404, { ok: false, error: '文件不存在' });
    const stat = fs.statSync(full);
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': stat.size,
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`
    });
    fs.createReadStream(full).pipe(res);
    audit(req, 'file.download', { kind, name }, 'ok');
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err.message });
  }
});

/* ---- 删除存档（世界 / 角色）：先进回收站，不硬删 ---- */
route('POST', '/api/files/delete', async (req, res) => {
  const body = await readBody(req);
  const kind = body.kind === 'players' ? 'players' : 'worlds';
  const name = String(body.name || '').trim();
  if (!name || /[\\/]/.test(name) || name.includes('..')) return sendJson(res, 400, { ok: false, error: '文件名不合法' });
  const dir = fileKindDir(kind);
  if (!dir) return sendJson(res, 400, { ok: false, error: '还没有配置存档目录' });
  let target = '';
  try {
    target = store.safeJoin(dir, name);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  if (!fs.existsSync(target)) return sendJson(res, 404, { ok: false, error: '文件不存在' });

  // 服务器正开着的时候，删它正加载的那个世界等于白删：关服时会重新写回来
  if (kind === 'worlds') {
    const st = await proc.status(config.tshock.dir || '', {
      host: config.tshock.host || '127.0.0.1',
      restPort: Number(config.tshock.restPort || 7878),
      serverPort: Number(config.tshock.serverPort || 7777),
      worldsDir: instanceWorldsDir(activeServerOf(config)) || config.paths.worlds || ''
    });
    if (st.running) {
      const cur = String(st.worldFile || '').split(/[\\/]/).pop();
      if (!cur) {
        return sendJson(res, 409, { ok: false, error: '服务器正开着，但认不出它加载的是哪个世界。先「停止服务器」再删，免得关服时又把这个存档写回来' });
      }
      if (cur.toLowerCase() === name.toLowerCase()) {
        return sendJson(res, 409, { ok: false, error: `服务器现在正用 ${cur} 跑，先停服再删（否则关服时会重新保存一份）` });
      }
    }
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const trashDir = path.join(__dirname, 'data', 'recycle', stamp);
  try {
    fs.mkdirSync(trashDir, { recursive: true });
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: `建回收站失败：${err.message}` });
  }
  // 世界会带 .bak / .bak2 / .bak-20261215 这些兄弟文件，一起挪走
  const wanted = [];
  try {
    for (const f of fs.readdirSync(dir)) {
      if (f === name) wanted.push(f);
      else if (f.toLowerCase().startsWith(name.toLowerCase() + '.bak')) wanted.push(f);
    }
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: `读目录失败：${err.message}` });
  }
  const moved = [];
  for (const f of wanted) {
    const src = path.join(dir, f);
    const dst = path.join(trashDir, f);
    try {
      fs.renameSync(src, dst);
      moved.push(f);
    } catch (err) {
      try {
        fs.copyFileSync(src, dst);
        fs.unlinkSync(src);
        moved.push(f);
      } catch (err2) {
        audit(req, 'file.delete', { kind, name, moved }, err2.message);
        return sendJson(res, 500, { ok: false, error: `${f} 挪不动：${err2.message}（已经挪走：${moved.join('、') || '无'}）`, moved, trash: trashDir });
      }
    }
  }
  audit(req, 'file.delete', { kind, name, moved }, 'ok');
  sendJson(res, 200, { ok: true, moved, trash: trashDir });
});

/* ---- 多实例世界分类：列出每个实例自己的世界、把世界移到当前实例 ---- */

function serverPortOf(s) {
  return s && s.type === 'vanilla' ? Number(s.port || 7778) : Number((s && s.serverPort) || 7777);
}
function normCmd(x) {
  return String(x || '').replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase();
}

/** 找出属于某一台实例的 TShock 进程：看 -savedirectory / -port 认人，别看对外端口（云上是 Dimensions 代理在听） */
async function instanceProcs(s) {
  if (!s || s.type === 'vanilla') return [];
  let all = [];
  try { all = await proc.listProcsDetailed(); } catch { return []; }
  if (!all.length) return [];
  const sd = normCmd(instanceSaveDir(s)).replace(/\/+$/, '');
  const port = Number(s.serverPort || 7777);
  const portRe = new RegExp('(^|\\s)-port\\s+"?' + port + '"?($|\\s)');
  const bySd = sd.length > 3 ? all.filter((p) => normCmd(p.cmdline).includes(sd)) : [];
  const pool = bySd.length ? bySd : all;
  const matched = pool.filter((p) => portRe.test(' ' + normCmd(p.cmdline)));
  if (matched.length) return matched;
  if (bySd.length) return bySd; // savedir 对上了但命令行里没写 -port
  const servers = config.servers || [];
  if (servers.length === 1) return all; // 只有一台的老配置，保守兜底
  return [];
}

async function serverRunningNow(s) {
  if (!s) return false;
  if (s.type === 'vanilla') {
    if (await probeServerPort(s.host || '127.0.0.1', serverPortOf(s))) return true;
    try { return !!(await vanilla.status({})).running; } catch { return false; }
  }
  // 远程实例：REST 是经 SSH 隧道转发的，本地隧道端口永远在听，后端死了也测不出来。
  // 必须真发一次 REST 状态请求，通了才算在跑（2026-12-20 天顶被误杀后误判恢复就是这个坑）。
  if (s.remote) return !!(await instanceRuntime(s).catch(() => null));
  // TShock：REST 端口在听，或者本机有匹配这台实例的 TShock.Server 进程，才算在跑。
  // 不能看对外游戏端口：云上 7777/7779 由 Dimensions 代理监听，TShock 关了它还在。
  if (await probeServerPort(s.host || '127.0.0.1', Number(s.restPort || 7878))) return true;
  try { return (await instanceProcs(s)).length > 0; } catch { return false; }
}

route('GET', '/api/world/instances', async (req, res) => {
  const activeId = config.activeServer || '';
  const list = config.servers || [];
  const items = await Promise.all(
    list.map(async (s) => {
      const worldsDir = instanceWorldsDir(s);
      let worlds = [];
      try {
        worlds = (store.listFiles(worldsDir, store.WORLD_EXT).files || []).map((f) => ({
          ...f,
          file: f.name,
          name: f.name.replace(/\.wld$/i, ''),
        }));
      } catch {}
      return {
        id: s.id,
        name: s.name || s.id,
        type: s.type === 'vanilla' ? 'vanilla' : 'tshock',
        port: serverPortOf(s),
        running: await serverRunningNow(s),
        isActive: s.id === activeId,
        worldsDir,
        worlds,
      };
    })
  );
  sendJson(res, 200, { ok: true, data: { active: activeId, items } });
});

route('POST', '/api/world/move', async (req, res) => {
  const body = await readBody(req);
  const list = config.servers || [];
  const from = list.find((x) => x.id === String(body.fromId || ''));
  const to = list.find((x) => x.id === String(body.toId || ''));
  if (!from || !to) return sendJson(res, 404, { ok: false, error: '找不到源实例或目标实例' });
  if (from.id === to.id) return sendJson(res, 400, { ok: false, error: '源实例和目标实例是同一台' });
  let name = String(body.name || '').trim();
  if (name && !/\.wld$/i.test(name)) name += '.wld';
  if (!/^[^\\/:*?"<>|]+\.wld$/i.test(name) || name.includes('..')) {
    return sendJson(res, 400, { ok: false, error: '世界文件名不合法' });
  }
  const srcDir = instanceWorldsDir(from);
  const dstDir = instanceWorldsDir(to);
  if (!srcDir || !dstDir) return sendJson(res, 400, { ok: false, error: '实例还没有世界目录' });
  if (path.resolve(srcDir) === path.resolve(dstDir)) {
    return sendJson(res, 409, { ok: false, error: '两台实例用的是同一个世界目录，不需要移动；先给它们分不同目录' });
  }
  if (!fs.existsSync(path.join(srcDir, name))) return sendJson(res, 404, { ok: false, error: '源实例里没有这个世界：' + name });
  if (await serverRunningNow(from)) {
    return sendJson(res, 409, { ok: false, error: `「${from.name || from.id}」正在运行，先停止它再移世界（运行中移走地图会写入冲突）` });
  }
  if (await serverRunningNow(to)) {
    return sendJson(res, 409, { ok: false, error: `「${to.name || to.id}」正在运行，先停止它再移世界（避免正在加载的地图被覆盖）` });
  }
  if (from.type === 'vanilla' || to.type === 'vanilla') {
    if (vanilla.alive()) return sendJson(res, 409, { ok: false, error: '原版服正在运行，先停止原版服再移世界' });
  }
  if (from.type === 'vanilla' && config.vanilla.dir === from.dir) {
    // 不拦，原版服停止后可以移出
  }
  let srcFiles = [];
  try {
    srcFiles = fs.readdirSync(srcDir).filter((f) => {
      const lf = f.toLowerCase(), ln = name.toLowerCase();
      return lf === ln || lf.startsWith(ln + '.bak');
    });
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: '读源世界目录失败：' + err.message });
  }
  let existingDst = [];
  try {
    existingDst = fs.readdirSync(dstDir).filter((f) => {
      const lf = f.toLowerCase(), ln = name.toLowerCase();
      return lf === ln || lf.startsWith(ln + '.bak');
    });
  } catch {}
  if (existingDst.length) {
    return sendJson(res, 409, { ok: false, error: `「${to.name || to.id}」里已经有同名世界 ${name}，先在那边改个名或删掉再移` });
  }
  try { fs.mkdirSync(dstDir, { recursive: true }); } catch (err) {
    return sendJson(res, 500, { ok: false, error: '建目标世界目录失败：' + err.message });
  }
  const mode = body.mode === 'copy' ? 'copy' : 'move';
  const done = [];
  for (const f of srcFiles) {
    const src = path.join(srcDir, f);
    const dst = path.join(dstDir, f);
    try {
      if (mode === 'copy') {
        fs.copyFileSync(src, dst);
      } else {
        try {
          fs.renameSync(src, dst);
        } catch (err) {
          // 跨分区/跨盘符：复制后删源
          fs.copyFileSync(src, dst);
          fs.unlinkSync(src);
        }
      }
      done.push(f);
    } catch (err) {
      audit(req, 'world.move', { fromId: from.id, toId: to.id, name, mode, done }, err.message);
      return sendJson(res, 500, { ok: false, error: `${f} ${mode === 'copy' ? '复制' : '移动'}失败：${err.message}（已处理：${done.join('、') || '无'}）`, data: { files: done } });
    }
  }
  audit(req, 'world.move', { fromId: from.id, toId: to.id, name, mode, files: done }, 'ok');
  sendJson(res, 200, {
    ok: true,
    data: { fromId: from.id, toId: to.id, name, mode, files: done },
    note: `${mode === 'copy' ? '复制' : '移入'}成功：${name} 现在归「${to.name || to.id}」使用（含 ${done.length} 个文件）`,
  });
});

/* ---- 备份 ---- */
route('GET', '/api/backups', async (req, res) => {
  sendJson(res, 200, { ok: true, backups: store.listBackups(config.paths.backups), root: config.paths.backups });
});

route('POST', '/api/backups/create', async (req, res) => {
  const body = await readBody(req);
  const kinds = Array.isArray(body.kinds) && body.kinds.length ? body.kinds : ['worlds', 'players'];
  if (!config.paths.worlds && !config.paths.players) return sendJson(res, 400, { ok: false, error: '先在世界/角色页设置存档目录' });
  const backup = store.createBackup({
    backupRoot: config.paths.backups,
    worldsDir: config.paths.worlds,
    playersDir: config.paths.players,
    kinds,
    label: body.label || 'manual'
  });
  audit(req, 'backup.create', { name: backup.name, count: backup.copied.length }, 'ok');
  sendJson(res, 200, { ok: true, backup: { name: backup.name, count: backup.copied.length } });
});

route('GET', '/api/backups/download', async (req, res, url) => {
  const name = url.searchParams.get('name') || '';
  try {
    const buf = store.zipBackup(config.paths.backups, name);
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Length': buf.length,
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name + '.zip')}`
    });
    res.end(buf);
    audit(req, 'backup.download', { name }, 'ok');
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err.message });
  }
});

route('POST', '/api/backups/restore', async (req, res) => {
  const body = await readBody(req);
  try {
    const result = store.restoreFile({
      backupRoot: config.paths.backups,
      backupName: body.backup,
      kind: body.kind === 'players' ? 'players' : 'worlds',
      fileName: body.name,
      worldsDir: config.paths.worlds,
      playersDir: config.paths.players
    });
    audit(req, 'backup.restore', { backup: body.backup, kind: body.kind, name: body.name }, 'ok');
    sendJson(res, 200, { ok: true, result });
  } catch (err) {
    audit(req, 'backup.restore', { backup: body.backup, kind: body.kind, name: body.name }, err.message);
    sendJson(res, 400, { ok: false, error: err.message });
  }
});

/* ---- 插件广场 ---- */
let storeEngineInstance = null;
function storeEngine() {
  if (!storeEngineInstance) storeEngineInstance = new Store({ dataDir: DATA_DIR, pluginsDir: config.paths.plugins || '' });
  storeEngineInstance.pluginsDir = config.paths.plugins || '';
  return storeEngineInstance;
}

route('GET', '/api/store', async (req, res, url) => {
  const source = url.searchParams.get('source') || 'cn';
  const q = url.searchParams.get('q') || '';
  const force = url.searchParams.get('force') === '1';
  const r = await storeEngine().list(source, { q, force });
  sendJson(res, r.ok ? 200 : 502, r);
});

route('GET', '/api/store/installed', async (req, res) => {
  sendJson(res, 200, { ok: true, ...storeEngine().installed() });
});

route('POST', '/api/store/toggle', async (req, res) => {
  const body = await readBody(req);
  const r = storeEngine().toggle(String(body.file || ''));
  audit(req, 'plugin.toggle', { file: body.file, enabled: r.enabled }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 400, r);
});

route('POST', '/api/store/download', async (req, res) => {
  const body = await readBody(req);
  if (!body.url) return sendJson(res, 400, { ok: false, error: '缺少下载地址' });
  let r;
  try {
    r = await storeEngine().download(String(body.url), String(body.name || ''));
  } catch (err) {
    r = { ok: false, error: '下载失败：' + err.message };
  }
  audit(req, 'plugin.download', { url: body.url, name: body.name || '' }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 400, r);
});

/* ---- 插件包解压安装（下载 zip → 列出 dll → 勾选装进 ServerPlugins） ---- */

/**
 * 插件包下载任务表。
 * 原来是「点一下 → 干等几十秒 → 才回结果」，中途既看不到进度也停不下来。
 * 现在改成一个后台任务：立刻返回 jobId，前端轮询 /progress 画进度条，/cancel 能真掐断连接。
 */
const dlJobs = new Map(); // id -> job
let dlSeq = 0;

function newDlJob(url, name) {
  const id = 'dl' + Date.now().toString(36) + (++dlSeq).toString(36);
  const ac = new AbortController();
  const job = {
    id,
    url,
    name: name || url.split('/').pop() || '插件包',
    status: 'running', // running | done | error | cancelled
    via: '',
    mirror: false,
    bytes: 0,
    total: 0,
    files: null,
    token: '',
    error: '',
    startedAt: Date.now(),
    endedAt: 0,
    ac
  };
  dlJobs.set(id, job);
  // 只留最近 20 条，别无限长
  if (dlJobs.size > 20) {
    for (const [k, v] of dlJobs) {
      if (dlJobs.size <= 20) break;
      if (v.status !== 'running') dlJobs.delete(k);
    }
  }
  return job;
}

function dlView(job) {
  const now = job.endedAt || Date.now();
  return {
    id: job.id,
    name: job.name,
    status: job.status,
    via: job.via,
    mirror: job.mirror,
    bytes: job.bytes,
    total: job.total,
    pct: job.total ? Math.min(100, Math.round((job.bytes / job.total) * 100)) : 0,
    files: job.status === 'done' && job.files ? job.files.length : 0,
    list: job.status === 'done' && job.files ? job.files : [],
    token: job.status === 'done' ? job.token : '',
    error: job.error,
    ms: now - job.startedAt
  };
}

async function runDlJob(job, signed) {
  try {
    const got = await storeEngine().fetchZipBuf(job.url, {
      signal: job.ac.signal,
      onProgress: (ev) => {
        job.via = ev.via || job.via;
        job.mirror = !!ev.mirror;
        if (typeof ev.bytes === 'number') job.bytes = ev.bytes;
        if (typeof ev.total === 'number' && ev.total > 0) job.total = ev.total;
      }
    });
    if (got.cancelled) {
      job.status = 'cancelled';
      job.endedAt = Date.now();
      audit(signed, 'plugin.unpack.cancel', { url: job.url }, 'cancelled');
      return;
    }
    if (!got.ok) {
      job.status = 'error';
      job.error = got.error || '下载失败';
      job.endedAt = Date.now();
      audit(signed, 'plugin.unpack', { url: job.url }, job.error);
      return;
    }
    job.via = got.via;
    job.bytes = got.buf.length;
    job.total = got.buf.length;
    const r = storeEngine().stageZip(got.buf, job.name);
    if (!r.ok) {
      job.status = 'error';
      job.error = r.error || '解压失败';
      job.endedAt = Date.now();
      audit(signed, 'plugin.unpack', { url: job.url }, job.error);
      return;
    }
    job.status = 'done';
    job.files = r.files;
    job.token = r.token;
    job.endedAt = Date.now();
    audit(signed, 'plugin.unpack', { url: job.url, files: r.files.length, via: got.via }, 'ok');
  } catch (err) {
    job.status = job.ac.signal.aborted ? 'cancelled' : 'error';
    job.error = job.ac.signal.aborted ? '已取消下载' : (err && err.message) || String(err);
    job.endedAt = Date.now();
  }
}

route('POST', '/api/store/unpack', async (req, res) => {
  const body = await readBody(req);
  const url = String(body.url || '').trim();
  if (!url) return sendJson(res, 400, { ok: false, error: '缺少下载地址' });
  // 同一时间只跑一个，避免双击开出两条下载把网速和暂存目录都搞乱
  for (const [, j] of dlJobs) {
    if (j.status === 'running') return sendJson(res, 409, { ok: false, error: '已经有一个插件包在下了，先等它完或点取消', running: j.id });
  }
  const job = newDlJob(url, String(body.name || ''));
  audit(req, 'plugin.unpack', { url, name: body.name || '', job: job.id }, 'start');
  runDlJob(job, req);
  sendJson(res, 200, { ok: true, job: dlView(job) });
});

route('GET', '/api/store/unpack/progress', async (req, res, url) => {
  const id = String((url && url.searchParams.get('id')) || '');
  const job = dlJobs.get(id);
  if (!job) return sendJson(res, 404, { ok: false, error: '这个下载任务已经不在了' });
  sendJson(res, 200, { ok: true, job: dlView(job) });
});

route('POST', '/api/store/unpack/cancel', async (req, res) => {
  const body = await readBody(req);
  const job = dlJobs.get(String(body.id || ''));
  if (!job) return sendJson(res, 404, { ok: false, error: '这个下载任务已经不在了' });
  if (job.status !== 'running') return sendJson(res, 200, { ok: true, job: dlView(job) });
  job.status = 'cancelled';
  job.error = '已取消下载';
  job.endedAt = Date.now();
  try {
    job.ac.abort();
  } catch {
    /* 已经结束了 */
  }
  audit(req, 'plugin.unpack.cancel', { url: job.url }, 'user');
  sendJson(res, 200, { ok: true, job: dlView(job) });
});

route('POST', '/api/store/unpack-local', async (req, res) => {
  const body = await readBody(req);
  const r = storeEngine().stageLocalZip(String(body.path || ''));
  audit(req, 'plugin.unpackLocal', { path: body.path || '', files: r.ok ? r.files.length : 0 }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 400, r);
});

route('POST', '/api/store/install-staged', async (req, res) => {
  const body = await readBody(req);
  const r = storeEngine().installStaged(String(body.token || ''), body.files);
  audit(req, 'plugin.installStaged', { token: body.token, files: body.files }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 400, r);
});

route('POST', '/api/store/install-dll', async (req, res) => {
  const body = await readBody(req);
  const r = storeEngine().installLocalDll(String(body.path || ''));
  audit(req, 'plugin.installDll', { path: body.path || '' }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 400, r);
});

/** 弹出系统「打开文件」对话框，选 zip 或 dll（浏览器拿不到真实路径，只能借本机对话框） */
route('POST', '/api/store/pick-file', async (req, res) => {
  const body = await readBody(req);
  const kind = String(body.kind || 'zip') === 'dll' ? 'dll' : 'zip';
  const filter = kind === 'dll' ? '插件 (*.dll)|*.dll|所有文件 (*.*)|*.*' : '插件包 (*.zip)|*.zip|所有文件 (*.*)|*.*';
  const start = config.paths.plugins || ROOT;
  const r = await dialog.pickFile({ data: DATA_DIR }, start, { title: kind === 'dll' ? '选一个插件 dll' : '选一个插件包 zip', filter });
  audit(req, 'dialog.pickPluginFile', { kind, picked: r.path || '' }, r.ok ? 'ok' : 'fail');
  sendJson(res, 200, r);
});

/* ---- 插件描述自动翻译（英文 → 中文） ---- */

let translatorInstance = null;
function translatorEngine() {
  if (!translatorInstance) translatorInstance = new Translator(DATA_DIR);
  return translatorInstance;
}

route('POST', '/api/store/translate', async (req, res) => {
  const body = await readBody(req);
  const texts = Array.isArray(body.texts) ? body.texts.filter((t) => typeof t === 'string') : [];
  if (!texts.length) return sendJson(res, 400, { ok: false, error: '没有要翻译的文本' });
  if (texts.length > 40) return sendJson(res, 400, { ok: false, error: '一次最多翻译 40 条' });
  let r;
  try {
    r = await translatorEngine().translateList(texts);
  } catch (err) {
    return sendJson(res, 502, { ok: false, error: '翻译失败：' + err.message });
  }
  audit(req, 'store.translate', { asked: texts.length, translated: r.translated }, 'ok');
  sendJson(res, 200, r);
});

route('GET', '/api/store/translate/stats', async (req, res) => {
  sendJson(res, 200, { ok: true, ...translatorEngine().stats() });
});

/* ---- 自动环境检测（打开面板自动体检） ---- */

route('GET', '/api/detect/auto', async (req, res) => {
  let procStatus = null;
  try {
    procStatus = await proc.status(config.tshock.dir || '', {
      host: config.tshock.host || '127.0.0.1',
      restPort: Number(config.tshock.restPort || 7878),
      serverPort: Number(config.tshock.serverPort || 7777)
    });
  } catch {
    procStatus = null;
  }
  let r;
  try {
    r = await detect.run({
      config,
      procStatus: async () => procStatus,
      restProbe: async () => {
        const rr = await callTs('/v2/server/status', { players: false });
        return { ok: !!rr.ok, error: rr.error || '' };
      }
    });
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: '检测失败：' + err.message });
  }
  audit(req, 'detect.auto', { score: r.score, fail: r.counts.fail }, 'ok');
  sendJson(res, 200, r);
});

/* ---- 定时自动备份（世界 + 角色，只保留最近 N 份） ---- */

const AUTOBACKUP_STATE = path.join(DATA_DIR, 'autobackup.json');

function readAbState() {
  try {
    return JSON.parse(fs.readFileSync(AUTOBACKUP_STATE, 'utf8')) || {};
  } catch {
    return {};
  }
}

function writeAbState(s) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(AUTOBACKUP_STATE, JSON.stringify(s, null, 2), 'utf8');
  } catch {
    /* 写不进去就下次再说 */
  }
}

function runAutoBackup(force) {
  const ab = config.autoBackup || {};
  if (!force && !ab.enabled) return { ok: false, skipped: 'disabled' };
  if (!config.paths.worlds && !config.paths.players) return { ok: false, skipped: 'no-paths' };

  const state = readAbState();
  const everyMs = Math.max(1, Number(ab.everyHours || 6)) * 3600 * 1000;
  const last = Number(state.lastRun || 0);
  if (!force && Date.now() - last < everyMs) {
    return { ok: false, skipped: 'not-due', nextAt: last + everyMs };
  }

  const backup = store.createBackup({
    backupRoot: config.paths.backups,
    worldsDir: config.paths.worlds,
    playersDir: config.paths.players,
    kinds: ['worlds', 'players'],
    label: 'auto'
  });

  // 只清理 auto 备份，手动备份一份都不动
  const keep = Math.max(1, Number(ab.keep || 12));
  const autos = store.listBackups(config.paths.backups).filter((b) => b.label === 'auto');
  const removed = [];
  for (const old of autos.slice(keep)) {
    try {
      fs.rmSync(path.join(config.paths.backups, old.name), { recursive: true, force: true });
      removed.push(old.name);
    } catch {
      /* 删不掉就算了 */
    }
  }

  state.lastRun = Date.now();
  state.lastName = backup.name;
  state.lastCount = backup.copied.length;
  state.total = Number(state.total || 0) + 1;
  state.removed = removed;
  writeAbState(state);

  console.log(`[自动备份] ${backup.name} · ${backup.copied.length} 个文件${removed.length ? ' · 清理 ' + removed.length + ' 份旧备份' : ''}`);
  return { ok: true, name: backup.name, count: backup.copied.length, removed };
}

route('GET', '/api/autobackup', async (req, res) => {
  const state = readAbState();
  const autos = store.listBackups(config.paths.backups).filter((b) => b.label === 'auto');
  const everyMs = Math.max(1, Number((config.autoBackup || {}).everyHours || 6)) * 3600 * 1000;
  sendJson(res, 200, {
    ok: true,
    settings: config.autoBackup,
    lastRun: Number(state.lastRun || 0),
    nextAt: Number(state.lastRun || 0) ? Number(state.lastRun) + everyMs : Date.now() + everyMs,
    total: Number(state.total || 0),
    count: autos.length,
    recent: autos.slice(0, 5).map((b) => ({ name: b.name, mtime: b.mtime, size: b.size, count: b.count }))
  });
});

route('POST', '/api/autobackup', async (req, res) => {
  const body = await readBody(req);
  if (!config.autoBackup) config.autoBackup = { enabled: true, everyHours: 6, keep: 12 };
  if (typeof body.enabled === 'boolean') config.autoBackup.enabled = body.enabled;
  if (body.everyHours !== undefined) config.autoBackup.everyHours = Math.min(72, Math.max(1, Number(body.everyHours) || 6));
  if (body.keep !== undefined) config.autoBackup.keep = Math.min(100, Math.max(1, Number(body.keep) || 12));
  saveConfig();

  if (body.runNow) {
    let r;
    try {
      r = runAutoBackup(true);
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: '备份失败：' + err.message });
    }
    audit(req, 'backup.auto.run', { name: r.name, count: r.count }, r.ok ? 'ok' : 'skip');
    return sendJson(res, 200, { ok: true, settings: config.autoBackup, ran: r });
  }

  audit(req, 'backup.auto.settings', config.autoBackup, 'ok');
  sendJson(res, 200, { ok: true, settings: config.autoBackup });
});

/* ---- 定时自动重启：读设置 / 改设置 / 立刻重启一次 ---- */
route('GET', '/api/autorestart', async (req, res) => {
  const st = readArState();
  const everyMs = Math.max(1, Number((config.autoRestart || {}).everyHours || 6)) * 3600 * 1000;
  const last = Number(st.lastRestart || 0);
  const from = Number(st.timerFrom || last || 0);
  sendJson(res, 200, {
    ok: true,
    settings: config.autoRestart,
    lastRestart: last,
    lastRestartMode: st.lastRestartMode || '',
    nextAt: from ? from + everyMs : 0,
    count: Number(st.count || 0),
    lastSkip: st.lastSkip || '',
    lastSkipAt: Number(st.lastSkipAt || 0),
  });
});

route('POST', '/api/autorestart', async (req, res) => {
  const body = await readBody(req);
  if (!config.autoRestart) config.autoRestart = { enabled: true, everyHours: 6, idleOnly: true };
  if (typeof body.enabled === 'boolean') config.autoRestart.enabled = body.enabled;
  if (body.everyHours !== undefined) {
    config.autoRestart.everyHours = Math.min(168, Math.max(1, Number(body.everyHours) || 6));
  }
  if (typeof body.idleOnly === 'boolean') config.autoRestart.idleOnly = body.idleOnly;
  saveConfig();
  if (body.runNow) {
    const r = await runAutoRestart(true);
    audit(req, 'server.autorestart.run', { ok: !!r.ok, pid: r.pid || 0 }, r.ok ? 'ok' : 'warn');
    return sendJson(res, r.ok ? 200 : 400, Object.assign({ settings: config.autoRestart }, r));
  }
  audit(req, 'server.autorestart.settings', config.autoRestart, 'ok');
  sendJson(res, 200, { ok: true, settings: config.autoRestart });
});

/* 启动 90 秒后试一次，之后每 10 分钟看一次是否到点 */
setTimeout(() => {
  try {
    runAutoBackup(false);
  } catch (err) {
    console.log('[自动备份] 失败：' + err.message);
  }
}, 90000);

const AB_TIMER = setInterval(() => {
  try {
    runAutoBackup(false);
  } catch (err) {
    console.log('[自动备份] 失败：' + err.message);
  }
}, 10 * 60 * 1000);
if (AB_TIMER.unref) AB_TIMER.unref();

/* ---- 系统「选择文件夹」对话框 ---- */

route('POST', '/api/dialog/pick-folder', async (req, res) => {
  let body = {};
  try {
    body = await readBody(req);
  } catch {
    body = {};
  }
  const scope = body && body.scope === 'root' ? 'root' : '';
  const start = String((body && body.start) || (scope === 'root' ? path.dirname(serverRootDir()) : (config.tshock && config.tshock.dir) || serverRootDir())).trim();
  const r = await dialog.pickFolder({ data: DATA_DIR }, start);
  if (r.ok && r.path && !fsPathAllowed(fsReal(r.path), fsBrowseRoots(scope), scope)) {
    audit(req, 'dialog.pickFolder', { picked: r.path }, 'out-of-scope');
    return sendJson(res, 403, { ok: false, code: 'OUT_OF_SCOPE', error: scope === 'root' ? '不能把面板自己的目录设为服务器根目录' : `只能选服务器根目录（${serverRootDir()}）里面的文件夹` });
  }
  audit(req, 'dialog.pickFolder', { picked: r.path || '' }, r.ok ? 'ok' : 'fail');
  sendJson(res, r.ok ? 200 : 500, r);
});

/* ---- 网页版目录浏览器（Linux / 无图形界面服务器上选文件夹，代替 zenity） ---- */
/* ---- 服务器根目录模型：用户自己选一个根文件夹，之后选版本/建实例/扫描都只能在根里面；
        只有「选择根目录」本身（scope=root）可以去根外面挑，面板自身目录始终不可见 ---- */
function fsReal(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}
/* 路径还不存在时，解析已存在祖先的真实路径再拼回去，防符号链接绕出根目录 */
function fsRealLoose(p) {
  let cur = path.resolve(String(p || ''));
  const rest = [];
  for (let i = 0; i < 60; i++) {
    try {
      return path.join(fs.realpathSync(cur), ...rest.reverse());
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return path.resolve(String(p || ''));
      rest.push(path.basename(cur));
      cur = up;
    }
  }
  return path.resolve(String(p || ''));
}
function fsInside(root, p) {
  if (p === root) return true;
  const rel = path.relative(root, p);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}
function serverRootDir() {
  return fsReal(config.rootDir || path.dirname(ROOT));
}
function inServerRoot(p) {
  if (!p) return false;
  return fsInside(serverRootDir(), fsRealLoose(p)) && !fsInside(fsReal(ROOT), fsRealLoose(p));
}
function fsBrowseRoots(scope) {
  return scope === 'root' ? [path.parse(serverRootDir()).root] : [serverRootDir()];
}
function fsPathAllowed(p, roots, scope) {
  if (fsInside(fsReal(ROOT), p)) return false;
  return (roots || []).some((r) => fsInside(r, p));
}

route('GET', '/api/fs/list', async (req, res, url) => {
  const scope = url.searchParams.get('scope') === 'root' ? 'root' : '';
  const roots = fsBrowseRoots(scope);
  const startRaw = scope === 'root'
    ? path.dirname(serverRootDir())
    : (config.tshock && config.tshock.dir) || (config.servers && config.servers[0] && config.servers[0].dir) || '';
  const startDir = startRaw && fsPathAllowed(fsReal(startRaw), roots, scope) ? fsReal(startRaw) : roots[0] || '/';
  const raw0 = String(url.searchParams.get('path') || '').trim();
  let raw = raw0 || startDir;
  if (raw === '~') raw = os.homedir();
  else if (raw.startsWith('~/')) raw = path.join(os.homedir(), raw.slice(2));
  if (!path.isAbsolute(raw)) raw = '/' + raw;
  let p = fsReal(path.resolve(raw));
  // 越界直接拒绝：普通选择不能出服务器根目录，面板自身目录任何时候都不给看
  if (!fsPathAllowed(p, roots, scope)) {
    return sendJson(res, 403, {
      ok: false,
      code: 'OUT_OF_SCOPE',
      error: scope === 'root' ? '不能把面板自己的目录设为服务器根目录' : `只能选服务器根目录（${serverRootDir()}）里面的文件夹`,
      path: startDir,
      parent: '',
      dirs: [],
      roots,
      rootDir: serverRootDir(),
      scope,
      startDir
    });
  }
  // 范围内但路径不存在时向上退到最近的已存在目录，不许退到范围外
  for (let i = 0; i < 40; i++) {
    try {
      if (fs.statSync(p).isDirectory()) break;
    } catch {}
    const up = fsReal(path.dirname(p));
    if (up === p || !fsPathAllowed(up, roots, scope)) break;
    p = up;
  }
  p = fsReal(p);
  const parentRaw = path.dirname(p);
  const parent = parentRaw !== p && fsPathAllowed(fsReal(parentRaw), roots, scope) ? fsReal(parentRaw) : '';
  let ents = [];
  try {
    ents = fs.readdirSync(p, { withFileTypes: true });
  } catch (e) {
    return sendJson(res, 200, {
      ok: false,
      error: '读不了这个目录：' + e.message,
      path: p,
      parent,
      dirs: [],
      roots,
      rootDir: serverRootDir(),
      scope,
      startDir
    });
  }
  const dirs = [];
  for (const d of ents) {
    if (d.name.startsWith('.') || d.isSymbolicLink()) continue;
    if (!d.isDirectory()) continue;
    const full = path.join(p, d.name);
    const realFull = fsReal(full);
    if (!fsPathAllowed(realFull, roots, scope)) continue;
    dirs.push({ name: d.name, path: full, server: false });
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }));
  for (const d of dirs.slice(0, 120)) {
    try {
      const names = fs.readdirSync(d.path);
      d.server = names.some(
        (n) =>
          /^TShock\.Server\.(exe|dll|bin|sh)$/i.test(n) ||
          /^TerrariaServer(\.bin\.x86_64|\.exe)?$/i.test(n) ||
          n === 'tshock'
      );
    } catch {
      d.server = false;
    }
  }
  const cap = 400;
  sendJson(res, 200, {
    ok: true,
    path: p,
    parent,
    dirs: dirs.slice(0, cap),
    total: dirs.length,
    roots,
    rootDir: serverRootDir(),
    scope,
    startDir
  });
});

/* ---- 原版服（Terraria 1.4.6+ 官方跨平台）：TShock 跟不上版本时的第二条腿 ---- */

function vanillaServerEntry() {
  return (config.servers || []).find((x) => x.type === 'vanilla') || null;
}
function vanillaDataDir() {
  const s = vanillaServerEntry();
  return (s && s.dataDir) || config.vanilla.dataDir || config.vanilla.dir || '';
}
function vanillaConfPath() {
  const cf = config.vanilla.configFile || 'serverconfig.txt';
  return path.isAbsolute(cf) ? cf : path.join(vanillaDataDir(), path.basename(cf));
}

function setVanillaPort(port) {
  try {
    const f = vanillaConfPath();
    let t = fs.readFileSync(f, 'utf8');
    if (/^port=.*$/m.test(t)) t = t.replace(/^port=.*$/m, 'port=' + port);
    else t = t.replace(/\s*$/, '\nport=' + port + '\n');
    fs.writeFileSync(f, t, 'utf8');
    return true;
  } catch {
    return false;
  }
}

route('GET', '/api/vanilla/status', async (req, res) => {
  const port = Number(config.vanilla.port || 7778);
  let st = vanilla.status({ port });
  let portOpen = false;
  try {
    portOpen = await netlan.portOpen(port, '127.0.0.1');
  } catch {
    portOpen = false;
  }
  // 端口在听但面板不认识这个进程 → 是重启前/手动拉起的，认领它，别让界面显示「未运行」
  if (!st.running && portOpen && process.platform !== 'win32') {
    const got = await vanilla.adoptIfRunning(config.vanilla.exe).catch(() => false);
    if (got) st = vanilla.status({ port });
  }
  // 接管来的进程读不到日志，人数只能数 TCP 连接
  if (st.adopted) {
    st.connCount = await vanilla.countConns(port).catch(() => 0);
  }
  const lan = netlan.collect({ gamePort: port, panelPort: Number(config.panelPort || 8791), publicHost: config.gameHost || config.publicHost || '' });
  sendJson(res, 200, {
    ok: true,
    data: Object.assign(st, {
      port,
      portOpen,
      exe: config.vanilla.exe,
      dirExists: !!config.vanilla.dir && fs.existsSync(config.vanilla.dir),
      address: (lan.best && lan.best.ip) || '',
    }),
  });
});

route('POST', '/api/vanilla/start', async (req, res) => {
  const body = await readBody(req);
  const dir = String(body.dir || config.vanilla.dir || '').trim();
  if (!dir || !fs.existsSync(dir)) return sendJson(res, 400, { ok: false, error: '原版服目录不存在：' + (dir || '(空)') });
  if (!fs.existsSync(path.join(dir, config.vanilla.exe))) {
    return sendJson(res, 400, { ok: false, error: '目录里没有 ' + config.vanilla.exe });
  }
  if (vanilla.buildingWorld()) {
    return sendJson(res, 409, { ok: false, error: '正在建世界，等它跑完再启动（下面输出里有进度）' });
  }
  try {
    const r = vanilla.start({ dir, exe: config.vanilla.exe, configFile: vanillaConfPath(), dataDir: vanillaDataDir(), worldsDir: vanillaWorldsDir() });
    config.vanilla.dir = dir;
    saveConfig();
    audit(req, 'vanilla.start', { dir, pid: r.pid }, 'ok');
    sendJson(res, 200, {
      ok: true,
      data: r,
      note: '已启动（PID ' + r.pid + '）。世界加载完（日志出现「正在侦听端口」）就能连，端口 ' + config.vanilla.port,
    });
  } catch (err) {
    audit(req, 'vanilla.start', { dir }, err.message);
    sendJson(res, 400, { ok: false, error: err.message });
  }
});

route('POST', '/api/vanilla/stop', async (req, res) => {
  const body = await readBody(req);
  try {
    const r = await vanilla.stop(!!body.force);
    audit(req, 'vanilla.stop', { force: !!body.force, via: r.via || '' }, 'ok');
    sendJson(res, 200, { ok: true, data: r, note: r.note });
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err.message });
  }
});

route('GET', '/api/vanilla/log', async (req, res, url) => {
  const since = Number(url.searchParams.get('since') || 0);
  sendJson(res, 200, { ok: true, data: vanilla.log(since) });
});

route('POST', '/api/vanilla/cmd', async (req, res) => {
  const body = await readBody(req);
  const line = String(body.line == null ? '' : body.line).trim();
  if (!line) return sendJson(res, 400, { ok: false, error: '命令是空的' });
  try {
    vanilla.send(line);
    audit(req, 'vanilla.cmd', { line: line.slice(0, 120) }, 'ok');
    sendJson(res, 200, { ok: true });
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err.message });
  }
});

/* ---- 原版服的世界：新建 / 列表 / 设为默认 / 删除 ---- */

/** 原版 serverconfig.txt 是 key=value 纯文本，按行改值、注释和顺序都不动 */
function patchVanillaConfig(pairs) {
  const f = vanillaConfPath();
  let t = '';
  try {
    t = fs.readFileSync(f, 'utf8');
  } catch {
    t = '';
  }
  const lines = t.split(/\r?\n/);
  for (const [k, v] of Object.entries(pairs)) {
    const re = new RegExp('^' + k + '=.*$', 'i');
    let hit = false;
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i])) {
        lines[i] = k + '=' + v;
        hit = true;
        break;
      }
    }
    if (!hit) lines.push(k + '=' + v);
  }
  fs.writeFileSync(f, lines.join('\n'), 'utf8');
  return f;
}

function vanillaWorldsDir() {
  const s = vanillaServerEntry();
  return (s && s.worldsDir) || config.vanilla.worldsDir || centralWorldsDir(config);
}

/** 从 serverconfig 里读当前指向哪个世界（只认 world= 那一行） */
function vanillaCurrentWorld() {
  try {
    const t = fs.readFileSync(vanillaConfPath(), 'utf8');
    const m = t.match(/^world=(.*)$/im);
    if (!m) return '';
    return String(m[1]).trim().split(/[\\/]/).pop() || '';
  } catch {
    return '';
  }
}

route('GET', '/api/vanilla/worlds', async (req, res) => {
  const dir = config.vanilla.dir || '';
  if (!dir || !fs.existsSync(dir)) return sendJson(res, 400, { ok: false, error: '还没设置原版服目录' });
  sendJson(res, 200, { ok: true, dir: vanillaWorldsDir(), current: vanillaCurrentWorld(), worlds: vanilla.listWorlds(vanillaWorldsDir()) });
});

route('POST', '/api/vanilla/world/create', async (req, res) => {
  const body = await readBody(req);
  try {
    const r = vanilla.createWorld({
      dir: config.vanilla.dir,
      dataDir: vanillaDataDir(),
      worldsDir: vanillaWorldsDir(),
      exe: config.vanilla.exe,
      name: body.name,
      size: body.size,
      difficulty: body.difficulty,
      seed: body.seed
    });
    audit(req, 'vanilla.world.create', { name: r.name, size: r.size, difficulty: r.difficulty, seed: r.seed }, 'ok');
    sendJson(res, 200, {
      ok: true,
      data: r,
      note: `开始建世界「${r.name}」（${r.size === '3' ? '大' : r.size === '2' ? '中' : '小'} · ${
        { 0: '普通', 1: '专家', 2: '大师', 3: '旅途' }[r.difficulty] || '普通'
      }）。进度打在下面的服务器输出里，建完会自动把 serverconfig 指过去，再点「启动」就进这个新世界。`
    });
  } catch (err) {
    audit(req, 'vanilla.world.create', { name: body.name }, err.message);
    sendJson(res, 400, { ok: false, error: err.message });
  }
});

route('POST', '/api/vanilla/world/use', async (req, res) => {
  const body = await readBody(req);
  const name = String(body.name || '').trim();
  if (!/^[^\\/:*?"<>|]+\.wld$/i.test(name)) return sendJson(res, 400, { ok: false, error: '世界文件名不合法' });
  const full = path.join(vanillaWorldsDir(), name);
  if (!fs.existsSync(full)) return sendJson(res, 404, { ok: false, error: '文件不存在：' + name });
  if (vanilla.alive()) return sendJson(res, 409, { ok: false, error: '原版服正在跑，先点「停止」再换世界（换的是启动配置，要重启才生效）' });
  const f = patchVanillaConfig({ world: full, worldname: name.replace(/\.wld$/i, ''), worldpath: vanillaWorldsDir() });
  audit(req, 'vanilla.world.use', { name }, 'ok');
  sendJson(res, 200, { ok: true, config: f, note: `已把 serverconfig 指向 ${name}，点「启动」就进这个世界` });
});

route('POST', '/api/vanilla/world/delete', async (req, res) => {
  const body = await readBody(req);
  const name = String(body.name || '').trim();
  if (!/^[^\\/:*?"<>|]+\.wld$/i.test(name)) return sendJson(res, 400, { ok: false, error: '世界文件名不合法' });
  if (vanillaCurrentWorld().toLowerCase() === name.toLowerCase()) {
    return sendJson(res, 409, { ok: false, error: `${name} 现在是 serverconfig 指向的世界，先在列表里把别的世界「设为默认」再来删` });
  }
  if (vanilla.alive()) {
    const st = vanilla.status({});
    return sendJson(res, 409, { ok: false, error: st.building ? '正在建世界，等它跑完再删' : '原版服正在跑，先停止再删（否则关服时又会写回来）' });
  }
  const dir = vanillaWorldsDir();
  const dstamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const trash = path.join(__dirname, 'data', 'recycle', 'vanilla-' + dstamp);
  try {
    fs.mkdirSync(trash, { recursive: true });
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: '建回收站失败：' + err.message });
  }
  const moved = [];
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => f === name || f.toLowerCase().startsWith(name.toLowerCase() + '.bak'));
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: '读 Worlds 失败：' + err.message });
  }
  for (const f of names) {
    try {
      fs.renameSync(path.join(dir, f), path.join(trash, f));
      moved.push(f);
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: `${f} 挪不动：${err.message}（已挪：${moved.join('、') || '无'}）`, moved, trash });
    }
  }
  audit(req, 'vanilla.world.delete', { name, moved }, 'ok');
  sendJson(res, 200, { ok: true, moved, trash });
});

route('POST', '/api/vanilla/config', async (req, res) => {
  const body = await readBody(req);
  const next = Object.assign({}, config.vanilla);
  if (typeof body.dir === 'string' && body.dir.trim()) next.dir = body.dir.trim();
  if (body.port != null) {
    const p = Number(body.port);
    if (!(p >= 1024 && p <= 65535)) return sendJson(res, 400, { ok: false, error: '端口要在 1024–65535 之间' });
    next.port = p;
  }
  if (typeof body.exe === 'string' && body.exe.trim()) next.exe = body.exe.trim();
  if (typeof body.configFile === 'string' && body.configFile.trim()) next.configFile = body.configFile.trim();
  config.vanilla = next;
  saveConfig();
  const portWritten = body.port != null ? setVanillaPort(next.port) : null;
  audit(req, 'vanilla.config', { dir: next.dir, port: next.port }, 'ok');
  sendJson(res, 200, { ok: true, vanilla: config.vanilla, portWritten, note: '改完重启原版服才生效' });
});

/* ------------------------------------------------------------------ */
/* 原版服准入层：把 TShock 的密码 / 白名单 / 黑名单 / 踢人搬到 1.4.6.2 上  */
/* （官方原版服本身只有 password 和 kick 两个命令，其余靠面板兜起来）        */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* 进服准入层：每台实例一份名单（TShock / 原版都能用）                      */
/* TShock 原生只有封禁（/ban）、白名单得装插件；原版只有 password + kick。   */
/* 这里统一用面板兜：盯「xxx 已加入」，命中名单立刻踢；密码写进各自配置文件。   */
/* ------------------------------------------------------------------ */

access.init(DATA_DIR);

/** 准入名单按实例隔离；key 用实例 id（tshock-1 / vanilla-1 …） */
function accessKey(type) {
  const list = config.servers || [];
  const act = list.find((s) => s.id === config.activeServer);
  if (act && act.type === type) return act.id;
  const first = list.find((s) => s.type === type);
  return first ? first.id : type;
}

function accessOf(type) {
  const api = access.ns(accessKey(type));
  const dir = type === 'vanilla' ? config.vanilla.dir : config.tshock.dir;
  if (!api.state.dir) {
    // 老版本把名单写在服目录的 vanilla-access.json 里，第一次读到就搬进 data/access
    const legacy = type === 'vanilla' && dir ? path.join(dir, 'vanilla-access.json') : '';
    api.load(dir || '', legacy);
  }
  return api;
}

/** 真正的踢人动作：原版走 kick，TShock 走 /kick */
function kickByName(type, name) {
  if (type === 'vanilla') {
    vanilla.send('kick ' + name);
    return;
  }
  proc.sendInput('/kick ' + name);
}

/** 统一的「有人进来了 → 查名单 → 踢」，两种服共用 */
function enforceAccess(type, name, note) {
  const api = accessOf(type);
  const d = api.decide(name);
  if (d.allow) return;
  if (!api.state.autoKick) {
    note('[准入] ' + name + ' ' + d.reason + '（自动踢已关，先放过）');
    return;
  }
  api.noteDenied(name, d.reason);
  try {
    kickByName(type, name);
    note('[准入] ' + name + ' ' + d.reason + '，已自动踢出');
  } catch (err) {
    note('[准入] 想踢 ' + name + ' 但没成功：' + err.message);
  }
  audit(null, type + '.autokick', { name, reason: d.reason }, 'ok');
}

/** TShock 的 stdout 也要盯（日志形如「玩家名 has joined.」） */
proc.onLine((rec) => {
  if (!rec || !rec.m) return;
  const m = rec.m.match(/^(.{1,40}?)\s*(?:已加入|has joined)/i);
  if (!m) return;
  enforceAccess('tshock', m[1].trim(), (t) => logLine(t));
});

/* 原版服世界建好之后，顺手把 serverconfig 指向它：建完点「启动」就进新世界 */
vanilla.onBuildDone(({ ok, name }) => {
  if (!ok || !name) return;
  try {
    patchVanillaConfig({ world: path.join(vanillaWorldsDir(), name + '.wld'), worldname: name.replace(/\.wld$/i, ''), worldpath: vanillaWorldsDir() });
    vanilla.note('[面板] serverconfig 已指向 ' + name + '.wld，点上面的「启动」就进这个世界');
  } catch (err) {
    vanilla.note('[面板] 世界建好了，但改 serverconfig 失败：' + err.message);
  }
});

vanilla.onLine((line) => {
  const m = line.m.match(/^(.{1,40}?)\s*(?:已加入|has joined)/i);
  if (!m) return;
  enforceAccess('vanilla', m[1].trim(), (t) => vanilla.note(t));
});

route('GET', '/api/vanilla/access', async (req, res) => {
  const api = accessOf('vanilla');
  const dir = config.vanilla.dir || '';
  const pwInFile = access.readConfigPassword(vanillaDataDir());
  if (pwInFile !== api.state.password) api.state.password = pwInFile;
  sendJson(res, 200, { ok: true, data: api.snapshot() });
});

route('POST', '/api/vanilla/access', async (req, res) => {
  const body = await readBody(req);
  const api = accessOf('vanilla');
  if (body.mode != null && !api.setMode(body.mode)) {
    return sendJson(res, 400, { ok: false, error: '模式只能是 open / whitelist / blacklist' });
  }
  if (body.list != null) api.setList(body.list);
  if (body.autoKick != null) api.setAutoKick(body.autoKick);
  let pwSet = false;
  if (body.password != null) {
    const w = access.writeConfigPassword(vanillaDataDir(), body.password, api);
    if (!w.ok) return sendJson(res, 400, { ok: false, error: w.error });
    pwSet = true;
    // 正在跑就立刻生效，不用等人重连
    if (vanilla.alive()) {
      try {
        vanilla.send('password ' + (w.password || ''));
        vanilla.note('[准入] 密码已更新' + (w.password ? '（新密码生效）' : '（已取消密码）'));
      } catch {
        /* 服务器刚好在退出 */
      }
    }
  }
  audit(req, 'vanilla.access', { mode: api.state.mode, listLen: api.state.list.length, passwordSet: pwSet }, 'ok');
  sendJson(res, 200, {
    ok: true,
    data: api.snapshot(),
    note: pwSet ? '密码已写进 serverconfig.txt，重启也有效' : '已保存'
  });
});

route('POST', '/api/vanilla/access/kick', async (req, res) => {
  const body = await readBody(req);
  const name = String(body.name || '').trim();
  if (!name) return sendJson(res, 400, { ok: false, error: '要踢谁？' });
  try {
    vanilla.send('kick ' + name);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const black = !!body.black;
  if (black) accessOf('vanilla').addName(name, true);
  audit(req, 'vanilla.kick', { name, black }, 'ok');
  sendJson(res, 200, {
    ok: true,
    note: black ? name + ' 已踢出并拉进黑名单（今后自动拦）' : name + ' 已踢出'
  });
});

/* ---------------- TShock 侧：同一套名单 + /kick + config.json 密码 ---------------- */

route('GET', '/api/tshock/access', async (req, res) => {
  const api = accessOf('tshock');
  const pwInFile = access.readTshockPassword(config.tshock.dir);
  if (pwInFile !== api.state.password) api.state.password = pwInFile;
  const st = proc.status(config.tshock.dir, {
    host: config.tshock.host || '127.0.0.1',
    restPort: Number(config.tshock.restPort || 7878),
    serverPort: Number(config.tshock.serverPort || 7777)
  });
  sendJson(res, 200, {
    ok: true,
    data: { ...api.snapshot(), running: !!st.running, kind: 'tshock' }
  });
});

route('POST', '/api/tshock/access', async (req, res) => {
  const body = await readBody(req);
  const api = accessOf('tshock');
  if (body.mode != null && !api.setMode(body.mode)) {
    return sendJson(res, 400, { ok: false, error: '模式只能是 open / whitelist / blacklist' });
  }
  if (body.list != null) api.setList(body.list);
  if (body.autoKick != null) api.setAutoKick(body.autoKick);
  let pwSet = false;
  if (body.password != null) {
    const w = access.writeTshockPassword(config.tshock.dir, body.password, api);
    if (!w.ok) return sendJson(res, 400, { ok: false, error: w.error });
    pwSet = true;
    // TShock 的 /password 立即生效；config.json 里那份保证重启后还在
    const st = proc.status(config.tshock.dir, {
      host: config.tshock.host || '127.0.0.1',
      restPort: Number(config.tshock.restPort || 7878),
      serverPort: Number(config.tshock.serverPort || 7777)
    });
    if (st.running) {
      try {
        proc.sendInput('/password ' + (w.password || ''));
        logLine('[准入] TShock 密码已更新' + (w.password ? '（立即生效）' : '（已取消密码）'));
      } catch {
        /* 服务器刚好在退出 */
      }
    }
  }
  audit(req, 'tshock.access', { mode: api.state.mode, listLen: api.state.list.length, passwordSet: pwSet }, 'ok');
  sendJson(res, 200, {
    ok: true,
    data: api.snapshot(),
    note: pwSet ? '密码已写进 tshock/config.json（运行中已用 /password 立即生效）' : '已保存'
  });
});

route('POST', '/api/tshock/access/kick', async (req, res) => {
  const body = await readBody(req);
  const name = String(body.name || '').trim();
  if (!name) return sendJson(res, 400, { ok: false, error: '要踢谁？' });
  try {
    proc.sendInput('/kick ' + name);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message + '（服务器没在跑就踢不了）' });
  }
  const black = !!body.black;
  if (black) accessOf('tshock').addName(name, true);
  audit(req, 'tshock.kick', { name, black }, 'ok');
  sendJson(res, 200, {
    ok: true,
    note: black ? name + ' 已踢出并拉进黑名单（今后自动拦）' : name + ' 已踢出'
  });
});

/* ---- AI 助手（OpenAI 兼容协议） ---- */

const aiClient = new AI(config.ai);

/* ------------------------------------------------------------------ */
/* 面板外观（AI 也能改界面：主题/字号/主色）                            */
/* ------------------------------------------------------------------ */

const UI_PATH = path.join(DATA_DIR, 'ui.json');
const EXT_DIR = path.join(DATA_DIR, 'ext');

function readUi() {
  try {
    return JSON.parse(fs.readFileSync(UI_PATH, 'utf8')) || {};
  } catch {
    return {};
  }
}

function writeUi(patch) {
  const next = Object.assign(readUi(), patch || {});
  fs.writeFileSync(UI_PATH, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function runCmd(file, args, opts) {
  return new Promise((resolve) => {
    execFile(file, args, Object.assign({ timeout: 120000, windowsHide: true }, opts || {}), (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || ''), error: err ? err.message : '' });
    });
  });
}

function insideOrThrow(base, p) {
  if (!base) throw new Error('还没设置服务器目录（去设置页选一下）');
  const b = path.resolve(base);
  const t = path.resolve(b, String(p || ''));
  if (t !== b && !t.startsWith(b + path.sep)) throw new Error('这个路径跑到服务器目录外面了，不允许：' + p);
  return t;
}

const TEXT_EXT = new Set(['.json', '.txt', '.cfg', '.ini', '.log', '.yml', '.yaml', '.md', '.csv', '.xml', '.conf', '.properties']);

async function procStatusNow() {
  const dir = config.tshock.dir || '';
  return proc.status(dir, {
    host: config.tshock.host || '127.0.0.1',
    restPort: Number(config.tshock.restPort || 7878),
    serverPort: Number(config.tshock.serverPort || 7777),
    worldsDir: instanceWorldsDir(activeServerOf(config)) || config.paths.worlds || (dir ? path.join(dir, 'Worlds') : ''),
  });
}

/** 停服（给 AI 用）：只停当前选中的那一台，不再把所有 TShock 进程一锅端 */
async function stopServerProc(force) {
  const s = activeServerOf(config);
  if (!s) return { ok: false, error: '面板里没有服务器' };
  const r = await stopInstance(s, !!force);
  return Object.assign({ ok: r.ok, via: (r.data && r.data.via) || '' }, r.ok ? {} : { error: r.error });
}

/* ------------------------------------------------------------------ */

/* AI 代理 · 工具注册表                                                */
/* ------------------------------------------------------------------ */

/**
 * 工具作用范围。
 * server  = 只碰这台机器上跟服务器/面板有关的东西（默认给 AI 的）
 * machine = 会伸到用户电脑其他地方去（读整块硬盘、动别的程序）
 * 用户明确要求「AI 只该看见服务器文件夹」，所以 machine 那批默认不给。
 */
function toolScopeOf(name) {
  return 'server';
}

function visibleTools() {
  const scope = (config.ai && config.ai.toolScope) || 'server';
  const all = agentTools();
  if (scope === 'machine') return all;
  return all.filter((t) => toolScopeOf(t.name) === 'server');
}

function agentTools() {
  const dirOf = () => String(config.tshock.dir || '');
  const pluginsDirOf = () => String(config.paths.plugins || (dirOf() ? path.join(dirOf(), 'ServerPlugins') : ''));
  const worldsDirOf = () => String(config.paths.worlds || (dirOf() ? path.join(dirOf(), 'Worlds') : ''));
  const playersDirOf = () => String(config.paths.players || (dirOf() ? path.join(dirOf(), 'Players') : ''));

  return [
    {
      name: 'server_status',
      level: 'read',
      desc: '看服务器现在什么情况：进程在不在、7777/7878 端口通不通、世界数量、令牌有没有、当前目录和模式',
      args: {},
      run: async () => {
        const st = await procStatusNow();
        const d = {
          running: st.running,
          managed: st.managed,
          serverPortOpen: st.serverPortOpen,
          restPortOpen: st.restPortOpen,
          dir: st.dir,
          worlds: (st.worldList || []).map((w) => w.name),
          creating: st.creating,
          createName: st.createName,
          mode: currentMode(),
          hasToken: !!config.tshock.token,
          lan: (netlan.collect ? netlan.collect({ gamePort: Number(config.tshock.serverPort || 7777) }).best || {} : {}).ip || '',
        };
        return { ok: true, note: (st.running ? '服务器在跑' : '服务器没在跑') + '；世界 ' + d.worlds.length + ' 个；7777 ' + (st.serverPortOpen ? '通' : '不通'), data: d };
      },
    },
    {
      name: 'server_log',
      level: 'read',
      desc: '读服务器控制台最近输出（启动菜单、报错、玩家进出都在里面）',
      args: { lines: '要多少行，默认 40，最多 200' },
      run: async (a) => {
        const n = Math.max(5, Math.min(200, Number(a.lines) || 40));
        const lg = proc.log(0);
        const tail = (lg.lines || []).slice(-n).map((l) => '[' + l.s + '] ' + String(l.m).replace(/\r?\n$/, ''));
        return { ok: true, note: '最近 ' + tail.length + ' 行', lines: tail, total: lg.total };
      },
    },
    {
      name: 'server_command',
      level: 'write',
      desc: '用 TShock REST 执行一条服务器命令（不用带斜杠也行），比如 time noon、invade goblins、give 玩家 4956 20',
      args: { command: '命令原文，如 "time noon" 或 "/time noon"' },
      run: async (a) => {
        let cmd = String(a.command || '').trim();
        if (!cmd) return { ok: false, error: '命令是空的' };
        if (!cmd.startsWith('/')) cmd = '/' + cmd;
        const r = await callTs('/v3/server/rawcmd', { cmd });
        if (!r.ok) return { ok: false, error: r.error || '服务器没接受这条命令' };
        const resp = (r.data && (r.data.response || r.data.status)) || '';
        return { ok: true, note: '已执行 ' + cmd + (resp ? '：' + String(resp).slice(0, 120) : ''), data: r.data };
      },
    },
    {
      name: 'server_input',
      level: 'write',
      desc: '直接往服务器进程的 stdin 敲一行（REST 没令牌时用这个；也能替它回答启动菜单）',
      args: { line: '要输入的一行文本，命令带斜杠' },
      run: async (a) => {
        const line = String(a.line == null ? '' : a.line);
        proc.sendInput(line);
        return { ok: true, note: '已输入：' + line.slice(0, 80) };
      },
    },
    {
      name: 'vanilla_status',
      level: 'read',
      desc: '看第二个服（原版 1.4.6.2）在不在跑：端口、局域网地址、在线玩家、最近十几行输出',
      args: {},
      run: async () => {
        const port = Number(config.vanilla.port || 7778);
        const st = vanilla.status({ port });
        let portOpen = false;
        try {
          portOpen = await netlan.portOpen(port, '127.0.0.1');
        } catch {
          portOpen = false;
        }
        const lan = netlan.collect({ gamePort: port, panelPort: Number(config.panelPort || 8791), publicHost: config.gameHost || config.publicHost || '' });
        const tail = String(st.terminal || '')
          .split('\n')
          .filter(Boolean)
          .slice(-15);
        return {
          ok: true,
          note: st.running ? '原版服在跑，端口 ' + port + (portOpen ? '（已监听，能连）' : '（还没监听，可能还在加载世界）') : '原版服没在跑',
          running: !!st.running,
          pid: st.pid,
          port,
          portOpen,
          address: (lan.best && lan.best.ip) || '',
          players: st.players || [],
          tail
        };
      },
    },
    {
      name: 'vanilla_input',
      level: 'write',
      desc: '给原版 1.4.6.2 服敲一行命令。和 TShock 不一样，这里的命令不带斜杠：playing / save / say 你好 / time 12000 / kick 玩家 / password 123',
      args: { line: '命令原文，不带斜杠', waitMs: '敲完等多久再看输出，默认 1500' },
      run: async (a) => {
        const line = String(a.line == null ? '' : a.line).replace(/^\s*\/+/, '').trim();
        if (!line) return { ok: false, error: '命令是空的' };
        const st = vanilla.status({});
        if (!st.running) return { ok: false, error: '原版服没在跑，先让用户启动它（面板「1.4.6.2 服」页）' };
        vanilla.send(line);
        const wait = Math.max(400, Math.min(8000, Number(a.waitMs) || 1500));
        await new Promise((r) => setTimeout(r, wait));
        const tail = String(vanilla.status({}).terminal || '')
          .split('\n')
          .filter(Boolean)
          .slice(-6);
        return { ok: true, note: '已发送「' + line + '」，服务器的回应在下一条', tail };
      },
    },
    {
      name: 'lan_address',
      level: 'read',
      desc: '拿局域网联机地址：手机/同网段电脑连哪个 IP 和端口',
      args: {},
      run: async () => {
        const lan = netlan.collect({ gamePort: Number(config.tshock.serverPort || 7777), panelPort: Number(config.panelPort || 8791), publicHost: config.gameHost || config.publicHost || '' });
        const best = lan.best || {};
        const vPort = Number(config.vanilla.port || 7778);
        return {
          ok: true,
          note: best.ip
            ? '局域网地址 ' + best.ip + '：TShock 连 ' + best.ip + ':' + Number(config.tshock.serverPort || 7777) + '，原版 1.4.6.2 连 ' + best.ip + ':' + vPort
            : '没抓到可用的局域网 IP（网卡没连？）',
          best,
          addresses: lan.list || [],
          ports: { tshock: Number(config.tshock.serverPort || 7777), vanilla: vPort, panel: Number(config.panelPort || 8791) }
        };
      },
    },
    {
      name: 'server_start',
      level: 'write',
      desc: '启动服务器（面板托管，自动替它答菜单）。已经在跑就别调',
      args: { world: '世界名（不带 .wld），留空则用现有的唯一一个世界' },
      run: async (a) => {
        const dir = dirOf();
        if (!dir) return { ok: false, error: '还没设置服务器目录' };
        const st = await procStatusNow();
        if (st.running) return { ok: false, error: '服务器已经在跑了，别重复开（会抢 7777）' };
        const worlds = st.worldList || [];
        let world = String(a.world || '').replace(/\.wld$/i, '').trim();
        if (!world) {
          if (!worlds.length) return { ok: false, error: 'Worlds 里没有存档，得先用 world_create 建一个' };
          if (worlds.length > 1) return { ok: false, error: '有多个世界，得指定一个：' + worlds.map((w) => w.name).join('、') };
          world = worlds[0].name;
        }
        const act = activeServerOf(config);
        const wdir = instanceWorldsDir(act) || worldsDirOf();
        const r = proc.launch(dir, {
          port: Number(config.tshock.serverPort || 7777),
          maxPlayers: 8,
          worldPath: wdir,
          worldsDir: wdir,
          savedir: path.dirname(wdir),
          world,
          debug: false,
        });
        [8000, 18000, 32000, 50000].forEach((ms) => setTimeout(() => autoRefreshToken().catch(() => {}), ms));
        return { ok: true, note: '已启动（PID ' + r.pid + '），世界 ' + world + '，等它载完 7878 就能连', pid: r.pid };
      },
    },
    {
      name: 'server_stop',
      level: 'danger',
      desc: '停服务器（先试 REST exit 优雅存档，不听话再强杀）。会把所有玩家踢下线',
      args: { force: 'true 表示跳过优雅流程直接杀进程，默认 false' },
      run: async (a) => stopServerProc(!!a.force),
    },
    {
      name: 'world_list',
      level: 'read',
      desc: '列出现有世界存档（名字、大小、改动时间）',
      args: {},
      run: async () => {
        const d = worldsDirOf();
        const r = store.listFiles(d, store.WORLD_EXT);
        return { ok: true, note: (r.files || []).length + ' 个世界', dir: d, worlds: r.files || [] };
      },
    },
    {
      name: 'world_create',
      level: 'write',
      desc: '生成一个新世界并启动服务器（要几十秒到几分钟）。会占用 7777，先确认服务器没在跑',
      args: { name: '世界名', size: '1小 2中 3大，默认 2', difficulty: '1经典 2专家 3大师 4旅程，默认 1', evil: '1腐化 2猩红，默认 2', seed: '种子，可空' },
      run: async (a) => {
        const dir = dirOf();
        if (!dir) return { ok: false, error: '还没设置服务器目录' };
        const st = await procStatusNow();
        if (st.running) return { ok: false, error: '服务器在跑，先 server_stop 再建世界' };
        const name = String(a.name || 'Terraria').replace(/[\\/:*?"<>|]/g, '').trim() || 'Terraria';
        const act = activeServerOf(config);
        const wdir = instanceWorldsDir(act) || worldsDirOf();
        const r = proc.launch(dir, {
          port: Number(config.tshock.serverPort || 7777),
          maxPlayers: 8,
          worldPath: wdir,
          worldsDir: wdir,
          savedir: path.dirname(wdir),
          createWorld: true,
          size: Number(a.size || 2),
          diff: Number(a.difficulty || 1),
          evil: Number(a.evil || 2),
          name,
          seed: a.seed ? String(a.seed) : '',
        });
        [8000, 18000, 32000, 50000].forEach((ms) => setTimeout(() => autoRefreshToken().catch(() => {}), ms));
        return { ok: true, note: '开始生成世界「' + name + '」（PID ' + r.pid + '），进度在 server_log 里看', pid: r.pid };
      },
    },
    {
      name: 'player_list',
      level: 'read',
      desc: '列出在线玩家（REST 拿不到就说明没令牌或没开服）',
      args: {},
      run: async () => {
        const r = await callTs('/v2/players/list');
        if (!r.ok) return { ok: false, error: r.error || '拿不到玩家列表' };
        const list = (r.data && (r.data.players || r.data)) || [];
        return { ok: true, note: (Array.isArray(list) ? list.length : 0) + ' 个在线', players: list };
      },
    },
    {
      name: 'plugin_list',
      level: 'read',
      desc: '列出 ServerPlugins 里已安装的插件 dll（名字 + 大小）',
      args: {},
      run: async () => {
        const d = pluginsDirOf();
        if (!d || !fs.existsSync(d)) return { ok: false, error: '找不到 ServerPlugins 目录：' + (d || '(空)') };
        const files = fs
          .readdirSync(d)
          .filter((f) => /\.dll$/i.test(f))
          .map((f) => {
            let kb = 0;
            try {
              kb = Math.round(fs.statSync(path.join(d, f)).size / 1024);
            } catch {
              kb = 0;
            }
            return { file: f, kb };
          });
        return { ok: true, note: files.length + ' 个插件', dir: d, plugins: files };
      },
    },
    {
      name: 'plugin_install',
      level: 'danger',
      desc: '从直链下载一个 TShock 插件 dll 装进 ServerPlugins（校验 PE 头），可选 reload 立即热载',
      args: { url: 'dll 直链', filename: '目标文件名，可空（按链接猜）', reload: '装完要不要 reload 插件，默认 true' },
      run: async (a) => {
        const url = String(a.url || '').trim();
        if (!/^https?:\/\//i.test(url)) return { ok: false, error: '要给 http(s) 直链' };
        const r = await storeEngine().download(url, String(a.filename || ''));
        if (!r.ok) return { ok: false, error: r.error || '下载失败' };
        let reloaded = null;
        if (a.reload !== false) {
          const rr = await callTs('/v3/server/reload').catch(() => ({ ok: false }));
          reloaded = !!(rr && rr.ok);
        }
        return { ok: true, note: '插件已装：' + (r.file || r.name || '') + (reloaded ? '，已 reload 热载' : ''), data: r, reloaded };
      },
    },
    {
      name: 'plugin_remove',
      level: 'danger',
      desc: '删掉 ServerPlugins 里的一个插件 dll（deleteFile 只删一个文件；reload 后生效）',
      args: { file: '文件名，如 MobileCrossplay.dll', reload: '删完 reload，默认 true' },
      run: async (a) => {
        const d = pluginsDirOf();
        if (!d) return { ok: false, error: '找不到 ServerPlugins 目录' };
        const f = String(a.file || '').trim();
        if (!f || !/\.dll$/i.test(f)) return { ok: false, error: 'file 要是 dll 文件名' };
        const target = insideOrThrow(d, f);
        if (!fs.existsSync(target)) return { ok: false, error: '没有这个文件：' + f };
        fs.unlinkSync(target);
        let reloaded = null;
        if (a.reload !== false) {
          const rr = await callTs('/v3/server/reload').catch(() => ({ ok: false }));
          reloaded = !!(rr && rr.ok);
        }
        return { ok: true, note: '已删除 ' + f + (reloaded ? '，reload 完成' : '，重启服务器才彻底卸载'), reloaded };
      },
    },
    {
      name: 'backup_list',
      level: 'read',
      desc: '列出已有备份（名字、时间、几份、标签）',
      args: {},
      run: async () => {
        const list = store.listBackups(config.paths.backups) || [];
        return { ok: true, note: list.length + ' 份备份', backups: list.slice(0, 40) };
      },
    },
    {
      name: 'backup_create',
      level: 'write',
      desc: '现在做一份备份（世界 + 角色），存进 data/backups',
      args: { label: '标签，默认 agent' },
      run: async (a) => {
        if (!worldsDirOf() && !playersDirOf()) return { ok: false, error: '还没设置存档目录' };
        const b = store.createBackup({
          backupRoot: config.paths.backups,
          worldsDir: worldsDirOf(),
          playersDir: playersDirOf(),
          kinds: ['worlds', 'players'],
          label: String(a.label || 'agent').slice(0, 20),
        });
        return { ok: true, note: '备份好了：' + b.name + '（' + (b.copied || []).length + ' 个文件）', name: b.name };
      },
    },
    {
      name: 'backup_restore',
      level: 'danger',
      desc: '用某份备份里的文件覆盖当前存档（不可逆，最好先 backup_create）',
      args: { backup: '备份名', kind: 'worlds 或 players', file: '备份里的文件名' },
      run: async (a) => {
        try {
          const r = store.restoreFile({
            backupRoot: config.paths.backups,
            backupName: String(a.backup || ''),
            kind: a.kind === 'players' ? 'players' : 'worlds',
            fileName: String(a.file || ''),
            worldsDir: worldsDirOf(),
            playersDir: playersDirOf(),
          });
          return { ok: true, note: '已还原 ' + a.file, result: r };
        } catch (e) {
          return { ok: false, error: e.message };
        }
      },
    },
    {
      name: 'file_list',
      level: 'read',
      desc: '列服务器目录下的文件：kind = world / player / plugin / root / tshock',
      args: { kind: 'world|player|plugin|root|tshock，默认 root' },
      run: async (a) => {
        const kind = String(a.kind || 'root').toLowerCase();
        if (kind === 'world') {
          const r = store.listFiles(worldsDirOf(), store.WORLD_EXT);
          return { ok: true, note: (r.files || []).length + ' 个世界', dir: worldsDirOf(), files: r.files || [] };
        }
        if (kind === 'player') {
          const r = store.listFiles(playersDirOf(), store.PLAYER_EXT);
          return { ok: true, note: (r.files || []).length + ' 个角色', dir: playersDirOf(), files: r.files || [] };
        }
        const base = kind === 'plugin' ? pluginsDirOf() : kind === 'tshock' ? path.join(dirOf(), 'tshock') : dirOf();
        if (!base || !fs.existsSync(base)) return { ok: false, error: '目录不存在：' + (base || '(空)') };
        const files = fs.readdirSync(base, { withFileTypes: true }).map((d) => ({
          name: d.name,
          dir: d.isDirectory(),
          kb: d.isDirectory() ? 0 : Math.round((() => { try { return fs.statSync(path.join(base, d.name)).size / 1024; } catch { return 0; } })()),
        }));
        return { ok: true, note: files.length + ' 项', dir: base, files: files.slice(0, 200) };
      },
    },
    {
      name: 'file_read',
      level: 'read',
      desc: '读服务器目录里的文本文件（json/txt/cfg/ini/log 等），最多 200KB',
      args: { path: '相对服务器目录的路径，如 tshock/config.json' },
      run: async (a) => {
        const p = insideOrThrow(dirOf(), a.path);
        if (!fs.existsSync(p)) return { ok: false, error: '文件不存在：' + a.path };
        if (!TEXT_EXT.has(path.extname(p).toLowerCase())) return { ok: false, error: '这个扩展名不让读：' + path.extname(p) };
        const st = fs.statSync(p);
        if (st.size > 200 * 1024) return { ok: false, error: '文件太大（' + Math.round(st.size / 1024) + 'KB），用 file_list 换个目标' };
        const text = fs.readFileSync(p, 'utf8');
        return { ok: true, note: '读了 ' + a.path + '（' + text.length + ' 字符）', path: a.path, content: text.slice(0, 12000) };
      },
    },
    {
      name: 'file_write',
      level: 'danger',
      desc: '写文本文件到服务器目录里（只能是 json/txt/cfg/ini/yml 等文本，最多 512KB；会覆盖原文件）',
      args: { path: '相对路径，如 tshock/MyPlugin.json', content: '完整内容' },
      run: async (a) => {
        const p = insideOrThrow(dirOf(), a.path);
        if (!TEXT_EXT.has(path.extname(p).toLowerCase())) return { ok: false, error: '这个扩展名不让写：' + path.extname(p) };
        const content = String(a.content == null ? '' : a.content);
        if (content.length > 512 * 1024) return { ok: false, error: '内容太大' };
        fs.mkdirSync(path.dirname(p), { recursive: true });
        const had = fs.existsSync(p);
        fs.writeFileSync(p, content, 'utf8');
        return { ok: true, note: (had ? '已覆盖 ' : '已新建 ') + a.path + '（' + content.length + ' 字符）' };
      },
    },
    {
      name: 'panel_config_get',
      level: 'read',
      desc: '读面板配置。key 留空返回整体概览（密钥只给是否存在），key 如 ai.model、tshock.dir',
      args: { key: '配置点路径，可空' },
      run: async (a) => {
        const key = String(a.key || '').trim();
        const mask = (o) => {
          if (!o || typeof o !== 'object') return o;
          const c = JSON.parse(JSON.stringify(o));
          if (c.apiKey) c.apiKey = '***' + String(c.apiKey).slice(-4);
          if (c.tshock && c.tshock.token) c.tshock.token = '***';
          if (c.tshock && c.tshock.secret) c.tshock.secret = '***';
          if (c.panelPassword) c.panelPassword = '***';
          return c;
        };
        if (!key) return { ok: true, note: '面板配置概览', config: mask(config) };
        let cur = config;
        for (const seg of key.split('.')) {
          if (cur == null || typeof cur !== 'object') return { ok: false, error: '没有这个配置项：' + key };
          cur = cur[seg];
        }
        return { ok: true, note: key + ' = ' + JSON.stringify(cur), key, value: cur };
      },
    },
    {
      name: 'panel_config_set',
      level: 'danger',
      desc: '改面板配置（白名单：panelPort/panelHost/pollMs/autoBackup.*/ai.*/tshock.dir/host/restPort/serverPort）',
      args: { key: '点路径，如 ai.permission', value: '新值（字符串/数字/布尔）' },
      run: async (a) => {
        const key = String(a.key || '').trim();
        const allow = /^(panelPort|panelHost|pollMs|panelPassword|autoBackup\.(enabled|everyHours|keep)|ai\.(enabled|protocol|baseUrl|apiKey|model|temperature|timeoutMs|permission|maxSteps|autoBest|autoBestEveryMin)|tshock\.(dir|host|restPort|serverPort))$/;
        if (!allow.test(key)) return { ok: false, error: '这个配置项不在白名单里：' + key };
        // 可见范围只能由用户在设置页改，AI 不能给自己扩权
        if (key === 'ai.toolScope') return { ok: false, error: 'AI 不能改自己的可见范围，这个得用户在设置页改' };
        const segs = key.split('.');
        let cur = config;
        for (let i = 0; i < segs.length - 1; i++) {
          if (typeof cur[segs[i]] !== 'object' || cur[segs[i]] === null) cur[segs[i]] = {};
          cur = cur[segs[i]];
        }
        let v = a.value;
        if (typeof v === 'string' && /^(true|false)$/i.test(v)) v = /^true$/i.test(v);
        else if (typeof v === 'string' && v !== '' && !isNaN(Number(v)) && /^(panelPort|pollMs|autoBackup\.|ai\.(temperature|timeoutMs|maxSteps)|tshock\.(restPort|serverPort))/.test(key)) v = Number(v);
        cur[segs[segs.length - 1]] = v;
        saveConfig();
        if (key.startsWith('ai.')) aiClient.set(config.ai);
        return { ok: true, note: key + ' 已改成 ' + JSON.stringify(v) + (/(panelHost|panelPort|panelPassword)/.test(key) ? '（这项要重启面板才生效）' : '') };
      },
    },
    {
      name: 'panel_appearance',
      level: 'write',
      desc: '改面板外观：主题 day/night、字号 12~20、主色（十六进制）。改完刷新页面就变',
      args: { theme: 'day 或 night，可空', fontSize: '12~20 的数字，可空', accent: '主色，如 #2f8f5b，可空' },
      run: async (a) => {
        const patch = {};
        if (a.theme === 'day' || a.theme === 'night') patch.theme = a.theme;
        if (a.fontSize != null) {
          const n = Number(a.fontSize);
          if (n >= 12 && n <= 20) patch.fontSize = n;
        }
        if (a.accent && /^#[0-9a-f]{3,8}$/i.test(String(a.accent))) patch.accent = String(a.accent);
        if (!Object.keys(patch).length) return { ok: false, error: '没给有效的外观参数' };
        const next = writeUi(patch);
        return { ok: true, note: '外观已改：' + JSON.stringify(patch) + '（刷新页面生效）', ui: next };
      },
    },
    {
      name: 'detect_run',
      level: 'read',
      desc: '跑一次环境体检：找 TShock 目录、dotnet、winpty、REST 令牌、端口、存档目录对不对',
      args: {},
      run: async () => {
        let ps = null;
        try {
          ps = await procStatusNow();
        } catch {
          ps = null;
        }
        // wide: false —— AI 自己体检只认已配好的服务器路径，不去扫盘符和用户桌面/下载
        const r = await detect.run({ config, procStatus: async () => ps, wide: false });
        const bad = (r.items || []).filter((i) => i.status === 'bad');
        return { ok: true, note: (r.ok ? '体检通过' : '有 ' + bad.length + ' 项要处理') + '：' + bad.map((i) => i.label).join('、'), items: r.items || [], okAll: !!r.ok };
      },
    },
    {
      name: 'audit_tail',
      level: 'read',
      desc: '读最近的审计日志（谁改了什么）',
      args: { lines: '行数，默认 20' },
      run: async (a) => {
        const n = Math.max(5, Math.min(200, Number(a.lines) || 20));
        let text = '';
        try {
          text = fs.readFileSync(AUDIT_PATH, 'utf8');
        } catch {
          return { ok: true, note: '还没有审计日志', lines: [] };
        }
        const all = text.trim().split('\n').filter(Boolean).slice(-n);
        return { ok: true, note: '最近 ' + all.length + ' 条', lines: all };
      },
    },
    {
      name: 'ext_install',
      level: 'danger',
      desc: '装扩展包（.dll → 进 ServerPlugins；.zip/.js → 进面板扩展目录 data/ext）。source 可以是直链也可以是本机绝对路径',
      args: { source: 'http(s) 直链 或 本机绝对路径', name: '自定义名字，可空', reload: '装了 dll 后 reload，默认 true' },
      run: async (a) => {
        const src = String(a.source || '').trim();
        if (!src) return { ok: false, error: 'source 是空的' };
        fs.mkdirSync(EXT_DIR, { recursive: true });
        let local = '';
        let base = String(a.name || '').trim();
        if (/^https?:\/\//i.test(src)) {
          const res = await fetch(src, { signal: AbortSignal.timeout(120000) });
          if (!res.ok) return { ok: false, error: '下载失败：HTTP ' + res.status };
          const buf = Buffer.from(await res.arrayBuffer());
          if (!base) {
            const u = src.split('?')[0];
            base = path.basename(u) || 'ext.bin';
          }
          local = path.join(EXT_DIR, base.replace(/[\\/:*?"<>|]/g, '_'));
          fs.writeFileSync(local, buf);
        } else {
          if (!fs.existsSync(src)) return { ok: false, error: '本机路径不存在：' + src };
          if (!base) base = path.basename(src);
          local = path.join(EXT_DIR, base.replace(/[\\/:*?"<>|]/g, '_'));
          fs.copyFileSync(src, local);
        }
        const ext = path.extname(local).toLowerCase();
        const out = { file: local, kind: ext };
        if (ext === '.dll') {
          const head = Buffer.alloc(2);
          const fd = fs.openSync(local, 'r');
          fs.readSync(fd, head, 0, 2, 0);
          fs.closeSync(fd);
          if (head.toString('latin1') !== 'MZ') return { ok: false, error: '这不是 .NET 程序集（没有 MZ 头），可能是网页或压缩包' };
          const dest = path.join(pluginsDirOf(), path.basename(local));
          fs.copyFileSync(local, dest);
          out.installed = dest;
          out.kind = 'tshock-plugin';
          if (a.reload !== false) {
            const rr = await callTs('/v3/server/reload').catch(() => ({ ok: false }));
            out.reloaded = !!(rr && rr.ok);
          }
        } else if (ext === '.zip') {
          const dest = path.join(EXT_DIR, path.basename(local, ext));
          fs.mkdirSync(dest, { recursive: true });
          const un = await runCmd('tar', ['-xf', local, '-C', dest]);
          if (!un.ok) return { ok: false, error: '解压失败（系统 tar 不可用？）：' + (un.error || un.stderr) };
          out.installed = dest;
          out.kind = 'panel-ext';
        } else if (ext === '.js' || ext === '.mjs') {
          out.installed = local;
          out.kind = 'panel-script';
        } else {
          return { ok: false, error: '认不出这个类型：' + ext + '（支持 .dll / .zip / .js）' };
        }
        let idx = [];
        try {
          idx = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'index.json'), 'utf8')) || [];
        } catch {
          idx = [];
        }
        idx.push({ at: Date.now(), from: src, kind: out.kind, path: out.installed || local });
        fs.writeFileSync(path.join(EXT_DIR, 'index.json'), JSON.stringify(idx.slice(-100), null, 2), 'utf8');
        return { ok: true, note: '装好了（' + out.kind + '）：' + (out.installed || local) + (out.kind === 'panel-ext' || out.kind === 'panel-script' ? '，重启面板后生效' : ''), data: out };
      },
    },
    {
      name: 'ask_user',
      level: 'read',
      desc: '需要用户拿主意时问他一句（会直接把这个问题抛给用户，结束本轮）',
      args: { question: '要问用户的话；能带选项就用「A / B / C」列出来' },
      run: async () => ({ ok: true }),
    },
  ];
}

/* ---- 会话（危险操作等确认时挂起，续跑靠 sid） ---- */
const agentSessions = new Map();
const AGENT_SESSION_TTL = 30 * 60 * 1000;

function saveAgentSession(history) {
  const sid = crypto.randomBytes(12).toString('hex');
  agentSessions.set(sid, { history, at: Date.now() });
  if (agentSessions.size > 60) {
    const old = Array.from(agentSessions.entries())
      .sort((a, b) => a[1].at - b[1].at)
      .slice(0, agentSessions.size - 60);
    old.forEach(([k]) => agentSessions.delete(k));
  }
  return sid;
}

function takeAgentSession(sid) {
  const s = agentSessions.get(String(sid || ''));
  if (!s) return null;
  if (Date.now() - s.at > AGENT_SESSION_TTL) {
    agentSessions.delete(String(sid));
    return null;
  }
  return s;
}

function agentInstance() {
  return new Agent({
    ai: aiClient,
    tools: visibleTools(),
    maxSteps: Number(config.ai.maxSteps) || 8,
    audit: (o) => audit({ socket: { remoteAddress: 'agent' } }, o.action, o.detail, o.result),
  });
}

function packResult(r) {
  return {
    ok: !!r.ok,
    final: r.final || '',
    ask: !!r.ask,
    needConfirm: r.needConfirm || null,
    steps: r.steps || [],
    permission: r.permission || config.ai.permission || 'confirm',
    error: r.error || '',
  };
}


// 允许 AI 下发的命令首词白名单。不在表里的一律拒掉，免得模型乱发 /exit /restart。
const AI_CMD_OK = new Set([
  'save', 'time', 'bloodmoon', 'eclipse', 'invade', 'rain', 'sandstorm', 'butcher',
  'settle', 'clear', 'spawn', 'dawn', 'dusk', 'noon', 'midnight', 'night', 'day',
  'broadcast', 'say', 'tp', 'give', 'kick', 'ban', 'unban', 'heal', 'godmode',
  'wind', 'item', 'protectspawn', 'gamemode', 'hardmode', 'boss', 'sm', 'group'
]);

const AI_CMD_DANGER = new Set(['kick', 'ban', 'unban', 'give', 'tp', 'godmode', 'item', 'boss', 'group', 'sm']);

function checkAiCommands(list) {
  const good = [];
  const bad = [];
  for (const raw of (Array.isArray(list) ? list : []).slice(0, 6)) {
    const s = String(raw || '').trim();
    if (!s.startsWith('/')) {
      bad.push(s);
      continue;
    }
    const head = s.slice(1).split(/\s+/)[0].toLowerCase();
    if (!AI_CMD_OK.has(head)) {
      bad.push(s);
      continue;
    }
    good.push(s);
  }
  const dangerous = good.some((c) => AI_CMD_DANGER.has(c.slice(1).split(/\s+/)[0].toLowerCase()));
  return { commands: good, rejected: bad, dangerous };
}

/* ---- AI 模型清单：既能从 /v1/models 实时拉，也记住你用过的，方便以后切多模型 ---- */

const AI_MODELS_PATH = path.join(DATA_DIR, 'ai-models.json');

function readModelList() {
  try {
    const j = JSON.parse(fs.readFileSync(AI_MODELS_PATH, 'utf8'));
    if (Array.isArray(j.models)) return j.models.map(String).filter(Boolean).slice(0, 100);
    if (Array.isArray(j)) return j.map(String).filter(Boolean).slice(0, 100);
  } catch {
    /* 还没有这个文件 */
  }
  return [];
}

function writeModelList(list) {
  try {
    fs.writeFileSync(AI_MODELS_PATH, JSON.stringify({ models: list.slice(0, 100) }, null, 2), 'utf8');
    return true;
  } catch {
    return false;
  }
}

function rememberModel(model) {
  const m = String(model || '').trim();
  if (!m) return;
  const list = readModelList();
  const next = [m, ...list.filter((x) => x !== m)].slice(0, 100);
  writeModelList(next);
}

// 拉模型：GET 用已保存配置；POST 可带还没保存的协议/baseURL/API Key（设置页先填地址和 Key 就能拉，不用先保存）
async function aiModelsHandler(req, res, body) {
  const saved = readModelList();
  const b = body || {};
  const savedBase = String(config.ai.baseUrl || '').trim().replace(/\/+$/, '');
  const base = String(typeof b.baseUrl === 'string' && b.baseUrl.trim() ? b.baseUrl : savedBase).trim().replace(/\/+$/, '');
  const protocol = aiLib.normProtocol(typeof b.protocol === 'string' && b.protocol ? b.protocol : config.ai.protocol);
  // 刚填的 Key 优先；没填新 Key 时，只有地址还是已保存那个地址才用已存 Key，绝不把已存 Key 发给别的地址
  const typedKey = typeof b.apiKey === 'string' ? b.apiKey.trim() : '';
  const apiKey = typedKey || (base === savedBase ? config.ai.apiKey : '');
  if (!base) return sendJson(res, 200, { ok: true, data: { saved, live: [], current: config.ai.model || '', protocol, error: '先填 baseURL 和 API Key，再拉取模型' } });
  const r = await aiLib.listModels({ baseUrl: base, apiKey, protocol }, 10000);
  const live = r.ok ? r.models : [];
  const err = r.ok ? (live.length ? '' : '这个地址的 /models 没返回模型列表，可以在模型名一栏手填') : r.error || '拉不到模型列表';
  // 只有已保存那套地址拉到的才记进常用清单，未保存的试拉不污染
  if (live.length && base === savedBase) {
    const merged = [...new Set([config.ai.model, ...live, ...saved].filter(Boolean))].slice(0, 300);
    writeModelList(merged);
  }
  sendJson(res, 200, {
    ok: true,
    data: { saved: base === savedBase ? readModelList() : [], live, current: config.ai.model || '', protocol, error: err, status: r.status || 0 }
  });
}
route('GET', '/api/ai/models', async (req, res) => aiModelsHandler(req, res, null));
route('POST', '/api/ai/models', async (req, res) => aiModelsHandler(req, res, await readBody(req)));

/* ---- 多 API 端点：一个面板管好几个 OpenAI 兼容服务 ---- */

const AI_EP_PATH = path.join(DATA_DIR, 'ai-endpoints.json');
endpoints.load(AI_EP_PATH);
if (!endpoints.state.endpoints.length && config.ai.baseUrl) {
  const seeded = endpoints.upsert({
    name: '当前配置',
    baseUrl: config.ai.baseUrl,
    protocol: config.ai.protocol,
    apiKey: config.ai.apiKey,
    model: config.ai.model
  });
  if (seeded.ok) endpoints.setActive(seeded.endpoint.id);
}

/** 拉模型列表 + 真发一句话，两个都成功才算通 */
async function probeEndpoint(e) {
  const protocol = aiLib.normProtocol(e.protocol || config.ai.protocol);
  const out = { at: Date.now(), ok: false, modelCount: 0, models: [], chatMs: 0, error: '', protocol };
  const lm = await aiLib.listModels({ baseUrl: e.baseUrl, apiKey: e.apiKey, protocol }, 12000);
  if (lm.ok) {
    out.models = lm.models || [];
    out.modelCount = out.models.length;
  } else {
    out.error = lm.error || '拉模型失败';
  }
  const model = e.model || out.models[0] || '';
  if (model) {
    const t0 = Date.now();
    const r = await aiLib.chatOnce(
      { baseUrl: e.baseUrl, apiKey: e.apiKey, model, protocol, temperature: 0, timeoutMs: 25000 },
      [{ role: 'user', content: 'ping' }],
      { maxTokens: 8, temperature: 0, allowEmpty: true }
    );
    out.chatMs = Date.now() - t0;
    if (r.ok) out.ok = true;
    else out.error = (out.error ? out.error + '；' : '') + '对话测试失败：' + r.error;
  } else {
    out.error = out.error || '没有模型名，跳过对话测试';
  }
  return out;
}

route('GET', '/api/ai/endpoints', async (req, res) => {
  const v = endpoints.view();
  // 顺带把「上次扫描有多少个真能用」带出去，卡片上直接看得见
  (v.endpoints || []).forEach((e) => {
    const c = probeAll.readCheck(e.id);
    const results = (c && Array.isArray(c.results) ? c.results : []);
    e.okCount = results.filter((r) => r && r.ok).length;
    e.checkedAt = (c && c.at) || 0;
    e.fastest = results.filter((r) => r && r.ok).sort((a, b) => a.ms - b.ms)[0] || null;
  });
  sendJson(res, 200, { ok: true, data: v });
});

route('POST', '/api/ai/endpoints', async (req, res) => {
  const body = await readBody(req);
  const r = endpoints.upsert(body);
  if (!r.ok) return sendJson(res, 400, { ok: false, error: r.error });
  audit(req, 'ai.endpoint.save', { id: r.endpoint.id, baseUrl: r.endpoint.baseUrl }, 'ok');
  sendJson(res, 200, { ok: true, data: endpoints.view(), id: r.endpoint.id, note: '已保存这个端点' });
});

route('POST', '/api/ai/endpoints/delete', async (req, res) => {
  const body = await readBody(req);
  const ok = endpoints.remove(String(body.id || ''));
  audit(req, 'ai.endpoint.delete', { id: body.id }, ok ? 'ok' : 'fail');
  if (!ok) return sendJson(res, 400, { ok: false, error: '没找到这个端点' });
  sendJson(res, 200, { ok: true, data: endpoints.view(), note: '已删除' });
});

route('POST', '/api/ai/endpoints/activate', async (req, res) => {
  const body = await readBody(req);
  const e = endpoints.setActive(String(body.id || ''));
  if (!e) return sendJson(res, 400, { ok: false, error: '没找到这个端点' });
  const model = e.model || (e.models && e.models[0]) || config.ai.model;
  const next = Object.assign({}, config.ai, { baseUrl: e.baseUrl, protocol: aiLib.normProtocol(e.protocol || config.ai.protocol), model, enabled: true });
  if (e.apiKey) next.apiKey = e.apiKey;
  config.ai = next;
  saveConfig();
  aiClient.set(next);
  if (model) rememberModel(model);
  audit(req, 'ai.endpoint.activate', { id: e.id, baseUrl: e.baseUrl, model }, 'ok');
  sendJson(res, 200, {
    ok: true,
    data: endpoints.view(),
    status: aiClient.status(),
    note: '已切到「' + e.name + '」·' + model + '，AI 助手立刻用这套'
  });
});

route('POST', '/api/ai/endpoints/probe', async (req, res) => {
  const body = await readBody(req);
  const e = endpoints.get(String(body.id || ''));
  if (!e) return sendJson(res, 400, { ok: false, error: '没找到这个端点' });
  const check = await probeEndpoint(e);
  if (check.models.length) endpoints.setModels(e.id, check.models);
  endpoints.setCheck(e.id, check);
  audit(req, 'ai.endpoint.probe', { id: e.id, modelCount: check.modelCount, ok: check.ok }, check.ok ? 'ok' : 'fail');
  sendJson(res, 200, { ok: true, data: Object.assign({}, check, { view: endpoints.view() }) });
});

probeAll.load(path.join(DATA_DIR, 'ai-model-check.json'));

/** 从一个端点拉它的模型清单（没拉过的时候用） */
async function fetchModelsOf(ep) {
  const base = String(ep.baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) return [];
  const protocol = aiLib.normProtocol(ep.protocol || config.ai.protocol);
  const r = await aiLib.listModels({ baseUrl: base, apiKey: ep.apiKey, protocol }, 12000);
  const models = r.ok ? r.models : [];
  if (models.length) endpoints.setModels(ep.id, models);
  return models;
}

/**
 * 把扫描结果里最快（或指定）的可用模型装上，写 config + aiClient + 卡片状态。
 * 手动「换成最快的」和后台自动选优都走这一个口子。
 */
function applyFastestModel(ep, wantModel) {
  const cache = probeAll.readCheck(ep.id);
  const good = (cache && Array.isArray(cache.results) ? cache.results : []).filter((r) => r && r.ok);
  if (!good.length) return { ok: false, error: '这个端点还没有可用的扫描结果' };
  good.sort((a, b) => a.ms - b.ms);
  const pick = wantModel ? good.find((r) => r.model === wantModel) || good[0] : good[0];
  const before = ep.model;
  endpoints.upsert({ id: ep.id, baseUrl: ep.baseUrl, model: pick.model });
  if (endpoints.state.active === ep.id) {
    config.ai = Object.assign({}, config.ai, { model: pick.model, enabled: true });
    saveConfig();
    aiClient.set(config.ai);
  }
  rememberModel(pick.model);
  // 扫描已经证明这个端点有能用的模型，别让旧的「不通」把卡片标红
  endpoints.setCheck(ep.id, {
    at: Date.now(),
    ok: true,
    modelCount: good.length,
    chatMs: pick.ms,
    error: ''
  });
  return { ok: true, model: pick.model, ms: pick.ms, from: before, okCount: good.length };
}

/**
 * 当前模型挂了就换一个：拿上次「测全部模型」的结果，挑最快的可用模型顶上。
 * 换完顺带把 config.ai 和 aiClient 一起更新，下一次请求就走新模型。
 */
async function failoverModel(epId) {
  const ep = endpoints.get(String(epId || '')) || endpoints.get(endpoints.state.active);
  if (!ep) return { switched: false, note: '没有可用的端点' };
  const cache = probeAll.readCheck(ep.id);
  const good = (cache && Array.isArray(cache.results) ? cache.results : []).filter((r) => r && r.ok);
  if (!good.length) {
    return { switched: false, note: '还没有扫描结果，去设置页点一次「测全部模型」' };
  }
  good.sort((a, b) => a.ms - b.ms);
  const next = good.find((r) => r.model !== ep.model) || good[0];
  if (!next || next.model === ep.model) return { switched: false, note: '没有别的可用模型' };
  const from = ep.model;
  endpoints.upsert({ id: ep.id, baseUrl: ep.baseUrl, model: next.model });
  if (endpoints.state.active === ep.id) {
    config.ai = Object.assign({}, config.ai, { model: next.model });
    saveConfig();
    aiClient.set(config.ai);
  }
  rememberModel(next.model);
  endpoints.setCheck(ep.id, { at: Date.now(), ok: true, modelCount: good.length, chatMs: next.ms, error: '' });
  audit(null, 'ai.failover', { from, to: next.model, ep: ep.id }, 'ok');
  return { switched: true, from, to: next.model, note: '模型自动从 ' + from + ' 换成 ' + next.model + '（' + next.ms + 'ms）' };
}

/** 带一次自动换模型的对话；换完还是不行就把最早的错误原样抛回去 */
async function chatWithFailover(messages, opts, jsonMode) {
  const call = () => (jsonMode ? aiClient.chatJson(messages, opts) : aiClient.chat(messages, opts));
  const first = await call();
  if (first.ok) return { r: first, failover: null };
  const f = await failoverModel();
  if (!f.switched) return { r: first, failover: f };
  const second = await call();
  return { r: second.ok ? second : first, failover: f };
}

/** 起一轮扫描；auto=true 表示后台自动选优触发的，跑完会自己切 */
async function startScanFor(ep, auto) {
  let models = ep.models || [];
  if (!models.length) models = await fetchModelsOf(ep);
  return probeAll.scan({
    endpointId: ep.id,
    baseUrl: ep.baseUrl,
    protocol: aiLib.normProtocol(ep.protocol || config.ai.protocol),
    apiKey: ep.apiKey,
    models,
    auto: !!auto,
    onDone: (job) => {
      if (auto) autoBestAfter(job, ep.id);
    }
  });
}

/* ------------------------------------------------------------------ */
/* 自动选优：定时把整张模型表测一遍，坏了/慢了自动换                     */
/* ------------------------------------------------------------------ */

const autoBest = { at: 0, ok: null, model: '', note: '还没跑过', switching: false };

function autoBestState() {
  const every = Math.max(10, Number(config.ai.autoBestEveryMin || 180));
  const last = Number(config.ai.autoBestAt || 0);
  return {
    enabled: !!config.ai.autoBest,
    everyMin: every,
    lastAt: last,
    nextAt: last ? last + every * 60000 : 0,
    meta: autoBest,
    scanning: probeAll.status().running,
    model: config.ai.model || ''
  };
}

/**
 * 一轮扫描跑完后的决策：
 * 当前模型还在可用列表里、并且没被新模型拉开 40% 以上的差距 → 不动，避免每轮都来回跳；
 * 当前模型失效，或者新模型快得多 → 直接换上。
 */
async function autoBestAfter(job, epId) {
  const ok = (job.ok || []).slice().sort((a, b) => a.ms - b.ms);
  autoBest.at = Date.now();
  if (!ok.length) {
    autoBest.ok = false;
    autoBest.note = '这轮一个能用的都没有';
    audit(null, 'ai.autobest', { okCount: 0 }, 'fail');
    return;
  }
  if (!config.ai.autoBest) return;
  const ep = endpoints.get(epId);
  if (!ep) return;
  const fromModel = ep.model;
  const cur = ok.find((x) => x.model === fromModel);
  const best = ok[0];
  if (cur && !(best.ms < cur.ms * 0.6)) {
    autoBest.ok = true;
    autoBest.model = fromModel;
    autoBest.note = '当前 ' + fromModel + ' 够快（' + cur.ms + 'ms），保持不动';
    return;
  }
  autoBest.switching = true;
  const r = applyFastestModel(ep, best.model);
  autoBest.switching = false;
  autoBest.ok = !!r.ok;
  autoBest.model = r.ok ? r.model : fromModel;
  autoBest.note = r.ok
    ? cur
      ? '从 ' + fromModel + ' 换到 ' + r.model + '（快 ' + (cur.ms - r.ms) + 'ms）'
      : fromModel + ' 已经不可用，换成 ' + r.model + '（' + r.ms + 'ms）'
    : '换不了：' + r.error;
  audit(null, 'ai.autobest', { from: fromModel, to: r.model || '', note: autoBest.note }, r.ok ? 'ok' : 'fail');
}

/** 后台 tick：每 60 秒看一次到点没 */
async function autoBestTick(force) {
  if (!force && !config.ai.autoBest) return { skipped: '自动选优是关的' };
  if (probeAll.status().running) return { skipped: '正在扫，等这轮跑完' };
  const every = Math.max(10, Number(config.ai.autoBestEveryMin || 180));
  const last = Number(config.ai.autoBestAt || 0);
  if (!force && last && Date.now() - last < every * 60000) return { skipped: '还没到点' };
  const ep = endpoints.get(endpoints.state.active);
  if (!ep || !ep.baseUrl) return { skipped: '没有可用的端点' };
  config.ai.autoBestAt = Date.now();
  saveConfig();
  const r = await startScanFor(ep, true);
  if (!r.ok) {
    autoBest.ok = false;
    autoBest.note = '扫不起来：' + r.error;
    return { skipped: r.error };
  }
  return { started: true, total: r.total };
}

route('GET', '/api/ai/autobest', async (req, res) => {
  sendJson(res, 200, { ok: true, data: autoBestState() });
});

route('POST', '/api/ai/autobest', async (req, res) => {
  const body = await readBody(req);
  if (typeof body.enabled === 'boolean') config.ai.autoBest = body.enabled;
  if (typeof body.everyMin === 'number' && body.everyMin > 0) {
    config.ai.autoBestEveryMin = Math.max(10, Math.min(1440, Math.round(body.everyMin)));
  }
  saveConfig();
  let run = null;
  if (body.runNow) run = await autoBestTick(true);
  audit(req, 'ai.autobest.config', { enabled: config.ai.autoBest, everyMin: config.ai.autoBestEveryMin }, 'ok');
  sendJson(res, 200, { ok: true, data: autoBestState(), run });
});

// 面板起来 2 分钟后先自动跑一轮（让游戏服先站稳），之后每 60 秒对一次表
setTimeout(() => {
  autoBestTick(false).catch(() => {});
}, 120000);
setInterval(() => {
  autoBestTick(false).catch(() => {});
}, 60000);

route('POST', '/api/ai/probe-all/start', async (req, res) => {
  const body = await readBody(req);
  const ep = endpoints.get(String(body.endpointId || '')) || endpoints.get(endpoints.state.active);
  if (!ep) return sendJson(res, 400, { ok: false, error: '先选一个端点' });
  const r = await startScanFor(ep, false);
  if (!r.ok) return sendJson(res, 400, { ok: false, error: r.error });
  config.ai.autoBestAt = Date.now();
  saveConfig();
  audit(req, 'ai.probeall.start', { ep: ep.id, total: r.total }, 'ok');
  sendJson(res, 200, {
    ok: true,
    total: r.total,
    note: '开始测 ' + r.total + ' 个模型，10 路并发，跑完会自动挑一个能用的'
  });
});

route('GET', '/api/ai/probe-all/status', async (req, res) => {
  sendJson(res, 200, { ok: true, data: probeAll.status() });
});

route('POST', '/api/ai/probe-all/cancel', async (req, res) => {
  const ok = probeAll.cancel();
  sendJson(res, 200, { ok: true, cancelled: ok, data: probeAll.status() });
});

/** 扫描完（或手动点）把最快的可用模型装上去 */
route('POST', '/api/ai/probe-all/apply', async (req, res) => {
  const body = await readBody(req);
  const ep = endpoints.get(String(body.endpointId || '')) || endpoints.get(endpoints.state.active);
  if (!ep) return sendJson(res, 400, { ok: false, error: '先选一个端点' });
  const r = applyFastestModel(ep, body.model ? String(body.model) : '');
  if (!r.ok) return sendJson(res, 400, { ok: false, error: r.error });
  audit(req, 'ai.probeall.apply', { ep: ep.id, model: r.model, ms: r.ms }, 'ok');
  sendJson(res, 200, {
    ok: true,
    data: endpoints.view(),
    model: r.model,
    status: aiClient.status(),
    note: '已换成 ' + r.model + '（' + r.ms + 'ms）'
  });
});

// 面板只有一个形态：AI 助手靠用户自己配的 API Key，不依赖随包引擎。
route('GET', '/api/edition', async (req, res) => {
  sendJson(res, 200, { ok: true, edition: 'full', aiEngine: false });
});

route('GET', '/api/ai/status', async (req, res) => {
  sendJson(res, 200, Object.assign({ ok: true, toolScope: config.ai.toolScope || 'server' }, aiClient.status()));
});
/* ---- AI 配置保存 / 连通测试 ---- */
route('POST', '/api/ai/config', async (req, res) => {
  const b = await readBody(req);
  const cur = config.ai || {};
  const patch = {};
  if (typeof b.enabled === 'boolean') patch.enabled = b.enabled;
  if (typeof b.protocol === 'string') patch.protocol = aiLib.normProtocol(b.protocol);
  if (typeof b.baseUrl === 'string') patch.baseUrl = b.baseUrl.trim();
  if (typeof b.model === 'string') patch.model = b.model.trim();
  if (typeof b.apiKey === 'string' && b.apiKey.trim()) patch.apiKey = b.apiKey.trim();
  if (b.clearKey) patch.apiKey = '';
  if (typeof b.toolScope === 'string' && ['server', 'machine'].includes(b.toolScope)) patch.toolScope = b.toolScope;
  if (typeof b.temperature === 'number' && isFinite(b.temperature)) patch.temperature = Math.max(0, Math.min(2, b.temperature));
  if (typeof b.timeoutMs === 'number' && isFinite(b.timeoutMs) && b.timeoutMs >= 5000) patch.timeoutMs = Math.min(600000, Math.round(b.timeoutMs));
  if (patch.baseUrl && !/^https?:\/\//i.test(patch.baseUrl)) return sendJson(res, 400, { ok: false, error: 'baseURL 要以 http:// 或 https:// 开头' });
  const before = { protocol: aiLib.normProtocol(cur.protocol), baseUrl: cur.baseUrl || '', model: cur.model || '', enabled: !!cur.enabled };
  config.ai = Object.assign({}, cur, patch);
  config.ai.protocol = aiLib.normProtocol(config.ai.protocol);
  saveConfig();
  aiClient.set(config.ai);
  if (config.ai.model) rememberModel(config.ai.model);
  // 当前激活的端点如果就是这套配置，顺手把协议/地址/模型同步到端点卡片
  try {
    const ep = endpoints.get(endpoints.state.active);
    if (ep && (ep.baseUrl === config.ai.baseUrl || !ep.baseUrl)) {
      const upd = { id: ep.id, baseUrl: config.ai.baseUrl || ep.baseUrl, model: config.ai.model, protocol: config.ai.protocol };
      if (patch.apiKey) upd.apiKey = patch.apiKey;
      endpoints.upsert(upd);
    }
  } catch { /* 端点同步失败不影响保存配置 */ }
  audit(req, 'ai.config', { before, after: { protocol: config.ai.protocol, baseUrl: config.ai.baseUrl, model: config.ai.model, enabled: !!config.ai.enabled } }, 'ok');
  sendJson(res, 200, Object.assign({ ok: true, enabled: !!config.ai.enabled, note: '已保存' }, aiClient.status()));
});

route('POST', '/api/ai/test', async (req, res) => {
  const b = await readBody(req);
  const savedBase = String(config.ai.baseUrl || '').trim().replace(/\/+$/, '');
  const baseUrl = String(typeof b.baseUrl === 'string' && b.baseUrl.trim() ? b.baseUrl : savedBase).trim().replace(/\/+$/, '');
  const model = String(typeof b.model === 'string' && b.model.trim() ? b.model : config.ai.model || '').trim();
  const protocol = aiLib.normProtocol(typeof b.protocol === 'string' && b.protocol ? b.protocol : config.ai.protocol);
  const typedKey = typeof b.apiKey === 'string' ? b.apiKey.trim() : '';
  const apiKey = typedKey || (baseUrl === savedBase ? config.ai.apiKey : '');
  if (!baseUrl || !model) return sendJson(res, 400, { ok: false, error: '还没填够：先填 baseURL 和 API Key，拉取选好模型，再测试' });
  const r = await aiLib.chatOnce(
    { baseUrl, apiKey, model, protocol, temperature: 0, timeoutMs: 30000 },
    [{ role: 'user', content: '请只回复两个字：你好' }],
    { maxTokens: 32, temperature: 0, allowEmpty: true }
  );
  if (!r.ok) {
    audit(req, 'ai.test', { protocol, baseUrl, model }, 'fail');
    return sendJson(res, 502, { ok: false, error: r.error });
  }
  audit(req, 'ai.test', { protocol, baseUrl, model }, 'ok');
  let reply = String(r.content || '').trim().replace(/\s+/g, ' ');
  if (reply.length > 60) reply = reply.slice(0, 60) + '…';
  sendJson(res, 200, { ok: true, reply, ms: r.ms, protocol });
});



/* ---- 内置插件 ---- */
route("GET", "/api/builtin-plugins", async (req, res) => {
  sendJson(res, 200, { ok: true, list: builtinPlugins ? builtinPlugins.view() : [] });
});
route("POST", "/api/builtin-plugins/toggle", async (req, res) => {
  const b = await readBody(req);
  const r = builtinPlugins.setEnabled(String(b.id || ""), !!b.enabled);
  audit(req, "builtinplugin.toggle", { id: b.id, enabled: !!b.enabled }, r.ok ? "ok" : r.error);
  sendJson(res, r.ok ? 200 : 400, r);
});
route("POST", "/api/builtin-plugins/settings", async (req, res) => {
  const b = await readBody(req);
  const r = builtinPlugins.setSettings(String(b.id || ""), b.values || {});
  audit(req, "builtinplugin.settings", { id: b.id }, r.ok ? "ok" : r.error);
  sendJson(res, r.ok ? 200 : 400, r);
});

/* ---- 面板原生插件（P5-5） ---- */

route('GET', '/api/panel-plugins', async (req, res) => {
  sendJson(res, 200, { ok: true, data: { apiVersion: panelPlugins.API_VERSION, dir: panelPlugins.dir, list: panelPlugins.list() } });
});

route('POST', '/api/panel-plugins/enable', async (req, res) => {
  const b = await readBody(req);
  const r = panelPlugins.enable(String(b.id || ''));
  audit(req, 'panelplugin.enable', { id: b.id }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 400, r);
});

route('POST', '/api/panel-plugins/disable', async (req, res) => {
  const b = await readBody(req);
  const r = panelPlugins.disable(String(b.id || ''));
  audit(req, 'panelplugin.disable', { id: b.id }, 'ok');
  sendJson(res, 200, r);
});

route('POST', '/api/panel-plugins/reload', async (req, res) => {
  const b = await readBody(req);
  const r = panelPlugins.reload(String(b.id || ''));
  audit(req, 'panelplugin.reload', { id: b.id }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 400, r);
});

route('POST', '/api/panel-plugins/uninstall', async (req, res) => {
  const b = await readBody(req);
  const r = panelPlugins.uninstall(String(b.id || ''));
  audit(req, 'panelplugin.uninstall', { id: b.id }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 400, r);
});

route('POST', '/api/panel-plugins/pick', async (req, res) => {
  const r = await dialog.pickFolder({ data: DATA_DIR }, path.join(ROOT, '下载'));
  audit(req, 'panelplugin.pick', null, r.ok ? (r.cancelled ? 'cancel' : 'ok') : r.error);
  sendJson(res, r.ok ? 200 : 400, r);
});

route('POST', '/api/panel-plugins/install', async (req, res) => {
  const b = await readBody(req);
  const from = String(b.path || '').trim();
  if (!from) return sendJson(res, 400, { ok: false, error: '没给文件夹路径' });
  const r = panelPlugins.install(from);
  audit(req, 'panelplugin.install', { from: path.basename(from), id: r.id || '' }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 400, r);
});

route('GET', '/api/panel-plugins/example', async (req, res) => {
  sendJson(res, 200, {
    ok: true,
    data: {
      manifest: panelPlugins.EXAMPLE,
      main: panelPlugins.EXAMPLE_MAIN,
      howto: '把这个文件夹放到 data\\plugins\\<id>\\，里面两个文件：panel-plugin.json 和 index.js；然后在列表里点「启用」。也可以点下面的「装示例插件」让面板自己装。',
    },
  });
});

route('POST', '/api/panel-plugins/example', async (req, res) => {
  const base = path.join(DATA_DIR, 'plugins', panelPlugins.EXAMPLE.id);
  try {
    fs.mkdirSync(base, { recursive: true });
    fs.writeFileSync(path.join(base, 'panel-plugin.json'), JSON.stringify(panelPlugins.EXAMPLE, null, 2), 'utf8');
    fs.writeFileSync(path.join(base, 'index.js'), panelPlugins.EXAMPLE_MAIN, 'utf8');
  } catch (e) {
    return sendJson(res, 400, { ok: false, error: '写示例插件失败：' + e.message });
  }
  const r = panelPlugins.install(base);
  audit(req, 'panelplugin.example', { id: panelPlugins.EXAMPLE.id }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 400, r);
});

/* ---- 诊断与诊断包 ---- */

route('GET', '/api/diag', async (req, res) => {
  const report = await diag.run({ config, root: ROOT, version: VERSION });
  sendJson(res, 200, { ok: true, data: report });
});

route('GET', '/api/diag/export', async (req, res) => {
  const report = await diag.run({ config, root: ROOT, version: VERSION });
  const buf = diag.buildBundle({ config, root: ROOT, version: VERSION }, report);
  const name = `诊断包-${new Date().toISOString().slice(0, 10)}.zip`;
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Length': buf.length,
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
  });
  res.end(buf);
  audit(req, 'diag.export', { bytes: buf.length }, 'ok');
});

/* ---- 更新检查（静默，不弹窗） ---- */

route('GET', '/api/update/check', async (req, res) => {
  const force = new URL(req.url, 'http://localhost').searchParams.get('force') === '1';
  const r = await updater.check(config.update.feed, VERSION, { force });
  sendJson(res, 200, Object.assign({ ok: true }, r));
});

route('GET', '/api/update/config', async (req, res) => {
  sendJson(res, 200, { ok: true, data: { feed: config.update.feed || '', current: VERSION } });
});

route('POST', '/api/update/config', async (req, res) => {
  const body = await readBody(req);
  const feed = String(body.feed || '').trim();
  if (feed && !/^https?:\/\//i.test(feed)) return sendJson(res, 400, { ok: false, error: '地址要以 http:// 或 https:// 开头' });
  config.update.feed = feed;
  saveConfig();
  audit(req, 'update.config', { feed }, 'ok');
  sendJson(res, 200, { ok: true, data: { feed } });
});

/* ---- 首启向导 ---- */

route('GET', '/api/onboard/status', async (req, res) => {
  const info = {
    onboarded: !!config.onboarded,
    hasTshock: hasTsServer(config.tshock.dir),
    hasVanilla: !!(config.vanilla.dir && fs.existsSync(path.join(config.vanilla.dir, config.vanilla.exe || VANILLA_EXE_NAME))),
    hasWorlds: false,
    version: VERSION,
  };
  try {
    info.hasWorlds = fs.existsSync(config.paths.worlds) && fs.readdirSync(config.paths.worlds).some((f) => f.toLowerCase().endsWith('.wld'));
  } catch {
    info.hasWorlds = false;
  }
  sendJson(res, 200, { ok: true, data: info });
});

route('POST', '/api/onboard/save', async (req, res) => {
  const body = await readBody(req);
  const tsDir = String(body.tshockDir || '').trim();
  const vDir = String(body.vanillaDir || '').trim();
  const saved = {};
  if (tsDir) {
    if (!hasTsServer(tsDir)) {
      return sendJson(res, 400, { ok: false, error: '这个目录里没有 ' + TS_EXE_NAME + '，确认选的是解压后的服务端目录' });
    }
    config.tshock.dir = tsDir;
    saved.tshockDir = tsDir;
    // Worlds / ServerPlugins 能猜到就顺手填上，用户少填两个框
    const guessWorlds = path.join(tsDir, 'Worlds');
    if (!config.paths.worlds && fs.existsSync(guessWorlds)) {
      config.paths.worlds = guessWorlds;
      saved.worlds = guessWorlds;
    }
    const guessPlugins = path.join(tsDir, 'ServerPlugins');
    if (!config.paths.plugins && fs.existsSync(guessPlugins)) {
      config.paths.plugins = guessPlugins;
      saved.plugins = guessPlugins;
    }
  }
  if (vDir) {
    if (!fs.existsSync(path.join(vDir, (config.vanilla && config.vanilla.exe) || VANILLA_EXE_NAME))) {
      return sendJson(res, 400, { ok: false, error: '这个目录里没有 ' + VANILLA_EXE_NAME + '（原版服务端）' });
    }
    config.vanilla.dir = vDir;
    saved.vanillaDir = vDir;
  }
  saveConfig();
  audit(req, 'onboard.save', saved, 'ok');
  sendJson(res, 200, { ok: true, data: saved });
});

route('POST', '/api/onboard/done', async (req, res) => {
  config.onboarded = true;
  saveConfig();
  audit(req, 'onboard.done', null, 'ok');
  sendJson(res, 200, { ok: true });
});

route('POST', '/api/onboard/reset', async (req, res) => {
  config.onboarded = false;
  saveConfig();
  audit(req, 'onboard.reset', null, 'ok');
  sendJson(res, 200, { ok: true });
});

/* ---- AI 代理：能自己动手的那种 ---- */

route('GET', '/api/ai/agent/info', async (req, res) => {
  const ag = agentInstance();
  sendJson(res, 200, {
    ok: true,
    configured: aiClient.configured,
    usable: aiClient.usable,
    permission: config.ai.permission || 'confirm',
    maxSteps: Number(config.ai.maxSteps) || 8,
    tools: ag.list(),
  });
});

route('POST', '/api/ai/agent/permission', async (req, res) => {
  const body = await readBody(req);
  const p = String(body.permission || '');
  if (!['readonly', 'confirm', 'full'].includes(p)) return sendJson(res, 400, { ok: false, error: '只会是 readonly / confirm / full' });
  config.ai.permission = p;
  saveConfig();
  audit(req, 'ai.agent.permission', { permission: p }, 'ok');
  sendJson(res, 200, { ok: true, permission: p });
});

route('POST', '/api/ai/agent/start', async (req, res) => {
  if (!aiClient.configured) {
    return sendJson(res, 400, { ok: false, error: 'AI 还没配置：去「设置」页填 baseURL（走 OpenAI 兼容协议）和模型名', code: 'NO_AI' });
  }
  if (!aiClient.usable) return sendJson(res, 400, { ok: false, error: 'AI 开关是关的：去「设置」页打开', code: 'AI_OFF' });
  const body = await readBody(req);
  const text = String(body.text || '').trim();
  if (!text) return sendJson(res, 400, { ok: false, error: '说点什么' });
  if (text.length > 2000) return sendJson(res, 400, { ok: false, error: '一次说太多，拆成几句' });
  const permission = ['readonly', 'confirm', 'full'].includes(body.permission) ? body.permission : config.ai.permission || 'confirm';
  const r = await agentInstance().run({ history: [{ role: 'user', content: text }], permission });
  audit(req, 'ai.agent.start', { text: text.slice(0, 200), permission }, r.ok ? 'ok' : r.error);
  const out = packResult(r);
  if (out.needConfirm) out.sid = saveAgentSession(r.history);
  sendJson(res, r.ok ? 200 : 502, out);
});

route('POST', '/api/ai/agent/continue', async (req, res) => {
  const body = await readBody(req);
  const s = takeAgentSession(body.sid);
  if (!s) return sendJson(res, 400, { ok: false, error: '这一步过期了（超过 30 分钟或面板重启过），把需求再说一遍' });
  const allow = !!body.allow;
  const permission = ['readonly', 'confirm', 'full'].includes(body.permission) ? body.permission : config.ai.permission || 'confirm';
  let history = s.history;
  let approved = null;
  if (allow) {
    approved = { tool: String(body.tool || ''), args: body.args || {}, thought: String(body.thought || '') };
  } else {
    history = history.concat([{ role: 'user', content: '【系统】用户拒绝了「' + String(body.tool || '') + '」这一步，别再重复它，换个办法或者问他为什么' }]);
  }
  agentSessions.delete(String(body.sid));
  const r = await agentInstance().run({ history, permission, approved });
  audit(req, 'ai.agent.continue', { allow, tool: body.tool || '' }, r.ok ? 'ok' : r.error);
  const out = packResult(r);
  if (out.needConfirm) out.sid = saveAgentSession(r.history);
  sendJson(res, r.ok ? 200 : 502, out);
});

/* ---- 面板外观（前端启动时读一次，AI 也能改） ---- */

route('GET', '/api/ui', async (req, res) => {
  sendJson(res, 200, { ok: true, ui: readUi() });
});

route('POST', '/api/ui', async (req, res) => {
  const body = await readBody(req);
  const patch = {};
  if (body.theme === 'day' || body.theme === 'night') patch.theme = body.theme;
  if (body.fontSize != null) {
    const n = Number(body.fontSize);
    if (n >= 12 && n <= 20) patch.fontSize = n;
  }
  if (body.accent && /^#[0-9a-f]{3,8}$/i.test(String(body.accent))) patch.accent = String(body.accent);
  if (!Object.keys(patch).length) return sendJson(res, 400, { ok: false, error: '没有可改的字段（theme/fontSize/accent）' });
  const next = writeUi(patch);
  audit(req, 'ui.patch', patch, 'ok');
  sendJson(res, 200, { ok: true, ui: next });
});

/* ---- 在线人数采样（近 24 小时趋势） ---- */

const STATS_FILE = path.join(DATA_DIR, 'stats.json');
const STATS_EVERY = 5 * 60 * 1000;
const STATS_KEEP_MS = 24 * 3600 * 1000;
const STATS_MAX = 288;

function readStats() {
  try {
    const s = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8'));
    return Array.isArray(s && s.points) ? s.points : [];
  } catch {
    return [];
  }
}

function writeStats(points) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STATS_FILE, JSON.stringify({ points }), 'utf8');
  } catch {
    /* 写不进去下次再试 */
  }
}

async function sampleOnline() {
  const r = await callTs('/v2/server/status', { players: true });
  if (!r.ok) return null;
  const d = r.data || {};
  const n = Number(d.playercount !== undefined ? d.playercount : (d.players || []).length) || 0;
  const now = Date.now();
  const pts = readStats()
    .filter((p) => p && typeof p.t === 'number' && p.t >= now - STATS_KEEP_MS)
    .slice(-STATS_MAX);
  pts.push({ t: now, n });
  writeStats(pts);
  return n;
}

setTimeout(() => {
  sampleOnline().catch(() => {});
}, 25000);

const STATS_TIMER = setInterval(() => {
  sampleOnline().catch(() => {});
}, STATS_EVERY);
if (STATS_TIMER.unref) STATS_TIMER.unref();

route('GET', '/api/stats/online', async (req, res) => {
  const points = readStats();
  sendJson(res, 200, {
    ok: true,
    points,
    last: points.length ? points[points.length - 1].t : 0,
    every: STATS_EVERY
  });
});

/* ---- 局域网联机：自动挑出朋友该填的那个 IP ---- */

route('GET', '/api/net/lan', async (req, res) => {
  const gamePort = Number(config.tshock.serverPort || 7777);
  const panelPort = Number(config.panelPort || 8791);
  const lan = netlan.collect({ gamePort, panelPort, publicHost: config.gameHost || config.publicHost || '' });

  // 游戏端口有没有在听，决定界面上是「现在就能连」还是「先把服务器开起来」
  let gameUp = false;
  try {
    gameUp = await netlan.portOpen(gamePort, '127.0.0.1');
  } catch {
    gameUp = false;
  }

  // 面板自己有没有放开到局域网（默认 0.0.0.0，同网段的手机 / 另一台电脑能开）
  const panelLan = String(config.panelHost || '0.0.0.0') !== '127.0.0.1' && String(config.panelHost) !== 'localhost';
  // 远程地址只给真实网卡上的内网地址：VMware / VirtualBox / Clash 那些虚拟网卡的 IP
  // 抄到手机上一定是「连接超时」，所以先挑真实内网卡，实在没有才退回全部。
  const realIps = (lan.list || []).filter((x) => !x.virtual && x.private).map((x) => x.ip);
  const ipList = realIps.length ? realIps : (lan.list || []).map((x) => x.ip);
  const panelUrls = ipList.map((ip) => `http://${ip}:${panelPort}`);

  sendJson(res, 200, {
    ok: true,
    ...lan,
    gameUp,
    panelLan,
    panelHost: config.panelHost || '0.0.0.0',
    panelPort,
    panelUrl: panelUrls[0] || `http://127.0.0.1:${panelPort}`,
    panelUrls,
    tshockBind: String((config.tshock && config.tshock.host) || '127.0.0.1')
  });
});

/* ---- 公网 IP：给界面「复制 IP」用（结果缓存 5 分钟） ---- */
route('GET', '/api/net/ip', async (req, res) => {
  let ip = '';
  try {
    ip = await online.publicIp(false);
  } catch {
    ip = '';
  }
  sendJson(res, 200, { ok: true, ip: ip || '', gameHost: config.gameHost || config.publicHost || '', publicHost: config.gameHost || config.publicHost || '' });
});

/* ---- 联机体检：端口在听没听 / 防火墙放没放 / 是不是云服务器 ---- */

/** 当前要体检哪几个端口：面板 + 当前这台实例的游戏端口（TShock 还有 REST） */
function netTargets(id) {
  const panelPort = Number(config.panelPort || 8791);
  const list = config.servers || [];
  const s = list.find((x) => x.id === (id || config.activeServer)) || list.find((x) => x.type === 'tshock') || null;
  const out = [{ kind: 'panel', port: panelPort, label: '面板' }];
  if (s) {
    const gamePort = s.type === 'vanilla' ? Number(s.port || 7778) : Number(s.serverPort || 7777);
    out.push({ kind: 'game', port: gamePort, label: s.name || s.id });
    if (s.type !== 'vanilla') {
      const rest = Number(s.restPort || 7878);
      if (rest && rest !== gamePort) out.push({ kind: 'rest', port: rest, label: 'REST' });
    }
  }
  return out;
}

route('GET', '/api/net/check', async (req, res, url) => {
  const q = (url && url.searchParams) || new URLSearchParams();
  const id = q.get('id') || '';
  const withIp = q.get('ip') !== '0';
  try {
    const data = await online.check(netTargets(id), { withIp });
    // 顺手把内网地址也带上：界面上「填给朋友」要用
    const lan = netlan.collect({
      gamePort: (data.ports.find((p) => p.kind === 'game') || {}).port || Number(config.tshock.serverPort || 7777),
      panelPort: Number(config.panelPort || 8791), publicHost: config.gameHost || config.publicHost || ''
    });
    sendJson(res, 200, { ok: true, data: { ...data, lan } });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: '体检失败：' + err.message });
  }
});

route('POST', '/api/net/open', async (req, res) => {
  const body = await readBody(req);
  const ports = Array.isArray(body.ports) && body.ports.length ? body.ports : netTargets(body.id).map((t) => t.port);
  try {
    const r = await online.openPorts(ports);
    audit(req, 'net.firewall', { ports, ok: r.ok, pending: r.pending }, r.ok ? 'ok' : 'warn');
    sendJson(res, 200, { ok: true, data: r, note: r.note });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: '放行失败：' + err.message });
  }
});

/* ---- 面板监听范围：只本机 / 整个局域网（改完要重启面板） ---- */
route('POST', '/api/panel/bind', async (req, res) => {
  const body = await readBody(req);
  const want = String(body.host || '').trim();
  const host = want === 'local' ? '127.0.0.1' : want === 'lan' ? '0.0.0.0' : '';
  if (!host) return sendJson(res, 400, { ok: false, error: 'host 只能是 local 或 lan' });
  const before = config.panelHost;
  config.panelHost = host;
  let extra = '';
  // 放开到局域网的同时必须带密码，否则谁来都能管这台服
  if (host !== '127.0.0.1' && config.panelPasswordEnabled === false) {
    config.panelPasswordEnabled = true;
    extra = '；同时帮你把面板密码打开了（局域网必须有密码）';
  }
  saveConfig();
  audit(req, 'panel.bind', { before, after: host }, 'ok');
  sendJson(res, 200, {
    ok: true,
    data: { host, lanOpen: host !== '127.0.0.1' },
    note: (before === host ? '监听范围没变' : `已改成 ${host}，重启面板后生效`) + extra
  });
});

/* ---- 面板端口的防火墙放行：远程/手机进不来时最常见的原因就是这个 ---- */
function firewallRuleName(port) {
  return '服务器控制台面板 ' + port;
}

function firewallRuleExists(port) {
  return firewallNamedRule(port);
}

/** 端口规则（我们自己加的那条） */
function firewallNamedRule(port) {
  if (process.platform !== 'win32') {
    // Linux 用 ufw 居多：没装 / 没开 / 读不到，一律当「没拦」；开了就查端口有没有 ALLOW
    // 非 root 读不到 ufw 规则，优先经受限助手读，失败再回退直跑
    try {
      let status = null;
      const helper = isRootUser() ? '' : fwHelperPath();
      if (helper) {
        try {
          status = execFileSync('sudo', ['-n', helper, 'status'], { encoding: 'utf8', timeout: 5000 });
        } catch {
          status = null;
        }
      }
      if (status === null) {
        status = execFileSync('sh', ['-c', 'ufw status 2>/dev/null'], { encoding: 'utf8', timeout: 5000 });
      }
      if (!status.trim() || /Status:\s*inactive/i.test(status)) return true;
      return new RegExp('^\\s*' + port + '(\\/tcp)?\\s+ALLOW', 'mi').test(status);
    } catch {
      return true;
    }
  }
  try {
    const out = execFileSync('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=' + firewallRuleName(port)], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000
    });
    return /是|Yes|allow/i.test(out) && /TCP/i.test(out);
  } catch {
    return false;
  }
}

route('GET', '/api/panel/firewall', async (req, res) => {
  const port = Number(config.panelPort || 8791);
  sendJson(res, 200, { ok: true, data: { port, allowed: firewallRuleExists(port) } });
});

route('POST', '/api/panel/firewall', async (req, res) => {
  const port = Number(config.panelPort || 8791);
  if (process.platform !== 'win32') {
    return sendJson(res, 200, {
      ok: true,
      data: { allowed: firewallRuleExists(port), port },
      note:
        'Linux 不用这个按钮。如果外面连不上，检查 ufw：sudo ufw allow ' +
        port +
        '/tcp（或云服务器的安全组要放行这个端口）'
    });
  }
  if (firewallRuleExists(port)) return sendJson(res, 200, { ok: true, note: '防火墙已经放行过 ' + port + ' 了', data: { allowed: true } });
  const rule = firewallRuleName(port);
  const cmd =
    `Start-Process -FilePath netsh -Verb RunAs -Wait -ArgumentList 'advfirewall firewall add rule name="${rule}" dir=in action=allow protocol=TCP localport=${port}'`;
  try {
    execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], {
      windowsHide: true,
      timeout: 90000
    });
  } catch (e) {
    return sendJson(res, 500, { ok: false, error: '没能自动放行（大概是 UAC 被拒）。手动来：以管理员身份运行命令提示符，执行 netsh advfirewall firewall add rule name="' + rule + '" dir=in action=allow protocol=TCP localport=' + port });
  }
  const allowed = firewallRuleExists(port);
  audit(req, 'panel.firewall', { port, allowed }, allowed ? 'ok' : 'unknown');
  sendJson(res, 200, {
    ok: allowed,
    data: { allowed, port },
    error: allowed ? '' : '命令跑完了但没读到规则，可能被安全软件拦了'
  });
});

/* ---- 接入真实服务器（TShock 接入向导） ---- */

function tshockCfgPath(dir) {
  return path.join(dir, 'tshock', 'config.json');
}

/* 长期令牌：把令牌写进 TShock 的 ApplicationRestTokens，
   这样游戏重启后令牌依然有效，面板不用重新连接。
   只写本机能找到的 config.json；找不到就把配置片段交回前端让用户手动粘贴。
   令牌明文不进日志/审计。 */
function longTermCfgCandidates(dirHint) {
  const dirs = [];
  const add = (d) => { if (d && !dirs.includes(d)) dirs.push(d); };
  add(String(dirHint || '').trim());
  const act = activeServerOf(config);
  if (act) { add(act.dataDir); add(act.dir); }
  add(config.tshock.dir);
  return dirs.map((d) => tshockCfgPath(d));
}
function longTermSnippet(token, username) {
  return JSON.stringify({ ApplicationRestTokens: { [token]: { Username: username || 'superadmin', UserGroupName: 'superadmin' } } }, null, 2);
}
function writeLongTermToken(token, username, dirHint) {
  if (!token) return { ok: false, error: '还没有令牌，先点「连接并保存」换一个' };
  let lastErr = '';
  for (const p of longTermCfgCandidates(dirHint)) {
    if (!fs.existsSync(p)) continue;
    try {
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      const s = j.Settings || j;
      if (!s.ApplicationRestTokens || typeof s.ApplicationRestTokens !== 'object' || Array.isArray(s.ApplicationRestTokens)) s.ApplicationRestTokens = {};
      if (s.ApplicationRestTokens[token]) return { ok: true, already: true, configPath: p };
      const backup = `${p}.bak-${Date.now()}`;
      fs.copyFileSync(p, backup);
      s.ApplicationRestTokens[token] = { Username: username || 'superadmin', UserGroupName: 'superadmin' };
      fs.writeFileSync(p, JSON.stringify(j, null, 2), 'utf8');
      try { fs.chmodSync(p, 0o600); } catch {}
      return { ok: true, already: false, configPath: p, backup };
    } catch (err) { lastErr = err.message; }
  }
  return {
    ok: false,
    error: lastErr ? `自动写入失败：${lastErr}` : '没找到本机的 tshock/config.json（服务器可能在另一台机器上），请把下面片段手动粘进那台机器的 tshock/config.json',
    snippet: longTermSnippet(token, username)
  };
}
function currentLongTermState() {
  const token = config.tshock.token || '';
  if (!token) return false;
  for (const p of longTermCfgCandidates('')) {
    try {
      if (!fs.existsSync(p)) continue;
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      const s = j.Settings || j;
      if (s.ApplicationRestTokens && s.ApplicationRestTokens[token]) return true;
    } catch {}
  }
  return false;
}

route('GET', '/api/tshock/detect', async (req, res, url) => {
  const dir = String(url.searchParams.get('dir') || config.tshock.dir || '').trim();
  if (!dir) return sendJson(res, 400, { ok: false, error: '先填 TShock 服务器根目录（有 TShock.Server.exe 那层）' });
  const p = tshockCfgPath(dir);
  if (!fs.existsSync(p)) {
    return sendJson(res, 404, {
      ok: false,
      dir,
      configPath: p,
      error: '没找到 tshock\\config.json，说明这服还没成功启动过一次。先双击 TShock.Server.exe 跑一次，让它生成配置。'
    });
  }
  let j;
  try {
    j = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: 'config.json 解析失败：' + err.message });
  }
  const s = j.Settings || j;
  sendJson(res, 200, {
    ok: true,
    dir,
    configPath: p,
    restEnabled: !!s.RestApiEnabled,
    restPort: Number(s.RestApiPort || 7878),
    serverPort: Number(s.ServerPort || 7777),
    maxReq: s.RestApiMaxRequestsPerSecond || '',
    nested: !!j.Settings,
    worldsExists: fs.existsSync(path.join(dir, 'Worlds')),
    pluginsExists: fs.existsSync(path.join(dir, 'ServerPlugins')),
    pluginsCount: fs.existsSync(path.join(dir, 'ServerPlugins'))
      ? fs.readdirSync(path.join(dir, 'ServerPlugins')).filter((f) => f.toLowerCase().endsWith('.dll')).length
      : 0
  });
});

route('POST', '/api/tshock/enable-rest', async (req, res) => {
  const body = await readBody(req);
  const dir = String(body.dir || config.tshock.dir || '').trim();
  const port = Number(body.port || 7878);
  if (!dir) return sendJson(res, 400, { ok: false, error: '先填 TShock 服务器根目录' });
  const p = tshockCfgPath(dir);
  if (!fs.existsSync(p)) return sendJson(res, 404, { ok: false, error: `没找到 ${p}，服务器还没启动过` });
  let j;
  try {
    j = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: 'config.json 解析失败：' + err.message });
  }
  const backup = `${p}.bak-${Date.now()}`;
  fs.copyFileSync(p, backup);
  const s = j.Settings || j;
  const before = { RestApiEnabled: s.RestApiEnabled, RestApiPort: s.RestApiPort };
  s.RestApiEnabled = true;
  s.RestApiPort = port;
  fs.writeFileSync(p, JSON.stringify(j, null, 2), 'utf8');
  config.tshock.dir = dir;
  config.tshock.restPort = port;
  saveConfig();
  audit(req, 'tshock.enableRest', { dir, port, before }, 'ok');
  sendJson(res, 200, {
    ok: true,
    configPath: p,
    backup,
    port,
    note: '改好了。重启 TShock 服务器才生效（重启命令：/off 再启动，或直接关窗口再开）。'
  });
});

route('POST', '/api/tshock/connect', async (req, res) => {
  const body = await readBody(req);
  const host = String(body.host || '127.0.0.1').trim();
  const port = Number(body.port || 7878);
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  if (!username || !password) return sendJson(res, 400, { ok: false, error: '要填 TShock 账号和密码（一般是 superadmin）' });

  let token = '';
  try {
    const u = `http://${host}:${port}/v2/token/create?username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;
    const r = await fetch(u, { headers: { 'User-Agent': 'tshock-plaza' }, signal: AbortSignal.timeout(10000) });
    const text = await r.text();
    if (r.status === 401) return sendJson(res, 400, { ok: false, error: '账号或密码不对' });
    if (!r.ok) return sendJson(res, 502, { ok: false, error: `TShock 返回 HTTP ${r.status}：${text.slice(0, 120)}` });
    let j = null;
    try {
      j = JSON.parse(text);
    } catch {
      /* ignore */
    }
    token = (j && (j.token || (j.response && j.response.token))) || '';
    if (!token) return sendJson(res, 502, { ok: false, error: '没拿到 token，返回内容是：' + text.slice(0, 160) });
  } catch (err) {
    const code = (err && err.cause && err.cause.code) || '';
    const raw = `${code} ${err && err.message ? err.message : ''}`;
    const m = /ECONNREFUSED|fetch failed/i.test(raw)
      ? `连不上 ${host}:${port}。要么服务器没启动，要么 REST 没开（tshock/config.json 里 RestApiEnabled 得是 true），要么端口不对`
      : /TimeoutError|ETIMEDOUT|timeout/i.test(raw)
      ? `连 ${host}:${port} 超时，检查端口和防火墙`
      : /ENOTFOUND|EAI_AGAIN/i.test(raw)
      ? `域名或 IP 解析不到：${host}`
      : raw.trim();
    return sendJson(res, 502, { ok: false, error: m });
  }

  config.tshock.host = host;
  config.tshock.restPort = port;
  config.tshock.token = token;
  // 记住账号（密码做一层 base64，只是别让 config.json 直接明文摆着），
  // 之后服务器重启，面板自己就能换新令牌，不用你再来点一次。
  config.tshock.user = username;
  config.tshock.secret = Buffer.from(password, 'utf8').toString('base64');
  config.tshock.mode = 'live';
  if (config.tshock.dir) {
    const w = path.join(config.tshock.dir, 'Worlds');
    const pg = path.join(config.tshock.dir, 'ServerPlugins');
    if (!config.paths.worlds && fs.existsSync(w)) config.paths.worlds = w;
    if (!config.paths.plugins && fs.existsSync(pg)) config.paths.plugins = pg;
  }
  saveConfig();
  let longTerm = null;
  if (body.longTerm) {
    longTerm = writeLongTermToken(token, username, body.dir);
    audit(req, 'tshock.longTermToken', { ok: !!longTerm.ok, already: !!longTerm.already }, longTerm.ok ? 'ok' : 'fail');
  }
  audit(req, 'tshock.connect', { host, port, username }, 'ok');

  const st = await client.call('/v2/server/status', { players: 'true', rules: 'true' });
  sendJson(res, 200, {
    ok: true,
    token: token.slice(0, 8) + '…',
    tokenFull: false,
    status: st.ok ? (st.data && st.data.name) || '已连接' : '拿到 token 但读状态失败：' + (st.error || ''),
    longTerm,
    dotnet: true
  });
});

route('POST', '/api/tshock/long-term-token', async (req, res) => {
  const body = await readBody(req);
  const token = config.tshock.token || '';
  if (!token) return sendJson(res, 400, { ok: false, error: '还没有令牌。先在上面填 TShock 账号密码，点「连接并保存」换一个令牌，再设为长期。' });
  const username = String(body.username || config.tshock.user || 'superadmin').trim() || 'superadmin';
  const r = writeLongTermToken(token, username, body.dir);
  audit(req, 'tshock.longTermToken', { ok: !!r.ok, already: !!r.already }, r.ok ? 'ok' : 'fail');
  sendJson(res, 200, { ok: true, longTerm: r });
});


/* 首次使用：一键创建服主账号（本地实例直接写 tshock.sqlite）。
   新用户没跑过 /setup 就没有管理员账号，面板换不到令牌。
   面板已登录（密码保护）才允许调用；密码只以 BCrypt 哈希落库，
   明文不进日志/审计。远程实例找不到本地 DB 时返回 remote 标记，
   前端改走 /setup 步骤说明。 */
function localTshockDbPath(dirHint) {
  const dirs = [];
  const add = (d) => { if (d && !dirs.includes(d)) dirs.push(d); };
  add(String(dirHint || '').trim());
  const act = activeServerOf(config);
  if (act) { add(act.dataDir); add(act.dir); }
  add(config.tshock.dir);
  for (const d of dirs) {
    const p = path.join(d, 'tshock', 'tshock.sqlite');
    try { if (fs.existsSync(p)) return p; } catch {}
  }
  return '';
}
function runPythonJson(script, payload) {
  return new Promise((resolve) => {
    const tryBin = (bin, next) => {
      let out = '', err = '';
      let child;
      try { child = execFile(bin, ['-c', script], { timeout: 30000, windowsHide: true }); }
      catch (e) { return next ? next() : resolve({ ok: false, error: String(e.message || e) }); }
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { err += d; });
      child.on('error', () => { if (next) next(); else resolve({ ok: false, error: '这台机器上没有可用的 python3，无法一键创建。请按下面 /setup 步骤手动设管理员。' }); });
      child.on('close', () => {
        try { resolve(JSON.parse(out.trim().split('\n').pop())); }
        catch { resolve({ ok: false, error: '创建失败：' + (err.trim().slice(0, 200) || out.trim().slice(0, 200) || '无输出') }); }
      });
      child.stdin.end(JSON.stringify(payload));
    };
    tryBin('python3', () => tryBin('python', null));
  });
}
const CREATE_OWNER_PY = `
import sys, json, sqlite3, shutil, time, os
d = json.load(sys.stdin)
db_path, username, password, reset = d["db"], d["username"], d["password"], bool(d.get("reset"))
try:
    import crypt
    h = crypt.crypt(password, crypt.mksalt(crypt.METHOD_BLOWFISH))
    if not h or not h.startswith("$2"):
        raise RuntimeError("bcrypt unavailable")
except Exception:
    print(json.dumps({"ok": False, "error": "这台机器的 python 没有 BCrypt 支持，无法一键创建。请按 /setup 步骤手动设管理员。"})); sys.exit(0)
db = sqlite3.connect(db_path, timeout=5)
try:
    if not db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='Users'").fetchone():
        print(json.dumps({"ok": False, "error": "账号库还没生成：先启动一次游戏服务器，再回来一键创建。"})); sys.exit(0)
    groups = []
    try: groups = [r[0] for r in db.execute("SELECT GroupName FROM GroupList")]
    except Exception: pass
    group = "superadmin" if "superadmin" in groups else ("owner" if "owner" in groups else "superadmin")
    row = db.execute("SELECT ID, Usergroup FROM Users WHERE Username = ? COLLATE NOCASE", (username,)).fetchone()
    if row and not reset:
        print(json.dumps({"ok": False, "code": "exists", "group": row[1],
          "error": "账号 " + username + " 已存在（权限组 " + str(row[1]) + "）。记得密码就直接点「连接并保存」；忘了就确认重置。"})); sys.exit(0)
    shutil.copy2(db_path, db_path + ".bak-" + str(int(time.time())))
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    if row:
        db.execute("UPDATE Users SET Password = ?, Usergroup = ?, UUID = '' WHERE ID = ?", (h, group, row[0]))
        action = "reset"
    else:
        db.execute("INSERT INTO Users (Username, Password, UUID, Usergroup, Registered, LastAccessed, KnownIPs) VALUES (?, ?, '', ?, ?, ?, '')",
                   (username, h, group, now, now))
        action = "created"
    db.commit()
    try: os.chmod(db_path, 0o600)
    except Exception: pass
    print(json.dumps({"ok": True, "action": action, "group": group}))
finally:
    db.close()
`;
route('POST', '/api/tshock/create-owner', async (req, res) => {
  const body = await readBody(req);
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  if (!/^[^\s\/\\]{1,32}$/.test(username)) return sendJson(res, 400, { ok: false, error: '账号名 1-32 位，不能有空格或斜杠' });
  if (password.length < 4) return sendJson(res, 400, { ok: false, error: '密码至少 4 位，建议设强一点' });
  const dbPath = localTshockDbPath(body.dir);
  if (!dbPath) {
    return sendJson(res, 404, {
      ok: false, remote: true,
      error: '面板这台机器上找不到游戏的账号库（服务器可能在另一台机器上），没法一键创建。按 /setup 步骤在游戏里设管理员，再回来填账号密码连接。'
    });
  }
  const r = await runPythonJson(CREATE_OWNER_PY, { db: dbPath, username, password, reset: !!body.reset });
  audit(req, 'tshock.createOwner', { username, action: r.action || '', code: r.code || '' }, r.ok ? 'ok' : 'fail');
  sendJson(res, r.ok ? 200 : 400, r.ok
    ? { ok: true, username, group: r.group, action: r.action, note: '服主账号已' + (r.action === 'reset' ? '重置' : '创建') + '。接着点「连接并保存」换令牌；若提示账号不对，重启一次游戏服务器再连。' }
    : r);
});

/* 默认腐竹：用户在「账号」页自己输入名字和密码设置。
   只存 BCrypt 哈希（data/owner-account.json，0600，source:'panel'），
   并从本机任一现有账号库克隆出精简模板库（只含权限组 + 腐竹账号），
   新建 TShock 实例时自动预置。已有世界的账号不改动。 */
function findAnyLocalTshockDb() {
  const dirs = [];
  const add = (d) => { if (d && !dirs.includes(d)) dirs.push(d); };
  for (const srv of config.servers || []) { add(srv.dataDir); add(srv.dir); }
  add(config.tshock.dir);
  for (const d of dirs) {
    const p = path.join(d, 'tshock', 'tshock.sqlite');
    try { if (fs.existsSync(p)) return p; } catch {}
  }
  return '';
}
const SET_DEFAULT_OWNER_PY = `
import sys, json, sqlite3, time, os
d = json.load(sys.stdin)
data_dir, username, password, source_db = d["dataDir"], d["username"], d["password"], d.get("sourceDb") or ""
try:
    import crypt
    h = crypt.crypt(password, crypt.mksalt(crypt.METHOD_BLOWFISH))
    if not h or not h.startswith("$2"):
        raise RuntimeError("bcrypt unavailable")
except Exception:
    print(json.dumps({"ok": False, "error": "这台机器的 python 没有 BCrypt 支持，无法保存默认腐竹。"})); sys.exit(0)
os.makedirs(data_dir, exist_ok=True)
tpl = {"username": username, "group": "owner", "passwordHash": h, "source": "panel",
       "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
json_path = os.path.join(data_dir, "owner-account.json")
with open(json_path, "w") as f:
    json.dump(tpl, f, indent=2)
os.chmod(json_path, 0o600)
template_db = False
if source_db and os.path.exists(source_db):
    tmp_path = os.path.join(data_dir, "owner-template.sqlite.tmp")
    final_path = os.path.join(data_dir, "owner-template.sqlite")
    try:
        src = sqlite3.connect("file:" + source_db + "?mode=ro", uri=True, timeout=5)
        dst = sqlite3.connect(tmp_path)
        try:
            src.backup(dst)
            tables = [r[0] for r in dst.execute("SELECT name FROM sqlite_master WHERE type='table'")]
            for t in tables:
                if t not in ("GroupList", "sqlite_sequence"):
                    dst.execute('DELETE FROM "' + t + '"')
            try:
                dst.execute("DELETE FROM sqlite_sequence")
            except Exception:
                pass
            if not dst.execute("SELECT 1 FROM GroupList WHERE GroupName='owner'").fetchone():
                dst.execute("INSERT INTO GroupList (GroupName, Parent, Commands, ChatColor, Prefix, Suffix) VALUES ('owner', '', '', '255,070,070', '[腐竹] ', '')")
            now = time.strftime("%Y-%m-%d %H:%M:%S")
            dst.execute("INSERT INTO Users (Username, Password, UUID, Usergroup, Registered, LastAccessed, KnownIPs) VALUES (?, ?, '', 'owner', ?, ?, '')",
                        (username, h, now, now))
            try:
                dst.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_nocase ON Users(Username COLLATE NOCASE)")
            except Exception:
                pass
            dst.commit()
            dst.execute("VACUUM")
            dst.commit()
        finally:
            dst.close(); src.close()
        os.chmod(tmp_path, 0o600)
        os.replace(tmp_path, final_path)
        os.chmod(final_path, 0o600)
        template_db = True
    except Exception:
        try: os.remove(tmp_path)
        except Exception: pass
print(json.dumps({"ok": True, "username": username, "templateDb": template_db}))
`;
route('GET', '/api/owner/default', async (req, res) => {
  sendJson(res, 200, { ok: true, ...ownerAccount.defaultStatus(DATA_DIR) });
});
route('POST', '/api/owner/default', async (req, res) => {
  const body = await readBody(req);
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  if (!/^[^\s\/\\]{1,32}$/.test(username)) return sendJson(res, 400, { ok: false, error: '腐竹名字 1-32 位，不能有空格或斜杠' });
  if (password.length < 4) return sendJson(res, 400, { ok: false, error: '密码至少 4 位，建议设强一点' });
  const r = await runPythonJson(SET_DEFAULT_OWNER_PY, {
    dataDir: DATA_DIR, username, password, sourceDb: findAnyLocalTshockDb()
  });
  audit(req, 'owner.default.set', { username, templateDb: !!r.templateDb }, r.ok ? 'ok' : 'fail');
  sendJson(res, r.ok ? 200 : 400, r.ok
    ? { ok: true, ...ownerAccount.defaultStatus(DATA_DIR),
        note: '默认腐竹已保存。新建 TShock 实例会自动带上；已有世界的账号不变。' +
          (r.templateDb ? '' : '本机还没有账号库可克隆模板，新实例首次启动生成账号库后会自动补上。') }
    : r);
});
route('POST', '/api/owner/default/clear', async (req, res) => {
  const st = ownerAccount.clearDefault(DATA_DIR);
  audit(req, 'owner.default.clear', {}, 'ok');
  sendJson(res, 200, { ok: true, ...st, note: '默认腐竹已清除，新建实例不再自动带。已有世界账号不受影响。' });
});

route('POST', '/api/tshock/refresh', async (req, res) => {
  const r = await refreshToken();
  audit(req, 'tshock.refresh', {}, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 400, r.ok ? { ok: true, note: '令牌已续上' } : { ok: false, error: r.error });
});

route('POST', '/api/tshock/mode', async (req, res) => {
  const body = await readBody(req);
  const mode = body.mode === 'demo' ? 'demo' : 'live';
  config.tshock.mode = mode;
  saveConfig();
  audit(req, 'tshock.mode', { mode }, 'ok');
  sendJson(res, 200, { ok: true, mode });
});

/* ---- 设置 ---- */
/* 游戏域名：玩家在游戏里填的地址，与面板域名分开存。
   保存时 gameHost 与旧字段 publicHost 同步，旧配置只有 publicHost 也能直接用。 */
route('POST', '/api/settings/game-host', async (req, res) => {
  const body = await readBody(req);
  const raw = String(body.gameHost ?? body.publicHost ?? '').trim();
  const cleaned = cleanHost(raw);
  if (raw && !cleaned) return sendJson(res, 400, { ok: false, error: '游戏域名格式不对：填域名或公网 IP 就行，不要带 http:// 和端口，例如 example.com' });
  config.gameHost = cleaned;
  config.publicHost = cleaned;
  saveConfig();
  audit(req, 'settings.gameHost', { gameHost: cleaned }, 'ok');
  sendJson(res, 200, { ok: true, gameHost: cleaned, publicHost: cleaned });
});

/* 自动放行端口三档：使用者先选，面板才放行。保存后立刻对账一轮，
   新选中的在跑端口放行、取消选择的自动规则收回（只删带注释的自家规则）。 */
route('POST', '/api/settings/auto-firewall-ports', async (req, res) => {
  const body = await readBody(req);
  const mode = String(body.mode || '');
  if (!['none', 'selected', 'all'].includes(mode)) {
    return sendJson(res, 400, { ok: false, error: 'mode 只能是 none / selected / all' });
  }
  const raw = body.ports === undefined ? [] : body.ports;
  if (!Array.isArray(raw) || raw.length > 20) {
    return sendJson(res, 400, { ok: false, error: 'ports 必须是最多 20 个端口的数组' });
  }
  const ports = [];
  for (const v of raw) {
    if (!Number.isInteger(v) || v < 1 || v > 65535) {
      return sendJson(res, 400, { ok: false, error: '端口必须是 1-65535 的整数：' + JSON.stringify(v) });
    }
    if (!ports.includes(v)) ports.push(v);
  }
  ports.sort((a, b) => a - b);
  config.autoFirewallMode = mode;
  config.autoFirewallPorts = ports;
  saveConfig();
  audit(req, 'settings.autoFirewall', { mode, ports }, 'ok');
  let reconcile = null;
  try { reconcile = await firewallReconcile('设置保存'); } catch (e) { reconcile = { ok: false, note: e.message }; }
  sendJson(res, 200, { ok: true, mode, ports, reconcile });
});

route('POST', '/api/settings/paths', async (req, res) => {
  const body = await readBody(req);
  const oldRoot = serverRootDir();
  let newRoot = oldRoot;
  if (body.rootDir !== undefined && String(body.rootDir).trim()) {
    const raw = String(body.rootDir).trim();
    newRoot = fsRealLoose(path.isAbsolute(raw) ? raw : path.resolve(ROOT, raw));
    let st = null;
    try { st = fs.statSync(newRoot); } catch {}
    if (!st || !st.isDirectory()) return sendJson(res, 400, { ok: false, error: `服务器根目录不存在或不是文件夹：${raw}` });
    if (newRoot === path.parse(newRoot).root) return sendJson(res, 400, { ok: false, error: '不能把整个文件系统根目录设为服务器根目录，选一个具体文件夹' });
    if (fsInside(fsReal(ROOT), newRoot)) return sendJson(res, 400, { ok: false, error: '不能把面板自己的目录设为服务器根目录' });
    try { fs.accessSync(newRoot, fs.constants.W_OK); } catch { return sendJson(res, 400, { ok: false, error: `服务器根目录不可写：${newRoot}` }); }
  }
  const rootChanged = newRoot !== oldRoot;
  const defaults = { worlds: path.join(newRoot, 'data', 'worlds'), players: path.join(newRoot, 'data', 'players') };
  const next = { ...config.paths };
  for (const key of ['worlds', 'players', 'plugins']) {
    if (body[key] === undefined) {
      // 换了根目录、旧存档位置落在新根外面时，自动回到新根下的默认位置
      if (rootChanged && next[key] && !fsInside(newRoot, fsRealLoose(next[key]))) {
        next[key] = key === 'plugins' ? '' : defaults[key];
      }
      continue;
    }
    const raw = String(body[key]).trim();
    if (!raw) {
      next[key] = key === 'plugins' ? '' : defaults[key];
      continue;
    }
    const abs = fsRealLoose(path.isAbsolute(raw) ? raw : path.resolve(ROOT, raw));
    if (!fsInside(newRoot, abs) || fsInside(fsReal(ROOT), abs)) {
      // 换根时表单里还带着旧位置：不报错，自动回到默认位置
      if (rootChanged && abs === fsRealLoose(config.paths[key] || '')) {
        next[key] = key === 'plugins' ? '' : defaults[key];
        continue;
      }
      return sendJson(res, 403, { ok: false, code: 'OUT_OF_SCOPE', error: `${key === 'worlds' ? '世界' : key === 'players' ? '人物' : '插件'}目录只能放在服务器根目录（${newRoot}）里面，留空则用默认位置` });
    }
    try { fs.mkdirSync(abs, { recursive: true }); } catch (e) {
      return sendJson(res, 400, { ok: false, error: `目录建不了：${abs}（${e.message}）` });
    }
    try { fs.accessSync(abs, fs.constants.W_OK); } catch {
      return sendJson(res, 400, { ok: false, error: `目录不可写：${abs}` });
    }
    next[key] = abs;
  }
  config.rootDir = newRoot;
  config.paths = next;
  saveConfig();
  audit(req, 'settings.paths', { rootDir: config.rootDir, ...config.paths }, 'ok');
  sendJson(res, 200, { ok: true, rootDir: config.rootDir, paths: config.paths, defaultPaths: defaults });
});

route('GET', '/api/audit', async (req, res, url) => {
  const limit = Number(url.searchParams.get('limit')) || 200;
  sendJson(res, 200, { ok: true, logs: readAudit(Math.min(limit, 1000)) });
});

/* ------------------------------------------------------------------ */
/* 静态文件                                                            */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

const _staticCache=new Map();
function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { res.writeHead(400); return res.end('bad request'); }
  if (rel === '/' || rel === '') rel = '/index.html';
  const full = path.join(PUBLIC_DIR, path.normalize(rel));
  if (full !== PUBLIC_DIR && !full.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end('forbidden');
  }
  fs.readFile(full, (err, data) => {
    if (err) {
      // 带扩展名的静态文件缺失就如实 404，别回首页 HTML 让脚本静默失效
      if (path.extname(rel)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('not found');
      }
      // 单页应用兜底
      fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, html) => {
        if (e2) {
          res.writeHead(404);
          return res.end('not found');
        }
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store, no-cache, must-revalidate' });
        res.end(html);
      });
      return;
    }
    const ext = path.extname(full).toLowerCase();
    const versioned = /[?&]v=/.test(req.url||'');
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-store' : versioned ? 'public, max-age=31536000, immutable' : 'public, max-age=86400' };
    /* 校验器：无 ETag/Last-Modified 时缓存过期只能整包重下（app.js gzip 约104KB）。
       弱 ETag 用 size+mtime（同一 URL 有 gzip/identity 两种表示，弱比较才正确）；
       If-None-Match 优先于 If-Modified-Since（RFC 9110 13.1.3），命中回 304 空体。 */
    if (ext !== '.html') {
      let mt = 0;
      try { mt = fs.statSync(full).mtimeMs; } catch { mt = 0; }
      const etag = 'W/"' + data.length + '-' + Math.floor(mt) + '"';
      headers['ETag'] = etag;
      headers['Vary'] = 'Accept-Encoding';
      if (mt) headers['Last-Modified'] = new Date(Math.floor(mt / 1000) * 1000).toUTCString();
      const inm = req.headers['if-none-match'];
      const ims = req.headers['if-modified-since'];
      let notModified = false;
      if (inm !== undefined) {
        const strip = (t) => t.trim().replace(/^W\//, '');
        notModified = inm.trim() === '*' || inm.split(',').map(strip).includes(strip(etag));
      } else if (ims !== undefined && mt) {
        const since = Date.parse(ims);
        notModified = !Number.isNaN(since) && Math.floor(mt / 1000) * 1000 <= since;
      }
      if (notModified) { res.writeHead(304, headers); return res.end(); }
    }
    if ((req.headers['accept-encoding']||'').includes('gzip') && data.length > 1024) {
      /* key 里带 mtime：只按「路径+字节数」缓存时，改文件但长度没变（比如 v=10 改 v=11
         这种）会一直吐旧内容，改完以为没生效，排查半天。 */
      let mt = 0;
      try { mt = fs.statSync(full).mtimeMs; } catch { mt = 0; }
      const key=full+':'+data.length+':'+mt;
      let gz=_staticCache.get(key);
      if(!gz){ gz=require('zlib').gzipSync(data,{level:6}); if(_staticCache.size>60)_staticCache.clear(); _staticCache.set(key,gz); }
      headers['Content-Encoding'] = 'gzip';
      res.writeHead(200, headers);
      return res.end(gz);
    }
    res.writeHead(200, headers);
    res.end(data);
  });
}

/* ------------------------------------------------------------------ */
/* 服务                                                                */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (!pathname.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      return res.end();
    }
    return serveStatic(req, res, pathname);
  }

  // CSRF：写请求带 Origin 且与 Host 不一致直接拒（同源请求 Origin 必然一致）
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin) {
    let originHost = '';
    try { originHost = new URL(req.headers.origin).host; } catch { originHost = 'invalid'; }
    if (originHost !== req.headers.host) {
      return sendJson(res, 403, { ok: false, error: '跨站请求已被拒绝' });
    }
  }
  const handler = routes.find((r) => r.method === req.method && r.pathname === pathname);
  if (!handler) return sendJson(res, 404, { ok: false, error: `接口不存在: ${pathname}` });

  /* 参观模式（没登录只读）：没输密码也能把各个页面先看看，但只能看，改不了。
     只读接口（GET/HEAD）放行，敏感只读接口（GUEST_DENY）和所有写接口一律 401 needLogin，
     让前端提示「先登录」；登录后拿到会话就照常走。 */
  if (handler.auth && passwordOn() && !getSession(req)) {
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    // 参观模式：真实数据接口回演示数据，界面能看、真数据不外露
    if (isRead) {
      const demoData = guestDemo(pathname, url);
      if (demoData) return sendJson(res, 200, demoData);
    }
    // force=1 会触发对外请求/刷缓存，参观模式不许
    const forceGuest = isRead && url.searchParams.get('force') === '1' && (pathname === '/api/store' || pathname === '/api/update/check');
    if (forceGuest || !(isRead && !GUEST_DENY.has(pathname))) {
      audit(req, 'guest.block', { method: req.method, path: pathname }, 'needLogin');
      return sendJson(res, 401, {
        ok: false,
        error: isRead
          ? '这个页面要登录后才能看。点右上角「登录」输入面板密码。'
          : '参观模式只能看，不能改。先点右上角「登录」输入面板密码。',
        needLogin: true,
        guest: true
      });
    }
  }

  // 首次使用还没设置自己的密码：登录后只放行改密码/看信息/退出，设完才能用其他功能。
  // 参观模式（未登录）不受影响，上面已按演示数据处理。
  if (passwordOn() && !config.panelPasswordSet && getSession(req)) {
    const allow = ['/api/password', '/api/info', '/api/logout', '/api/password/state', '/api/edition', '/api/ui'];
    if (!allow.includes(pathname)) {
      return sendJson(res, 403, { ok: false, error: '第一次使用，先设置你自己的面板密码', mustSetPassword: true });
    }
  }

  // 滑动续期刷新 cookie（getSession 已顺延服务端过期时间）
  const sess = getSession(req);
  if (sess && sess.renewCookie) {
    const rec = sessions.get(sess.key);
    if (rec) rec.renewCookie = false;
    res.setHeader('Set-Cookie', `plaza_sid=${sess.sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL / 1000}` + (isHttpsReq(req) ? '; Secure' : ''));
  }
  try {
    await handler.handler(req, res, url);
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err && err.message ? err.message : '服务器内部错误' });
  }
});

function listen(port, attempt = 0) {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && attempt < 10) {
      listen(port + 1, attempt + 1);
    } else {
      console.error('启动失败：', err.message);
      process.exit(1);
    }
  });
  server.listen(port, config.panelHost, () => {
    const addr = `http://127.0.0.1:${port}`;
    const line = '─'.repeat(58);
    console.log(line);
    console.log('  服务器控制台 · 泰拉瑞亚 TShock 管理面板  v' + VERSION);
    console.log(line);
    console.log('  面板地址   ' + addr);
    if (config.panelHost !== '127.0.0.1') {
      // 远程管理地址：手机 / 另一台电脑直接开这个
      let urls = [];
      try {
        const lan = netlan.collect({ gamePort: config.tshock.serverPort, panelPort: port, publicHost: config.gameHost || config.publicHost || '' });
        const real = (lan.list || []).filter((x) => !x.virtual && x.private);
        urls = (real.length ? real : lan.list || []).map((x) => `http://${x.ip}:${port}`);
      } catch {
        /* 网卡读不到就算了 */
      }
      console.log('  远程地址   ' + (urls.length ? urls.join('   ') : '没读到局域网 IP'));
      console.log('  监听范围   ' + config.panelHost + '（同网段设备可访问；进不来先看防火墙有没有放行 ' + port + '）');
    }
    // 密码只在交互终端显示；systemd/journal 等非 TTY 输出打码，避免明文进日志
    console.log('  访问密码   ' + (process.stdout.isTTY ? config.panelPassword : '********（已设置，见 config.json）') + (config.panelPasswordSet ? '   （改 config.json 里 panelPassword）' : '   （第一次使用：用这个临时密码登录后，会强制弹出设置你自己的密码）'));
    console.log('  运行模式   ' + (currentMode() === 'demo' ? '演示模式（无真实服务器，数据是假的）' : '真实服务器'));
    console.log('  TShock     ' + config.tshock.host + ':' + config.tshock.restPort + (config.tshock.token ? '（令牌已配置）' : '（还没配令牌）'));
    console.log('  存档目录   世界：' + (config.paths.worlds || '未设置'));
    console.log('             角色：' + (config.paths.players || '未设置'));
    console.log(line);
    console.log('  关闭这个窗口 = 关闭面板，游戏服务器不受影响');
    console.log(line);
  });
}

// 面板原生插件（worker 线程）：启动时把启用中的拉起来，退出时收尸
try {
  initPanelPlugins();
  builtinPlugins = createBuiltinPlugins({
    dataDir: DATA_DIR,
    log: logLine,
    sendBroadcast: (msg) => (currentMode() === "demo" ? Promise.resolve(demo.broadcast({ msg })) : callTs("/v2/server/broadcast", { msg })),
  });
} catch (e) {
  logLine('panelplugin.init', (e && e.message) || String(e));
}
process.on('exit', () => {
  try {
    if (panelPlugins) panelPlugins.stopAll();
  } catch {
    /* 退出阶段别抛 */
  }
});

/* 反代(Tailscale DERP)往返高:延长 keep-alive 让 Caddy 复用上游连接,免每轮询重握手 */
server.keepAliveTimeout = 60000;
server.headersTimeout = 65000;
listen(config.panelPort);

/* 会话过期清理 */
setInterval(() => {
  const now = Date.now();
  let changed = false;
  for (const [key, s] of sessions) if (s.expires < now) { sessions.delete(key); changed = true; }
  if (changed) saveSessions();
}, 10 * 60 * 1000).unref();
