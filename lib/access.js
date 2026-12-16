'use strict';

/**
 * 面板自带的「进服准入层」：给每台实例（TShock / 原版都算）配一份独立名单。
 *
 * 为什么需要它：
 *   - 官方原版服只有 password + kick，没有账号/权限，更没有白名单；
 *   - TShock 只有黑名单意义上的封禁（/ban），白名单得装插件。
 * 所以这里用面板兜起来：盯服务器输出里的「xxx 已加入 / has joined」，
 * 命中名单就立刻踢；密码则写进各自的配置文件（原版 serverconfig.txt、TShock config.json）。
 *
 * 一台实例一份名单，key 用实例 id（tshock-1 / vanilla-1 …），
 * 文件落在 data/access/<key>.json；谁都不共享，删实例不会连累别人。
 */

const fs = require('fs');
const path = require('path');

const MAX_DENIED = 50;
const MAX_LIST = 500;

let DATA_DIR = '';
const stores = new Map(); // key -> state

function norm(name) {
  return String(name == null ? '' : name).trim().toLowerCase();
}

function fileOf(key) {
  const dir = path.join(DATA_DIR || '.', 'access');
  return path.join(dir, String(key).replace(/[^\w.-]/g, '_') + '.json');
}

function createState(key) {
  return { key, mode: 'open', list: [], password: '', autoKick: true, denied: [], dir: '' };
}

/** 面板启动时给一次数据目录 */
function init(dataDir) {
  if (dataDir) DATA_DIR = dataDir;
  return DATA_DIR;
}

/** 拿某个实例的名单操作集（同一个 key 复用同一个对象） */
function ns(key) {
  const k = String(key || 'default');
  if (!stores.has(k)) stores.set(k, createState(k));
  const st = stores.get(k);

  const api = {
    key: k,
    state: st,

    /** 绑定这台实例的目录，并从磁盘读回名单（新文件没有时可从旧单例文件迁移） */
    load(dir, legacyFile) {
      if (dir) st.dir = dir;
      const mine = fileOf(k);
      const fresh = !fs.existsSync(mine);
      try {
        const from = fresh && legacyFile && fs.existsSync(legacyFile) ? legacyFile : mine;
        const j = JSON.parse(fs.readFileSync(from, 'utf8'));
        if (j && typeof j === 'object') {
          if (['open', 'whitelist', 'blacklist'].includes(j.mode)) st.mode = j.mode;
          if (Array.isArray(j.list)) st.list = j.list.map((x) => String(x).trim()).filter(Boolean).slice(0, MAX_LIST);
          if (typeof j.password === 'string') st.password = j.password;
          if (typeof j.autoKick === 'boolean') st.autoKick = j.autoKick;
        }
        if (from === legacyFile) api.save(); // 老设置搬到新位置，之后只认 data/access/<key>.json
      } catch {
        /* 第一次跑没有文件，用默认值 */
      }
      return api;
    },

    save() {
      if (!DATA_DIR) return false;
      try {
        const dir = path.join(DATA_DIR, 'access');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(
          fileOf(k),
          JSON.stringify({ mode: st.mode, list: st.list, password: st.password, autoKick: st.autoKick, dir: st.dir }, null, 2),
          'utf8'
        );
        return true;
      } catch {
        return false;
      }
    },

    decide(name) {
      const n = norm(name);
      if (!n) return { allow: true, reason: '' };
      const inList = st.list.some((x) => norm(x) === n);
      if (st.mode === 'blacklist' && inList) return { allow: false, reason: '在黑名单里' };
      if (st.mode === 'whitelist' && !inList) return { allow: false, reason: '不在白名单里' };
      return { allow: true, reason: '' };
    },

    noteDenied(name, reason) {
      st.denied.unshift({ name, reason, at: Date.now() });
      if (st.denied.length > MAX_DENIED) st.denied.length = MAX_DENIED;
    },

    snapshot() {
      return {
        key: k,
        mode: st.mode,
        list: st.list.slice(),
        password: st.password,
        autoKick: st.autoKick,
        denied: st.denied.slice(0, 20),
        dir: st.dir,
      };
    },

    setMode(mode) {
      const m = String(mode || '').trim();
      if (!['open', 'whitelist', 'blacklist'].includes(m)) return false;
      st.mode = m;
      api.save();
      return true;
    },

    setList(list) {
      st.list = (Array.isArray(list) ? list : String(list || '').split(/[\r\n,，]/))
        .map((x) => String(x).trim())
        .filter(Boolean)
        .slice(0, MAX_LIST);
      api.save();
      return st.list.slice();
    },

    addName(name, toBlack) {
      const n = String(name || '').trim();
      if (!n) return st.list.slice();
      if (toBlack) st.mode = 'blacklist';
      if (!st.list.some((x) => norm(x) === norm(n))) st.list.push(n);
      api.save();
      return st.list.slice();
    },

    setAutoKick(v) {
      st.autoKick = !!v;
      api.save();
      return st.autoKick;
    },
  };
  return api;
}

/** 默认命名空间：老代码（只服务原版服）继续用它 */
const legacy = ns('default');

/* ---------------- 原版服：serverconfig.txt 里的 password ---------------- */

function readConfigPassword(dir) {
  const d = dir || legacy.state.dir;
  if (!d) return '';
  try {
    const text = fs.readFileSync(path.join(d, 'serverconfig.txt'), 'utf8');
    const m = text.match(/^\s*password\s*=(.*)$/m);
    return m ? m[1].trim() : '';
  } catch {
    return '';
  }
}

function writeConfigPassword(dir, pwd, api) {
  const target = api || legacy;
  const d = dir || target.state.dir;
  if (!d) return { ok: false, error: '没设服务器目录' };
  const f = path.join(d, 'serverconfig.txt');
  try {
    let text = fs.readFileSync(f, 'utf8');
    const val = String(pwd == null ? '' : pwd).replace(/[\r\n]/g, '').trim();
    if (/^\s*password\s*=.*$/m.test(text)) text = text.replace(/^\s*password\s*=.*$/m, 'password=' + val);
    else text = text.replace(/\s*$/, '\npassword=' + val + '\n');
    fs.writeFileSync(f, text, 'utf8');
    target.state.password = val;
    target.save();
    return { ok: true, password: val };
  } catch (err) {
    return { ok: false, error: '写 serverconfig.txt 失败：' + err.message };
  }
}

/* ---------------- TShock：tshock/config.json 里的 ServerPassword ---------------- */

function tshockConfigPath(dir) {
  if (!dir) return '';
  const a = path.join(dir, 'tshock', 'config.json');
  if (fs.existsSync(a)) return a;
  const b = path.join(dir, 'config.json');
  return fs.existsSync(b) ? b : a;
}

function readTshockPassword(dir) {
  const f = tshockConfigPath(dir);
  if (!f) return '';
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    // 6.x 的密码在 Settings.ServerPassword；老版/残留可能在顶层，两处都认
    const inSettings = j && j.Settings && typeof j.Settings === 'object' ? j.Settings.ServerPassword : undefined;
    if (typeof inSettings === 'string') return inSettings;
    return typeof j.ServerPassword === 'string' ? j.ServerPassword : '';
  } catch {
    return '';
  }
}

/** 改 tshock/config.json 的 ServerPassword；返回是否需要重启才生效 */
function writeTshockPassword(dir, pwd, api) {
  const target = api || legacy;
  const f = tshockConfigPath(dir);
  if (!f || !fs.existsSync(f)) return { ok: false, error: '找不到 tshock/config.json，先在设置里把服务器目录指对' };
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    const val = String(pwd == null ? '' : pwd).replace(/[\r\n]/g, '').trim();
    // 真正生效的是 Settings.ServerPassword（TShock 6.x）；顶层那份若存在也一起改，免得以后读出来不一致
    if (j.Settings && typeof j.Settings === 'object') j.Settings.ServerPassword = val;
    if (Object.prototype.hasOwnProperty.call(j, 'ServerPassword')) j.ServerPassword = val;
    if (!j.Settings && !Object.prototype.hasOwnProperty.call(j, 'ServerPassword')) j.ServerPassword = val;
    fs.writeFileSync(f, JSON.stringify(j, null, 2), 'utf8');
    target.state.password = val;
    target.save();
    return { ok: true, password: val, file: f };
  } catch (err) {
    return { ok: false, error: '改 config.json 失败：' + err.message };
  }
}

module.exports = {
  init,
  ns,
  readConfigPassword,
  writeConfigPassword,
  readTshockPassword,
  writeTshockPassword,
  load: (dir) => legacy.load(dir),
  save: () => legacy.save(),
  decide: (name) => legacy.decide(name),
  noteDenied: (name, reason) => legacy.noteDenied(name, reason),
  snapshot: () => legacy.snapshot(),
  setMode: (mode) => legacy.setMode(mode),
  setList: (list) => legacy.setList(list),
  addName: (name, toBlack) => legacy.addName(name, toBlack),
  setAutoKick: (v) => legacy.setAutoKick(v),
  get state() {
    return legacy.state;
  },
};
