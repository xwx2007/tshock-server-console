'use strict';
/**
 * 内置面板插件（模仿 dsh 插件思路）：清单注册表 + 声明式设置 + 可启停。
 * 新增插件：在 MANIFESTS 里加一条清单，前端按 settings 声明自动渲染设置表单；
 * 行为逻辑在 public/builtin-plugins.js 按 id 实现，服务端行为（如定时广播）在此调度。
 * 状态持久化：data/builtin-plugins.json
 */
const fs = require('fs');
const path = require('path');

const MANIFESTS = [
  {
    id: 'theme', name: '主题色', version: '1.0.0', author: '面板内置', icon: '🎨',
    description: '切换面板强调色：火把橙、史莱姆绿、魔力蓝、腐化紫、猩红红。',
    defaultEnabled: true,
    settings: [
      { key: 'color', label: '配色', type: 'select', default: 'torch', options: [
        { value: 'torch', label: '火把橙' },
        { value: 'slime', label: '史莱姆绿' },
        { value: 'mana', label: '魔力蓝' },
        { value: 'corrupt', label: '腐化紫' },
        { value: 'crimson', label: '猩红红' },
      ] },
    ],
  },
  {
    id: 'quickcmd', name: '快捷命令收藏', version: '1.0.0', author: '面板内置', icon: '⚡',
    description: '收藏常用服务器命令，在插件页一键发送到当前选择的服务器。',
    defaultEnabled: true,
    settings: [
      { key: 'commands', label: '命令列表（每行一条）', type: 'textarea',
        default: '/playing\n/time noon\n/time night\n/save\n/butcher' },
    ],
  },
  {
    id: 'broadcast', name: '定时广播', version: '1.0.0', author: '面板内置', icon: '📢',
    description: '按间隔自动往游戏里发广播（发到面板当前选择的服务器）。默认关闭。',
    defaultEnabled: false,
    settings: [
      { key: 'intervalMin', label: '间隔（分钟）', type: 'number', default: 30, min: 1, max: 1440 },
      { key: 'message', label: '广播内容', type: 'text', default: '欢迎来到服务器！输入 /世界 查看世界列表，/[世界名] 传送。' },
    ],
  },
  {
    id: 'online-alert', name: '上线提醒', version: '1.0.0', author: '面板内置', icon: '🔔',
    description: '有人进入服务器时，面板右下角弹提示（当前选择的服务器）。',
    defaultEnabled: true,
    settings: [
      { key: 'sound', label: '提示音', type: 'select', default: 'off', options: [
        { value: 'off', label: '关' }, { value: 'on', label: '开' },
      ] },
    ],
  },
  {
    id: 'statusbar', name: '状态小挂件', version: '1.0.0', author: '面板内置', icon: '📌',
    description: '在面板顶部常驻显示当前世界、在线人数和端口，30 秒刷新。',
    defaultEnabled: true,
    settings: [],
  },
];

function createBuiltinPlugins(opts) {
  const dataDir = opts.dataDir;
  const file = path.join(dataDir, 'builtin-plugins.json');
  const log = opts.log || (() => {});
  const sendBroadcast = opts.sendBroadcast || (async () => ({ ok: false }));
  let state = { enabled: {}, settings: {} };
  try { state = Object.assign(state, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { /* 首次 */ }

  function save() {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(state, null, 2), 'utf8');
    } catch (e) { log('builtinplugins.save', e.message); }
  }
  { // 清理已移除插件的残留状态
    const ids = new Set(MANIFESTS.map((m) => m.id));
    let dirty = false;
    ['enabled', 'settings'].forEach((k) => {
      Object.keys(state[k] || {}).forEach((id) => { if (!ids.has(id)) { delete state[k][id]; dirty = true; } });
    });
    if (dirty) save();
  }
  function defaults(m) {
    const o = {};
    (m.settings || []).forEach((s) => { o[s.key] = s.default; });
    return o;
  }
  function view() {
    return MANIFESTS.map((m) => ({
      ...m,
      enabled: state.enabled[m.id] !== undefined ? !!state.enabled[m.id] : !!m.defaultEnabled,
      values: Object.assign(defaults(m), state.settings[m.id] || {}),
    }));
  }
  function get(id) { return view().find((x) => x.id === id) || null; }

  /* 定时广播调度 */
  let timer = null;
  function reschedule() {
    if (timer) { clearInterval(timer); timer = null; }
    const p = get('broadcast');
    if (!p || !p.enabled) return;
    const min = Math.min(1440, Math.max(1, Number(p.values.intervalMin) || 30));
    const msg = String(p.values.message || '').trim();
    if (!msg) return;
    timer = setInterval(async () => {
      try {
        const r = await sendBroadcast(msg);
        log('builtinplugins.broadcast', r && r.ok ? 'ok' : 'fail');
      } catch (e) { log('builtinplugins.broadcast', e.message); }
    }, min * 60000);
    if (timer.unref) timer.unref();
  }

  function setEnabled(id, enabled) {
    if (!MANIFESTS.some((m) => m.id === id)) return { ok: false, error: '没有这个插件' };
    state.enabled[id] = !!enabled;
    save(); reschedule();
    return { ok: true, list: view() };
  }
  function setSettings(id, values) {
    const m = MANIFESTS.find((x) => x.id === id);
    if (!m) return { ok: false, error: '没有这个插件' };
    const cur = Object.assign(defaults(m), state.settings[id] || {});
    (m.settings || []).forEach((s) => {
      if (values && values[s.key] !== undefined) {
        let v = values[s.key];
        if (s.type === 'number') v = Math.min(s.max ?? 1e9, Math.max(s.min ?? -1e9, Number(v) || s.default));
        else v = String(v).slice(0, s.type === 'textarea' ? 2000 : 500);
        cur[s.key] = v;
      }
    });
    state.settings[id] = cur;
    save(); reschedule();
    return { ok: true, list: view() };
  }

  reschedule();
  return { view, get, setEnabled, setSettings, MANIFESTS };
}

module.exports = { createBuiltinPlugins, MANIFESTS };
