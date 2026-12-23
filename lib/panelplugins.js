'use strict';
/**
 * 面板原生插件（P5-5）—— 给「想往面板里加自己东西」的人留的口子。
 *
 * 为什么不用 require 直接加载：第三方代码能读你整个硬盘、能改配置。
 * 所以每个插件跑在独立 worker 线程里，只能通过 parentPort 说话，
 * 主进程按 panel-plugin.json 里声明的 permissions 逐条放行，没声明的直接拒。
 *
 * 插件目录：data/plugins/<id>/
 *   panel-plugin.json  { id, name, version, main, apiVersion: 1, permissions: [...] }
 *   index.js          （CommonJS，require 后拿全局 panel）
 *
 * 插件里能用的只有：
 *   panel.log(text)      需要 permissions: ["log"]
 *   panel.state()        需要 permissions: ["state.read"] → { running, players, world, port }
 *   panel.ready(info)    任何权限都能调，登记插件自己的状态，显示在列表里
 * 崩了不会带走面板：worker 退出码非 0 就自动停用并在列表里标红。
 */

const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');

const API_VERSION = 1;
const METHOD_PERM = { log: 'log', state: 'state.read', ready: null };

const WRAPPER = `
const { parentPort, workerData } = require('worker_threads');
const pending = new Map();
let seq = 0;
function call(method, args) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    parentPort.postMessage({ type: 'call', id, method, args: args || [] });
  });
}
parentPort.on('message', (m) => {
  if (!m || m.type !== 'result') return;
  const p = pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  if (m.ok) p.resolve(m.data); else p.reject(new Error(m.error || '调用失败'));
});
global.panel = {
  log: (text) => call('log', [String(text)]),
  state: () => call('state', []),
  ready: (info) => call('ready', [info || {}]),
};
try {
  require(workerData.entry);
  parentPort.postMessage({ type: 'booted' });
} catch (e) {
  parentPort.postMessage({ type: 'bootFail', error: (e && e.message) || String(e) });
}
`;

function createManager(opts) {
  opts = opts || {};
  const root = opts.root;
  const dir = path.join(root, 'data', 'plugins');
  const regPath = path.join(dir, 'registry.json');
  const log = opts.log || (() => {});
  const stateFn = opts.state || (() => ({}));
  const running = new Map(); // id -> { worker, meta, ready, error, startedAt }
  const disabled = new Set();

  function ensure() {
    fs.mkdirSync(dir, { recursive: true });
  }

  function readRegistry() {
    try {
      const j = JSON.parse(fs.readFileSync(regPath, 'utf8'));
      (j.disabled || []).forEach((id) => disabled.add(id));
    } catch {
      /* 第一次没有注册表，正常 */
    }
  }

  function saveRegistry() {
    ensure();
    try {
      fs.writeFileSync(regPath, JSON.stringify({ disabled: Array.from(disabled) }, null, 2), 'utf8');
    } catch (e) {
      log('panelplugin.registry', e.message);
    }
  }

  const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id) && !id.includes('..');
  function pluginPath(id) {
    if (!validId(id)) return null;
    const p = path.resolve(dir, id);
    return path.dirname(p) === path.resolve(dir) ? p : null;
  }
  function entryPath(p, main) {
    if (typeof main !== 'string' || !main || path.isAbsolute(main) || main.includes('\0')) return null;
    const entry = path.resolve(p, main);
    const rel = path.relative(path.resolve(p), entry);
    return rel && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel) ? entry : null;
  }

  function readManifest(p) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(p, 'panel-plugin.json'), 'utf8'));
      if (!validId(String(j.id || '')) || !entryPath(p, String(j.main || ''))) return null;
      return {
        id: String(j.id),
        name: j.name || j.id,
        version: j.version || '0.0.0',
        main: String(j.main),
        apiVersion: Number(j.apiVersion || 1),
        description: j.description || '',
        permissions: Array.isArray(j.permissions) ? j.permissions : [],
      };
    } catch {
      return null;
    }
  }

  function list() {
    ensure();
    let dirs = [];
    try {
      dirs = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory());
    } catch {
      dirs = [];
    }
    return dirs
      .map((d) => {
        const p = path.join(dir, d.name);
        const m = readManifest(p);
        if (!m || m.id !== d.name) return null;
        const r = running.get(m.id);
        return Object.assign({}, m, {
          path: p,
          enabled: !disabled.has(m.id),
          running: !!(r && r.worker),
          ready: r ? r.ready : null,
          error: r ? r.error : '',
        });
      })
      .filter(Boolean);
  }

  async function callHost(meta, method, args) {
    const need = METHOD_PERM[method];
    if (need === undefined) return { ok: false, error: '不认识的接口：' + method };
    if (need && !meta.permissions.includes(need)) {
      return { ok: false, error: `插件没声明 ${need} 权限，拒绝调用 ${method}` };
    }
    if (method === 'log') {
      log('plugin:' + meta.id, String(args[0] || '').slice(0, 2000));
      return { ok: true, data: null };
    }
    if (method === 'state') {
      try {
        return { ok: true, data: await stateFn() };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }
    if (method === 'ready') {
      const r = running.get(meta.id);
      if (r) r.ready = args[0] || {};
      return { ok: true, data: null };
    }
    return { ok: false, error: '未实现' };
  }

  function start(id) {
    const p = pluginPath(id);
    if (!p) return { ok: false, error: '插件 id 不合法' };
    const meta = readManifest(p);
    if (!meta) return { ok: false, error: '读不到 ' + path.join(p, 'panel-plugin.json') };
    if (meta.apiVersion !== API_VERSION) {
      return { ok: false, error: `插件要 apiVersion ${meta.apiVersion}，面板只认 ${API_VERSION}` };
    }
    if (running.has(id)) return { ok: true, note: '已经在跑了' };
    const entry = entryPath(p, meta.main);
    if (!entry) return { ok: false, error: '插件入口路径不合法' };
    if (!fs.existsSync(entry)) return { ok: false, error: '找不到入口文件：' + entry };

    const worker = new Worker(WRAPPER, { eval: true, workerData: { entry }, stdout: true, stderr: true });
    // 插件的 console 输出走 panel.log；stdout/stderr 管道必须排空，不然话痨插件会堵死/攒内存
    if (worker.stdout) worker.stdout.resume();
    if (worker.stderr) worker.stderr.resume();
    const rec = { worker, meta, ready: null, error: '', startedAt: Date.now(), stopping: false };
    running.set(id, rec);

    worker.on('message', (m) => {
      if (!m || typeof m !== 'object') return;
      if (m.type === 'booted') {
        log('panelplugin.boot', id);
        return;
      }
      if (m.type === 'bootFail') {
        rec.error = '启动就抛错：' + m.error;
        log('panelplugin.bootfail', id + ' ' + m.error);
        return;
      }
      if (m.type === 'call') {
        Promise.resolve(callHost(meta, m.method, Array.isArray(m.args) ? m.args : []))
          .then((r) => {
            try {
              worker.postMessage({ type: 'result', id: m.id, ok: r.ok, data: r.data, error: r.error });
            } catch {
              /* worker 已死 */
            }
          })
          .catch((e) => {
            try {
              worker.postMessage({ type: 'result', id: m.id, ok: false, error: (e && e.message) || String(e) });
            } catch {
              /* ignore */
            }
          });
      }
    });
    worker.on('error', (e) => {
      rec.error = (e && e.message) || String(e);
      log('panelplugin.error', id + ' ' + rec.error);
    });
    worker.on('exit', (code) => {
      // 重载/重装时旧 worker 的 exit 会晚于新 worker 注册，只有自己还在位上才清
      if (running.get(id) === rec) running.delete(id);
      if (!rec.stopping && code !== 0) {
        // 崩溃自动停用：不然下次打开面板又崩一次，用户只会觉得"面板坏了"
        disabled.add(id);
        saveRegistry();
        log('panelplugin.crash', `${id} 退出码 ${code}，已自动停用`);
      }
    });
    return { ok: true };
  }

  function stop(id) {
    const r = running.get(id);
    if (!r) return { ok: true, note: '本来就没跑' };
    r.stopping = true;
    try {
      r.worker.terminate();
    } catch {
      /* ignore */
    }
    running.delete(id);
    return { ok: true };
  }

  function enable(id) {
    if (!validId(id)) return { ok: false, error: '插件 id 不合法' };
    disabled.delete(id);
    saveRegistry();
    return start(id);
  }

  function disable(id) {
    if (!validId(id)) return { ok: false, error: '插件 id 不合法' };
    stop(id);
    disabled.add(id);
    saveRegistry();
    return { ok: true };
  }

  function reload(id) {
    stop(id);
    return start(id);
  }

  function install(srcPath) {
    const src = String(srcPath || '').trim();
    if (!src || !fs.existsSync(src)) return { ok: false, error: '路径不存在：' + src };
    const meta = readManifest(src);
    if (!meta) return { ok: false, error: '这个文件夹里没有可用的 panel-plugin.json（要有 id 和 main）' };
    const dest = pluginPath(meta.id);
    if (!dest) return { ok: false, error: '插件 id 不合法' };
    try {
      ensure();
      // 源目录就是插件目录本身（例如“装示例”直接写在 data/plugins/x/）时不用自己复制自己
      if (path.resolve(src) !== path.resolve(dest)) {
        fs.rmSync(dest, { recursive: true, force: true });
        fs.cpSync(src, dest, { recursive: true });
      }
    } catch (e) {
      return { ok: false, error: '复制失败：' + e.message };
    }
    disabled.delete(meta.id);
    saveRegistry();
    const r = start(meta.id);
    return Object.assign({ ok: r.ok !== false, id: meta.id, error: r.error }, { note: r.ok === false ? '' : '装好了并在跑' });
  }

  function uninstall(id) {
    const p = pluginPath(id);
    if (!p) return { ok: false, error: '插件 id 不合法' };
    stop(id);
    try {
      fs.rmSync(p, { recursive: true, force: true });
    } catch (e) {
      return { ok: false, error: '删不掉（可能被占用）：' + e.message };
    }
    disabled.delete(id);
    saveRegistry();
    return { ok: true };
  }

  function startAll() {
    ensure();
    readRegistry();
    list()
      .filter((x) => x.enabled)
      .forEach((x) => start(x.id));
  }

  function stopAll() {
    Array.from(running.keys()).forEach((id) => stop(id));
  }

  const EXAMPLE = {
    id: 'hello-panel',
    name: '示例插件',
    version: '1.0.0',
    main: 'index.js',
    apiVersion: 1,
    permissions: ['log', 'state.read'],
    description: '每 30 秒记一行「现在几个人在线」，用来验证插件层是通的。',
  };
  const EXAMPLE_MAIN = `// 面板原生插件示例（CommonJS）。全局 panel 由面板注入，不用 require 任何东西。
// 能用：panel.log / panel.state / panel.ready
panel.ready({ msg: '示例插件已启动' });

async function tick() {
  const s = await panel.state();
  panel.log('现在在线 ' + (s.players || 0) + ' 人，服务器' + (s.running ? '在跑' : '没开'));
}

setInterval(tick, 30000);
tick();
`;

  return { list, start, stop, enable, disable, reload, install, uninstall, startAll, stopAll, EXAMPLE, EXAMPLE_MAIN, API_VERSION, dir };
}

module.exports = { createManager, API_VERSION };
