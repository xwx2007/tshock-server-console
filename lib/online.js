'use strict';

/**
 * 联机体检 —— 回答三个问题，而且只回答人话：
 *   1. 我这台机器，朋友能不能连进来？（端口在听吗、防火墙放行了吗）
 *   2. 我这台是云服务器吗？是的话，云控制台的安全组还得放行一次。
 *   3. 我该填给朋友的是哪个地址？
 *
 * 绝不真的去 connect 端口：泰拉瑞亚服务端被半开连接喂过一次就废了（见 lib/netlan.js）。
 * 防火墙只认我们自己建的规则名（Terraria Server Console <端口>），别家规则不去猜。
 */

const os = require('os');
const fs = require('fs');
const https = require('https');
const http = require('http');
const { execFile, execFileSync } = require('child_process');

const RULE_PREFIX = 'TerrariaServerConsole';

/** 规则名不带空格：netsh 参数和 UAC 提权时都省得跟引号打架 */
function ruleName(port) {
  return RULE_PREFIX + '-' + port;
}

function isWin() {
  return process.platform === 'win32';
}

/**
 * 受限防火墙助手：面板不用 root 跑，只给它一条路改 ufw。
 * 助手脚本（scripts/tshock-panel-fw）装到 /usr/local/sbin 并配免密 sudo 后，
 * 非 root 的面板经 `sudo -n <助手> allow <端口>` 放行，助手内部只认固定子命令。
 * 路径可用环境变量 TSHOCK_PANEL_FW_HELPER 覆盖；没装助手就保持原来的手动命令提示。
 */
const FW_HELPER = process.env.TSHOCK_PANEL_FW_HELPER || '/usr/local/sbin/tshock-panel-fw';

function fwHelper() {
  if (isWin()) return '';
  try {
    fs.accessSync(FW_HELPER, fs.constants.X_OK);
    return FW_HELPER;
  } catch {
    return '';
  }
}

function isRoot() {
  return typeof process.getuid === 'function' && process.getuid() === 0;
}

function run(file, args, timeout) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: timeout || 8000 }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err && typeof err.code === 'number' ? err.code : err ? 1 : 0,
        out: String(stdout || ''),
        err: String(stderr || (err && err.message) || '')
      });
    });
  });
}

/** 当前进程是不是管理员 / root：决定能不能替用户改防火墙 */
async function isAdmin() {
  if (!isWin()) return isRoot();
  const r = await run('net', ['session'], 3000);
  return r.ok;
}

/** Windows：查我们建过的那条入站规则在不在、放不放行 */
async function winRuleState(port) {
  const r = await run('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=' + ruleName(port)], 6000);
  if (!r.ok) return { exists: false, allowed: null };
  const text = r.out;
  const exists = /规则名|Rule Name/i.test(text);
  const blocked = /操作\s*[:：]\s*阻止|Action\s*:\s*Block/i.test(text);
  return { exists, allowed: exists ? !blocked : null };
}

/** Linux：ufw / firewalld / iptables 有没有放行 */
async function linuxRuleState(port) {
  // 非 root 时 ufw status 读不到规则，优先经受限助手读，失败再回退原逻辑
  const helper = isRoot() ? '' : fwHelper();
  if (helper) {
    const via = await run('sudo', ['-n', helper, 'status'], 4000);
    if (via.ok) {
      const line = via.out.split(/\r?\n/).find((l) => new RegExp('(^|\\s)' + port + '(\\s|/|$)').test(l));
      return { manager: 'ufw', exists: !!line, allowed: line ? /allow/i.test(line) : false };
    }
  }
  const ufw = await run('ufw', ['status'], 4000);
  if (ufw.ok) {
    const line = ufw.out.split(/\r?\n/).find((l) => new RegExp('(^|\\s)' + port + '(\\s|/|$)').test(l));
    return { manager: 'ufw', exists: !!line, allowed: line ? /ALLOW/i.test(line) : false };
  }
  const fwd = await run('firewall-cmd', ['--list-ports'], 4000);
  if (fwd.ok) {
    const allowed = new RegExp('(^|[\\s,])' + port + '/tcp').test(fwd.out);
    return { manager: 'firewalld', exists: allowed, allowed };
  }
  const ipt = await run('iptables', ['-S', 'INPUT'], 4000);
  if (ipt.ok) {
    const allowed = new RegExp('-p tcp[^\\n]*--dport ' + port + '\\b[^\\n]*-j ACCEPT').test(ipt.out);
    return { manager: 'iptables', exists: allowed, allowed };
  }
  return { manager: '', exists: false, allowed: null };
}

async function firewallState(port) {
  if (isWin()) {
    const st = await winRuleState(port);
    return { manager: 'windows', name: ruleName(port), ...st };
  }
  const st = await linuxRuleState(port);
  return { manager: st.manager, name: ruleName(port), ...st };
}

/** 端口有没有在监听（只读 netstat / ss，绝不 connect） */
function portOpen(port) {
  const p = Number(port);
  if (!p) return Promise.resolve(false);
  try {
    let out = '';
    if (isWin()) {
      out = execFileSync('netstat', ['-ano', '-p', 'TCP'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 4000,
        maxBuffer: 8 * 1024 * 1024
      });
      return Promise.resolve(
        out.split(/\r?\n/).some((line) => /LISTENING/i.test(line) && new RegExp(':' + p + '\\s').test(line))
      );
    }
    out = execFileSync('ss', ['-ltn'], { encoding: 'utf8', timeout: 4000 });
    return Promise.resolve(new RegExp(':' + p + '\\s').test(out));
  } catch {
    return Promise.resolve(false);
  }
}

/* ---------------- 公网 IP ---------------- */

let ipCache = { ip: '', at: 0 };

function httpsText(url, timeout) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    try {
      const req = https.get(url, { timeout: timeout || 3500 }, (res) => {
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          buf += c;
          if (buf.length > 4096) req.destroy();
        });
        res.on('end', () => finish(buf));
      });
      req.on('timeout', () => {
        req.destroy();
        finish('');
      });
      req.on('error', () => finish(''));
    } catch {
      finish('');
    }
  });
}

function httpText(url, timeout) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    try {
      const req = http.get(url, { timeout: timeout || 1200 }, (res) => {
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          buf += c;
          if (buf.length > 2048) req.destroy();
        });
        res.on('end', () => finish(buf));
      });
      req.on('timeout', () => {
        req.destroy();
        finish('');
      });
      req.on('error', () => finish(''));
    } catch {
      finish('');
    }
  });
}

async function publicIp(force) {
  if (!force && ipCache.ip && Date.now() - ipCache.at < 5 * 60 * 1000) return ipCache.ip;
  const sources = ['https://api.ipify.org', 'https://ipv4.icanhazip.com', 'https://myip.ipip.net'];
  let ip = '';
  for (const s of sources) {
    const raw = String((await httpsText(s, 3500)) || '').trim();
    const m = raw.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
    if (m) {
      ip = m[1];
      break;
    }
  }
  ipCache = { ip, at: Date.now() };
  return ip;
}

/* ---------------- 这是不是云服务器 ---------------- */

const CLOUDS = [
  {
    id: 'aliyun',
    name: '阿里云 ECS',
    probe: 'http://100.100.100.200/latest/meta-data/instance-id',
    where: 'ECS 控制台 → 实例 → 安全组 → 配置规则 → 入方向，添加 TCP',
    doc: '阿里云安全组'
  },
  {
    id: 'tencent',
    name: '腾讯云 CVM',
    probe: 'http://metadata.tencentyun.com/latest/meta-data/instance-id',
    where: '云服务器控制台 → 实例 → 安全组 → 入站规则，添加 TCP',
    doc: '腾讯云安全组'
  },
  {
    id: 'aws',
    name: 'AWS EC2',
    probe: 'http://169.254.169.254/latest/meta-data/instance-id',
    where: 'EC2 控制台 → 安全组 → 入站规则，添加 TCP',
    doc: 'AWS 安全组'
  }
];

let cloudCache = null;

async function detectCloud() {
  if (cloudCache !== null) return cloudCache;
  for (const c of CLOUDS) {
    const body = String((await httpText(c.probe, 900)) || '').trim();
    if (body && body.length < 200 && !/^\s*$/.test(body)) {
      cloudCache = { id: c.id, name: c.name, where: c.where, probe: c.probe };
      return cloudCache;
    }
  }
  cloudCache = { id: '', name: '', where: '', probe: '' };
  return cloudCache;
}

/* ---------------- 放行端口 ---------------- */

function manualCommands(ports) {
  const list = ports.filter(Boolean);
  if (!list.length) return [];
  if (isWin()) {
    return list.map(
      (p) =>
        `netsh advfirewall firewall add rule name=${ruleName(p)} dir=in action=allow protocol=TCP localport=${p}`
    );
  }
  const linux = list.map((p) => 'sudo ufw allow ' + p + '/tcp');
  return linux;
}

/**
 * 放行端口。
 * 返回 { ok, admin, pending, done:[{port, ok, note}], manual:[命令], note }
 * 普通权限下的 Windows 会尝试弹一次 UAC（Start-Process -Verb RunAs），
 * 用户在弹窗里点「是」才真正生效，所以这时候只能报 pending，让他点完回来刷新。
 */
async function openPorts(ports) {
  const list = [...new Set(ports.map(Number).filter((p) => p > 0 && p < 65536))];
  if (!list.length) return { ok: false, admin: false, pending: false, done: [], manual: [], note: '没给端口号' };

  const admin = await isAdmin();

  if (isWin()) {
    if (admin) {
      const done = [];
      for (const p of list) {
        const r = await run(
          'netsh',
          ['advfirewall', 'firewall', 'add', 'rule', 'name=' + ruleName(p), 'dir=in', 'action=allow', 'protocol=TCP', 'localport=' + String(p)],
          8000
        );
        done.push({ port: p, ok: r.ok, note: r.ok ? '已放行' : (r.err || r.out || 'netsh 失败').trim().slice(0, 200) });
      }
      const allOk = done.every((d) => d.ok);
      return {
        ok: allOk,
        admin,
        pending: false,
        done,
        manual: allOk ? [] : manualCommands(list),
        note: allOk ? '防火墙已放行 ' + list.join(' / ') : '有端口没放行成功，可以复制下面的命令手动跑'
      };
    }
    // 不是管理员：弹一次 UAC，让用户在弹窗里点「是」
    const inner = list
      .map((p) => `netsh advfirewall firewall add rule name=${ruleName(p)} dir=in action=allow protocol=TCP localport=${p}`)
      .join(' & ');
    // 走 cmd /c 串联多个 netsh；规则名没有空格，不需要引号，也就不会被 cmd 剥掉
    const psArg = `Start-Process -Verb RunAs -WindowStyle Hidden -FilePath cmd.exe -ArgumentList '/c ${inner}'`;
    const r = await run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psArg], 15000);
    const pending = r.ok;
    return {
      ok: false,
      admin,
      pending,
      done: [],
      manual: manualCommands(list),
      note: pending
        ? '已经弹出系统授权窗口：点「是」，等它闪一下消失，再点「重新检查」就好了'
        : '没弹出授权窗口（可能被安全软件拦了），复制下面的命令，用管理员身份运行一次'
    };
  }

  // Linux
  if (!admin) {
    // 面板不用 root：装了受限助手就经它放行，没装才退回手动命令
    const helper = fwHelper();
    if (helper) {
      const done = [];
      for (const p of list) {
        const r = await run('sudo', ['-n', helper, 'allow', String(p)], 8000);
        done.push({ port: p, ok: r.ok, note: r.ok ? '已放行' : (r.err || r.out || '助手放行失败').trim().slice(0, 200) });
      }
      const allOk = done.every((d) => d.ok);
      return {
        ok: allOk,
        admin,
        pending: false,
        done,
        manual: allOk ? [] : manualCommands(list),
        note: allOk ? 'ufw 已更新（经受限助手）' : '有端口没放行成功，可以复制下面的命令手动跑'
      };
    }
    return {
      ok: false,
      admin,
      pending: false,
      done: [],
      manual: manualCommands(list),
      note:
        '当前不是 root，放行端口要 root 权限：复制下面的命令到终端里跑一次；' +
        '也可以把 scripts/tshock-panel-fw 装到 ' + FW_HELPER + ' 并给它免密 sudo，面板不用 root 也能自动放行'
    };
  }
  const ufw = await run('ufw', ['--version'], 3000);
  if (ufw.ok) {
    const done = [];
    for (const p of list) {
      const r = await run('ufw', ['allow', p + '/tcp'], 8000);
      done.push({ port: p, ok: r.ok, note: r.ok ? '已放行' : (r.err || '').slice(0, 200) });
    }
    return { ok: done.every((d) => d.ok), admin, pending: false, done, manual: [], note: 'ufw 已更新' };
  }
  const fwd = await run('firewall-cmd', ['--state'], 3000);
  if (fwd.ok) {
    const args = ['--permanent'].concat(...list.map((p) => ['--add-port=' + p + '/tcp']));
    const r = await run('firewall-cmd', args, 8000);
    if (r.ok) await run('firewall-cmd', ['--reload'], 8000);
    return {
      ok: r.ok,
      admin,
      pending: false,
      done: list.map((p) => ({ port: p, ok: r.ok, note: r.ok ? '已放行' : (r.err || '').slice(0, 200) })),
      manual: [],
      note: r.ok ? 'firewalld 已更新' : 'firewalld 添加失败'
    };
  }
  return {
    ok: false,
    admin,
    pending: false,
    done: [],
    manual: manualCommands(list),
    note: '没找到 ufw / firewalld，可能用的是云厂商面板或 iptables，命令在下面'
  };
}

/* ---------------- 总检查 ---------------- */

/**
 * 体检。ports 传 [{kind, port, label}]，kind: panel / game / rest
 * 返回每一项：在不在听、防火墙放没放行、以及一句「该怎么办」
 */
async function check(targets, opts = {}) {
  const admin = await isAdmin();
  const [cloud, ip] = await Promise.all([detectCloud(), opts.withIp === false ? Promise.resolve('') : publicIp(false)]);

  const ports = [];
  for (const t of targets || []) {
    const port = Number(t.port);
    if (!port) continue;
    const [listening, fw] = await Promise.all([portOpen(port), firewallState(port)]);
    ports.push({
      kind: t.kind || 'game',
      label: t.label || '',
      port,
      listening,
      firewall: fw
    });
  }

  const gamePorts = ports.filter((p) => p.kind === 'game');
  const panelPorts = ports.filter((p) => p.kind === 'panel');
  // 朋友真正要连的是游戏端口和面板端口；REST 只给面板自己用，不用对外
  const panelLocalOnly = !!opts.panelLocalOnly;
  const publicPorts = ports.filter((p) => p.kind !== 'rest' && !(panelLocalOnly && p.kind === 'panel')).map((p) => p.port);
  const all = publicPorts.length ? publicPorts : ports.map((p) => p.port);

  // 人类能读懂的待办
  const todo = [];
  for (const p of ports) {
    if (p.kind === 'rest') continue;
    if (panelLocalOnly && p.kind === 'panel') continue; // 面板只听本机、走 443 域名打开，故意不放行，不是问题
    const fw = p.firewall || {};
    const name = p.kind === 'panel' ? '面板（管服务器的网页）' : p.kind === 'rest' ? 'REST 接口' : '游戏';
    if (isWin() && fw.allowed === null) {
      todo.push({
        level: 'warn',
        text: `${name}端口 ${p.port} 还没有放行规则，外面的朋友会被系统防火墙拦下`,
        action: 'open',
        ports: [p.port]
      });
    } else if (fw.allowed === false) {
      todo.push({
        level: 'warn',
        text: `${name}端口 ${p.port} 的防火墙规则是「阻止」，朋友连不进来`,
        action: 'open',
        ports: [p.port]
      });
    }
  }
  for (const p of gamePorts) {
    if (!p.listening) {
      todo.push({
        level: 'info',
        text: `游戏端口 ${p.port} 没在听，先开启这个世界`,
        action: '',
        ports: []
      });
    }
  }
  if (cloud.id) {
    todo.push({
      level: 'info',
      text: `云服务器还要在云控制台安全组放行 ${all.join('、')}`,
      action: 'cloud',
      ports: all
    });
  } else if (ip && todo.some((t) => t.action === 'open')) {
    todo.push({
      level: 'info',
      text: `家用宽带还要在路由器映射端口 ${all.join('、')}`,
      action: '',
      ports: []
    });
  }
  if (!todo.some((t) => t.level === 'warn')) {
    todo.unshift({ level: 'ok', text: '端口正常，能联机', action: '', ports: [] });
  }

  return {
    platform: process.platform,
    admin,
    hostname: os.hostname(),
    panelPort: panelPorts[0] ? panelPorts[0].port : 0,
    ports,
    publicIp: ip,
    cloud,
    todo,
    manual: manualCommands(all)
  };
}

module.exports = { check, openPorts, firewallState, portOpen, publicIp, detectCloud, isAdmin, manualCommands, fwHelper };
