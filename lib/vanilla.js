'use strict';

/**
 * 原版 TerrariaServer（1.4.6+）进程管理。
 *
 * 为什么单独写一份：TShock 那套（lib/proc.js）绑死了 TShock.Server.exe 的菜单应答逻辑，
 * 而原版服务端靠 -config 免交互启动，控制方式是「往 stdin 写命令、从 stdout 读文本」，
 * 完全是另一种交互模型。混在一起会互相污染，所以分开。
 *
 * 注意：这里绝不主动 net.connect 去探测游戏端口 —— 泰拉瑞亚服务端的 accept 循环
 * 会被半开连接卡死（TShock 那边已经踩过一次）。端口判断一律走 netstat 只读解析。
 */

const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const MAX_LINES = 3000;

const WINPTY_CANDIDATES = [
  // 优先用随包自带的那份：干净 Windows 上没有 Git，也就没有 winpty，
  // 退化成管道模式后服务端根本不读 stdin，建世界和发命令全会失效。
  path.join(__dirname, '..', 'bin', 'winpty', 'winpty.exe'),
  'C:\\Program Files\\Git\\usr\\bin\\winpty.exe',
  'C:\\Program Files\\Git\\mingw64\\bin\\winpty.exe',
  'C:\\Program Files (x86)\\Git\\usr\\bin\\winpty.exe',
];

/**
 * 为什么非得套 winpty：TerrariaServer.exe 在「stdin 是管道」时不读输入
 * （实测往里写 players / save 完全没反应，世界文件也不更新）。套一层伪终端后
 * Console.ReadLine 才正常，和 TShock 那套一个道理。
 */
function findWinpty() {
  if (process.platform !== 'win32') return '';
  const env = process.env.WINPTY_PATH;
  if (env && fs.existsSync(env)) return env;
  for (const p of WINPTY_CANDIDATES) if (fs.existsSync(p)) return p;
  return '';
}

/** 剥掉伪终端吐出来的 ANSI 控制序列，不然日志里全是乱码 */
function clean(s) {
  return String(s)
    .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
    .replace(/\x1b\][^\x07]*\x07/g, '')
    .replace(/\x1b[()][A-Za-z0-9]/g, '')
    .replace(/\x1b[=>]/g, '');
}

const state = {
  child: null,
  dir: '',
  configFile: 'serverconfig.txt',
  startedAt: 0,
  lines: [],
  seq: 0,
  buf: '',
  players: new Map(),
  exit: null,
  terminal: 'pipe',
  lastPct: -1,
};

function alive() {
  return !!(state.child && state.child.exitCode === null && !state.child.killed);
}

let lineHook = null;
let buildHook = null;

/** 建世界跑完通知面板（成功时顺手把 serverconfig 指过去） */
function onBuildDone(fn) {
  buildHook = typeof fn === 'function' ? fn : null;
}

/** 建世界用的临时进程（和正式服务端分开，好判断「在跑」和「在建」） */
const builder = { child: null, name: '', startedAt: 0, done: null };

function buildingWorld() {
  return !!(builder.child && builder.child.exitCode === null && !builder.child.killed);
}

function listWorlds(dir) {
  try {
    return fs
      .readdirSync(path.join(dir, 'Worlds'))
      .filter((f) => /\.wld$/i.test(f))
      .map((f) => {
        const st = fs.statSync(path.join(dir, 'Worlds', f));
        return { file: f, name: f.replace(/\.wld$/i, ''), size: st.size, mtime: st.mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}

/** 面板侧观察每一行输出（准入判断要用），抛错不影响服务器 */
function onLine(fn) {
  lineHook = typeof fn === 'function' ? fn : null;
}

function addLine(text, stream) {
  // 建世界时每 0.1% 刷一行进度（「96.0% - 正在生长洞穴沉积物 - 4.7」），
  // 3000 行缓冲几秒就被冲满，把「正在创建世界 - 种子：… 」这类关键行挤没了。
  // 这里按整数百分比折叠：同一个百分比只留第一行，其余直接丢。
  const pct = /^\s*(\d{1,3})(?:\.\d+)?%/.exec(text);
  if (pct) {
    const bucket = Number(pct[1]);
    if (bucket === state.lastPct) return;
    state.lastPct = bucket;
  } else {
    state.lastPct = -1;
  }

  const line = { n: ++state.seq, t: Date.now(), s: stream || 'out', m: text };
  state.lines.push(line);

  // 从输出里猜玩家进出（中英文都认）
  const m1 = text.match(/^(.{1,40}?)\s*(?:已加入|has joined)/);
  const m2 = text.match(/^(.{1,40}?)\s*(?:已离开|has left|left the server)/i);
  if (m1) state.players.set(m1[1].trim(), { since: Date.now() });
  if (m2) state.players.delete(m2[1].trim());

  if (state.lines.length > MAX_LINES) state.lines.splice(0, state.lines.length - MAX_LINES);

  if (lineHook) {
    try {
      lineHook(line);
    } catch {
      /* 钩子自己出错不能连累服务器 */
    }
  }
}

/** 面板自己往日志里塞一行（比如"已拦下 XXX"），显示成 cmd 样式 */
function note(text) {
  if (!text) return;
  addLine(String(text), 'panel');
}

function pushText(stream, chunk) {
  state.buf += clean(chunk);
  const parts = state.buf.split(/\r\n|\r|\n/);
  state.buf = parts.pop() || '';
  for (const p of parts) {
    const t = p.replace(/\s+$/, '');
    if (!t.trim()) continue;
    addLine(t, stream);
  }
}

function start(opts) {
  const o = opts || {};
  const dir = String(o.dir || '').trim();
  if (!dir) throw new Error('没给服务器目录');
  if (alive()) throw new Error('原版服已经在跑了，别重复开');
  // Windows 官方包是 TerrariaServer.exe；Linux 官方服务端是 TerrariaServer.bin.x86_64
  const exe = String(o.exe || (process.platform === 'win32' ? 'TerrariaServer.exe' : 'TerrariaServer.bin.x86_64'));
  const configFile = String(o.configFile || 'serverconfig.txt');

  state.lines = [];
  state.seq = 0;
  state.buf = '';
  state.players.clear();
  state.exit = null;
  state.dir = dir;
  state.configFile = configFile;
  state.startedAt = Date.now();

  const winpty = findWinpty();
  const useWinpty = !!winpty;
  const cmd = useWinpty ? winpty : exe;
  const args = useWinpty ? ['-Xallow-non-tty', exe, '-config', configFile] : ['-config', configFile];

  // winpty 只会去 PATH 里找 exe（不认 cwd 相对路径），所以把服务器目录塞进 PATH 头部
  const env = { ...process.env };
  env.PATH = [dir, env.PATH || ''].filter(Boolean).join(path.delimiter);
  env.TERM = 'xterm';

  const child = spawn(cmd, args, {
    cwd: dir,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  state.child = child;
  state.terminal = useWinpty ? 'winpty' : 'pipe';
  child.stdout.on('data', (d) => pushText('out', d.toString('utf8')));
  child.stderr.on('data', (d) => pushText('err', d.toString('utf8')));
  child.stdin.on('error', () => {});
  child.on('error', (err) => addLine('[面板] 启动失败：' + err.message, 'err'));
  child.on('exit', (code, signal) => {
    addLine('[面板] 原版服进程已退出（code=' + code + (signal ? '，signal=' + signal : '') + '）', 'panel');
    state.exit = { code, signal: signal || '', at: Date.now() };
  });

  return { pid: child.pid, dir, configFile, terminal: state.terminal };
}

function send(line) {
  if (!alive()) throw new Error('原版服没在跑');
  const s = String(line == null ? '' : line);
  state.child.stdin.write(s + '\r\n');
  addLine('> ' + s, 'panel');
  return true;
}

async function stop(force) {  if (!alive()) return { ok: true, note: '本来就没在跑' };
  const pid = state.child.pid;
  if (!force) {
    try {
      state.child.stdin.write('exit\r\n');
    } catch {
      /* ignore */
    }
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 300));
      if (!alive()) return { ok: true, via: 'exit', pid, note: '已正常关闭（世界已存档）' };
    }
  }
  await new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
    } else {
      execFile('kill', ['-TERM', String(pid)], () => resolve());
    }
  });
  return { ok: true, via: 'kill', pid, note: '它没自己退，已强制结束（可能没来得及存档，下次注意用 exit）' };
}

/**
 * 原版服建世界。
 *
 * 踩过的坑：光给 `-autocreate 1` 它不认，照样弹「选择世界：1 Terraria / n 新建世界」菜单停在那儿；
 * 必须同时给 `-world Worlds\名字.wld`（文件不存在）+ `-autocreate <1|2|3>`，
 * 它才走「Creating world - Seed: …」这条路。难度和种子只认配置文件里的
 * `difficulty=` / `seed=`（命令行 `-difficulty` / `-evil` 实测被忽略，邪恶永远是随机），
 * 所以这里临时写一份 config 扔给它，跑完就删。
 *
 * 为什么不喂菜单：原版服在管道模式下不读 stdin，只有这种「不用答菜单」的非交互路径才稳。
 */
function createWorld(o) {
  const opt = o || {};
  const dir = String(opt.dir || '').trim();
  if (!dir) throw new Error('没给服务器目录');
  if (!fs.existsSync(dir)) throw new Error('服务器目录不存在：' + dir);
  if (alive()) throw new Error('原版服正在跑，先点「停止」再建世界（不然抢同一个端口）');
  if (buildingWorld()) throw new Error('已经在建世界了，看下面输出等它跑完');
  const exe = String(opt.exe || (process.platform === 'win32' ? 'TerrariaServer.exe' : 'TerrariaServer.bin.x86_64'));
  if (!fs.existsSync(path.join(dir, exe))) throw new Error('目录里没有 ' + exe);
  const name = String(opt.name || '').trim().replace(/[\\/:*?"<>|]/g, '');
  if (!name) throw new Error('世界名不能为空（也别带 \\ / : * ? " < > |）');
  const size = ['1', '2', '3'].includes(String(opt.size)) ? String(opt.size) : '1';
  const difficulty = ['0', '1', '2', '3'].includes(String(opt.difficulty)) ? String(opt.difficulty) : '0';
  const seed = String(opt.seed || '').trim();
  const port = String(Number(opt.port) || 7799);
  const worldsDir = path.join(dir, 'Worlds');
  fs.mkdirSync(worldsDir, { recursive: true });
  const target = path.join(worldsDir, name + '.wld');
  if (fs.existsSync(target)) throw new Error('Worlds 里已经有 ' + name + '.wld 了，换个名字');

  const confName = '.panel-build-' + Date.now() + '.txt';
  const confPath = path.join(dir, confName);
  const conf = [
    'worldpath=Worlds',
    'world=' + (process.platform === 'win32' ? 'Worlds\\' : 'Worlds/') + name + '.wld',
    'worldname=' + name,
    'autocreate=' + size,
    'difficulty=' + difficulty,
    seed ? 'seed=' + seed : '',
    'maxplayers=2',
    'port=' + port,
    'language=zh-Hans',
    'upnp=0',
    'secure=0',
    'priority=1',
    'npcstream=60',
  ].filter(Boolean);
  fs.writeFileSync(confPath, conf.join('\n') + '\n', 'utf8');
  const args = ['-savedirectory', '.', '-config', confName];

  const sizeCn = { 1: '小', 2: '中', 3: '大' }[size];
  const diffCn = { 0: '普通', 1: '专家', 2: '大师', 3: '旅途' }[difficulty];
  note(
    '[面板] 开始建世界「' + name + '」（' + sizeCn + '世界 · ' + diffCn + (seed ? ' · 种子 ' + seed : ' · 种子随机') + '），建完会自动把 serverconfig 指过去'
  );

  const child = spawn(path.join(dir, exe), args, {
    cwd: dir,
    env: { ...process.env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: process.platform === 'win32',
  });
  builder.child = child;
  builder.name = name;
  builder.startedAt = Date.now();
  builder.done = null;

  const dropConf = () => {
    try {
      fs.unlinkSync(confPath);
    } catch {
      /* 删不掉就算了，下次建世界会用新名字 */
    }
  };

  let finished = false;
  const finish = (ok, msg) => {
    if (finished) return;
    finished = true;
    builder.done = { ok, msg, at: Date.now(), name };
    note('[面板] ' + msg);
    if (buildHook) {
      try {
        buildHook({ ok, msg, name });
      } catch {
        /* 钩子自己出错不能连累建世界 */
      }
    }
    try {
      if (process.platform === 'win32') {
        execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
      } else {
        execFile('kill', ['-TERM', String(child.pid)], () => {});
      }
    } catch {
      /* 已经自己退了 */
    }
    setTimeout(dropConf, 1500);
  };

  const onData = (stream) => (d) => {
    pushText(stream, d.toString('utf8'));
    if (/Listening on port|正在侦听端口|侦听端口/i.test(d.toString('utf8'))) {
      setTimeout(() => {
        if (fs.existsSync(target)) finish(true, '世界已建好：Worlds\\' + name + '.wld');
        else finish(false, '服务端说在侦听了，但 Worlds 里没有 ' + name + '.wld');
      }, 1500);
    }
  };
  child.stdout.on('data', onData('out'));
  child.stderr.on('data', onData('err'));
  child.on('error', (err) => finish(false, '建世界进程起不来：' + err.message));
  child.on('exit', (code) => {
    if (finished) return;
    // 有些版本生成完就自己退了，只要文件在就算成
    if (fs.existsSync(target)) finish(true, '世界已建好：Worlds\\' + name + '.wld');
    else finish(false, '建世界进程退出了（code=' + code + '），Worlds 里没出现 ' + name + '.wld，看上面的输出找原因');
  });
  const guard = setTimeout(() => {
    if (!finished) finish(false, '建世界超过 8 分钟还没动静，已结束（看输出卡在哪一步）');
  }, 8 * 60 * 1000);
  if (guard.unref) guard.unref();

  return { pid: child.pid, name, size, difficulty, seed, port, target, config: confName };
}

function log(since) {  const from = Number(since || 0);
  return { lines: state.lines.filter((l) => l.n > from), total: state.lines.length, seq: state.seq };
}

function status(req) {
  const o = req || {};
  return {
    running: alive(),
    pid: alive() ? state.child.pid : 0,
    dir: state.dir,
    configFile: state.configFile,
    startedAt: state.startedAt,
    uptime: alive() ? Date.now() - state.startedAt : 0,
    exit: state.exit,
    terminal: state.terminal,
    winpty: !!findWinpty(),
    players: Array.from(state.players.entries()).map(([name, v]) => ({ name, since: v.since })),
    port: Number(o.port || 7778),
    building: buildingWorld(),
    buildName: buildingWorld() ? builder.name : '',
    buildStartedAt: buildingWorld() ? builder.startedAt : 0,
    buildDone: builder.done,
  };
}

module.exports = { start, stop, send, log, status, alive, onLine, note, createWorld, buildingWorld, listWorlds, onBuildDone };
