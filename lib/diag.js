'use strict';
/**
 * 诊断：把「这台机器到底哪里不对」一次性说清楚，并导出可发给人看的诊断包。
 *
 * 设计原则（Q11、Q32）：
 * - 每项只说三件事：什么状态、为什么、怎么修。不抛异常栈给用户。
 * - 诊断包里不出现任何真实凭据：apiKey / token / secret / password 一律 ***。
 * - 不联网也能出一份（除了「AI 引擎」这项会读本地目录）。
 */

const fs = require('fs');
const path = require('path');
const net = require('net');
const os = require('os');
const IS_WIN = process.platform === 'win32';
const { buildZip } = require('./zip');

const SECRET_KEYS = /(apikey|api_key|accesskey|token|secret|password|passwd|pwd|panelpassword|sentrydsn|dsn|privatekey|private_key|sshkey|credential|cookie|session|authorization)/i;

/** 日志文本脱敏：DSN、Bearer、私钥块、key=value 形式的凭据一律打码 */
function scrubText(text) {
  return String(text == null ? '' : text)
    .replace(/https?:\/\/[^\s/@'"]+@[^\s/'"]+/g, 'https://***@***')
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, '***私钥已脱敏***')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***')
    .replace(/((?:panelPassword|serverPassword|password|passwd|pwd|api[_-]?key|access[_-]?key|secret|token|sentryDsn|private[_-]?key)["']?\s*[:=]\s*["']?)([^"'\s,}\]]+)/gi, '$1***');
}

function redact(obj, depth) {
  depth = depth || 0;
  if (typeof obj === 'string') return scrubText(obj);
  if (depth > 6 || obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map((x) => redact(x, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = SECRET_KEYS.test(k) ? (v ? '***' : '') : redact(v, depth + 1);
  }
  return out;
}

function portFree(port, host) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host: host || '127.0.0.1' });
    const done = (busy) => {
      sock.destroy();
      resolve(busy);
    };
    sock.setTimeout(700);
    sock.on('connect', () => done(true));
    sock.on('timeout', () => done(false));
    sock.on('error', () => done(false));
  });
}

function diskFree(p) {
  try {
    const st = fs.statfsSync ? fs.statfsSync(p) : null;
    if (!st) return null;
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return null;
  }
}

function fmtSize(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}

function countExt(dir, ext) {
  try {
    return fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith(ext)).length;
  } catch {
    return -1;
  }
}

/** 主入口：返回 {items, summary}。每项 {key,label,status:ok|warn|fail|skip,detail,fix} */
async function run(ctx) {
  const cfg = ctx.config || {};
  const root = ctx.root || process.cwd();
  const items = [];
  const add = (key, label, status, detail, fix) => items.push({ key, label, status, detail, fix: fix || '' });

  /* 1. 面板运行时 */
  add('node', '面板运行时', 'ok', `Node ${process.version}（${process.platform} ${process.arch}）`, '');

  /* 2. 服务端目录 */
  const tsDir = cfg.tshock && cfg.tshock.dir ? String(cfg.tshock.dir) : '';
  const TS_EXE = IS_WIN ? 'TShock.Server.exe' : 'TShock.Server';
  const tsExe = path.join(tsDir || '.', TS_EXE);
  const tsOk = !!tsDir && (fs.existsSync(tsExe) || (!IS_WIN && fs.existsSync(path.join(tsDir, 'TShock.Server.dll'))));
  if (!tsDir) add('tsdir', 'TShock 服务端', 'fail', '还没选服务端目录', `点下面的「去设置」，选包含 ${TS_EXE} 的文件夹`);
  else if (!tsOk) add('tsdir', 'TShock 服务端', 'fail', `目录里没有 ${TS_EXE}：${tsDir}`, '确认选的是解压后的服务端目录，不是压缩包');
  else add('tsdir', 'TShock 服务端', 'ok', tsDir, '');

  /* 3. 原版服务端（可选） */
  const vDir = cfg.vanilla && cfg.vanilla.dir ? String(cfg.vanilla.dir) : '';
  if (!vDir) add('vdir', '原版服务端（可选）', 'skip', '没配。只玩 TShock 可以不管', '');
  else if (!fs.existsSync(path.join(vDir, (cfg.vanilla && cfg.vanilla.exe) || 'TerrariaServer.exe')))
    add('vdir', '原版服务端（可选）', 'warn', `目录里没有 TerrariaServer.exe：${vDir}`, '重选目录，或把这一项留空');
  else add('vdir', '原版服务端（可选）', 'ok', vDir, '');

  /* 4. 世界存档 */
  const worldsDir = (cfg.paths && cfg.paths.worlds) || '';
  const wN = worldsDir ? countExt(worldsDir, '.wld') : -1;
  if (!worldsDir) add('worlds', '世界存档', 'fail', '还没配世界目录', '设置里点「选择」，指向服务端的 Worlds 文件夹');
  else if (wN < 0) add('worlds', '世界存档', 'fail', `目录读不到：${worldsDir}`, '确认路径存在；盘符变了要重新选');
  else if (wN === 0) add('worlds', '世界存档', 'warn', '目录里还没有 .wld 存档', '开服时选「新建世界」，或在服务器菜单里生成一个');
  else add('worlds', '世界存档', 'ok', `${wN} 个世界存档`, '');

  /* 5. 端口 */
  const pPanel = Number(cfg.panelPort || 8787);
  const pServer = Number((cfg.tshock && cfg.tshock.serverPort) || 7777);
  const pRest = Number((cfg.tshock && cfg.tshock.restPort) || 7878);
  const pVanilla = Number((cfg.vanilla && cfg.vanilla.port) || 7778);
  const busyPanel = await portFree(pPanel);
  add('port-panel', '面板端口 ' + pPanel, busyPanel ? 'ok' : 'warn', busyPanel ? '正在监听（就是你现在打开的这个页面）' : '没监听，面板可能没起来', '');
  const busyServer = await portFree(pServer);
  add('port-server', '玩家进服端口 ' + pServer, busyServer ? 'warn' : 'ok', busyServer ? '已被占用：要么服务器正在跑，要么别的程序占着' : '空闲，可以开服', busyServer ? '先点「停止服务器」，再开；还占着就重启电脑' : '');
  const busyRest = await portFree(pRest);
  add('port-rest', '面板读取端口 ' + pRest, busyRest ? 'ok' : 'warn', busyRest ? 'TShock 的 REST 在响应' : '没响应（服务器没开时正常）', '');
  const busyVanilla = await portFree(pVanilla);
  add('port-vanilla', '原版进服端口 ' + pVanilla, busyVanilla ? 'warn' : 'ok', busyVanilla ? '已被占用' : '空闲', busyVanilla ? '关掉占用的程序或改端口' : '');

  /* 6. 磁盘 */
  const free = diskFree(root);
  if (free === null) add('disk', '磁盘空间', 'skip', '这台系统读不到剩余空间', '');
  else if (free < 2 * 1024 * 1024 * 1024) add('disk', '磁盘空间', 'warn', `只剩 ${fmtSize(free)}`, '备份和世界存档都写在本机，至少留 2 GB');
  else add('disk', '磁盘空间', 'ok', `剩 ${fmtSize(free)}`, '');

  /* 7. 日志 */
  const logP = path.join(root, 'data', 'panel.log');
  let logSize = 0;
  try {
    logSize = fs.statSync(logP).size;
  } catch {
    logSize = 0;
  }
  add('log', '运行日志', logSize > 8 * 1024 * 1024 ? 'warn' : 'ok', `${fmtSize(logSize)}（data/panel.log）`, logSize > 8 * 1024 * 1024 ? '日志偏大，导出诊断包后可以删掉' : '');

  /* 9. 安全边界 */
  const host = String(cfg.panelHost || '127.0.0.1');
  if (host === '127.0.0.1' || host === 'localhost') add('bind', '面板监听范围', 'ok', '只监听本机，外面进不来', '');
  else add('bind', '面板监听范围', 'warn', `监听在 ${host}，同网段的人都能打开面板`, '确认密码够强；只想自己用就把 panelHost 改回 127.0.0.1');
  const pw = String(cfg.panelPassword || '');
  add('pw', '面板密码强度', pw.length >= 10 ? 'ok' : 'warn', pw.length >= 10 ? `长度 ${pw.length}，可以` : `长度 ${pw.length}，偏短`, pw.length >= 10 ? '' : '设置里改成 10 位以上，别用生日和手机号');

  const okN = items.filter((x) => x.status === 'ok').length;
  const warnN = items.filter((x) => x.status === 'warn').length;
  const failN = items.filter((x) => x.status === 'fail').length;
  return {
    items,
    summary: {
      ok: okN,
      warn: warnN,
      fail: failN,
      skip: items.filter((x) => x.status === 'skip').length,
      headline: failN ? `有 ${failN} 项必须先修` : warnN ? `能跑，但有 ${warnN} 项建议处理` : '全部正常',
      at: Date.now(),
      platform: `${process.platform} ${process.arch}`,
      node: process.version,
      version: ctx.version || '',
    },
  };
}

/** 诊断包：日志 + 脱敏配置 + 环境信息 + 检查结果，打成一个 zip */
function buildBundle(ctx, report) {
  const root = ctx.root || process.cwd();
  const entries = [];
  const push = (name, text) => entries.push({ name, data: Buffer.from(String(text), 'utf8') });

  push('环境信息.txt', [
    `面板版本：${ctx.version || '?'}`,
    `系统：${os.type()} ${os.release()}（${process.platform} ${process.arch}）`,
    `Node：${process.version}`,
    `内存：${fmtSize(os.totalmem())}（空闲 ${fmtSize(os.freemem())}）`,
    `面板目录：${root}`,
    `导出时间：${new Date().toISOString()}`,
  ].join('\n'));

  push('诊断结果.json', JSON.stringify(report, null, 2));
  push('配置（已脱敏）.json', JSON.stringify(redact(ctx.config || {}), null, 2));

  try {
    const log = fs.readFileSync(path.join(root, 'data', 'panel.log'), 'utf8');
    push('panel.log', scrubText(log.slice(-400 * 1024)));
  } catch {
    push('panel.log', '（没有日志）');
  }
  try {
    const audit = fs.readFileSync(path.join(root, 'data', 'audit.log'), 'utf8');
    const lines = audit.trim().split('\n').slice(-500).map((line) => {
      try {
        return JSON.stringify(redact(JSON.parse(line)));
      } catch {
        return scrubText(line);
      }
    });
    push('审计日志（已脱敏）.log', lines.join('\n'));
  } catch {
    push('审计日志（已脱敏）.log', '（没有审计日志）');
  }

  return buildZip(entries);
}

module.exports = { run, buildBundle, redact, scrubText, fmtSize };
