'use strict';
/**
 * 真服务器进程管理（本机 TShock.Server.exe）
 *
 * 这里踩过的坑，别再踩：
 * 1) TShock 6 的世界选择菜单只认真实控制台的键盘输入，直接 pipe 喂 stdin 它当没看见
 *    （所以 -autocreate 参数、echo n | server 这些老办法全废）。
 * 2) 解法是 winpty（Git for Windows 自带）：它给子进程开一个隐藏控制台，
 *    再把我们写的 stdin 转成真正的键盘事件，菜单就认了。实测一路走完
 *    选择世界 → 大小 → 难度 → 邪恶 → 名字 → 种子。
 * 3) winpty 是 msys 程序，按 PATH 找程序，所以要把服务器目录塞进 PATH，
 *    命令行只用 ASCII，中文路径留在 cwd 里传。
 */

const { spawn, execFile, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const net = require('net');

const IS_WIN = process.platform === 'win32';

// Windows 上 TShock 发布包给的是 TShock.Server.exe；Linux 发布包给的是一个叫 TShock.Server
// 的可执行文件（framework-dependent apphost，系统里要有 .NET 9）；少数包只有 TShock.Server.dll，
// 那就用 dotnet 跑。面板这边只换「怎么起」，菜单应答那套逻辑两边共用。
const WIN_EXE = 'TShock.Server.exe';
const LINUX_EXE = 'TShock.Server';
const LINUX_DLL = 'TShock.Server.dll';
const EXE_NAME = IS_WIN ? WIN_EXE : LINUX_EXE;
const MAX_LINES = 3000;

/** 服务端目录里到底该跑哪个文件（Linux 上 apphost 优先，退而求其次用 dll） */
function serverEntry(dir) {
  if (IS_WIN) return { file: WIN_EXE, viaDotnet: false };
  if (dir && fs.existsSync(path.join(dir, LINUX_EXE))) return { file: LINUX_EXE, viaDotnet: false };
  if (dir && fs.existsSync(path.join(dir, LINUX_DLL))) return { file: LINUX_DLL, viaDotnet: true };
  return { file: LINUX_EXE, viaDotnet: false };
}

function serverEntryExists(dir) {
  if (!dir) return false;
  return IS_WIN ? fs.existsSync(path.join(dir, WIN_EXE)) : fs.existsSync(path.join(dir, LINUX_EXE)) || fs.existsSync(path.join(dir, LINUX_DLL));
}

const WINPTY_CANDIDATES = [
  // 随包自带优先：目标机器上没有 Git，也就没有 winpty
  path.join(__dirname, '..', 'bin', 'winpty', 'winpty.exe'),
  'C:\\Program Files\\Git\\usr\\bin\\winpty.exe',
  'C:\\Program Files\\Git\\mingw64\\bin\\winpty.exe',
  'C:\\Program Files (x86)\\Git\\usr\\bin\\winpty.exe',
];


/** 服务器名 = 世界名：启动前把 TShock config 的 ServerName 改成所选世界名 */
function syncServerNameToWorld(dir, saveBase, worldsDir, opts, creating) {
  try {
    let name = creating ? String(opts.name || "").trim() : "";
    if (!name && opts.world) name = path.basename(String(opts.world)).replace(/\.wld$/i, "");
    if (!name) {
      const ws = listWorlds(dir, worldsDir);
      if (ws.length === 1) name = ws[0].name;
    }
    if (!name) return;
    const candidates = [
      path.join(saveBase, "tshock", "config.json"),
      path.join(dir, "tshock", "config.json")
    ];
    for (const cfgPath of [...new Set(candidates)]) {
      if (!fs.existsSync(cfgPath)) continue;
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
      const st = cfg.Settings || cfg;
      if (st.ServerName !== name || st.UseServerName !== true) {
        st.ServerName = name;
        st.UseServerName = true;
        fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + String.fromCharCode(10), { mode: 0o600 });
      }
    }
  } catch {}
}

const state = {
  child: null,
  dir: '',
  startedAt: 0,
  startedWith: '',
  exit: null,
  seq: 0,
  lines: [],
  pending: '',
  steps: [],
  creating: false,
  createName: '',
  world: '',
  prompt: '',
  ask: null,
  askSeed: false,
  port: 0,
};

function findWinpty() {
  if (!IS_WIN) return '';
  const fromEnv = process.env.WINPTY_PATH;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  for (const p of WINPTY_CANDIDATES) if (fs.existsSync(p)) return p;
  for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
    if (!base) continue;
    const p = path.join(base, 'Git', 'usr', 'bin', 'winpty.exe');
    if (fs.existsSync(p)) return p;
  }
  return '';
}

function findDotnetRoot(dir) {
  if (!IS_WIN) {
    // Linux：TShock.Server 是个 framework-dependent 的 apphost，必须能找到 .NET 9 运行时。
    // 系统装的在 /usr/lib/dotnet（apphost 自己会找）；dotnet-install.sh 装的在 ~/.dotnet，
    // 那种情况必须把 DOTNET_ROOT 指过去，否则会报 "You must install .NET"。
    const candidates = [path.join(process.env.HOME || '', '.dotnet'), '/usr/share/dotnet', '/usr/lib/dotnet'];
    for (const c of candidates) {
      if (c && fs.existsSync(path.join(c, 'dotnet'))) return c;
    }
    return '';
  }
  // 1) 安装包自带的 .NET（干净电脑上唯一的指望）
  const bundled = path.join(__dirname, '..', 'runtime', 'dotnet');
  if (fs.existsSync(path.join(bundled, 'dotnet.exe'))) return bundled;
  // 2) TShock 发布包里附带的 dotnet-runtime-*
  const own = path.join(dir, 'dotnet-runtime-9.0.0-win-x64');
  if (fs.existsSync(path.join(own, 'dotnet.exe'))) return own;
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => /^dotnet-runtime-/i.test(n));
  } catch {
    return '';
  }
  names.sort().reverse();
  for (const n of names) {
    const p = path.join(dir, n);
    if (fs.existsSync(path.join(p, 'dotnet.exe'))) return p;
  }
  return '';
}

/* ---------------- 日志 ---------------- */

function clean(text) {
  return String(text)
    .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
    .replace(/\x1b[()][A-B0-9]/g, '')
    .replace(/\x1b\][^\x07]*\x07/g, '')
    .replace(/\r/g, '');
}

/* 外部（准入层）可以订阅服务器输出行，用来做「谁进服了 → 名单判断 → 踢」 */
const lineHooks = new Set();
function onLine(fn) {
  if (typeof fn !== 'function') return () => {};
  lineHooks.add(fn);
  return () => lineHooks.delete(fn);
}

/* 进程退出订阅：面板用来在关服时自动收回防火墙端口 */
const exitHooks = new Set();
function onExit(fn) {
  if (typeof fn !== 'function') return () => {};
  exitHooks.add(fn);
  return () => exitHooks.delete(fn);
}
function emitLine(rec) {
  for (const fn of lineHooks) {
    try {
      fn(rec);
    } catch {
      /* 订阅方出错别拖垮日志 */
    }
  }
}

function pushText(stream, raw) {
  const text = clean(raw);
  state.pending += text;
  const parts = state.pending.split(/\n/);
  state.pending = parts.pop() || '';
  for (const rawLine of parts) {
    const line = rawLine.replace(/\s+$/, '');
    if (!line.trim()) {
      const last = state.lines[state.lines.length - 1];
      if (!last || !last.m) continue; // 连续空行压成一行
    }
    const rec = { n: ++state.seq, t: Date.now(), s: stream, m: line.slice(0, 8000) };
    state.lines.push(rec);
    if (line.trim()) state.prompt = line.trim();
    emitLine(rec);
  }
  if (state.lines.length > MAX_LINES) state.lines.splice(0, state.lines.length - MAX_LINES);
  if (state.pending.length > 65536) state.pending = state.pending.slice(-65536);
}

function flush() {
  if (state.pending.trim()) {
    state.lines.push({ n: ++state.seq, t: Date.now(), s: 'out', m: state.pending.trim() });
  }
  state.pending = '';
}

function log(since = 0) {
  flush();
  return { lines: state.lines.filter((l) => l.n > Number(since || 0)), total: state.lines.length, seq: state.seq };
}

/* ---------------- 世界 ---------------- */

function listWorlds(dir, worldsDir) {
  const wd = worldsDir ? String(worldsDir) : path.join(dir || '', 'Worlds');
  try {
    return fs
      .readdirSync(wd)
      .filter((f) => f.toLowerCase().endsWith('.wld'))
      .map((f) => ({ file: f, name: f.replace(/\.wld$/i, '') }));
  } catch {
    return [];
  }
}

function countWorlds(dir, worldsDir) {
  return listWorlds(dir, worldsDir).length;
}

/* ---------------- 进程 ---------------- */

function isChildAlive() {
  return !!(state.child && state.child.exitCode === null && !state.child.killed);
}

function pickWorldIndex(dir, name, worldsDir) {
  const worlds = listWorlds(dir, worldsDir).sort((a, b) => a.name.localeCompare(b.name));
  if (name) {
    const i = worlds.findIndex((w) => w.name.toLowerCase() === String(name).toLowerCase());
    if (i >= 0) return String(i + 1);
  }
  return '1';
}

/** 泰拉瑞亚 1.4.5 建世界时的「世界种子」菜单，编号跟服务器打印的顺序一一对应 */
const SEED_TYPES = [
  { n: 1, name: '常规', desc: '普通世界，不叠加任何彩蛋' },
  { n: 2, name: '蜜蜂之惧', desc: 'Not the Bees：全图蜂巢，到处是蜜蜂和蜂蜜' },
  { n: 3, name: '一醉方休', desc: 'Drunk World（05162020）：腐化猩红同图，两套地牢' },
  { n: 4, name: '十年庆典', desc: 'Celebrationmk10：十周年配色，掉落和 NPC 全改' },
  { n: 5, name: '恒常之地', desc: 'The Constant：饥荒联动，黑暗会扣血' },
  { n: 6, name: '勇者之地', desc: 'For the Worthy：怪物加强、陷阱变狠' },
  { n: 7, name: '无机关', desc: 'No Traps：拆掉地图上大部分机关' },
  { n: 8, name: '再混合', desc: 'Remix：地形、顺序、进度全打乱' },
  { n: 9, name: '天顶剑', desc: 'Zenith：把多个彩蛋种子叠在一起，最难的一种' },
  { n: 10, name: '天空之岛', desc: 'Skyblock：从空岛开局，资源全靠自己造' }
];
const seedName = (n) => (SEED_TYPES.find((s) => s.n === Number(n)) || {}).name || '';

/**
 * TShock 6 每次启动都会先问「选择世界」，加载后还会问「最大玩家数」，
 * 光给命令行参数没用。所以启动本身就带一串要应答的提示。
 */
const buildSteps = (o) => {
  const steps = [
    {
      key: 'world',
      re: /选择世界[：:]|Choose World[:：]?/i,
      send: () => (o.createWorld ? 'n' : pickWorldIndex(state.dir, o.world, state.worldsDir)),
    },
  ];
  if (o.createWorld) {
    steps.push(
      { key: 'size', re: /选择大小|Choose [Ss]ize/, send: String(o.size || 2) },
      { key: 'diff', re: /选择难度|Choose [Dd]ifficulty/, send: String(o.diff || 1) },
      { key: 'evil', re: /选择世界邪恶|Choose [Ww]orld [Ee]vil/, send: String(o.evil || 2) },
      { key: 'name', re: /输入世界名称|Enter [Ww]orld [Nn]ame/, send: String(o.name || 'Terraria') },
      { key: 'seed', re: /输入种子|Enter [Ss]eed\b/i, send: String(o.seed || '') }
    );
    // 1.4.5 在「输入种子」后面多了一屏「世界种子菜单」（常规/蜜蜂之惧/一醉方休…）：
    // 答编号=切换那个彩蛋种子，直接回车=就用当前勾着的。老版本没有这一屏，这两步自然匹配不到。
    // seedType=0 表示「让我在面板里点」，这时候不给答案，交给前端弹选项。
    const seedType = String(o.seedType == null ? '' : o.seedType);
    if (seedType !== '0' && seedType !== 'ask') {
      steps.push(
        {
          key: 'seedtype',
          re: /种子编号|选择世界种子|Seed [Nn]umber|Choose [Ww]orld [Ss]eed/i,
          send: () => {
            const n = Number(seedType || 1);
            return n === 1 ? '' : String(n);
          }
        },
        { key: 'seedtype-ok', re: /种子编号|选择世界种子|Seed [Nn]umber|Choose [Ww]orld [Ss]eed/i, send: '' }
      );
    }
    steps.push(
      // 生成完会回到「选择世界」，这时选中刚建好的那个
      {
        key: 'load',
        re: /选择世界[：:]|Choose World[:：]?/i,
        send: () => {
          // 世界已建完：前面若还有没被问到的项（不同版本菜单不一样），一并清掉，
          // 免得残留项挡住后面的“玩家数/端口/密码”问答。
          state.steps = state.steps.filter((s) => ['slots', 'port', 'upnp', 'password'].includes(s.key));
          state.ask = null;
          return pickWorldIndex(state.dir, state.createName, state.worldsDir);
        }
      }
    );
  }
  steps.push(
    // 提示长这样：最大玩家数（按enter表示16）：  一定要带括号，否则会被启动日志里的
    // “启动参数覆盖最大玩家数配置”这种话误命中，把队列搅乱。
    { key: 'slots', re: /最大玩家数|Max [Pp]layers\s*[（(]\s*press/i, send: String(o.maxPlayers || 16) },
    { key: 'port', re: /服务器端口|Server [Pp]ort\s*[（(]\s*press/i, send: String(o.port || 7777) },
    { key: 'upnp', re: /自动转发|端口转发|Automatically forward port|UPnP/i, send: 'n' },
    // 服务器密码：留空＝不设密码。想设就在启动参数里给 password。
    { key: 'password', re: /服务器密码|Server [Pp]assword\s*[（(]\s*press/i, send: String(o.password || '') }
  );
  return steps;
};

function sendInput(line) {
  // stdin 是全权通道：一行只能是一条命令，换行/控制字符会变成多条命令注入
  line = String(line == null ? '' : line);
  if (!line.trim() || line.length > 1000 || /[\r\n\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(line)) {
    const e = new Error('命令不合法：只能一行、最多 1000 字、不能带控制字符');
    e.code = 'BAD_INPUT';
    throw e;
  }
  if (!isChildAlive()) {
    const e = new Error('服务器没在跑，先启动它');
    e.code = 'NOT_RUNNING';
    throw e;
  }
  state.child.stdin.write(`${line}\r\n`);
  // 用户亲手答了，就不再替他惦记这个问题
  state.ask = null;
  state.lines.push({ n: ++state.seq, t: Date.now(), s: 'panel', m: `> ${line}` });
  return true;
}

function advanceSteps(chunk) {
  // 服务器把「世界种子」菜单打出来了，但队列里没有能替它答的项 → 停下来问用户，
  // 前端会把这 10 个选项列成按钮（常规 / 蜜蜂之惧 / 一醉方休 / 十年庆典 …）。
  if (state.creating && state.askSeed && /种子编号|选择世界种子|Seed [Nn]umber|Choose [Ww]orld [Ss]eed/i.test(chunk) && !state.steps.some((s) => s.key === 'seedtype')) {
    if (!state.ask) {
      state.ask = { key: 'seedtype', at: Date.now(), options: SEED_TYPES };
      state.lines.push({
        n: ++state.seq,
        t: Date.now(),
        s: 'panel',
        m: '[面板] 服务器在等你选「世界种子」：面板已列出 10 个选项，点一下就替你答（点完再点「就这个」确认）',
      });
    }
  }
  // 关键：每答完一处提示，就把已扫过的文本切掉，继续找后面的提示。
  // 否则「选择世界」这一步答完后，同一个 chunk 里同一行提示会被下一项再次命中，
  // 于是一句提示被回两遍（建世界时就踩过：world 答 n，load 又把 '1' 塞给了“世界大小”）。
  let text = chunk;
  for (let guard = 0; guard < 10 && state.steps.length; guard++) {
    let idx = -1;
    let end = -1;
    for (let i = 0; i < state.steps.length; i++) {
      const m = text.match(state.steps[i].re);
      if (m) {
        idx = i;
        end = m.index + m[0].length;
        break;
      }
    }
    if (idx < 0) {
      if (state.debug) {
        state.lines.push({
          n: ++state.seq,
          t: Date.now(),
          s: 'panel',
          m: `[面板] 队列 [${state.steps.map((x) => x.key).join(',')}] 没匹配到，chunk 末尾：${chunk.slice(-80).replace(/\n/g, '⏎')}`,
        });
      }
      return;
    }
    const step = state.steps[idx];
    state.steps.splice(idx, 1);
    text = text.slice(end);
    const line = typeof step.send === 'function' ? step.send() : step.send;
    try {
      state.child.stdin.write(`${line}\r\n`);
    } catch {}
    state.lines.push({
      n: ++state.seq,
      t: Date.now(),
      s: 'panel',
      m: `[面板] 应答 ${step.key} → ${line === '' ? '（留空）' : line}`,
    });
    if (step.key === 'name') state.createName = line;
    // 记住实际挑了哪个世界文件，删存档时要用它挡住「正在跑的那个」
    if (step.key === 'world' && !state.creating) {
      const list = listWorlds(state.dir, state.worldsDir).sort((a, b) => a.name.localeCompare(b.name));
      const pick = list[Number(line) - 1];
      state.world = pick ? pick.file : '';
    }
  }
}

function launch(dir, opts = {}) {
  if (!dir || !fs.existsSync(dir)) {
    const e = new Error('服务器目录不存在');
    e.code = 'NO_DIR';
    throw e;
  }
  if (isChildAlive()) {
    const e = new Error('面板已经拉起一个服务器进程了，别重复开');
    e.code = 'ALREADY';
    throw e;
  }
  const entry = serverEntry(dir);
  const exe = path.join(dir, entry.file);
  if (!fs.existsSync(exe)) {
    const e = new Error(
      IS_WIN
        ? `目录里没有 ${WIN_EXE}`
        : `目录里没有 ${LINUX_EXE} 或 ${LINUX_DLL}（Linux 版 TShock 解压后应该是 TShock.Server 这个可执行文件）`
    );
    e.code = 'NO_EXE';
    throw e;
  }
  // 从 zip / 压缩包解出来经常丢执行权限，这里补一下（失败也无所谓，后面会报错提示）
  if (!IS_WIN && !entry.viaDotnet) {
    try {
      fs.accessSync(exe, fs.constants.X_OK);
    } catch {
      try {
        fs.chmodSync(exe, 0o755);
      } catch {}
    }
  }
  const creating = !!opts.createWorld;
  const savedir = opts.savedir ? String(opts.savedir) : (opts.dataDir ? String(opts.dataDir) : '.');
  const saveBase = path.resolve(dir, savedir);
  const worldsDir = opts.worldsDir ? path.resolve(String(opts.worldsDir)) : path.join(saveBase, 'Worlds');
  try { fs.mkdirSync(worldsDir, { recursive: true }); } catch {}
  const worlds = countWorlds(dir, worldsDir);
  if (!worlds && !creating) {
    const e = new Error('当前实例的 Worlds 里还没有存档。用「新建世界」生成一个，或去「世界」页把其他实例的地图移入本服。');
    e.code = 'NO_WORLD';
    throw e;
  }
  syncServerNameToWorld(dir, saveBase, worldsDir, opts, creating);
  const root = findDotnetRoot(dir);
  const winpty = findWinpty();
  const env = { ...process.env };
  if (root) {
    env.DOTNET_ROOT = root;
    env.DOTNET_ROOT_X64 = root;
  }
  env.PATH = [dir, root, process.env.PATH || ''].filter(Boolean).join(path.delimiter);
  env.TERM = 'xterm';
  // Linux 的 .NET 控制台在 LANG=C 时会退化成英文或乱码，显式给个 UTF-8
  if (!IS_WIN) {
    env.LANG = process.env.LANG && /UTF-8/i.test(process.env.LANG) ? process.env.LANG : 'C.UTF-8';
    env.LC_ALL = env.LANG;
  }

  const port = Number(opts.port || 7777);
  const maxPlayers = Number(opts.maxPlayers || 8);
  // TShock 6 不认 -worldpath（实测被忽略，世界会跑到 文档\My Games\Terraria\Worlds）。
  // 真正管用的是 -savedirectory，它在下面再拼一层 Worlds。
  // 传 "." 就是服务器自己目录（cwd），世界就落在 <服务器目录>\Worlds，且避开中文路径乱码。
  // 多实例：世界/配置可以搬到实例自己的目录（savedir），服务端文件留在库里那份（cwd）
  const args = ['-savedirectory', savedir, '-port', String(port), '-maxplayers', String(maxPlayers)];
  if (opts.world) {
    // -world 认的是世界文件路径，不是世界名；名字先按当前实例的 Worlds 找一遍
    const wf = path.isAbsolute(opts.world) ? opts.world : path.join(worldsDir, opts.world);
    if (fs.existsSync(wf)) args.push('-world', wf);
  }

  state.lines = [];
  state.seq = 0;
  state.pending = '';
  state.exit = null;
  state.dir = dir;
  state.port = Number(port || 7777);
  state.savedir = savedir;
  state.worldsDir = worldsDir;
  state.world = String(opts.world || '');
  state.startedAt = Date.now();
  state.steps = buildSteps({ ...opts, createWorld: creating, maxPlayers: Number(opts.maxPlayers || 16) });
  state.creating = creating;
  state.createName = creating ? String(opts.name || 'Terraria') : '';
  // 只有「种子类型＝让我在面板里点」时才弹选项卡；已经指定了类型就静默替它答
  state.askSeed = creating && String(opts.seedType == null ? '' : opts.seedType) === '0';
  state.prompt = '';
  state.debug = !!opts.debug;
  state.startedWith = winpty ? 'winpty' : 'pipe';

  const useWinpty = IS_WIN && !!winpty;
  // Linux：优先直接跑 TShock.Server（apphost），只有 dll 时才套 dotnet。
  // .NET 的 Console 从管道读行是正常的，不需要 winpty 那套伪终端。
  const cmd = useWinpty ? winpty : IS_WIN ? exe : entry.viaDotnet ? 'dotnet' : exe;
  const cmdArgs = useWinpty
    ? ['-Xallow-non-tty', entry.file].concat(args)
    : IS_WIN
    ? args
    : entry.viaDotnet
    ? [entry.file].concat(args)
    : args;

  const child = spawn(cmd, cmdArgs, {
    cwd: opts.dataDir && fs.existsSync(opts.dataDir) ? opts.dataDir : dir,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: IS_WIN
  });
  state.child = child;
  state.startedWith = useWinpty ? 'winpty' : IS_WIN ? 'pipe' : 'dotnet';
  if (state.debug) {
    state.lines.push({
      n: ++state.seq,
      t: Date.now(),
      s: 'panel',
      m: `[面板] 待应答队列：${state.steps.map((s) => s.key).join(' → ') || '（空）'}`,
    });
  }

  const onData = (stream) => (d) => {
    const chunk = d.toString('utf8');
    pushText(stream, chunk);
    if (state.steps.length) advanceSteps(clean(chunk));
  };
  child.stdout.on('data', onData('out'));
  child.stderr.on('data', onData('err'));
  child.stdin.on('error', () => {});
  child.on('error', (err) => {
    pushText('err', `[面板] 启动失败：${err.message}\n`);
    state.exit = { code: -1, at: Date.now(), error: err.message };
  });
  child.on('exit', (code, signal) => {
    pushText('out', `[面板] 服务器进程已退出（code=${code}${signal ? `，signal=${signal}` : ''}）\n`);
    state.exit = { code, signal: signal || '', at: Date.now() };
    const exitedPort = state.port;
    state.creating = false;
    state.steps = [];
    state.ask = null;
    for (const fn of exitHooks) {
      try { fn({ code, signal: signal || '', port: exitedPort, dir: state.dir }); } catch { /* 订阅方出错不影响其它逻辑 */ }
    }
  });
  return { pid: child.pid, dir, dotnetRoot: root, winpty: useWinpty, worlds, creating };
}

/**
 * 开一个真终端窗口跑服务器（兜底：winpty 不可用、或用户想自己敲）。
 * 关键点：cmd.exe 的命令行走 ANSI，中文路径会变乱码，
 * 所以这里 cwd 传目录，命令行里只用 ASCII。
 */
function openWindow(dir, opts = {}) {
  if (!dir || !fs.existsSync(dir)) {
    const e = new Error('服务器目录不存在');
    e.code = 'NO_DIR';
    throw e;
  }
  if (!fs.existsSync(path.join(dir, EXE_NAME))) {
    const e = new Error(`目录里没有 ${EXE_NAME}`);
    e.code = 'NO_EXE';
    throw e;
  }
  if (!IS_WIN) {
    // Linux 上「弹个终端窗口」各家桌面环境差异太大，这里不做；面板内的控制台已经够用
    const e = new Error('Linux 下请直接用面板里的控制台，或在服务器目录执行 dotnet ' + EXE_NAME);
    e.code = 'NO_WINDOW';
    throw e;
  }
  const root = findDotnetRoot(dir);
  const env = { ...process.env };
  if (root) {
    env.DOTNET_ROOT = root;
    env.DOTNET_ROOT_X64 = root;
    env.PATH = root + ';' + (process.env.PATH || '');
  }
  const inner = `${EXE_NAME} -savedirectory . -port ${Number(opts.port || 7777)} -maxplayers ${Number(opts.maxPlayers || 8)}`;
  const child = spawn('cmd.exe', ['/c', 'start', '', 'cmd.exe', '/k', inner], {
    cwd: dir,
    env,
    detached: true,
    stdio: 'ignore',
  });
  child.on('error', () => {});
  child.unref();
  return { opened: true, cwd: dir, command: inner };
}

async function killAll() {  const killed = [];
  if (isChildAlive()) {
    try {
      state.child.kill(IS_WIN ? undefined : 'SIGTERM');
      killed.push(state.child.pid);
    } catch {}
  }
  const procs = await listProcs();
  for (const p of procs) {
    await new Promise((resolve) => {
      if (IS_WIN) {
        execFile('taskkill', ['/PID', String(p.pid), '/F', '/T'], { windowsHide: true, timeout: 8000 }, () => resolve());
      } else {
        // Linux 没有 taskkill，按 pid 发 SIGTERM；进程可能已退出，忽略报错
        execFile('kill', ['-TERM', String(p.pid)], { timeout: 8000 }, () => resolve());
      }
    });
    if (!killed.includes(p.pid)) killed.push(p.pid);
  }
  return { killed, found: procs };
}

function listProcs() {
  return new Promise((resolve) => {
    if (!IS_WIN) {
      // pgrep 按完整命令行匹配：TShock.Server（apphost）与 dotnet TShock.Server.dll 都会命中
      return execFile('pgrep', ['-f', 'TShock\\.Server'], { encoding: 'utf8', timeout: 5000 }, (err, stdout) => {
        if (err || !stdout) return resolve([]);
        resolve(
          stdout
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .map((l) => ({ pid: Number(l), name: LINUX_EXE }))
            .filter((p) => Number.isFinite(p.pid) && p.pid > 0)
        );
      });
    }
    execFile(
      'tasklist',
      ['/FI', `IMAGENAME eq ${EXE_NAME}`, '/FO', 'CSV', '/NH'],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 },
      (err, stdout) => {
        if (err || !stdout) return resolve([]);
        const rows = stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !/^INFO/i.test(l))
          .map((l) => l.replace(/^"|"$/g, '').split('","'))
          .filter((c) => c.length >= 2 && /tshock\.server\.exe/i.test(c[0]))
          .map((c) => ({ pid: Number(c[1]), name: c[0] }));
        resolve(rows);
      }
    );
  });
}

/**
 * 本机端口有没有在监听 —— 只看内核里的 LISTENING 记录，不再真的去连一下。
 *
 * 为什么改：以前是 net.connect 连上去再 destroy，用作「端口通不通」。但泰拉瑞亚
 * 服务端的 accept 循环遇到这种「连上立刻断」的探测会被卡住（连接停在 CLOSE_WAIT，
 * 主循环不再处理新连接），表现就是：进程还在、REST 7878 还通，可 7777 再也进不去。
 * netstat 是只读的，不会产生任何连接，语义对我们（本机判断）完全等价。
 */
let _listenCache = { at: 0, ports: null };
function listeningPorts(force) {
  const now = Date.now();
  if (!force && _listenCache.ports && now - _listenCache.at < 700) return _listenCache.ports;
  const set = new Set();
  if (process.platform === 'win32') {
    try {
      const out = execFileSync('netstat', ['-ano', '-p', 'TCP'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 4000,
        maxBuffer: 8 * 1024 * 1024
      });
      out.split(/\r?\n/).forEach((line) => {
        const m = line.match(/^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s/i);
        if (m) set.add(Number(m[1]));
      });
    } catch {
      /* 拿不到就当没监听，不要抛 */
    }
  } else {
    try {
      const out = execFileSync('ss', ['-ltn'], { encoding: 'utf8', timeout: 4000 });
      out.split(/\r?\n/).forEach((line) => {
        const m = line.match(/:(\d+)\s/);
        if (m) set.add(Number(m[1]));
      });
    } catch {
      /* 同上 */
    }
  }
  _listenCache = { at: now, ports: set };
  return set;
}

async function portOpen(host, port) {
  return listeningPorts().has(Number(port));
}

async function status(dir, { host = '127.0.0.1', restPort = 7878, serverPort = 7777, worldsDir = '' } = {}) {
  const [procs, tcp, rest] = await Promise.all([listProcs(), portOpen(host, serverPort), portOpen(host, restPort)]);
  const own = isChildAlive();
  const wdir = worldsDir ? String(worldsDir) : dir ? path.join(dir, 'Worlds') : '';
  const worlds = wdir ? listWorlds(dir, wdir) : [];
  return {
    running: own || procs.length > 0 || tcp,
    managed: own,
    pids: own ? [state.child.pid] : procs.map((p) => p.pid),
    serverPortOpen: tcp,
    restPortOpen: rest,
    dir,
    worldsDir: wdir,
    serverPort: Number(serverPort),
    restPort: Number(restPort),
    startedAt: state.startedAt || 0,
    uptime: own ? Date.now() - state.startedAt : 0,
    startedWith: state.startedWith,
    exit: state.exit,
    worlds: worlds.length,
    worldList: worlds,
    creating: state.creating && own && !tcp,
    createName: state.createName,
    worldFile: state.creating ? '' : state.world,
    pendingSteps: state.steps.length,
    prompt: state.prompt,
    ask: state.ask || null,
    seedTypes: SEED_TYPES,
    winpty: !!findWinpty(),
    exeExists: serverEntryExists(dir),
    batExists: IS_WIN && !!dir && fs.existsSync(path.join(dir, '启动服务器.bat')),
    dotnetRoot: dir ? findDotnetRoot(dir) : '',
  };
}


/**
 * 带命令行的进程列表：停「某一台实例」时靠 -savedirectory / -port 认人。
 * Windows 用 PowerShell CIM 读 CommandLine（wmic 新系统已移除）；Linux 直接 pgrep -a。
 */
function listProcsDetailed() {
  return new Promise((resolve) => {
    if (!IS_WIN) {
      return execFile('pgrep', ['-a', '-f', 'TShock\\.Server'], { encoding: 'utf8', timeout: 5000 }, (err, stdout) => {
        if (err || !stdout) return resolve([]);
        resolve(
          stdout
            .split(/\r?\n/)
            .map((l) => {
              const m = l.match(/^(\d+)\s+(.*)$/);
              return m ? { pid: Number(m[1]), name: LINUX_EXE, cmdline: m[2] } : null;
            })
            .filter((p) => p && Number.isFinite(p.pid) && p.pid > 0)
        );
      });
    }
    const ps =
      "Get-CimInstance Win32_Process -Filter \"Name='TShock.Server.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress";
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 8000 }, (err, stdout) => {
      if (err || !stdout || !stdout.trim()) return resolve([]);
      let arr = [];
      try { arr = JSON.parse(stdout); } catch { arr = []; }
      if (!Array.isArray(arr)) arr = [arr];
      resolve(
        arr
          .filter((x) => x && x.ProcessId)
          .map((x) => ({ pid: Number(x.ProcessId), name: EXE_NAME, cmdline: String(x.CommandLine || '') }))
      );
    });
  });
}

/** 只结束指定的几个进程：先 SIGTERM（systemd 当正常退出，不会自动拉起），force 时再 SIGKILL / taskkill /F */
async function killPids(pids, force) {
  const killed = [];
  for (const raw of pids || []) {
    const pid = Number(raw);
    if (!pid) continue;
    await new Promise((resolve) => {
      if (IS_WIN) {
        execFile('taskkill', ['/PID', String(pid), '/F', '/T'], { windowsHide: true, timeout: 8000 }, () => resolve());
      } else {
        execFile('kill', [force ? '-KILL' : '-TERM', String(pid)], { timeout: 8000 }, () => resolve());
      }
    });
    killed.push(pid);
  }
  return killed;
}

module.exports = {
  launch,
  openWindow,
  killAll,
  listProcs,
  listProcsDetailed,
  killPids,
  portOpen,
  status,
  log,
  sendInput,
  onLine,
  onExit,
  listWorlds,
  findDotnetRoot,
  findWinpty,
  countWorlds,
  serverEntry,
  serverEntryExists,
  EXE_NAME,
};
