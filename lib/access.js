'use strict';

/**
 * 原版服的「TShock 等价准入层」。
 *
 * 背景：官方 TerrariaServer 1.4.6.2 没有 TShock 那套账号 / 权限组 / 白名单，
 * 只自带一个服务器密码（serverconfig.txt 的 password=）和 kick / ban 两个命令。
 * 这里用面板把它补成"能管人"的服：
 *   - 进服密码：写进 serverconfig.txt（重启也在），运行中用 password 命令立即生效
 *   - 白名单 / 黑名单：日志一出现「xxx 已加入」，不在名单里的立刻 kick
 *   - 被拦记录：谁被拦了、为什么，留在内存里给页面看
 *
 * 所有判断只认名字（原版日志里没有可靠的 SteamID），比较时不区分大小写。
 */

const fs = require('fs');
const path = require('path');

const FILE_NAME = 'vanilla-access.json';
const MAX_DENIED = 50;

const state = {
  mode: 'open', // open | whitelist | blacklist
  list: [],
  password: '',
  autoKick: true,
  denied: [],
  dir: ''
};

function norm(name) {
  return String(name == null ? '' : name).trim().toLowerCase();
}

function filePath(dir) {
  return path.join(dir || state.dir || '', FILE_NAME);
}

/** 从磁盘读名单（面板启动时调一次，之后也可以在设置里改目录后重读） */
function load(dir) {
  if (dir) state.dir = dir;
  if (!state.dir) return state;
  try {
    const raw = fs.readFileSync(filePath(), 'utf8');
    const j = JSON.parse(raw);
    if (j && typeof j === 'object') {
      if (['open', 'whitelist', 'blacklist'].includes(j.mode)) state.mode = j.mode;
      if (Array.isArray(j.list)) state.list = j.list.map((x) => String(x).trim()).filter(Boolean).slice(0, 500);
      if (typeof j.password === 'string') state.password = j.password;
      if (typeof j.autoKick === 'boolean') state.autoKick = j.autoKick;
    }
  } catch {
    /* 没这个文件就是第一次跑，用默认值 */
  }
  return state;
}

function save() {
  if (!state.dir) return false;
  try {
    const body = JSON.stringify(
      { mode: state.mode, list: state.list, password: state.password, autoKick: state.autoKick },
      null,
      2
    );
    fs.writeFileSync(filePath(), body, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/** 这个名字能不能进 */
function decide(name) {
  const n = norm(name);
  if (!n) return { allow: true, reason: '' };
  const inList = state.list.some((x) => norm(x) === n);
  if (state.mode === 'blacklist' && inList) return { allow: false, reason: '在黑名单里' };
  if (state.mode === 'whitelist' && !inList) return { allow: false, reason: '不在白名单里' };
  return { allow: true, reason: '' };
}

function noteDenied(name, reason) {
  state.denied.unshift({ name, reason, at: Date.now() });
  if (state.denied.length > MAX_DENIED) state.denied.length = MAX_DENIED;
}

/** 从 serverconfig.txt 读当前密码（以文件为准，因为重启后生效的是文件里的） */
function readConfigPassword(dir) {
  const d = dir || state.dir;
  if (!d) return '';
  try {
    const f = path.join(d, 'serverconfig.txt');
    const text = fs.readFileSync(f, 'utf8');
    const m = text.match(/^\s*password\s*=(.*)$/m);
    return m ? m[1].trim() : '';
  } catch {
    return '';
  }
}

/** 把密码写回 serverconfig.txt，同时更新内存里的 password 字段 */
function writeConfigPassword(dir, pwd) {
  const d = dir || state.dir;
  if (!d) return { ok: false, error: '没设服务器目录' };
  const f = path.join(d, 'serverconfig.txt');
  try {
    let text = fs.readFileSync(f, 'utf8');
    const val = String(pwd == null ? '' : pwd).replace(/[\r\n]/g, '').trim();
    if (/^\s*password\s*=.*$/m.test(text)) {
      text = text.replace(/^\s*password\s*=.*$/m, 'password=' + val);
    } else {
      text = text.replace(/\s*$/, '\npassword=' + val + '\n');
    }
    fs.writeFileSync(f, text, 'utf8');
    state.password = val;
    save();
    return { ok: true, password: val };
  } catch (err) {
    return { ok: false, error: '写 serverconfig.txt 失败：' + err.message };
  }
}

function snapshot() {
  return {
    mode: state.mode,
    list: state.list.slice(),
    password: state.password,
    autoKick: state.autoKick,
    denied: state.denied.slice(0, 20),
    dir: state.dir
  };
}

function setMode(mode) {
  const m = String(mode || '').trim();
  if (!['open', 'whitelist', 'blacklist'].includes(m)) return false;
  state.mode = m;
  save();
  return true;
}

function setList(list) {
  state.list = (Array.isArray(list) ? list : String(list || '').split(/[\r\n,，]/))
    .map((x) => String(x).trim())
    .filter(Boolean)
    .slice(0, 500);
  save();
  return state.list;
}

function addName(name, toBlack) {
  const n = String(name || '').trim();
  if (!n) return state.list.slice();
  if (toBlack) {
    state.mode = 'blacklist';
    if (!state.list.some((x) => norm(x) === norm(n))) state.list.push(n);
  } else {
    if (!state.list.some((x) => norm(x) === norm(n))) state.list.push(n);
  }
  save();
  return state.list.slice();
}

function setAutoKick(v) {
  state.autoKick = !!v;
  save();
  return state.autoKick;
}

module.exports = {
  load,
  save,
  decide,
  noteDenied,
  readConfigPassword,
  writeConfigPassword,
  snapshot,
  setMode,
  setList,
  addName,
  setAutoKick,
  state
};