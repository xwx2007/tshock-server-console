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
const { fetchPublic, isPrivateIp, assertNotPrivateUrl } = require('./lib/ssrf');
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
const sentry = require('./lib/sentry');
const charadminAdapter = require('./lib/charadmin-adapter');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const CONFIG_PATH = path.join(ROOT, 'config.json');
const AUDIT_PATH = path.join(DATA_DIR, 'audit.log');
const VERSION = require('./package.json').version; // 版本单源：只改 package.json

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
  try { sentry.captureException(e, { tags: { kind: 'uncaughtException' } }); } catch {}
  try {
    console.error('[未捕获异常，已记录并继续运行]', e && e.message);
  } catch {
    /* ignore */
  }
});
process.on('unhandledRejection', (e) => {
  logLine('reject', (e && (e.stack || e.message)) || String(e));
  try { sentry.captureException(e instanceof Error ? e : new Error(String(e)), { tags: { kind: 'unhandledRejection' } }); } catch {}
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

/* 占位/常见弱密码：示例值和人人能猜的都不许当面板密码（首启随机临时密码顶替，
   设置密码接口直接拒收）。比对不分大小写、去首尾空格。 */
const PLACEHOLDER_PASSWORDS = new Set(['', '换成你自己的密码', '换成你自己的', '改成你自己的强密码',
  '改成你自己的密码', '改成你自己的', '请改成你自己的密码', '请换成你自己的密码', '示例密码',
  '你的密码', '强密码', 'change-me', 'changeme', 'change_me', 'change-this-password',
  'your-password', 'your_password', 'yourpassword', 'set-a-strong-password', 'strong-password',
  'please-change-me', 'please-change', 'example-password', 'sample-password', 'placeholder',
  'password', 'password123', 'admin', 'admin123', 'administrator', 'letmein', 'default',
  '123456', '12345678', '123456789', '1234567890', '111111', '000000', 'qwerty', 'abc123',
  'terraria', 'tshock', 'panel', 'test', 'demo', 'root', 'user', '123456789a', 'a123456789']);
function isPlaceholderPassword(pw) {
  const v = String(pw || '').trim().toLowerCase();
  if (PLACEHOLDER_PASSWORDS.has(v)) return true;
  // 示例文案类：只要是「改成/换成…密码」这种说明书口吻，一律不当真密码
  return /^(改成|换成|请改|请换|设置|输入).{0,12}密码$/.test(v) || /^change[-_ ]?(me|this|your)/.test(v);
}
function panelPasswordProblem(pw) {
  const v = String(pw || '');
  if (v.length < 10) return '新密码至少 10 位';
  if (v.length > 256) return '新密码太长（最多 256 位）';
  if (isPlaceholderPassword(v)) return '这个密码太常见（占位/弱密码），换一个只有你知道的';
  return '';
}

/* 面板密码 scrypt 哈希存储：config.json 只存哈希不存明文。
   旧明文配置启动时自动迁移（算哈希、删明文、原子写回），旧密码照常能登录，不锁老用户。
   手改 config 加回 panelPassword 明文 = 重置密码，重启会自动迁移成哈希。 */
let tempPanelPassword = ''; // 首启临时密码只留内存，交互终端打印一次，绝不落盘
function hashPanelPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 32, { N: 16384, r: 8, p: 1 });
  return { algo: 'scrypt', N: 16384, r: 8, p: 1, salt: salt.toString('base64'), hash: hash.toString('base64') };
}
function validPasswordHash(h) {
  if (!h || h.algo !== 'scrypt') return false;
  const N = Number(h.N), r = Number(h.r), pp = Number(h.p);
  if (!Number.isInteger(N) || N < 16384 || N > 262144 || (N & (N - 1)) !== 0) return false;
  if (r !== 8 || pp !== 1) return false;
  try {
    return Buffer.from(String(h.salt || ''), 'base64').length >= 16
      && Buffer.from(String(h.hash || ''), 'base64').length === 32;
  } catch { return false; }
}
function verifyPanelPasswordHash(pw, h) {
  try {
    const salt = Buffer.from(h.salt, 'base64');
    const expect = Buffer.from(h.hash, 'base64');
    if (!salt.length || !expect.length || expect.length > 128) return false;
    const got = crypto.scryptSync(String(pw || ''), salt, expect.length,
      { N: Number(h.N) || 16384, r: Number(h.r) || 8, p: Number(h.p) || 1 });
    return got.length === expect.length && crypto.timingSafeEqual(got, expect);
  } catch { return false; }
}
function setPanelPassword(cfg, pw) {
  cfg.panelPasswordHash = hashPanelPassword(pw);
  cfg.panelPasswordLen = String(pw).length;
  delete cfg.panelPassword;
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

const CONFIG_LAST_GOOD = CONFIG_PATH + '.last-good';
function atomicWriteFile(file, text) {
  const tmp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(6).toString('hex');
  try {
    const fd = fs.openSync(tmp, 'w', 0o600);
    try { fs.writeFileSync(fd, text, 'utf8'); fs.fsyncSync(fd);} finally { fs.closeSync(fd);}
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600);} catch {}
    try { const dfd = fs.openSync(path.dirname(file), 'r'); try { fs.fsyncSync(dfd);} finally { fs.closeSync(dfd);}} catch {}
  } catch (e) {
    try { fs.unlinkSync(tmp);} catch {}
    throw e;
  }
}
function writeConfigFile(cfg) {
  const text = JSON.stringify(cfg, null, 2);
  JSON.parse(text); // 写之前先自证可解析，绝不把坏 JSON 落盘
  atomicWriteFile(CONFIG_PATH, text);
  // last-good 只在新配置成功落盘后更新，永远指向一份能解析的配置
  try { atomicWriteFile(CONFIG_LAST_GOOD, text);} catch (e) { logLine('config', 'last-good 更新失败：' + e.message);}
}

function loadConfig() {
  let cfg = null;
  let recovered = false;
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      if (!cfg || typeof cfg!== 'object' || Array.isArray(cfg)) throw new Error('config.json 不是 JSON 对象');
    } catch (e) {
      // 解析失败绝不静默重置成空配置（那会丢全部服务器/密码）：先把坏文件原样留档，
      // 再用 last-good 恢复；连 last-good 都没有就拒绝启动，等人来修。
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const corruptCopy = CONFIG_PATH + '.corrupt-' + stamp;
      try { fs.copyFileSync(CONFIG_PATH, corruptCopy); fs.chmodSync(corruptCopy, 0o600);} catch {}
    try {
      cfg = JSON.parse(fs.readFileSync(CONFIG_LAST_GOOD, 'utf8'));
      if (!cfg || typeof cfg!== 'object' || Array.isArray(cfg)) throw new Error('last-good 不是 JSON 对象');
      recovered = true;
      logLine('config', 'config.json 解析失败（' + e.message + '），已用 last-good 恢复；坏文件留档 ' + path.basename(corruptCopy));
      console.error('[面板] config.json 解析失败，已用 config.json.last-good 恢复，坏文件留档为 ' + path.basename(corruptCopy));
    } catch {
      console.error('[面板] config.json 解析失败（' + e.message + '）且没有可用的 config.json.last-good。已把坏文件留档为 ' + path.basename(corruptCopy) + '，请修好 config.json 后再启动；面板不会自动重置配置。');
      process.exit(1);
    }
    }
  }
  const fresh =!cfg;
  cfg = cfg || {};
  // 命令行 --port 优先级最高：演示脚本靠它跟正式面板（8791）错开端口，
  // 以前这里写成「config 优先」，于是 --port 8793 被 config.json 的 8791 盖掉，
  // 演示模式实际起在 8792，脚本打开的 8793 是空的。
  cfg.panelPort = Number(CLI.port || cfg.panelPort || 8787);
  // 默认只听本机（start 即安全）：手机/局域网访问去设置页「监听范围」显式放开，
  // 或走反代域名。配置里写了白名单外的值一律回落本机，防手改配置把面板裸奔公网。
  cfg.panelHost = ['127.0.0.1', 'localhost', '::1', '0.0.0.0', '::'].includes(String(cfg.panelHost || ''))
    ? String(cfg.panelHost) : '127.0.0.1';
  // 游戏域名默认取旧配置 publicHost；两者都没有时前端自动推导，绝不拿面板子域名当游戏地址
  cfg.publicHost = cleanHost(cfg.publicHost);
  cfg.gameHost = cleanHost(cfg.gameHost) || cfg.publicHost;
  // 首次使用强制设置密码：示例里的占位值/空密码都不可登录，换成随机密码，
  // 登录后（启动窗口或 config.json 里看）强制弹出设置自己的密码，设完 panelPasswordSet=true。
  // 已有配置里是非占位的正式密码时视为已设置（线上老用户绝不被弹、绝不被锁）。
  const rawPassword = String(cfg.panelPassword || '');
  const hasHash = validPasswordHash(cfg.panelPasswordHash);
  if (typeof cfg.panelPasswordSet !== 'boolean') {
    cfg.panelPasswordSet = !fresh && (hasHash || !isPlaceholderPassword(rawPassword));
  }
  let pwMigrated = false;
  if (CLI.password && !isPlaceholderPassword(CLI.password)) {
    setPanelPassword(cfg, CLI.password); cfg.panelPasswordSet = true; pwMigrated = true;
  } else if (!isPlaceholderPassword(rawPassword)) {
    // 旧明文（含手改 config 重置密码）：迁移成哈希后删明文，旧密码不变、照常登录
    setPanelPassword(cfg, rawPassword); pwMigrated = true;
    if (!cfg.panelPasswordSet) {
      // 还没设过自己的密码（临时密码阶段）：明文已删、重启后无从得知，
      // 直接换一枚新的临时密码并只在内存/终端出现，避免拿旧临时密码登不进又找不到
      tempPanelPassword = randomPassword();
      setPanelPassword(cfg, tempPanelPassword);
    }
  } else if (!hasHash || !cfg.panelPasswordSet || CLI.password) {
    tempPanelPassword = randomPassword();
    setPanelPassword(cfg, tempPanelPassword);
    cfg.panelPasswordSet = false; pwMigrated = true;
  } else {
    delete cfg.panelPassword; // 已是哈希存储，清掉可能残留的空明文字段
  }
  if (pwMigrated) Object.defineProperty(cfg, '_pwMigrated', { value: true, enumerable: false });
  cfg.homeUrl = String(cfg.homeUrl || '').trim();
  // Sentry 报错上报（可选）：填 DSN 才开，留空完全不加载；也可走环境变量 SENTRY_DSN
  cfg.sentryDsn = String(cfg.sentryDsn || '').trim();
  cfg.trustedProxy = cfg.trustedProxy === true;
  // 写请求 Host 白名单（可选）：自定义域名不在 publicHost/homeUrl 域名下时填这里，如 ["panel.example.com"]
  cfg.allowedHosts = (Array.isArray(cfg.allowedHosts) ? cfg.allowedHosts : [])
    .map((h) => cleanHost(h)).filter(Boolean).slice(0, 20);
  // 职业插件 REST 路径（可选）：装了职业类插件且路径不是通用 /classes 时填，如 "/myplugin/classes"
  cfg.classesRestPath = /^\/[A-Za-z0-9/_-]{1,80}$/.test(String(cfg.classesRestPath || '').trim())
    ? String(cfg.classesRestPath).trim() : '';
  // 面板密码开关：关掉之后打开页面直接进，不用输密码（家里自用方便）
  // 但「开到局域网 + 不要密码」等于把服务器交给整个网段，所以这种组合下面会被强制打开
  cfg.panelPasswordEnabled = cfg.panelPasswordEnabled !== false;
  if (!cfg.panelPasswordEnabled && (String(cfg.panelHost) !== '127.0.0.1' || cfg.trustedProxy)) {
    cfg.panelPasswordEnabled = true;
    console.log('[面板] 面板对局域网/反向代理开放却关着密码，已自动把密码打开（不然谁都能管这台服）');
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
      // 代理的权限档位：readonly 只查 / confirm 改要确认 / full 查改全放行（危险档仍确认）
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
    const dirs = (cfg.servers || []).filter((x) => !x.remote).map((x) => x.dir).filter(Boolean).map((p) => path.resolve(p));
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
  if (fresh || migrated || dirsChanged || rootChanged || recovered || cfg._pwMigrated ||!cfg.panelPasswordSet) writeConfigFile(cfg);
  else {
    // 老配置第一次跑新版时也补一份 last-good，之后 config 坏了有得恢复
    try { if (!fs.existsSync(CONFIG_LAST_GOOD)) atomicWriteFile(CONFIG_LAST_GOOD, JSON.stringify(cfg, null, 2));} catch {}
  }
return cfg;
}

/** 老配置没有 servers 时，只把真正配过的 tshock / vanilla 转成条目。
 * 面板可独立部署：没配本机服务端就允许零实例，绝不造假的本机世界。
 * 已有 servers 数组（哪怕为空）一律尊重；旧版造的空壳默认条目清掉。 */
function migrateServers(cfg) {
  let changed = false;
  if (!Array.isArray(cfg.servers)) {
    changed = true;
    cfg.servers = [];
    if (cfg.tshock.dir || cfg.tshock.token || cfg.tshock.user) {
      cfg.servers.push({
        id: 'tshock-1', name: 'TShock 主服', type: 'tshock',
        host: cfg.tshock.host || '127.0.0.1',
        serverPort: Number(cfg.tshock.serverPort || 7777),
        restPort: Number(cfg.tshock.restPort || 7878),
        token: cfg.tshock.token || '', dir: cfg.tshock.dir || '',
      });
    }
    if (cfg.vanilla.dir && fs.existsSync(cfg.vanilla.dir)) {
      cfg.servers.push({
        id: 'vanilla-1', name: '原版服', type: 'vanilla', host: '127.0.0.1',
        port: Number(cfg.vanilla.port || 7778), dir: cfg.vanilla.dir || '',
        exe: cfg.vanilla.exe || '', configFile: cfg.vanilla.configFile || 'serverconfig.txt',
      });
    }
  } else {
    const before = cfg.servers.length;
    cfg.servers = cfg.servers.filter((x) => !(
      !x.remote && !x.dir && !x.token && !x.libraryId && !x.remoteMachineId &&
      ((x.id === 'tshock-1' && (x.name || '') === 'TShock 主服') ||
       (x.id === 'vanilla-1' && (x.name || '') === '原版服'))
    ));
    if (cfg.servers.length !== before) changed = true;
  }
  if (!cfg.servers.some((x) => x.id === cfg.activeServer)) {
    cfg.activeServer = cfg.servers.length ? cfg.servers[0].id : '';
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
  if (!s || s.remote) return ''; // 远程世界目录在那台机器上，本机路径一律不冒充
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
  if (!s || s.remote) return '';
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
    if (s.remote) {
      // 远程实例不落本机集中目录：清掉旧版投影/新增时写进去的本机路径，不在本机建它的目录
      for (const k of ['dataDir', 'worldsDir', 'playersDir']) {
        const v = String(s[k] || '');
        if (v && (v === centralWorldsDir(cfg) || v === centralPlayersDir(cfg) ||
            v.startsWith(path.join(centralDataDir(cfg), 'instances') + path.sep))) {
          delete s[k]; changed = true;
        }
      }
      continue;
    }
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

/** 把「当前选中那条」投影进 tshock / vanilla 两段。
 * 投影隔离：远程实例只投影 REST 身份（host/端口/令牌），它的目录在远程机器上，
 * 绝不写进本机 tshock.dir / paths（否则本机文件/插件/进程操作会落到假路径上）；
 * 零实例时投影清空，不留上一台的残影。paths 永远是本机设置。 */
function applyActiveServer(cfg) {
  const s = activeServerOf(cfg);
  const resolvePath = (p) => (!p ? p : path.isAbsolute(p) ? p : path.resolve(ROOT, p));
  if (!s) {
    cfg.tshock.host = '127.0.0.1'; cfg.tshock.serverPort = 7777; cfg.tshock.restPort = 7878;
    cfg.tshock.token = ''; cfg.tshock.dir = '';
    cfg.vanilla.dir = ''; cfg.vanilla.dataDir = ''; cfg.vanilla.worldsDir = '';
    return;
  }
  if (!s.remote) s.dir = resolvePath(s.dir);
  if (s.type === 'vanilla') {
    cfg.vanilla.dir = s.remote ? '' : (s.dir || '');
    cfg.vanilla.port = Number(s.port || cfg.vanilla.port || 7778);
    if (s.exe) cfg.vanilla.exe = s.exe;
    if (s.configFile) cfg.vanilla.configFile = s.configFile;
    cfg.vanilla.dataDir = s.remote ? '' : (s.dataDir || '');
    cfg.vanilla.worldsDir = s.remote ? '' : (s.worldsDir || '');
  } else {
    cfg.tshock.host = s.host || '127.0.0.1';
    cfg.tshock.serverPort = Number(s.serverPort || 7777);
    cfg.tshock.restPort = Number(s.restPort || 7878);
    cfg.tshock.token = s.token || '';
    cfg.tshock.dir = s.remote ? '' : (s.dir || '');
    if (!s.remote && s.dir) {
      cfg.paths.plugins = s.dataDir ? path.join(s.dataDir, 'ServerPlugins') : path.join(s.dir, 'ServerPlugins');
    }
  }
  if (!s.remote) {
    if (s.dir || s.worldsDir) cfg.paths.worlds = instanceWorldsDir(s);
    if (s.playersDir) cfg.paths.players = s.playersDir;
  }
}

let config = loadConfig();
sentry.init({ dsn: config.sentryDsn, release: 'tshock-server-console@' + VERSION });
library.init(DATA_DIR);
// 固定服主：已有实例先各补一次（新实例在新增/启动时再补）
try { ownerAccount.ensureOwnerForServers((config.servers || []).filter((x) => !x.remote), DATA_DIR, logLine); } catch {}
/* 首次启动：把已经配好的 TShock / 原版目录自动登记进服务器库（按目录幂等，不会重复登记） */
(async () => {
  for (const s of config.servers || []) {
    if (s.remote || !s.dir || !fs.existsSync(s.dir)) continue;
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
    if (!s.remote) {
      s.dir = cfg.vanilla.dir;
      s.exe = cfg.vanilla.exe;
      s.configFile = cfg.vanilla.configFile;
      if (cfg.vanilla.dataDir) s.dataDir = cfg.vanilla.dataDir;
    }
    s.port = cfg.vanilla.port;
  } else {
    s.host = cfg.tshock.host;
    s.serverPort = cfg.tshock.serverPort;
    s.restPort = cfg.tshock.restPort;
    s.token = cfg.tshock.token;
    if (!s.remote) s.dir = cfg.tshock.dir;
  }
  // 本机 paths 只回写本机实例；远程实例的目录走 remote*Dir，绝不被本机路径污染
  if (!s.remote && cfg.paths && cfg.paths.worlds) {
    const wd = normalizeWorldsDir(cfg.paths.worlds);
    if (wd && wd !== s.worldsDir) s.worldsDir = wd;
  }
  if (!s.remote && cfg.paths && cfg.paths.players) s.playersDir = cfg.paths.players;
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
  const secret = tshockSecret();
  if (!user || !secret) return { ok: false, error: '没记住 TShock 账号密码：去「设置」里连接一次，之后重启服务器会自动续令牌' };
  const hv = validateTshockHost(config.tshock.host, config.tshock.restPort);
  if (!hv.ok) return { ok: false, error: hv.error };
  const { host, restPort } = { host: hv.host, restPort: hv.port };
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
  if (!config.tshock.user || !hasTshockSecret()) return false;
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

function pwFingerprint() {
  const h = (typeof config !== 'undefined' && config && config.panelPasswordHash) || null;
  return crypto.createHash('sha256').update(JSON.stringify(h || '')).digest('hex').slice(0, 16);
}
function saveSessions() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    atomicWriteFile(SESSION_FILE, JSON.stringify(Object.fromEntries(sessions)));
    return true;
  } catch (e) { try { logLine('session', 'sessions.json 保存失败：' + e.message); } catch {} return false; }
}
try {
  const saved = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
  const now = Date.now();
  for (const [k, v] of Object.entries(saved || {})) {
    if (!/^[0-9a-f]{64}$/.test(k) || !v || typeof v !== 'object') continue;
    const exp = Number(v.expires), created = Number(v.createdAt || v.renewedAt || 0);
    if (!Number.isFinite(exp) || exp <= now || exp > now + SESSION_ABS_TTL) continue;
    if (!Number.isFinite(created) || created > now + 60000 || now - created > SESSION_ABS_TTL) continue;
    sessions.set(k, v);
    if (sessions.size >= 200) break;
  }
} catch {}

function createSession(ip) {
  if (sessions.size > 200) {
    const oldest = Array.from(sessions.entries()).sort((x, y) => x[1].expires - y[1].expires);
    oldest.slice(0, sessions.size - 200).forEach(([k]) => sessions.delete(k));
  }
  const sid = crypto.randomBytes(24).toString('hex');
  sessions.set(sessionKey(sid), { expires: Date.now() + SESSION_TTL, ip, createdAt: Date.now(), renewedAt: Date.now(), pw: pwFingerprint() });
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
  // 密码已重置/改过（CLI、手改 config、API 改密）后旧会话一律作废
  if (s.pw && s.pw !== pwFingerprint()) { sessions.delete(key); saveSessions(); return null; }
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
    const name = part.slice(0, idx).trim();
    if (name in out) { out[name] = ''; return; } // 同名重复 cookie（子域 tossing）直接作废
    try { out[name] = decodeURIComponent(part.slice(idx + 1).trim()); } catch { /* 坏 cookie 忽略 */ }
  });
  return out;
}
function sessionCookie(req, sid, maxAgeSec) {
  return `plaza_sid=${sid}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.max(0, Math.floor(maxAgeSec))}` + (isHttpsReq(req) ? '; Secure' : '');
}

function passwordOk(input) {
  if (validPasswordHash(config.panelPasswordHash)) return verifyPanelPasswordHash(input, config.panelPasswordHash);
  // 兜底：哈希缺失但明文还在（迁移写回失败等极端情况）时仍能登录，绝不锁死
  const a = crypto.createHash('sha256').update(String(input || ''), 'utf8').digest();
  const b = crypto.createHash('sha256').update(String(config.panelPassword || ''), 'utf8').digest();
  return !!config.panelPassword && crypto.timingSafeEqual(a, b);
}

/* 登录限流：按「来源 IP + 账号」计数，10 分钟内失败 5 次锁定 15 分钟，重复锁定翻倍（上限 2 小时）。
   不做全局锁定：攻击者刷错误密码只锁他自己那个 IP+账号，锁不到服主（安全扫描中1）。
   面板目前只有一个面板密码、无账号体系，账号缺省记为 panel；将来加多账号时前端传 username 即自动分开计数。
   面板在 Caddy 后面时 remoteAddress 是 127.0.0.1，此时才信任 X-Forwarded-For。 */
const loginFails = new Map(); // ip|account -> {count, firstAt, lockUntil, locks}
function loginKey(ip, account) {
  const acct = String(account || 'panel').trim().toLowerCase().slice(0, 64) || 'panel';
  return String(ip || 'unknown') + '|' + acct;
}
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
function loginLockLeft(key) {
  const e = loginFails.get(key);
  if (!e || !e.lockUntil) return 0;
  return Math.max(0, e.lockUntil - Date.now());
}
function noteLoginFail(key) {
  const now = Date.now();
  let e = loginFails.get(key);
  if (!e || now - e.firstAt > 10 * 60 * 1000) e = { count: 0, firstAt: now, lockUntil: 0, locks: (e && e.locks) || 0 };
  e.count++;
  if (e.count >= 5) {
    e.locks++;
    e.lockUntil = now + Math.min(15 * 60 * 1000 * Math.pow(2, e.locks - 1), 2 * 60 * 60 * 1000);
    e.count = 0;
    e.firstAt = now;
  }
  // LRU：刷新插入顺序；超上限只淘汰最旧的（优先淘汰没在锁定的），绝不全清——
  // 全清等于攻击者刷满 5000 个 IP 就能把自己的锁定记录一起抹掉。
  loginFails.delete(key);
  loginFails.set(key, e);
  if (loginFails.size > 5000) {
    const now2 = Date.now();
    for (const [k, v] of loginFails) {
      if (loginFails.size <= 5000) break;
      if (k !== key && !(v.lockUntil > now2)) loginFails.delete(k);
    }
    for (const k of loginFails.keys()) {
      if (loginFails.size <= 5000) break;
      if (k !== key) loginFails.delete(k);
    }
  }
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

/** 请求是不是经反向代理进来的：带 X-Forwarded-For/Proto/Host 或 Forwarded 头。
 *  面板只听 127.0.0.1 时，能带这些头进来的要么是本机反代（公网流量），
 *  要么是本机进程——两种都不该享受「关密码免登录」。 */
function isProxiedReq(req) {
  const h = (req && req.headers) || {};
  return !!(h['x-forwarded-for'] || h['x-forwarded-proto'] || h['x-forwarded-host'] || h.forwarded);
}
function isLoopbackReq(req) {
  const ra = (req && req.socket && req.socket.remoteAddress) || '';
  return ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
}
/** 对这个请求而言密码是否生效：配置里关了密码，但请求经反代进来时自动按开着算，
 *  未登录的公网请求只配参观演示数据，拿不到免密全权。 */
function passwordOnFor(req) {
  return passwordOn() || isProxiedReq(req);
}

/** 写请求的 Host 白名单（防 DNS rebinding：攻击者域名解析到 127.0.0.1 时，
 *  Origin 与 Host 一致、Sec-Fetch-Site 也是 same-origin，只有 Host 能分辨）。
 *  放行：本机名/IP 字面量、.local、配置的游戏/主页域名及其子域、allowedHosts、
 *  以及本机反代透传的 X-Forwarded-Host（浏览器伪造不了这个头，只有本机反代能带）。 */
function writeHostAllowed(req) {
  const hostHeader = String((req.headers && req.headers.host) || '').trim().toLowerCase();
  if (!hostHeader) return false;
  let hostname = hostHeader;
  if (hostname.startsWith('[')) { const e = hostname.indexOf(']'); hostname = e > 0 ? hostname.slice(1, e) : ''; }
  else hostname = hostname.split(':')[0];
  hostname = hostname.replace(/\.+$/, '');
  if (!hostname) return false;
  if (hostname === 'localhost' || hostname.endsWith('.local')) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(':')) return true; // IP 字面量
  const configured = [config.publicHost, config.gameHost, ...(config.allowedHosts || [])];
  try { if (config.homeUrl) configured.push(new URL(config.homeUrl).hostname); } catch {}
  for (const c of configured) {
    const d = String(c || '').trim().toLowerCase();
    if (d && (hostname === d || hostname.endsWith('.' + d))) return true;
  }
  if (isLoopbackReq(req)) {
    const xfh = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim().toLowerCase();
    if (xfh && xfh === hostHeader) return true;
  }
  return false;
}

/* 未登录 API 限流：参观轮询正常用量远低于上限；超了多半是扫描/刷接口（含会触发
   对外请求的接口，未登录本就 401，但审计日志和连接不该被刷爆）。按真实 IP 计。 */
const guestHits = new Map(); // ip -> {count, windowAt}
function guestRateLimited(req) {
  const ip = clientIp(req) || 'unknown';
  const now = Date.now();
  let e = guestHits.get(ip);
  if (!e || now - e.windowAt > 60000) e = { count: 0, windowAt: now };
  e.count++;
  guestHits.delete(ip);
  guestHits.set(ip, e);
  if (guestHits.size > 5000) {
    for (const k of guestHits.keys()) { if (guestHits.size <= 5000) break; if (k !== ip) guestHits.delete(k); }
  }
  return e.count > 300;
}

/* 登录在途计数：失败延迟期间并行爆破不能绕过锁定——同 IP+账号最多 2 个在途、全站 32 个。 */
const loginInFlight = new Map(); // ip|account -> count
let loginInFlightTotal = 0;
function loginSlotAcquire(key) {
  if ((loginInFlight.get(key) || 0) >= 2 || loginInFlightTotal >= 32) return false;
  loginInFlight.set(key, (loginInFlight.get(key) || 0) + 1);
  loginInFlightTotal++;
  return true;
}
function loginSlotRelease(key) {
  const n = (loginInFlight.get(key) || 0) - 1;
  if (n <= 0) loginInFlight.delete(key); else loginInFlight.set(key, n);
  loginInFlightTotal = Math.max(0, loginInFlightTotal - 1);
}

/** 500 响应脱敏：去掉绝对路径/堆栈行，只留一句能看懂的话；细节进面板日志。 */
function sanitizeErrorText(v) {
  let t = String(v == null ? '' : v).split('\n')[0];
  t = t.replace(/(?:[A-Za-z]:\\|\/)(?:[^\s'":]+[\\/])+[^\s'":]*/g, '<路径>');
  t = t.replace(/\b(?:ENOENT|EACCES|EPERM|EISDIR|ENOTDIR|ECONNREFUSED|ETIMEDOUT)\b:?\s*/g, '');
  return t.slice(0, 300) || '服务器内部错误';
}
function newJobId(prefix) {
  // 128 位随机：job id 是轮询凭证，不能用时间戳猜
  return prefix + crypto.randomBytes(16).toString('hex');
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
  // 5xx 不把内部细节（绝对路径/系统错误码）原样回给浏览器，细节留在面板日志
  if (status >= 500 && obj && typeof obj.error === 'string' && obj.error) {
    obj = { ...obj, error: sanitizeErrorText(obj.error) };
  }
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
  const body = await readBody(req).catch(() => ({}));
  const key = loginKey(ip); // 无账号体系：忽略请求体 username，防轮换字段绕锁定
  if (!loginSlotAcquire(key)) {
    return sendJson(res, 429, { ok: false, error: '登录请求太频繁，稍等一下再试' });
  }
  try {
  const lockLeft = loginLockLeft(key);
  if (lockLeft > 0) {
    audit(req, 'login.locked', { ip }, 'locked');
    return sendJson(res, 429, { ok: false, error: `登录失败次数太多，已锁定，请 ${Math.ceil(lockLeft / 60000)} 分钟后再试` });
  }
  const input = typeof body.password === 'string' ? body.password : '';
  if (!input || input.length > 256 || !passwordOk(input)) {
    noteLoginFail(key);
    audit(req, 'login.fail', { ip }, 'bad-password');
    await new Promise((r) => setTimeout(r, 600)); // 失败延迟，拖慢爆破
    return sendJson(res, 401, { ok: false, error: '面板密码不正确' });
  }
  loginFails.delete(key);
  const sid = createSession(ip);
  res.setHeader('Set-Cookie', sessionCookie(req, sid, SESSION_TTL / 1000));
  audit(req, 'login.ok', null, 'ok');
  sendJson(res, 200, { ok: true, mustSetPassword: !config.panelPasswordSet });
  } finally {
    loginSlotRelease(key);
  }
}, { auth: false });

// 前端报错上报配置：DSN 是写入标识，未登录不下发（防灌假事件打满配额），登录后才给；
// 没配 Sentry 时返回空，前端脚本直接退出。未登录走默认鉴权回 401，不进参观白名单。
route('GET', '/api/sentry-config', async (req, res) => {
  sendJson(res, 200, { ok: true, dsn: sentry.publicDsn(), release: 'tshock-server-console@' + VERSION });
});

// 登录后手动触发一条测试错误，验证 Sentry 通路（后端+前端各一条）
route('POST', '/api/sentry/test', async (req, res) => {
  if (!sentry.enabled()) return sendJson(res, 200, { ok: false, error: '还没配置 Sentry DSN（config.json 的 sentryDsn 或环境变量 SENTRY_DSN）' });
  const eventId = await sentry.captureException(new Error('后端 Sentry 测试错误（手动触发）'), { tags: { kind: 'manual-test' } });
  sendJson(res, 200, { ok: !!eventId, eventId: eventId || '', error: eventId ? '' : '上报失败或被限流去重，稍后再试' });
});

route('GET', '/api/info', async (req, res) => {
  const session = getSession(req);
  // 参观模式收口：未登录只给公开字段 + 一套演示实例，真实实例/端口/路径一律不外露
  if (passwordOnFor(req) && !session) {
    return sendJson(res, 200, {
      ok: true,
      version: '', // 版本号不告诉未登录的人，登录后才下发
      needsLogin: true,
      passwordEnabled: true,
      guestView: true,
      mustSetPassword: false, // 是否还没设密码不告诉未登录的人，登录后才下发
      homeUrl: config.homeUrl || '',
      mode: 'demo',
      pollMs: config.pollMs,
      activeServer: 'demo-1',
      tshock: { serverPort: 7777, hasToken: false, longTerm: false, localDb: false, mode: 'demo', hasDir: false },
      paths: { worlds: '', players: '', plugins: '', backups: '' },
      rootDir: '',
      defaultPaths: { worlds: '', players: '' },
      gameHost: '',
      publicHost: '',
      lanOpen: false,
      servers: demo.servers().map((x) => ({ id: x.id, name: x.name, type: x.type, port: x.port, active: x.active })),
    });
  }
  sendJson(res, 200, {
    ok: true,
    version: VERSION,
    platform: process.platform,
    needsLogin: passwordOnFor(req) && !session,
    passwordEnabled: passwordOnFor(req),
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
    ...((!passwordOnFor(req) || session) ? {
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
      remote: !!s.remote,
      machine: String(s.machine || (machineOf(s) ? machineOf(s).name || machineOf(s).id : (!s.remote ? localMachineName() : ''))),
      machineId: machineIdOf(s),
      worldsDir: instanceWorldsDir(s),
    }))
  });
}, { auth: false });

/* ---- 多服务器：清单 / 切换 / 增删 ---- */
/** 端口探测：本机看监听表，远程真连一次 */
async function probeServerPort(host, port, opts) {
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
  if (!opts || !opts.allowConnect) return false; // 远程游戏端口绝不真连，会卡 accept 循环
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

/* TShock 版本：一台云服务器装一套 TShock、能同时跑多个世界，版本按世界问 REST /version，
 * 同一台机器上几个世界问到同一个版本。问不到（没在跑）就退到库记录 / 本地日志，不编造。 */
const tshockVersionCache = new Map();
async function tshockVersionOf(s) {
  if (!s || s.type === 'vanilla') return '';
  if (s.tshockVersion) return String(s.tshockVersion);
  const hit = tshockVersionCache.get(s.id);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.version;
  let version = '';
  if (s.token) {
    const c = new TShockClient({ host: s.host || '127.0.0.1', restPort: Number(s.restPort || 7878), token: s.token, timeoutMs: 2500 });
    const r = await c.call('/v3/server/rawcmd', { cmd: '/version' }).catch(() => null);
    const text = r && r.ok && r.data ? [].concat(r.data.response || []).join(' ') : '';
    const m = text.replace(/\[c\/[0-9A-Fa-f]+:/g, '').match(/(\d+\.\d+\.\d+)(?:\.0)?\b/);
    if (m) version = m[1];
  }
  if (!version && s.libraryId) { const lib = library.get(s.libraryId); if (lib && lib.version) version = String(lib.version); }
  if (!version && !s.remote && s.dir) version = tshockVersionFor({ dir: s.dir, kind: 'tshock', version: '' }) || '';
  tshockVersionCache.set(s.id, { version, at: Date.now() });
  return version;
}
const _runningCache = new Map();
const _runningInflight = new Map(); // id -> Promise，防过期后每次调用都再发一轮探活堆积
function refreshRunning(s) {
  if (_runningInflight.has(s.id)) return _runningInflight.get(s.id);
  const p = serverRunningNow(s)
    .then((v) => { _runningCache.set(s.id, { v, at: Date.now() }); return v; })
    .catch(() => false)
    .finally(() => { _runningInflight.delete(s.id); });
  _runningInflight.set(s.id, p);
  return p;
}
async function serverRunningCached(s) {
  const hit = _runningCache.get(s.id);
  if (hit && Date.now() - hit.at < 10000) return hit.v;
  if (hit) { refreshRunning(s); return hit.v; }
  return refreshRunning(s);
}

/* ---- 功能安全底座：运行判定 fail-closed / 启停锁 / systemd / 世界文件 / REST 目标绑定 ----
 * 旧判定多处 catch 后当「没在跑」：远程暂停、令牌失效、状态命令没通时，
 * 删运行中地图、重复开启、广播串到别的世界都会放行。这里统一三态：
 * running / stopped / unknown；删图、开启、移动等危险动作只认 stopped，
 * unknown 一律拒绝并说明原因，绝不拿「问不到」当「没在跑」。 */
function cleanWorldName(n) {
  return String(n || '').replace(/\.wld$/i, '').replace(/[（(][^）)]*[）)]\s*$/, '').trim();
}
function expectedWorldNames(s) {
  const out = new Set();
  for (const v of [s && s.worldFile, s && s.worldName, s && s.name]) {
    const c = cleanWorldName(v);
    if (c) out.add(c.toLowerCase());
  }
  return out;
}
function worldNameMatches(s, actual) {
  const a = cleanWorldName(actual).toLowerCase();
  if (!a) return false;
  return expectedWorldNames(s).has(a);
}
function restClientOf(s, timeoutMs) {
  return new TShockClient({
    host: (s && s.host) || '127.0.0.1',
    restPort: Number((s && s.restPort) || 7878),
    token: (s && s.token) || '',
    timeoutMs: timeoutMs || ((s && s.remote) ? 6000 : 3000),
  });
}
async function restStatusOf(s) {
  if (!s || s.type === 'vanilla' || !s.token) return null;
  const r = await restClientOf(s).call('/v2/server/status', { players: true }).catch(() => null);
  return r && r.ok && r.data ? r.data : null;
}
/** 广播/存档/命令/踢封前先问 status 绑定目标：问不到不发，世界名对不上不发（防端口/令牌串世界） */
async function verifyRestTarget(s) {
  if (!s || s.type === 'vanilla') return { ok: false, error: '原版服没有 REST 接口，这个操作用不了' };
  if (!s.token) return { ok: false, error: '这台还没配 REST 令牌，面板发不了这个操作' };
  const st = await restStatusOf(s);
  if (!st) return { ok: false, error: `「${s.name || s.id}」状态问不到（没在跑或令牌失效），没发这个操作` };
  if (st.world && expectedWorldNames(s).size && !worldNameMatches(s, st.world)) {
    return { ok: false, error: `状态显示正在跑的是「${st.world}」，不是登记的「${cleanWorldName(s.name || s.id)}」，疑似 REST 端口/令牌串到了别的世界，没发这个操作（登记名与世界名不一致时，把登记名改成世界名）`, status: st };
  }
  return { ok: true, status: st };
}
/** 当前世界广播同样绑 status：投影的 host/restPort/token 必须真指向当前登记世界 */
async function verifyActiveRestTarget() {
  const act = activeServerOf(config);
  if (!act) return { ok: false, error: '面板里还没有世界，没发这个操作' };
  const eff = { ...act, token: act.token || config.tshock.token || '', host: config.tshock.host || act.host, restPort: config.tshock.restPort || act.restPort };
  return verifyRestTarget(eff);
}
const _instanceLocks = new Set();
async function withInstanceLock(s, fn) {
  const key = String((s && s.id) || '');
  if (!key) return fn();
  if (_instanceLocks.has(key)) return { ok: false, status: 409, error: `「${s.name || s.id}」正在启停中，等它完成再操作（防重复开启）` };
  _instanceLocks.add(key);
  try { return await fn(); } finally { _instanceLocks.delete(key); }
}
let _ownUnitCache;
function ownSystemdUnit() {
  if (_ownUnitCache !== undefined) return _ownUnitCache;
  _ownUnitCache = '';
  if (process.platform === 'linux') {
    try {
      const cg = fs.readFileSync('/proc/self/cgroup', 'utf8');
      const parts = cg.split('/').map((x) => x.trim())
        .filter((x) => x.endsWith('.service') && !/^user@\d+\.service$/.test(x));
      if (parts.length) _ownUnitCache = parts[parts.length - 1];
    } catch {}
  }
  return _ownUnitCache;
}
function normalizeUnitName(v) {
  let unit = String(v || '').trim();
  if (!unit || !/^[A-Za-z0-9_.@-]+$/.test(unit)) return '';
  if (!unit.endsWith('.service')) unit += '.service';
  // 面板自己的 unit 永远不是世界 unit：面板 spawn 的子进程继承面板 cgroup，
  // 旧逻辑会把 tshock-panel.service 当世界托管单元，自动重启时重启面板自己。
  if (unit === ownSystemdUnit()) return '';
  return unit;
}
/** 本机 systemd 托管信息：运行中从进程 cgroup 检测并落盘（停了也能认），或用登记的 serviceName */
async function localSystemdInfo(s) {
  if (!s || s.remote || s.type === 'vanilla' || process.platform !== 'linux') return null;
  const detected = await systemdUnitOfInstance(s).catch(() => null);
  if (detected && detected.unit && normalizeUnitName(detected.unit)) {
    const info = { unit: normalizeUnitName(detected.unit), user: !!detected.user };
    if (s.systemdUnit !== info.unit || !!s.systemdUser !== info.user) {
      s.systemdUnit = info.unit; s.systemdUser = info.user;
      try { saveConfig(); } catch {}
    }
    return info;
  }
  const unit = normalizeUnitName(s.systemdUnit || s.serviceName);
  return unit ? { unit, user: !!s.systemdUser } : null;
}
async function systemctlUnit(info, action, timeoutMs) {
  const args = [...(info.user ? ['--user'] : []), action, info.unit];
  const r = await runSystemCmd('systemctl', args, timeoutMs || 30000);
  return { ok: r.ok, out: r.out, error: r.err || '' };
}
/** 三态运行判定。unknown 不是 stopped：危险动作 fail-closed。 */
async function instanceRunningState(s) {
  if (!s) return { state: 'unknown', reason: '面板里没有这台服务器' };
  if (s.type === 'vanilla') {
    try {
      const st = vanilla.status({});
      if (st.running || st.building) return { state: 'running', reason: '原版服进程在跑' };
      if (await vanilla.adoptIfRunning(config.vanilla.exe).catch(() => false)) return { state: 'running', reason: '原版服外部进程在跑' };
      return { state: 'stopped', reason: '原版服没在跑' };
    } catch (e) { return { state: 'unknown', reason: '原版服状态问不到：' + e.message }; }
  }
  const st = await restStatusOf(s);
  if (st) return { state: 'running', reason: 'REST 状态正常', world: String(st.world || ''), playercount: Number(st.playercount || 0), status: st };
  if (!s.remote) {
    let procs = [];
    try { procs = await instanceProcs(s); } catch { return { state: 'unknown', reason: '本机进程表读不到' }; }
    if (procs.length) return { state: 'running', reason: '本机有这台的 TShock 进程', playercount: null };
    const info = await localSystemdInfo(s).catch(() => null);
    if (info) {
      const r = await systemctlUnit(info, 'is-active', 10000);
      const out = String(r.out || '').trim().toLowerCase();
      if (out === 'active' || out === 'activating' || out === 'reloading') return { state: 'running', reason: `systemd 单元 ${info.unit} 是 ${out}`, playercount: null };
      if (out === 'inactive' || out === 'failed' || out === 'deactivating') return { state: 'stopped', reason: `systemd 单元 ${info.unit} 是 ${out}` };
      return { state: 'unknown', reason: `systemd 单元 ${info.unit} 状态问不到（${r.error || out || '无输出'}）` };
    }
    if (await probeServerPort(s.host || '127.0.0.1', Number(s.restPort || 7878), { allowConnect: true }).catch(() => false)) {
      return { state: 'unknown', reason: 'REST 端口在听但状态问不到（正在启动、令牌失效或串到别的世界）' };
    }
    return { state: 'stopped', reason: '本机无进程、REST 端口没在听' };
  }
  const ch = remoteChannelOf(s);
  if (ch && ch.commands.status && channelAuthReady(ch)) {
    const r = await channelAction(s, 'status').catch(() => null);
    const out = String((r && r.state) || '').trim().toLowerCase();
    if (/\b(active|running|started)\b/.test(out) && !/\b(inactive|stopped|failed|dead)\b/.test(out)) {
      return { state: 'running', reason: '远程状态命令显示在跑', playercount: null };
    }
    if (/\b(inactive|stopped|failed|dead|not running)\b/.test(out)) return { state: 'stopped', reason: '远程状态命令显示已停止' };
    return { state: 'unknown', reason: '远程状态问不到（机器暂停、SSH 没通或状态命令无输出）：' + String((r && r.error) || out || '无输出').slice(0, 160) };
  }
  return { state: 'unknown', reason: '远程世界 REST 问不到且没配状态命令，分不清是停了还是机器暂停/令牌失效' };
}
async function waitInstanceState(s, want, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 60000);
  let last = await instanceRunningState(s);
  while (last.state !== want && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000));
    last = await instanceRunningState(s);
  }
  return last;
}
/** 停/重启前：有人先确认；确认后仍广播+存档（旧逻辑 confirmPlayers 时整段跳过）。
 *  人数问不到也先确认，不把未知当没人。广播/存档先绑 status，串世界就不往别的世界发。 */
async function prepareStop(s, action, confirmPlayers) {
  const cur = await instanceRunningState(s);
  if (cur.state === 'stopped') return { ok: true, alreadyStopped: true, state: cur };
  if (cur.state === 'unknown') return { ok: false, status: 409, error: `「${s.name || s.id}」状态问不到（${cur.reason}），没停它`, state: cur };
  const n = cur.playercount;
  if (!confirmPlayers && (n === null || n === undefined || n > 0)) {
    return {
      ok: false, status: 409, needConfirm: true, playercount: n == null ? null : n, state: cur,
      error: n == null ? `「${s.name || s.id}」在线人数问不到，确认要${action === 'restart' ? '重启' : '停'}吗` : `还有 ${n} 人在线，确认要${action === 'restart' ? '重启' : '停'}吗`,
    };
  }
  let broadcastSave = 'skipped';
  if (s.type !== 'vanilla' && s.token) {
    const v = await verifyRestTarget(s);
    if (v.ok) {
      const c = restClientOf(s, 5000);
      await c.call('/v2/server/broadcast', { msg: action === 'restart' ? '服务器即将重启，先存档了' : '服务器即将关闭，先存档了' }).catch(() => null);
      await c.call('/v2/world/save').catch(() => null);
      broadcastSave = 'done';
    } else {
      broadcastSave = 'target-mismatch';
      logLine(`[停服] ${s.name || s.id} 广播/存档跳过：${v.error}`);
    }
  }
  return { ok: true, state: cur, playercount: n, broadcastSave };
}
function localWorldsDirFor(s) {
  const candidates = [];
  const push = (d) => { if (d && !candidates.includes(d)) candidates.push(d); };
  push(normalizeWorldsDir(s && s.worldsDir));
  push(centralWorldsDir(config));
  if (s && s.dataDir) push(path.join(path.resolve(String(s.dataDir)), 'Worlds'));
  push(instanceWorldsDir(s));
  const expected = [...expectedWorldNames(s)];
  for (const d of candidates) {
    try {
      const files = fs.readdirSync(d).filter((f) => /\.wld$/i.test(f));
      if (files.some((f) => expected.includes(cleanWorldName(f).toLowerCase()))) return d;
    } catch {}
  }
  for (const d of candidates) {
    try { if (fs.readdirSync(d).some((f) => /\.wld$/i.test(f))) return d; } catch {}
  }
  return candidates[0] || centralWorldsDir(config);
}
/** 指定世界文件：按登记名找 .wld；多个世界又对不上就报错，绝不让菜单默认选第一个开错世界 */
function worldFileForInstance(s, worldsDir, wanted) {
  const dir = worldsDir || localWorldsDirFor(s);
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /\.wld$/i.test(f)); } catch {}
  const want = cleanWorldName(wanted).toLowerCase();
  if (want) {
    const hit = files.find((f) => cleanWorldName(f).toLowerCase() === want);
    return hit ? { ok: true, file: hit, dir } : { ok: false, dir, error: `世界文件「${wanted}.wld」在 ${dir} 里找不到，没开启（免得开错世界）` };
  }
  const expected = expectedWorldNames(s);
  const hit = files.find((f) => expected.has(cleanWorldName(f).toLowerCase()));
  if (hit) return { ok: true, file: hit, dir };
  if (files.length === 1) return { ok: true, file: files[0], dir };
  if (!files.length) return { ok: false, dir, error: `世界目录 ${dir} 里还没有 .wld 存档，先创造世界或把地图放进来` };
  return { ok: false, dir, error: `世界目录里有多个世界（${files.join('、')}），登记名「${s.name || s.id}」对不上任何一个，没开启免得开错世界；把登记名改成世界名再开` };
}
/** 本机开启统一入口：先查已运行防双开；systemd 托管走 systemctl；否则 spawn 并指定世界文件 */
async function startLocalInstance(s, opts = {}) {
  const cur = await instanceRunningState(s);
  if (cur.state === 'running') return { ok: false, status: 409, error: `「${s.name || s.id}」已经在运行了，别重复开启（会抢端口/开双份）` };
  if (cur.state === 'unknown') return { ok: false, status: 409, error: `「${s.name || s.id}」状态问不到（${cur.reason}），没开启，免得双开` };
  const info = await localSystemdInfo(s).catch(() => null);
  if (info && !opts.createWorld) {
    if (opts.world && !worldNameMatches(s, opts.world)) {
      return { ok: false, status: 409, error: `「${s.name || s.id}」由 systemd 单元 ${info.unit} 托管，世界文件写在单元里，不能临时换成「${opts.world}」开启；要换世界先改单元的 -world` };
    }
    const r = await systemctlUnit(info, 'start', 60000);
    if (!r.ok) return { ok: false, error: `systemctl start ${info.unit} 失败：${r.error || '没权限或单元不存在'}（没另行 spawn，免得和 systemd 抢端口）` };
    const after = await waitInstanceState(s, 'running', 45000);
    if (after.state !== 'running') return { ok: false, error: `${info.unit} 已发送启动，但 45 秒内状态还没变运行（${after.reason}），看该单元日志` };
    autoFirewallPort(Number(s.serverPort || 7777), true).catch(() => {});
    return { ok: true, via: 'systemd', unit: info.unit };
  }
  const dir = opts.dir || s.dir || '';
  if (!dir || !fs.existsSync(dir)) return { ok: false, error: '这台的服务端目录不存在，开不起来' };
  const worldsDir = opts.worldsDir || localWorldsDirFor(s);
  const centralInst = instanceDataDirOf(config, s);
  const savedir = opts.savedir || (s.dataDir ? path.resolve(String(s.dataDir)) : (fs.existsSync(centralInst) ? centralInst : (instanceSaveDir(s) || path.dirname(worldsDir))));
  let worldFile = '';
  if (!opts.createWorld) {
    const wf = worldFileForInstance(s, worldsDir, opts.world);
    if (!wf.ok) return { ok: false, error: wf.error };
    worldFile = wf.file;
  }
  try { ownerAccount.ensureOwnerAccount(dir, DATA_DIR, logLine, savedir); } catch {}
  syncTshockRestPort(savedir, Number(s.restPort || 7878));
  try {
    const r = proc.launch(dir, {
      port: Number(s.serverPort || 7777),
      maxPlayers: Number(opts.maxPlayers || s.maxPlayers || 16),
      password: opts.password !== undefined ? String(opts.password) : String(s.serverPassword || ''),
      worldPath: worldsDir, worldsDir, savedir, dataDir: savedir,
      createWorld: !!opts.createWorld, world: worldFile,
      size: Number(opts.size || 2), diff: Number(opts.diff || 1), evil: Number(opts.evil || 2),
      name: opts.name || cleanWorldName(s.name) || 'Terraria',
      seed: opts.seed ? String(opts.seed) : '', seedType: opts.seedType === undefined ? '1' : String(opts.seedType),
      debug: !!opts.debug,
    });
    autoFirewallPort(Number(s.serverPort || 7777), true).catch(() => {});
    return { ok: true, pid: r.pid, via: 'spawn', worldFile };
  } catch (e) { return { ok: false, status: e.code === 'ALREADY' ? 409 : 400, error: e.message }; }
}
route('GET', '/api/servers', async (req, res, url) => {
  const wantVersions = !!(url && url.searchParams.get('versions'));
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
        running: await serverRunningCached(s),
        machine: String(s.machine || (machineOf(s) ? machineOf(s).name || machineOf(s).id : (!s.remote ? localMachineName() : ''))),
        machineId: machineIdOf(s),
        remote: !!s.remote,
        canRemoteControl: canRemoteControl(s),
        active: s.id === config.activeServer,
        libraryId: s.libraryId || '',
        version: lib ? lib.version : '',
        tshockVersion: wantVersions ? await tshockVersionOf(s) : '',
        sharedDir: !!(!s.remote && s.dir && (config.servers || []).filter((o) => !o.remote && o.dir && path.resolve(o.dir) === path.resolve(s.dir)).length > 1),
        worldsDir: instanceWorldsDir(s),
        maxPlayers: Number(s.maxPlayers || 8),
        hasServerPassword: !!String(s.serverPassword || ''),
        publicHost: String(s.publicHost || ''),
        publicPort: Number(s.publicPort || 0),
        publicIp: String(s.publicIp || ''),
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
/* SSH 密码（与私钥二选一）：AES-256-GCM 加密存 data/keys/<机器id>.pw.enc（600），
 * 加密主密钥单独存 data/keys/.panel-secret（600）；不进 config.json，接口永不回显，
 * 只回 hasPassword。登录时经 scripts/ssh-askpass.js 解密喂给 ssh，密码不进命令行/环境变量明文。 */
function machinePasswordPath(id) { return path.join(KEYS_DIR, String(id).replace(/[^A-Za-z0-9_-]/g, '') + '.pw.enc'); }
function hasMachinePassword(id) { try { return fs.statSync(machinePasswordPath(id)).size > 10; } catch { return false; } }
function panelSecret() {
  ensureKeysDir();
  const p = path.join(KEYS_DIR, '.panel-secret');
  try {
    const b = Buffer.from(fs.readFileSync(p, 'utf8').trim(), 'base64');
    if (b.length === 32) return b;
  } catch {}
  const b = crypto.randomBytes(32);
  fs.writeFileSync(p, b.toString('base64') + '\n', { mode: 0o600 });
  try { fs.chmodSync(p, 0o600); } catch {}
  return b;
}
function saveMachinePassword(id, password) {
  ensureKeysDir();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', panelSecret(), iv);
  cipher.setAAD(Buffer.from(String(id)));
  const data = Buffer.concat([cipher.update(String(password), 'utf8'), cipher.final()]);
  const payload = JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }) + '\n';
  const p = machinePasswordPath(id);
  fs.writeFileSync(p, payload, { mode: 0o600 });
  try { fs.chmodSync(p, 0o600); } catch {}
}
/* TShock 账号密码 AES-256-GCM 加密存 config（主密钥 data/keys/.panel-secret），不再 base64 */
function encryptTshockSecret(password) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', panelSecret(), iv);
  cipher.setAAD(Buffer.from('tshock-secret'));
  const data = Buffer.concat([cipher.update(String(password), 'utf8'), cipher.final()]);
  return { v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}
function decryptTshockSecret(enc) {
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', panelSecret(), Buffer.from(enc.iv, 'base64'));
    decipher.setAAD(Buffer.from('tshock-secret'));
    decipher.setAuthTag(Buffer.from(enc.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(enc.data, 'base64')), decipher.final()]).toString('utf8');
  } catch { return ''; }
}
function tshockSecret() {
  if (config.tshock.secretEnc) return decryptTshockSecret(config.tshock.secretEnc);
  if (config.tshock.secret) { // 旧 base64 迁移
    const plain = Buffer.from(config.tshock.secret, 'base64').toString('utf8');
    if (plain) { config.tshock.secretEnc = encryptTshockSecret(plain); delete config.tshock.secret; saveConfig(); }
    return plain;
  }
  return '';
}
function hasTshockSecret() { return !!(config.tshock.secretEnc || config.tshock.secret); }
/** 登录方式：显式 authMethod 优先；旧数据有私钥走私钥、只有密码走密码 */
function authMethodOf(m) {
  if (!m) return 'key';
  if (m.authMethod === 'password' || m.authMethod === 'key') return m.authMethod;
  return fs.existsSync(machineKeyPath(m.id)) ? 'key' : (hasMachinePassword(m.id) ? 'password' : 'key');
}
function machineAuthReady(m) {
  if (!m) return false;
  return authMethodOf(m) === 'password' ? hasMachinePassword(m.id) : fs.existsSync(machineKeyPath(m.id));
}
/** 给一台机器拼 SSH 通道（私钥或密码二选一），测试/部署/启停共用 */
function machineChannel(m) {
  const method = authMethodOf(m);
  const kp = machineKeyPath(m.id);
  return {
    host: String(m.host || ''), user: String(m.user || 'root'), port: Number(m.port || 22), proxy: String(m.proxy || ''),
    keyPath: method === 'key' && fs.existsSync(kp) ? kp : '',
    passwordMachineId: method === 'password' && hasMachinePassword(m.id) ? m.id : '',
  };
}
function channelAuthReady(ch) { return !!(ch && (ch.keyPath || ch.passwordMachineId)); }

function remoteMachines() { return Array.isArray(config.remoteMachines) ? config.remoteMachines : []; }
const LOCAL_MACHINE_ID = 'local';
function localWorlds() { return (config.servers || []).filter((x) => !x.remote); }
function localMachineName() {
  const w = localWorlds().find((x) => String(x.machine || '').trim());
  return w ? String(w.machine).trim() : '本机';
}
/** 本机机器：面板这台有世界就自动检测加入统一机器列表；没世界就不出现（面板可单独部署） */
function localMachine() {
  const worlds = localWorlds();
  if (!worlds.length) return null;
  return {
    id: LOCAL_MACHINE_ID, name: localMachineName(), local: true, autoDetected: true,
    host: '', port: 0, user: '', startCmd: '', stopCmd: '', statusCmd: '', proxy: '',
    rootDir: config.rootDir || '', worldsDir: (config.paths || {}).worlds || '',
    playersDir: (config.paths || {}).players || '', pluginsDir: (config.paths || {}).plugins || '',
    hasKey: false, hasPassword: false, authMethod: '', publicKey: '', fingerprint: '',
    worlds: worlds.map((x) => ({ id: x.id, name: x.name || x.id })),
  };
}
function allMachines() {
  const local = localMachine();
  return [...(local ? [local] : []), ...remoteMachines().map(publicMachine)];
}
function machineIdOf(s) { return s.remoteMachineId || (!s.remote ? LOCAL_MACHINE_ID : ''); }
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
function sshTestSig(m) {
  let pwMark = '';
  try { const st = fs.statSync(machinePasswordPath(m.id)); pwMark = st.size + ':' + Math.round(st.mtimeMs); } catch {}
  return crypto.createHash('sha256').update([m.host || '', Number(m.port || 22), m.user || 'root', authMethodOf(m), m.publicKey || '', pwMark].join('|')).digest('hex');
}
/** SSH 三档：none=没配齐（缺地址或私钥） untested=已填但没测通 ok=测试连接通过且之后没改地址/账号/钥匙 */
function sshStateOf(m) {
  if (!m.host || !machineAuthReady(m)) return 'none';
  return m.sshTestOkAt && m.sshTestSig === sshTestSig(m) ? 'ok' : 'untested';
}
function publicMachine(m) {
  const keyPath = machineKeyPath(m.id);
  return {
    id: m.id, name: m.name || m.id, host: m.host || '', port: Number(m.port || 22), user: m.user || 'root',
    startCmd: m.startCmd || '', stopCmd: m.stopCmd || '', statusCmd: m.statusCmd || '', proxy: m.proxy || '',
    // 每台云服务器自己的目录（那台机器上的路径），与本机 rootDir/paths 分开存
    rootDir: m.rootDir || '', worldsDir: m.worldsDir || '', playersDir: m.playersDir || '', pluginsDir: m.pluginsDir || '',
    hasKey: fs.existsSync(keyPath), hasPassword: hasMachinePassword(m.id), authMethod: authMethodOf(m), publicKey: m.publicKey || '', fingerprint: keyFingerprint(m.publicKey),
    sshState: sshStateOf(m), sshTestOkAt: sshStateOf(m) === 'ok' ? Number(m.sshTestOkAt || 0) : 0,
    lastScanAt: Number(m.lastScanAt || 0), lastScan: m.lastScan || null,
    local: false,
    worlds: (config.servers || []).filter((x) => x.remoteMachineId === m.id).map((x) => ({ id: x.id, name: x.name || x.id })),
  };
}
/* 命令模板不填就默认：启动/状态空着用 systemd 默认模板，停止空着用 REST /exit 存档退出（见 remoteStop） */
const DEFAULT_REMOTE_START_CMD = 'systemctl start {service}';
const DEFAULT_REMOTE_STATUS_CMD = 'systemctl is-active {service}';
function fillCmd(tpl, s) {
  const maxPlayers = Number((s && s.maxPlayers) || 8);
  // 服务名/世界标识不填就默认：世界标识按登记推导，服务名按 terraria-<世界标识> 推导
  const worldKey = String((s && s.worldKey) || (s && s.id) || '');
  const vals = {
    service: String((s && s.serviceName) || (worldKey ? 'terraria-' + worldKey : '')),
    world: worldKey,
    instance: String((s && s.id) || ''),
    // 开启服务器时带上这个世界保存的人数/密码；密码走 base64，启动脚本解码后写进那台的 tshock 配置
    maxplayers: String(Number.isInteger(maxPlayers) && maxPlayers >= 1 && maxPlayers <= 255 ? maxPlayers : 8),
    password_b64: s && s.serverPassword ? Buffer.from(String(s.serverPassword), 'utf8').toString('base64') : '-',
  };
  for (const v of Object.values(vals)) if (v && !/^[A-Za-z0-9_.@+/=-]+$/.test(v)) return '';
  return String(tpl || '').replace(/\{(service|world|instance|maxplayers|password_b64)\}/g, (m, k) => vals[k]);
}
/** 实例的远程启停通道：绑定机器优先，旧 remoteControl 兜底；命令不填就默认，没有私钥才视为没通道 */
function remoteChannelOf(s) {
  const m = machineOf(s);
  if (m && m.host) {
    return {
      kind: 'machine', machineId: m.id, machineName: m.name || m.id,
      ...machineChannel(m),
      commands: {
        start: fillCmd(String(m.startCmd || '').trim() || DEFAULT_REMOTE_START_CMD, s),
        stop: fillCmd(m.stopCmd, s), // 停止不填就默认：空着走 REST /exit 存档退出，不默认 systemctl stop
        status: fillCmd(String(m.statusCmd || '').trim() || DEFAULT_REMOTE_STATUS_CMD, s),
      },
    };
  }
  const rc = s && s.remoteControl;
  if (rc && rc.sshHost && rc.service && /^[A-Za-z0-9_.@-]+$/.test(String(rc.service))) {
    return {
      kind: 'legacy', machineName: String(s.machine || ''),
      host: String(rc.sshHost), user: String(rc.sshUser || 'root'), port: Number(rc.sshPort || 22),
      keyPath: String(rc.sshKey || ''), passwordMachineId: '',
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
  return !!(ch && channelAuthReady(ch) && ch.commands.start);
}
const SSH_HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9_.-]*[A-Za-z0-9])?$/;
const SSH_USER_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** 统一拼 ssh 参数：私钥走 -i；密码走 askpass 助手（解密后喂密码，不进命令行）。
 * BatchMode=yes 会禁掉密码认证，所以密码方式必须关掉它并限定只试密码一次。 */
function buildSsh(ch, cmd) {
  if (!SSH_HOST_RE.test(String(ch.host || '')) || !SSH_USER_RE.test(String(ch.user || ''))) {
    return { error: 'SSH 地址或账号格式不对（地址只许字母数字点横线，账号不能以 - 开头）' };
  }
  const usePassword = !ch.keyPath && !!ch.passwordMachineId;
  const args = usePassword
    ? ['-o', 'BatchMode=no', '-o', 'PreferredAuthentications=password,keyboard-interactive', '-o', 'PubkeyAuthentication=no', '-o', 'NumberOfPasswordPrompts=1', '-o', 'ConnectTimeout=8', '-o', 'StrictHostKeyChecking=accept-new']
    : ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'StrictHostKeyChecking=accept-new'];
  const proxy = String(ch.proxy || '').trim();
  if (proxy) {
    const sm = proxy.match(/^socks5?:\/\/([A-Za-z0-9_.-]+):(\d{1,5})$/);
    if (sm) args.push('-o', `ProxyCommand=nc -x ${sm[1]}:${sm[2]} -X 5 %h %p`);
    else if (/^[A-Za-z0-9_.\/:%@+=,-]+( [A-Za-z0-9_.\/:%@+=,-]+)*$/.test(proxy)) args.push('-o', 'ProxyCommand=' + proxy);
    else return { error: '代理格式不对：填 socks5://主机:端口，或带 %h %p 的 ProxyCommand' };
  }
  if (ch.keyPath) args.push('-i', ch.keyPath);
  if (ch.port && ch.port !== 22) args.push('-p', String(ch.port));
  args.push(`${ch.user}@${ch.host}`, cmd);
  const env = usePassword ? {
    ...process.env,
    SSH_ASKPASS: path.join(ROOT, 'scripts', 'ssh-askpass.js'),
    SSH_ASKPASS_REQUIRE: 'force',
    DISPLAY: process.env.DISPLAY || 'panel:0',
    PATH: path.dirname(process.execPath) + ':' + (process.env.PATH || '/usr/local/bin:/usr/bin:/bin'),
    PANEL_SSH_MACHINE_ID: String(ch.passwordMachineId),
    PANEL_SSH_KEYS_DIR: KEYS_DIR,
  } : undefined;
  return { args, env };
}
function sshRun(ch, cmd, timeoutMs) {
  if (!ch || !cmd) return Promise.resolve({ ok: false, error: '没配命令' });
  const built = buildSsh(ch, cmd);
  if (built.error) return Promise.resolve({ ok: false, error: built.error });
  return new Promise((resolve) => {
    execFile('ssh', built.args, { timeout: timeoutMs || 30000, env: built.env }, (err, stdout, stderr) => {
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

/* ---- 按选中实例读文件：本机走实例目录，远程经 SSH（受限钥匙读不了会如实报错，不拿本机文件冒充） ---- */
function shellQuote(v){return "'"+String(v).replace(/'/g,"'\\''")+"'";}
/* 远程路径展开：只认 ~、~/、$HOME、$HOME/ 四种前缀，无副作用展开，绝不用 eval（配置里的 $(...) 不会被执行） */
function shellExpandVar(v){return 'case "$'+v+'" in "~") '+v+'="$HOME";; "~/"*) '+v+'="$HOME/${'+v+'#?/}";; \'$HOME\') '+v+'="$HOME";; \'$HOME/\'*) '+v+'="$HOME/${'+v+'#??????}";; esac;';}
/* 写接口共用校验（登录后审计）：命令只能一行、限长、无控制字符；
   审计日志里命令可能带密码（/user add、/login 等），落盘前打码。 */
function validGameCmd(cmd) {
  return !!cmd && cmd.length <= 1000 && !/[\r\n\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(cmd);
}
/* 危险命令服务端二次确认：前端弹窗只是体验，服务端不带 confirmDanger 一律不执行，
   防脚本/AI/误触直接把 /off、/ban 这类命令打出去。 */
const DANGER_CMDS = new Set(['off','exit','stop','restart','shutdown','kick','ban','unban','butcher','kill','clear','settle','hardmode','user','group','perm','sudo','world','give','item','tp','teleport','heal','buff','godmode','mute','unmute','boss','sm','reload','createaccount','register','password','passwd','auth']);
function isDangerCmd(cmd) {
  const m = String(cmd || '').trim().match(/^\/?([A-Za-z][A-Za-z0-9_-]*)/);
  return !!(m && DANGER_CMDS.has(m[1].toLowerCase()));
}
function redactCmd(cmd) {
  return String(cmd || '')
    .replace(/(\/(?:user|login|register|password|passwd|auth)\b[^\s]*(?:\s+\S+){0,2}\s+)\S+/gi, '$1***')
    .slice(0, 200);
}
function validRemoteFileName(name) {
  const n = String(name || '');
  return !!n && n.length <= 180 && !/[\\/:*?"<>|\u0000-\u001f\u007f]/.test(n) && !n.startsWith('.') && !n.includes('..');
}
function sshRunBuf(ch,cmd,timeoutMs,input){
  if(!ch||!cmd) return Promise.resolve({ok:false,error:'没配命令',buf:Buffer.alloc(0)});
  const built=buildSsh(ch,cmd);
  if(built.error) return Promise.resolve({ok:false,error:built.error,buf:Buffer.alloc(0)});
  return new Promise((resolve)=>{
    const cp=execFile('ssh',built.args,{timeout:timeoutMs||60000,maxBuffer:280*1024*1024,encoding:'buffer',env:built.env},(err,stdout,stderr)=>{
      resolve({ok:!err,buf:Buffer.isBuffer(stdout)?stdout:Buffer.from(stdout||''),error:err?String(stderr||err.message||'').trim().slice(0,300):''});
    });
    if(input){try{cp.stdin.end(input);}catch{}}
  });
}
function instanceSource(s){
  const m=machineOf(s);
  return {instanceId:s?s.id:'',instanceName:s?(s.name||s.id):'',remote:!!(s&&s.remote),machine:m?(m.name||m.id):String((s&&s.machine)||''),label:s&&s.remote?`远程机器「${m?(m.name||m.id):(s.machine||'未绑定')}」上的「${s.name||s.id}」`:`本机实例「${s?(s.name||s.id):''}」`};
}
function localKindDir(s,kind){
  if(!s||s.remote)return ''; // 远程/零实例没有本机目录，绝不回落本机路径冒充
  if(kind==='worlds')return instanceWorldsDir(s);
  if(kind==='players')return s.playersDir||centralPlayersDir(config);
  if(kind==='plugins')return s.dataDir?path.join(s.dataDir,'ServerPlugins'):(s.dir?path.join(s.dir,'ServerPlugins'):'');
  return '';
}
function remoteCandidateDirs(s,kind){
  const sub={worlds:['data/worlds','Worlds','worlds'],players:['data/players','Players','players'],plugins:['ServerPlugins','data/ServerPlugins','plugins']}[kind]||[];
  const out=[];
  const explicit={worlds:s.remoteWorldsDir,players:s.remotePlayersDir,plugins:s.remotePluginsDir}[kind];
  if(explicit)out.push(String(explicit));
  // 这台云服务器在设置里单独填的目录优先于自动探测的常见位置
  const m=machineOf(s);
  const machineDir=m?{worlds:m.worldsDir,players:m.playersDir,plugins:m.pluginsDir}[kind]:'';
  if(machineDir&&!out.includes(String(machineDir)))out.push(String(machineDir));
  const roots=[];
  if(m&&m.rootDir)roots.push(String(m.rootDir).replace(/\/+$/,''));
  if(s.remoteRootDir)roots.push(String(s.remoteRootDir).replace(/\/+$/,''));
  roots.push('$HOME/terraria-backends','$HOME/opt/terraria-backends','/root/terraria-backends','/data/terraria-backends','$HOME/tshock','$HOME/opt/tshock-panel/data/instances/'+String(s.id||''),'/data','$HOME');
  for(const r of roots)for(const x of sub){const d=r+'/'+x;if(!out.includes(d))out.push(d);}
  return out;
}
async function remoteListFiles(s,kind){
  const ch=remoteChannelOf(s);
  if(!ch||!channelAuthReady(ch))return {ok:false,exists:false,dir:'',files:[],error:'这台远程世界还没绑定配好 SSH（私钥或密码）的远程机器，读不到它的文件（不会拿本机文件冒充）'};
  const exts=kind==='worlds'?['.wld']:kind==='players'?['.plr']:['.dll','.dll.disabled'];
  const dirs=remoteCandidateDirs(s,kind);
  const script=`for d in ${dirs.map(shellQuote).join(' ')}; do ${shellExpandVar('d')} if [ -d "$d" ]; then echo "DIR\t$d"; for f in "$d"/*; do [ -f "$f" ] || continue; n=$(basename "$f"); case "$n" in ${exts.map(e=>'*'+e).join('|')}) printf 'F\t%s\t%s\t%s\n' "$n" "$(stat -c %s "$f" 2>/dev/null || echo 0)" "$(stat -c %Y "$f" 2>/dev/null || echo 0)";; esac; done; exit 0; fi; done; echo NODIR`;
  const r=await sshRunBuf(ch,script,30000);
  const out=r.buf.toString('utf8');
  if(!r.ok&&!out.includes('DIR\t'))return {ok:false,exists:false,dir:'',files:[],error:'经 SSH 读远程文件失败：'+(r.error||'连不上')+'（受限钥匙只放行启停命令时读不了文件）'};
  if(out.includes('NODIR'))return {ok:true,exists:false,dir:'',files:[],error:'远程机器上没找到存档目录，可在实例配置里填 remoteWorldsDir 等路径'};
  let dir='';const files=[];
  for(const line of out.split('\n')){const parts=line.split('\t');if(parts[0]==='DIR')dir=parts[1]||'';else if(parts[0]==='F')files.push({name:parts[1],size:Number(parts[2]||0),mtime:Number(parts[3]||0)*1000});}
  files.sort((a,b)=>b.mtime-a.mtime);
  return {ok:true,exists:true,dir,files};
}
async function remoteReadFile(s,kind,name){
  if(!validRemoteFileName(name))throw new Error('文件名不合法');
  const listed=await remoteListFiles(s,kind);
  if(!listed.ok||!listed.dir)throw new Error(listed.error||'远程目录读不到');
  if(!listed.files.some(f=>f.name===name))throw new Error('远程机器上没有这个文件');
  const ch=remoteChannelOf(s);
  const r=await sshRunBuf(ch,`cat ${shellQuote(listed.dir+'/'+name)}`,120000);
  if(!r.ok)throw new Error('远程下载失败：'+(r.error||'SSH 没通'));
  return {buf:r.buf,dir:listed.dir};
}
async function remoteWriteFile(s,kind,name,buf,overwrite){
  if(!validRemoteFileName(name))throw new Error('文件名不合法');
  const listed=await remoteListFiles(s,kind);
  if(!listed.ok||!listed.dir)throw new Error(listed.error||'远程目录读不到');
  if(!overwrite&&listed.files.some(f=>f.name===name))throw new Error('远程机器上已有同名文件，勾选覆盖再传');
  const ch=remoteChannelOf(s);
  const target=listed.dir+'/'+name;
  const script=`if [ -L ${shellQuote(target)} ] || [ -L ${shellQuote(target+'.panel-uploading')} ]; then echo SYMLINK; exit 3; fi; cat > ${shellQuote(target+'.panel-uploading')} && mv ${shellQuote(target+'.panel-uploading')} ${shellQuote(target)} && echo OK`;
  const r=await sshRunBuf(ch,script,120000,buf);
  if(!r.ok||!r.buf.toString().includes('OK'))throw new Error('远程上传失败：'+(r.error||'SSH 没通'));
  return {dir:listed.dir};
}
async function remoteRecycleFile(s,kind,name){
  if(!validRemoteFileName(name))throw new Error('文件名不合法');
  const listed=await remoteListFiles(s,kind);
  if(!listed.ok||!listed.dir)throw new Error(listed.error||'远程目录读不到');
  const ch=remoteChannelOf(s);
  const stamp=new Date().toISOString().replace(/[:.]/g,'-').slice(0,19);
  const script=`mkdir -p ${shellQuote(listed.dir+'/.panel-recycle/'+stamp)} && mv ${shellQuote(listed.dir+'/'+name)} ${shellQuote(listed.dir+'/.panel-recycle/'+stamp+'/'+name)} && echo OK`;
  const r=await sshRunBuf(ch,script,60000);
  if(!r.ok||!r.buf.toString().includes('OK'))throw new Error('远程删除失败：'+(r.error||'SSH 没通'));
  return {trash:listed.dir+'/.panel-recycle/'+stamp};
}
const overviewLastGood = new Map();
const overviewAccountsCache = new Map(); // id -> {at, accounts}，账号表 5 分钟内不重复问 REST
async function instanceOverview(s) {
  const ch = remoteChannelOf(s);
  const base = {
    id: s.id,
    name: s.name || s.id,
    type: s.type === 'vanilla' ? 'vanilla' : 'tshock',
    machine: String(s.machine || (machineOf(s) ? machineOf(s).name || machineOf(s).id : '')),
    active: s.id === config.activeServer,
    canRemoteControl: canRemoteControl(s),
    remote: !!s.remote,
    controlNote: String(s.controlNote || (s.remote && !canRemoteControl(s) ? '还没配好远程启动，只能看状态和玩家' : '')),
    state: 'unreachable',
    world: '',
    playercount: null,
    maxplayers: Number(s.maxPlayers || 0) || null,
    players: [],
    accounts: [],
  };
  if (base.type === 'vanilla') { base.state = (await serverRunningNow(s).catch(() => false)) ? 'running' : 'stopped'; base.controlNote = base.controlNote || '原版服没有 REST，状态只看进程，玩家和账号读不到'; return base; }
  const token = s.token || '';
  /* 远程世界经隧道/中继延迟可达 2 秒以上（Altare 实测 1.2–2.1s），1.5s 超时会把在线人数误报成读不到 */
  const clientOf = () => new TShockClient({ host: s.host || '127.0.0.1', restPort: Number(s.restPort || 7878), token, timeoutMs: s.remote ? 6000 : 2500 });
  let st = null, ul = null;
  if (token) {
    const acctHit = overviewAccountsCache.get(s.id);
    const needUsers = !acctHit || Date.now() - acctHit.at >= 5 * 60 * 1000;
    [st, ul] = await Promise.all([clientOf().call('/v2/server/status', { players: true }).catch(() => null), needUsers ? clientOf().call('/v2/users/list').catch(() => null) : Promise.resolve(null)]);
    if (!(st && st.ok && st.data) && s.remote) st = await clientOf().call('/v2/server/status', { players: true }).catch(() => null);
  }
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
    if (ul && ul.ok && ul.data && Array.isArray(ul.data.users)) {
      base.accounts = ul.data.users.map((u) => ({ name: String(u.name || ''), group: String(u.group || '') }));
      overviewAccountsCache.set(s.id, { at: Date.now(), accounts: base.accounts });
      if (overviewAccountsCache.size > 64) overviewAccountsCache.delete(overviewAccountsCache.keys().next().value);
    } else {
      const acctHit2 = overviewAccountsCache.get(s.id);
      if (acctHit2) base.accounts = acctHit2.accounts;
    }
    overviewLastGood.set(s.id, { at: Date.now(), world: base.world, playercount: base.playercount, maxplayers: base.maxplayers, players: base.players, accounts: base.accounts });
    return base;
  }
  if (ch && ch.commands.status) {
    const r = await channelAction(s, 'status').catch(() => null);
    const out = String((r && r.state) || '').toLowerCase();
    if (out.includes('active') && !out.includes('inactive')) base.state = 'starting';
    else if (out.includes('inactive') || out.includes('failed')) { base.state = 'stopped'; overviewLastGood.delete(s.id); overviewAccountsCache.delete(s.id); }
    else base.state = 'unreachable';
  }
  /* 探活偶发超时不把人数打回读不到：5 分钟内用上次成功值（明确停服的上面已清掉） */
  const last = overviewLastGood.get(s.id);
  if (base.state !== 'stopped' && last && Date.now() - last.at < 5 * 60 * 1000) {
    base.state = 'running';
    base.world = last.world; base.playercount = last.playercount; base.maxplayers = last.maxplayers;
    base.players = last.players; base.accounts = last.accounts; base.stale = true;
  }
  return base;
}
let overviewCache = { at: 0, data: null };
let overviewInflight = null;
function refreshOverview() {
  if (!overviewInflight) {
    overviewInflight = Promise.all((config.servers || []).map((s) => instanceOverview(s).catch(() => null)))
      .then((items) => { const slow = items.some((x) => x && x.state === 'unreachable'); overviewCache = { at: Date.now(), ttl: slow ? 30000 : 8000, data: { servers: items.filter(Boolean), active: config.activeServer || '' } }; return overviewCache.data; })
      .finally(() => { overviewInflight = null; });
  }
  return overviewInflight;
}
route('GET', '/api/servers/overview', async (req, res) => {
  const now = Date.now();
  const fresh = String(req.url || '').includes('fresh=1');
  /* stale-while-revalidate：有缓存先秒回旧的，后台刷新；冷启动才等探活（暂停的世界要等超时） */
  if (overviewCache.data && !fresh) {
    if (now - overviewCache.at >= (overviewCache.ttl || 8000)) refreshOverview().catch(() => {});
    return sendJson(res, 200, { ok: true, data: overviewCache.data, cached: true });
  }
  const data = await refreshOverview();
  sendJson(res, 200, { ok: true, data });
});

/** 远程启停（绑定了远程机器或旧 remoteControl 的实例）：停前广播+存档，有人在线必须二次确认。
 * 停止命令不填就默认用 REST /exit 停（启动命令不填就默认 systemd 模板，绝不只停不拉）。 */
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
  if (!canRemoteControl(s)) return sendJson(res, 403, { ok: false, error: '这台没有配远程启停（去设置页「远程机器」绑定并配好 SSH 私钥，命令不填就默认），面板开不了它' });
  if (!['start', 'stop'].includes(action)) return sendJson(res, 400, { ok: false, error: '动作只允许 start / stop' });
  const r = await withInstanceLock(s, async () => {
    if (action === 'start') {
      const cur = await instanceRunningState(s);
      if (cur.state === 'running') return { ok: false, status: 409, error: `「${s.name || s.id}」已经在运行了，别重复开启（防双开）` };
      if (cur.state === 'unknown') return { ok: false, status: 409, error: `「${s.name || s.id}」状态问不到（${cur.reason}），没开启，免得双开` };
      return channelAction(s, 'start');
    }
    const prep = await prepareStop(s, 'stop', !!body.confirmPlayers);
    if (!prep.ok) return prep;
    if (prep.alreadyStopped) return { ok: true, alreadyStopped: true };
    return remoteStop(s);
  });
  overviewCache = { at: 0, data: null };
  audit(req, 'servers.remote-control', { id: s.id, action, ok: !!r.ok }, r.ok ? 'ok' : 'warn');
  if (!r.ok) return sendJson(res, r.status || 500, { ok: false, error: r.needConfirm || r.status ? r.error : `远程${action === 'start' ? '启动' : '停止'}失败：${r.error || 'SSH 没通'}`, data: r.needConfirm ? { playercount: r.playercount, needConfirm: true } : undefined });
  sendJson(res, 200, { ok: true, data: { id: s.id, action }, note: action === 'start' ? `「${s.name || s.id}」已发送启动，世界加载要一会儿` : `「${s.name || s.id}」已停止` });
});


/* ---- 按实例直接操作（不用切当前实例）：启停/重启/广播/存档/命令/踢人/封禁 ---- */
route('POST', '/api/servers/instance-action', async (req, res) => {
  const body = await readBody(req);
  const id = String(body.id || '');
  const action = String(body.action || '');
  const s = (config.servers || []).find((x) => x.id === id);
  if (!s) return sendJson(res, 404, { ok: false, error: '面板里没有这台服务器' });
  const rest = () => restClientOf(s, 5000);
  const done = (r, note) => { audit(req, 'servers.instance-action', { id: s.id, action, ok: !!r.ok }, r.ok ? 'ok' : 'warn'); return sendJson(res, r.ok ? 200 : (r.status || 502), r.ok ? { ok: true, data: r.data || {}, note: r.note || note } : { ok: false, error: r.error || '操作失败', data: r.needConfirm ? { playercount: r.playercount, needConfirm: true } : undefined }); };
  if (['broadcast', 'save', 'cmd', 'kick', 'ban'].includes(action)) {
    if (s.type === 'vanilla') return sendJson(res, 400, { ok: false, error: '原版服没有 REST 接口，这个操作用不了' });
    if (!s.token) return sendJson(res, 400, { ok: false, error: '这台还没配 REST 令牌，面板发不了这个操作' });
    // 先绑目标再发：status 问不到或世界名对不上，一律不发（广播串世界/发给已停世界都堵住）
    const target = await verifyRestTarget(s);
    if (!target.ok) return done({ ok: false, status: 409, error: target.error });
    if (action === 'broadcast') {
      const msg = String(body.msg || '').trim();
      if (!msg) return sendJson(res, 400, { ok: false, error: '广播内容不能为空' });
      return done(await rest().call('/v2/server/broadcast', { msg }).catch((e) => ({ ok: false, error: e.message })), '广播已发到这个世界');
    }
    if (action === 'save') return done(await rest().call('/v2/world/save').catch((e) => ({ ok: false, error: e.message })), '这个世界已存档');
    if (action === 'cmd') {
      const cmd = String(body.cmd || '').trim();
      if (!cmd) return sendJson(res, 400, { ok: false, error: '命令不能为空' });
      if (!validGameCmd(cmd)) return sendJson(res, 400, { ok: false, error: '命令不合法：只能一行、最多 1000 字、不能带控制字符' });
      if (isDangerCmd(cmd) && body.confirmDanger !== true) {
        return sendJson(res, 409, { ok: false, needConfirm: true, dangerous: true, error: '这是危险命令（会停服/动玩家或世界数据），确认后再执行：' + redactCmd(cmd), data: { needConfirm: true, dangerous: true } });
      }
      return done(await rest().call('/v3/server/rawcmd', { cmd }).catch((e) => ({ ok: false, error: e.message })), '命令已发到这个世界');
    }
    const player = String(body.player || '').trim();
    if (!player) return sendJson(res, 400, { ok: false, error: '先选一个在线玩家' });
    return done(await rest().call(action === 'kick' ? '/v2/players/kick' : '/v2/players/ban', { player, reason: String(body.reason || '') }).catch((e) => ({ ok: false, error: e.message })), action === 'kick' ? '已踢出这个玩家' : '已封禁这个玩家');
  }
  if (action === 'start' || action === 'stop' || action === 'restart') {
    if (action !== 'stop' && (body.maxPlayers !== undefined || body.serverPassword !== undefined)) {
      if (body.maxPlayers !== undefined) {
        const n = Number(body.maxPlayers);
        if (!Number.isInteger(n) || n < 1 || n > 255) return sendJson(res, 400, { ok: false, error: '玩家上限要填 1 到 255 之间的整数' });
        s.maxPlayers = n;
      }
      if (body.serverPassword !== undefined) s.serverPassword = String(body.serverPassword || '').slice(0, 64);
      saveConfig();
    }
    const startOne = async () => {
      const cur = await instanceRunningState(s);
      if (cur.state === 'running') return { ok: false, status: 409, error: `「${s.name || s.id}」已经在运行了，别重复开启（防双开）` };
      if (cur.state === 'unknown') return { ok: false, status: 409, error: `「${s.name || s.id}」状态问不到（${cur.reason}），没开启，免得双开` };
      if (canRemoteControl(s)) return channelAction(s, 'start');
      if (s.remote) return { ok: false, error: '这台世界在别的机器上，还没配好远程启动（去设置 → 远程机器绑定并配好 SSH 私钥，命令不填就默认）' };
      if (s.type === 'vanilla') return { ok: false, error: '原版服请在总控制台选中它再启动' };
      return startLocalInstance(s);
    };
    const stopOne = async () => {
      if (canRemoteControl(s)) return remoteStop(s);
      if (s.remote) return { ok: false, error: '这台世界在别的机器上，还没配好远程停止，关掉后开不回来，所以不给关' };
      return stopInstance(s, false);
    };
    const r = await withInstanceLock(s, async () => {
      if (action === 'start') return startOne();
      const prep = await prepareStop(s, action, !!body.confirmPlayers);
      if (!prep.ok) return prep;
      if (prep.alreadyStopped) {
        if (action === 'stop') return { ok: true, note: `「${s.name || s.id}」本来就没在跑` };
        return startOne();
      }
      const stopped = await stopOne();
      if (!stopped.ok || action === 'stop') return stopped;
      const after = await waitInstanceState(s, 'stopped', 90000);
      if (after.state !== 'stopped') return { ok: false, status: 409, error: `「${s.name || s.id}」停后状态还没确认停止（${after.reason}），没再开启，免得双开` };
      return startOne();
    });
    overviewCache = { at: 0, data: null };
    return done(r, action === 'start' ? `「${s.name || s.id}」已发送启动，世界加载要一会儿` : action === 'stop' ? `「${s.name || s.id}」已停止` : `「${s.name || s.id}」已重启，世界加载要一会儿`);
  }
  return sendJson(res, 400, { ok: false, error: '不支持的操作' });
});


/* ---- 创造世界：选云服务器 → 用它上面的 TShock 生成世界（本机 / 远程 SSH 同一套脚本）----
 * 模型：一台云服务器装一套 TShock，一个 TShock 能同时跑多个世界。
 * 生成时另起一个临时进程写 .wld，不停正在跑的世界；建好后登记成一个世界，
 * 勾了「建好后开启」就顺手把它开起来（本机直接拉起，远程经 SSH 拉起；
 * 受限钥匙的机器只放行建世界时如实说明，不假装开成功）。 */
const CREATE_WORLD_SCRIPT = String.raw`#!/bin/bash
set -u
SIZE=$1; DIFF=$2; EVIL=$3; SEEDTYPE=$4; SEED=$5; NAME_B64=$6
NAME=$(printf %s "$NAME_B64" | base64 -d 2>/dev/null)
case "$SIZE" in 1|2|3) ;; *) echo "大小不对"; exit 2;; esac
case "$DIFF" in 1|2|3|4) ;; *) echo "难度不对"; exit 2;; esac
case "$EVIL" in 1|2|3) ;; *) echo "邪恶地形不对"; exit 2;; esac
case "$SEEDTYPE" in 1|2|3|4|5|6|7|8|9|10) ;; *) echo "种子类型不对"; exit 2;; esac
case "$SEED" in *[!A-Za-z0-9_-]*) echo "种子只能填字母数字"; exit 2;; esac
case "$NAME" in ''|*/*|*\\*|.*) echo "世界名不对"; exit 2;; esac
BIN=$PANEL_TSHOCK_BIN
if [ -z "$BIN" ] || [ ! -x "$BIN" ]; then
  BIN=""
  for c in "$HOME"/tshock-panel/*/server/TShock.Server /opt/terraria-backends/servers/*/TShock.Server "$HOME"/terraria-backends/servers/*/TShock.Server "$HOME"/opt/terraria-backends/servers/*/TShock.Server /data/terraria-backends/servers/*/TShock.Server "$HOME"/tshock/TShock.Server; do
    if [ -x "$c" ]; then BIN=$c; break; fi
  done
fi
if [ -z "$BIN" ] || [ ! -x "$BIN" ]; then echo "这台服务器上找不到 TShock 服务端程序，先确认它装好了"; exit 2; fi
WORLDS=$PANEL_WORLDS_DIR
if [ -z "$WORLDS" ]; then
  for d in /opt/terraria-backends/data/worlds "$HOME"/terraria-backends/data/worlds "$HOME"/opt/terraria-backends/data/worlds /data/terraria-backends/data/worlds "$HOME"/tshock-panel/*/data/Worlds; do
    if [ -d "$d" ]; then WORLDS=$d; break; fi
  done
fi
if [ -z "$WORLDS" ]; then WORLDS=$(dirname "$BIN")/Worlds; fi
mkdir -p "$WORLDS" || { echo "世界目录建不了：$WORLDS"; exit 2; }
if [ -e "$WORLDS/$NAME.wld" ]; then echo "已有同名世界「$NAME」，换个名字再建"; exit 3; fi
for d in "$HOME/dotnet" "$HOME/.dotnet" /usr/share/dotnet /usr/lib/dotnet; do
  if [ -x "$d/dotnet" ]; then export DOTNET_ROOT=$d DOTNET_ROOT_X64=$d; PATH=$d:$PATH; break; fi
done
TMP=$(mktemp -d /tmp/panel-create-world.XXXXXX) || exit 2
mkdir -p "$TMP/Worlds"
{
  printf '%s\n' n "$SIZE" "$DIFF" "$EVIL" "$NAME" "$SEED"
  if [ "$SEEDTYPE" = 1 ]; then printf '%s\n' '' ''; else printf '%s\n' "$SEEDTYPE" ''; fi
  printf '%s\n' 1 8 27999 n ''
} > "$TMP/answers.txt"
echo "用这台的 TShock 生成世界「$NAME」…"
cd "$(dirname "$BIN")" || exit 2
export LANG=C.UTF-8 LC_ALL=C.UTF-8 TSHOCK_LANGUAGE=zh_CN DOTNET_gcServer=0
mkfifo "$TMP/in"
timeout 900 "$BIN" -savedirectory "$TMP" -ip 127.0.0.1 -port 27999 -maxplayers 8 < "$TMP/in" > "$TMP/log.txt" 2>&1 &
PID=$!
exec 3> "$TMP/in"
cat "$TMP/answers.txt" >&3
done_ok=0; last=-1; stable=0
for i in $(seq 1 300); do
  sleep 2
  f=$TMP/Worlds/$NAME.wld
  if [ -f "$f" ]; then
    sz=$(stat -c %s "$f" 2>/dev/null || echo 0)
    if [ "$sz" = "$last" ] && [ "$sz" -gt 100000 ]; then stable=$((stable+1)); else stable=0; fi
    last=$sz
    if [ $stable -ge 3 ]; then done_ok=1; break; fi
  fi
  if ! kill -0 $PID 2>/dev/null; then
    sleep 2
    if [ -f "$TMP/Worlds/$NAME.wld" ]; then done_ok=1; fi
    break
  fi
  if [ $((i % 15)) -eq 0 ]; then echo "生成中…已等 $((i*2)) 秒（机器忙时会慢，别关页面）"; fi
done
exec 3>&-
kill -TERM $PID 2>/dev/null
sleep 2
kill -KILL $PID 2>/dev/null
if [ $done_ok = 1 ] && [ -f "$TMP/Worlds/$NAME.wld" ]; then
  if [ -e "$WORLDS/$NAME.wld" ]; then echo "已有同名世界「$NAME」，没覆盖"; rm -rf "$TMP"; exit 3; fi
  if mv "$TMP/Worlds/$NAME.wld" "$WORLDS/$NAME.wld"; then
    echo "CREATED $NAME.wld"
    echo "世界「$NAME」已建好，存在这台服务器上"
    rm -rf "$TMP"; exit 0
  fi
fi
echo "生成失败，最后的输出："
tail -n 30 "$TMP/log.txt" 2>/dev/null
rm -rf "$TMP"
exit 1
`;
const createWorldJobs = new Map();
function sshStreamLines(ch, cmd, input, onLine, timeoutMs) {
  return new Promise((resolve) => {
    if (!ch || !cmd) return resolve({ ok: false, error: '没配命令' });
    const built = buildSsh(ch, cmd);
    if (built.error) return resolve({ ok: false, error: built.error });
    const cp = execFile('ssh', built.args, { timeout: timeoutMs || 960000, maxBuffer: 16 * 1024 * 1024, env: built.env });
    let buf = ''; let errBuf = '';
    const feed = (chunk, isErr) => {
      if (isErr) { errBuf = (errBuf + chunk).slice(-4000); return; }
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) onLine(line); }
      if (buf.length > 65536) { onLine(buf.slice(0, 400)); buf = ''; } // 无换行洪流不许无限攒内存
    };
    if (cp.stdout) cp.stdout.on('data', (d) => feed(String(d), false));
    if (cp.stderr) cp.stderr.on('data', (d) => feed(String(d), true));
    cp.on('error', (e) => resolve({ ok: false, error: e.message }));
    cp.on('close', (code) => {
      if (buf.trim()) onLine(buf.trim());
      resolve({ ok: code === 0, code, error: errBuf.trim().slice(0, 300) });
    });
    if (input) { try { cp.stdin.end(input); } catch {} } else { try { cp.stdin.end(); } catch {} }
  });
}
function allocGamePort() {
  const used = new Set((config.servers || []).map((x) => Number(x.serverPort || x.port || 0)));
  for (let p = 7777; p < 7900; p++) if (!used.has(p)) return p;
  return 7900 + Math.floor(Math.random() * 200);
}
route('POST', '/api/servers/create-world', async (req, res) => {
  const body = await readBody(req);
  const s = (config.servers || []).find((x) => x.id === String(body.id || ''));
  if (!s) return sendJson(res, 404, { ok: false, error: '先选一台云服务器' });
  if (s.type === 'vanilla') return sendJson(res, 400, { ok: false, error: '这台是原版服，创造世界请选装了 TShock 的服务器' });
  let name = String(body.name || '').trim().slice(0, 40);
if (!name || /[\/\\:*?"<>|\u0000-\u001f]/.test(name) || name.startsWith('.')) {
  return sendJson(res, 400, { ok: false, error: '世界名不能为空，也不能带 / \\: *? " < > | 这些符号'});
}
  // 名字自动唯一：和已登记世界/正在生成的世界撞名就自动加 -2/-3，不让用户改名重来
  {
    const takenNames = new Set([...(config.servers || []).map((x) => String(x.name || '').trim().toLowerCase()),
      ...[...createWorldJobs.values()].filter((j) => j.state === 'running').map((j) => String(j.name || '').toLowerCase())]);
    if (takenNames.has(name.toLowerCase())) {
      const base = name.replace(/-\d+$/, '');
      let n = 2;
      while (takenNames.has((base + '-' + n).toLowerCase())) n++;
      name = (base + '-' + n).slice(0, 40);
    }
}
  const seed = String(body.seed || '').trim();
  if (seed && !/^[A-Za-z0-9_-]{1,40}$/.test(seed)) return sendJson(res, 400, { ok: false, error: '种子只能填字母、数字、横线、下划线，留空随机' });
  const opts = {
    size: Math.min(3, Math.max(1, Number(body.size || 2))),
    diff: Math.min(4, Math.max(1, Number(body.diff || 1))),
    evil: Math.min(3, Math.max(1, Number(body.evil || 2))),
    seedType: Math.min(10, Math.max(1, Number(body.seedType || 1))),
    seed, name, startAfter: body.startAfter !== false,
  };
  const machineKey = String(s.remoteMachineId || s.machine || s.id);
  for (const j of createWorldJobs.values()) {
    if (j.machineKey === machineKey && j.state === 'running') {
      return sendJson(res, 409, { ok: false, error: '这台服务器正在生成一个世界，等它建完再建下一个（生成很吃 CPU）' });
    }
  }
  const job = { id: newJobId('cw_'), machineKey, serverId: s.id, name, state: 'running', lines: [], error: '', worldFile: '', newServerId: '', started: false, port: 0, remote:!!s.remote, startNote: '', at: Date.now()};
  createWorldJobs.set(job.id, job);
  const say = (line) => { job.lines.push(String(line).slice(0, 400)); if (job.lines.length > 200) job.lines.splice(0, job.lines.length - 200); };
  sendJson(res, 200, { ok: true, data: { jobId: job.id, name}});
  (async () => {
    try {
      const nameB64 = Buffer.from(name, 'utf8').toString('base64');
      const args = [opts.size, opts.diff, opts.evil, opts.seedType, seed || '-', nameB64].join(' ');
      let r;
      if (!s.remote) {
        if (IS_WIN) throw new Error('Windows 本机建世界请在总控制台的服务器进程区操作');
        const bin = s.dir ? path.join(s.dir, TS_EXE_NAME) : '';
        const worldsDir = fs.existsSync(centralWorldsDir(config)) ? centralWorldsDir(config) : instanceWorldsDir(s);
        say(`在「${s.machine || '本机'}」上生成…`);
        r = await new Promise((resolve) => {
          const cp = execFile('bash', ['-s', '--', String(opts.size), String(opts.diff), String(opts.evil), String(opts.seedType), seed || '-', nameB64],
            { timeout: 960000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, PANEL_TSHOCK_BIN: bin, PANEL_WORLDS_DIR: worldsDir } });
          let buf = ''; let errBuf = '';
          if (cp.stdout) cp.stdout.on('data', (d) => { buf += String(d); let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) say(l); } });
          if (cp.stderr) cp.stderr.on('data', (d) => { errBuf = (errBuf + String(d)).slice(-4000); });
          cp.on('error', (e) => resolve({ ok: false, error: e.message }));
          cp.on('close', (code) => resolve({ ok: code === 0, code, error: errBuf.trim().slice(0, 300) }));
          try { cp.stdin.end(CREATE_WORLD_SCRIPT.replace("SEED=$5", "SEED=$5; [ \"$SEED\" = '-' ] && SEED=''")); } catch {}
        });
      } else {
        const ch = remoteChannelOf(s);
        if (!ch || !channelAuthReady(ch)) throw new Error('这台云服务器还没配好 SSH（私钥或密码二选一），面板登不上去建世界（去设置 → 远程机器配好）');
        say(`经 SSH 在「${s.machine || ch.machineName || '远程服务器'}」上生成…`);
        const envPrefix = `PANEL_TSHOCK_BIN=${shellQuote(String(s.remoteServerBin || ''))} PANEL_WORLDS_DIR=${shellQuote(String(s.remoteWorldsDir || ''))}`;
        const script = CREATE_WORLD_SCRIPT.replace("SEED=$5", "SEED=$5; [ \"$SEED\" = '-' ] && SEED=''");
        r = await sshStreamLines(ch, `${envPrefix} bash -s -- ${args}`, script, say, 960000);
        const denied = !r.ok && job.lines.some((l) => /denied/i.test(l)) || /denied/i.test(r.error || '');
        if (!r.ok && denied) {
          // 受限钥匙（只放行启停的 ctl）：改走 ctl 的建世界命令，参数仍严格校验
          job.lines = job.lines.filter((l) => !/denied/i.test(l));
          say('这台的钥匙是受限的，改走受限通道建世界…');
          r = await sshStreamLines(ch, `panel-create-world ${args}`, '', say, 960000);
          if (!r.ok && /denied/i.test(r.error || '')) {
            throw new Error('这台服务器的受限钥匙还没放行建世界，需要先给它的 ctl 加上 panel-create-world（不要给面板 root 全权）');
          }
        }
      }
      if (!r.ok) throw new Error(job.lines.filter((l) => /已有同名|找不到|不对|失败/.test(l)).pop() || r.error || '生成失败');
      job.worldFile = name + '.wld';
      // 登记成一个世界（状态表里能看到它在哪台机器、开没开）
      const port = allocGamePort();
      const taken = new Set((config.servers || []).map((x) => x.id));
      let nid = 'tshock-' + deploySlug(name).toLowerCase() + '-' + port;
      while (taken.has(nid)) nid += '-x';
      const item = {
        id: nid, name, type: 'tshock', host: s.host || '127.0.0.1', serverPort: port, restPort: port + 101,
        remote: !!s.remote, dir: s.remote ? '' : (s.dir || ''),
        remoteRootDir: s.remote ? (s.remoteRootDir || '') : '',
        remoteWorldsDir: s.remote ? (s.remoteWorldsDir || '') : '',
        remotePlayersDir: s.remote ? (s.remotePlayersDir || '') : '',
        remotePluginsDir: s.remote ? (s.remotePluginsDir || '') : '',
        token: '', maxPlayers: 8, serverPassword: '', dir: s.dir || '', remote: !!s.remote,
        remoteMachineId: s.remoteMachineId || '', machine: s.machine || '', worldKey: deploySlug(name).toLowerCase(),
        serviceName: '', controlNote: '刚建好的世界，还没开启',
      };
 config.servers.push(item); saveConfig();
 job.newServerId = nid; job.port = port;
      say(`已登记到状态表：${name}（${item.machine || '本机'}，端口 ${port}）`);
      if (opts.startAfter) {
        if (!s.remote && !IS_WIN) {
          const started = await startLocalWorldDetached(item, name).catch((e) => ({ ok: false, error: e.message }));
          if (started.ok) { job.started = true; item.controlNote = ''; saveConfig(); say(`服务器已开启：${name}，端口 ${port}，等它载完世界就能进`); }
          else say(`世界建好了，但开启失败：${started.error || '未知'}。去总控制台点它启动`);
} else if (s.remote) {
  // 远程新世界没有现成的启动通道：如实说没开启，绝不假装开启成功
  job.startNote = '世界已建好，但没有开启：这台是远程机器，新世界在那台上还没有现成的启动服务，不能假装开启。去设置 → 远程机器确认这台的启动方式（命令不填就默认 systemd 服务），再到总控制台开启。';
  item.controlNote = '刚建好的远程世界，还没开启（未配启动通道）'; saveConfig();
  say(job.startNote);
}
      }
      job.state = 'done';
      audit(req, 'servers.create-world', { id: s.id, name, newServerId: nid, started: job.started }, 'ok');
    } catch (e) {
      job.state = 'failed'; job.error = e.message;
      say('失败：' + e.message);
      audit(req, 'servers.create-world', { id: s.id, name }, 'warn');
    }
    setTimeout(() => createWorldJobs.delete(job.id), 30 * 60 * 1000).unref?.();
  })();
});

/* ---- 地图管理：所有服务器的地图（.wld）一览 + 删除（先备份进回收站） ---- */
/** 删图 fail-closed：同机器任一世界状态 unknown 就不删；running 且实际世界/登记名对上不删。
 *  堵旁路：地图删除、文件删除、上传覆盖、世界移动共用这一道，不再各查各的、查不到当没跑。 */
async function assertMapNotInUse(s, world) {
  const want = cleanWorldName(world).toLowerCase();
  const peers = (config.servers || []).filter((o) => mapMachineKey(o) === mapMachineKey(s));
  for (const o of peers.length ? peers : [s]) {
    const cur = await instanceRunningState(o);
    if (cur.state === 'unknown') {
      return { ok: false, status: 409, error: `「${o.name || o.id}」状态问不到（${cur.reason}），没删「${world}」：分不清它是不是正加载这张图，先确认那台机器/世界状态再删` };
    }
    if (cur.state === 'running' && (cleanWorldName(cur.world).toLowerCase() === want || expectedWorldNames(o).has(want) || !cur.world)) {
      return { ok: false, status: 409, error: `「${world}」正在运行（${o.name || o.id}），先停服再删（否则关服时会重新保存一份）` };
    }
  }
  return { ok: true };
}
function mapMachineKey(s){return String(s.remoteMachineId||s.machine||(s.remote?'remote':'local'));}
function mapCleanName(n){return String(n||'').replace(/（[^）]*）\s*$/,'').trim();}
route('GET','/api/servers/maps',async(req,res)=>{
  const groups=[];const seen=new Set();
  for(const s of (config.servers||[])){
    const key=mapMachineKey(s)+'|'+(s.remote?'r':(instanceWorldsDir(s)||centralWorldsDir(config)));
    if(seen.has(key))continue;seen.add(key);
    const machine=String(s.machine||(machineOf(s)?machineOf(s).name||machineOf(s).id:(s.remote?'远程服务器':'本机')));
    let listed;
    if(s.remote){listed=await remoteListFiles(s,'worlds').catch(e=>({ok:false,files:[],error:e.message}));}
    else{const dir=instanceWorldsDir(s)||centralWorldsDir(config);listed=dir?store.listFiles(dir,store.WORLD_EXT):{exists:false,files:[]};listed={ok:true,...listed};}
    const peerStates=[];
    for(const o of (config.servers||[])){if(mapMachineKey(o)===mapMachineKey(s))peerStates.push({o,cur:await instanceRunningState(o)});}
    groups.push({machine,serverId:s.id,remote:!!s.remote,ok:listed.ok!==false,error:listed.error||'',maps:(listed.files||[]).map(f=>{const w=f.name.replace(/\.wld$/i,'');const reg=(config.servers||[]).find(o=>mapMachineKey(o)===mapMachineKey(s)&&expectedWorldNames(o).has(w.toLowerCase()));const hit=peerStates.find(({o,cur})=>cur.state==='running'&&(cleanWorldName(cur.world).toLowerCase()===w.toLowerCase()||expectedWorldNames(o).has(w.toLowerCase())));const unknown=peerStates.some(({cur})=>cur.state==='unknown');return{name:f.name,world:w,size:f.size||0,mtime:f.mtime||0,serverId:reg?reg.id:s.id,running:!!hit,state:hit?'running':(unknown?'unknown':'stopped')};})});
  }
  sendJson(res,200,{ok:true,data:{groups}});
});
route('POST','/api/servers/maps/delete',async(req,res)=>{
  const body=await readBody(req);
  const s=(config.servers||[]).find(x=>x.id===String(body.serverId||''));
  if(!s)return sendJson(res,404,{ok:false,error:'找不到这台服务器'});
  const name=String(body.name||'').trim();
  if(!name||/[\\/]/.test(name)||name.includes('..')||!/\.wld$/i.test(name))return sendJson(res,400,{ok:false,error:'地图文件名不合法'});
  const world=name.replace(/\.wld$/i,'');
  if(String(body.confirm||'').trim()!==world)return sendJson(res,400,{ok:false,error:'确认名字对不上，没删'});
  const guard=await assertMapNotInUse(s,world);
  if(!guard.ok)return sendJson(res,guard.status||409,{ok:false,error:guard.error});
  let trash='';
  try{
    if(s.remote){const r=await remoteRecycleFile(s,'worlds',name);trash=r.trash;}
    else{
      const dir=localWorldsDirFor(s);
      const target=store.safeJoin(dir,name);
      if(!fs.existsSync(target))return sendJson(res,404,{ok:false,error:'地图文件不存在'});
      const stamp=new Date().toISOString().replace(/[:.]/g,'-').slice(0,19);
      trash=path.join(__dirname,'data','recycle','maps-'+stamp);
      fs.mkdirSync(trash,{recursive:true});
      for(const f of fs.readdirSync(dir)){
        if(f===name||f.toLowerCase().startsWith(name.toLowerCase()+'.bak'))fs.renameSync(path.join(dir,f),path.join(trash,f));
      }
    }
  }catch(e){return sendJson(res,400,{ok:false,error:e.message});}
  // 地图没了，对应登记一并移除（允许删到零实例，面板可独立部署），免得状态表留个开不起来的空壳
  const removed=[];
  config.servers=(config.servers||[]).filter(o=>{
    const hit=mapMachineKey(o)===mapMachineKey(s)&&mapCleanName(o.name).toLowerCase()===world.toLowerCase();
    if(hit){removed.push(o.id);return false;}
    return true;
  });
  if(removed.includes(config.activeServer))config.activeServer=config.servers[0]?config.servers[0].id:'';
  if(removed.length){applyActiveServer(config);saveConfig();}
  audit(req,'servers.maps.delete',{serverId:s.id,name,removed},'ok');
  sendJson(res,200,{ok:true,data:{name,trash,removed}});
});

route('GET', '/api/servers/create-world/status', async (req, res, url) => {
  const job = createWorldJobs.get(String(url.searchParams.get('id') || ''));
  if (!job) return sendJson(res, 404, { ok: false, error: '没有这个建世界任务（面板重启过的话任务记录就没了，世界文件以状态表为准）' });
  sendJson(res, 200, { ok: true, data: { id: job.id, state: job.state, lines: job.lines, error: job.error, worldFile: job.worldFile, newServerId: job.newServerId, started: job.started, name: job.name, port: job.port || 0, remote:!!job.remote, startNote: job.startNote || ''}});
});
/** 本机多开：一个 TShock 同时跑多个世界时，每个世界一个独立进程 + 独立存档目录。
 * 面板进程管理器只管一个前台进程，这里用分离进程拉起，日志落到它自己的目录，
 * 停服走 REST /exit（命令框），面板重启不影响它。 */
async function startLocalWorldDetached(item, worldName) {
  const dir = item.dir || config.tshock.dir || '';
  if (!dir || !fs.existsSync(path.join(dir, TS_EXE_NAME))) return { ok: false, error: '找不到 TShock 服务端程序' };
  const dataDir = instanceDataDirOf(config, item);
  const worldsDir = centralWorldsDir(config);
  if (!fs.existsSync(path.join(worldsDir, worldName + '.wld'))) return { ok: false, error: `世界文件「${worldName}.wld」不存在，没开启` };
  // 防双开：换令牌/拉进程前先查，运行中或状态未知都不再拉一份
  const cur = await instanceRunningState(item);
  if (cur.state !== 'stopped') return { ok: false, error: cur.state === 'running' ? `「${item.name || item.id}」已经在运行了，别重复开启` : `「${item.name || item.id}」状态问不到（${cur.reason}），没开启免得双开` };
  ensureInstanceLayout(config, item);
  try { ownerAccount.ensureOwnerAccount(dir, DATA_DIR, logLine, dataDir); } catch {}
  const token = crypto.randomBytes(24).toString('hex');
  item.token = token; item.dataDir = dataDir;
  const cfgDir = path.join(dataDir, 'tshock');
  fs.mkdirSync(cfgDir, { recursive: true });
  const cfgPath = path.join(cfgDir, 'config.json');
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch {}
  cfg.Settings = { ...(cfg.Settings || {}), RestApiEnabled: true, RestApiPort: Number(item.restPort), ServerPort: Number(item.serverPort), MaxSlots: Number(item.maxPlayers || 8), ApplicationRestTokens: { [token]: { Username: 'superadmin', UserGroupName: 'superadmin' } } };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  saveConfig();
  const worldPath = path.join(worldsDir, worldName + '.wld');
  const logPath = path.join(dataDir, 'server.log');
  const out = fs.openSync(logPath, 'a');
  const { spawn } = require('child_process');
  const env = { ...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', TSHOCK_LANGUAGE: 'zh_CN', DOTNET_gcServer: '0' };
  for (const d of [path.join(os.homedir(), 'dotnet'), path.join(os.homedir(), '.dotnet'), '/usr/share/dotnet', '/usr/lib/dotnet']) {
    if (fs.existsSync(path.join(d, 'dotnet'))) { env.DOTNET_ROOT = d; env.DOTNET_ROOT_X64 = d; env.PATH = d + ':' + (env.PATH || ''); break; }
  }
  const child = spawn(path.join(dir, TS_EXE_NAME),
    ['-savedirectory', dataDir, '-ip', '127.0.0.1', '-port', String(item.serverPort), '-maxplayers', String(item.maxPlayers || 8), '-world', worldPath],
    { cwd: dataDir, env, detached: true, stdio: ['pipe', out, out] });
  // 菜单应答：选世界（-world 已指定时可能直接跳过）、人数、端口、转发、密码
  try { child.stdin.write(['1', String(item.maxPlayers || 8), String(item.serverPort), 'n', ''].join('\n') + '\n'); } catch {}
  child.unref();
  // 等 REST 起来确认真开成功（最多 90 秒）
  const c = new TShockClient({ host: '127.0.0.1', restPort: Number(item.restPort), token, timeoutMs: 3000 });
  for (let i = 0; i < 18; i++) {
    await new Promise((r2) => setTimeout(r2, 5000));
    const st = await c.call('/v2/server/status', { players: true }).catch(() => null);
    if (st && st.ok) return { ok: true, pid: child.pid };
    if (child.exitCode !== null) break;
  }
  return { ok: false, error: '进程拉起来了但 REST 90 秒没通，看它目录里的 server.log' };
}


/* ---- 远程机器设置：增删改、密钥生成/粘贴、测试连接、实例绑定 ---- */
function ensureKeysDir() {
  fs.mkdirSync(KEYS_DIR, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(KEYS_DIR, 0o700); } catch {}
}

/* ---- 连接新远程机器后自动检测：扫 TShock 程序 / .wld 世界 / tshock config / systemd 服务 / 运行进程，
 * 有就自动登记成服务器（去重、补齐已有登记），没有就明确回 needDeploy 让前端提示一键部署。
 * 只读扫描，不改远程文件、不重启正在跑的世界；config 里的 REST 令牌只进面板 config，不回前端。 */
function scanB64(v) { try { return Buffer.from(String(v || ''), 'base64').toString('utf8'); } catch { return ''; } }
function scanSlug(v) { return String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40); }
function scanCleanName(v) { return String(v || '').replace(/[（(][^）)]*[）)]\s*$/, '').trim().toLowerCase(); }
function commonPrefixLen(a, b) {
  const x = String(a || '').split('/'); const y = String(b || '').split('/');
  let n = 0; while (n < x.length && n < y.length && x[n] === y[n]) n++;
  return n;
}
async function scanRemoteMachine(m) {
  if (!m || !m.host || !machineAuthReady(m)) return { ok: false, error: '还没配好 SSH 地址和登录方式（私钥或密码二选一）', needDeploy: false };
  const roots = [m.rootDir, m.worldsDir, '$HOME', '/opt', '/data', '/srv'].filter(Boolean);
  const script = [
    'b64(){ printf %s "$1" | base64 | tr -d "\\n"; }',
    'echo SCAN_BEGIN',
    'uname -s 2>/dev/null | sed "s/^/OS\\t/"',
    'for r in ' + roots.map((r) => shellQuote(String(r))).join(' ') + '; do ' + shellExpandVar('r') + ' [ -d "$r" ] || continue;',
    ' find "$r" -maxdepth 7 \\( -name .cache -o -name .dotnet -o -name node_modules -o -name .local \\) -prune -o -type f \\( -name "TShock.Server" -o -name "TShock.Server.exe" -o -name "TerrariaServer*" \\) -print 2>/dev/null;',
    'done | sort -u | head -n 40 | while IFS= read -r f; do printf "BIN\\t%s\\n" "$(b64 "$f")"; done',
    'for r in ' + roots.map((r) => shellQuote(String(r))).join(' ') + '; do ' + shellExpandVar('r') + ' [ -d "$r" ] || continue;',
    ' find "$r" -maxdepth 7 \\( -name .cache -o -name .dotnet -o -name node_modules -o -name .local \\) -prune -o -type f -name "*.wld" -print 2>/dev/null;',
    'done | sort -u | head -n 80 | while IFS= read -r f; do printf "WLD\\t%s\\t%s\\t%s\\n" "$(b64 "$f")" "$(stat -c %s "$f" 2>/dev/null || echo 0)" "$(stat -c %Y "$f" 2>/dev/null || echo 0)"; done',
    'for r in ' + roots.map((r) => shellQuote(String(r))).join(' ') + '; do ' + shellExpandVar('r') + ' [ -d "$r" ] || continue;',
    ' find "$r" -maxdepth 7 \\( -name .cache -o -name .dotnet -o -name node_modules -o -name .local \\) -prune -o -type f -path "*/tshock/config.json" -print 2>/dev/null;',
    'done | sort -u | head -n 40 | while IFS= read -r f; do sz=$(stat -c %s "$f" 2>/dev/null || echo 0); if [ "$sz" -lt 262144 ]; then printf "CFG\\t%s\\t%s\\n" "$(b64 "$f")" "$(base64 < "$f" | tr -d "\\n")"; fi; done',
    'if command -v systemctl >/dev/null 2>&1; then systemctl list-units --type=service --all --no-legend --no-pager 2>/dev/null | grep -iE "terraria|tshock" | head -n 40 | while read -r unit load active rest; do printf "SVC\\t%s\\t%s\\n" "$unit" "$active"; done; fi',
    'ps -eo args= 2>/dev/null | grep -iE "TShock.Server|TerrariaServer" | grep -v grep | head -n 40 | while IFS= read -r line; do printf "PROC\\t%s\\n" "$(b64 "$line")"; done',
    'echo SCAN_END',
  ].join('\n');
  const ch = machineChannel(m);
  const r = await sshRun(ch, 'bash -lc ' + shellQuote(script), 90000);
  const out = String(r.state || '');
  if (!out.includes('SCAN_BEGIN')) {
    const denied = /denied/i.test(r.error || out);
    return { ok: false, needDeploy: false, restricted: denied,
      error: denied ? '这台的钥匙是受限的（只放行启停命令），面板检测不了它上面装了什么；世界请手动绑定，或给钥匙放行只读检测' : ('自动检测没跑成：' + (r.error || 'SSH 没通')) };
  }
  const bins = []; const worlds = []; const cfgs = []; const svcs = []; const procs = []; let osName = '';
  for (const line of out.split('\n')) {
    const parts = line.split('\t');
    if (parts[0] === 'OS') osName = (parts[1] || '').trim();
    else if (parts[0] === 'BIN') { const v = scanB64(parts[1]); if (v && !bins.includes(v)) bins.push(v); }
    else if (parts[0] === 'WLD') { const v = scanB64(parts[1]); if (v && !worlds.some((w) => w.path === v)) worlds.push({ path: v, size: Number(parts[2] || 0), mtime: Number(parts[3] || 0) * 1000 }); }
    else if (parts[0] === 'CFG') {
      const cfgPath = scanB64(parts[1]); let settings = {};
      try { const j = JSON.parse(scanB64(parts[2])); settings = j.Settings || j || {}; } catch {}
      const tokens = settings.ApplicationRestTokens && typeof settings.ApplicationRestTokens === 'object' ? Object.keys(settings.ApplicationRestTokens) : [];
      cfgs.push({ path: cfgPath, restPort: Number(settings.RestApiPort || 0), serverPort: Number(settings.ServerPort || 0),
        maxPlayers: Number(settings.MaxSlots || 0), restEnabled: settings.RestApiEnabled === true, token: tokens[0] || '' });
    }
    else if (parts[0] === 'SVC' && parts[1]) svcs.push({ unit: parts[1].replace(/\.service$/, ''), active: parts[2] || '' });
    else if (parts[0] === 'PROC') { const v = scanB64(parts[1]); if (v) procs.push(v); }
  }
  const found = bins.length > 0 || worlds.length > 0;
  const added = []; const updated = []; const existing = [];
  if (!Array.isArray(config.servers)) config.servers = [];
  const usedGamePorts = () => new Set(config.servers.map((x) => Number(x.serverPort || x.port || 0)).filter(Boolean));
  const allocPort = (want) => {
    const used = usedGamePorts();
    if (want && want >= 1024 && want <= 65535 && !used.has(want)) return want;
    for (let p = 7777; p < 7900; p++) if (!used.has(p)) return p;
    return 7900;
  };
  const nearest = (list, target, getPath) => {
    let best = null; let bestScore = -1;
    for (const it of list) { const sc = commonPrefixLen(getPath(it), target); if (sc > bestScore) { bestScore = sc; best = it; } }
    return bestScore >= 2 ? best : (list[0] || null);
  };
  const procPortFor = (worldPath, cfg) => {
    for (const line of procs) {
      const pm = line.match(/-port\s+(\d{2,5})/);
      if (!pm) continue;
      if (worldPath && line.includes(worldPath)) return Number(pm[1]);
      if (cfg && cfg.serverPort && Number(pm[1]) === cfg.serverPort) return Number(pm[1]);
    }
    return 0;
  };
  const serviceFor = (name) => {
    const slug = scanSlug(name);
    const hit = svcs.find((x) => slug && scanSlug(x.unit).includes(slug)) || (svcs.length === 1 ? svcs[0] : null);
    return hit ? hit.unit : '';
  };
  const registerOne = (world) => {
    const worldName = world ? world.path.split('/').pop().replace(/\.wld$/i, '') : '';
    const bin = world ? nearest(bins, world.path, (x) => x) : (bins[0] || '');
    const cfg = world ? nearest(cfgs, world.path, (x) => x.path) : (cfgs[0] || null);
    const name = worldName || ((m.name || '远程机器') + ' TShock');
    let item = config.servers.find((x) => x.remoteMachineId === m.id && world && x.remoteWorldFile === world.path)
      || config.servers.find((x) => (x.remoteMachineId === m.id || (!x.remoteMachineId && scanCleanName(x.machine) === scanCleanName(m.name)))
        && (scanCleanName(x.name) === scanCleanName(name) || (world && scanSlug(x.worldKey) === scanSlug(worldName))));
    const isNew = !item;
    if (!item) {
      const taken = new Set(config.servers.map((x) => x.id));
      let id = 'tshock-' + (scanSlug(name) || 'remote') + '-' + allocPort(0);
      while (taken.has(id)) id += '-x';
      item = { id, name, type: 'tshock', host: m.host, serverPort: 0, restPort: 0, token: '', maxPlayers: 16,
        serverPassword: '', dir: '', remote: true, remoteMachineId: m.id, machine: m.name || m.id,
        worldKey: scanSlug(worldName) || scanSlug(name) || id, serviceName: '', controlNote: '' };
      config.servers.push(item);
    }
    const before = JSON.stringify([item.remoteMachineId, item.machine, item.remoteWorldFile, item.remoteServerBin, item.serviceName, item.token ? 1 : 0, item.serverPort, item.restPort]);
    item.remote = true; item.remoteMachineId = m.id; item.machine = m.name || m.id;
    if (world) { item.remoteWorldFile = world.path; item.remoteWorldsDir = item.remoteWorldsDir || world.path.split('/').slice(0, -1).join('/'); }
    if (bin) {
      item.remoteServerBin = bin;
      const binDir = bin.split('/').slice(0, -1).join('/');
      item.remoteRootDir = item.remoteRootDir || binDir;
      item.remotePluginsDir = item.remotePluginsDir || (binDir + '/ServerPlugins');
    }
    if (!item.serviceName) item.serviceName = serviceFor(name);
    if (!item.token && cfg && cfg.token) item.token = cfg.token;
    if (cfg && cfg.maxPlayers >= 1 && cfg.maxPlayers <= 255 && isNew) item.maxPlayers = cfg.maxPlayers;
    const wantPort = procPortFor(world && world.path, cfg) || (cfg && cfg.serverPort) || 0;
    if (isNew || !item.serverPort) item.serverPort = allocPort(wantPort);
    if (isNew || !item.restPort) item.restPort = (cfg && cfg.restPort) || (item.serverPort + 101);
    if (!item.host || item.host === '127.0.0.1') item.host = m.host;
    if (isNew) {
      item.controlNote = !world ? '自动检测到 TShock 程序，还没有世界：去创造世界建一个'
        : !bin ? '自动检测到世界，但没找到 TShock 程序：确认这台装好了再开启'
        : (!cfg || !cfg.token || !cfg.restEnabled) ? '已自动检测加入；这台的 REST 还没开或没令牌，面板暂时看不到在线状态，开 REST 后重新检测'
        : '';
      added.push({ id: item.id, name: item.name, port: item.serverPort });
    } else {
      const after = JSON.stringify([item.remoteMachineId, item.machine, item.remoteWorldFile, item.remoteServerBin, item.serviceName, item.token ? 1 : 0, item.serverPort, item.restPort]);
      (after !== before ? updated : existing).push({ id: item.id, name: item.name, port: item.serverPort });
    }
    return item;
  };
  if (worlds.length) for (const w of worlds) registerOne(w);
  else if (bins.length) registerOne(null);
  if (found) {
    if (!m.rootDir && bins[0]) m.rootDir = bins[0].split('/').slice(0, -1).join('/');
    if (!m.worldsDir && worlds[0]) m.worldsDir = worlds[0].path.split('/').slice(0, -1).join('/');
  }
  const summary = { found, needDeploy: !found, os: osName, tshockCount: bins.length, worldCount: worlds.length,
    serviceCount: svcs.length, runningCount: procs.length, added, updated, existing };
  // 投影保真：新登记成为当前世界时先把它的地址/端口/令牌投影进 tshock 段，
  // 否则 saveConfig 的反向同步会拿旧默认值（127.0.0.1:7777）覆盖刚检测到的真值
  const touchedIds = [...added, ...updated, ...existing].map((x) => x.id);
  if (touchedIds.length) {
    if (!config.servers.some((x) => x.id === config.activeServer)) config.activeServer = touchedIds[0];
    if (touchedIds.includes(config.activeServer)) applyActiveServer(config);
  }
  m.lastScanAt = Date.now();
  m.lastScan = { found, needDeploy: !found, tshockCount: bins.length, worldCount: worlds.length, added: added.length, at: m.lastScanAt };
  saveConfig();
  overviewCache = { at: 0, data: null };
  return { ok: true, ...summary,
    note: found
      ? `自动检测完成：找到 ${bins.length} 套 TShock、${worlds.length} 个世界` + (added.length ? `，已自动加入 ${added.length} 个服务器（${added.map((x) => x.name).join('、')}）` : '，都已经在面板里了') + (updated.length ? `，补齐 ${updated.length} 个已有登记` : '')
      : '自动检测完成：这台机器上没找到 TShock 也没找到世界。用下面的一键部署装一套，就能直接开服。' };
}
route('POST', '/api/remote-machines/scan', async (req, res) => {
  const body = await readBody(req);
  const m = remoteMachines().find((x) => x.id === String(body.id || ''));
  if (!m) return sendJson(res, 404, { ok: false, error: '没有这台远程机器' });
  const scan = await scanRemoteMachine(m);
  audit(req, 'remote-machines.scan', { id: m.id, found: !!scan.found, added: (scan.added || []).length, needDeploy: !!scan.needDeploy }, scan.ok ? 'ok' : 'warn');
  sendJson(res, scan.ok ? 200 : 400, { ok: scan.ok, data: { scan }, error: scan.error || '', note: scan.note || '' });
});

/* ---- 一键部署：选机器→选版本/插件→SSH 装 TShock 建世界→绑回面板 ----
 * Linux 全流程；Windows 目标机需先开 OpenSSH Server，面板用 PowerShell 命令部署。
 * 不覆盖已有目录；私钥不回显；下载只许 GitHub 官方 Release 与用户填的 https 插件链接。 */
const deployJobs = new Map();
function pruneDeployJobs() {
  if (deployJobs.size <= 20) return;
  for (const [k, v] of deployJobs) {
    if (deployJobs.size <= 20) break;
    if (v.state !== 'running') deployJobs.delete(k);
  }
}
let tshockVersionsCache = { at: 0, data: null };
async function tshockReleases() {
  if (tshockVersionsCache.data && Date.now() - tshockVersionsCache.at < 3600000) return tshockVersionsCache.data;
  try {
    const r = await fetch('https://api.github.com/repos/Pryaxis/TShock/releases?per_page=15', { headers: { 'user-agent': 'tshock-server-console' }, signal: AbortSignal.timeout(10000) });
    if (r.ok) {
      const j = await r.json();
      const data = (Array.isArray(j) ? j : []).map((x) => ({ tag: x.tag_name, name: x.name || x.tag_name, assets: (x.assets || []).map((a) => ({ name: a.name, url: a.browser_download_url })) })).filter((x) => x.tag);
      if (data.length) { tshockVersionsCache = { at: Date.now(), data }; return data; }
    }
  } catch {}
  return tshockVersionsCache.data || [{ tag: 'v6.2.2', name: 'TShock 6.2.2（离线兜底列表）', assets: [] }, { tag: 'v6.2.1', name: 'TShock 6.2.1', assets: [] }];
}
route('GET', '/api/tshock/versions', async (req, res) => {
  const data = await tshockReleases();
  sendJson(res, 200, { ok: true, data: { versions: data.map((x) => ({ tag: x.tag, name: x.name })) } });
});
function deploySlug(name) { return String(name || 'world').replace(/[^A-Za-z0-9_-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'world'; }
route('POST', '/api/remote-machines/deploy', async (req, res) => {
  const body = await readBody(req);
  const m = remoteMachines().find((x) => x.id === String(body.machineId || ''));
  if (!m) return sendJson(res, 404, { ok: false, error: '先选一台远程机器（设置 → 远程机器添加）' });
  const osKind = body.os === 'windows' ? 'windows' : 'linux';
  const version = String(body.version || '').trim();
  if (!/^v?\d+\.\d+\.\d+$/.test(version)) return sendJson(res, 400, { ok: false, error: 'TShock 版本格式不对，例如 v6.2.2' });
  const worldName = String(body.worldName || '').trim().slice(0, 40);
  if (!worldName || /['"\\`$;|&<>]/.test(worldName)) return sendJson(res, 400, { ok: false, error: '世界名不能为空，也不能带引号等特殊符号' });
  const port = Math.min(65535, Math.max(1024, Number(body.port || 7777)));
  const restPort = Math.min(65535, Math.max(1024, Number(body.restPort || port + 100)));
  const seed = String(body.seed || '').trim();
  if (seed && !/^\d{1,20}$/.test(seed)) return sendJson(res, 400, { ok: false, error: '种子只能填数字，留空随机' });
  const pluginUrls = (Array.isArray(body.pluginUrls) ? body.pluginUrls : []).map(String).filter(Boolean).slice(0, 20);
  for (const u of pluginUrls) if (!/^https:\/\/[A-Za-z0-9_.-]+\/[^\s'"]+$/.test(u)) return sendJson(res, 400, { ok: false, error: '插件链接只许 https 直链：' + u.slice(0, 80) });
  if (!m.host || !machineAuthReady(m)) return sendJson(res, 400, { ok: false, error: `「${m.name}」还没配好 SSH 地址和登录方式（私钥或密码二选一），先在远程机器卡里配好并测试连接` });
  const slug = deploySlug(worldName) + '-' + port;
  const token = crypto.randomBytes(24).toString('hex');
  const job = { id: newJobId('dep_'), machineId: m.id, os: osKind, version, worldName, port, restPort, slug, dryRun: !!body.dryRun, state: 'running', steps: [], error: '', instanceId: '' };
  deployJobs.set(job.id, job);
  pruneDeployJobs();
  const step = (name, ok, note) => job.steps.push({ name, ok: !!ok, note: String(note || '').slice(0, 300), at: Date.now() });
  sendJson(res, 200, { ok: true, data: { jobId: job.id } });
  (async () => {
    try {
      const releases = await tshockReleases();
      const rel = releases.find((x) => x.tag === version || x.tag === 'v' + version.replace(/^v/, ''));
      const asset = rel && rel.assets.find((a) => osKind === 'windows' ? /win/i.test(a.name) && /\.zip$/i.test(a.name) : /linux/i.test(a.name) && /\.zip$/i.test(a.name));
      if (!asset && !job.dryRun) throw new Error(`官方 Release 里没找到 ${version} 的 ${osKind === 'windows' ? 'Windows' : 'Linux'} 包，换个版本试试`);
      step('选版本', true, rel ? `${rel.tag} ${asset ? asset.name : '（干跑未下载）'}` : version);
      const ch = machineChannel(m);
      if (job.dryRun) {
        step('干跑校验', true, `将部署到 ${m.name} 的 ~/tshock-panel/${slug}，端口 ${port}，REST ${restPort}，插件 ${pluginUrls.length} 个；未真执行`);
        job.state = 'done'; return;
      }
      const answers = ['n', String(Math.min(3, Math.max(1, Number(body.size || 2)))), '1', '2', worldName, seed, '', '', '16', String(port), 'n', ''];
      let script;
      if (osKind === 'linux') {
        script = `set -e
BASE="$HOME/tshock-panel/${slug}"
if [ -e "$BASE" ]; then echo "目录已存在，不覆盖：$BASE"; exit 3; fi
mkdir -p "$BASE/server" "$BASE/data/Worlds" "$BASE/data/tshock"
cd "$BASE/server"
curl -fsSL -o tshock.zip '${asset.url}'
python3 -c "import zipfile,sys;z=zipfile.ZipFile('tshock.zip');bad=[n for n in z.namelist() if n.startswith('/') or '..' in n.replace(chr(92),'/').split('/')];sys.exit(1) if bad else z.extractall('.')"
chmod +x TShock.Server 2>/dev/null || true
if ! command -v dotnet >/dev/null 2>&1 && [ ! -x "$HOME/.dotnet/dotnet" ]; then curl -fsSL https://dot.net/v1/dotnet-install.sh -o /tmp/dotnet-install.sh && bash /tmp/dotnet-install.sh --channel 9.0 --install-dir "$HOME/.dotnet" >/dev/null; fi
export PATH="$HOME/.dotnet:$PATH"
for u in ${pluginUrls.map((u) => `'${u}'`).join(' ') || "''"}; do [ -n "$u" ] && curl -fsSL -o "ServerPlugins/$(basename "$u")" "$u" || true; done
cat > "$BASE/data/tshock/config.json" <<JSON
{"Settings":{"RestApiEnabled":true,"RestApiPort":${restPort},"ApplicationRestTokens":{"${token}":{"Username":"superadmin","UserGroupName":"superadmin"}},"ServerPort":${port},"MaxSlots":16}}
JSON
cat > "$BASE/start.sh" <<'EOS'
#!/bin/bash
cd "$(dirname "$0")/server"
export PATH="$HOME/.dotnet:$PATH"
exec ./TShock.Server -savedirectory "$(dirname "$0")/data" -port ${port} -maxplayers 16
EOS
chmod +x "$BASE/start.sh"
printf '%s\n' ${answers.map((a) => `'${a.replace(/'/g, '')}'`).join(' ')} > "$BASE/answers.txt"
nohup bash -c "cat '$BASE/answers.txt'; sleep infinity" | nohup "$BASE/start.sh" > "$BASE/server.log" 2>&1 &
echo $! > "$BASE/server.pid"
sleep 2
echo DEPLOY_STARTED`;
      } else {
        script = `$ErrorActionPreference='Stop'
$base=Join-Path $HOME 'tshock-panel\\${slug}'
if (Test-Path $base) { Write-Error "目录已存在，不覆盖：$base"; exit 3 }
New-Item -ItemType Directory -Force -Path "$base\\server","$base\\data\\Worlds","$base\\data\\tshock" | Out-Null
Invoke-WebRequest -Uri '${asset.url}' -OutFile "$base\\tshock.zip"
Expand-Archive -Force "$base\\tshock.zip" "$base\\server"
@'
{"Settings":{"RestApiEnabled":true,"RestApiPort":${restPort},"ApplicationRestTokens":{"${token}":{"Username":"superadmin","UserGroupName":"superadmin"}},"ServerPort":${port},"MaxSlots":16}}
'@ | Set-Content -Encoding UTF8 "$base\\data\\tshock\\config.json"
${pluginUrls.map((u) => `Invoke-WebRequest -Uri '${u}' -OutFile "$base\\server\\ServerPlugins\\${u.split('/').pop()}"`).join('\n')}
@(${answers.map((a) => `'${a.replace(/'/g, '')}'`).join(',')}) | Set-Content -Encoding UTF8 "$base\\answers.txt"
Start-Process -FilePath "$base\\server\\TShock.Server.exe" -ArgumentList @('-savedirectory',"$base\\data",'-port','${port}','-maxplayers','16') -RedirectStandardInput "$base\\answers.txt" -RedirectStandardOutput "$base\\server.log" -WindowStyle Hidden
Write-Output DEPLOY_STARTED`;
      }
      step('SSH 部署', true, osKind === 'windows' ? '经 PowerShell 在目标机下载安装' : '经 SSH 在目标机下载安装');
      const cmd = osKind === 'windows' ? `powershell -NoProfile -Command "${script.replace(/"/g, '\\"').replace(/\n/g, '; ')}"` : `bash -lc '${script.replace(/'/g, `'\\''`)}'`;
      const r = await sshRun(ch, cmd, 600000);
      if (!r.ok || !String(r.state || '').includes('DEPLOY_STARTED')) throw new Error('目标机部署失败：' + (r.error || r.state || 'SSH 没通，检查地址/私钥或密码/目标机是否开机'));
      step('装 TShock 并启动', true, '已启动，世界生成中');
      // 建实例并绑定（REST 地址先填机器地址，隧道用户可在设置里改 host）
      const taken = new Set((config.servers || []).map((x) => x.id));
      let n = (config.servers || []).length + 1; let id = `tshock-${n}`; while (taken.has(id)) id = `tshock-${++n}`;
      const item = { id, name: worldName, type: 'tshock', host: String(body.restHost || m.host), serverPort: port, restPort, token, maxPlayers: 16, serverPassword: '', dir: '', remote: true, remoteMachineId: m.id, machine: m.name || m.id, worldKey: slug, serviceName: '', controlNote: '' };
      config.servers.push(item); saveConfig();
      job.instanceId = id;
      step('绑定到面板', true, `实例 ${id} 已绑定 ${m.name}`);
      // 验证 REST（最多等 90 秒）
      let okRest = false;
      for (let i = 0; i < 18; i++) {
        await new Promise((res2) => setTimeout(res2, 5000));
        const c = new TShockClient({ host: item.host, restPort, token, timeoutMs: 3000 });
        const st = await c.call('/v2/server/status', { players: true }).catch(() => null);
        if (st && st.ok) { okRest = true; break; }
      }
      step('验证 REST', okRest, okRest ? 'REST 已通，面板能管这个世界了' : 'REST 还没通：世界可能还在生成，或目标机防火墙没放行 REST 端口；实例已建好，稍后在总览刷新看');
      job.state = 'done';
      audit(req, 'remote-machines.deploy', { machineId: m.id, os: osKind, version, worldName, port, ok: true }, 'ok');
    } catch (e) {
      job.state = 'failed'; job.error = e.message;
      step('失败', false, e.message);
      audit(req, 'remote-machines.deploy', { machineId: m.id, os: osKind, version, worldName, port, ok: false }, 'warn');
    } finally {
      pruneDeployJobs();
      setTimeout(() => deployJobs.delete(job.id), 30 * 60 * 1000).unref?.();
    }
  })();
});
route('GET', '/api/remote-machines/deploy/status', async (req, res, url) => {
  const job = deployJobs.get(String(url.searchParams.get('id') || ''));
  if (!job) return sendJson(res, 404, { ok: false, error: '没有这个部署任务' });
  // 只回进度需要的字段，机器 id/内部标识不外带
  sendJson(res, 200, { ok: true, data: {
    id: job.id, state: job.state, steps: job.steps, error: sanitizeErrorText(job.error || ''),
    instanceId: job.instanceId, worldName: job.worldName, port: job.port, dryRun: job.dryRun,
  } });
});
route('GET', '/api/remote-machines', async (req, res) => {
  sendJson(res, 200, {
    ok: true,
    data: {
      machines: allMachines(),
      instances: (config.servers || []).map((s) => ({
        id: s.id, name: s.name || s.id, remote: !!s.remote,
        machine: String(s.machine || (!s.remote ? localMachineName() : '')),
        machineId: machineIdOf(s),
        remoteMachineId: s.remoteMachineId || '', serviceName: s.serviceName || '', worldKey: s.worldKey || '',
      })),
    },
  });
});
/* 连接串自动识别（与前端同规则）：ssh user@host -p 端口 / user@host:端口 / ssh://user@host:端口。
 * 私钥本身不含地址，拆不出就留空等用户补地址；其余字段不填走默认（端口 22、账号 root、名称用地址）。 */
function parseSshConn(text) {
  const outside = String(text || '').replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, ' ');
  const out = {};
  const setPort = (p) => { const n = Number(p); if (Number.isInteger(n) && n >= 1 && n <= 65535) out.port = n; };
  let m = outside.match(/ssh:\/\/(?:([^@\s/:]+)@)?([^\s/:]+)(?::(\d{1,5}))?/i);
  if (m) { if (SSH_USER_RE.test(m[1] || '')) out.user = m[1]; if (SSH_HOST_RE.test(m[2] || '')) out.host = m[2]; setPort(m[3]); }
  if (!out.host) {
    m = outside.match(/(?:^|[\s'"])([A-Za-z_][A-Za-z0-9_-]*)@([A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?)(?::(\d{1,5}))?(?=$|[\s'"])/);
    if (m) { if (SSH_USER_RE.test(m[1])) out.user = m[1]; if (SSH_HOST_RE.test(m[2])) out.host = m[2]; setPort(m[3]); }
  }
  const pm = outside.match(/(?:^|\s)-p\s*(\d{1,5})(?=$|\s)/);
  if (pm) setPort(pm[1]);
  const lm = outside.match(/(?:^|\s)-l\s+([A-Za-z_][A-Za-z0-9_-]*)(?=$|\s)/);
  if (lm && SSH_USER_RE.test(lm[1])) out.user = lm[1];
  if (!out.host && /(?:^|\s)ssh(?:\s|$)/.test(outside)) {
    const toks = outside.trim().split(/\s+/);
    for (let i = 0; i < toks.length; i++) {
      if (['-i', '-p', '-l', '-o', '-F', '-J'].includes(toks[i])) { i++; continue; }
      const bareHost = toks[i].replace(/^['"]|['"]$/g, '');
      if (i > 0 && SSH_HOST_RE.test(bareHost) && /[0-9.]/.test(bareHost) && bareHost !== 'ssh') { out.host = bareHost; break; }
    }
  }
  return out;
}
route('POST', '/api/remote-machines', async (req, res) => {
  const body = await readBody(req);
  if (String(body.id || '') === LOCAL_MACHINE_ID) return sendJson(res, 400, { ok: false, error: '本机是自动检测加入的，不用填 SSH，也不能改名删除' });
  if (!Array.isArray(config.remoteMachines)) config.remoteMachines = [];
  let m = body.id ? config.remoteMachines.find((x) => x.id === String(body.id)) : null;
  if (!m) {
    const id = 'm' + Date.now().toString(36);
    m = { id, publicKey: '' };
    config.remoteMachines.push(m);
  }
  // 有连接串/私钥就先自动识别：地址、账号、端口能拆就拆，前面的格子可不填；不填走默认
  const parsed = { ...parseSshConn(body.privateKey), ...parseSshConn(body.host), ...parseSshConn(body.conn) };
  const hostRaw = String(body.host || '').trim().slice(0, 200);
  const hostIn = (SSH_HOST_RE.test(hostRaw) ? hostRaw : '') || parsed.host || '';
  const userRaw = String(body.user || '').trim().slice(0, 60);
  const userIn = (userRaw && userRaw !== 'root' ? userRaw : (parsed.user || userRaw || 'root'));
  if (hostRaw && !hostIn) return sendJson(res, 400, { ok: false, error: 'SSH 地址没识别出来：填 IP 或域名，或粘 ssh 账号@地址 -p 端口 这样的连接串' });
  if (!SSH_USER_RE.test(userIn)) return sendJson(res, 400, { ok: false, error: 'SSH 账号格式不对：以字母或下划线开头，只许字母、数字、横线、下划线' });
  const nameRaw = String(body.name || '').trim();
  m.name = String((nameRaw && !['远程机器', '远程服务器'].includes(nameRaw) ? nameRaw : (hostIn || nameRaw || m.name || '远程机器'))).slice(0, 60);
  m.host = hostIn;
  m.port = Math.min(65535, Math.max(1, Number(body.port) || parsed.port || 22));
  m.user = userIn;
  m.startCmd = String(body.startCmd || '').slice(0, 500);
  m.stopCmd = String(body.stopCmd || '').slice(0, 500);
  m.statusCmd = String(body.statusCmd || '').slice(0, 500);
  m.proxy = String(body.proxy || '').trim().slice(0, 300);
  const keyBlock = String(body.privateKey || body.conn || '').match(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/);
  if (body.privateKey || keyBlock) {
    const key = (keyBlock ? keyBlock[0] : String(body.privateKey).trim()) + '\n';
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
  // SSH 密码与私钥二选一：填了新密码就加密保存（不回显）；clearPassword 明确清除；留空不改
  if (body.sshPassword) {
    const pw = String(body.sshPassword);
    if (pw.length > 512) return sendJson(res, 400, { ok: false, error: 'SSH 密码太长了（最多 512 个字符）' });
    saveMachinePassword(m.id, pw);
  } else if (body.clearPassword) {
    try { fs.unlinkSync(machinePasswordPath(m.id)); } catch {}
  }
  if (body.authMethod === 'password' || body.authMethod === 'key') m.authMethod = body.authMethod;
  else if (body.sshPassword) m.authMethod = 'password';
  else if (body.privateKey || keyBlock) m.authMethod = 'key';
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
  m.authMethod = 'key';
  delete m.sshTestOkAt; delete m.sshTestSig; // 换了钥匙，旧的测通作废，回到「已填未测通」
  try { fs.unlinkSync(kp + '.pub'); } catch {}
  saveConfig();
  audit(req, 'remote-machines.generate-key', { id: m.id }, 'ok');
  sendJson(res, 200, { ok: true, data: { machine: publicMachine(m) }, note: '把公钥加到目标机的 ~/.ssh/authorized_keys 里，面板就能用这把钥匙登录了' });
});
route('POST', '/api/remote-machines/test', async (req, res) => {
  const body = await readBody(req);
  const m = remoteMachines().find((x) => x.id === String(body.id || ''));
  if (!m) return sendJson(res, 404, { ok: false, error: '没有这台远程机器' });
  if (!machineAuthReady(m)) return sendJson(res, 400, { ok: false, error: authMethodOf(m) === 'password' ? '还没填 SSH 密码：在这台机器卡里填密码保存后再测试' : '还没配私钥：先生成密钥对把公钥装到目标机，或粘贴已有私钥，也可以改用密码登录' });
  const ch = machineChannel(m);
  const r = await sshRun(ch, 'echo panel-ok', 20000);
  const bound = (config.servers || []).find((s) => s.remoteMachineId === m.id);
  let statusOut = '';
  let restrictedKey = false;
  if (!r.ok || !String(r.state).includes('panel-ok')) {
    // 受限钥匙（forced command，只放行启停/状态，如阿里云天顶那把）会把 echo 挡成 denied，
    // 但 SSH 本身是通的。改用已绑定世界的状态命令确认：能回 active/inactive 等就判通，
    // 不把「钥匙受限」误报成「连不上」；自动检测跑不了会在下面如实说明。
    if (bound) {
      const sr = await channelAction(bound, 'status').catch(() => null);
      const st = String((sr && sr.state) || '').trim();
      if (sr && (sr.ok || /^(active|inactive|failed|activating|deactivating|reloading)$/i.test(st))) {
        restrictedKey = true;
        statusOut = st.slice(0, 200);
      }
    }
    if (!restrictedKey) {
      const why = /permission denied/i.test(r.error || '') ? (authMethodOf(m) === 'password' ? 'SSH 登录被拒：密码或账号不对，或目标机不许密码登录' : 'SSH 登录被拒：公钥还没装到目标机的 authorized_keys，或账号不对')
        : /timed out|timeout|connection refused|no route/i.test(r.error || '') ? '连不上：检查地址、端口和目标机防火墙'
        : /^denied$/i.test(String(r.error || '').trim()) ? 'SSH 能连上，但这把钥匙是受限的（只放行启停命令），且状态命令也没问通：检查绑定世界的状态命令/服务名'
        : (r.error || 'SSH 没通');
      delete m.sshTestOkAt; delete m.sshTestSig; saveConfig(); // 这次没通就降回「已填未测通」，不留旧绿标
      audit(req, 'remote-machines.test', { id: m.id, ok: false }, 'warn');
      return sendJson(res, 200, { ok: false, error: why });
    }
  } else if (bound) { // 状态命令不填就默认，测试时也按默认模板问一次
    const sr = await channelAction(bound, 'status').catch(() => null);
    statusOut = String((sr && (sr.state || sr.error)) || '').slice(0, 200);
  }
  m.sshTestOkAt = Date.now(); m.sshTestSig = sshTestSig(m); saveConfig();
  // 连接成功就自动检测这台上面装了什么：有 TShock/世界自动加成服务器，没有提示一键部署
  const scan = await scanRemoteMachine(m).catch((e) => ({ ok: false, error: e.message, needDeploy: false }));
  audit(req, 'remote-machines.test', { id: m.id, ok: true, scanFound: !!scan.found, scanAdded: (scan.added || []).length }, 'ok');
  sendJson(res, 200, { ok: true, data: { statusOut, sshState: 'ok', sshTestOkAt: m.sshTestOkAt, scan },
    note: (restrictedKey ? 'SSH 通了（这把钥匙是受限的，只放行启停/状态命令）' : 'SSH 通了') + (statusOut ? `，状态命令输出：${statusOut}` : '') + '。' + (scan.note || scan.error || '') });
});
route('POST', '/api/remote-machines/delete', async (req, res) => {
  const body = await readBody(req);
  const id = String(body.id || '');
  if (id === LOCAL_MACHINE_ID) return sendJson(res, 400, { ok: false, error: '本机是自动检测加入的，有本机世界时自动出现，不能删除' });
  config.remoteMachines = remoteMachines().filter((m) => m.id !== id);
  for (const s of config.servers || []) if (s.remoteMachineId === id) s.remoteMachineId = '';
  try { fs.unlinkSync(machineKeyPath(id)); } catch {}
  try { fs.unlinkSync(machinePasswordPath(id)); } catch {}
  saveConfig();
  audit(req, 'remote-machines.delete', { id }, 'ok');
  sendJson(res, 200, { ok: true });
});
route('POST', '/api/remote-machines/bind', async (req, res) => {
  const body = await readBody(req);
  const bindings = body.bindings || {};
  // 世界只能绑到它所在的那台机器：归属已知且对不上就拒绝，避免把本机世界加进远程机器
  const machineKey = (v) => String(v || '').replace(/[（(][^）)]*[）)]\s*$/, '').trim().toLowerCase();
  for (const s of config.servers || []) {
    const b = bindings[s.id];
    if (!b || !b.machineId) continue;
    if (String(b.machineId) === LOCAL_MACHINE_ID) {
      if (s.remote) return sendJson(res, 400, { ok: false, error: `「${s.name || s.id}」在别的机器上，不能绑回本机` });
      continue;
    }
    const m = remoteMachines().find((x) => x.id === String(b.machineId));
    if (!m) return sendJson(res, 400, { ok: false, error: '要绑定的远程机器不存在' });
    const own = machineKey(s.machine);
    const target = machineKey(m.name || m.id);
    if (own && target && own !== target && !own.startsWith(target) && !target.startsWith(own)) {
      return sendJson(res, 400, { ok: false, error: `「${s.name || s.id}」在「${s.machine}」上，不能绑到「${m.name || m.id}」` });
    }
  }
  for (const s of config.servers || []) {
    const b = bindings[s.id];
    if (!b) continue;
    s.remoteMachineId = String(b.machineId || '') === LOCAL_MACHINE_ID ? '' : String(b.machineId || '');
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

  // systemd 托管必须走 systemctl stop：REST /exit 或 kill 后 Restart= 会把它拉回来，
  // 还会和面板 spawn 抢端口。systemctl 失败就如实报错，不绕开它强杀。
  const unitInfo = await localSystemdInfo(s).catch(() => null);
  if (unitInfo) {
    const r = await systemctlUnit(unitInfo, 'stop', 180000);
    if (!r.ok) return { ok: false, error: `systemctl stop ${unitInfo.unit} 失败：${r.error || '没权限或单元不存在'}（没绕开 systemd 强杀，免得它又被拉起来）` };
    for (let i = 0; i < 45; i++) { pids = await pidsOf(); if (!pids.length) break; await sleep(1000); }
    await autoFirewallPort(port, false).catch(() => {});
    if (pids.length) return { ok: false, error: `${unitInfo.unit} 已停但进程还在（PID ${pids.join(',')}），看该单元日志`, data: { id: s.id, via: 'systemd', unit: unitInfo.unit, left: pids } };
    return { ok: true, data: { id: s.id, via: 'systemd', unit: unitInfo.unit, forced: !!force }, note: `「${name}」已关闭（systemd ${unitInfo.unit}），世界已存档` };
  }

  if (!force) {
    // 先试 graceful：用「这台实例自己的 restPort」发 /exit
    let via = '';
    try {
      const token = s.token || '';
      const targetOk = token ? (await verifyRestTarget(s)).ok : false;
      if (token && targetOk) {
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
  const r = await withInstanceLock(s, async () => {
    // 前端关闭前已有确认框；确认后仍广播+存档。状态未知 fail-closed，不假装停了。
    const prep = await prepareStop(s, 'stop', body.confirmPlayers !== undefined ? !!body.confirmPlayers : true);
    if (!prep.ok) return prep;
    if (prep.alreadyStopped) return { ok: true, data: { id: s.id, via: 'none' }, note: `「${s.name || s.id}」本来就没在跑` };
    return stopInstance(s, !!body.force);
  });
  audit(req, 'servers.stop', { id: s.id, type: s.type || 'tshock', force: !!body.force, ok: !!r.ok }, r.ok ? 'ok' : 'warn');
  if (!r.ok) return sendJson(res, r.status || 500, { ok: false, error: r.error || '停止失败', data: r.needConfirm ? { playercount: r.playercount, needConfirm: true } : (r.data || undefined) });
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
  const targetMachine = body.remoteMachineId ? remoteMachines().find((m) => m.id === String(body.remoteMachineId)) : null;
  if (body.remoteMachineId && !targetMachine) return sendJson(res, 404, { ok: false, error: '选中的远程机器不存在，先去设置 → 远程机器添加' });
  if (targetMachine && (!targetMachine.host || !machineAuthReady(targetMachine))) {
    return sendJson(res, 400, { ok: false, error: `「${targetMachine.name || targetMachine.id}」还没配好 SSH（地址和私钥/密码缺一样；命令不填就默认），世界建过去也开不起来。先去设置 → 远程机器配好再建。` });
  }
  const dir = targetMachine ? String(body.dir || '').trim() : (lib ? lib.dir : path.resolve(String(body.dir || '').trim()));
  if (!targetMachine && !dir) return sendJson(res, 400, { ok: false, error: '要选服务器库条目，或者填服务端目录' });
  if (!targetMachine && !fs.existsSync(dir)) return sendJson(res, 400, { ok: false, error: `目录不存在：${dir}` });
  if (!targetMachine && !inServerRoot(dir)) return sendJson(res, 403, { ok: false, code: 'OUT_OF_SCOPE', error: `新建实例只能选服务器根目录（${serverRootDir()}）里面的服务端文件夹` });

  // 入库体检（不通过不许建实例）；建到远程机器时目录在对方机器上，本机不体检
  const info = targetMachine ? { ok: true, exeName: '', checks: [] } : await library.inspect(dir, { kind: type, busyDirs: await busyDirs(), worldsDir: centralWorldsDir(config) });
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
  const worldsDir = targetMachine ? '' : (body.worldsDir
    ? normalizeWorldsDir(body.worldsDir)
    : centralWorldsDir(config));
  const dataDir = targetMachine ? '' : path.join(centralDataDir(config), 'instances', id);
  const playersDir = targetMachine ? '' : centralPlayersDir(config);
  if (!targetMachine && worldsDir && !inServerRoot(worldsDir)) {
    return sendJson(res, 403, { ok: false, code: 'OUT_OF_SCOPE', error: `世界存档目录只能放在服务器根目录（${serverRootDir()}）里面，留空则用默认位置` });
  }
  if (worldsDir && !targetMachine) {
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
  if (targetMachine) {
    item.remote = true;
    item.remoteMachineId = targetMachine.id;
    item.machine = targetMachine.name || targetMachine.id;
    item.worldKey = String(body.worldKey || item.name || id).replace(/[^A-Za-z0-9_.@-]/g, '-').slice(0, 60) || id;
    item.serviceName = String(body.serviceName || '').slice(0, 80);
    item.controlNote = '';
    item.remoteRootDir = targetMachine.rootDir || '';
    item.remoteWorldsDir = targetMachine.worldsDir || '';
    item.remotePlayersDir = targetMachine.playersDir || '';
    item.remotePluginsDir = targetMachine.pluginsDir || '';
    delete item.worldsDir; delete item.dataDir; delete item.playersDir;
  } else {
    ensureInstanceLayout(config, item);
  }
  config.servers.push(item);
  saveConfig();
  if (type !== 'vanilla' && !targetMachine) { try { ownerAccount.ensureOwnerAccount(dir, DATA_DIR, logLine, dataDir); } catch {} }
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
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) return sendJson(res, 404, { ok: false, error: '没有这台服务器' });
  list.splice(i, 1); // 允许删到零实例：面板可独立部署，只管远程机器
  if (config.activeServer === id) config.activeServer = list.length ? list[0].id : '';
  applyActiveServer(config);
  saveConfig();
  audit(req, 'servers.remove', { id }, 'ok');
  sendJson(res, 200, { ok: true, data: { active: config.activeServer } });
});

/* ---- 服务器库（一套服务端文件 = 一条记录，实例只引用不复制） ---- */

/** 有多少个实例正引用这条库记录（按目录比，老实例没写 libraryId 也能算上） */
function libRefs(item) {
  const abs = path.resolve(item.dir);
  return (config.servers || []).filter((s) => !s.remote && (s.libraryId === item.id || (s.dir && path.resolve(s.dir) === abs)));
}

/** 正在跑的目录集合，用于「这个文件夹已被运行中实例占用」的判断 */
async function busyDirs() {
  const set = new Set();
  for (const s of config.servers || []) {
    if (s.remote || !s.dir) continue;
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
  res.setHeader('Set-Cookie', sessionCookie(req, '', 0));
  sendJson(res, 200, { ok: true });
});

route('POST', '/api/password', async (req, res) => {
  const body = await readBody(req);
  const pwProblem = panelPasswordProblem(body.password);
  if (pwProblem) return sendJson(res, 400, { ok: false, error: pwProblem });
  // 已设过密码时改密必须验当前密码：会话被借用/劫持时不能直接换锁。
  // 首次设置（临时密码登录后强制设密）会话本身已证明知道临时密码，不再要求；
  // 但前端若带了 currentPassword，照样验。
  const current = body.currentPassword !== undefined ? body.currentPassword
    : (body.current !== undefined ? body.current : body.oldPassword);
  if (config.panelPasswordSet || current !== undefined) {
    const pwKey = loginKey(clientIp(req) + '|pwchange');
    if (loginLockLeft(pwKey) > 0) return sendJson(res, 429, { ok: false, error: '当前密码试错太多次，已锁定，请稍后再试' });
    if (typeof current !== 'string' || !current || !passwordOk(current)) {
      noteLoginFail(pwKey);
      audit(req, 'panel.password', null, 'bad-current');
      await new Promise((r) => setTimeout(r, 600));
      return sendJson(res, 403, { ok: false, error: '当前密码不对，没改成。改密码要先填现在的面板密码。' });
    }
    loginFails.delete(pwKey);
  }
  if (passwordOk(body.password)) {
    return sendJson(res, 400, { ok: false, error: '新密码和现在的一样，换一个' });
  }
  setPanelPassword(config, String(body.password));
  config.panelPasswordSet = true;
  tempPanelPassword = '';
  saveConfig();
  // 吊销其他会话：改密往往就是因为怀疑泄露，旧会话不能继续挂着
  const me = getSession(req);
  let kicked = 0;
  for (const key of [...sessions.keys()]) {
    sessions.delete(key);
    kicked++;
  }
  // 当前会话也轮换新 sid（旧 sid 立即作废）
  const newSid = createSession(clientIp(req));
  res.setHeader('Set-Cookie', sessionCookie(req, newSid, SESSION_TTL / 1000));
  audit(req, 'panel.password', { kicked }, 'ok');
  sendJson(res, 200, { ok: true, kicked });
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
  // 经反向代理（域名/HTTPS）进来的请求不许关密码：关了等于公网免密。
  // 本机直连 127.0.0.1 时不带转发头，家里自用关密码不受影响。
  if (!on && isProxiedReq(req)) {
    return sendJson(res, 409, {
      ok: false,
      error: '你现在是经域名/反向代理打开面板的，不能关密码（关了公网谁都能进）。要关只能在本机用 127.0.0.1 打开面板再关。'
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
    hasPassword: !!(config.panelPasswordHash || config.panelPassword),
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
/* 参观白名单（默认全拒）：未登录只放行下面这些只读接口，且一律回演示数据
   （guestDemo），真实数据不外露。新增接口默认参观不可见，要给参观看必须
   显式加进这里并在 guestDemo 里给演示数据——黑名单漏一个就漏真数据，不再用。 */
const GUEST_ALLOW = new Set([
  '/api/info', '/api/edition', '/api/ui',
  '/api/servers', '/api/servers/overview', '/api/state', '/api/status', '/api/world',
  '/api/players', '/api/player', '/api/server/rules', '/api/server/proc',
  '/api/groups', '/api/group', '/api/users', '/api/bans', '/api/characters',
  '/api/remote-machines', '/api/library', '/api/world/instances', '/api/files',
  '/api/backups', '/api/store/installed', '/api/autobackup', '/api/autorestart',
  '/api/vanilla/status', '/api/vanilla/worlds', '/api/stats/online', '/api/panel-plugins',
  '/api/charadmin/characters', '/api/charadmin/character',
  '/api/charadmin/character/inventory', '/api/charadmin/economy',
  '/api/charadmin/collections', '/api/charadmin/world',
  '/api/charadmin/manage/regions', '/api/charadmin/manage/houses',
  '/api/charadmin/manage/warps', '/api/charadmin/manage/bans',
  '/api/charadmin/manage/homes', '/api/charadmin/manage/ips',
  '/api/charadmin/manage/uuids', '/api/charadmin/manage/tempgroups'
]);

/* 角色管理（charadmin）：后端 lib/charadmin.js + 适配层把前端
   public/charadmin.js 约定的端点映射到后端逻辑。注册失败不拖垮面板，
   但日志里留痕，角色管理页接口会 404。 */
try {
  charadminAdapter.register({
    route, sendJson, readBody, audit, logLine,
    getConfig: () => config, activeServerOf, callTs, getSession, passwordOn, saveConfig
  });
} catch (e) {
  logLine('charadmin.register', (e && (e.stack || e.message)) || String(e));
  console.error('角色管理模块注册失败：', e && e.message);
}


/* 参观/demo 响应字段裁剪（安全扫描低1）：运维字段不给未登录的人看，
   只留界面展示需要的。递归删，新增 demo 字段默认也过这一道。 */
const GUEST_STRIP_KEYS = new Set([
  'restPort', 'dir', 'worldsDir', 'playersDir', 'dataDir', 'root', 'exe',
  'libraryId', 'sharedDir', 'canRemoteControl', 'machineId', 'remoteMachineId',
  'serviceName', 'worldKey', 'host', 'startCmd', 'stopCmd', 'statusCmd', 'proxy',
  'keyFingerprint', 'hasKey', 'hasPassword', 'sshTestOkAt', 'detectedBy', 'user',
  'ip', 'uuid', 'pid', 'controlNote'
]);
function stripGuestFields(v) {
  if (Array.isArray(v)) return v.map(stripGuestFields);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      if (GUEST_STRIP_KEYS.has(k)) continue;
      out[k] = stripGuestFields(val);
    }
    return out;
  }
  return v;
}

/* 参观模式演示数据：真实接口收口后，界面靠这套假数据把各页走一遍，不碰真服务器。 */
function guestDemo(pathname, url) {
  const servers = demo.servers();
  const active = servers[0];
  const charadminKind = pathname.startsWith('/api/charadmin/manage/')
    ? pathname.slice('/api/charadmin/manage/'.length) : '';
  if (charadminKind) return { ok: true, data: demo.manage(charadminKind), ...demo.manage(charadminKind) };
  switch (pathname) {
    case '/api/edition': return { ok: true, edition: 'full', aiEngine: false };
    case '/api/ui': return { ok: true, ui: {} };
    case '/api/servers': return { ok: true, data: { servers, active: active.id } };
    case '/api/servers/overview': return { ok: true, data: { servers: demo.overview(), active: active.id } };
    case '/api/state': return { ok: true, mode: 'demo', conn: { connected: true, error: '', checkedAt: Date.now(), latency: 12 }, status: demo.status().data, world: demo.world().data, files: { worlds: { dir: '', exists: true, count: demo.files('worlds').length, latest: demo.files('worlds')[0] }, players: { dir: '', exists: true, count: demo.files('players').length, latest: demo.files('players')[0] } }, backups: demo.backups() };
    case '/api/status': return { ok: true, data: demo.status().data };
    case '/api/world': return { ok: true, data: demo.world().data };
    case '/api/players': return demo.players();
    case '/api/player': return demo.player(url.searchParams.get('name') || '服主');
    case '/api/server/rules': return { ok: true, data: { rules: demo.status().data.rules } };
    case '/api/server/proc': return { ok: true, mode: 'demo', data: { running: true, pid: 0, dir: '', worldsDir: '', world: active.world, worldList: demo.worlds().map((w) => ({ name: w.world, file: w.world + '.wld' })), instanceId: active.id, instanceName: active.name, maxPlayers: 8, hasServerPassword: false } };
    case '/api/groups': return demo.groups();
    case '/api/group': return demo.group(url.searchParams.get('name') || 'default');
    case '/api/users': return demo.users();
    case '/api/bans': return demo.bans();
    case '/api/characters': return { ok: true, characters: demo.characters().characters, note: '演示模式' };
    case '/api/charadmin/characters': return { ok: true, data: demo.characters(), ...demo.characters() };
    case '/api/charadmin/character': return { ok: true, data: demo.characters().characters[0] };
    case '/api/charadmin/character/inventory': return { ok: true, data: { inventory: demo.characters().characters[0].inventory } };
    case '/api/charadmin/economy': return { ok: true, data: demo.economy(), ...demo.economy() };
    case '/api/charadmin/collections': return { ok: true, data: { items: [] }, items: [] };
    case '/api/charadmin/world': return { ok: true, data: demo.characters().world, world: demo.characters().world };
    case '/api/remote-machines': return { ok: true, data: demo.remoteMachines() };
    case '/api/library': return { ok: true, data: { items: demo.library(), roots: [] } };
    case '/api/world/instances': return { ok: true, data: { active: active.id, items: demo.worldInstances() } };
    case '/api/files': return { ok: true, dir: '', exists: true, source: { label: active.name }, files: demo.files(url.searchParams.get('kind') === 'players' ? 'players' : 'worlds') };
    case '/api/backups': return { ok: true, backups: demo.backups(), root: '', source: { label: active.name } };
    case '/api/store/installed': return { ok: true, exists: true, dir: 'ServerPlugins（演示）', source: { label: active.name }, plugins: demo.installedPlugins() };
    case '/api/autobackup': return { ok: true, settings: { enabled: true, everyHours: 6, keep: 14 }, lastRun: Date.now() - 7200000, nextAt: Date.now() + 14400000, total: demo.backups().length, count: demo.backups().length, recent: demo.backups() };
    case '/api/autorestart': return { ok: true, settings: { enabled: true, everyHours: 6, idleOnly: true }, lastRestart: Date.now() - 10800000, lastRestartMode: 'auto', nextAt: Date.now() + 10800000, count: 42, lastSkip: '', lastSkipAt: 0, instances: demo.overview().map((x, i) => ({ id: x.id, name: x.name, machine: x.machine, disabled: false, nextDue: Date.now() + (i + 1) * 1200000, lastRestart: Date.now() - 10800000 + i * 1200000, lastSkip: '' })) };
    case '/api/vanilla/status': return { ok: true, _demo: true, data: { running: false, port: 7778, portOpen: false, exe: '', dirExists: false, address: '', players: [], playercount: 0, _demo: true } };
    case '/api/vanilla/worlds': return { ok: true, dir: '', current: '', worlds: [] };
    case '/api/stats/online': return { ok: true, _demo: true, points: demo.onlineStats(), data: { points: demo.onlineStats(), _demo: true } };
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


/* 职业插件 REST 合并：给在线玩家挂 class/classCn/color，插件没装就跳过。
 * 路径可配置（config.classesRestPath），没配时依次探测通用路径；
 * 探到能用的记住，探不到 5 分钟内不重复试（别拖慢状态轮询）。
 * 某个插件用了非通用路径时，在 config.json 里填 classesRestPath 即可，代码不写死插件名。 */
let classPathCache = { path: '', okAt: 0, failAt: 0 };
async function fetchPlayerClasses() {
  const configured = String(config.classesRestPath || '').trim();
  const candidates = configured ? [configured]
    : (classPathCache.path ? [classPathCache.path] : ['/classes', '/player/classes', '/api/classes']);
  if (!configured && !classPathCache.path && Date.now() - classPathCache.failAt < 5 * 60 * 1000) return [];
  for (const candidate of candidates) {
    const r = await callTs(candidate).catch(() => null);
    const list = r && r.ok && r.data && Array.isArray(r.data.classes) ? r.data.classes : null;
    if (list) {
      classPathCache = { path: candidate, okAt: Date.now(), failAt: 0 };
      return list;
    }
  }
  if (!configured) classPathCache = { path: '', okAt: 0, failAt: Date.now() };
  return [];
}
async function mergePlayerClasses(status) {
  try {
    if (!status || !Array.isArray(status.players) || !status.players.length) return status;
    const list0 = await fetchPlayerClasses();
    const r = { ok: true, data: { classes: list0 } };
    const list = r && r.ok && r.data && Array.isArray(r.data.classes) ? r.data.classes : [];
    if (!list.length) return status;
    const byName = {};
    for (const c of list) if (c && c.name) byName[String(c.name).toLowerCase()] = c;
    for (const pl of status.players) {
      if (!pl || typeof pl !== 'object') continue;
      const c = byName[String(pl.username || '').toLowerCase()] || byName[String(pl.nickname || pl.name || '').toLowerCase()];
      if (c && c.class) { pl.class = c.class; pl.classCn = c.classCn; pl.classColor = c.color; pl.classClaimed = c.claimed; }
    }
  } catch { /* 职业插件没装不影响面板 */ }
  return status;
}

let _stateInflight = null; // 并发轮询共用同一轮探活，REST 卡住时不堆积
async function computeStatePayload() {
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
  } else if (config.tshock.token || (config.tshock.user && hasTshockSecret())) {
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

  if (status && mode !== 'demo' && !activeIsVanilla()) await mergePlayerClasses(status);
  const worlds = store.listFiles(config.paths.worlds, store.WORLD_EXT);
  const players = store.listFiles(config.paths.players, store.PLAYER_EXT);

  return {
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
  };
}
route('GET', '/api/state', async (req, res) => {
  if (!_stateInflight) _stateInflight = computeStatePayload().finally(() => { _stateInflight = null; });
  sendJson(res, 200, await _stateInflight);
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
  if (!validGameCmd(cmd)) return sendJson(res, 400, { ok: false, error: '命令不合法：只能一行、最多 1000 字、不能带控制字符' });
  if (isDangerCmd(cmd) && body.confirmDanger !== true) {
    return sendJson(res, 409, { ok: false, needConfirm: true, dangerous: true, error: '这是危险命令（会停服/动玩家或世界数据），确认后再执行：' + redactCmd(cmd) });
  }
  // 命令和广播一样先绑目标世界：REST 端口/令牌串到别的世界时不发，防命令打错服
  if (currentMode() !== 'demo') {
    const target = await verifyActiveRestTarget();
    if (!target.ok) return sendJson(res, 409, { ok: false, error: target.error });
  }
  const r = await callTs('/v3/server/rawcmd', { cmd });
  audit(req, 'console.cmd', { cmd: redactCmd(cmd) }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 502, r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error });
});

route('POST', '/api/broadcast', async (req, res) => {
  const body = await readBody(req);
  const msg = String(body.msg || '').trim();
  if (!msg) return sendJson(res, 400, { ok: false, error: '广播内容不能为空' });
  if (currentMode() !== 'demo') {
    const target = await verifyActiveRestTarget();
    if (!target.ok) return sendJson(res, 409, { ok: false, error: target.error });
  }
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

/* 本机进程守卫：当前是远程世界或零实例时，本机进程接口一律不看/不动本机进程，
 * 免得把本机别的世界误报成它的、或把命令敲进本机进程。远程启停走总览卡片。 */
function localProcBlock() {
  const act = activeServerOf(config);
  if (!act) return { act: null, error: '面板里还没有世界：先在设置 → 远程机器连接一台云服务器（会自动检测），或去创造世界' };
  if (act.remote) return { act, error: `「${act.name || act.id}」在远程机器上，本机进程接口管不了它；启停用总览卡片，命令用世界管理的命令框` };
  if (act.type === 'vanilla') return { act, error: '当前是原版服，不走 TShock 本机进程接口' };
  return { act, error: '' };
}
route('GET', '/api/server/proc', async (req, res) => {
  const dir = config.tshock.dir || '';
  const act = activeServerOf(config);
  const block = localProcBlock();
  if (block.error) {
    return sendJson(res, 200, { ok: true, mode: currentMode(), data: {
      running: false, managed: false, pids: [], serverPortOpen: false, restPortOpen: false,
      dir: '', worldsDir: '', worlds: 0, worldList: [], exeExists: false,
      remote: !!(act && act.remote), noInstance: !act, note: block.error,
      instanceId: act ? act.id : '', instanceName: act ? act.name || act.id : '',
      maxPlayers: Number((act && act.maxPlayers) || 16), hasServerPassword: !!String((act && act.serverPassword) || ''),
    } });
  }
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
  const blockF = localProcBlock();
  if (blockF.error) return sendJson(res, 200, { ok: true, data: { worldsDir: '', worlds: [], remote: !!(act && act.remote), noInstance: !act, note: blockF.error } });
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
  if (process.platform !== 'linux') return null;
  let procs = [];
  try { procs = await instanceProcs(s); } catch { return null; }
  for (const pr of procs) {
    if (Number(pr.pid) === process.pid) continue; // 面板自己永远不是世界进程
    try {
      const cg = fs.readFileSync('/proc/' + pr.pid + '/cgroup', 'utf8');
      // 系统级: /system.slice/foo.service
      // 用户级: /user.slice/user-1001.slice/user@1001.service/app.slice/foo.service
      // 只认 system.slice 会漏掉用户级单元，面板就会 /exit 停掉它再 spawn 抢对外端口，
      // 世界拉不回来还误报成功（2026-12-20 主世界被这样停了约 1 小时）。
      const parts = cg.split('/').map((x) => x.trim())
        .filter((x) => x.endsWith('.service') && !/^user@\d+\.service$/.test(x));
      // 面板 spawn 的子进程继承面板 cgroup，unit 是面板自己的（如 tshock-panel.service）：
      // 那不是 systemd 托管世界，绝不能 systemctl restart 它（等于重启面板自己）。
      const unit = parts.length ? parts[parts.length - 1] : '';
      if (unit && unit !== ownSystemdUnit()) return { unit, user: cg.includes('/user.slice/') };
    } catch { /* 进程刚退出，试下一个 */ }
  }
  return null;
}

/**
 * 重启当前选中的这台服务器。
 * 流程：确认在跑 → 看在线人数（idleOnly 时有人在就跳过）→ REST /exit 优雅存档退出
 * → 等它回来（systemd 托管的会自己重启；不是的话面板重新拉起）→ 重新放行端口。
 */
async function restartOneInstance(s, force) {
  if (!s) return { ok: false, error: '面板里还没有服务器' };
  return withInstanceLock(s, () => restartOneInstanceInner(s, force));
}
async function restartOneInstanceInner(s, force) {
  if (!s) return { ok: false, error: '面板里还没有服务器' };
  const curState = await instanceRunningState(s);
  if (curState.state !== 'running') {
    const prev = readArState();
    // 到点了可服务器本来就没开：重新开始计时，别每 5 分钟刷一次；手动点的话只记一笔跳过
    const next = Object.assign({}, prev, { lastSkip: '服务器没在跑', lastSkipAt: Date.now() });
    if (!force) next.timerFrom = Date.now();
    writeArState(next);
    return { ok: false, skipped: true, note: curState.state === 'unknown' ? `状态问不到（${curState.reason}），跳过这次自动重启` : '服务器没在跑，跳过这次' };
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
  // （曾有远程世界被这样停了近 2 小时）。拉起通道（绑定机器+私钥，命令不填就默认）
  // 没就绪的宁可跳过告警，绝不先停；就绪的走真远程重启：
  // 广播存档 → 停（停止命令或 REST /exit）→ 确认 REST 真断 → SSH 起 → 确认 REST 真恢复。
  if (s.remote) {
    if (!canRemoteControl(s)) {
      const note = `「${name}」是远程世界，拉起通道没就绪（去设置页「远程机器」绑定并配好 SSH 私钥，命令不填就默认），自动重启跳过，不停它`;
      logLine(`[自动重启] 告警：${note}`);
      audit(null, 'autorestart.skip-no-channel', { id: s.id, name }, 'warn');
      return { ok: false, skipped: true, noChannel: true, note };
    }
    logLine(`[自动重启] ${force ? '手动触发' : '定时到点'}：${name}（远程，经 SSH 重启）`);
    if (s.token && (await verifyRestTarget(s)).ok) {
      const c = restClientOf(s, 4000);
      await c.call('/v2/server/broadcast', { msg: '服务器定时重启，先存档了，马上回来' }).catch(() => null);
      await c.call('/v2/world/save').catch(() => null);
    }
    const stopR = await remoteStop(s);
    if (!stopR.ok) {
      logLine(`[自动重启] 远程停止 ${name} 失败：${stopR.error || ''}`);
      audit(null, 'autorestart.remote-stop-fail', { id: s.id, error: stopR.error || '' }, 'warn');
      return { ok: false, error: `远程停止「${name}」失败：${stopR.error || 'SSH 没通'}` };
    }
    const afterStop = await waitInstanceState(s, 'stopped', 60000);
    if (afterStop.state !== 'stopped') {
      const note = `「${name}」远程停止后状态还没确认停止（${afterStop.reason}），没再开启，免得双开`;
      logLine(`[自动重启] 告警：${note}`);
      audit(null, 'autorestart.remote-not-stopped', { id: s.id, name }, 'warn');
      return { ok: false, error: note };
    }
    let back = false;
    for (let attempt = 0; attempt < 2 && !back; attempt++) {
      if (attempt > 0) {
        const cur2 = await instanceRunningState(s);
        if (cur2.state === 'running') { back = true; break; }
        if (cur2.state === 'unknown') break; // 状态未知不再发第二次启动，免得双开
      }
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
  // 世界根本没加载（实测曾有世界被这样弄停约 9 分钟）。
  if (s.token && (await verifyRestTarget(s)).ok) {
    const c = restClientOf(s, 4000);
    await c.call('/v2/server/broadcast', { msg: '服务器定时重启，先存档了，马上回来' }).catch(() => null);
    await c.call('/v2/world/save').catch(() => null);
  }
  const unitInfo = await localSystemdInfo(s).catch(() => null);
  const unit = (unitInfo && normalizeUnitName(unitInfo.unit)) || '';
  let stopped = { ok: true };
  let back = false;
  if (unit) {
    const ctlArgs = unitInfo.user ? ['--user', 'restart', unit] : ['restart', unit];
    logLine(`[自动重启] ${name} 由 systemd 单元 ${unit} 托管，用 systemctl ${ctlArgs.join(' ')}`);
    const r = await runSystemCmd('systemctl', ctlArgs, 180000);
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
    if (!stopped.ok) return { ok: false, error: `「${name}」没停下来（${stopped.error || '未知'}），没再开启，免得双开` };
    const afterStop = await waitInstanceState(s, 'stopped', 60000);
    if (afterStop.state !== 'stopped') return { ok: false, error: `「${name}」停后状态还没确认停止（${afterStop.reason}），没再开启，免得双开` };
    // 确认停过之后若被外部守护拉回来，就没必要面板再 spawn 一个
    for (let i = 0; i < 10; i++) {
      await waitMs(1000);
      if ((await instanceRunningState(s)).state === 'running') { back = true; break; }
    }
  }
  let launched = null;
  if (!back) {
    const dir = s.dir || config.tshock.dir || '';
    const wdir = localWorldsDirFor(s);
    const wf = worldFileForInstance(s, wdir, worldBefore);
    if (!wf.ok) return { ok: false, error: wf.error };
    const saveDir = s.dataDir ? path.resolve(String(s.dataDir)) : (fs.existsSync(instanceDataDirOf(config, s)) ? instanceDataDirOf(config, s) : (instanceSaveDir(s) || path.dirname(wdir)));
    try {
      launched = proc.launch(dir, {
        port,
        maxPlayers: Number(s.maxPlayers || 8),
        password: String(s.serverPassword || ''),
        worldPath: wdir,
        worldsDir: wdir,
        savedir: saveDir,
        dataDir: saveDir,
        world: wf.file,
        name: cleanWorldName(name) || name,
        debug: false,
      });
    } catch (err) {
      logLine(`[自动重启] 没起来：${err.message}（${stopped.error || ''}）`);
      audit(null, 'autorestart.local-fail', { id: s.id, name, error: err.message }, 'warn');
      return { ok: false, error: '停掉了但没能重新拉起来：' + err.message };
    }
  }
  if (launched) {
    // spawn 拿到 PID 不等于世界起来了：端口被占/世界没加载时进程会秒退，
    // 必须真探到在跑才算重启成功，否则告警而不是误报 ok。
    let verified = false;
    for (let i = 0; i < 90; i++) {
      await waitMs(1000);
      if (await serverRunningNow(s)) { verified = true; break; }
    }
    if (!verified) {
      const note = `「${name}」停掉后面板拉起的进程 90 秒内没真正跑起来，请人工检查`;
      logLine(`[自动重启] 告警：${note}`);
      audit(null, 'autorestart.local-not-back', { id: s.id, name, pid: launched.pid }, 'warn');
      return { ok: false, error: note };
    }
  }
  await autoFirewallPort(port, true).catch(() => {});
  const prev = readArState();
  const now = Date.now();
  const recLocal = (prev.instances && prev.instances[s.id]) || {};
  recLocal.lastRestart = now;
  recLocal.nextDue = now + Math.max(1, Number((config.autoRestart || {}).everyHours || 6)) * 3600 * 1000;
  recLocal.lastSkip = '';
  writeArState(Object.assign({}, prev, {
    lastRestart: now,
    lastRestartMode: force ? 'manual' : 'auto',
    timerFrom: now,
    count: Number(prev.count || 0) + 1,
    lastSkip: '',
    lastSkipAt: 0,
    instances: Object.assign({}, prev.instances || {}, { [s.id]: recLocal }),
  }));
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
  const disabledIds = new Set(Array.isArray(c.disabledIds) ? c.disabledIds : []);
  const due = (config.servers || [])
    .filter((sv) => sv.type !== 'vanilla' && !disabledIds.has(sv.id))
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
  const blockL = localProcBlock();
  if (blockL.error) return sendJson(res, 403, { ok: false, error: blockL.error });
  const dir = body.dir || config.tshock.dir || '';
  const creating = !!body.createWorld;
  const act = activeServerOf(config);
  const name = String(body.name || '').trim();
  const wantMax = body.maxPlayers !== undefined ? Number(body.maxPlayers) : Number((act && act.maxPlayers) || 16);
  const maxPlayers = Number.isInteger(wantMax) && wantMax >= 1 && wantMax <= 255 ? wantMax : 16;
  const serverPassword = body.password !== undefined ? String(body.password) : String((act && act.serverPassword) || '');
  // 统一入口：查已运行防双开、systemd 走 systemctl、spawn 指定世界文件（不再看对外端口误判）
  const r = await withInstanceLock(act, () => startLocalInstance(act, {
    dir, createWorld: creating, world: String(body.world || '').trim(),
    maxPlayers, password: serverPassword, name: name || cleanWorldName(act.name) || 'Terraria',
    size: Number(body.size || 2), diff: Number(body.diff || 1), evil: Number(body.evil || 2),
    seed: body.seed ? String(body.seed) : '', seedType: body.seedType === undefined ? '1' : String(body.seedType),
    debug: !!body.debug,
  }));
  if (!r.ok) {
    audit(req, 'server.proc.launch', { dir, creating }, r.error);
    return sendJson(res, r.status || 400, { ok: false, error: r.error, code: r.status === 409 ? 'RUNNING' : '' });
  }
  config.tshock.dir = dir;
  saveConfig();
  const gamePort = Number(act.serverPort || config.tshock.serverPort || 7777);
  const fw = await autoFirewallPort(gamePort, true);
  if (fw.ok) logLine(`[防火墙] 开服自动放行端口 ${gamePort}：${fw.note}`);
  else logLine(`[防火墙] 自动放行端口 ${gamePort} 失败：${fw.note}`);
  [8000, 18000, 32000, 50000].forEach((ms) => { setTimeout(() => { autoRefreshToken().catch(() => {}); }, ms); });
  audit(req, 'server.proc.launch', { dir, pid: r.pid || 0, via: r.via || '', unit: r.unit || '', creating, fw: fw.ok }, fw.ok ? 'ok' : 'warn');
  const fwNote = fw.ok ? `；已自动放行端口 ${gamePort}/tcp` : `；端口自动放行失败（${fw.note}）`;
  sendJson(res, 200, {
    ok: true,
    data: Object.assign({ firewall: fw }, r),
    note: (creating
      ? `开始生成世界「${name || 'Terraria'}」（PID ${r.pid}）。面板会自动替你回答菜单，进度打在下面的服务器输出里。中小世界通常几十秒到两分钟。`
      : r.via === 'systemd'
        ? `已用 systemctl 启动 ${r.unit}，世界加载要一会儿。`
        : `已启动（PID ${r.pid}，世界文件 ${r.worldFile || ''}），服务器输出会实时打到下面的窗口。等它把世界载完、REST 起来，面板就能连了。`) + fwNote,
  });
});

route('POST', '/api/server/proc/input', async (req, res) => {
  const body = await readBody(req);
  const blockI = localProcBlock();
  if (blockI.error) return sendJson(res, 403, { ok: false, error: blockI.error });
  const line = String(body.line == null ? '' : body.line);
  try {
    proc.sendInput(line);
    audit(req, 'server.proc.input', { line: redactCmd(line) }, 'ok');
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
  const blockW = localProcBlock();
  if (blockW.error) return sendJson(res, 403, { ok: false, error: blockW.error });
  const actW = activeServerOf(config);
  const curW = await instanceRunningState(actW);
  if (curW.state !== 'stopped') return sendJson(res, 409, { ok: false, error: curW.state === 'running' ? '服务器已经在运行了，别再开一个窗口双开' : `状态问不到（${curW.reason}），没开窗口免得双开` });
  const unitW = await localSystemdInfo(actW).catch(() => null);
  if (unitW) return sendJson(res, 409, { ok: false, error: `这台由 systemd 单元 ${unitW.unit} 托管，请用开启按钮走 systemctl，不要另开窗口 spawn` });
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
  if (s.remote) return sendJson(res, 403, { ok: false, error: '这台是远程世界，请用总览卡片上的停止按钮' });
  const r = await withInstanceLock(s, async () => {
    const prep = await prepareStop(s, 'stop', body.confirmPlayers !== undefined ? !!body.confirmPlayers : true);
    if (!prep.ok) return prep;
    if (prep.alreadyStopped) return { ok: true, data: { id: s.id, via: 'none' }, note: `「${s.name || s.id}」本来就没在跑` };
    return stopInstance(s, !!body.force);
  });
  audit(req, 'server.proc.stop', { id: s.id, via: (r.data && r.data.via) || '', ok: !!r.ok }, r.ok ? 'ok' : 'warn');
  if (!r.ok) return sendJson(res, r.status || 500, { ok: false, error: r.error || '停止失败', data: r.needConfirm ? { playercount: r.playercount, needConfirm: true } : (r.data || undefined) });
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
          prefix: body.prefix || '',
          suffix: body.suffix || '',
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
    prefix: body.prefix || '',
    suffix: body.suffix || '',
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
  if (act && act.remote) {
    const ch = remoteChannelOf(act);
    if (!ch || !channelAuthReady(ch)) return sendJson(res,200,{ok:true,characters:[],source:instanceSource(act),note:'这是远程世界，还没绑定配好 SSH（私钥或密码）的远程机器，人物存档读不到（不会拿本机数据库冒充）'});
    const py = "import sqlite3,glob,json,os\npaths=glob.glob(os.path.expanduser('~/terraria-backends/**/tshock.sqlite'),recursive=True)+glob.glob('/root/terraria-backends/**/tshock.sqlite',recursive=True)+glob.glob('/data/**/tshock.sqlite',recursive=True)\nfor p in paths:\n try:\n  db=sqlite3.connect('file:'+p+'?mode=ro',uri=True);rows=db.execute('SELECT u.Username,u.Usergroup,u.LastAccessed,c.Health,c.MaxHealth,c.Mana,c.MaxMana,c.Inventory,c.deathsPVE,c.deathsPVP FROM Users u LEFT JOIN tsCharacter c ON c.Account=u.ID').fetchall();print(json.dumps({'path':p,'rows':rows}));break\n except Exception: pass";
    const r = await sshRunBuf(ch, 'python3 -c ' + shellQuote(py), 30000);
    try {
      const data = JSON.parse(r.buf.toString('utf8').trim().split('\n').pop());
      const characters = (data.rows||[]).map(x=>({name:x[0],group:x[1],lastAccessed:x[2],health:x[3]??'-',maxHealth:x[4]??'-',mana:x[5]??'-',maxMana:x[6]??'-',items:x[7]?String(x[7]).split('~').filter(v=>v&&!v.startsWith('0,')).length:0,deathsPVE:x[8]??0,deathsPVP:x[9]??0}));
      return sendJson(res,200,{ok:true,characters,source:instanceSource(act),note:'来自远程机器 '+data.path});
    } catch { return sendJson(res,200,{ok:true,characters:[],source:instanceSource(act),note:'经 SSH 读远程人物存档失败：'+(r.error||'没找到 tshock.sqlite 或受限钥匙不放行')}); }
  }
  const candidates = [
    act && act.dir ? path.join(act.dir,'tshock','tshock.sqlite') : '',
    config.tshock.dir ? path.join(config.tshock.dir,'tshock','tshock.sqlite') : ''
  ].filter(Boolean);
  const dbPath = candidates.find(p=>{try{return fs.existsSync(p)}catch{return false}});
  if(!dbPath) return sendJson(res,200,{ok:true,characters:[],note:'没找到 tshock.sqlite',source:instanceSource(act)});
  const SQL=`SELECT u.Username name,u.Usergroup grp,u.LastAccessed last,c.Health health,c.MaxHealth maxHealth,c.Mana mana,c.MaxMana maxMana,c.Inventory inv,c.deathsPVE deathsPVE,c.deathsPVP deathsPVP FROM Users u LEFT JOIN tsCharacter c ON c.Account=u.ID ORDER BY u.ID`;
  let rows=null; let lastErr=null;
  try{
    // node:sqlite 是 Node 22+ 内置；老 Node 没有时走 python3 兜底（与 charadmin/owner 一致）
    const {DatabaseSync}=require('node:sqlite');
    const db=new DatabaseSync(dbPath,{readOnly:true});
    try{ rows=db.prepare(SQL).all(); } finally { db.close(); }
  }catch(e){ lastErr=e; }
  if(!rows){
    const py="import sqlite3,json,sys\ndb=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True)\ndb.row_factory=sqlite3.Row\nprint(json.dumps([dict(r) for r in db.execute(sys.argv[2]).fetchall()]))";
    for(const bin of ['python3','python']){
      try{
        rows=await new Promise((resolve,reject)=>{
          execFile(bin,['-c',py,dbPath,SQL],{timeout:15000,windowsHide:true,maxBuffer:16*1024*1024},(err,stdout)=>{
            if(err) return reject(err);
            try{ resolve(JSON.parse(String(stdout).trim().split('\n').pop())); }catch(e2){ reject(e2); }
          });
        });
        break;
      }catch(e){ lastErr=e; if(e && e.code!=='ENOENT') break; }
    }
  }
  if(!rows){
    logLine('characters.sqlite', (lastErr && (lastErr.stack || lastErr.message)) || String(lastErr));
    return sendJson(res,200,{ok:true,characters:[],note:'读取人物存档失败：这台机器的 Node 没有内置 sqlite（要 Node 22+），也没有可用的 python3 兜底。升级 Node 到 22+ 或装 python3 后再看角色页。',source:instanceSource(act)});
  }
  const characters=rows.map(r=>({name:r.name,group:r.grp,lastAccessed:r.last,health:r.health??'-',maxHealth:r.maxHealth??'-',mana:r.mana??'-',maxMana:r.maxMana??'-',deathsPVE:r.deathsPVE??0,deathsPVP:r.deathsPVP??0,items:r.inv?String(r.inv).split('~').filter(x=>x&&!x.startsWith('0,')).length:0}));
  sendJson(res,200,{ok:true,characters,source:instanceSource(act)});
});

/* ---- 存档文件 ---- */
route('GET', '/api/files', async (req, res, url) => {
  const kind = url.searchParams.get('kind') === 'players' ? 'players' : 'worlds';
  const act = activeServerOf(config);
  if (act && act.remote) {
    const listed = await remoteListFiles(act, kind);
    return sendJson(res, 200, { ok: listed.ok, kind, source: instanceSource(act), ...listed });
  }
  const listed = store.listFiles(localKindDir(act, kind) || fileKindDir(kind), extOf(kind));
  sendJson(res, 200, { ok: true, kind, source: instanceSource(act), ...listed });
});

route('POST', '/api/files/upload', async (req, res) => {
  const body = await readBody(req, 140 * 1024 * 1024);
  const kind = body.kind === 'players' ? 'players' : 'worlds';
  const name = String(body.name || '').trim();
  const ext = kind === 'worlds' ? '.wld' : '.plr';
  if (!store.validSaveName(name, kind)) return sendJson(res, 400, { ok: false, error: '文件名不合法，只接受 ' + ext + ' 文件' });
  const b64 = String(body.dataBase64 || '');
  if (!b64 || b64.length > 140 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64.replace(/\s+/g, ''))) return sendJson(res, 400, { ok: false, error: '文件内容不是合法的 base64' });
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length) return sendJson(res, 400, { ok: false, error: '文件是空的' });
  if (buf.length > 100 * 1024 * 1024) return sendJson(res, 400, { ok: false, error: '文件超过 100 MB，不传' });
  const act = activeServerOf(config);
  if (kind === 'players' && body.overwrite && act) {
    const st = await instanceRunningState(act).catch(() => ({ state: 'unknown', reason: '状态问不到' }));
    if (st.state !== 'stopped') return sendJson(res, 409, { ok: false, error: st.state === 'running' ? '这个世界正在运行，覆盖人物存档会被关服保存冲掉，先停服再传' : '这个世界状态问不到（' + (st.reason || '') + '），没覆盖人物存档' });
  }
  if (kind === 'worlds' && body.overwrite) {
    if (!act) return sendJson(res, 409, { ok: false, error: '还没有接入世界，分不清这张图是不是正在运行，没覆盖' });
    const guard = await assertMapNotInUse(act, name);
    if (!guard.ok) return sendJson(res, guard.status || 409, { ok: false, error: guard.error.replace('没删', '没覆盖') });
  }
  try {
    if (act && act.remote) {
      const r = await remoteWriteFile(act, kind, name, buf, !!body.overwrite);
      audit(req, 'file.upload.remote', { kind, name, size: buf.length }, 'ok');
      return sendJson(res, 200, { ok: true, name, size: buf.length, source: instanceSource(act), dir: r.dir });
    }
    const dir = localKindDir(act, kind) || fileKindDir(kind);
    if (!dir) return sendJson(res, 400, { ok: false, error: '还没有配置存档目录' });
    fs.mkdirSync(dir, { recursive: true });
    const target = store.safeJoin(dir, name);
    if (store.isSymlink(target)) return sendJson(res, 409, { ok: false, error: '目标文件是符号链接，为安全没覆盖，先手动处理它' });
    if (fs.existsSync(target) && !body.overwrite) return sendJson(res, 409, { ok: false, error: '已有同名文件，勾选覆盖再传' });
    if (fs.existsSync(target)) fs.copyFileSync(target, target + '.before-upload-' + store.stamp());
    const tmpUp = target + '.panel-uploading-' + process.pid + '-' + Date.now();
    fs.writeFileSync(tmpUp, buf, { flag: 'wx' });
    fs.renameSync(tmpUp, target);
    audit(req, 'file.upload', { kind, name, size: buf.length }, 'ok');
    sendJson(res, 200, { ok: true, name, size: buf.length, source: instanceSource(act), dir });
  } catch (err) { sendJson(res, 400, { ok: false, error: err.message }); }
});

route('GET', '/api/files/download', async (req, res, url) => {
  const kind = url.searchParams.get('kind') === 'players' ? 'players' : 'worlds';
  const name = url.searchParams.get('name') || '';
  const actDl = activeServerOf(config);
  if (actDl && actDl.remote) {
    if (!name || /[\\/]/.test(name)) return sendJson(res, 400, { ok: false, error: '文件名不合法' });
    try {
      const r = await remoteReadFile(actDl, kind, name);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': r.buf.length, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` });
      res.end(r.buf);
      audit(req, 'file.download.remote', { kind, name }, 'ok');
    } catch (err) { sendJson(res, 400, { ok: false, error: err.message }); }
    return;
  }
  const dir = localKindDir(actDl, kind) || fileKindDir(kind);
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

  const actDel = activeServerOf(config);
  if (kind === 'worlds') {
    if (!actDel) return sendJson(res, 409, { ok: false, error: '还没有接入世界，分不清这张图是不是正在运行，没删' });
    const guard = await assertMapNotInUse(actDel, name);
    if (!guard.ok) return sendJson(res, guard.status || 409, { ok: false, error: guard.error });
  }
  if (actDel && actDel.remote) {
    try {
      const r = await remoteRecycleFile(actDel, kind, name);
      audit(req, 'file.delete.remote', { kind, name }, 'ok');
      return sendJson(res, 200, { ok: true, moved: [name], trash: r.trash, source: instanceSource(actDel) });
    } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  }
  const dir = localKindDir(actDel, kind) || fileKindDir(kind);
  if (!dir) return sendJson(res, 400, { ok: false, error: '还没有配置存档目录' });
  let target = '';
  try {
    target = store.safeJoin(dir, name);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  if (!fs.existsSync(target)) return sendJson(res, 404, { ok: false, error: '文件不存在' });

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
  if (!s || s.remote || s.type === 'vanilla') return []; // 本机进程表只认本机实例，远程世界绝不匹配本机进程
  let all = [];
  try { all = await proc.listProcsDetailed(); } catch { return []; }
  all = all.filter((p) => Number(p.pid) !== process.pid);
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
  // 必须真发一次 REST 状态请求，通了才算在跑（远程世界被误杀后误判恢复就是这个坑）。
  if (s.remote) return !!(await instanceRuntime(s).catch(() => null));
  // TShock：REST 端口在听，或者本机有匹配这台实例的 TShock.Server 进程，才算在跑。
  // 不能看对外游戏端口：云上 7777/7779 由 Dimensions 代理监听，TShock 关了它还在。
  if (await probeServerPort(s.host || '127.0.0.1', Number(s.restPort || 7878), { allowConnect: true })) return true;
  try { return (await instanceProcs(s)).length > 0; } catch { return false; }
}

route('GET', '/api/world/instances', async (req, res) => {
  const activeId = config.activeServer || '';
  const list = config.servers || [];
  const items = await Promise.all(
    list.map(async (s) => {
      let worldsDir = instanceWorldsDir(s);
      let worlds = [];
      if (s.remote) {
        const listed = await remoteListFiles(s, 'worlds').catch(() => null);
        if (listed && listed.ok) {
          worldsDir = listed.dir || '';
          worlds = (listed.files || []).map((f) => ({ ...f, file: f.name, name: f.name.replace(/\.wld$/i, '') }));
        }
      } else {
        try {
          worlds = (store.listFiles(worldsDir, store.WORLD_EXT).files || []).map((f) => ({
            ...f, file: f.name, name: f.name.replace(/\.wld$/i, ''),
          }));
        } catch {}
      }
      return {
        id: s.id,
        name: s.name || s.id,
        type: s.type === 'vanilla' ? 'vanilla' : 'tshock',
        port: serverPortOf(s),
        running: await serverRunningNow(s),
        isActive: s.id === activeId,
        remote: !!s.remote,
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
  const moveMode = body.mode === 'copy' ? 'copy' : 'move';
  if (from.remote || to.remote) {
    // 跨机移动真走 SSH 搬文件，绝不拿本机同名目录冒充远程
    let mname = String(body.name || '').trim();
    if (mname && !/\.wld$/i.test(mname)) mname += '.wld';
    if (!/^[^\\/:*?"<>|]+\.wld$/i.test(mname) || mname.includes('..')) return sendJson(res, 400, { ok: false, error: '世界文件名不合法' });
    const fromState = await instanceRunningState(from);
    if (fromState.state !== 'stopped') return sendJson(res, 409, { ok: false, error: fromState.state === 'running' ? `「${from.name || from.id}」正在运行，先停止它再移世界` : `「${from.name || from.id}」状态问不到（${fromState.reason}），没移世界` });
    const toState = await instanceRunningState(to);
    if (toState.state !== 'stopped') return sendJson(res, 409, { ok: false, error: toState.state === 'running' ? `「${to.name || to.id}」正在运行，先停止它再移世界` : `「${to.name || to.id}」状态问不到（${toState.reason}），没移世界` });
    try {
      let buf;
      if (from.remote) buf = (await remoteReadFile(from, 'worlds', mname)).buf;
      else {
        const sd = instanceWorldsDir(from);
        if (!sd || !fs.existsSync(path.join(sd, mname))) return sendJson(res, 404, { ok: false, error: '源实例里没有这个世界：' + mname });
        buf = fs.readFileSync(path.join(sd, mname));
      }
      if (to.remote) await remoteWriteFile(to, 'worlds', mname, buf, false);
      else {
        const dd = instanceWorldsDir(to);
        if (!dd) return sendJson(res, 400, { ok: false, error: '目标实例还没有世界目录' });
        fs.mkdirSync(dd, { recursive: true });
        if (fs.existsSync(path.join(dd, mname))) return sendJson(res, 409, { ok: false, error: `「${to.name || to.id}」里已经有同名世界 ${mname}` });
        fs.writeFileSync(path.join(dd, mname + '.panel-uploading'), buf);
        fs.renameSync(path.join(dd, mname + '.panel-uploading'), path.join(dd, mname));
      }
      if (moveMode === 'move') {
        if (from.remote) await remoteRecycleFile(from, 'worlds', mname);
        else fs.unlinkSync(path.join(instanceWorldsDir(from), mname));
      }
      audit(req, 'world.move.cross', { fromId: from.id, toId: to.id, name: mname, mode: moveMode }, 'ok');
      return sendJson(res, 200, { ok: true, data: { fromId: from.id, toId: to.id, name: mname, mode: moveMode, files: [mname] },
        note: `${moveMode === 'copy' ? '复制' : '移入'}成功：${mname} 现在归「${to.name || to.id}」使用（跨机只搬 .wld 本体，.bak 不跟）` });
    } catch (err) {
      audit(req, 'world.move.cross', { fromId: from.id, toId: to.id, name: mname, mode: moveMode }, err.message);
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }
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
  const fromState2 = await instanceRunningState(from);
  if (fromState2.state !== 'stopped') {
    return sendJson(res, 409, { ok: false, error: fromState2.state === 'running' ? `「${from.name || from.id}」正在运行，先停止它再移世界（运行中移走地图会写入冲突）` : `「${from.name || from.id}」状态问不到（${fromState2.reason}），没移世界` });
  }
  const toState2 = await instanceRunningState(to);
  if (toState2.state !== 'stopped') {
    return sendJson(res, 409, { ok: false, error: toState2.state === 'running' ? `「${to.name || to.id}」正在运行，先停止它再移世界（避免正在加载的地图被覆盖）` : `「${to.name || to.id}」状态问不到（${toState2.reason}），没移世界` });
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
  sendJson(res, 200, { ok: true, backups: store.listBackups(config.paths.backups), root: config.paths.backups, source: instanceSource(activeServerOf(config)) });
});

route('GET', '/api/backups/files', async (req, res, url) => {
  const name = url.searchParams.get('name') || '';
  if (!name || /[\\/]/.test(name) || name.includes('..')) return sendJson(res, 400, { ok: false, error: '备份名不合法' });
  try {
    const dir = store.safeJoin(config.paths.backups, name);
    const files = [];
    for (const kind of ['worlds', 'players']) {
      const sub = path.join(dir, kind);
      if (!fs.existsSync(sub)) continue;
      for (const f of fs.readdirSync(sub)) {
        const full = path.join(sub, f);
        if (!store.isSymlink(full) && store.validSaveName(f, kind) && fs.statSync(full).isFile()) files.push({ kind, name: f, size: fs.statSync(full).size });
      }
    }
    sendJson(res, 200, { ok: true, files });
  } catch (err) { sendJson(res, 400, { ok: false, error: err.message }); }
});

route('POST', '/api/backups/delete', async (req, res) => {
  const body = await readBody(req);
  const name = String(body.name || '').trim();
  if (!name || /[\\/]/.test(name) || name.includes('..')) return sendJson(res, 400, { ok: false, error: '备份名不合法' });
  try {
    const dir = store.safeJoin(config.paths.backups, name);
    if (!fs.existsSync(dir)) return sendJson(res, 404, { ok: false, error: '备份不存在' });
    const trash = path.join(__dirname, 'data', 'recycle', 'backup-' + store.stamp());
    fs.mkdirSync(path.dirname(trash), { recursive: true });
    try { fs.renameSync(dir, trash); } catch { fs.cpSync(dir, trash, { recursive: true }); fs.rmSync(dir, { recursive: true, force: true }); }
    audit(req, 'backup.delete', { name }, 'ok');
    sendJson(res, 200, { ok: true, trash });
  } catch (err) { sendJson(res, 400, { ok: false, error: err.message }); }
});

route('POST', '/api/backups/create', async (req, res) => {
  const body = await readBody(req);
  const kinds = (Array.isArray(body.kinds) ? body.kinds.filter((k) => k === 'worlds' || k === 'players') : []);
  if (!kinds.length) kinds.push('worlds', 'players');
  const actBk = activeServerOf(config);
  if (actBk && actBk.remote) {
    try {
      const name = `${store.stamp()}-manual`;
      const target = path.join(config.paths.backups, name);
      const copied = [];
      for (const kind of kinds) {
        const listed = await remoteListFiles(actBk, kind);
        if (!listed.ok) throw new Error(listed.error || '远程文件读不到');
        fs.mkdirSync(path.join(target, kind), { recursive: true });
        for (const f of listed.files) {
          const r = await remoteReadFile(actBk, kind, f.name);
          if (!store.validSaveName(f.name, kind)) continue;
          fs.writeFileSync(path.join(target, kind, f.name), r.buf);
          copied.push({ kind, name: f.name, size: r.buf.length });
        }
      }
      fs.writeFileSync(path.join(target, 'backup.json'), JSON.stringify({ name, createdAt: Date.now(), label: 'manual', kinds, copied, source: instanceSource(actBk) }, null, 2), 'utf8');
      audit(req, 'backup.create.remote', { name, count: copied.length }, 'ok');
      return sendJson(res, 200, { ok: true, backup: { name, count: copied.length }, source: instanceSource(actBk) });
    } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  }
  const worldsDir = localKindDir(actBk, 'worlds') || config.paths.worlds;
  const playersDir = localKindDir(actBk, 'players') || config.paths.players;
  if (!worldsDir && !playersDir) return sendJson(res, 400, { ok: false, error: '先在世界/角色页设置存档目录' });
  const backup = store.createBackup({
    backupRoot: config.paths.backups,
    worldsDir,
    playersDir,
    kinds,
    label: body.label || 'manual'
  });
  try {
    const metaPath = path.join(backup.dir, 'backup.json');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    meta.source = instanceSource(actBk);
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');
  } catch {}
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
    const actRs = activeServerOf(config);
    const kindRs = body.kind === 'players' ? 'players' : 'worlds';
    if (!store.validSaveName(String(body.name || ''), kindRs)) throw new Error('文件名不合法，只接受 ' + (kindRs === 'players' ? '.plr' : '.wld') + ' 文件');
    if (!body.backup || /[\\/]/.test(String(body.backup)) || String(body.backup).includes('..')) throw new Error('备份名不合法');
    if (kindRs === 'worlds') {
      if (!actRs) throw new Error('还没有接入世界，分不清这张图是不是正在运行，没恢复覆盖');
      const guard = await assertMapNotInUse(actRs, String(body.name || ''));
      if (!guard.ok) throw new Error(guard.error.replace('没删', '没恢复覆盖'));
    }
    let result;
    if (actRs && actRs.remote) {
      const src = store.safeJoin(path.join(store.safeJoin(config.paths.backups, String(body.backup || '')), kindRs), String(body.name || ''));
      if (store.isSymlink(src) || !fs.existsSync(src) || !fs.statSync(src).isFile()) throw new Error('备份里没有这个文件');
      const r = await remoteWriteFile(actRs, kindRs, String(body.name || ''), fs.readFileSync(src), true);
      result = { restored: body.name, destDir: r.dir, source: instanceSource(actRs) };
    } else {
      result = store.restoreFile({
        backupRoot: config.paths.backups,
        backupName: body.backup,
        kind: kindRs,
        fileName: body.name,
        worldsDir: localKindDir(actRs, 'worlds') || config.paths.worlds,
        playersDir: localKindDir(actRs, 'players') || config.paths.players
      });
    }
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

/* 插件落点守卫：当前是远程世界就经 SSH 装到那台的 ServerPlugins；
 * 零实例直接拒绝。绝不因为投影路径还在就装进本机。 */
async function remoteUploadPlugin(s, name, buf) {
  const safe = String(name || '').replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '').slice(0, 120);
  if (!safe) throw new Error('插件文件名不合法');
  const listed = await remoteListFiles(s, 'plugins');
  let dir = listed && listed.dir ? listed.dir : '';
  if (!dir) {
    const m = machineOf(s);
    dir = String(s.remotePluginsDir || (m && m.pluginsDir) || '').trim();
  }
  if (!dir) throw new Error((listed && listed.error) || '远程插件目录读不到，先在设置里给这台机器填插件目录');
  const ch = remoteChannelOf(s);
  if (!ch || !channelAuthReady(ch)) throw new Error('这台远程世界还没绑定配好 SSH（私钥或密码）的远程机器，插件装不过去（不会装进本机冒充）');
  const target = dir.replace(/\/+$/, '') + '/' + safe;
  const script = `mkdir -p ${shellQuote(dir)} && cat > ${shellQuote(target + '.panel-uploading')} && mv ${shellQuote(target + '.panel-uploading')} ${shellQuote(target)} && echo OK`;
  const r = await sshRunBuf(ch, script, 120000, buf);
  if (!r.ok || !r.buf.toString().includes('OK')) throw new Error('远程装插件失败：' + (r.error || 'SSH 没通或受限钥匙不放行'));
  return { file: safe, dir };
}
function noInstancePlugin(res) {
  return sendJson(res, 400, { ok: false, error: '面板里还没有世界，先在设置 → 远程机器连接一台云服务器，或创造世界，再装插件' });
}
route('GET', '/api/store/installed', async (req, res) => {
  const act = activeServerOf(config);
  if (!act) return sendJson(res, 200, { ok: true, dir: '', exists: false, plugins: [], source: instanceSource(null), error: '面板里还没有世界' });
  if (act && act.remote) {
    const listed = await remoteListFiles(act, 'plugins');
    const plugins = (listed.files || []).map((f) => ({ file: f.name, base: f.name.replace(/\.disabled$/i, ''), size: f.size, mtime: f.mtime, enabled: !/\.disabled$/i.test(f.name) }));
    return sendJson(res, 200, { ok: listed.ok, dir: listed.dir || '', exists: !!listed.exists, plugins, source: instanceSource(act), error: listed.error || '' });
  }
  const eng = storeEngine();
  const prev = eng.pluginsDir;
  eng.pluginsDir = localKindDir(act, 'plugins') || prev;
  const out = eng.installed();
  eng.pluginsDir = prev;
  sendJson(res, 200, { ok: true, ...out, source: instanceSource(act) });
});

route('POST', '/api/store/uninstall', async (req, res) => {
  const body = await readBody(req);
  const file = String(body.file || '').trim();
  if (!file || /[\\/]/.test(file) || !/\.dll(\.disabled)?$/i.test(file)) return sendJson(res, 400, { ok: false, error: '插件文件名不合法' });
  const act = activeServerOf(config);
  if (!act) return noInstancePlugin(res);
  try {
    if (act && act.remote) {
      const r = await remoteRecycleFile(act, 'plugins', file);
      audit(req, 'plugin.uninstall.remote', { file }, 'ok');
      return sendJson(res, 200, { ok: true, file, trash: r.trash, note: '已移到远程机器回收站，重启服务器后不再加载' });
    }
    const dir = localKindDir(act, 'plugins') || config.paths.plugins;
    const src = store.safeJoin(dir, file);
    if (!fs.existsSync(src)) return sendJson(res, 404, { ok: false, error: '插件目录里没有 ' + file });
    const trashDir = path.join(__dirname, 'data', 'recycle', 'plugin-' + store.stamp());
    fs.mkdirSync(trashDir, { recursive: true });
    fs.renameSync(src, path.join(trashDir, file));
    audit(req, 'plugin.uninstall', { file }, 'ok');
    sendJson(res, 200, { ok: true, file, trash: trashDir, note: '已移到面板回收站，重启服务器后不再加载' });
  } catch (err) { sendJson(res, 400, { ok: false, error: err.message }); }
});

route('POST', '/api/store/toggle', async (req, res) => {
  const body = await readBody(req);
  const actTg = activeServerOf(config);
  if (!actTg) return noInstancePlugin(res);
  if (actTg && actTg.remote) {
    const file = String(body.file || '').trim();
    if (!file || /[\\/]/.test(file)) return sendJson(res, 400, { ok: false, error: '插件文件名不合法' });
    const listed = await remoteListFiles(actTg, 'plugins');
    if (!listed.ok || !listed.dir) return sendJson(res, 400, { ok: false, error: listed.error || '远程插件目录读不到' });
    const toName = /\.disabled$/i.test(file) ? file.replace(/\.disabled$/i, '') : file + '.disabled';
    const ch = remoteChannelOf(actTg);
    const r = await sshRunBuf(ch, `mv ${shellQuote(listed.dir + '/' + file)} ${shellQuote(listed.dir + '/' + toName)} && echo OK`, 60000);
    const ok = r.ok && r.buf.toString().includes('OK');
    audit(req, 'plugin.toggle.remote', { file }, ok ? 'ok' : r.error);
    return sendJson(res, ok ? 200 : 400, ok ? { ok: true, enabled: !/\.disabled$/i.test(toName), file: toName, note: '重启服务器后生效' } : { ok: false, error: '远程启停插件失败：' + (r.error || 'SSH 没通') });
  }
  const eng = storeEngine();
  const prev = eng.pluginsDir;
  eng.pluginsDir = localKindDir(actTg, 'plugins') || prev;
  const r = eng.toggle(String(body.file || ''));
  eng.pluginsDir = prev;
  audit(req, 'plugin.toggle', { file: body.file, enabled: r.enabled }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 400, r);
});

route('POST', '/api/store/download', async (req, res) => {
  const body = await readBody(req);
  if (!body.url) return sendJson(res, 400, { ok: false, error: '缺少下载地址' });
  const actDl2 = activeServerOf(config);
  if (!actDl2) return noInstancePlugin(res);
  let r;
  try {
    if (actDl2.remote) {
      const u = new URL(String(body.url));
      if (!/^https?:$/.test(u.protocol)) throw new Error('只支持 http / https 下载');
      const base = path.basename(u.pathname) || '';
      const hint = String(body.name || '');
      if (!/\.(dll|zip)$/i.test(base) && !/\.(dll|zip)$/i.test(hint)) throw new Error('只接受 .dll 或 .zip 的下载地址');
      const resp = await fetchPublic(u, { signal: AbortSignal.timeout(30000) });
      if (!resp.ok) throw new Error(`下载失败：HTTP ${resp.status}`);
      const buf = Buffer.from(await resp.arrayBuffer());
      if (buf.length > 20 * 1024 * 1024) throw new Error('文件超过 20 MB，拒绝落盘');
      const up = await remoteUploadPlugin(actDl2, /\.(dll|zip)$/i.test(hint) ? hint : base, buf);
      r = { ok: true, file: up.file, dir: up.dir, bytes: buf.length, note: '已装到远程机器，重启服务器后加载' };
    } else {
      const eng = storeEngine(); const prev = eng.pluginsDir;
      eng.pluginsDir = localKindDir(actDl2, 'plugins') || prev;
      try { r = await eng.download(String(body.url), String(body.name || '')); } finally { eng.pluginsDir = prev; }
    }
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

function newDlJob(url, name) {
  const id = newJobId('dl_');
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
  const actIs = activeServerOf(config);
  if (!actIs) return noInstancePlugin(res);
  let r;
  if (actIs.remote) {
    try {
      const eng = storeEngine();
      const stage = eng.readStage(String(body.token || ''));
      if (!stage) throw new Error('这次解压的临时文件过期了，重新解压一次');
      const want = (Array.isArray(body.files) ? body.files : []).map(String);
      if (!want.length) throw new Error('一个都没勾');
      const added = []; const skipped = []; let dir = '';
      for (const n of want) {
        const hit = stage.files.find((f) => f.name === n);
        if (!hit) { skipped.push(n); continue; }
        const src = path.join(stage.dir, hit.name.replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '').slice(0, 120));
        try {
          const up = await remoteUploadPlugin(actIs, hit.name, fs.readFileSync(src));
          dir = up.dir; added.push({ file: up.file, size: hit.size });
        } catch (e) { skipped.push(`${n}（${e.message}）`); }
      }
      r = added.length
        ? { ok: true, dir, added, skipped, note: `已装 ${added.length} 个到远程机器，重启服务器后才加载` }
        : { ok: false, error: '一个都没装进去：' + skipped.join('、') };
    } catch (e) { r = { ok: false, error: e.message }; }
  } else {
    const eng = storeEngine(); const prev = eng.pluginsDir;
    eng.pluginsDir = localKindDir(actIs, 'plugins') || prev;
    try { r = eng.installStaged(String(body.token || ''), body.files); } finally { eng.pluginsDir = prev; }
  }
  audit(req, 'plugin.installStaged', { token: body.token, files: body.files }, r.ok ? 'ok' : r.error);
  sendJson(res, r.ok ? 200 : 400, r);
});

route('POST', '/api/store/install-dll', async (req, res) => {
  const body = await readBody(req);
  const actId = activeServerOf(config);
  if (!actId) return noInstancePlugin(res);
  let r;
  if (actId.remote) {
    try {
      const pth = String(body.path || '').trim();
      if (!/\.dll$/i.test(pth)) throw new Error('请选择 .dll 文件');
      const up = await remoteUploadPlugin(actId, path.basename(pth), fs.readFileSync(pth));
      r = { ok: true, file: up.file, dir: up.dir, note: '已装到远程机器，重启服务器后加载' };
    } catch (e) { r = { ok: false, error: e.message }; }
  } else {
    const eng = storeEngine(); const prev = eng.pluginsDir;
    eng.pluginsDir = localKindDir(actId, 'plugins') || prev;
    try { r = eng.installLocalDll(String(body.path || '')); } finally { eng.pluginsDir = prev; }
  }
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

/* ---- 自动环境检测（打开面板自动体检） ----
 * 智能化口径：
 *  - 按机器探一次：SSH 状态、TShock 版本每台机器只探一次并复用到该机全部世界；
 *    每个世界只发一次 REST 状态（不再顺带拉用户列表），同机多世界不再重复 SSH。
 *  - 每项带 reason 码（机器可读），前端原样展示，方便定位与反馈。
 *  - 暂停 / 故意停不计分：SSH 确认服务 inactive、本机进程没跑、或标了暂停/临时
 *    的机器连不上，都记 skip 并排除出分数分母；systemd failed 才算故障。
 *  - 整机连不上只在机器层记一项故障，该机世界记 skip，避免一台机器挂掉
 *    按世界数重复扣分。
 *  - 结果缓存 60 秒并带 deadline；?force=1 强制重探，并发请求合并成一次探测。 */

const DETECT_CACHE_TTL_MS = 60 * 1000;
let detectCache = { at: 0, deadline: 0, fingerprint: '', data: null };
let detectInflight = null;

function detectFingerprint() {
  const slice = {
    servers: (config.servers || []).map((s) => [s.id, s.name, s.type, s.remote, s.remoteMachineId, s.machine, s.host, s.serverPort, s.port, s.restPort, !!s.token, s.dir, s.serviceName, s.controlNote, s.paused, s.intentionallyStopped, s.expectedRunning]),
    machines: remoteMachines().map((m) => [m.id, m.name, m.host, m.port, m.user, m.startCmd, m.stopCmd, m.statusCmd, m.proxy, m.paused]),
    tshock: [config.tshock && config.tshock.dir, config.tshock && config.tshock.restPort, config.tshock && config.tshock.serverPort, !!(config.tshock && config.tshock.token)],
    paths: config.paths,
    passwordLen: Number(config.panelPasswordLen || 0) || (config.panelPasswordHash ? 10 : String(config.panelPassword || '').length),
  };
  return crypto.createHash('sha256').update(JSON.stringify(slice)).digest('hex');
}

/** 暂停/故意停的显式或文字信号：字段优先，其次备注/名字里的「暂停/临时」 */
function detectPausedHint(sv, machine) {
  if (!sv && !machine) return false;
  if (sv && (sv.paused || sv.intentionallyStopped || sv.expectedRunning === false)) return true;
  if (machine && machine.paused) return true;
  const text = [sv && sv.controlNote, sv && sv.name, sv && sv.machine, machine && machine.name].filter(Boolean).join(' ');
  return /暂停|临时|故意停|还没开启|未开启|paused|temporary/i.test(text);
}

/** 单个世界只探一次 REST 状态（自检不需要用户列表） */
async function probeWorldForDetect(sv, stats) {
  if (sv.type === 'vanilla') {
    const running = await serverRunningNow(sv).catch(() => false);
    return { state: running ? 'running' : 'stopped', reason: running ? 'ok' : 'intentionally_stopped', playercount: null, maxplayers: null };
  }
  const token = sv.token || (!sv.remote ? (config.tshock && config.tshock.token) || '' : '');
  if (!token) {
    // 没令牌探不了 REST；本机还能看进程/端口，远程只能报配置缺口
    if (!sv.remote) {
      const running = await serverRunningNow(sv).catch(() => false);
      return { state: running ? 'running' : 'stopped', reason: running ? 'ok' : 'intentionally_stopped', playercount: null, maxplayers: null, noToken: true };
    }
    return { state: 'unknown', reason: 'no_rest_token', playercount: null, maxplayers: null, noToken: true };
  }
  const client = () => new TShockClient({ host: sv.host || '127.0.0.1', restPort: Number(sv.restPort || 7878), token, timeoutMs: sv.remote ? 6000 : 2500 });
  stats.restProbes++;
  const r = await client().call('/v2/server/status', { players: false }).catch(() => null);
  if (r && r.ok && r.data) {
    return { state: 'running', reason: 'ok', playercount: Number(r.data.playercount || 0), maxplayers: Number(r.data.maxplayers || 0) || null };
  }
  if (!sv.remote) {
    // 本机能直接确认：进程/REST 端口都没在跑 = 故意停/未开启，不计分；
    // 进程在跑但 REST 不通才是真故障。
    const running = await serverRunningNow(sv).catch(() => false);
    if (!running) return { state: 'stopped', reason: 'intentionally_stopped', playercount: null, maxplayers: null };
  }
  return { state: 'unreachable', reason: 'rest_unreachable', playercount: null, maxplayers: null };
}

async function runDetectAuto() {
  const startedAt = Date.now();
  const stats = { machines: 0, restProbes: 0, sshProbes: 0, versionProbes: 0, durationMs: 0 };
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
  const r = await detect.run({
    config,
    procStatus: async () => procStatus,
    restProbe: async () => {
      const rr = await callTs('/v2/server/status', { players: false });
      return { ok: !!rr.ok, error: rr.error || '' };
    }
  });

  const machines = allMachines();
  const servers = config.servers || [];
  const machineById = new Map(machines.map((m) => [m.id, m]));
  const REASON_BY_KEY = {
    dir: 'server_dir', cfg: 'tshock_config', 'rest-enable': 'rest_disabled', 'rest-port': 'rest_port_down',
    proc: 'process_down', token: 'token_invalid', worlds: 'worlds_dir', plugins: 'plugins_dir',
    players: 'players_dir', backup: 'backup_stale', dotnet: 'dotnet_runtime', password: 'panel_password',
    lan: 'lan_address', 'panel-standalone': 'panel_standalone', 'servers-none': 'no_servers', 'scan-all': 'scan_error',
  };
  const panelKeys = new Set(['password', 'backup', 'panel-standalone', 'servers-none', 'scan-all']);
  for (const it of r.items) {
    it.reason = it.status === 'ok' ? 'ok' : it.status === 'skip' ? 'prerequisite_missing' : (REASON_BY_KEY[it.key] || it.key);
    it.scored = it.status !== 'skip';
    if (panelKeys.has(it.key)) { it.machineId = 'panel'; it.machine = '面板自身'; }
    else { it.machineId = LOCAL_MACHINE_ID; it.machine = localMachineName(); }
  }
  if (!localWorlds().length) {
    // 面板单独部署：本机没世界不是故障，去掉本机服务端那套检查，只留面板自身项
    const localOnly = new Set(['dir', 'cfg', 'rest-enable', 'rest-port', 'proc', 'token', 'worlds', 'plugins', 'players', 'dotnet', 'lan']);
    r.items = r.items.filter((it) => !localOnly.has(it.key));
    r.items.unshift({ key: 'panel-standalone', label: '面板部署', status: 'ok', reason: 'panel_standalone', scored: true, machineId: 'panel', machine: '面板自身', detail: '面板单独部署（这台没有世界），下面逐台扫描远程云服务器' });
  }

  /* 按机器分组：每台机器的 SSH 状态与版本只探一次 */
  const groups = new Map();
  const groupOf = (sv) => {
    const mid = machineIdOf(sv) || ('remote:' + String(sv.host || sv.machine || 'unknown'));
    if (!groups.has(mid)) {
      const m = machineById.get(mid) || null;
      groups.set(mid, {
        machineId: mid,
        machine: String(sv.machine || (m ? m.name : (!sv.remote ? localMachineName() : '远程服务器'))),
        local: mid === LOCAL_MACHINE_ID,
        worlds: [],
        version: '',
        ssh: null, // { probed, ok, state } 整机只探一次
      });
    }
    return groups.get(mid);
  };
  for (const sv of servers) groupOf(sv).worlds.push(sv);
  // 没绑定世界的远程机器也成组，UI 里能看到它还没部署
  for (const m of machines) {
    if (!m.local && !groups.has(m.id)) {
      groups.set(m.id, { machineId: m.id, machine: m.name || m.id, local: false, worlds: [], version: '', ssh: null });
    }
  }
  stats.machines = groups.size;

  const portSeen = new Map();
  const groupResults = await Promise.all([...groups.values()].map(async (g) => {
    const machine = machineById.get(g.machineId) || null;
    const rawMachine = remoteMachines().find((m) => m.id === g.machineId) || null;
    // 1) 每世界一次 REST 状态（同机并行）
    const probes = await Promise.all(g.worlds.map((sv) => probeWorldForDetect(sv, stats).catch(() => ({ state: 'unreachable', reason: 'rest_unreachable', playercount: null, maxplayers: null }))));
    // 同机有世界活着、个别探不通，多半是隧道偶发超时：只重试这几个；
    // 整机都探不通就不再逐世界重试，下面 SSH 探一次整机定性。
    if (probes.some((p) => p.state === 'running')) {
      await Promise.all(g.worlds.map(async (sv, i) => {
        if (sv.remote && probes[i].state === 'unreachable') {
          probes[i] = await probeWorldForDetect(sv, stats).catch(() => probes[i]);
        }
      }));
    }
    // 2) 有世界探不通时，整机 SSH 只探一次来定性：inactive=故意停 / failed=故障 / 连不上=机器暂停或网络问题
    const needSsh = g.worlds.some((sv, i) => sv.remote && probes[i].state === 'unreachable');
    if (needSsh) {
      const probeSv = g.worlds.find((sv) => { const ch = remoteChannelOf(sv); return ch && ch.commands.status; });
      if (probeSv) {
        stats.sshProbes++;
        const res = await channelAction(probeSv, 'status').catch(() => null);
        const out = String((res && res.state) || '').toLowerCase();
        g.ssh = {
          probed: true,
          ok: !!(res && (out.includes('active') || out.includes('inactive') || out.includes('failed'))),
          state: out.includes('failed') ? 'failed' : out.includes('inactive') ? 'inactive' : (out.includes('active') ? 'active' : 'unreachable'),
        };
      } else {
        g.ssh = { probed: false, ok: false, state: 'no_channel' };
      }
    }
    // 3) 版本每台只问一次：优先问正在跑的世界，问不到退到任一世界的库记录
    const versionSv = g.worlds.find((sv, i) => sv.type !== 'vanilla' && probes[i].state === 'running')
      || g.worlds.find((sv) => sv.type !== 'vanilla' && (sv.tshockVersion || sv.libraryId || (!sv.remote && sv.dir)));
    if (versionSv) {
      stats.versionProbes++;
      g.version = await tshockVersionOf(versionSv).catch(() => '');
    }
    const allUnreachable = g.worlds.length > 0 && probes.every((p) => p.state === 'unreachable' || p.state === 'unknown');
    const machinePaused = allUnreachable && g.worlds.every((sv) => detectPausedHint(sv, rawMachine || machine));
    const items = [];
    g.worlds.forEach((sv, i) => {
      const ov = probes[i];
      const port = sv.type === 'vanilla' ? Number(sv.port || 7778) : Number(sv.serverPort || 7777);
      let state = ov.state;
      let status; let reason;
      const bits = [`端口 ${port}`];
      if (state === 'running') {
        status = 'ok'; reason = 'ok';
        bits.push(`运行中${ov.playercount != null ? `，在线 ${ov.playercount}${ov.maxplayers ? '/' + ov.maxplayers : ''}` : ''}`);
      } else if (state === 'stopped' || (state === 'unreachable' && g.ssh && g.ssh.state === 'inactive')) {
        // 明确停着 = 故意停/未开启，不计分
        state = 'stopped'; status = 'skip'; reason = 'intentionally_stopped';
        bits.push('已停止（故意停/未开启，不计分）');
      } else if (state === 'unreachable' && g.ssh && g.ssh.state === 'failed') {
        status = 'fail'; reason = 'service_failed';
        bits.push('服务启动失败（systemd failed），去看那台机器的日志');
      } else if (state === 'unreachable' && g.ssh && g.ssh.state === 'active') {
        status = 'warn'; reason = 'service_starting'; state = 'starting';
        bits.push('服务在跑但 REST 还没通（启动中或令牌失效）');
      } else if (machinePaused || (state === 'unreachable' && detectPausedHint(sv, rawMachine || machine))) {
        status = 'skip'; reason = 'machine_paused'; state = 'paused';
        bits.push('机器暂停/临时机没开（不计分），唤醒后会自动恢复检测');
      } else if (state === 'unknown') {
        status = 'warn'; reason = ov.reason || 'no_rest_token';
        bits.push('没配 REST 令牌，探不到状态');
      } else if (allUnreachable && g.worlds.length > 1) {
        // 整机连不上只在机器层记一次故障（见下），世界层不重复扣分
        status = 'skip'; reason = 'machine_unreachable';
        bits.push('整机连不上，已在机器层记一项，不重复扣分');
      } else {
        status = 'fail'; reason = 'rest_unreachable';
        bits.push('连不上（世界已停、REST 不通或机器没开）');
      }
      if (g.version) bits.push('TShock ' + g.version);
      if (sv.type !== 'vanilla' && !sv.token && !( !sv.remote && config.tshock && config.tshock.token)) {
        bits.push('没配 REST 令牌');
        if (status === 'ok') { status = 'warn'; reason = 'no_rest_token'; }
      }
      if (sv.remote && !canRemoteControl(sv)) {
        bits.push('没配远程启停通道');
        if (status === 'ok') { status = 'warn'; reason = 'no_remote_control'; }
      }
      if (!sv.remote && sv.dir && !fs.existsSync(sv.dir)) {
        bits.push('服务端目录不存在：' + sv.dir);
        status = 'fail'; reason = 'server_dir_missing';
      }
      const pk = g.machineId + ':' + port;
      if (portSeen.has(pk)) {
        bits.push(`与「${portSeen.get(pk)}」同机端口冲突`);
        status = 'fail'; reason = 'port_conflict';
      } else portSeen.set(pk, sv.name || sv.id);
      items.push({ key: 'server:' + sv.id, label: sv.name || sv.id, status, reason, scored: status !== 'skip', detail: bits.join(' · '), machine: g.machine, machineId: g.machineId, state });
    });
    // 整机连不上（多世界）：机器层只记一项故障；暂停机不记
    if (allUnreachable && g.worlds.length > 1 && !machinePaused && !(g.ssh && (g.ssh.state === 'inactive' || g.ssh.state === 'failed' || g.ssh.state === 'active'))) {
      items.unshift({ key: 'machine:' + g.machineId, label: g.machine, status: 'fail', reason: 'machine_unreachable', scored: true, detail: `整机连不上（${g.worlds.length} 个世界都探不到，只记这一项）：机器没开、网络不通或 SSH/REST 通道断了`, machine: g.machine, machineId: g.machineId, state: 'unreachable' });
    }
    if (!g.local && !g.worlds.length) {
      items.push({ key: 'machine:' + g.machineId, label: g.machine, status: 'warn', reason: 'machine_no_worlds', scored: true, detail: '这台云服务器还没绑定/部署世界，去设置 → 远程机器一键部署', machine: g.machine, machineId: g.machineId });
    }
    return { group: g, items };
  }));

  for (const { items } of groupResults) r.items.push(...items);
  if (!servers.length) {
    r.items.push({ key: 'servers-none', label: '全部服务器', status: 'warn', reason: 'no_servers', scored: true, machineId: 'panel', machine: '面板自身', detail: '还没有任何世界：面板这台有服务端就添加已有服务器，单独部署就添加远程云服务器一键部署' });
  }
  /* 本机世界全是故意停时，本机那套「进程没跑/REST 没通」不重复扣分 */
  const localItems = r.items.filter((it) => it.machineId === LOCAL_MACHINE_ID && it.key.startsWith('server:'));
  if (localItems.length && localItems.every((it) => it.status === 'skip')) {
    for (const it of r.items) {
      if (it.machineId === LOCAL_MACHINE_ID && ['proc', 'rest-port', 'token'].includes(it.key) && it.status !== 'ok') {
        it.status = 'skip'; it.reason = 'intentionally_stopped'; it.scored = false;
        it.detail += '（本机世界故意停着，不计分）';
      }
    }
  }

  r.machines = machines.map((m) => ({ id: m.id, name: m.name, local: !!m.local, worlds: (m.worlds || []).length }));
  r.serverCount = servers.length;
  const counts = { ok: 0, warn: 0, fail: 0, skip: 0 };
  for (const it of r.items) counts[it.status] = (counts[it.status] || 0) + 1;
  r.counts = counts;
  r.excluded = counts.skip;
  const total = counts.ok + counts.warn + counts.fail;
  r.score = total ? Math.round(((counts.ok + counts.warn * 0.5) / total) * 100) : 100;
  /* 按机器分组汇总给 UI：面板自身一组，每台机器一组 */
  const groupOrder = ['panel', ...[...groups.keys()]];
  r.groups = groupOrder.map((mid) => {
    const its = r.items.filter((it) => it.machineId === mid);
    if (!its.length) return null;
    const g = groups.get(mid);
    const c = { ok: 0, warn: 0, fail: 0, skip: 0 };
    for (const it of its) c[it.status] = (c[it.status] || 0) + 1;
    const t = c.ok + c.warn + c.fail;
    return {
      machineId: mid,
      machine: mid === 'panel' ? '面板自身' : (g ? g.machine : mid),
      local: mid === LOCAL_MACHINE_ID,
      worlds: g ? g.worlds.length : 0,
      version: g ? g.version : '',
      sshProbed: !!(g && g.ssh && g.ssh.probed),
      counts: c,
      score: t ? Math.round(((c.ok + c.warn * 0.5) / t) * 100) : null,
    };
  }).filter(Boolean);
  stats.durationMs = Date.now() - startedAt;
  r.probe = stats;
  r.at = Date.now();
  r.deadline = r.at + DETECT_CACHE_TTL_MS;
  r.cache = { hit: false, ttlMs: DETECT_CACHE_TTL_MS, at: r.at, deadline: r.deadline };
  return r;
}

route('GET', '/api/detect/auto', async (req, res, url) => {
  const force = !!(url && (url.searchParams.get('force') || url.searchParams.get('fresh')));
  const now = Date.now();
  const fingerprint = detectFingerprint();
  if (!force && detectCache.data && detectCache.fingerprint === fingerprint && now < detectCache.deadline) {
    const hit = JSON.parse(JSON.stringify(detectCache.data));
    hit.cache = { hit: true, ttlMs: DETECT_CACHE_TTL_MS, at: detectCache.at, deadline: detectCache.deadline };
    hit.deadline = detectCache.deadline;
    return sendJson(res, 200, hit);
  }
  try {
    if (!detectInflight) {
      detectInflight = runDetectAuto()
        .then((data) => {
          detectCache = { at: data.at, deadline: data.deadline, fingerprint, data };
          return data;
        })
        .finally(() => { detectInflight = null; });
    }
    const r = await detectInflight;
    audit(req, 'detect.auto', { score: r.score, fail: r.counts.fail, skip: r.counts.skip, servers: r.serverCount || 0, sshProbes: r.probe.sshProbes, durationMs: r.probe.durationMs }, 'ok');
    sendJson(res, 200, r);
  } catch (err) {
    sendJson(res, 500, { ok: false, error: '检测失败：' + err.message });
  }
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
    instances: (config.servers || []).filter((sv) => sv.type !== 'vanilla').map((sv) => {
      const rec = (st.instances && st.instances[sv.id]) || {};
      const disabled = Array.isArray((config.autoRestart || {}).disabledIds) && config.autoRestart.disabledIds.includes(sv.id);
      return { id: sv.id, name: sv.name || sv.id, machine: instanceSource(sv).machine, remote: !!sv.remote, disabled, nextDue: disabled ? 0 : Number(rec.nextDue || 0), lastRestart: Number(rec.lastRestart || 0), lastSkip: rec.lastSkip || '', lastSkipAt: Number(rec.lastSkipAt || 0) };
    }),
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
  if (Array.isArray(body.disabledIds)) config.autoRestart.disabledIds = body.disabledIds.map(String).filter((id) => (config.servers || []).some((sv) => sv.id === id));
  if (body.toggleInstanceId) {
    const cur = new Set(Array.isArray(config.autoRestart.disabledIds) ? config.autoRestart.disabledIds : []);
    if (body.instanceDisabled) cur.add(String(body.toggleInstanceId)); else cur.delete(String(body.toggleInstanceId));
    config.autoRestart.disabledIds = [...cur];
  }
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
  if (vanilla.status({}).running || await vanilla.adoptIfRunning(config.vanilla.exe).catch(() => false)) {
    return sendJson(res, 409, { ok: false, error: '原版服已经在运行了，别重复开启（防双开）' });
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
  if (vanilla.status({}).running || await vanilla.adoptIfRunning(config.vanilla.exe).catch(() => false)) return sendJson(res, 409, { ok: false, error: '原版服正在跑，先点「停止」再换世界（换的是启动配置，要重启才生效）' });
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
  if (vanilla.status({}).running || vanilla.buildingWorld() || await vanilla.adoptIfRunning(config.vanilla.exe).catch(() => false)) {
    const st = vanilla.status({});
    return sendJson(res, 409, { ok: false, error: st.building ? '正在建世界，等它跑完再删' : '原版服正在跑（包括面板外拉起的），先停止再删（否则关服时又会写回来）' });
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
  if (s.remote) return { ok: false, error: '这台是远程世界，请用总览卡片上的停止按钮' };
  const r = await withInstanceLock(s, async () => {
    const prep = await prepareStop(s, 'stop', true);
    if (!prep.ok) return prep;
    if (prep.alreadyStopped) return { ok: true, data: { via: 'none' } };
    return stopInstance(s, !!force);
  });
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
 level: 'danger', // 任意 REST 命令等同控制台全权，confirm 档必须先经用户确认
      desc: '用 TShock REST 执行一条服务器命令（不用带斜杠也行），比如 time noon、invade goblins、give 玩家 4956 20',
      args: { command: '命令原文，如 "time noon" 或 "/time noon"' },
      run: async (a) => {
        let cmd = String(a.command || '').trim();
        if (!cmd) return { ok: false, error: '命令是空的' };
        if (!cmd.startsWith('/')) cmd = '/' + cmd;
        if (!validGameCmd(cmd)) return { ok: false, error: '命令不合法：只能一行、最多 1000 字、不能带控制字符' };
        if (currentMode() !== 'demo') {
          const target = await verifyActiveRestTarget();
          if (!target.ok) return { ok: false, error: target.error };
        }
        const r = await callTs('/v3/server/rawcmd', { cmd });
        if (!r.ok) return { ok: false, error: r.error || '服务器没接受这条命令' };
        const resp = (r.data && (r.data.response || r.data.status)) || '';
        return { ok: true, note: '已执行 ' + redactCmd(cmd) + (resp ? '：' + String(resp).slice(0, 120) : ''), data: r.data };
      },
    },
    {
 name: 'server_input',
 level: 'danger', // 直写 stdin 同样是全权通道，confirm 档必须先经用户确认
      desc: '直接往服务器进程的 stdin 敲一行（REST 没令牌时用这个；也能替它回答启动菜单）',
      args: { line: '要输入的一行文本，命令带斜杠' },
      run: async (a) => {
        const line = String(a.line == null ? '' : a.line);
        proc.sendInput(line);
        return { ok: true, note: '已输入：' + redactCmd(line).slice(0, 80) };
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
        const act = activeServerOf(config);
        if (!act || act.remote) return { ok: false, error: '当前世界不在本机，AI 开服只管本机世界' };
        const world = String(a.world || '').replace(/\.wld$/i, '').trim();
        const r = await withInstanceLock(act, () => startLocalInstance(act, { dir, world, maxPlayers: 8 }));
        if (!r.ok) return r;
        [8000, 18000, 32000, 50000].forEach((ms) => setTimeout(() => autoRefreshToken().catch(() => {}), ms));
        return { ok: true, note: r.via === 'systemd' ? `已用 systemctl 启动 ${r.unit}` : `已启动（PID ${r.pid}），世界文件 ${r.worldFile}，等它载完 REST 就能连`, pid: r.pid || 0 };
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
        const name = String(a.name || 'Terraria').replace(/[\\/:*?"<>|]/g, '').trim() || 'Terraria';
        const act = activeServerOf(config);
        if (!act || act.remote) return { ok: false, error: '当前世界不在本机，AI 建世界只管本机' };
        const r = await withInstanceLock(act, () => startLocalInstance(act, {
          dir, createWorld: true, maxPlayers: 8, name,
          size: Number(a.size || 2), diff: Number(a.difficulty || 1), evil: Number(a.evil || 2),
          seed: a.seed ? String(a.seed) : '',
        }));
        if (!r.ok) return r;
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
        // 递归打码：任何层级的 password/token/secret/apiKey/dsn 都不给模型看原文
        const SECRET_KEY = /(password|passwd|pwd|token|secret|api[_-]?key|access[_-]?key|private[_-]?key|dsn|credential|salt|hash)/i;
        const mask = (o) => {
          if (Array.isArray(o)) return o.map(mask);
          if (!o || typeof o !== 'object') return o;
          const c = {};
          for (const [k, v] of Object.entries(o)) {
            c[k] = SECRET_KEY.test(k) && v ? '***' : mask(v);
          }
          return c;
        };
        if (key && key.split('.').some((seg) => SECRET_KEY.test(seg))) return { ok: true, note: key + ' = ***（密钥不给模型看）', key, value: '***' };
        if (!key) return { ok: true, note: '面板配置概览', config: mask(config) };
        let cur = config;
        for (const seg of key.split('.')) {
          if (cur == null || typeof cur !== 'object') return { ok: false, error: '没有这个配置项：' + key };
          cur = cur[seg];
        }
        const shown = mask(cur);
        return { ok: true, note: key + ' = ' + JSON.stringify(shown), key, value: shown };
      },
    },
    {
      name: 'panel_config_set',
      level: 'danger',
      desc: '改面板配置（白名单：panelPort/panelHost/pollMs/autoBackup.*/ai.*/tshock.dir/host/restPort/serverPort）',
      args: { key: '点路径，如 ai.permission', value: '新值（字符串/数字/布尔）' },
      run: async (a) => {
        const key = String(a.key || '').trim();
        const allow = /^(panelPort|panelHost|pollMs|autoBackup\.(enabled|everyHours|keep)|ai\.(enabled|protocol|baseUrl|apiKey|model|temperature|timeoutMs|permission|maxSteps|autoBest|autoBestEveryMin)|tshock\.(dir|host|restPort|serverPort))$/;
        if (!allow.test(key)) return { ok: false, error: '这个配置项不在白名单里：' + key };
        // 可见范围只能由用户在设置页改，AI 不能给自己扩权
        if (key === 'ai.toolScope') return { ok: false, error: 'AI 不能改自己的可见范围，这个得用户在设置页改' };
        // 面板密码不在 AI 白名单里：改密走设置页并验当前密码，AI 不能替用户换锁
        if (key === 'panelHost' && !['127.0.0.1', 'localhost', '::1', '0.0.0.0', '::'].includes(String(a.value || ''))) {
          return { ok: false, error: 'panelHost 只能是 127.0.0.1 或 0.0.0.0' };
        }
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
        return { ok: true, note: key + ' 已改成 ' + (/(password|apiKey)/i.test(key) ? '***' : JSON.stringify(v)) + (/(panelHost|panelPort)/.test(key) ? '（这项要重启面板才生效）' : '') };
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
          const res = await fetchPublic(src, { signal: AbortSignal.timeout(120000) });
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

function saveAgentSession(history, pending, permission) {
  const sid = crypto.randomBytes(12).toString('hex');
  agentSessions.set(sid, { history, pending: pending || null, permission: permission || 'confirm', at: Date.now() });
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

route('POST', '/api/ai/nl2cmd', async (req, res) => {
  const b = await readBody(req);
  const text = String(b.text || '').trim().slice(0, 500);
  if (!text) return sendJson(res, 400, { ok: false, error: '说点什么，例如「把时间调到晚上」' });
  const ai = config.ai || {};
  if (!ai.enabled || !ai.baseUrl || !ai.model) return sendJson(res, 400, { ok: false, error: 'AI 还没配置或开关没开，去设置里配 baseURL 和模型' });
  const r = await aiLib.chatOnce(
    { baseUrl: ai.baseUrl, apiKey: ai.apiKey || '', model: ai.model, protocol: aiLib.normProtocol(ai.protocol), temperature: 0, timeoutMs: Number(ai.timeoutMs || 60000) },
    [
      { role: 'system', content: '你是 Terraria TShock 服务器命令翻译器。把用户的话翻成 TShock 游戏内命令，每行一条，以 / 开头，不要解释。做不到就只回复一行：无法翻译' },
      { role: 'user', content: text },
    ],
    { maxTokens: 300, temperature: 0 }
  );
  if (!r.ok) return sendJson(res, 502, { ok: false, error: r.error });
  // AI 输出不可信：只收一行一条、命令名合法、无 shell/多命令分隔符的；其余进 rejected 明示被拦
  const rawCmds = String(r.content || '').split(/\n+/).map((x) => x.trim().replace(/^`+|`+$/g, '')).filter((x) => x.startsWith('/')).slice(0, 10);
  const commands = [];
  const rejected = [];
  for (const c of rawCmds) {
    if (validGameCmd(c) && c.length <= 300 && /^\/[A-Za-z][A-Za-z0-9_-]*(\s|$)/.test(c) && !/[;|&$`\\]/.test(c)) commands.push(c);
    else rejected.push(c.slice(0, 80));
  }
  if (!commands.length) return sendJson(res, 200, { ok: false, error: '没翻出命令，换个说法试试，例如「把时间调到晚上」', rejected });
  const dangerous = commands.some((c) => /^\/(ban|unban|kick|butcher|kill|stop|exit|off|restart|shutdown|reload|user|group|perm|sudo|world|createaccount|register|login|password|passwd|auth|give|item|heal|buff|tp|teleport|mute|unmute|clear|settle|hardmode|save|autosave)\b/i.test(c));
  audit(req, 'ai.nl2cmd', { text, commands: commands.map(redactCmd), rejected: rejected.length }, 'ok');
  sendJson(res, 200, { ok: true, commands, dangerous, rejected, reply: dangerous ? '这些命令会动玩家/世界数据，执行前看清楚。' : '生成好了，点命令执行。' });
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
  const permission = ['readonly', 'confirm', 'full'].includes(config.ai.permission) ? config.ai.permission : 'confirm';
  const r = await agentInstance().run({ history: [{ role: 'user', content: text }], permission });
  audit(req, 'ai.agent.start', { text: text.slice(0, 200), permission }, r.ok ? 'ok' : r.error);
  const out = packResult(r);
  if (out.needConfirm) out.sid = saveAgentSession(r.history, r.needConfirm, permission);
  sendJson(res, r.ok ? 200 : 502, out);
});

route('POST', '/api/ai/agent/continue', async (req, res) => {
  const body = await readBody(req);
  const s = takeAgentSession(body.sid);
  if (!s) return sendJson(res, 400, { ok: false, error: '这一步过期了（超过 30 分钟或面板重启过），把需求再说一遍' });
  const allow = !!body.allow;
  const permission = s.permission || 'confirm';
  const pending = s.pending || null;
  let history = s.history;
  let approved = null;
  if (allow) {
    if (!pending || !pending.tool) return sendJson(res, 400, { ok: false, error: '没有待确认的动作' });
    approved = { tool: pending.tool, args: pending.args || {}, thought: pending.thought || '' };
  } else {
    history = history.concat([{ role: 'user', content: '【系统】用户拒绝了「' + String((pending && pending.tool) || '') + '」这一步，别再重复它，换个办法或者问他为什么' }]);
  }
  agentSessions.delete(String(body.sid));
  const r = await agentInstance().run({ history, permission, approved });
  audit(req, 'ai.agent.continue', { allow, tool: (pending && pending.tool) || '' }, r.ok ? 'ok' : r.error);
  const out = packResult(r);
  if (out.needConfirm) out.sid = saveAgentSession(r.history, r.needConfirm, permission);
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

function netTargetMeta(id) {
  const list = config.servers || [];
  const s = list.find((x) => x.id === (id || config.activeServer)) || list.find((x) => x.type === 'tshock') || null;
  const panelLocalOnly = ['127.0.0.1', 'localhost', '::1'].includes(String(config.panelHost || '127.0.0.1'));
  if (!s) return { id: '', name: '', machine: '本机', remote: false, panelLocalOnly, publicHost: '', publicPort: 0, publicIp: '' };
  return {
    id: s.id, name: s.name || s.id,
    machine: String(s.machine || (machineOf(s) ? machineOf(s).name || machineOf(s).id : (s.remote ? '远程服务器' : '本机'))),
    remote: !!s.remote, panelLocalOnly,
    publicHost: String(s.publicHost || ''), publicPort: Number(s.publicPort || 0), publicIp: String(s.publicIp || '')
  };
}

route('GET', '/api/net/check', async (req, res, url) => {
  const q = (url && url.searchParams) || new URLSearchParams();
  const id = q.get('id') || '';
  const withIp = q.get('ip') !== '0';
  try {
    const target = netTargetMeta(id);
    if (target.remote) {
      // 远程世界：面板看不到那台的防火墙，也不许去 connect 游戏端口（半开连接会废掉泰拉瑞亚服务端）。
      // 只用 REST/状态通道确认世界在不在跑，并给出朋友要填的公网地址（如有登记）。
      const list = config.servers || [];
      const s = list.find((x) => x.id === target.id);
      const running = s ? await serverRunningNow(s).catch(() => false) : false;
      const gamePort = target.publicPort || Number((s && s.serverPort) || 7777);
      const data = {
        target, remote: true, running,
        ports: [{ kind: 'game', label: target.name, port: gamePort, listening: running, firewall: { allowed: null } }],
        publicIp: target.publicIp, cloud: {}, manual: [],
        todo: [running
          ? { level: 'ok', text: '世界在运行。朋友填上面的地址进；连不上再查那台机器的防火墙/安全组', action: '', ports: [] }
          : { level: 'info', text: '世界没在运行，先开启这个世界', action: '', ports: [] }]
      };
      return sendJson(res, 200, { ok: true, data });
    }
    const data = await online.check(netTargets(id), { withIp, panelLocalOnly: target.panelLocalOnly });
    data.target = target;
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
/* dir 校验：必须存在、非根目录、config 真实路径落在 dir/tshock 内（防符号链接逃逸） */
function validateTshockDir(raw) {
  const dir = String(raw || '').trim();
  if (!dir || dir.includes('\0')) return { ok: false, error: '先填 TShock 服务器根目录' };
  let real;
  try { real = fs.realpathSync(path.resolve(dir)); } catch { return { ok: false, error: '目录不存在：' + dir }; }
  if (real === path.parse(real).root) return { ok: false, error: '目录不能是根目录' };
  try { if (!fs.statSync(real).isDirectory()) return { ok: false, error: '不是目录：' + dir }; } catch { return { ok: false, error: '目录读不到：' + dir }; }
  const cfg = path.join(real, 'tshock', 'config.json');
  if (fs.existsSync(cfg)) {
    let cfgReal;
    try { cfgReal = fs.realpathSync(cfg); } catch { return { ok: false, error: 'config.json 读不到' }; }
    if (path.dirname(cfgReal) !== path.join(real, 'tshock')) return { ok: false, error: 'tshock/config.json 是指向目录外的链接，拒绝' };
  }
  return { ok: true, dir: real, configPath: cfg };
}
/* connect host 校验：只许主机名/IP，堵云元数据与 URL 注入。
   私网/回环/链路本地默认拦截（防拿面板探内网、打面板自己），白名单例外：
   ① 本机 REST 默认口 127.0.0.1:7878（面板与 TShock 同机部署的正常用法）；
   ② 已写进配置的 host:port（config.tshock 与 config.servers，含 SSH 隧道口），
      这些是服主自己配好的连接，自动续令牌也要走它。
   其余私网地址要连，先在服务器配置里登记，或改用公网 IP/域名。 */
function tshockHostWhitelisted(host, port) {
  const low = host.toLowerCase();
  if ((low === '127.0.0.1' || low === 'localhost') && port === 7878) return true;
  const known = [];
  if (config && config.tshock) known.push(config.tshock);
  if (config && Array.isArray(config.servers)) known.push(...config.servers);
  return known.some((s) => s && String(s.host || '').toLowerCase() === low && Number(s.restPort) === port);
}
function validateTshockHost(raw, rawPort) {
  const host = String(raw || '127.0.0.1').trim();
  const port = Number(rawPort || 7878);
  if (!/^[A-Za-z0-9._-]+$/.test(host) || host.length > 253) return { ok: false, error: '主机名/IP 格式不对' };
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: '端口不对' };
  const low = host.toLowerCase().replace(/\.$/, '');
  if (low === 'metadata.google.internal' || low.startsWith('169.254.'))
    return { ok: false, error: '这个地址不许连' };
  // 纯数字/十六进制拼写（0x7f000001、2130706433）会被 URL 解析器当 IP，一律拒
  if (/^[0-9a-fx.]+$/i.test(host) && /\d/.test(host) && !/^\d+\.\d+\.\d+\.\d+$/.test(host))
    return { ok: false, error: '这个地址不许连' };
  const isIp = /^\d+\.\d+\.\d+\.\d+$/.test(host);
  const priv = isIp
    ? isPrivateIp(host)
    : low === 'localhost' || ['.localhost', '.local', '.internal', '.intranet', '.home', '.lan', '.corp', '.private'].some((s) => low.endsWith(s)) || !low.includes('.');
  if (priv && !tshockHostWhitelisted(host, port))
    return { ok: false, error: '这个地址不许连（私网/本机地址已拦截；本机 REST 请用 127.0.0.1:7878，远程机器请填公网 IP/域名）' };
  return { ok: true, host, port, priv };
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
  return dirs.map((d) => validateTshockDir(d)).filter((v) => v.ok).map((v) => v.configPath);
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
  const v = validateTshockDir(url.searchParams.get('dir') || config.tshock.dir || '');
  if (!v.ok) return sendJson(res, 400, { ok: false, error: v.error });
  const dir = v.dir;
  const p = v.configPath;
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
  const v = validateTshockDir(body.dir || config.tshock.dir || '');
  const port = Number(body.port || 7878);
  if (!v.ok) return sendJson(res, 400, { ok: false, error: v.error });
  if (!Number.isInteger(port) || port < 1 || port > 65535) return sendJson(res, 400, { ok: false, error: '端口不对' });
  const dir = v.dir;
  const p = v.configPath;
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
  const hv = validateTshockHost(body.host, body.port);
  if (!hv.ok) return sendJson(res, 400, { ok: false, error: hv.error });
  const host = hv.host;
  const port = hv.port;
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  if (!username || !password) return sendJson(res, 400, { ok: false, error: '要填 TShock 账号和密码（一般是 superadmin）' });
  // 域名再过 DNS 层：解析到私网/回环（rebinding）同样拦截；白名单私网已在 validate 放行
  if (!hv.priv && !/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    try {
      await assertNotPrivateUrl(`http://${host}:${port}/`, 'TShock 地址');
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: '这个地址不许连（域名解析到私网/本机地址，已拦截）' });
    }
  }

  let token = '';
  try {
    const u = `http://${host}:${port}/v2/token/create?username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;
    const r = await fetch(u, { headers: { 'User-Agent': 'tshock-plaza' }, signal: AbortSignal.timeout(10000) });
    const text = await r.text();
    if (r.status === 401) return sendJson(res, 400, { ok: false, error: '账号或密码不对' });
    if (!r.ok) return sendJson(res, 502, { ok: false, error: `TShock 返回 HTTP ${r.status}` });
    let j = null;
    try {
      j = JSON.parse(text);
    } catch {
      /* ignore */
    }
    token = (j && (j.token || (j.response && j.response.token))) || '';
    if (!token) return sendJson(res, 502, { ok: false, error: '没拿到 token，检查 REST 是否开启' });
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
  // 记住账号（密码 AES-256-GCM 加密存），服务器重启后自动换新令牌。
  config.tshock.user = username;
  config.tshock.secretEnc = encryptTshockSecret(password);
  delete config.tshock.secret;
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
                dst.execute("INSERT INTO GroupList (GroupName, Parent, Commands, ChatColor, Prefix, Suffix) VALUES ('owner', 'superadmin', '*', '255,070,070', '[腐竹] ', '')")
            else:
                dst.execute("UPDATE GroupList SET Parent='superadmin', Commands='*' WHERE GroupName='owner'")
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

/* 每台远程云服务器自己的目录：根目录/世界/人物/插件都是那台机器上的路径，
   与本机 rootDir/paths 分开存；保存后同步到绑定这台机器的每个世界
   （remoteRootDir/remoteWorldsDir 等），地图管理/文件读写/建世界都按这个找。 */
route('POST', '/api/settings/machine-paths', async (req, res) => {
  const body = await readBody(req);
  if (String(body.machineId || '') === LOCAL_MACHINE_ID) return sendJson(res, 400, { ok: false, error: '本机目录在上面「本机」一组里改' });
  const m = remoteMachines().find((x) => x.id === String(body.machineId || ''));
  if (!m) return sendJson(res, 404, { ok: false, error: '没有这台云服务器，先去「远程机器」里添加' });
  const fields = { rootDir: '服务器根目录', worldsDir: '世界存档目录', playersDir: '人物存档目录', pluginsDir: '插件目录' };
  for (const [key, label] of Object.entries(fields)) {
    if (body[key] === undefined) continue;
    const raw = String(body[key]).trim().slice(0, 500);
    // 路径之后会进 SSH 命令（已 shellQuote），这里再挡一层命令注入字符
    if (/[\u0000-\u001f\u007f`$;|&<>]/.test(raw) || raw.includes('$(')) {
      return sendJson(res, 400, { ok: false, error: `${label}里有不能用的字符（反引号、$、;、|、&、<、>），填那台机器上的普通路径就行` });
    }
    m[key] = raw;
  }
  let bound = 0;
  for (const sv of config.servers || []) {
    if (sv.remoteMachineId !== m.id) continue;
    bound++;
    sv.remoteRootDir = m.rootDir || '';
    sv.remoteWorldsDir = m.worldsDir || '';
    sv.remotePlayersDir = m.playersDir || '';
    sv.remotePluginsDir = m.pluginsDir || '';
  }
  saveConfig();
  audit(req, 'settings.machinePaths', { machineId: m.id, name: m.name, rootDir: m.rootDir, worldsDir: m.worldsDir, playersDir: m.playersDir, pluginsDir: m.pluginsDir, bound }, 'ok');
  sendJson(res, 200, { ok: true, machine: publicMachine(m), bound });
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
  // 安全：备份/隐藏文件不对外（public 里散落的 .bak 曾可公网下载）；
  // 例外：/.well-known/security.txt 是公开的漏洞报送说明，本来就是给人看的。
  if (rel !== '/.well-known/security.txt' && (/(^|\/)\./.test(rel) || /\.bak($|[-.])/i.test(rel))) { res.writeHead(404); return res.end('not found'); }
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
 if (pathname === '/healthz') {
   if (req.method!== 'GET' && req.method!== 'HEAD') { res.writeHead(405); return res.end();}
   const body = JSON.stringify({ ok: true, service: 'tshock-server-console', version: VERSION, uptimeSec: Math.floor(process.uptime())});
   res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
   return res.end(req.method === 'HEAD'? undefined: body);
 }
if (!pathname.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      return res.end();
    }
    return serveStatic(req, res, pathname);
  }

  // CSRF / DNS rebinding：写请求三道校验
  // 1) Origin（或 Referer）与 Host 不一致拒；2) Sec-Fetch-Site 跨站/同站（子域）拒；
  // 3) Host 白名单（攻击者域名解析到本机时前两道都看不出来，只有 Host 能分辨）
  if (!writeHostAllowed(req)) {
    return sendJson(res, 403, { ok: false, error: '这个域名不在面板的 Host 白名单里。把域名填进 config.json 的 allowedHosts（或 publicHost），或用 127.0.0.1 打开面板。' });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const originLike = req.headers.origin || req.headers.referer || '';
    // 浏览器写请求必带 Origin；无 Origin 的跨站简单请求/剥离场景一律拒。
    // 本机直连脚本（loopback 且无转发头）豁免，方便本地自动化。
    const localScript = isLoopbackReq(req) && !isProxiedReq(req);
    if (!originLike && !localScript) {
      return sendJson(res, 403, { ok: false, error: '跨站请求已被拒绝' });
    }
    if (originLike) {
      let ou = null;
      try { ou = new URL(originLike); } catch { ou = null; }
      const wantScheme = isHttpsReq(req) ? 'https:' : 'http:';
      if (!ou || ou.host !== req.headers.host || (ou.protocol !== wantScheme && !localScript)) {
        return sendJson(res, 403, { ok: false, error: '跨站请求已被拒绝' });
      }
    }
    const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (secFetchSite && secFetchSite !== 'same-origin') {
      return sendJson(res, 403, { ok: false, error: '跨站请求已被拒绝' });
    }
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    const hasBody = Number(req.headers['content-length'] || 0) > 0 || !!req.headers['transfer-encoding'];
    if (hasBody && !ct.startsWith('application/json') && !localScript) {
      return sendJson(res, 403, { ok: false, error: '跨站请求已被拒绝' });
    }
  }
  const handler = routes.find((r) => r.method === req.method && r.pathname === pathname);
  if (!handler) return sendJson(res, 404, { ok: false, error: '接口不存在' });
  // 未登录限流（含 /api/info 等公开接口；登录有自己的锁定+在途计数，不重复计）
  if (pathname !== '/api/login' && passwordOnFor(req) && !getSession(req) && guestRateLimited(req)) {
    return sendJson(res, 429, { ok: false, error: '请求太频繁，稍等一下再试', needLogin: true, guest: true });
  }

  /* 参观模式（没登录只读）：没输密码也能把各个页面先看看，但只能看，改不了。
     只读接口（GET/HEAD）放行，不在参观白名单（GUEST_ALLOW）的只读接口和所有写接口一律 401 needLogin，
     让前端提示「先登录」；登录后拿到会话就照常走。 */
  if (handler.auth && passwordOnFor(req) && !getSession(req)) {
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    // 参观模式白名单（默认全拒）：只有白名单内的只读接口回演示数据；
    // 白名单里没有演示数据的也一律 401，绝不落到真实 handler（新增接口默认参观不可见）。
    // /api/backups/files、/api/remote-machines/deploy/status 这类真实接口不在白名单，未登录直接 401。
    if (isRead && GUEST_ALLOW.has(pathname) && url.searchParams.get('force') !== '1') {
      const demoData = guestDemo(pathname, url);
      if (demoData) return sendJson(res, 200, stripGuestFields(demoData));
    }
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

  // 首次使用还没设置自己的密码：登录后只放行改密码/看信息/退出，设完才能用其他功能。
  // 参观模式（未登录）不受影响，上面已按演示数据处理。
  if (passwordOnFor(req) && !config.panelPasswordSet && getSession(req)) {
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
    res.setHeader('Set-Cookie', sessionCookie(req, sess.sid, Math.min(SESSION_TTL, Math.max(0, (rec.expires || 0) - Date.now())) / 1000));
  }
  try {
    await handler.handler(req, res, url);
  } catch (err) {
    try { sentry.captureException(err, { tags: { kind: 'api-500' }, extra: { method: req.method, path: pathname } }); } catch {}
    logLine('api500', req.method + ' ' + pathname + ' ' + ((err && (err.stack || err.message)) || err));
    // 未捕获异常只回一句通用话，细节（路径/堆栈）只进日志与 Sentry
    sendJson(res, 500, { ok: false, error: '服务器内部错误，细节已记进面板日志' });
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
    console.log('  访问密码   ' + (tempPanelPassword && process.stdout.isTTY ? tempPanelPassword : '********（哈希存储，不显示）') + (config.panelPasswordSet ? '   （忘了：在 config.json 加 panelPassword 明文重启即重置）' : '   （第一次使用：用这个临时密码登录后，会强制弹出设置你自己的密码）'));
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
    sendBroadcast: async (msg) => {
      if (currentMode() === "demo") return demo.broadcast({ msg });
      const target = await verifyActiveRestTarget();
      if (!target.ok) return { ok: false, error: target.error };
      return callTs("/v2/server/broadcast", { msg });
    },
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
