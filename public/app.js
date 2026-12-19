'use strict';
/* 服务器控制台 · 前端逻辑（无框架，原生 JS） */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const S = {
  info: null,
  state: null,
  route: 'console',
  timer: null,
  invPlayer: null,
  groupSelected: null,
  consoleLog: [],
  // 参观模式（没登录、只看不改）：点了登录页的「参观模式」就是 true，只用来决定横幅/按钮长相
  guest: false,
  // dsh 引擎已移除，面板只有一个形态（保留字段是给老设置兼容）
  edition: 'full'
};

/* ------------------------------ 基础 ------------------------------ */

/* 导航分 6 组：一级入口数控制在 7 以内，14 个页面全部下沉进组，
   路由 id 一个没改，所以老书签和内部跳转都还能用。 */
const NAV = [
  { id: 'console', title: '总控制台', sub: '多服切换 · 状态 / 命令 / 进程 / 世界', ico: 'console' },
  { group: '服务器' },
  { id: 'world', title: '世界', sub: '时间 / 事件 / 存档', ico: 'world' },
  { id: 'library', title: '服务器库', sub: '多版本服务端文件 · 扫描 / 导入 / 下载', ico: 'files' },
  { group: '玩家' },
  { id: 'players', title: '在线玩家', sub: '在线状态与操作', ico: 'players' },
  { id: 'accounts', title: '账号', sub: '注册账号与密码', ico: 'account' },
  { id: 'groups', title: '权限', sub: '组继承与权限节点', ico: 'shield' },
  { id: 'bans', title: '封禁', sub: '按名称 / IP 封禁', ico: 'ban' },
  { id: 'inventory', title: '背包', sub: '角色装备与物品发放', ico: 'bag' },
  { group: '存档' },
  { id: 'files', title: '存档与备份', sub: '世界 / 角色存档', ico: 'files' },
  { group: '扩展' },
  { id: 'store', title: 'TShock 插件', sub: '服务端 .dll 市场', ico: 'puzzle' },
  { id: 'plugins', title: '插件', sub: '面板插件 · TShock 插件', ico: 'bolt' },
  { id: 'chat', title: 'AI 助手', sub: '说人话 → 它自己查、自己改', ico: 'sparkle' },
  { id: 'commands', title: '命令手册', sub: '命令 / 权限 / 示例', ico: 'commands' },
  { group: '设置' },
  { id: 'diagnose', title: '诊断', sub: '环境检查 · 诊断包', ico: 'warn' },
  { id: 'settings', title: '设置', sub: '连接与目录', ico: 'settings' }
];

/** 内联 Phosphor 图标（统一 regular 字重，颜色吃 currentColor） */
function icon(name, cls) {
  const body = (window.ICON && window.ICON[name]) || '';
  if (!body) return '';
  return `<svg class="ic${cls ? ' ' + cls : ''}" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">${body}</svg>`;
}

/** 把页面里 <span data-ic="xxx"> 占位补成真图标 */
function hydrateIcons(root) {
  const scope = root || document;
  scope.querySelectorAll('[data-ic]').forEach((el) => {
    if (el.dataset.icDone) return;
    el.innerHTML = icon(el.dataset.ic);
    el.dataset.icDone = '1';
  });
}

function esc(v) {
  return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtSize(bytes) {
  if (!bytes && bytes !== 0) return '-';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let n = Number(bytes);
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(n >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

function fmtTime(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtWorldSize(size) {
  if (!size) return '-';
  if (typeof size === 'object') {
    if (size.width && size.height) return `${size.width} × ${size.height}`;
    return Object.values(size).join(' × ');
  }
  return String(size);
}

function toast(title, msg, type = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<b>${esc(title)}</b><span>${esc(msg || '')}</span>`;
  $('#toasts').appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity .3s';
    setTimeout(() => el.remove(), 300);
  }, type === 'err' ? 5200 : 3000);
}

let modalResolver = null;

/* ---------- 弹窗滚动锁：弹窗/登录/向导/抽屉打开时锁住背景 ----------
 * 手机上弹窗内容划不动（或划到头）时，触摸会链式滚动到背景总控制台。
 * 任一遮罩打开就把 body 固定在当前滚动位置，关闭后恢复原位置；
 * 弹窗内部滚动区在 CSS 里加 overscroll-behavior: contain，不再往外传。
 * 新手引导不锁 body（它要程序滚动定位高亮），靠遮罩 touch-action: none 防穿透；
 * 引导期间打开的抽屉也不锁，免得挡住引导的 scrollIntoView。 */
let _scrollLockY = null;
function syncScrollLock() {
  const tour = !!document.querySelector('.tour-mask');
  const locked = !!document.querySelector('.modal:not(.hide), #login:not(.hide), #wizard:not(.hide)')
    || (!tour && !!document.querySelector('#app.nav-open'));
  if (locked && _scrollLockY === null) {
    _scrollLockY = window.scrollY || 0;
    document.body.classList.add('scroll-locked');
    document.body.style.top = (-_scrollLockY) + 'px';
  } else if (!locked && _scrollLockY !== null) {
    const y = _scrollLockY;
    _scrollLockY = null;
    document.body.classList.remove('scroll-locked');
    document.body.style.top = '';
    window.scrollTo(0, y);
  }
}
new MutationObserver(syncScrollLock).observe(document.body, {
  subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden']
});
syncScrollLock();

/* 页面出错不要静默：弹出来，用户能截图给我定位 */
function reportPageError(msg) {
  try {
    if (!document.getElementById('toasts')) return;
    toast('页面出错了', String(msg || '未知错误').slice(0, 150), 'err');
  } catch {
    /* 连 toast 都挂的时候就别管了 */
  }
}
window.addEventListener('unhandledrejection', (ev) => {
  const r = ev && ev.reason;
  reportPageError((r && (r.message || r.error || r)) || '未知错误（详见控制台）');
});
window.addEventListener('error', (ev) => {
  if (!ev || !ev.message) return;
  reportPageError(ev.message);
});

function confirmDialog({ title = '确认操作', body = '', okText = '确认', danger = true }) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = body;
  const ok = $('#modalOk');
  ok.textContent = okText;
  ok.className = `btn ${danger ? 'danger' : 'primary'}`;
  $('#modal').classList.remove('hide');
  return new Promise((resolve) => {
    modalResolver = resolve;
  });
}
function closeModal(result) {
  $('#modal').classList.add('hide');
  if (modalResolver) {
    const r = modalResolver;
    modalResolver = null;
    r(result);
  }
}

/**
 * 自建输入框（替掉 window.prompt）。
 * 原因：面板常在内置浏览器/CEF 里跑，window.prompt 会被直接屏蔽成 null，
 * 于是「新建组」「改密码」「广播」这些功能点了完全没反应。
 * 返回：用户输入的非空字符串，或 null（取消）。
 */
function promptDialog({ title = '请输入', label = '', value = '', placeholder = '', okText = '确定', multiline = false, password = false } = {}) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = multiline
    ? `<label class="field"><span>${esc(label)}</span><textarea id="promptInput" rows="3" placeholder="${esc(placeholder)}">${esc(value)}</textarea></label>`
    : `<label class="field"><span>${esc(label)}</span><input id="promptInput" type="${password ? 'password' : 'text'}" value="${esc(value)}" placeholder="${esc(placeholder)}" autocomplete="off" /></label>`;
  const ok = $('#modalOk');
  ok.textContent = okText;
  ok.className = 'btn primary';
  $('#modal').classList.remove('hide');
  setTimeout(() => {
    const i = $('#promptInput');
    if (i) i.focus();
  }, 40);
  return new Promise((resolve) => {
    modalResolver = (yes) => {
      const i = $('#promptInput');
      const v = i ? String(i.value || '').trim() : '';
      resolve(yes && v ? v : null);
    };
  });
}

/* ---------- 选择文件夹：Windows 用系统对话框，Linux/无桌面用网页目录浏览器 ---------- */
async function pickFolderSmart(start, opts) {
  const scope = opts && opts.scope === 'root' ? 'root' : '';
  const plat = S.info && S.info.platform;
  if (plat === 'win32') {
    try {
      const r = await api('/api/dialog/pick-folder', { body: { start: start || '', scope } });
      if (r && r.ok) return r;
      if (r && r.code === 'OUT_OF_SCOPE') return r;
    } catch (e) {
      /* 原生对话框失败就退回网页目录浏览器 */
    }
  }
  return await browserPickFolder(start, scope);
}

function browserPickFolder(start, scope) {
  const isRoot = scope === 'root';
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'modal folder-modal';
    wrap.innerHTML = `
      <div class="modal-card folder-card">
        <h3>${isRoot ? '选择服务器根目录' : '选择文件夹'}</h3>
        <div class="fb-path mono" id="fbPath">读取中…</div>
        <div class="fb-inputrow">
          <input id="fbInput" class="mono" placeholder="${isRoot ? '输入要设为根目录的文件夹路径，回车跳转' : '输入服务器根目录里面的路径，回车跳转'}" autocomplete="off" />
          <button type="button" class="btn small" id="fbGo">前往</button>
        </div>
        <div class="mini muted" style="margin:-2px 0 2px">${isRoot ? '选一个文件夹作为服务器根目录，之后选版本 / 建实例 / 扫描都只能在这个文件夹里面。' : '只能在服务器根目录里面选，根目录外面的文件夹看不到也不能进入。'}</div>
        <div class="fb-quick" id="fbQuick"></div>
        <div class="fb-list" id="fbList"><div class="fb-empty muted">读取中…</div></div>
        <div class="fb-foot">
          <button type="button" class="btn ghost" id="fbCancel">取消</button>
          <button type="button" class="btn primary" id="fbPick">选择当前文件夹</button>
        </div>
      </div>`;
    document.body.appendChild(wrap);
    let info = null;
    const q = (sel) => wrap.querySelector(sel);
    const close = (val) => {
      wrap.remove();
      resolve(val || { ok: true, path: '' });
    };
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) close(null);
    });
    q('#fbCancel').onclick = () => close(null);
    const go = () => {
      const v = q('#fbInput').value.trim();
      if (v) load(v);
    };
    q('#fbGo').onclick = go;
    q('#fbInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        go();
      }
    });
    q('#fbPick').onclick = () => {
      if (info && info.path) close({ ok: true, path: info.path });
    };
    q('#fbQuick').addEventListener('click', (e) => {
      const b = e.target.closest('[data-go]');
      if (b) load(b.dataset.go);
    });
    q('#fbList').addEventListener('click', (e) => {
      const b = e.target.closest('[data-go]');
      if (b) load(b.dataset.go);
    });

    async function load(p, isRetry) {
      const list = q('#fbList');
      list.innerHTML = '<div class="fb-empty muted">读取中…</div>';
      const r = await api('/api/fs/list?path=' + encodeURIComponent(p || '') + (isRoot ? '&scope=root' : ''));
      if (r && r.code === 'OUT_OF_SCOPE' && r.startDir && !isRetry) {
        toast('超出范围', r.error || '这个目录不在服务器根目录里面', 'warn');
        return load(r.startDir, true);
      }
      if (!r || !r.ok) {
        list.innerHTML = `<div class="fb-empty fb-err">${esc((r && r.error) || '读取失败')}</div>`;
        return;
      }
      info = r;
      q('#fbPath').textContent = r.path;
      q('#fbInput').value = r.path;
      const chips = [];
      if (r.parent) chips.push(`<button type="button" class="fb-chip" data-go="${esc(r.parent)}">⬆ 上一级</button>`);
      (r.roots || []).forEach((x) => {
        const label = x.split(/[\\/]/).filter(Boolean).pop() || x;
        chips.push(`<button type="button" class="fb-chip" data-go="${esc(x)}" title="${esc(x)}">${esc(label)}</button>`);
      });
      if (r.startDir && r.startDir !== r.path && !(r.roots || []).includes(r.startDir)) chips.push(`<button type="button" class="fb-chip" data-go="${esc(r.startDir)}">${isRoot ? '当前根目录的上级' : '当前服务器目录'}</button>`);
      q('#fbQuick').innerHTML = chips.join('');
      const dirs = r.dirs || [];
      if (!dirs.length) {
        list.innerHTML = '<div class="fb-empty muted">下面没有子文件夹，可以直接点「选择当前文件夹」</div>';
        return;
      }
      list.innerHTML = dirs
        .map(
          (d) =>
            `<button type="button" class="fb-item" data-go="${esc(d.path)}">` +
            `<span class="fb-ico">📁</span><span class="fb-name">${esc(d.name)}</span>` +
            (d.server ? '<span class="fb-tag">服务端</span>' : '') +
            `<span class="fb-arrow">›</span></button>`
        )
        .join('');
      if (r.total > dirs.length) {
        list.insertAdjacentHTML('beforeend', `<div class="fb-empty muted">只显示前 ${dirs.length} 个，共 ${r.total} 个</div>`);
      }
    }
    load(start);
  });
}

async function api(path, opts = {}) {
  const init = { method: opts.method || 'GET', headers: {} };
  if (opts.body) {
    init.method = 'POST';
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  // 参观模式（没登录）：写请求在这儿就掐掉，不发出去（服务端还有一道 401 兜着）
  if (S.guest && init.method !== 'GET' && path !== '/api/login') {
    toast('参观模式', '现在只能看，不能改。点右上角「登录」输入面板密码后就能操作。', 'warn');
    return { ok: false, error: '参观模式：只能看，不能改', guest: true, needLogin: true };
  }
  // GET 瞬时 502/503/504（面板重启时反代回 HTML）自动重试，写操作不重试
  const attempts = init.method === 'GET' ? 3 : 1;
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    if (i) await new Promise((r) => setTimeout(r, 700 * i));
    let res;
    try {
      res = await fetch(path, init);
    } catch (err) {
      lastErr = { ok: false, error: '连不上面板后端（127.0.0.1:8791），可能面板被关掉了' };
      continue;
    }
    if (res.status === 401) {
      const data = await res.json().catch(() => null);
      // 参观中没登录：401 是正常的（这个接口要登录），安静返回，别弹「登录已过期」
      if (S.guest) return data || { ok: false, needLogin: true, error: '这个功能要登录后才能用' };
      // 登录接口自己返回的 401 是「密码不对」，把原话带给登录框
      if (path === '/api/login') return { ok: false, error: (data && data.error) || '面板密码不正确' };
      showLogin();
      return { ok: false, error: '登录已过期，请重新输入面板密码', needLogin: true };
    }
    const data = await res.json().catch(() => null);
    if (data) {
      // 保存类请求成功后清掉当前页面的输入草稿（草稿模块在文件末尾定义）
      if (init.method === 'POST' && data.ok && window.__plazaClearDraftsFor) window.__plazaClearDraftsFor(path);
      return data;
    }
    lastErr = { ok: false, error: `返回内容解析失败（HTTP ${res.status}）` };
    if (![502, 503, 504].includes(res.status)) return lastErr;
  }
  return lastErr || { ok: false, error: '请求失败' };
}

/* ------------------------------ 骨架 ------------------------------ */

const LOGIN_HINT_1 = '第一次用？启动面板的窗口里会打印临时密码，登录后会强制弹出设置你自己的密码，之后正常登录不再弹。没有密码也可以先点「参观模式」，各个页面都能看，只是不能改。';
const LOGIN_HINT_2 = '输入面板密码登录（启动面板的窗口里会打印）。只是看看的话，点下面「继续参观」关掉这个框。';

/* 返回主页地址：域名访问回主域名，IP 访问回同 IP 的 80 主页（校园网拦域名时也能退） */
function homeUrl() {
  const cfg = S.info && String(S.info.homeUrl || '').trim();
  if (cfg) return cfg;
  const h = location.hostname;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return 'http://' + h + ':80/';
  for (const pre of ['panel.', 'admin.', 'console.']) {
    if (h.startsWith(pre)) return location.protocol + '//' + h.slice(pre.length) + '/';
  }
  return location.origin + '/';
}

/* 第一次使用强制设置密码：只在还没设置过时弹，设完 panelPasswordSet=true，之后登录不再弹。
   参观模式不走这里；服务端同时只放行改密码等少数接口，绕不过去。 */
async function forceSetPasswordIfNeeded() {
  if (S.guest || !S.info || !S.info.mustSetPassword) return;
  await new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'modal';
    wrap.style.zIndex = '90';
    wrap.innerHTML = `<div class="modal-card" style="width:min(420px,calc(100vw - 24px));box-sizing:border-box">
      <h3>第一次使用，先设置你自己的密码</h3>
      <div class="modal-body">
        <p style="margin:0 0 12px">这是第一次使用面板。设置好你自己的密码后才能用其他功能；之后正常登录不会再弹。</p>
        <label class="field"><span>新密码（至少 4 位）</span><input id="forcePw1" type="password" autocomplete="new-password" /></label>
        <label class="field"><span>再输一次新密码</span><input id="forcePw2" type="password" autocomplete="new-password" /></label>
        <div class="mini err" id="forcePwErr" style="min-height:18px"></div>
      </div>
      <div class="modal-actions"><button class="btn primary" id="forcePwOk" type="button">设置密码并进入</button></div>
    </div>`;
    document.body.appendChild(wrap);
    const err = wrap.querySelector('#forcePwErr');
    const submit = async () => {
      const a = wrap.querySelector('#forcePw1').value;
      const b = wrap.querySelector('#forcePw2').value;
      if (a.length < 4) { err.textContent = '新密码至少 4 位'; return; }
      if (a !== b) { err.textContent = '两次输入的密码不一样'; return; }
      const btn = wrap.querySelector('#forcePwOk');
      btn.disabled = true;
      const r = await api('/api/password', { body: { password: a } });
      btn.disabled = false;
      if (!r.ok) { err.textContent = r.error || '没设置成功，再试一次'; return; }
      S.info.mustSetPassword = false;
      wrap.remove();
      resolve();
    };
    wrap.querySelector('#forcePwOk').addEventListener('click', submit);
    wrap.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    setTimeout(() => wrap.querySelector('#forcePw1').focus(), 50);
  });
  await refreshInfo();
}
function goHome() { location.href = homeUrl(); }

function showLogin() {
  $('#login').classList.remove('hide');
  $('#app').classList.add('hide');
  // 退出后清空密码框，别让刚才输的密码/残留内容还留在框里
  const pw0 = $('#loginPassword');
  if (pw0) pw0.value = '';
  const gb = $('#loginGuestBtn');
  if (gb) gb.textContent = '参观模式（不用密码）';
  const h = $('#loginHint');
  if (h) h.textContent = LOGIN_HINT_1;
  setTimeout(() => $('#loginPassword').focus(), 50);
  if (window.__plazaArmBack) window.__plazaArmBack();
}

/* ------------------------------ 参观模式（没登录，先看看界面） ------------------------------
 * 真正的保险在服务端：没登录时只放行只读接口，写接口一律 401 needLogin。
 * 前端这两下只是让界面看起来对、别让人白点半天：
 *   1) api() 里先拦一道，写请求根本发不出去，立刻给提示；
 *   2) 页面里「会改东西」的按钮（危险/主操作按钮、输入框）点了直接提示。
 * 导航、翻页、查看详情这类纯看的按钮照常能点，不然就"看不了各个界面"了。
 */
function applyGuest(on) {
  S.guest = !!on;
  document.body.classList.toggle('visit-mode', S.guest);
  const bar = $('#visitBar');
  if (bar) bar.hidden = !S.guest;
  const loginBtn = $('#guestLoginBtn');
  if (loginBtn) loginBtn.hidden = !S.guest;
  // 参观中没登录，「退出面板」没意义（退的本来就是没登录的状态），藏起来换成右上角「登录」
  const logout = $('#logoutBtn');
  if (logout) logout.hidden = S.guest;
  // 顶栏的「退出面板」：登录了才显示（手机端顶栏就能直接退出，不用去开左侧抽屉）
  const logoutTop = $('#logoutTop');
  if (logoutTop) logoutTop.hidden = S.guest;
}

/* 参观中点了「登录」（顶栏 / 横幅 / 被拦的按钮）：把登录框盖上来，后面的页面先留着 */
function openLoginOverlay() {
  const gb = $('#loginGuestBtn');
  if (gb) gb.textContent = '继续参观（先不登录）';
  const h = $('#loginHint');
  if (h) h.textContent = LOGIN_HINT_2;
  $('#login').classList.remove('hide');
  setTimeout(() => $('#loginPassword').focus(), 50);
}

function closeLoginOverlay() {
  $('#login').classList.add('hide');
  const gb = $('#loginGuestBtn');
  if (gb) gb.textContent = '参观模式（不用密码）';
  const h = $('#loginHint');
  if (h) h.textContent = LOGIN_HINT_1;
}

/* 参观模式下，页面里会改东西的控件先挡一下（纯看的按钮不挡） */
document.addEventListener('click', (e) => {
  if (!S.guest) return;
  const t = e.target;
  if (!t || !t.closest) return;
  if (t.closest('#visitBar, #login, .topbar, .sidebar, #toasts')) return;
  if (t.closest('[data-visit-allow]')) return;
  const hit = t.closest('.btn.danger, .btn.primary, input, select, textarea, a[href^="/api/"], [data-visit-deny]');
  if (!hit || !hit.closest('#view, #modal')) return;
  // 确认框的「取消」永远能用，别把人卡死在弹窗里
  if (hit.id === 'modalCancel') return;
  e.preventDefault();
  e.stopPropagation();
  toast('参观模式', '现在只能看，不能改。点右上角「登录」输入面板密码后就能操作。', 'warn');
}, true);


async function boot() {
  const info = await api('/api/info');
  S.info = info;
  if (info.needsLogin) {
    // 上次是参观模式：挂后台/重开页面直接续参观，不再弹登录页
    let wasGuest = false;
    try { wasGuest = localStorage.getItem('plaza.guest') === '1'; } catch {}
    if (wasGuest) return enterApp(true);
    return showLogin();
  }
  await enterApp(false);
}

/* 进主界面。guest=true 表示没登录、只是参观：各页能看，改东西的按钮会被拦下并提示登录。 */
async function enterApp(guest) {
  $('#login').classList.add('hide');
  $('#app').classList.remove('hide');
  applyGuest(!!guest);
  // 先问清是轻量版还是完整版，轻量版没有 AI 引擎，就别把 AI 入口摆出来让人点了报错
  try {
    const ed = await api('/api/edition');
    S.edition = ed.edition === 'lite' ? 'lite' : 'full';
  } catch {
    S.edition = 'full';
  }
  // 轻量版把这些卡片直接收起来（CSS 里按 body.edition-lite 隐藏）
  document.body.classList.toggle('edition-lite', S.edition === 'lite');
  hydrateIcons();
  renderNav();
  // 侧栏底部那颗状态徽标：点一下直接去控制台，省得新手找不到启动按钮
  const mb = $('#modeBadge');
  if (mb && !mb.dataset.bound) {
    mb.dataset.bound = '1';
    mb.style.cursor = 'pointer';
    mb.title = '点一下去控制台';
    mb.addEventListener('click', () => {
      location.hash = '#/console';
    });
  }
  // 右上角「新手引导」：随时重开，不再问
  const tourBtn = $('#tourBtn');
  if (tourBtn && !tourBtn.dataset.bound) {
    tourBtn.dataset.bound = '1';
    tourBtn.addEventListener('click', () => {
      if (window.PlazaTour) window.PlazaTour.start();
    });
  }
  // 右上角「登录」/ 横幅「登录」：参观中随时可以输入密码登录
  const guestLogin = $('#guestLoginBtn');
  if (guestLogin && !guestLogin.dataset.bound) { guestLogin.dataset.bound='1'; guestLogin.addEventListener('click', () => openLoginOverlay()); }
  const visitLogin = $('#visitLogin');
  if (visitLogin && !visitLogin.dataset.bound) { visitLogin.dataset.bound='1'; visitLogin.addEventListener('click', () => openLoginOverlay()); }
  await forceSetPasswordIfNeeded();
  await loadState();
  if (!location.hash) {
    let last = '';
    try {
      last = localStorage.getItem('plaza.route') || '';
    } catch {
      last = '';
    }
    const valid = !!last && NAV.some((n) => n.id === last);
    location.hash = '#/' + (valid && !(S.edition === 'lite' && last === 'chat') ? last : 'console');
  }
  render();
  if (window.__plazaArmBack) window.__plazaArmBack();
  startPolling();
  loadUpdateBadge();
  loadPanelAddr();
  maybeWizard();
  warnIfLanOpen();
  if (window.PlazaTour) window.PlazaTour.maybeStart();
  if (guest) {
    setTimeout(() => toast('参观模式', '现在没登录，各个页面都能先看看，但不能改。想动手点右上角「登录」。'), 700);
  }
}

/**
 * 顶栏那颗「远程 192.168.x.x:8791」—— 手机 / 另一台电脑就靠这个地址开面板。
 * 面板只绑 127.0.0.1 时如实说「本机」，点一下直接带到设置页去放开，不假装能远程。
 */
async function loadPanelAddr() {
  const btn = $('#remoteAddr');
  if (!btn) return;
  let r;
  try {
    r = await api('/api/net/lan');
  } catch {
    return;
  }
  if (!r || !r.ok) return;
  const lh = location.hostname;
  const viaLoopback = !lh || lh === '127.0.0.1' || lh === 'localhost' || lh === '::1' || lh === '[::1]';
  const best = !viaLoopback && /^https?:$/.test(location.protocol)
    ? location.origin
    : (r.panelUrls && r.panelUrls[0]) || (r.best ? `http://${r.best.ip}:${r.panelPort}` : '');
  if (!best) {
    btn.hidden = true;
    return;
  }
  const hostPort = best.replace(/^https?:\/\//, '');
  btn.hidden = false;
  btn.dataset.url = best;
  btn.dataset.lan = r.panelLan ? '1' : '';
  btn.textContent = (r.panelLan ? '远程 ' : '本机 ') + hostPort;
  btn.classList.toggle('ok', !!r.panelLan);
  btn.classList.toggle('warn', !r.panelLan);
  btn.title = r.panelLan
    ? `手机 / 另一台电脑打开：${best}（点一下复制）`
    : `面板只绑在 127.0.0.1，别的设备打不开。点一下去设置里放开到局域网。`;
  if (!btn.dataset.bound) {
    btn.dataset.bound = '1';
    btn.addEventListener('click', async () => {
      if (!btn.dataset.lan) {
        toast('远程还进不来', '面板只监听本机。设置 → 面板安全 → 监听范围改成「整个局域网」，重启面板生效。', 'err');
        location.hash = '#/settings';
        return;
      }
      const u = btn.dataset.url || '';
      const okCopy = await copyText(u);
      okCopy ? toast('已复制远程地址', u) : toast('复制被浏览器挡了', u, 'err');
    });
  }
}

function visibleNav() {
  // 分组标题和分隔符本身也要渲染，其余照原样
  return NAV.filter((n) => n.group || n.sep || true);
}

function renderNav() {
  const nav = visibleNav();
  $('#nav').innerHTML =
    nav.map((n) =>
      n.group
        ? `<div class="nav-group">${n.group}</div>`
        : n.sep
        ? '<div class="nav-sep"></div>'
        : `<a class="nav-item" data-route="${n.id}" href="#/${n.id}" title="${esc(n.title)}"><span class="ico">${icon(n.ico)}</span><span>${n.title}</span></a>`
    ).join('');
  const active = ((location.hash || '#/console').replace('#/', '').split('?')[0] || 'console').split('/')[0];
  S.route = nav.some((n) => n.id === active) ? active : 'console';
  $$('.nav-item').forEach((a) => a.classList.toggle('active', a.dataset.route === S.route));
  const meta = nav.find((n) => n.id === S.route) || nav[0];
  $('#pageTitle').textContent = meta.title;
  // P3-1/P3-3：任何一页都要能立刻回答「我现在管的是哪台」，点一下跳总控制台
  const scope = $('#scopePill');
  if (scope) {
    const list = (S.info && S.info.servers) || [];
    const act = list.find((s) => s.id === (S.info && S.info.activeServer)) || list[0] || null;
    if (act) {
      scope.textContent = `${act.name || act.id} · ${act.type === 'vanilla' ? '原版' : 'TShock'} ${act.port || ''}`;
      scope.classList.toggle('gold', act.type === 'vanilla');
    } else {
      const t = (S.info && S.info.tshock) || {};
      scope.textContent = `TShock · ${t.serverPort || 7777}`;
      scope.classList.remove('gold');
    }
    scope.style.cursor = 'pointer';
    scope.title = '点一下直接切换服务器（不跳转）';
    scope.onclick = () => {
      if(scope.querySelector('select'))return;
      const cur=scope.textContent; scope.innerHTML='';
      const sel=document.createElement('select'); sel.className='srv-select';
      list.forEach(x=>{const o=document.createElement('option');o.value=x.id;o.textContent=`${x.name||x.id} · ${x.type==='vanilla'?'原版':'TShock'} ${x.port||''}`;if(act&&x.id===act.id)o.selected=true;sel.appendChild(o);});
      sel.onclick=(ev)=>ev.stopPropagation(); sel.onblur=()=>{scope.textContent=cur;};
      scope.appendChild(sel); sel.focus();
    };
  }
  $('#pageSub').textContent = meta.sub;
}

async function loadState() {
  const r = await api('/api/state');
  if (!r.ok) {
    toast('读取状态失败', r.error, 'err');
    updateBadges();
    return;
  }
  S.state = r;
  updateBadges();
}

function updateBadges() {
  const st = S.state || {};
  const mode = st.mode || (S.info && S.info.mode) || 'live';
  const badge = $('#modeBadge');
  if (mode === 'demo') {
    badge.className = 'mode-badge demo';
    badge.textContent = '演示模式 · 数据是假的';
  } else if (st.conn && st.conn.connected) {
    badge.className = 'mode-badge live';
    badge.textContent = `已连接 · ${st.conn.latency !== null && st.conn.latency !== undefined ? st.conn.latency + 'ms' : '在线'}`;
  } else {
    badge.className = 'mode-badge';
    badge.textContent = '未连接服务器';
  }

  const pill = $('#connPill');
  if (mode === 'demo') {
    pill.className = 'pill warn';
    pill.textContent = '演示数据';
  } else if (st.conn && st.conn.connected) {
    pill.className = 'pill ok';
    pill.textContent = `TShock ${(S.info && S.info.tshock && S.info.tshock.host) || ''}:${(S.info && S.info.tshock && S.info.tshock.restPort) || ''}`;
  } else {
    pill.className = 'pill bad';
    pill.textContent = 'TShock 未连接';
    const rawErr = (st.conn && st.conn.error) || '';
    pill.title = /fetch failed|ECONNREFUSED/i.test(rawErr)
      ? '服务器没开，或者 REST 端口（7878）没开。去「控制台」点启动服务器。'
      : rawErr || '服务器没开，或者 REST 端口没开';
  }
}

function startPolling() {
  if (S.timer) clearInterval(S.timer);
  const ms = (S.info && S.info.pollMs) || 5000;
  S.timer = setInterval(async () => {
    if (document.hidden) return;
    // 只刷新总览页的“活数据”。以前这里对所有页面调用 render()，
    // 等于每 5 秒把整页 DOM 拆了重建一次，看起来就是页面在闪。
    if (S.route !== 'console') return;
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    await loadState();
    updatePlazaLive(S.state || {});
  }, ms);
}

/* ------------------------------ 路由 ------------------------------ */

/**
 * 总览页的“活数据”局部刷新：只改数字和标签，不重建 DOM。
 * 这样自动轮询不会再让页面一闪一闪。
 */
/** 当前实例的对外端口（7777/7779 这种；TShock REST 自己报的 status.port 可能是内网后端端口 6777，不能直接给玩家看） */
function activeGamePort() {
  const info = S.info || {};
  const list = info.servers || [];
  const act = list.find((x) => x.id === info.activeServer) || list.find((x) => x.active) || null;
  return act ? Number(act.port) || 0 : 0;
}

function updatePlazaLive(st) {
  const status = st.status || {};
  const world = st.world || {};

  const conn = document.getElementById('liveConn');
  const on = !!(st.conn && st.conn.connected);
  const srvRunning = !!(S.proc && S.proc.running);
  if (conn) {
    conn.className = `tag ${on ? 'green' : 'red'}`;
    conn.textContent = on ? '● 运行中' : '● 未连接';
    const lv = document.getElementById('heroLive');
    if (lv) lv.hidden = !on;
  }
  // 标题和世界那行也要跟着轮询更新：开服那 20 秒里 REST 是后通的，
  // 只在首屏渲染一次会永远停在「正在读取世界状态」。
  const title = document.getElementById('heroTitle');
  if (title) {
    title.textContent = world.name || status.name || (on ? '服务器正在运行' : srvRunning ? '正在读取世界状态' : '服务器还没启动');
  }
  const wrow = document.getElementById('heroWorld');
  if (wrow) {
    wrow.textContent = on
      ? `世界：${world.name || status.world || '未知'} · 端口 ${activeGamePort() || status.port || '-'}`
      : srvRunning
        ? '进程已经在跑了，正在等它把 REST 接口打开（一般要 20 秒左右）'
        : '服务器没跑，所以下面没有世界 / 时间 / 在线人数这些实时数据';
  }
  const ptag = document.getElementById('livePlayersTag');
  if (ptag) {
    const n = status.playercount !== undefined && status.playercount !== null ? status.playercount : 0;
    ptag.textContent = `在线 ${n} / ${status.maxplayers || '?'}`;
  }
  const day = document.getElementById('liveDay');
  if (day) {
    const night = world.daytime === false;
    day.className = `tag ${night ? 'purple' : 'gold'}`;
    day.textContent = night ? '夜晚' : '白天';
  }
  const blood = document.getElementById('liveBlood');
  if (blood) {
    blood.className = `tag ${world.bloodmoon ? 'red' : ''}`;
    blood.textContent = world.bloodmoon ? '血月' : '无血月';
  }
  const tb = document.getElementById('liveTimeBar');
  if (tb) {
    const html = timeBar(world.time);
    if (tb.dataset.sig !== html) {
      tb.innerHTML = html;
      tb.dataset.sig = html;
    }
  }
  const grid = document.getElementById('livePlayerGrid');
  if (grid) {
    const ps = normalizePlayers(status.players);
    const sig = ps.map((p) => p.name).join('|');
    if (grid.dataset.sig !== sig) {
      grid.innerHTML = ps.length ? ps.map(playerCard).join('') : '<div class="empty">现在没有人在线</div>';
      grid.dataset.sig = sig;
    }
  }
  const infill = document.getElementById('liveStatPlayers');
  if (infill) {
    const n = status.playercount !== undefined && status.playercount !== null ? status.playercount : 0;
    infill.innerHTML = `${esc(n)}<small> / ${esc(status.maxplayers || '?')} 人</small>`;
  }
}

/* 「命令发给谁」提示条：所有会往服务器发指令的地方都挂一条，避免多实例时点错服 */
function activeServerInfo() {
  const list = (S.info && S.info.servers) || [];
  const act = list.find((s) => s.id === ((S.info && S.info.activeServer) || '')) || list[0] || null;
  const t = (S.info && S.info.tshock) || {};
  if (act) {
    return {
      id: act.id || '',
      name: act.name || act.id || 'TShock',
      type: act.type === 'vanilla' ? 'vanilla' : 'tshock',
      port: act.port || (act.type === 'vanilla' ? 7778 : t.serverPort || 7777),
      running: !!act.running
    };
  }
  return { id: '', name: 'TShock', type: 'tshock', port: t.serverPort || 7777, running: false };
}

function cmdTargetBar(label) {
  const a = activeServerInfo();
  const kind = a.type === 'vanilla' ? '原版' : 'TShock';
  return `<div class="cmd-target">
    <span class="ct-k">${esc(label || '命令发往')}</span>
    <span class="ct-srv"><span class="ct-dot${a.running ? ' on' : ''}"></span><b>${esc(a.name)}</b><span class="ct-kind">${kind}</span><span class="ct-port mono">端口 ${esc(String(a.port))}</span></span>
    <select class="srv-select" title="直接切换服务器，不跳转">${((S.info&&S.info.servers)||[]).map(x=>`<option value="${esc(x.id)}" ${x.id===a.id?'selected':''}>${esc(x.name||x.id)} · ${x.type==='vanilla'?'原版':'TShock'} ${esc(String(x.type==='vanilla'?x.port:x.port))}</option>`).join('')}</select>
  </div>`;
}


function serverSelectorBar(label){
  const list=(S.info&&S.info.servers)||[]; const act=activeServerInfo();
  return `<div class="cmd-target" style="margin-bottom:12px"><span class="ct-k">${esc(label||'服务器')}</span><select class="srv-select" style="min-width:220px">${list.map(x=>`<option value="${esc(x.id)}" ${x.id===act.id?'selected':''}>${esc(x.name||x.id)} · ${x.type==='vanilla'?'原版':'TShock'} ${esc(String(x.port))}</option>`).join('')}</select></div>`;
}
document.addEventListener('change', async (e)=>{
  if(!e.target.classList||!e.target.classList.contains('srv-select')) return;
  const r=await api('/api/servers/active',{body:{id:e.target.value}});
  if(!r.ok) return toast('切不过去',r.error,'err');
  if(S.info)S.info.activeServer=e.target.value; S.state=null; S.invPlayer=null; S.groupSelected=null; await loadState(); render(true);
});

document.addEventListener('click', (e) => {
  const sw = e.target.closest && e.target.closest('[data-goto-console]');
  if (sw) {
    e.preventDefault();
    location.hash = '#/console';
  }
});

function snapshotViewState() {
  const view = $('#view');
  const inputs = {};
  if (view) view.querySelectorAll('input[id],select[id],textarea[id]').forEach((el) => {
    if (el.type === 'password' || el.type === 'file') return;
    inputs[el.id] = { value: el.value, checked: !!el.checked };
  });
  const ae = document.activeElement;
  return {
    scrollY: window.scrollY || 0,
    inputs,
    focusId: ae && ae.id && view && view.contains(ae) ? ae.id : '',
    selStart: ae && typeof ae.selectionStart === 'number' ? ae.selectionStart : null,
    selEnd: ae && typeof ae.selectionEnd === 'number' ? ae.selectionEnd : null
  };
}
function restoreViewState(snap) {
  if (!snap) return;
  const view = $('#view');
  if (view) Object.keys(snap.inputs).forEach((id) => {
    const el = document.getElementById(id);
    if (!el || !view.contains(el)) return;
    const saved = snap.inputs[id];
    if (el.type === 'checkbox' || el.type === 'radio') el.checked = saved.checked;
    else if (el.value !== saved.value && saved.value !== '') el.value = saved.value;
  });
  if (snap.focusId) {
    const el = document.getElementById(snap.focusId);
    if (el) {
      el.focus({ preventScroll: true });
      try { if (snap.selStart !== null && el.setSelectionRange) el.setSelectionRange(snap.selStart, snap.selEnd); } catch {}
    }
  }
  window.scrollTo(0, snap.scrollY);
}

let _renderSeq = 0;
async function render(silent) {
  const seq = ++_renderSeq;
  renderNav();
  // 每次渲染换一个新的 view 节点，顺手把上一页绑定的事件监听全部丢掉，
  // 避免反复渲染后同一个按钮被触发好几次。
  const old = $('#view');
  const snap = silent ? snapshotViewState() : null;
  const fresh = old.cloneNode(false);
  old.replaceWith(fresh);
  const view = fresh;
  // 静默刷新：旧内容先留着当占位，新数据回来再整块换掉，不闪「加载中」、不跳滚动位置
  if (silent) view.innerHTML = old.innerHTML;
  else view.innerHTML = '<div class="empty"><span class="spinner"></span> 加载中…</div>';
  try {
    const done = await (async () => { switch (S.route) {
      case 'plaza': return await renderConsole(view); // 开服台已并入总控制台，老书签照样能开
      case 'store': return await renderStore(view);
      case 'plugins': return await renderPlugins(view);
      case 'diagnose': return await renderDiagnose(view);
      case 'world': return await renderWorld(view);
      case 'players': return await renderPlayers(view);
      case 'inventory': return await renderInventory(view);
      case 'accounts': return await renderAccounts(view);
      case 'groups': return await renderGroups(view);
      case 'bans': return await renderBans(view);
      case 'files': return await renderFiles(view);
      case 'console': return await renderConsole(view);
      case 'library': return await renderLibrary(view);
      case 'chat': return await renderChat(view);
      // 老书签 #/vanilla ：原版服务器已经并进「总控制台」，照样能打开
      case 'vanilla': return await renderConsole(view);
      case 'commands': return await renderCommands(view);
      case 'settings': return await renderSettings(view);
      default: return await renderConsole(view);
    } })();
    if (seq !== _renderSeq) return done; // 已切到别的页，旧渲染结果作废，别把滚动/输入恢复到新页
    if (snap) restoreViewState(snap);
    return done;
  } catch (err) {
    if (seq === _renderSeq) view.innerHTML = `<div class="empty">页面渲染出错：${esc(err.message)}</div>`;
  }
}

window.addEventListener('hashchange', () => {
  // 关窗/崩溃后重开回到上次那一页（P4-2）。存 route 不存滚动位置，够用且不会跳。
  try {
    const r = (location.hash || '').replace('#/', '').split('?')[0];
    if (r) localStorage.setItem('plaza.route', r);
  } catch {
    /* 隐私模式下写不了就算 */
  }
  render();
});
/* ---------- 卡片折叠：点卡片标题收起/展开，状态记在 localStorage ---------- */
const CARD_COLLAPSE_KEY = 'plaza.collapsedCards';
function cardCollapseMap() {
  try {
    const m = JSON.parse(localStorage.getItem(CARD_COLLAPSE_KEY) || '{}');
    return m && typeof m === 'object' ? m : {};
  } catch {
    return {};
  }
}
function cardHeaderEl(card) {
  for (const el of card.children) {
    if (el.tagName === 'H3') return el;
    if (el.classList && el.classList.contains('detect-head')) {
      const h = el.querySelector('h3');
      if (h) return h;
    }
  }
  return null;
}
function applyCardCollapse() {
  const map = cardCollapseMap();
  const route = (typeof S !== 'undefined' && S && S.route) || '';
  document.querySelectorAll('.card').forEach((card) => {
    if (card.dataset.cColReady === '1') return;
    const h3 = cardHeaderEl(card);
    if (!h3) return;
    const clone = h3.cloneNode(true);
    clone.querySelectorAll('.sub,button').forEach((x) => x.remove());
    const title = (clone.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!title) return;
    const key = route + '|' + title;
    card.dataset.cColReady = '1';
    card.dataset.cKey = key;
    h3.classList.add('c-toggle');
    h3.setAttribute('role', 'button');
    h3.setAttribute('tabindex', '0');
    h3.setAttribute('title', '点一下收起 / 展开');
    if (map[key]) card.classList.add('is-collapsed');
  });
}
let cardColTimer = null;
function scheduleCardCollapse() {
  if (cardColTimer) return;
  cardColTimer = setTimeout(() => {
    cardColTimer = null;
    try { applyCardCollapse(); } catch {}
  }, 60);
}
document.addEventListener('click', (e) => {
  const h3 = e.target && e.target.closest && e.target.closest('h3.c-toggle');
  if (!h3) return;
  if (e.target.closest('button,a,input,select,label')) return;
  const card = h3.closest('.card');
  if (!card || !card.dataset.cKey) return;
  const collapsed = card.classList.toggle('is-collapsed');
  const map = cardCollapseMap();
  if (collapsed) map[card.dataset.cKey] = 1;
  else delete map[card.dataset.cKey];
  try { localStorage.setItem(CARD_COLLAPSE_KEY, JSON.stringify(map)); } catch {}
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const h3 = e.target && e.target.closest && e.target.closest('h3.c-toggle');
  if (!h3) return;
  e.preventDefault();
  h3.click();
});
if (typeof MutationObserver === 'function') {
  try {
    const cardObs = new MutationObserver((muts) => {
      // 只在新增节点含卡片时才扫：日志流/轮询每秒改 DOM，全量扫卡片白耗 CPU
      for (const m of muts) for (const n of m.addedNodes) {
        if (n.nodeType === 1 && (n.classList.contains('card') || (n.querySelector && n.querySelector('.card')))) { scheduleCardCollapse(); return; }
      }
    });
    cardObs.observe(document.body, { childList: true, subtree: true });
  } catch {}
}
scheduleCardCollapse();

let _softRefreshing = false;
async function softRefresh() {
  if (_softRefreshing) return;
  _softRefreshing = true;
  const btn = $('#refreshBtn');
  if (btn) { btn.disabled = true; btn.classList.add('refreshing'); }
  try {
    await refreshInfo();
    await loadState();
    await render(true);
    toast('已刷新', '状态已重新拉取');
  } finally {
    _softRefreshing = false;
    if (btn) { btn.disabled = false; btn.classList.remove('refreshing'); }
  }
}
$('#refreshBtn').addEventListener('click', softRefresh);
// 切语言后装备名等要跟着换：只静默重绘当前页，不整页刷新
document.addEventListener('plaza:lang', async () => {
  await ensureItemNames();
  if (S.route === 'inventory' || S.route === 'players') render(true);
});

/* 字号调节：屏幕小/坐得远的时候按 A+ 放大，存 localStorage 下次还记得
   注意：写 zoom 的必须是 documentElement（html），不能是 body。
   写在 body 上会让整页变成一张被缩放的图层，文字重新采样后发虚；
   写在 html 上是布局级缩放，Chromium 会按新尺寸重新栅格化，字是清的。
   另外最小只到 100%：缩小只会更难读，没必要。 */
const ZOOM_KEY = 'plaza.zoom';
const ZOOM_MIN = 1;
const ZOOM_MAX = 1.5;
function applyZoom(z) {
  const v = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z * 10) / 10));
  const el = document.documentElement;
  if (v === 1) el.style.removeProperty('zoom');
  else el.style.zoom = String(v);
  try {
    localStorage.setItem(ZOOM_KEY, String(v));
  } catch {
    /* 无痕模式忽略 */
  }
  return v;
}
try {
  const saved = Number(localStorage.getItem(ZOOM_KEY) || 1);
  if (saved && saved !== 1) applyZoom(saved);
} catch {
  /* ignore */
}
$('#zoomIn').addEventListener('click', () => {
  const cur = Number(document.documentElement.style.zoom || 1);
  toast('字号', `已放大到 ${Math.round(applyZoom(cur + 0.1) * 100)}%`);
});
$('#zoomOut').addEventListener('click', () => {
  const cur = Number(document.documentElement.style.zoom || 1);
  toast('字号', `已缩小到 ${Math.round(applyZoom(cur - 0.1) * 100)}%`);
});

/* 主题切换：白天模式（白底黑字） / 夜间模式（灰底白字），选择会记住 */
const THEME_KEY = 'plaza.theme';
function applyTheme(mode) {
  const day = mode !== 'night';
  document.body.classList.toggle('theme-light', day);
  document.body.classList.toggle('theme-dark', !day);
  const btn = $('#themeBtn');
  if (btn) {
    const lab = $('#themeLabel');
    if (lab) lab.textContent = day ? '夜间' : '白天';
    else btn.textContent = day ? '夜间' : '白天';
    const ic = btn.querySelector('.btn-ic');
    if (ic) ic.innerHTML = icon(day ? 'moon' : 'sun');
    btn.title = day ? '切换到夜间模式（灰底白字）' : '切换到白天模式（白底黑字）';
  }
  try {
    localStorage.setItem(THEME_KEY, day ? 'day' : 'night');
  } catch {
    /* 无痕模式忽略 */
  }
}
let savedTheme = 'night';
try {
  const kept = localStorage.getItem(THEME_KEY);
  savedTheme = kept === 'day' ? 'day' : 'night';
} catch {
  savedTheme = 'day';
}
applyTheme(savedTheme);
$('#themeBtn').addEventListener('click', () => {
  const isDay = document.body.classList.contains('theme-light');
  applyTheme(isDay ? 'night' : 'day');
  toast('主题', isDay ? '已切到夜间模式 · 灰底白字' : '已切到白天模式 · 白底黑字');
});

/* ------------------------------ 广场 ------------------------------ */

/* ------------------------------ 自动环境自检 ------------------------------ */

const DETECT = { data: null, error: '', loading: false, at: 0 };
const DETECT_ICON = { ok: '✓', warn: '!', fail: '✕', skip: '·' };
const DETECT_WORD = { ok: '正常', warn: '注意', fail: '有问题', skip: '跳过' };

/** 修复动作 → 一句人话 + 行为 */
const DETECT_FIX = {
  'enable-rest': { label: '一键开启 REST', act: 'enable-rest' },
  'start-server': { label: '去控制台启动', act: 'go-console' },
  connect: { label: '去填账号密码', act: 'go-settings' },
  'refresh-token': { label: '重新取令牌', act: 'refresh-token' },
  backup: { label: '立即备份', act: 'backup' },
  'create-world': { label: '新建世界', act: 'go-console' },
  settings: { label: '去设置路径', act: 'go-settings' },
  password: { label: '改面板密码', act: 'go-settings' }
};

async function loadDetect(force) {
  if (DETECT.loading && !force) return;
  DETECT.loading = true;
  renderDetect();
  let r;
  try {
    r = await api('/api/detect/auto');
  } catch (err) {
    r = { ok: false, error: err.message };
  }
  DETECT.loading = false;
  DETECT.at = Date.now();
  if (r && r.ok) {
    DETECT.data = r;
    DETECT.error = '';
  } else {
    DETECT.error = (r && r.error) || '检测失败';
  }
  renderDetect();
}

function renderDetect() {
  const box = $('#detectBox');
  if (!box) return;
  const d = DETECT.data;

  if (DETECT.loading && !d) {
    box.innerHTML = `<div class="card detect"><h3><span class="dot"></span>环境自检 <span class="sub">自动跑一遍</span></h3>
      <div class="mini muted"><span class="spinner"></span> 正在检查服务器目录、REST、端口、存档…</div></div>`;
    return;
  }
  if (DETECT.error && !d) {
    box.innerHTML = `<div class="card detect"><h3><span class="dot"></span>环境自检</h3>
      <div class="note danger">检测没跑起来：${esc(DETECT.error)}</div>
      <button class="btn small" data-dact="redo">重新检测</button></div>`;
    return;
  }
  if (!d) return;

  const tone = d.counts.fail ? 'red' : d.counts.warn ? 'gold' : 'green';
  const headline = d.counts.fail
    ? `${d.counts.fail} 项需要处理`
    : d.counts.warn
    ? `${d.counts.warn} 项建议优化`
    : '一切正常，可以开服';

  const rows = d.items
    .map((it) => {
      const fix = it.fix && DETECT_FIX[it.fix] ? DETECT_FIX[it.fix] : null;
      return `<div class="drow ${esc(it.status)}">
        <span class="dico">${DETECT_ICON[it.status] || '·'}</span>
        <span class="dlabel">${esc(it.label)}</span>
        <span class="ddetail">${esc(it.detail)}</span>
        ${fix ? `<button class="btn small ghost dfix" data-dact="${esc(fix.act)}">${esc(fix.label)}</button>` : ''}
      </div>`;
    })
    .join('');

  box.innerHTML = `<div class="card detect">
    <div class="detect-head">
      <h3><span class="dot"></span>环境自检 <span class="sub">打开面板自动跑一遍，不用手点</span></h3>
      <div class="detect-sum">
        <span class="dscore ${tone}">${d.score}<small>分</small></span>
        <span class="mini muted">${esc(headline)} · ${DETECT.at ? new Date(DETECT.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : ''}</span>
        <button class="btn small ghost" data-dact="redo">重新检测</button>
      </div>
    </div>
    <div class="dlist">${rows}</div>
  </div>`;
}

/** 自检卡上的按钮 */
async function onDetectAction(act) {
  if (act === 'redo') return loadDetect(true);
  if (act === 'go-console') {
    location.hash = '#/console';
    return;
  }
  if (act === 'go-settings') {
    location.hash = '#/settings';
    return;
  }
  if (act === 'backup') {
    const r = await api('/api/backups/create', { body: {} });
    if (r.ok) {
      toast('备份完成', '存档已经打包好了');
      loadDetect(true);
    } else toast('备份失败', r.error || '未知错误', 'err');
    return;
  }
  if (act === 'refresh-token') {
    const r = await api('/api/tshock/refresh', { body: {} });
    if (r.ok) {
      toast('令牌已更新', '面板重新连上了服务器');
      loadDetect(true);
    } else toast('更新失败', r.error || '服务器可能没在跑', 'err');
    return;
  }
  if (act === 'enable-rest') {
    const ok = await confirmDialog({
      title: '开启 REST 接口',
      body: `<p>会修改 <code>tshock/config.json</code>，把 <code>RestApiEnabled</code> 改成 true（改前自动备份）。</p>
             <p class="mini muted">改完必须重启服务器才生效。面板托管的服务器可以直接在控制台停服再启动。</p>`,
      okText: '改配置'
    });
    if (!ok) return;
    const r = await api('/api/tshock/enable-rest', { body: {} });
    if (r.ok) {
      toast('改好了', '重启服务器后生效');
      loadDetect(true);
    } else toast('改失败', r.error || '未知错误', 'err');
  }
}

async function renderPlaza(view) {
  if (!S.state) await loadState();
  const st = S.state || {};
  const status = st.status || {};
  const world = st.world || {};
  const players = normalizePlayers(status.players);
  const files = st.files || {};
  // 单独的进程状态：总览页要直接给「启动服务器」入口，不然新手在总览页找不到
  let proc = null;
  try {
    const pr = await api('/api/server/proc');
    if (pr.ok) proc = pr.data;
  } catch {
    /* 拿不到就不显示开关 */
  }
  S.proc = proc;
  const srvRunning = !!(proc && proc.running);
  const srvWorlds = (proc && proc.worldList) || [];
  const startWorld = (world.name || (srvWorlds[0] && srvWorlds[0].name) || '') + '';
  // 真的拿到了服务器状态才算「活着」：进程在跑但 REST 没连上不算
  const live = !!(st.conn && st.conn.connected);

  /* ---- 首页只回答三个问题：我现在是什么状态、我该点哪、朋友该填什么 ---- */
  const hasDir = !!(S.info && S.info.tshock && S.info.tshock.dir);
  const hasWorld = !!(world.name || status.world || srvWorlds.length);
  const startedAt = (proc && proc.startedAt) || (proc && proc.since) || 0;
  const upMin = startedAt ? Math.max(0, Math.round((Date.now() - Number(startedAt)) / 60000)) : 0;

  let nextTitle = '';
  let nextBody = '';
  let nextAct = '';
  if (!hasDir) {
    nextTitle = '先告诉面板服务端在哪';
    nextBody = '设置里选中包含 TShock.Server.exe 的文件夹，选一次就记住。';
    nextAct = '<button class="btn ghost small" data-act="go-settings">去设置选目录</button>';
  } else if (!hasWorld) {
    nextTitle = '还没有世界';
    nextBody = '去控制台点「新建世界」，生成完它会自己开服。第一次生成中等图要一两分钟。';
    nextAct = '<button class="btn ghost small" data-act="go-console">去新建世界</button>';
  } else if (!srvRunning) {
    nextTitle = '把服务器开起来';
    nextBody = `就绪后朋友能连 <b>${esc(startWorld || '当前世界')}</b>。启动大概 20 秒，期间地址会从灰变亮。`;
  } else if (srvRunning && !live) {
    nextTitle = '已经在开了，再等十几秒';
    nextBody = '进程起来了，正在等服务器把接口打开。这期间别重复点启动。';
  } else {
    nextTitle = '把地址发给朋友';
    nextBody = '同一个 WiFi 才连得上；不在一个网里就要做端口映射或内网穿透。';
  }

  view.innerHTML = `
  <div class="hero">
    <div class="hero-main">
      <div class="hero-status">
        <span class="tag ${live ? 'green' : srvRunning ? 'gold' : 'red'}" id="liveConn">${live ? '● 运行中' : srvRunning ? '● 启动中' : '● 未启动'}</span>
        ${srvRunning && upMin ? `<span class="mini muted">已运行 ${upMin} 分钟</span>` : ''}
        ${st.mode === 'demo'
          ? '<span class="tag gold">演示数据</span><button class="btn small ghost" data-act="demo-off">回到真服务器</button>'
          : '<button class="btn small ghost" data-act="demo-on" title="用假数据把界面走一遍，不碰你的服务器">用假数据看界面</button>'}
      </div>
      <h1 id="heroTitle">${esc(
        !hasDir
          ? '还没配好服务端'
          : world.name || status.name || (live ? '服务器正在运行' : srvRunning ? '正在读取世界状态' : startWorld || '还没有世界')
      )}</h1>

      <div class="hero-addr" id="heroAddr">
        <span class="hero-addr-k">朋友填这个</span>
        <code class="hero-addr-v mono" id="heroAddrCode">127.0.0.1:${esc(String((S.info && S.info.tshock && S.info.tshock.serverPort) || 7777))}</code>
        <button class="btn small" data-act="copy-addr">复制</button>
      </div>
      <div class="mini muted" id="heroAddrNote">本机自己进就用上面这个；同一个 WiFi 的朋友，等下面「局域网联机」卡读出内网地址再发那个。</div>

      <div class="hero-next">
        <b>${esc(nextTitle)}</b>
        <div class="mini muted">${nextBody}</div>
        ${nextAct}
      </div>

      <div class="btn-row" style="margin-top:14px">
        ${srvRunning
          ? `<button class="btn danger" data-act="stop-server" style="font-size:15px;padding:11px 20px"><span class="btn-ic">${icon('stop')}</span> 停止服务器</button>
             <button class="btn ghost" data-act="console"><span class="btn-ic">${icon('console')}</span> 看日志</button>`
          : `<button class="btn primary" data-act="start-server" style="font-size:15px;padding:12px 22px"><span class="btn-ic">${icon('play')}</span> 启动服务器</button>
             <button class="btn ghost" data-act="console"><span class="btn-ic">${icon('console')}</span> 打开控制台</button>`}
        <button class="btn ghost" data-act="save">保存世界</button>
        <button class="btn ghost" data-act="broadcast">全服广播</button>
      </div>

      <div id="heroLive" ${live || srvRunning ? '' : 'hidden'}>
        <div class="hero-badges">
          <span class="tag" id="livePlayersTag">在线 ${esc(status.playercount ?? players.length)} / ${esc(status.maxplayers || '?')}</span>
          <span class="tag ${world.daytime === false ? 'purple' : 'gold'}" id="liveDay">${world.daytime === false ? '夜晚' : '白天'}</span>
          <span class="tag ${world.bloodmoon ? 'red' : ''}" id="liveBlood">${world.bloodmoon ? '血月' : '无血月'}</span>
        </div>
        <div id="liveTimeBar" data-sig="">${live ? timeBar(world.time) : '<div class="mini muted">服务器就绪后这里会显示游戏内时间</div>'}</div>
      </div>
    </div>

    <div class="card">
      <h3><span class="dot"></span>常用操作 <span class="sub">点一下直接执行</span></h3>
      ${cmdTargetBar('下面这些命令发给')}
      <div class="quick">
        <button class="qa" data-act="save"><span class="ico">${icon('floppy')}</span><b>保存世界</b><span>写盘</span></button>
        <button class="qa" data-act="butcher"><span class="ico">${icon('broom')}</span><b>清理 NPC</b><span>全图清怪</span></button>
        <button class="qa" data-act="time-noon"><span class="ico">${icon('sun')}</span><b>设为正午</b><span>白天</span></button>
        <button class="qa" data-act="time-midnight"><span class="ico">${icon('moon')}</span><b>设为午夜</b><span>夜晚</span></button>
        <button class="qa" data-act="backup"><span class="ico">${icon('archive')}</span><b>备份存档</b><span>世界 + 角色</span></button>
        <button class="qa" data-act="settle"><span class="ico">${icon('drop')}</span><b>液体沉降</b><span>水/岩浆归位</span></button>
      </div>
      <div class="note">存档：世界 ${files.worlds && files.worlds.exists ? files.worlds.count + ' 个文件' : '未配置'} · 角色 ${files.players && files.players.exists ? files.players.count + ' 个文件' : '未配置'}
      <br>备份 ${st.backups ? st.backups.length : 0} 份</div>
    </div>
  </div>

  <div class="card" id="onlineCard">
    <h3><span class="dot"></span>在线人数 <span class="sub">近 24 小时 · 每 5 分钟记一次</span></h3>
    <div id="onlineBox"><div class="empty">读取中…</div></div>
  </div>

  <div class="card" id="lanCard">
    <h3><span class="dot"></span>局域网联机 <span class="sub">朋友在游戏里填这个地址</span></h3>
    <div id="lanBox"><div class="empty">正在读网卡…</div></div>
  </div>

  <div id="detectBox"></div>

  <div class="grid g3" style="margin-bottom:16px">
    <div class="card"><div class="stat"><span class="k">在线玩家</span><span class="v" id="liveStatPlayers">${esc(status.playercount ?? players.length)}<small> / ${esc(status.maxplayers || '?')} 人</small></span></div></div>
    <div class="card"><div class="stat"><span class="k">世界尺寸</span><span class="v" style="font-size:16px">${esc(fmtWorldSize(world.size))}<small> ${world.size ? '方块' : ''}</small></span></div></div>
    <div class="card"><div class="stat"><span class="k">入侵规模</span><span class="v">${esc(world.invasionsize || 0)}<small> ${world.invasionsize ? '（入侵中）' : '（和平）'}</small></span></div></div>
  </div>

  <div class="card" style="margin-bottom:16px">
    <h3><span class="dot"></span>在线玩家 <span class="sub">点“详情”看背包与坐标 · 每 ${(S.info && S.info.pollMs) / 1000 || 5} 秒自动刷新</span></h3>
    <div class="grid g4" id="livePlayerGrid">
      ${players.length ? players.map(playerCard).join('') : '<div class="empty">现在没有人在线</div>'}
    </div>
  </div>

  <div class="grid g2">
    <div class="card">
      <h3><span class="dot"></span>服务器规则</h3>
      ${renderRules(status.rules)}
    </div>
    <div class="card">
      <h3><span class="dot"></span>最近事件 <span class="sub">启动 / 停止 / 备份 / 踢人 / 报错</span></h3>
      <div id="auditBox" style="max-height:220px;overflow:auto">加载中…</div>
    </div>
  </div>

  <div class="footer-note">
    ${st.conn && st.conn.connected
      ? '提示：写操作都会记进 data/audit.log，执行前想清楚——这是你自己的真服务器。'
      : '提示：现在还没连上真服，页面上的按钮点了也是报错。先去「控制台」把服务器拉起来、建好世界，再到「设置」里连一次。'}
  </div>`;

  bindPlaza(view);
  loadAudit();
  loadDetect();
  loadOnline();
  loadLan();
}

/**
 * 局域网联机卡：把「朋友该填哪个 IP」直接摆出来。
 * 装了虚拟机/Clash/Tailscale 的机器网卡一堆，让人自己看 ipconfig 基本会填错，
 * 所以这里由后端挑一个真实内网网卡，其余网卡折叠起来备用。
 */
async function loadLan() {
  const box = $('#lanBox');
  if (!box) return;
  let r;
  try {
    r = await api('/api/net/lan');
  } catch {
    r = { ok: false };
  }
  if (!box.isConnected) return;

  if (!r.ok || !r.gameAddress) {
    box.innerHTML = `<div class="empty">没找到能用的局域网地址。可能现在只连了虚拟网卡（虚拟机 / VPN），或者这台机器压根没上网。${
      r.error ? `<br><span class="mini">${esc(r.error)}</span>` : ''
    }</div>`;
    return;
  }

  const others = (r.list || []).filter((x) => x.ip !== r.best.ip);
  // 远程打不开面板，九成是 Windows 防火墙没放行这个端口 —— 顺手查一下
  let fw = { allowed: true, port: r.panelPort };
  try {
    const f = await api('/api/panel/firewall');
    if (f && f.ok && f.data) fw = f.data;
  } catch {
    fw = { allowed: true, port: r.panelPort };
  }
  const state = r.gameUp
    ? `<span class="tag green">${r.gamePort || 7777} 正在监听 · 现在就能连</span>`
    : `<span class="tag gold">服务器没开 · 先把上面的服务器启动起来</span>`;

  // 首页那张大字地址用同一个来源：局域网地址才是朋友能填的，127.0.0.1 只对本机有效
  const hero = $('#heroAddrCode');
  if (hero) hero.textContent = r.gameAddress;
  const heroNote = $('#heroAddrNote');
  if (heroNote) {
    heroNote.textContent = r.gameUp
      ? `同一个 WiFi 的朋友填这个。本机自己进用 127.0.0.1:${r.gamePort || 7777}。`
      : `服务器还没开，端口没亮；本机自己进用 127.0.0.1:${r.gamePort || 7777}。`;
  }

  box.innerHTML = `
    <div class="lan-row">
      <div class="lan-main">
        <div class="lan-state">${state} · 地址就是上面那颗<b>「朋友填这个」</b>，点「复制」直接发给他</div>
      </div>
      <div class="lan-acts">
        <button class="btn primary" data-lan="copy">复制地址</button>
        <button class="btn ghost" data-lan="refresh">重新探测</button>
      </div>
    </div>
    <ol class="lan-steps">
      <li>朋友打开泰拉瑞亚 →「多人游戏」→「通过 IP 加入」</li>
      <li>地址填 <code>${esc(r.gameAddress)}</code>，端口就是 <code>${esc(String(r.gamePort))}</code>（有的版本要分开填）</li>
      <li>对方必须是<b>同一个 WiFi 或同一个路由器</b>；用手机热点的，连同一个热点也算</li>
    </ol>
    <div class="lan-warn">
      第一次开服 Windows 会弹防火墙提示，<b>一定要点「允许访问」</b>（专用网络那一栏要打勾），不然地址对了也连不上。
      如果朋友还是连不上，去「设置」页看自检里的「REST 端口 / 游戏服务器」两项是不是都绿了。
    </div>
    ${
      others.length
        ? `<details class="lan-more"><summary>还有 ${others.length} 张网卡（一般不用管）</summary>
            <ul class="lan-list">
              ${others
                .map(
                  (x) => `<li><b>${esc(x.name)}</b> · <code>${esc(x.ip)}</code><span class="mini">${esc(x.tag)}</span></li>`
                )
                .join('')}
            </ul>
          </details>`
        : ''
    }
    ${
      r.panelLan
        ? `<div class="lan-panel">
            <div class="lan-panel-k">远程管理这个面板</div>
            <code class="lan-panel-v mono">${esc((r.panelUrls && r.panelUrls[0]) || `http://${r.best.ip}:${r.panelPort}`)}</code>
            <button class="btn small" data-lan="copy-panel">复制面板地址</button>
            ${fw.allowed ? '' : '<button class="btn small ghost" data-lan="fw">放行防火墙端口</button>'}
            <div class="mini muted">手机、另一台电脑连同一个 WiFi 就能用这个开面板；在外面用就先做端口映射 / 内网穿透，别把 ${esc(String(r.panelPort))} 端口直接露到公网。${
              fw.allowed ? '' : `手机 / 别的电脑打不开的话，多半是 Windows 防火墙没放行 ${esc(String(r.panelPort))}——点「放行防火墙端口」会弹一次 UAC，点「是」就行。`
            }</div>
          </div>`
        : `<div class="lan-panel warn">
            <div class="lan-panel-k">远程管理这个面板</div>
            <div class="mini muted">现在只绑了本机 <code>127.0.0.1:${esc(String(r.panelPort))}</code>，手机和别的电脑都打不开。要远程操控就去「设置 → 面板安全 → 监听范围」改成「整个局域网」，重启面板生效。</div>
          </div>`
    }`;

  box.querySelectorAll('[data-lan]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (b.dataset.lan === 'refresh') return loadLan();
      if (b.dataset.lan === 'fw') {
        b.disabled = true;
        const f = await api('/api/panel/firewall', { body: {} });
        b.disabled = false;
        if (f && f.ok) {
          toast('已放行', `防火墙已允许 ${r.panelPort} 端口进来`);
          loadLan();
        } else {
          toast('没放行成功', (f && f.error) || '手动用管理员权限加一条入站规则', 'err');
        }
        return;
      }
      if (b.dataset.lan === 'copy-panel') {
        const u = (r.panelUrls && r.panelUrls[0]) || `http://${r.best.ip}:${r.panelPort}`;
        const okCopy = await copyText(u);
        return okCopy ? toast('已复制面板地址', u) : toast('复制被浏览器挡了', u, 'err');
      }
      const text = r.gameAddress;
      const okCopy = await copyText(text);
      okCopy ? toast('已复制', text) : toast('复制被浏览器挡了', '地址已经帮你选中，按 Ctrl+C 就行', 'err');
    });
  });

  // 复制失败也不至于没辙：点一下地址本身 = 全选，方便直接 Ctrl+C
  const addr = $('#lanAddr');
  if (addr) {
    addr.title = '点一下自动全选';
    addr.addEventListener('click', () => {
      const range = document.createRange();
      range.selectNodeContents(addr);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    });
  }
}

/** 复制文本：先走不弹权限窗的同步方案，不行再用剪贴板 API */
async function copyText(text) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (ok) return true;
  } catch {
    /* 继续 */
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 最后的兜底交给用户手选 */
  }
  return false;
}

/** 在线人数折线：纯 SVG，不依赖任何图表库 */
function sparkline(pts) {
  const w = 600;
  const h = 120;
  const pad = 10;
  const max = Math.max(1, pts.reduce((a, p) => Math.max(a, p.n), 0));
  const step = pts.length > 1 ? (w - pad * 2) / (pts.length - 1) : 0;
  const xs = pts.map((p, i) => pad + i * step);
  const ys = pts.map((p) => h - pad - (p.n / max) * (h - pad * 2));
  const line = xs.map((x, i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${ys[i].toFixed(1)}`).join(' ');
  const area = `${line} L${xs[xs.length - 1].toFixed(1)},${h - pad} L${xs[0].toFixed(1)},${h - pad} Z`;
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <path class="spark-area" d="${area}"></path>
    <path class="spark-line" d="${line}"></path>
  </svg>`;
}

async function loadOnline() {
  const box = $('#onlineBox');
  if (!box) return;
  let r;
  try {
    r = await api('/api/stats/online');
  } catch {
    r = { ok: false };
  }
  if (!box.isConnected) return;
  const pts = (r.ok && r.points) || [];
  if (pts.length < 2) {
    box.innerHTML = `<div class="empty">还没有采样数据。服务器跑起来后，面板每 5 分钟记一次在线人数，这里会连成一条折线。${
      pts.length ? '<br><span class="mini">已记录 1 个点，再等一个周期就有线了</span>' : ''
    }</div>`;
    return;
  }
  const peak = pts.reduce((a, p) => Math.max(a, p.n), 0);
  const last = pts[pts.length - 1];
  // 采了一整段但一个人都没来过：画一条贴底的平线看着像坏了，直接说清楚
  if (peak === 0) {
    box.innerHTML = `<div class="empty">这段时间<b>一直没人在线</b>（${pts.length} 个采样点，峰值 0 人）。<br>
      <span class="mini">${esc(fmtTime(pts[0].t))} → ${esc(fmtTime(last.t))} · 服务器开起来、有人进服之后这里才会起线</span></div>`;
    return;
  }
  box.innerHTML = `
    <div class="spark-head"><b>${last.n}</b><span>人现在在线 · ${pts.length} 个采样点 · 峰值 ${peak} 人</span></div>
    ${sparkline(pts)}
    <div class="spark-foot"><span>${esc(fmtTime(pts[0].t))}</span><span>${esc(fmtTime(last.t))}</span></div>`;
}

function timeBar(time) {
  let frac = 0.25;
  let label = '--:--';
  const raw = String(time === null || time === undefined ? '' : time).trim();
  const hm = raw.match(/^(\d{1,2}):(\d{2})/);
  if (hm) {
    const h = Number(hm[1]);
    const min = Number(hm[2]);
    frac = (h * 60 + min) / 1440;
    label = `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  } else if (/^\d+$/.test(raw)) {
    // TShock 给的是 0–54000 的刻（一天 24 小时），0 刻对应游戏内 04:30
    const tick = Number(raw) % 54000;
    const hours = (4.5 + (tick / 54000) * 24) % 24;
    frac = hours / 24;
    const hh = Math.floor(hours);
    const mm = Math.floor((hours - hh) * 60);
    label = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  }
  return `<div class="timebar">
    <div class="track"><div class="thumb" style="left:calc(${(frac * 100).toFixed(2)}% - 2px)"></div></div>
    <div class="labels"><span>00:00</span><span>世界时间 ${esc(label)}</span><span>24:00</span></div>
  </div>`;
}

function renderRules(rules) {
  if (!rules) return '<div class="empty">服务器没有返回规则（/v2/server/status?rules=true）</div>';
  if (Array.isArray(rules)) {
    const rows = rules
      .flatMap((r) => (r && typeof r === 'object' ? Object.entries(r) : []))
      .slice(0, 14);
    if (!rows.length) return '<div class="empty">规则列表为空</div>';
    return `<table><tbody>${rows
      .map(([k, v]) => `<tr><td class="muted">${esc(k)}</td><td class="right">${esc(typeof v === 'object' ? JSON.stringify(v) : v)}</td></tr>`)
      .join('')}</tbody></table>`;
  }
  if (typeof rules === 'string') return `<div class="mono" style="white-space:pre-wrap">${esc(rules)}</div>`;
  return `<div class="mono" style="white-space:pre-wrap">${esc(JSON.stringify(rules, null, 2))}</div>`;
}

function normalizePlayers(list) {
  if (!list) return [];
  if (!Array.isArray(list)) {
    if (typeof list === 'string') return list.split(',').filter(Boolean).map((n) => ({ nickname: n.trim() }));
    return [];
  }
  return list.map((p) => (typeof p === 'string' ? { nickname: p } : p)).filter((p) => p && (p.nickname || p.name));
}

function playerCard(p) {
  const name = p.nickname || p.name;
  return `<div class="player-card">
    <div class="row"><span class="name">${esc(name)}</span>${p.group ? `<span class="tag">${esc(p.group)}</span>` : ''}</div>
    ${p.hp !== undefined ? `<div>${hpBar(p.hp, p.maxhp, '')}<div class="mini muted">HP ${esc(p.hp)} / ${esc(p.maxhp || '?')}</div></div>` : ''}
    ${p.position ? `<div class="mini muted mono">坐标 ${esc(p.position)}</div>` : ''}
    <div class="ops">
      <button class="btn small" data-player="${esc(name)}" data-player-act="detail">详情</button>
      <button class="btn small ghost" data-player="${esc(name)}" data-player-act="mute">禁言</button>
      <button class="btn small ghost" data-player="${esc(name)}" data-player-act="kick">踢出</button>
    </div>
  </div>`;
}

function hpBar(cur, max, cls) {
  const pct = max ? Math.max(0, Math.min(100, (Number(cur) / Number(max)) * 100)) : 0;
  return `<div class="hpbar ${cls}"><i style="width:${pct}%"></i></div>`;
}

function bindPlaza(view) {
  view.addEventListener('click', async (e) => {
    const dact = e.target.closest('[data-dact]');
    if (dact) return onDetectAction(dact.dataset.dact);
    const t = e.target.closest('[data-act],[data-player-act]');
    if (!t) return;
    if (t.dataset.playerAct) {
      const name = t.dataset.player;
      const act = t.dataset.playerAct;
      if (act === 'detail') return openPlayerDetail(name);
      return doPlayerAction(act, name, '');
    }
    const act = t.dataset.act;
    if (act === 'copy-addr') {
      const el = $('#heroAddrCode');
      const text = (el && el.textContent.trim()) || '';
      if (!text) return toast('还没有地址', '先把服务器开起来', 'err');
      try {
        await navigator.clipboard.writeText(text);
        toast('已复制', text + ' —— 发给朋友就行');
      } catch {
        // 非 https 或旧浏览器没有 clipboard，退回到选中让人自己复制
        const r = document.createRange();
        r.selectNodeContents(el);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        toast('已选中', '按 Ctrl+C 复制（浏览器不让直接写剪贴板）');
      }
      return;
    }
    if (act === 'demo-on' || act === 'demo-off') {
      const to = act === 'demo-on' ? 'demo' : 'live';
      const ok = await confirmDialog({
        title: to === 'demo' ? '切到试用模式？' : '切回真服务器？',
        body:
          to === 'demo'
            ? '<p>页面会用假数据填满，<b>不会</b>连你的服务器、也不会执行任何写操作。适合先看看界面长什么样。</p>'
            : '<p>会重新读真实服务器状态。服务器没开的话，页面会显示「未启动」。</p>',
        okText: '切换',
      });
      if (!ok) return;
      const r = await api('/api/tshock/mode', { body: { mode: to } });
      if (!r.ok) return toast('没切成', r.error || '', 'err');
      toast(to === 'demo' ? '试用模式' : '真服务器', to === 'demo' ? '全部是假数据，放心点' : '状态会按真实来');
      await loadState();
      render();
      return;
    }
    if (act === 'go-settings') {
      location.hash = '#/settings';
      return;
    }
    if (act === 'go-console') {
      location.hash = '#/console';
      return;
    }
    if (act === 'save') return doSaveWorld();
    if (act === 'butcher') return doButcher();
    if (act === 'broadcast') return doBroadcast();
    if (act === 'settle') return doCmd('/settle', '液体沉降');
    if (act === 'time-noon') return doCmd('/time noon', '设为正午');
    if (act === 'time-midnight') return doCmd('/time midnight', '设为午夜');
    if (act === 'backup') return doBackup(['worlds', 'players']);
    if (act === 'console') {
      location.hash = '#/console';
      return;
    }
    if (act === 'start-server') {
      // 不在这儿盲目开服了：跳去控制台，让人自己挑「已有世界」还是「新建世界」
      const p = S.proc || {};
      const list = p.worldList || [];
      location.hash = '#/console';
      if (!list.length) {
        toast('还没有世界', '下面「新建世界」先点「开始生成」，生成完就会自己开服', 'err');
      } else {
        // 顺手把「朋友该填什么」带出来，省得开完服又跑回总览翻地址
        let lanTip = '';
        try {
          const lan = await api('/api/net/lan');
          if (lan.ok && lan.gameAddress) lanTip = ` · 朋友填 ${lan.gameAddress}`;
        } catch {
          /* 拿不到就算了，不影响启动 */
        }
        toast('到控制台了', `上面「启动哪个世界」下拉选好（现有 ${list.length} 个），再点「启动选中世界」${lanTip}`);
      }
      return;
    }
    if (act === 'stop-server') {
      const ok = await confirmDialog({
        title: '停止服务器',
        body: `<p>会结束 TShock 进程，在线玩家立刻掉线。</p>
          <p class="mini muted">还没保存的世界进度会丢——想稳一点，先点旁边的「保存世界」再停。</p>`,
        okText: '停止'
      });
      if (!ok) return;
      const t2 = e.target.closest('[data-act]');
      if (t2) {
        t2.disabled = true;
        t2.textContent = '正在停…';
      }
      const r = await api('/api/server/proc/stop', { body: {} });
      if (r.ok) {
        toast('已停止', r.note || '服务器进程已结束');
        setTimeout(() => { loadState().then(() => render()); }, 1200);
      } else {
        toast('停不下来', r.error || '去「控制台」页点「强制结束」', 'err');
        if (t2) {
          t2.disabled = false;
          t2.innerHTML = `<span class="btn-ic">${icon('stop')}</span> 停止服务器`;
        }
      }
      return;
    }
  });
}

/* 审计日志里的动作名是给机器看的，首页要给人看：能翻成人话就翻，翻不了就原样显示 */
const AUDIT_LABEL = {
  'login.ok': '登录面板',
  'login.fail': '登录失败',
  'server.proc.launch': '启动服务器',
  'server.proc.stop': '停止服务器',
  'server.proc.input': '给服务器发命令',
  'server.broadcast': '全服广播',
  'world.save': '保存世界',
  'world.butcher': '清理 NPC',
  'world.meteor': '召唤陨石',
  'world.bloodmoon': '切换血月',
  'backup.create': '备份存档',
  'backup.restore': '还原备份',
  'backup.auto.run': '自动备份',
  'player.action': '玩家操作',
  'ban.create': '封禁',
  'ban.destroy': '解封',
  'console.cmd': '执行命令',
  'plugin.download': '下载 TShock 插件',
  'plugin.toggle': '开关 TShock 插件',
  'settings.paths': '改目录设置',
  'detect.auto': '环境自检',
  'onboard.save': '首启向导保存',
  'onboard.done': '走完首启向导',
  'diag.export': '导出诊断包',
  'store.translate': '翻译插件简介',
  'tshock.connect': '连 TShock 接口',
  'token.create': '换 TShock 令牌',
};

function auditText(l) {
  const name = AUDIT_LABEL[l.action] || l.action;
  const bad = /fail|error|deny/i.test(String(l.result || '')) || /fail/.test(l.action);
  return { name, bad };
}

async function loadAudit() {
  const box = $('#auditBox');
  if (!box) return;
  const r = await api('/api/audit?limit=5');
  if (!r.ok) {
    box.innerHTML = `<div class="mini muted">读取失败：${esc(r.error || '')}</div>`;
    return;
  }
  if (!r.logs.length) {
    box.innerHTML = '<div class="mini muted">还没有操作。启动一次服务器，这里就会出现第一条。</div>';
    return;
  }
  box.innerHTML = r.logs
    .map((l) => {
      const t = auditText(l);
      return `<div class="ev-row">
        <span class="ev-dot ${t.bad ? 'bad' : ''}"></span>
        <span class="ev-name">${esc(t.name)}</span>
        <span class="ev-time mini muted">${esc(fmtTime(l.at))}</span>
      </div>`;
    })
    .join('');
}

/* ------------------------------ 通用动作 ------------------------------ */

async function doSaveWorld() {
  toast('保存中', '正在让服务器写盘…');
  const r = await api('/api/world/save', { method: 'POST' });
  r.ok ? toast('已保存', (r.data && r.data.response) || '世界已写入磁盘') : toast('保存失败', r.error, 'err');
}

async function doButcher() {
  const _t = activeServerInfo();
  const ok = await confirmDialog({
    title: '清理全图 NPC',
    body: `会把地图上所有 NPC（含已入住的友好 NPC）清掉，他们会在合适的地方重新刷新。确认执行？<br><span class="mini muted">执行对象：${esc(_t.name)} · 端口 ${esc(String(_t.port))}</span>`,
    okText: '清理'
  });
  if (!ok) return;
  const r = await api('/api/world/butcher', { method: 'POST' });
  r.ok ? toast('已清理', (r.data && r.data.response) || 'NPC 已清理') : toast('失败', r.error, 'err');
}

async function doBroadcast() {
  const _t = activeServerInfo();
  const msg = await promptDialog({ title: `全服广播 → ${_t.name}`, label: `要发给所有在线玩家的话（发往：${_t.name} · 端口 ${_t.port}）`, placeholder: '例：今晚 8 点打世纪之花，想来的回 1', multiline: true, okText: '发送' });
  if (!msg) return;
  const r = await api('/api/broadcast', { body: { msg } });
  r.ok ? toast('已广播', msg) : toast('失败', r.error, 'err');
}

async function doCmd(cmd, label) {
  const _t = activeServerInfo();
  const r = await api('/api/cmd', { body: { cmd } });
  if (r.ok) {
    const out = (r.data && (r.data.response || r.data.raw)) || '已执行';
    toast(`${label || cmd} · ${_t.name}`, String(out).slice(0, 160));
  } else {
    toast(`执行失败 · ${_t.name}`, r.error, 'err');
  }
}

async function doPlayerAction(action, player, reason) {
  const words = { kick: '踢出', ban: '封禁', mute: '禁言', unmute: '解除禁言', kill: '击杀' };
  if (action !== 'unmute') {
    const ok = await confirmDialog({
      title: `${words[action] || action}：${player}`,
      body: `确认对 <code>${esc(player)}</code> 执行「${esc(words[action] || action)}」？${reason ? `<br>原因：${esc(reason)}` : ''}`,
      okText: words[action] || '确认'
    });
    if (!ok) return;
  }
  const r = await api('/api/player/action', { body: { action, player, reason } });
  r.ok ? toast('已执行', (r.data && r.data.response) || `${words[action] || action} ${player}`) : toast('失败', r.error, 'err');
  await loadState();
  render(true);
}

async function doBackup(kinds) {
  const r = await api('/api/backups/create', { body: { kinds } });
  if (r.ok) {
    toast('备份完成', `${r.backup.count} 个文件 · ${r.backup.name}`);
    await loadState();
    render(true);
  } else {
    toast('备份失败', r.error, 'err');
  }
}

/* ------------------------------ 玩家详情 ------------------------------ */

async function openPlayerDetail(name) {
  await ensureItemNames();
  const r = await api('/api/player?name=' + encodeURIComponent(name));
  if (!r.ok) return toast('读取失败', r.error, 'err');
  const p = r.data || {};
  const items = [...normalizeInventory(p.inventory), ...normalizeInventory(p.armor)];
  const body = `
    <div class="kv">
      <dt>昵称</dt><dd>${esc(p.nickname || name)}</dd>
      <dt>账号</dt><dd>${esc(p.username || '未注册')}</dd>
      <dt>用户组</dt><dd>${esc(p.group || '-')}</dd>
      <dt>IP</dt><dd class="mono">${esc(p.ip || '-')}</dd>
      <dt>坐标</dt><dd class="mono">${esc(p.position || '-')}</dd>
      <dt>生命</dt><dd>${esc(p.hp ?? '-')} / ${esc(p.maxhp ?? '-')}</dd>
    </div>
    <h4 style="margin:16px 0 8px">背包（${items.length} 件）</h4>
    <div class="inv-grid">${items.map(invSlot).join('') || '<div class="empty">服务器没有返回背包数据（需要 SSC 或较高 TShock 版本）</div>'}</div>
  `;
  $('#modalTitle').textContent = `玩家详情 · ${name}`;
  $('#modalBody').innerHTML = body;
  $('#modalOk').textContent = '关闭';
  $('#modalOk').className = 'btn primary';
  $('#modal').classList.remove('hide');
  modalResolver = () => {};
}

function normalizeInventory(inv) {
  if (!inv) return [];
  if (typeof inv === 'string') {
    return inv.split(',').map((x) => x.trim()).filter(Boolean).map((x, idx) => {
      const m = x.match(/^(.*):(\d+)$/);
      return { netID: idx + 1, name: m ? m[1].trim() : x, stack: m ? Number(m[2]) : 1, prefix: 0, index: idx };
    });
  }
  let list = inv;
  if (!Array.isArray(list)) {
    if (Array.isArray(inv.inventory)) list = inv.inventory;
    else if (Array.isArray(inv.items)) list = inv.items;
    else return [];
  }
  const arr = [];
  list.forEach((it, idx) => {
    if (!it) return;
    if (typeof it === 'number') {
      if (it > 0) arr.push({ netID: it, name: `Item #${it}`, stack: 1, prefix: 0, index: idx });
      return;
    }
    const netID = it.netID ?? it.netId ?? it.id ?? it.type ?? 0;
    const stack = it.stack ?? it.amount ?? it.Stack ?? 1;
    if (!netID || Number(netID) === 0) return;
    arr.push({
      netID,
      name: it.name || it.Name || `Item #${netID}`,
      stack: stack || 1,
      prefix: it.prefix ?? it.Prefix ?? 0,
      index: idx
    });
  });
  return arr;
}


/* 装备/物品名跟随面板语言：数据按语言懒加载（data/item-names-<lang>.js，
   英文名 -> 该语言名，6184 件）。en/vi 无官方译名，直接显示英文。 */
const ITEM_NAME_LANGS = { 'zh-CN':1, 'zh-TW':1, ru:1, es:1, fr:1, de:1, pt:1, ko:1 };
const _itemNameLoading = {};
function panelLang() {
  try { return (window.PlazaI18N && window.PlazaI18N.lang) || localStorage.getItem('plazaLang') || 'zh-CN'; }
  catch { return 'zh-CN'; }
}
function ensureItemNames() {
  const lang = panelLang();
  if (!ITEM_NAME_LANGS[lang]) return Promise.resolve();
  const varName = 'ITEM_NAMES_' + lang.replace('-', '_');
  if (window[varName]) return Promise.resolve();
  if (_itemNameLoading[lang]) return _itemNameLoading[lang];
  _itemNameLoading[lang] = new Promise((resolve) => {
    const sc = document.createElement('script');
    sc.src = '/data/item-names-' + lang + '.js?v=1';
    sc.onload = () => resolve();
    sc.onerror = () => { delete _itemNameLoading[lang]; resolve(); };
    document.head.appendChild(sc);
    setTimeout(resolve, 4000);
  });
  return _itemNameLoading[lang];
}
function itemDisplayName(enName) {
  if (!enName) return enName;
  const lang = panelLang();
  if (ITEM_NAME_LANGS[lang]) {
    const map = window['ITEM_NAMES_' + lang.replace('-', '_')];
    if (map && map[enName]) return map[enName];
  }
  if (lang === 'zh-CN') {
    const hit = (window.TSHOCK_ITEMS || []).find((i) => i.en === enName);
    if (hit) return hit.zh;
  }
  return enName;
}

function invSlot(it) {
  const empty = !it;
  const disp = empty ? '' : itemDisplayName(it.name);
  const title = empty ? '空格' : disp + (disp !== it.name ? ` (${it.name})` : '') + ' ×' + it.stack;
  return `<div class="slot ${empty ? 'empty' : 'has'}" title="${esc(title)}">
    ${empty ? '' : `<div class="nm">${esc(disp)}</div><img class="ic" loading="lazy" alt="" src="/api/item-icon?name=${encodeURIComponent(it.name)}" onerror="this.remove()"><div class="ct">×${esc(it.stack)}</div>${it.prefix ? `<div class="pfx">+${esc(it.prefix)}</div>` : ''}`}
  </div>`;
}

/* --------------------------- TShock 插件市场 --------------------------- */

const STORE = {
  source: 'cn',
  q: '',
  items: [],
  total: 0,
  meta: null,
  cached: false,
  warning: '',
  error: '',
  loading: false,
  installed: null
};

const STORE_TABS = [
  { id: 'cn', label: '中文插件库', hint: '中文说明 · APM 一键装' },
  { id: 'official', label: '官方精选', hint: '带 dll 直链' },
  { id: 'community', label: '社区新插件', hint: 'GitHub 实时' }
];

/* ---------------- 插件描述自动翻译 ---------------- */

const TRANSLATE = {
  on: (() => {
    try {
      return localStorage.getItem('plaza.zh') !== '0';
    } catch {
      return true;
    }
  })(),
  cache: {},
  busy: false,
  lastError: ''
};

function setZh(on) {
  TRANSLATE.on = !!on;
  try {
    localStorage.setItem('plaza.zh', TRANSLATE.on ? '1' : '0');
  } catch {
    /* 忽略 */
  }
}

/** 取某条插件的中文描述，没有就返回 null */
function zhOf(p) {
  if (!TRANSLATE.on) return null;
  const src = String(p.desc || '').replace(/\s+/g, ' ').trim();
  if (!src) return null;
  return TRANSLATE.cache[src] || null;
}

/** 把当前列表里没翻过的英文描述批量送服务端翻译 */
async function autoTranslate() {
  if (!TRANSLATE.on || TRANSLATE.busy) return;
  const need = [];
  for (const p of STORE.items) {
    const src = String(p.desc || '').replace(/\s+/g, ' ').trim();
    if (!src || src.length < 3) continue;
    if (/[\u4e00-\u9fa5]/.test(src)) continue;
    if (TRANSLATE.cache[src]) continue;
    if (!need.includes(src)) need.push(src);
  }
  if (!need.length) return;

  TRANSLATE.busy = true;
  const meta = $('#storeMeta');
  const setMeta = (txt) => {
    if (!meta) return;
    const base = meta.dataset.base || meta.innerHTML;
    meta.innerHTML = base + ` · <span class="zh-tip"><span class="spinner"></span> ${esc(txt)}</span>`;
  };
  try {
    let done = 0;
    for (let i = 0; i < need.length; i += 20) {
      const slice = need.slice(i, i + 20);
      setMeta(`翻译中 ${done}/${need.length}`);
      const r = await api('/api/store/translate', { body: { texts: slice } });
      if (!r.ok) {
        TRANSLATE.lastError = r.error || '翻译服务没响应';
        break;
      }
      if (r.map) Object.assign(TRANSLATE.cache, r.map);
      done += slice.length;
      renderStoreGrid();
    }
    TRANSLATE.lastError = '';
  } catch (err) {
    TRANSLATE.lastError = err.message || String(err);
  } finally {
    TRANSLATE.busy = false;
    if (meta && meta.dataset.base) meta.innerHTML = meta.dataset.base;
    renderStoreGrid();
  }}

async function renderStore(view) {
  view.innerHTML = `
  <div class="card store-hero">
    <div class="store-top">
      <div>
        <h3><span class="dot"></span>TShock 插件市场 <span class="sub">抓取公开的 TShock 插件源，直接查、直接装</span></h3>
        <p class="muted mini" style="margin:6px 0 0">三个源离线也能看：抓不到就走本地缓存。装 dll 前建议先在测试服验证，别直接上正式服。</p>
      </div>
      <div class="search-row">
        <input id="storeSearch" placeholder="搜插件名或功能，例如 经济 / 商店 / 传送 / TPA" value="${esc(STORE.q)}" />
        <button class="btn ${TRANSLATE.on ? 'primary' : ''}" id="storeZh" title="把英文插件简介自动翻成中文，翻过的会缓存，不重复请求">${TRANSLATE.on ? '中 文 ✓' : '原文'}</button>
        <button class="btn" id="storeForce">重新抓取</button>
      </div>
    </div>
    <div class="store-local">
      <span class="mini muted">下载不动，或者已经手动下好包了？</span>
      <button class="btn small" id="storeLocalZip" title="从本机选一个插件包 zip，解压出 dll 再挑着装">本机 zip 安装</button>
      <button class="btn small" id="storeLocalDll" title="只有一个 dll 文件时直接选它，复制进 ServerPlugins">本机 dll 安装</button>
      <label class="ab-on" style="margin-left:auto" title="开着：下载完自动挑好目标插件和依赖直接装；关掉：每次都弹清单让你自己勾">
        <input type="checkbox" id="autoPick" ${localStorage.getItem('store.askPick') === '1' ? '' : 'checked'} /> 自动挑 dll 直接装
      </label>
    </div>
    </div>
    <div class="store-tabs" id="storeTabs">
      ${STORE_TABS.map(
        (t) => `<button class="store-tab ${STORE.source === t.id ? 'active' : ''}" data-src="${t.id}"><b>${t.label}</b><span>${t.hint}</span></button>`
      ).join('')}
    </div>
    <div class="store-meta mini muted" id="storeMeta">准备加载…</div>
  </div>

  <div class="store-grid" id="storeGrid"></div>

  <div class="card" style="margin-top:16px">
    <h3><span class="dot"></span>本机已装插件 <span class="sub">ServerPlugins 目录</span></h3>
    <div id="installedBox" class="mini muted">读取中…</div>
  </div>`;

  const reload = async (force) => {
    STORE.loading = true;
    const grid = $('#storeGrid');
    if (grid) grid.innerHTML = '<div class="empty" style="grid-column:1/-1"><span class="spinner"></span> 正在抓取…</div>';
    const r = await api(`/api/store?source=${encodeURIComponent(STORE.source)}&q=${encodeURIComponent(STORE.q)}${force ? '&force=1' : ''}`);
    STORE.loading = false;
    if (!r.ok) {
      STORE.error = r.error || '抓取失败';
      STORE.items = [];
      if (grid) grid.innerHTML = `<div class="empty" style="grid-column:1/-1">抓取失败：${esc(STORE.error)}<br><span class="mini">检查网络，或在设置里确认能否访问 api.github.com</span></div>`;
      const meta = $('#storeMeta');
      if (meta) meta.textContent = '这次没抓到数据，也没有可用缓存';
      return;
    }
    STORE.items = r.items || [];
    STORE.total = r.total || STORE.items.length;
    STORE.meta = r.meta || null;
    STORE.cached = !!r.cached;
    STORE.warning = r.warning || '';
    renderStoreMeta();
    renderStoreGrid();
    autoTranslate();
  };

  view.addEventListener('click', async (e) => {
    if (e.target.closest('#storeZh')) {
      setZh(!TRANSLATE.on);
      const btn = $('#storeZh');
      if (btn) {
        btn.textContent = TRANSLATE.on ? '中 文 ✓' : '原文';
        btn.classList.toggle('primary', TRANSLATE.on);
      }
      renderStoreGrid();
      if (TRANSLATE.on) autoTranslate();
      return;
    }
    const tab = e.target.closest('[data-src]');
    if (tab) {
      if (STORE.source === tab.dataset.src) return;
      STORE.source = tab.dataset.src;
      STORE.items = [];
      $$('.store-tab', view).forEach((b) => b.classList.toggle('active', b.dataset.src === STORE.source));
      return reload(false);
    }
    if (e.target.closest('#storeForce')) return reload(true);
    if (e.target.id === 'autoPick') {
      localStorage.setItem('store.askPick', e.target.checked ? '0' : '1');
      return toast(e.target.checked ? '已开启自动挑 dll' : '已关闭自动挑 dll', e.target.checked ? '下载完直接装目标插件和依赖，不再弹清单' : '每次都会弹清单让你自己勾');
    }
    if (e.target.closest('#storeLocalZip')) return unpackLocal('zip');
    if (e.target.closest('#storeLocalDll')) return unpackLocal('dll');
    const act = e.target.closest('[data-pact]');
    if (act) {
      const item = STORE.items.find((i) => i.id === act.dataset.id);
      if (!item) return;
      if (act.dataset.pact === 'detail') return openStoreDetail(item);
      if (act.dataset.pact === 'install') return installPlugin(item);
      if (act.dataset.pact === 'unpack') return unpackRemote(item);
      if (act.dataset.pact === 'copy') return copyText(item.install ? item.install.cmd : item.repo, '命令已复制');
      if (act.dataset.pact === 'toggle') return togglePlugin(act.dataset.id);
      if (act.dataset.pact === 'opendir') return openInExplorer();
    }
  });

  let timer = null;
  const input = $('#storeSearch');
  input.addEventListener('input', () => {
    STORE.q = input.value.trim();
    clearTimeout(timer);
    timer = setTimeout(() => reload(false), 450);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      clearTimeout(timer);
      reload(false);
    }
  });

  await Promise.all([reload(false), loadInstalled()]);
}

function renderStoreMeta() {
  const meta = $('#storeMeta');
  if (!meta) return;
  const bits = [];
  if (STORE.meta) bits.push(`来源：${STORE.meta.title} · <a href="${esc(STORE.meta.repo)}" target="_blank" rel="noreferrer">${esc(STORE.meta.repo.replace('https://github.com/', ''))}</a>`);
  bits.push(`共 ${STORE.total} 个`);
  bits.push(STORE.cached ? '本地缓存' : '刚刚抓取');
  if (STORE.warning) bits.push(`<span style="color:#f5c451">${esc(STORE.warning)}</span>`);
  meta.innerHTML = bits.join(' · ');
  // 记下"干净的"来源行，翻译进度提示要接在这后面；换源时必须重置
  meta.dataset.base = meta.innerHTML;
}

function renderStoreGrid() {
  const grid = $('#storeGrid');
  if (!grid) return;
  if (!STORE.items.length) {
    grid.innerHTML = '<div class="empty" style="grid-column:1/-1">这个关键词下没有插件，换个词试试</div>';
    return;
  }
  grid.innerHTML = STORE.items.map(pluginCard).join('');
}

/** 这条插件在本机装了吗（拿 ServerPlugins 里的 dll 文件名比对） */
function installedMatch(p) {
  const list = (STORE.installed && STORE.installed.plugins) || [];
  if (!list.length) return null;
  const norm = (s) => String(s || '').toLowerCase().replace(/\.dll(\.disabled)?$/, '').replace(/[^a-z0-9]/g, '');
  const want = norm(p.name);
  if (want.length < 3) return null;
  return (
    list.find((x) => {
      const f = norm(x.file);
      return f === want || f.startsWith(want) || want.startsWith(f);
    }) || null
  );
}

/** dll 名归一化：AutoBroadcast.dll / autobroadcast.dll.disabled 都算同一个 */
function normDll(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\.dll(\.disabled)?$/, '')
    .replace(/[^a-z0-9]/g, '');
}

/** 本机已启用的插件名集合 */
function installedNormSet() {
  const list = (STORE.installed && STORE.installed.plugins) || [];
  return new Set(list.filter((p) => p.enabled).map((p) => normDll(p.base)));
}

/** 这个插件缺哪些依赖（依赖名来自插件库 README 的「依赖」列） */
function missingDepsOf(p) {
  const set = installedNormSet();
  const deps = p && Array.isArray(p.deps) ? p.deps : [];
  return deps.filter((d) => {
    const n = normDll(d);
    if (!n) return false;
    if (set.has(n)) return false;
    for (const have of set) if (have.startsWith(n) || n.startsWith(have)) return false;
    return true;
  });
}

/** 装之前先体检：把「差什么」列出来，别让用户对着无效命令发呆 */
function preflightIssues(p, opts = {}) {
  const out = [];
  const inst = STORE.installed || {};
  if (!inst.exists) {
    out.push({
      t: '插件目录还没配',
      d: '设置里填 ServerPlugins 的路径，不然装好的 dll 没地方放。'
    });
  }
  const isApm = /^autopluginmanager$/i.test(String(p.name || ''));
  if (!inst.hasApm) {
    out.push({
      t: '没装 AutoPluginManager',
      d: '/apm 这类命令现在输入只会得到「指令无效」，只能走解压安装（dll 直接进 ServerPlugins）。'
    });
  }
  if (isApm) out.push({ t: '这个插件就是 APM 本身', d: '它不能通过 /apm 来装自己，只能手动放 dll。' });
  const miss = missingDepsOf(p);
  if (miss.length) {
    out.push({
      t: '缺依赖：' + miss.join('、'),
      d: '依赖不在 ServerPlugins 里，目标插件启动时会直接加载失败；解压安装时我会在包里帮你把它们勾上。'
    });
  }
  if (opts.route === 'unpack' && !p.download) {
    out.push({ t: '这个源没有下载直链', d: '只能去仓库 Releases 找已编译的 dll，再用「本机 dll 安装」。' });
  }
  return out;
}

function pluginCard(p) {
  const deps = (p.deps || []).length ? `<span class="tag gold">依赖 ${esc((p.deps || []).join(' / '))}</span>` : '';
  const tested = p.tested ? `<span class="tag">TShock ${esc(p.tested)}</span>` : '';
  const stars = p.source === 'community' ? `<span class="tag">★ ${esc(p.stars)}</span>` : '';
  const lang = p.lang ? `<span class="tag">${esc(p.lang)}</span>` : '';
  const when = p.updatedAt ? new Date(p.updatedAt).toLocaleDateString('zh-CN') : '';
  const author = p.author ? `<span class="mini muted">by ${esc(p.author)}</span>` : '';
  const primary =
    p.source === 'community'
      ? `<button class="btn small" data-pact="install" data-id="${esc(p.id)}">看仓库</button>`
      : `<button class="btn small primary" data-pact="install" data-id="${esc(p.id)}">安装</button>`;
  const unzip = p.download
    ? `<button class="btn small" data-pact="unpack" data-id="${esc(p.id)}" title="下载插件包并解压，勾选要装的 dll">解压安装</button>`
    : '';
  const zh = zhOf(p);
  const rawDesc = String(p.desc || '').trim();
  const inst = installedMatch(p);
  const instTag = inst ? `<span class="tag green" title="${esc(inst.file)}">已装</span>` : '';
  const descHtml = zh
    ? `<p class="pdesc zh" title="${esc(rawDesc)}">${esc(zh)}</p>`
    : `<p class="pdesc"${rawDesc ? ` title="${esc(rawDesc)}"` : ''}>${esc(rawDesc || '（没有简介）')}</p>`;
  return `<div class="pcard ${p.archived ? 'archived' : ''}">
    <div class="pcard-head"><b title="${esc(p.name)}">${esc(p.name)}</b>${instTag}${p.archived ? '<span class="tag red">已归档</span>' : ''}</div>
    ${descHtml}
    <div class="ptags">${tested}${deps}${stars}${lang}${when ? `<span class="tag">${esc(when)}</span>` : ''}</div>
    <div class="pcard-foot">${author}<span class="pbtns">${primary}${unzip}<button class="btn small ghost" data-pact="detail" data-id="${esc(p.id)}">详情</button></span></div>
  </div>`;
}

function openStoreDetail(p) {
  const rows = [];
  if (p.author) rows.push(`<dt>作者</dt><dd>${esc(p.author)}</dd>`);
  if (p.fullName) rows.push(`<dt>仓库</dt><dd class="mono">${esc(p.fullName)}</dd>`);
  if (p.tested) rows.push(`<dt>兼容</dt><dd>TShock ${esc(p.tested)}</dd>`);
  if (p.deps && p.deps.length) rows.push(`<dt>依赖</dt><dd>${esc(p.deps.join(' / '))}</dd>`);
  if (p.source === 'community') rows.push(`<dt>星标</dt><dd>★ ${esc(p.stars)} · fork ${esc(p.forks)}</dd>`);
  if (p.updatedAt) rows.push(`<dt>更新</dt><dd>${esc(fmtTime(Date.parse(p.updatedAt)))}</dd>`);
  if ((p.topics || []).length) rows.push(`<dt>标签</dt><dd>${esc(p.topics.join(' · '))}</dd>`);

  const links = [];
  if (p.repo) links.push(`<a class="btn small ghost" href="${esc(p.repo)}" target="_blank" rel="noreferrer">打开仓库</a>`);
  if (p.doc) links.push(`<a class="btn small ghost" href="${esc(p.doc)}" target="_blank" rel="noreferrer">插件文档</a>`);
  if (p.download) links.push(`<a class="btn small ghost" href="${esc(p.download)}" target="_blank" rel="noreferrer">下载地址</a>`);

  const steps =
    p.source === 'cn'
      ? `<ol class="mini" style="margin:6px 0 0 18px;padding:0">
          <li>服务器里装好 <b>AutoPluginManager</b>（APM），它会给插件补依赖。</li>
          <li>控制台执行 <code>${esc(p.install.cmd)}</code>，或在游戏里用管理员账号输入。</li>
          <li>没装 APM 就把 Plugins.zip 解压后丢进 ServerPlugins，重启服务器。</li>
        </ol>`
      : p.source === 'official'
      ? `<ol class="mini" style="margin:6px 0 0 18px;padding:0">
          <li>下载 dll（或 zip 解压出 dll）。</li>
          <li>丢进 <code>ServerPlugins</code> 目录。</li>
          <li>重启服务器；兼容版本对不上就先别装。</li>
        </ol>`
      : `<ol class="mini" style="margin:6px 0 0 18px;padding:0">
          <li>这个源只给了仓库地址，去 Releases 找已编译的 dll。</li>
          <li>没有 Release 就要自己用 <code>dotnet build</code> 编译。</li>
          <li>丢进 <code>ServerPlugins</code> 后重启服务器。</li>
        </ol>`;

  $('#modalTitle').textContent = p.name;
  const zhDesc = zhOf(p);
  const descBlock = zhDesc
    ? `<p>${esc(zhDesc)}</p>
       <details class="orig"><summary class="mini muted">看英文原文</summary>
       <p class="mini muted" style="margin:6px 0 0">${esc(p.desc || '')}</p></details>`
    : `<p>${esc(p.desc || '（没有简介）')}</p>
       ${p.desc && !/[\u4e00-\u9fa5]/.test(p.desc) ? `<button class="btn small ghost" id="modalZh" style="margin-top:6px">翻译成中文</button>` : ''}`;
  $('#modalBody').innerHTML = `
    ${descBlock}
    ${rows.length ? `<div class="kv" style="margin-top:12px">${rows.join('')}</div>` : ''}
    <h4 style="margin:16px 0 4px">安装</h4>
    ${steps}
    <div class="btn-row" style="margin-top:12px">${links.join('')}
      ${p.install ? `<button class="btn small" data-copy="${esc(p.install.cmd)}">复制命令</button>` : ''}
    </div>`;
  $('#modalOk').textContent = '关闭';
  $('#modalOk').className = 'btn primary';
  $('#modalCancel').style.display = 'none';
  $('#modalBody').querySelectorAll('[data-copy]').forEach((b) => {
    b.addEventListener('click', () => copyText(b.dataset.copy, '命令已复制'));
  });
  const zhBtn = $('#modalZh');
  if (zhBtn) {
    zhBtn.addEventListener('click', async () => {
      zhBtn.disabled = true;
      zhBtn.textContent = '翻译中…';
      const r = await api('/api/store/translate', { body: { texts: [p.desc] } });
      if (r.ok && r.map) {
        Object.assign(TRANSLATE.cache, r.map);
        openStoreDetail(p);
      } else {
        toast('翻译失败', r.error || '翻译服务没响应，稍后再试', 'err');
        zhBtn.disabled = false;
        zhBtn.textContent = '翻译成中文';
      }
    });
  }
  $('#modal').classList.remove('hide');
  modalResolver = () => {};
}

async function installPlugin(p) {
  if (p.source === 'cn') {
    const apmOn = !!(STORE.installed && STORE.installed.hasApm);
    const isApm = /^autopluginmanager$/i.test(String(p.name || ''));
    const issues = preflightIssues(p);
    // /apm 是 APM 自己提供的命令：APM 没装、要装的正是 APM、或者缺依赖，都别让用户对着无效命令干等
    const blocked = isApm || !apmOn || missingDepsOf(p).length > 0;
    if (blocked) {
      const ok = await confirmDialog({
        title: `装 ${p.name} 之前，先看这几条`,
        body: `${issuesHtml(issues)}
          <p class="mini muted" style="margin-top:10px">点「补齐并解压安装」：我会下载插件包，自动把 <b>${esc(
            [p.name].concat(missingDepsOf(p)).join(' + ')
          )}</b> 在清单里勾好，你确认一下就能装。</p>`,
        okText: '补齐并解压安装',
        danger: false
      });
      if (ok) return unpackRemote(p, { ask: false });
      return;
    }
    const ok = await confirmDialog({
      title: `安装 ${p.name}`,
      body: `<p>将通过 AutoPluginManager 安装：</p><p class="mono" style="margin:8px 0">${esc(p.install.cmd)}</p>
      ${p.deps && p.deps.length ? `<p class="mini muted">依赖：${esc(p.deps.join(' / '))}（APM 会自动装）</p>` : ''}
      <p class="mini muted">需要服务器已装 APM 且有 tshock.apm 权限；装完记得 /reload 或重启。</p>`,
      okText: '执行安装'
    });
    if (!ok) return;
    return doCmd(p.install.cmd, `安装 ${p.name}`);
  }
  if (p.source === 'official') {
    if (!p.download) return toast('没有直链', '这个插件只给了仓库地址，去详情页打开仓库找 dll', 'err');
    const file = (p.download.split('/').pop() || p.name + '.dll').split('?')[0];
    const issues = preflightIssues(p);
    const ok = await confirmDialog({
      title: issues.length ? `下载 ${file} 之前，先看这几条` : `下载到 ServerPlugins`,
      body: `<p>把 <b>${esc(file)}</b> 下载到本机插件目录：</p>
      <p class="mono mini" style="word-break:break-all">${esc(p.download)}</p>
      <p class="mini muted">只会落盘 .dll / .zip，超过 20 MB 会被拒绝。下载完还需要重启服务器才会加载。</p>
      ${issues.length ? issuesHtml(issues) : ''}`,
      okText: '仍然下载',
      danger: false
    });
    if (!ok) return;
    const r = await api('/api/store/download', { body: { url: p.download, name: file } });
    r.ok ? toast('下载完成', `${r.file}（${fmtSize(r.bytes)}）· ${r.note}`) : toast('下载失败', r.error, 'err');
    return loadInstalled();
  }
  window.open(p.repo, '_blank', 'noreferrer');
}

/** 把「差什么」渲染成一张小清单 */
function issuesHtml(list) {
  if (!list || !list.length) return '';
  return `<div class="issue-list">${list
    .map((i) => `<div class="issue"><b>${esc(i.t)}</b><span class="mini muted">${esc(i.d)}</span></div>`)
    .join('')}</div>`;
}

/* ---------------- 插件包解压安装：下载/选文件 → 勾 dll → 装 ---------------- */

async function unpackRemote(p, opts = {}) {
  if (!p.download) return toast('没有下载地址', '这个源只给了仓库，去详情页打开仓库找已编译的 dll', 'err');
  if (opts.ask !== false) {
    const ok = await confirmDialog({
      title: `解压安装 ${p.name}`,
      body: `<p>把插件包下载下来（主站不通会自动换镜像），解压后列出里面的 dll，让你勾选。</p>
      <p class="mono mini" style="word-break:break-all;margin:8px 0">${esc(p.download)}</p>
      <p class="mini muted">包一般十几 MB，慢的时候要等一两分钟。下载时右下角会出现进度条，<b>随时可以点取消</b>。装完必须重启服务器才会加载。</p>`,
      okText: '开始下载',
      danger: false
    });
    if (!ok) return;
  }
  return startUnpack(p);
}

/* -------- 插件包下载：进度托盘（右下角，可取消） -------- */

const DL = { job: null, timer: 0, lastBytes: 0, lastAt: 0, rate: 0, target: null };

function dlTrayEl() {
  let el = document.getElementById('dlTray');
  if (!el) {
    el = document.createElement('div');
    el.id = 'dlTray';
    el.className = 'dl-tray hide';
    document.body.appendChild(el);
  }
  return el;
}

function dlStatusText(j) {
  if (j.status === 'done') return '完成';
  if (j.status === 'cancelled') return '已取消';
  if (j.status === 'error') return '失败';
  if (j.pct >= 100) return '解压中';
  if (!j.bytes) return '连接中';
  return '下载中';
}

function dlRender() {
  const j = DL.job;
  const el = dlTrayEl();
  if (!j) {
    el.classList.add('hide');
    return;
  }
  el.classList.remove('hide');
  el.classList.toggle('is-err', j.status === 'error');
  el.classList.toggle('is-done', j.status === 'done');
  const running = j.status === 'running';
  const pct = j.total ? Math.min(100, Math.round((j.bytes / j.total) * 100)) : Math.max(0, j.pct || 0);
  const size = j.total
    ? `${fmtSize(j.bytes)} / ${fmtSize(j.total)}`
    : j.bytes
      ? `${fmtSize(j.bytes)}（对方没报总大小）`
      : '还没收到数据';
  const rate = running && DL.rate ? `${fmtSize(DL.rate)}/s` : '';
  const via = j.via ? `来源 ${esc(j.via)}${j.mirror ? '（镜像）' : ''}` : '正在连服务器…';
  el.innerHTML = `
    <div class="dl-head">
      <b title="${esc(j.name)}">${esc(j.name)}</b>
      <span class="dl-tag">${dlStatusText(j)}${running ? ` ${pct}%` : ''}</span>
    </div>
    <div class="dl-bar"><i style="width:${running ? Math.max(pct, 2) : j.status === 'done' ? 100 : 0}%"></i></div>
    <div class="dl-meta">${size}${rate ? ` · ${rate}` : ''} · ${via}</div>
    ${j.status === 'error' ? `<div class="dl-meta danger">${esc(j.error || '下载失败')}</div>` : ''}
    ${j.status === 'cancelled' ? `<div class="dl-meta">你已经取消了这次下载，什么都没写进 ServerPlugins。</div>` : ''}
    <div class="dl-acts">
      ${
        running
          ? `<button class="btn small ghost" id="dlCancel" type="button">取消下载</button>`
          : `<button class="btn small ghost" id="dlClose" type="button">关闭</button>`
      }
    </div>`;
  const cancel = $('#dlCancel');
  if (cancel) cancel.addEventListener('click', () => cancelUnpack());
  const close = $('#dlClose');
  if (close) close.addEventListener('click', () => dlHide());
}

function dlHide() {
  if (DL.timer) {
    clearTimeout(DL.timer);
    DL.timer = 0;
  }
  DL.job = null;
  DL.target = null;
  dlRender();
}

async function cancelUnpack() {
  const j = DL.job;
  if (!j || j.status !== 'running') return dlHide();
  const r = await api('/api/store/unpack/cancel', { body: { id: j.id } });
  if (!r.ok) return toast('取消失败', r.error, 'err');
  DL.job = r.job;
  dlRender();
  toast('已取消下载', '没有写进 ServerPlugins，插件目录没被动过');
  DL.timer = setTimeout(() => dlHide(), 4000);
}

async function startUnpack(p) {
  const r = await api('/api/store/unpack', { body: { url: p.download, name: p.name } });
  if (!r.ok) {
    if (r.running) return toast('已经在下了', '右下角那个进度条还在走，等它完或者先点取消');
    return toast('开不了下载', r.error || '未知错误', 'err');
  }
  DL.job = r.job;
  DL.target = p;
  DL.lastBytes = 0;
  DL.lastAt = Date.now();
  DL.rate = 0;
  dlRender();
  pollUnpack();
}

async function pollUnpack() {
  const j = DL.job;
  if (!j) return;
  if (j.status !== 'running') return;
  const r = await api(`/api/store/unpack/progress?id=${encodeURIComponent(j.id)}`);
  if (!DL.job || DL.job.id !== j.id) return; // 期间被关掉/换了任务
  if (!r.ok) {
    // 任务没了（面板重启之类），别一直转圈
    if (r.error && /不在了/.test(r.error)) {
      DL.job = Object.assign({}, j, { status: 'error', error: '面板重启过，这个下载任务已经没了，重新点一次吧' });
      return dlRender();
    }
    DL.timer = setTimeout(pollUnpack, 1200);
    return;
  }
  const job = r.job;
  const now = Date.now();
  const dt = (now - DL.lastAt) / 1000;
  if (dt >= 0.4) {
    const delta = job.bytes - DL.lastBytes;
    if (delta >= 0) DL.rate = delta / dt;
    DL.lastBytes = job.bytes;
    DL.lastAt = now;
  }
  DL.job = job;
  dlRender();
  if (job.status === 'running') {
    DL.timer = setTimeout(pollUnpack, 600);
    return;
  }
  if (job.status === 'done') {
    const n = (job.list || []).length;
    toast('下载完成', `解压出 ${n} 个 dll · 来源 ${job.via} · ${fmtSize(job.bytes)}`);
    const target = DL.target;
    DL.timer = setTimeout(() => {
      dlHide();
      if (n) return stagedInstall({ token: job.token, files: job.list }, target);
      toast('包里没有能装的 dll', '这个包里全是运行时 dll，被过滤掉了', 'err');
    }, 900);
  }
}

async function unpackLocal(kind) {
  const picked = await api('/api/store/pick-file', { body: { kind } });
  if (!picked.ok) return toast('选文件失败', picked.error, 'err');
  if (picked.cancelled || !picked.path) return;
  if (kind === 'dll') {
    const r = await api('/api/store/install-dll', { body: { path: picked.path } });
    r.ok ? toast('已装好', `${r.file} · 重启服务器后加载`) : toast('安装失败', r.error, 'err');
    return loadInstalled();
  }
  const r = await api('/api/store/unpack-local', { body: { path: picked.path } });
  if (!r.ok) return toast('解压失败', r.error, 'err');
  return stagedInstall(r);
}

/**
 * 从解压清单里挑「目标插件 + 它缺的依赖」。
 * 名字对不上就按前缀认（AutoBroadcast → AutoBroadcast.dll / AutoBroadcast-v2.dll）。
 */
function pickForTarget(files, target) {
  const picks = [];
  for (const w of [target.name].concat(target.deps || [])) {
    const n = normDll(w);
    const hit = files.find((f) => normDll(f.name) === n) || files.find((f) => normDll(f.name).startsWith(n));
    if (hit && !picks.includes(hit.name)) picks.push(hit.name);
  }
  const missing = (target.deps || []).filter((d) => !picks.some((n) => normDll(n) === normDll(d)));
  return { picks, missing };
}

/**
 * 列出解压出来的 dll，勾选后复制进 ServerPlugins。
 * 传了 target（市场里那条插件记录）时：
 *   - 「自动挑 dll 直接装」开着、且目标插件和依赖都在包里 → 不弹窗，直接装
 *   - 缺依赖 / 一个都没认出来 / 用户关掉了自动挑 → 弹清单，并把能认出的先勾好
 */
async function stagedInstall(r, target) {
  const files = r.files || [];
  const auto = target ? pickForTarget(files, target) : { picks: [], missing: [] };
  const askPick = localStorage.getItem('store.askPick') === '1';

  if (target && auto.picks.length && !auto.missing.length && !askPick) {
    const res = await api('/api/store/install-staged', { body: { token: r.token, files: auto.picks } });
    if (!res.ok) return toast('安装失败', res.error, 'err');
    toast(
      `已自动挑好并装进 ServerPlugins`,
      `${res.added.map((x) => x.file).join('、')} · 重启服务器后加载；装错了去「插件」页删掉`
    );
    if (res.skipped && res.skipped.length) toast('这些没装上', res.skipped.join('、'), 'err');
    return loadInstalled();
  }

  const notes = [];
  if (auto.picks.length) notes.push(`已替你勾上：${auto.picks.join('、')}`);
  if (auto.missing.length)
    notes.push(`包里没有这些依赖：${auto.missing.join('、')}，装上后目标插件仍会加载失败，需要单独找它的 6.x 版本 dll`);

  const picked = await checklistDialog({
    title: target ? `装 ${target.name}：确认要落盘的 dll` : `选择要装的插件（${files.length} 个 dll）`,
    files,
    preselect: auto.picks,
    notes,
    okText: '安装选中'
  });
  if (!picked.length) return;
  const res = await api('/api/store/install-staged', { body: { token: r.token, files: picked } });
  if (!res.ok) return toast('安装失败', res.error, 'err');
  toast('已装好', `${res.added.map((x) => x.file).join('、')} · 重启服务器后加载`);
  if (res.skipped && res.skipped.length) toast('这些没装上', res.skipped.join('、'), 'err');
  return loadInstalled();
}

function checklistDialog({ title = '选择插件', files = [], okText = '安装选中', preselect = [], notes = [] }) {
  const pre = new Set(preselect.map((n) => String(n).toLowerCase()));
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = `
    ${notes.length ? `<div class="issue-list">${notes.map((n) => `<div class="issue"><span>${esc(n)}</span></div>`).join('')}</div>` : ''}
    <p class="mini muted">勾选要放进 <code class="mono">ServerPlugins</code> 的插件。有依赖的（例如 LazyAPI）建议一起勾上，否则插件会因为缺依赖而加载失败。</p>
    <div class="stage-list">
      ${files
        .map(
          (f) => `<label class="stage-item"><input type="checkbox" class="stagePick" value="${esc(f.name)}" ${
            pre.has(String(f.name).toLowerCase()) ? 'checked' : ''
          } />
        <span class="mono stage-name">${esc(f.name)}</span><span class="mini muted">${fmtSize(f.size)}</span></label>`
        )
        .join('')}
    </div>
    <div class="btn-row" style="margin-top:10px">
      <button class="btn small ghost" id="stageAll" type="button">全选</button>
      <button class="btn small ghost" id="stageNone" type="button">全不选</button>
    </div>
    <p class="mini muted" style="margin-top:8px">注意：这些 dll 多是按 TShock 5.x 编译的，你的服务端是 6.x 时可能加载失败。装完重启，再看控制台日志里有没有 <code class="mono">Could not load plugin</code>。</p>`;
  const ok = $('#modalOk');
  ok.textContent = okText;
  ok.className = 'btn primary';
  $('#modalCancel').style.display = '';
  $('#modal').classList.remove('hide');
  const all = $('#stageAll');
  const none = $('#stageNone');
  if (all) all.addEventListener('click', () => $$('.stagePick').forEach((c) => (c.checked = true)));
  if (none) none.addEventListener('click', () => $$('.stagePick').forEach((c) => (c.checked = false)));
  return new Promise((resolve) => {
    modalResolver = (yes) => {
      const picked = yes ? $$('.stagePick').filter((c) => c.checked).map((c) => c.value) : [];
      resolve(picked);
    };
  });
}

async function togglePlugin(file) {
  const r = await api('/api/store/toggle', { body: { file } });
  r.ok ? toast(r.enabled ? '已启用' : '已停用', `${r.file} · ${r.note}`) : toast('操作失败', r.error, 'err');
  await loadInstalled();
}

async function openInExplorer() {
  toast('目录位置', '见设置页的「插件目录」，或直接复制路径到资源管理器');
}

async function loadInstalled() {
  const box = $('#installedBox');
  const r = await api('/api/store/installed');
  STORE.installed = r;
  if (!box) return;
  if (!r.ok) {
    box.innerHTML = '读取失败';
    return;
  }
  if (!r.exists) {
    box.innerHTML = `<div class="empty" style="padding:14px">还没配置插件目录（ServerPlugins）。去 <a href="#/settings">设置</a> 填路径后就能在这里启停插件。<br>
      <span class="mini">典型位置：%USERPROFILE%\\Documents\\My Games\\Terraria\\TShock\\ServerPlugins</span></div>`;
    return;
  }
  if (!r.plugins.length) {
    box.innerHTML = `<div class="empty" style="padding:14px">目录是空的：${esc(r.dir)}</div>`;
    return;
  }
  box.innerHTML = `<div class="mini muted" style="margin-bottom:8px">${esc(r.dir)} · ${r.plugins.length} 个 dll</div>
  <table><thead><tr><th>插件文件</th><th>大小</th><th>修改时间</th><th class="right">状态</th></tr></thead><tbody>
  ${r.plugins
    .map(
      (p) => `<tr class="${p.enabled ? '' : 'dim'}">
      <td class="mono">${esc(p.file)}</td>
      <td class="mini muted">${fmtSize(p.size)}</td>
      <td class="mini muted">${esc(fmtTime(p.mtime))}</td>
      <td class="right nowrap"><span class="tag ${p.enabled ? 'green' : ''}">${p.enabled ? '已启用' : '已停用'}</span>
        <button class="btn small ghost" data-pact="toggle" data-id="${esc(p.file)}">${p.enabled ? '停用' : '启用'}</button></td>
    </tr>`
    )
    .join('')}
  </tbody></table>
  <div class="note">停用只是把文件改成 <span class="mono">.dll.disabled</span>，重启服务器后不再加载；启停都要重启才生效。</div>`;

  // 已装列表回来后重画一遍卡片，好给对得上的插件打上「已装」
  if ($('#storeGrid')) renderStoreGrid();
}

function copyText(text, okMsg) {
  if (!text) return;
  navigator.clipboard
    .writeText(text)
    .then(() => toast(okMsg || '已复制', text.slice(0, 80)))
    .catch(() => toast('复制失败', '浏览器不给剪贴板权限，手动选一下吧', 'err'));
}

/* ------------------------------ 世界 ------------------------------ */

async function renderWorld(view) {
  if (!S.state) await loadState();
  const world = (S.state && S.state.world) || {};
  const files = await api('/api/files?kind=worlds');
  const worldFiles = files.ok ? files.files : [];
  let instData = { active: '', items: [] };
  try {
    const ir = await api('/api/world/instances');
    if (ir.ok && ir.data) instData = ir.data;
  } catch {}
  const instItems = instData.items || [];
  const activeInst = instItems.find((x) => x.isActive) || instItems.find((x) => x.id === instData.active) || null;
  const otherInsts = instItems.filter((x) => activeInst ? x.id !== activeInst.id : !x.isActive);
  const activeInstId = activeInst ? activeInst.id : instData.active || '';
  const activeInstName = activeInst ? activeInst.name : '';

  view.innerHTML = `
  ${cmdTargetBar('下面这些命令发给')}
  <div class="grid g4" style="margin-bottom:16px">
    <div class="card"><div class="stat"><span class="k">世界名</span><span class="v" style="font-size:16px">${esc(world.name || '-')}</span></div></div>
    <div class="card"><div class="stat"><span class="k">尺寸</span><span class="v" style="font-size:16px">${esc(fmtWorldSize(world.size))}</span></div></div>
    <div class="card"><div class="stat"><span class="k">时间</span><span class="v" style="font-size:16px">${esc(world.time || '-')}</span></div></div>
    <div class="card"><div class="stat"><span class="k">血月</span><span class="v" style="font-size:16px">${world.bloodmoon ? '进行中' : '无'}</span></div></div>
  </div>

  <div class="grid g2">
    <div class="card">
      <h3><span class="dot"></span>时间控制</h3>
      <p class="muted" style="margin-top:-4px;font-size:13px">走的是 TShock 的 <code class="mono">/time</code>，游戏内立刻生效。</p>
      <div class="btn-row" style="margin-top:12px">
        <button class="btn" data-cmd="/time day">黎明 04:30</button>
        <button class="btn" data-cmd="/time noon">正午 12:00</button>
        <button class="btn" data-cmd="/time dusk">黄昏 18:00</button>
        <button class="btn" data-cmd="/time midnight">午夜 00:00</button>
      </div>
      <div class="search-row" style="margin-top:14px">
        <input id="customTime" placeholder="自定义，例如 13:45" />
        <button class="btn" id="setTimeBtn">设置</button>
      </div>
    </div>

    <div class="card">
      <h3><span class="dot"></span>世界事件</h3>
      <div class="btn-row">
        <button class="btn" data-act="bloodmoon">切换血月</button>
        <button class="btn" data-act="meteor">砸陨石</button>
        <button class="btn" data-act="butcher">清理 NPC</button>
        <button class="btn" data-act="settle">液体沉降</button>
        <button class="btn" data-act="eclipse">日食</button>
        <button class="btn" data-act="invasion">哥布林入侵</button>
      </div>
      <div style="margin-top:16px;display:flex;align-items:center;justify-content:space-between;gap:10px">
        <div><b>自动保存</b><div class="mini muted">对应 /v2/world/autosave/state/{bool}</div></div>
        <button class="btn small" id="autosaveBtn">切换</button>
      </div>
      <div class="note warn">血月 / 陨石 / 日食 / 入侵会真的改变世界进程，先跟玩家打个招呼。</div>
    </div>
  </div>

  <div class="card" style="margin-top:16px">
    <h3><span class="dot"></span>世界存档 <span class="sub">${activeInstName ? esc(activeInstName) + ' · ' : ''}${esc(files.dir || '未配置目录')}</span></h3>
    <div class="btn-row" style="margin-bottom:12px">
      <button class="btn primary" data-act="save">立即保存世界</button>
      <button class="btn" data-act="backup">备份世界文件</button>
      <button class="btn ghost" id="openSettings">改存档目录</button>
    </div>
    ${worldFiles.length ? fileTable(worldFiles, 'worlds') : `<div class="empty">当前实例还没有世界存档。<br>去控制台新建一个，或在下方把其他服务器的地图移入本服。</div>`}
    <div class="note">删世界会连它的 <code>.bak</code> 旧存档一起挪进 <code>data\\recycle\\</code>，不是直接抹掉；服务器正跑着某个世界时，那个世界不让删（先停服）。</div>
  </div>

  <div class="card" style="margin-top:16px" id="worldClassifyCard">
    <h3><span class="dot"></span>其他服务器的世界 <span class="sub">可以把地图移到当前实例「${esc(activeInstName || '当前')}」专属使用</span></h3>
    <div class="note" style="margin-top:0">各实例的世界目录彼此独立，地图文件按实例分类存放，不会混在一起。移入前两边都要先停服，移动会连同 .bak 旧存档一起移走。</div>
    ${
      otherInsts.length
        ? otherInsts
            .map(
              (o) => `<div class="world-group" style="margin-top:12px">
        <div class="wg-head" style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:6px">
          <b>${esc(o.name || o.id)}</b>
          <span class="tag">${o.type === 'vanilla' ? '原版' : 'TShock'}</span>
          ${o.running ? '<span class="pill ok">运行中</span>' : '<span class="pill">未运行</span>'}
          <span class="mini muted mono">${esc(o.worldsDir || '')}</span>
        </div>
        ${
          o.worlds && o.worlds.length
            ? `<div class="wmove-list">${o.worlds
                .map(
                  (w) => `<div class="wmove-row">
              <div class="wmove-info">
                <div class="mono">${esc(w.file)}</div>
                <div class="mini muted">${fmtSize(w.size)} · ${esc(fmtTime(w.mtime))}</div>
              </div>
              <button class="btn small primary" type="button" data-world-move="${esc(w.file)}" data-from="${esc(o.id)}">移入本服</button>
            </div>`
                )
                .join('')}</div>`
            : '<div class="mini muted">没有世界存档</div>'
        }
      </div>`
            )
            .join('')
        : '<div class="mini muted" style="margin-top:8px">没有其他服务器</div>'
    }
  </div>`;

  view.addEventListener('click', async (e) => {
    const mv = e.target.closest('[data-world-move]');
    if (mv && activeInstId) {
      const fromId = mv.dataset.from;
      const name = mv.dataset.worldMove;
      const fromInst = otherInsts.find((x) => x.id === fromId);
      const fromName = fromInst ? fromInst.name || fromInst.id : fromId;
      const tt = (k) => (window.PlazaI18N && window.PlazaI18N.t ? window.PlazaI18N.t(k) : k);
      const ok = await confirmDialog({
        title: tt('移入当前实例？'),
        body: `<p>${esc(tt('把这个世界移到当前实例：'))} <code>${esc(name)}</code>（${esc(fromName)} → ${esc(activeInstName || activeInstId)}）</p><p class="mini muted">${esc(tt('地图文件会换成当前实例的目录保存，之后只归当前实例使用；两边服务器都要先停止。'))}</p>`,
        okText: tt('移入本服')
      });
      if (!ok) return;
      const r = await api('/api/world/move', { body: { fromId, toId: activeInstId, name, mode: 'move' } });
      if (!r.ok) return toast(tt('移不了'), r.error, 'err');
      toast(tt('已移入'), r.note || `${name} → ${activeInstName || activeInstId}`);
      setTimeout(() => render(), 300);
      return;
    }
    const cmdBtn = e.target.closest('[data-cmd]');
    if (cmdBtn) return doCmd(cmdBtn.dataset.cmd, cmdBtn.textContent.trim());
    const del = e.target.closest('[data-del]');
    if (del) return deleteArchiveFile(del.dataset.kind || 'worlds', del.dataset.del);
    const act = e.target.closest('[data-act]');
    if (act) {
      const a = act.dataset.act;
      if (a === 'bloodmoon') {
        const on = await confirmDialog({ title: '血月', body: '要把血月切成开启还是关闭？', okText: '开启', danger: false });
        if (on === undefined) return;
        const r = await api('/api/world/bloodmoon', { body: { state: on } });
        r.ok ? toast('已切换', '血月状态已更新') : toast('失败', r.error, 'err');
        return;
      }
      if (a === 'meteor') {
        const ok = await confirmDialog({ title: '砸陨石', body: '会在世界上随机砸下一颗陨石，可能砸坏建筑。确认？', okText: '砸' });
        if (!ok) return;
        const r = await api('/api/world/meteor', { method: 'POST' });
        return r.ok ? toast('已触发', (r.data && r.data.response) || '陨石落下') : toast('失败', r.error, 'err');
      }
      if (a === 'butcher') return doButcher();
      if (a === 'settle') return doCmd('/settle', '液体沉降');
      if (a === 'eclipse') return doCmd('/eclipse', '日食');
      if (a === 'invasion') return doCmd('/invasion goblin', '哥布林入侵');
      if (a === 'save') return doSaveWorld();
      if (a === 'backup') return doBackup(['worlds']);
    }
    if (e.target.id === 'setTimeBtn') {
      const v = $('#customTime').value.trim();
      if (!/^\d{1,2}:\d{2}$/.test(v)) return toast('格式不对', '像 13:45 这样填', 'err');
      return doCmd(`/time ${v}`, `设为 ${v}`);
    }
    if (e.target.id === 'autosaveBtn') {
      const on = await confirmDialog({
        title: '自动保存',
        body: '点「开启」= 打开自动保存；点「取消」= 关闭自动保存。',
        okText: '开启',
        danger: false
      });
      const r = await api('/api/world/autosave', { body: { enabled: !!on } });
      r.ok ? toast('已设置', `自动保存：${on ? '开启' : '关闭'}`) : toast('失败', r.error, 'err');
      return;
    }
    if (e.target.id === 'openSettings') location.hash = '#/settings';
  });
}

function fileTable(files, kind) {
  const label = kind === 'worlds' ? '世界' : '角色';
  return `<table>
    <thead><tr><th>文件名</th><th>大小</th><th>修改时间</th><th class="right">操作</th></tr></thead>
    <tbody>
      ${files
        .map(
          (f) => `<tr>
        <td class="mono">${esc(f.name)}</td>
        <td>${fmtSize(f.size)}</td>
        <td class="muted">${esc(fmtTime(f.mtime))}</td>
        <td class="right nowrap">
          <a class="btn small ghost" href="/api/files/download?kind=${kind}&name=${encodeURIComponent(f.name)}">下载</a>
          <button class="btn small danger" data-del="${esc(f.name)}" data-kind="${kind}" title="删掉这个${label}">删除</button>
        </td>
      </tr>`
        )
        .join('')}
    </tbody>
  </table>`;
}

/* 删除世界/角色存档：先问一句，再挪进 data\recycle\<时间戳>\，不硬删 */
async function deleteArchiveFile(kind, name) {
  const isWorld = kind === 'worlds';
  const ok = await confirmDialog({
    title: isWorld ? '删除这个世界' : '删除这个角色存档',
    body: `确认删掉 <code>${esc(name)}</code>？${isWorld ? '<br>它的 <code>.bak</code> 旧存档会一起删。' : ''}<br><span class="muted">不是直接抹掉：文件会先挪进 <code>data\\recycle\\时间戳\\</code>，后悔了能从那儿捞回来。</span>`,
    okText: '删除'
  });
  if (!ok) return false;
  const r = await api('/api/files/delete', { body: { kind, name } });
  if (!r.ok) {
    toast('删不了', r.error, 'err');
    return false;
  }
  const where = String(r.trash || '').replace(/^.*?[\\/]data[\\/]/, 'data\\');
  toast('已删除', `${r.moved.join('、')} 已挪进 ${where}`);
  setTimeout(() => render(), 300);
  return true;
}

/* ------------------------------ 玩家页 ------------------------------ */

async function renderPlayers(view) {
  if (!S.state) await loadState();
  const status = (S.state && S.state.status) || {};
  const players = normalizePlayers(status.players);

  view.innerHTML = `${serverSelectorBar('查看服务器')}
  <div class="card" style="margin-bottom:16px">
    <h3><span class="dot"></span>在线玩家 <span class="sub">${players.length} 人 · 每 ${(S.info && S.info.pollMs) / 1000 || 5} 秒自动刷新</span></h3>
    ${
      players.length
        ? `<table>
      <thead><tr><th>昵称</th><th>账号</th><th>用户组</th><th>生命</th><th>坐标</th><th class="right">操作</th></tr></thead>
      <tbody>
      ${players
        .map(
          (p) => `<tr>
        <td><b>${esc(p.nickname || p.name)}</b></td>
        <td class="muted">${esc(p.username || '未注册')}</td>
        <td><span class="tag">${esc(p.group || '-')}</span></td>
        <td>${p.hp !== undefined ? hpBar(p.hp, p.maxhp) + `<span class="mini muted">${esc(p.hp)}/${esc(p.maxhp)}</span>` : '<span class="mini muted">-</span>'}</td>
        <td class="mono mini">${esc(p.position || '-')}</td>
        <td class="right nowrap">
          <button class="btn small" data-p="${esc(p.nickname || p.name)}" data-a="detail">详情</button>
          <button class="btn small ghost" data-p="${esc(p.nickname || p.name)}" data-a="mute">禁言</button>
          <button class="btn small ghost" data-p="${esc(p.nickname || p.name)}" data-a="kill">击杀</button>
          <button class="btn small ghost" data-p="${esc(p.nickname || p.name)}" data-a="kick">踢出</button>
          <button class="btn small danger" data-p="${esc(p.nickname || p.name)}" data-a="ban">封禁</button>
        </td>
      </tr>`
        )
        .join('')}
      </tbody></table>`
        : `<div class="empty">${activeServerInfo().type==='vanilla'?'原版服现在没有人在线（或未运行）':'现在没有人在线'}</div>`
    }
  </div>

  <div class="grid g2">
    <div class="card">
      <h3><span class="dot"></span>快捷操作</h3>
      ${cmdTargetBar('这些操作发给')}
      <div class="btn-row">
        <button class="btn" data-all="muteall">全服禁言</button>
        <button class="btn" data-all="playing">列出在线</button>
        <button class="btn ghost" data-all="broadcast">广播</button>
      </div>
      <div class="note">“封禁”走的是 TShock 的玩家封禁接口（会记账号 / 角色 / IP），解封在「封禁」页。</div>
    </div>
    <div class="card">
      <h3><span class="dot"></span>最近上线</h3>
      <div id="auditPlayers" class="mono log-box" style="max-height:180px">加载中…</div>
    </div>
  </div>`;

  view.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-a]');
    if (btn) {
      const name = btn.dataset.p;
      const a = btn.dataset.a;
      if (a === 'detail') return openPlayerDetail(name);
      return doPlayerAction(a, name, '');
    }
    const all = e.target.closest('[data-all]');
    if (all) {
      if (all.dataset.all === 'muteall') {
        const ok = await confirmDialog({ title: '全服禁言', body: '确认对全服执行 /muteall？', okText: '执行' });
        if (ok) return doCmd('/muteall', '全服禁言');
      }
      if (all.dataset.all === 'playing') return doCmd('/playing', '在线列表');
      if (all.dataset.all === 'broadcast') return doBroadcast();
    }
  });

  const box = $('#auditPlayers');
  const r = await api('/api/audit?limit=10');
  if (box) {
    box.innerHTML = r.ok && r.logs.length
      ? r.logs.filter((l) => l.action.startsWith('player') || l.action === 'login.ok').map((l) => `<div>${esc(fmtTime(l.at))} · ${esc(l.action)} ${esc(l.detail ? JSON.stringify(l.detail) : '')}</div>`).join('')
      : '还没有记录';
  }
}

/* ------------------------------ 背包页 ------------------------------ */

async function renderInventory(view) {
  await ensureItemNames();
  if (!S.state) await loadState();
  const players = normalizePlayers(((S.state && S.state.status) || {}).players);
  if ((!S.invPlayer || !players.some((p)=>(p.nickname||p.name)===S.invPlayer)) && players[0]) S.invPlayer = players[0].nickname || players[0].name;
  if (!players.length) S.invPlayer = null;

  let detail = null;
  if (S.invPlayer) {
    const r = await api('/api/player?name=' + encodeURIComponent(S.invPlayer));
    if (r.ok) detail = r.data;
  }
  const items = detail ? [...normalizeInventory(detail.inventory), ...normalizeInventory(detail.armor)] : [];

  view.innerHTML = `${serverSelectorBar('查看服务器')}${activeServerInfo().type==='vanilla'?'<div class="empty" style="margin-bottom:16px">原版服没有背包读取接口，切到 TShock 服务器查看。</div>':''}
  <div class="card" style="margin-bottom:16px">
    <div class="search-row" style="align-items:center">
      <select id="invPlayer">
        ${players.map((p) => `<option ${S.invPlayer === (p.nickname || p.name) ? 'selected' : ''}>${esc(p.nickname || p.name)}</option>`).join('')}
      </select>
      <button class="btn" id="invRefresh">读取背包</button>
      <span class="mini muted">背包数据来自 TShock 的 /v3/players/read，服务器没开 SSC 也可能读不到。</span>
    </div>
    <div class="inv-grid" style="margin-top:8px">
      ${items.length ? items.map(invSlot).join('') : '<div class="empty" style="grid-column:1/-1">没有读到背包数据</div>'}
    </div>
  </div>

  <div class="grid g2">
    <div class="card">
      <h3><span class="dot"></span>发放物品 <span class="sub">走 /give</span></h3>
      <label class="field"><span>物品（英文名或数字 ID）</span>
        <input id="giveItem" list="itemList" placeholder="例如 Zenith / Terra Blade / 757" />
      </label>
      <datalist id="itemList">
        ${(window.TSHOCK_ITEMS || []).map((i) => `<option value="${esc(i.en)}">${esc(itemDisplayName(i.en))}</option>`).join('')}
      </datalist>
      <div class="grid g2" style="gap:10px">
        <label class="field"><span>数量</span><input id="giveCount" type="number" value="1" min="1" max="9999" /></label>
        <label class="field"><span>给谁</span>
          <select id="givePlayer">
            ${players.map((p) => `<option ${S.invPlayer === (p.nickname || p.name) ? 'selected' : ''}>${esc(p.nickname || p.name)}</option>`).join('')}
          </select>
        </label>
      </div>
      <button class="btn primary block" id="giveBtn">放进他的背包</button>
      <div class="note">精确 ID 建议先查「命令手册 → /id」，或者直接填物品英文名，TShock 会自己解析。</div>
    </div>

    <div class="card">
      <h3><span class="dot"></span>角色文件 (.plr) <span class="sub">.plr 文件</span></h3>
      <div id="plrBox">加载中…</div>
      <div class="btn-row" style="margin-top:12px">
        <button class="btn" id="backupPlr">备份全部角色</button>
        <button class="btn ghost" id="toFiles">到存档与备份</button>
      </div>
      <div class="note warn">
        网页端不直接改二进制 .plr（改坏了角色会废）。这里的做法是：<b>读背包 + 发放物品 + 备份/还原文件</b>。
        要精确改格子和前缀，用备份下载后拿存档编辑器改，再传回去。
      </div>
    </div>
  </div>`;

  view.addEventListener('click', async (e) => {
    if (e.target.id === 'invRefresh') {
      const sel = $('#invPlayer');
      if (sel) S.invPlayer = sel.value;
      return render(true);
    }
    if (e.target.id === 'giveBtn') {
      const item = $('#giveItem').value.trim();
      const count = Math.max(1, Number($('#giveCount').value) || 1);
      const player = $('#givePlayer').value;
      if (!item) return toast('填个物品', '物品名或 ID 都行', 'err');
      const cmd = `/give "${item}" ${count} "${player}"`;
      const ok = await confirmDialog({ title: '发放物品', body: `将执行：<br><code>${esc(cmd)}</code>`, okText: '发放', danger: false });
      if (ok) doCmd(cmd, `给 ${player} 发 ${item}×${count}`);
      return;
    }
    if (e.target.id === 'backupPlr') return doBackup(['players']);
    if (e.target.id === 'toFiles') location.hash = '#/files';
  });

  view.addEventListener('change', (e) => {
    if (e.target.id === 'invPlayer') {
      S.invPlayer = e.target.value;
      render(true);
    }
  });

  const box = $('#plrBox');
  const f = await api('/api/files?kind=players');
  if (box) {
    box.innerHTML = f.ok && f.files.length
      ? `<table><tbody>${f.files
          .slice(0, 8)
          .map((x) => `<tr><td class="mono">${esc(x.name)}</td><td class="muted">${fmtSize(x.size)}</td><td class="right"><a class="btn small ghost" href="/api/files/download?kind=players&name=${encodeURIComponent(x.name)}">下载</a></td></tr>`)
          .join('')}</tbody></table>`
      : `<div class="empty">没有读到 .plr 文件（去设置里指一下 Players 目录）</div>`;
  }
}

/* ------------------------------ AI 助手（独立对话窗口） ------------------------------ */

const CHAT_HINTS = [
  '现在服务器几个人在线？世界是白天还是晚上？',
  '把时间调到晚上，然后下雨',
  '给在场的人回满血，再给每人 20 个治疗药水',
  '备份一份世界存档',
  '看看装了哪些插件，有没有能换的',
  '把面板主题换成夜间白字，字号调大一点'
];

function chatSafe(text) {
  let s = esc(String(text == null ? '' : text));
  // 模型爱用 markdown：**粗体**、`代码`、行首 "- "，这里转成能看的样子，别把星号原样甩出来
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  s = s.replace(/^\s*[-*]\s+/gm, '· ');
  return s.replace(/\n/g, '<br>');
}

function chatArgs(a) {
  try {
    const s = JSON.stringify(a == null ? {} : a);
    return s === '{}' ? '' : s.slice(0, 220);
  } catch {
    return '';
  }
}

function chatStepHtml(m) {
  const cls = m.ok === false ? 'bad' : m.ok === null ? 'wait' : 'ok';
  const ms = m.ms ? ` <span class="mini muted">${m.ms}ms</span>` : '';
  return `<div class="chat-step ${cls}">
    <div class="cs-top"><span class="cs-tool mono">${esc(m.tool || '')}</span><span class="cs-args mini muted">${esc(chatArgs(m.args))}</span></div>
    ${m.thought ? `<div class="cs-think">${chatSafe(String(m.thought).slice(0, 240))}</div>` : ''}
    <div class="cs-brief">${chatSafe(m.brief || (m.ok === null ? '等你点允许' : ''))}${ms}</div>
  </div>`;
}

function chatMsgHtml(m) {
  if (m.role === 'user') return `<div class="chat-row me"><div class="bubble me">${chatSafe(m.text)}</div><div class="chat-ava me">我</div></div>`;
  if (m.role === 'ai') return `<div class="chat-row"><div class="chat-ava ai">✦</div><div class="bubble ai">${chatSafe(m.text)}</div></div>`;
  if (m.role === 'err') return `<div class="chat-row"><div class="chat-ava err">!</div><div class="bubble err">${chatSafe(m.text)}</div></div>`;
  if (m.role === 'step') return chatStepHtml(m);
  if (m.role === 'confirm') {
    return `<div class="chat-confirm" data-sid="${esc(m.sid || '')}">
      <div class="cc-title">这一步要动真格的，点一下才执行</div>
      <div class="cc-tool mono">${esc(m.tool || '')} ${esc(chatArgs(m.args))}</div>
      ${m.desc ? `<div class="cc-desc mini muted">${esc(m.desc)}</div>` : ''}
      ${m.thought ? `<div class="cc-desc mini muted">它有这么个想法：${chatSafe(String(m.thought).slice(0, 200))}</div>` : ''}
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small primary" data-chat-allow="1">允许，动手</button>
        <button class="btn small ghost" data-chat-allow="0">别动</button>
      </div>
    </div>`;
  }
  return '';
}

function chatRepaint() {
  const log = $('#chatLog');
  if (!log) return;
  const head = (S.chat || []).map(chatMsgHtml).join('');
  const busy = S.chatBusy
    ? `<div class="chat-row"><div class="chat-ava ai">✦</div><div class="bubble ai thinking"><span class="tdots"><i></i><i></i><i></i></span> 在想，或者在动手…</div></div>`
    : '';
  const empty = !(S.chat || []).length && !S.chatBusy;
  log.innerHTML =
    head +
    busy +
    (empty
      ? `<div class="chat-empty"><div class="ce-ico">✦</div><div class="ce-title">说人话，我来动手</div><div class="ce-sub">直接用中文说要干什么。${S.chatToolCount || ''}我能查状态、发命令、改配置、装插件、动面板外观。<br>危险动作会先弹一张卡让你点「允许」。点下面的快捷问题也能直接发。</div></div>`
      : '');
  log.scrollTop = log.scrollHeight;
  const hints = $('#chatHints');
  if (hints) {
    hints.innerHTML = CHAT_HINTS.map((h) => `<button class="chip" data-chat-hint="${esc(h)}">${esc(h)}</button>`).join('');
  }
}

async function chatRun(url, body) {
  if (S.chatBusy) return;
  S.chatBusy = true;
  chatRepaint();
  let r;
  try {
    r = await api(url, { body });
  } catch (err) {
    r = { ok: false, error: '请求失败：' + ((err && err.message) || err) };
  }
  S.chatBusy = false;
  if (!r) r = { ok: false, error: '面板没回话' };
  if (r.needLogin) {
    chatRepaint();
    return;
  }
  for (const s of r.steps || []) {
    S.chat.push(Object.assign({ role: 'step' }, s));
  }
  if (r.needConfirm) {
    S.chat.push(Object.assign({ role: 'confirm' }, r.needConfirm, { sid: r.sid || '' }));
  } else if (r.ok) {
    if (r.final) S.chat.push({ role: 'ai', text: r.final });
  } else {
    S.chat.push({ role: 'err', text: r.error || '这轮没成' });
  }
  chatRepaint();
  if (r.needConfirm) toast('等你点头', '有一步要你允许，卡片就在对话里', '');
}
async function chatSend() {
  const ta = $('#chatText');
  if (!ta || S.chatBusy) return;
  const text = ta.value.trim();
  if (!text) return;
  if (text.length > 2000) return toast('太长了', '一次说 2000 字以内', 'err');
  // 权限以眼下下拉框里选的为准，别用可能还没同步的缓存值
  const sel = $('#chatPerm');
  if (sel && sel.value) S.chatPerm = sel.value;
  ta.value = '';
  ta.style.height = 'auto';
  S.chat.push({ role: 'user', text });
  await chatRun('/api/ai/agent/start', { text, permission: S.chatPerm || undefined });
  const again = $('#chatText');
  if (again) again.focus();
}

async function renderChat(view) {
  if (!S.chat) S.chat = [];
  if (!S.chatPerm) S.chatPerm = 'confirm';

  let info = null;
  try {
    info = await api('/api/ai/agent/info');
  } catch {
    info = null;
  }
  const tools = (info && info.ok && info.tools) || [];
  S.chatToolCount = tools.length ? tools.length + ' 个工具，' : '';
  if (info && info.ok && info.permission) S.chatPerm = info.permission;

  const model = (info && info.model) || '';
  view.innerHTML = `<div class="chat-wrap">
    <div class="chat-head">
      <span class="dot"></span><b>AI 助手</b>
      <span class="mini muted mono" id="chatModel">…</span>
      <span class="tag blue" id="chatTools">${tools.length} 个工具</span>
      <select id="chatPerm" title="AI 能动到什么程度">
        <option value="readonly">只读 · 只看不动</option>
        <option value="confirm">要确认 · 动手前问我</option>
        <option value="full">全放行 · 自己决定</option>
      </select>
      <button class="btn small ghost" id="chatClear">清空</button>
    </div>
    <div class="chat-log" id="chatLog"></div>
    <div class="chat-hints" id="chatHints"></div>
    <div class="chat-in">
      <textarea id="chatText" rows="1" placeholder="直接说人话：把时间调到晚上…"></textarea>
      <button class="btn primary chat-send" id="chatSend" title="发送">发送 ↑</button>
    </div>
    <details class="chat-tools">
      <summary class="mini muted">它能用的 ${tools.length} 个工具（点开看）</summary>
      <div class="mini muted" style="margin-top:6px;line-height:1.9">${
        tools.length
          ? tools.map((t) => `<span class="tag ${t.level === 'read' ? '' : t.level === 'danger' ? 'red' : 'gold'}">${esc(t.name)}</span>`).join(' ')
          : 'AI 还没配好：去「设置」页把 baseURL、模型名填上。'
      }</div>
    </details>
  </div>`;

  // 真实在用的模型从 /api/ai/status 拿，别写死
  api('/api/ai/status')
    .then((r) => {
      const el = $('#chatModel');
      if (!el) return;
      if (r && r.ok) el.textContent = (r.model || '未指定模型') + (r.enabled ? '' : ' · 已关闭');
      else el.textContent = '模型读不到，去设置页看看';
    })
    .catch(() => {});

  const permSel = $('#chatPerm');
  if (permSel) permSel.value = S.chatPerm;
  chatRepaint();

  view.addEventListener('click', async (e) => {
    if (e.target.id === 'chatSend') {
      e.preventDefault();
      await chatSend();
      return;
    }
    if (e.target.id === 'chatClear') {
      S.chat = [];
      chatRepaint();
      return;
    }
    const hint = e.target.closest('[data-chat-hint]');
    if (hint) {
      const ta = $('#chatText');
      if (ta && !S.chatBusy) {
        ta.value = hint.dataset.chatHint;
        await chatSend();
      }
      return;
    }
    const allowBtn = e.target.closest('[data-chat-allow]');
    if (allowBtn) {
      const card = allowBtn.closest('.chat-confirm');
      if (!card || card.dataset.done) return;
      card.dataset.done = '1';
      const sid = card.dataset.sid;
      const last = [...(S.chat || [])].reverse().find((m) => m.role === 'confirm' && m.sid === sid);
      const allow = allowBtn.dataset.chatAllow === '1';
      card.querySelectorAll('button').forEach((b) => (b.disabled = true));
      S.chat = (S.chat || []).filter((m) => m !== last);
      if (last) {
        S.chat.push({
          role: 'user',
          text: (allow ? '允许：' : '拒绝：') + last.tool + ' ' + chatArgs(last.args)
        });
      }
      await chatRun('/api/ai/agent/continue', {
        sid,
        allow,
        tool: (last && last.tool) || '',
        args: (last && last.args) || {},
        thought: (last && last.thought) || '',
        permission: S.chatPerm || undefined
      });
      return;
    }
  });

  view.addEventListener('keydown', async (e) => {
    if (e.target.id !== 'chatText') return;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      await chatSend();
    }
  });

  view.addEventListener('input', (e) => {
    if (e.target.id !== 'chatText') return;
    const ta = e.target;
    ta.style.height = 'auto';
    ta.style.height = Math.min(180, ta.scrollHeight) + 'px';
  });

  view.addEventListener('change', async (e) => {
    if (e.target.id !== 'chatPerm') return;
    const p = e.target.value;
    const r = await api('/api/ai/agent/permission', { body: { permission: p } });
    if (!r.ok) return toast('没改上', r.error, 'err');
    S.chatPerm = p;
    toast(
      '权限已调',
      p === 'readonly' ? '它现在只能看，不能动' : p === 'confirm' ? '动手前会先问你' : '它会自己决定要不要动手',
      ''
    );
  });
}

/* ------------------------------ 账号 ------------------------------ */

async function renderAccounts(view) {
  const r = await api('/api/users');
  const users = r.ok ? normalizeUsers(r.data) : [];
  const groups = await loadGroupNames();
  const def = await api('/api/owner/default');

  // 腐竹和管理员单独列出来，其余归到其他注册账号
  const grp = (u) => String(u.group || '').toLowerCase();
  const owners = users.filter((u) => ['owner', 'superadmin'].includes(grp(u)));
  const admins = users.filter((u) => ['newadmin', 'admin', 'trustedadmin'].includes(grp(u)));
  const others = users.filter((u) => !owners.includes(u) && !admins.includes(u));
  const tagCls = (u) => (['owner', 'superadmin'].includes(grp(u)) ? 'red' : ['newadmin', 'admin', 'trustedadmin', 'vip'].includes(grp(u)) ? 'gold' : '');
  const userRows = (list, emptyText) => list.map((u) => `<tr>
        <td class="muted">${esc(u.id ?? '')}</td>
        <td><b>${esc(u.name)}</b></td>
        <td><span class="tag ${tagCls(u)}">${esc(u.group || '-')}</span></td>
        <td class="right nowrap">
          <button class="btn small" data-user="${esc(u.name)}" data-uact="group">改组</button>
          <button class="btn small ghost" data-user="${esc(u.name)}" data-uact="pass">改密码</button>
          <button class="btn small danger" data-user="${esc(u.name)}" data-uact="del">删除</button>
        </td></tr>`).join('') || `<tr><td colspan="4" class="muted">${emptyText}</td></tr>`;
  const userTable = (list, emptyText) => `
    <table>
      <thead><tr><th>#</th><th>账号</th><th>用户组</th><th class="right">操作</th></tr></thead>
      <tbody>${userRows(list, emptyText)}</tbody>
    </table>`;

  view.innerHTML = `${serverSelectorBar('查看服务器')}${activeServerInfo().type==='vanilla'?'<div class="empty" style="margin-bottom:16px">原版服没有账号系统，账号只在 TShock 服务器里有。切到 TShock 服务器查看。</div>':''}
  ${def.ok ? `
  <div class="card" style="margin-bottom:16px">
    <h3><span class="dot"></span>默认腐竹 <span class="sub">新建实例自动带</span></h3>
    <div class="note" style="margin-bottom:12px">${def.configured
      ? `已设置：<b>${esc(def.username)}</b>。新建 TShock 实例（新服务器 / 新世界）会自动预置这个腐竹账号；已有世界的账号不变。`
      : '还没设置。自己填名字和密码保存后，新建 TShock 实例会自动带上这个腐竹账号，不用再手动建。'}</div>
    <div class="grid g3" style="gap:12px">
      <label class="field"><span>腐竹名字</span><input id="doUser" placeholder="游戏内登录名" value="${esc(def.username || '')}" autocomplete="off" /></label>
      <label class="field"><span>密码</span><input id="doPass" type="password" placeholder="至少 4 位，建议设强一点" autocomplete="new-password" /></label>
      <label class="field"><span>再输一次密码</span><input id="doPass2" type="password" placeholder="确认密码" autocomplete="new-password" /></label>
    </div>
    <button class="btn primary" id="saveDefaultOwner">保存默认腐竹</button>
    ${def.configured ? '<button class="btn danger" id="clearDefaultOwner">清除默认腐竹</button>' : ''}
    <div class="note">密码只存哈希，不存明文。改这里不会改已有世界的腐竹密码。</div>
  </div>` : ''}
  <div class="card" style="margin-bottom:16px">
    <h3><span class="dot"></span>腐竹 <span class="sub">${owners.length} 个</span></h3>
    ${r.ok ? userTable(owners, '这个服务器还没有腐竹账号') : `<div class="empty">${esc(r.error || '读取失败')}</div>`}
  </div>

  <div class="card" style="margin-bottom:16px">
    <h3><span class="dot"></span>管理员 <span class="sub">${admins.length} 个</span></h3>
    ${r.ok ? userTable(admins, '还没有管理员账号') : `<div class="empty">${esc(r.error || '读取失败')}</div>`}
  </div>

  <div class="card" style="margin-bottom:16px">
    <h3><span class="dot"></span>其他注册账号 <span class="sub">${others.length} 个</span></h3>
    ${r.ok ? userTable(others, '还没有其他账号') : `<div class="empty">${esc(r.error || '读取失败')}</div>`}
  </div>

  <div class="card">
    <h3><span class="dot"></span>新建账号</h3>
    <div class="grid g3" style="gap:12px">
      <label class="field"><span>账号名</span><input id="nu" placeholder="游戏内登录名" /></label>
      <label class="field"><span>密码</span><input id="np" placeholder="至少 4 位" /></label>
      <label class="field"><span>用户组</span>
        <select id="ng">${groups.map((g) => `<option ${g === 'default' ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>
      </label>
    </div>
    <button class="btn primary" id="createUser">创建账号</button>
    <div class="note">账号建好后，玩家在游戏里用 <code>/login 密码</code> 登录；TShock 的 SSC 打开后角色数据会跟着账号走。</div>
  </div>`;

  view.addEventListener('click', async (e) => {
    if (e.target.id === 'saveDefaultOwner') {
      const username = $('#doUser').value.trim();
      const password = $('#doPass').value;
      const password2 = $('#doPass2').value;
      if (!username || !password) return toast('信息不全', '腐竹名字和密码都要填', 'err');
      if (password !== password2) return toast('密码不一致', '两次输入的密码不一样，再检查一下', 'err');
      const rr = await api('/api/owner/default', { body: { username, password } });
      rr.ok ? (toast('已保存', rr.note || `默认腐竹 ${username}`), render()) : toast('保存失败', rr.error, 'err');
      return;
    }
    if (e.target.id === 'clearDefaultOwner') {
      const ok = await confirmDialog({ title: '清除默认腐竹', body: '清除后新建实例不再自动带腐竹账号。已有世界的账号不受影响。', okText: '清除' });
      if (!ok) return;
      const rr = await api('/api/owner/default/clear', { body: {} });
      rr.ok ? (toast('已清除', rr.note || '默认腐竹已清除'), render()) : toast('失败', rr.error, 'err');
      return;
    }
    if (e.target.id === 'createUser') {
      const user = $('#nu').value.trim();
      const password = $('#np').value.trim();
      const group = $('#ng').value;
      if (!user || !password) return toast('信息不全', '账号和密码都要填', 'err');
      const rr = await api('/api/users/create', { body: { user, password, group } });
      rr.ok ? (toast('已创建', `账号 ${user}`), render()) : toast('创建失败', rr.error, 'err');
      return;
    }
    const b = e.target.closest('[data-uact]');
    if (!b) return;
    const user = b.dataset.user;
    const act = b.dataset.uact;
    if (act === 'del') {
      const ok = await confirmDialog({ title: '删除账号', body: `确认删除账号 <code>${esc(user)}</code>？角色存档不会一起删。`, okText: '删除' });
      if (!ok) return;
      const rr = await api('/api/users/destroy', { body: { user, type: 'name' } });
      rr.ok ? (toast('已删除', user), render()) : toast('失败', rr.error, 'err');
    }
    if (act === 'pass') {
      const p = await promptDialog({ title: '重置密码', label: '给 ' + user + ' 设置新密码', placeholder: '至少 6 位，别用生日', okText: '改密码' });
      if (!p) return;
      const rr = await api('/api/users/update', { body: { user, type: 'name', password: p } });
      rr.ok ? toast('已重置', `${user} 的新密码已生效`) : toast('失败', rr.error, 'err');
    }
    if (act === 'group') {
      const g = await promptDialog({ title: '换权限组', label: '把 ' + user + ' 改到哪个组（可选：' + groups.join(' / ') + '）', placeholder: '例如 default', okText: '改组' });
      if (!g) return;
      const rr = await api('/api/users/update', { body: { user, type: 'name', group: g } });
      rr.ok ? (toast('已改组', `${user} → ${g}`), render()) : toast('失败', rr.error, 'err');
    }
  });
}

function normalizeUsers(data) {
  if (!data) return [];
  if (Array.isArray(data)) return data.map((u) => ({ id: u.id, name: u.name || u.username, group: u.group }));
  if (Array.isArray(data.users)) return data.users.map((u) => ({ id: u.id, name: u.name || u.username, group: u.group }));
  return [];
}

async function loadGroupNames() {
  const r = await api('/api/groups');
  if (!r.ok) return ['default', 'admin', 'superadmin'];
  let list = r.data && (r.data.groups || r.data);
  if (!Array.isArray(list)) return ['default', 'admin', 'superadmin'];
  return list.map((g) => (typeof g === 'string' ? g : g.name)).filter(Boolean);
}

/* ------------------------------ 权限组 ------------------------------ */

async function renderGroups(view) {
  const r = await api('/api/groups');
  let groups = [];
  if (r.ok) {
    const raw = r.data.groups || r.data;
    groups = (Array.isArray(raw) ? raw : []).map((g) => (typeof g === 'string' ? { name: g } : g));
  }
  if (!S.groupSelected && groups[0]) S.groupSelected = groups[0].name;

  let detail = null;
  if (S.groupSelected) {
    const g = await api('/api/group?name=' + encodeURIComponent(S.groupSelected));
    if (g.ok) detail = g.data;
  }

  view.innerHTML = `${serverSelectorBar('查看服务器')}${activeServerInfo().type==='vanilla'?'<div class="empty" style="margin-bottom:16px">原版服没有权限组系统，切到 TShock 服务器查看。</div>':''}
  <div class="grid split-260">
    <div class="card">
      <h3><span class="dot"></span>用户组</h3>
      <div style="display:flex;flex-direction:column;gap:6px">
        ${groups.map((g) => `<button class="btn small ${S.groupSelected === g.name ? 'primary' : 'ghost'}" style="justify-content:flex-start" data-g="${esc(g.name)}">${esc(g.name)}${g.parent ? ` <span class="mini muted">← ${esc(g.parent)}</span>` : ''}</button>`).join('') || '<div class="empty">没有读到用户组</div>'}
      </div>
      <div class="btn-row" style="margin-top:12px">
        <button class="btn small ghost" id="newGroup">新建组</button>
      </div>
    </div>

    <div class="card">
      ${detail ? groupEditor(detail) : '<div class="empty">选一个用户组</div>'}
    </div>
  </div>`;

  view.addEventListener('click', async (e) => {
    const g = e.target.closest('[data-g]');
    if (g) {
      S.groupSelected = g.dataset.g;
      return render();
    }
    if (e.target.id === 'newGroup') {
      const name = await promptDialog({ title: '新建用户组', label: '组名（英文，别带空格）', placeholder: '例如 builder', okText: '下一步' });
      if (!name) return;
      const parent = (await promptDialog({ title: '新建用户组', label: '继承哪个父组的权限', value: 'default', placeholder: '留空就是用 default', okText: '创建' })) || 'default';
      const rr = await api('/api/group/create', { body: { group: name, parent } });
      rr.ok ? (toast('已创建', name), (S.groupSelected = name), render()) : toast('失败', rr.error, 'err');
    }
    if (e.target.id === 'saveGroup') {
      const perms = $('#groupPerms').value.trim();
      const color = $('#groupColor').value.trim();
      const parent = $('#groupParent').value.trim();
      const ok = await confirmDialog({
        title: '保存用户组',
        body: `组 <code>${esc(S.groupSelected)}</code> 的权限会被整体覆盖成输入框里的内容，确认？`,
        okText: '保存',
        danger: false
      });
      if (!ok) return;
      const rr = await api('/api/group/update', {
        body: { group: S.groupSelected, parent, chatcolor: color, permissions: perms }
      });
      rr.ok ? (toast('已保存', S.groupSelected), render()) : toast('保存失败', rr.error, 'err');
    }
    if (e.target.id === 'delGroup') {
      const ok = await confirmDialog({ title: '删除用户组', body: `确认删除 <code>${esc(S.groupSelected)}</code>？里面的账号会失去这个组的权限。`, okText: '删除' });
      if (!ok) return;
      const rr = await api('/api/group/destroy', { body: { group: S.groupSelected } });
      rr.ok ? ((S.groupSelected = null), toast('已删除', ''), render()) : toast('失败', rr.error, 'err');
    }
    if (e.target.dataset.perm) {
      const node = e.target.dataset.perm;
      const box = $('#groupPerms');
      const list = box.value.split(',').map((s) => s.trim()).filter(Boolean);
      const idx = list.indexOf(node);
      if (idx >= 0) list.splice(idx, 1);
      else list.push(node);
      box.value = list.join(',');
    }
  });
}

let _permDescMap=null;
function permDesc(node){
  if(!_permDescMap){_permDescMap={};(window.TSHOCK_PERMISSIONS||[]).forEach(s=>(s.nodes||[]).forEach(n=>{_permDescMap[n.node]=n.desc;}));}
  const d=_permDescMap[node]; return (d&&d!==node)?d:node;
}
function groupEditor(g) {
  const perms = (g.permissions || []).join(',');
  const neg = (g.negatedpermissions || []).map((p) => '!' + p);
  const value = [...(g.permissions || []), ...neg].join(',');
  const total = g.totalpermissions || [];
  const palette = (window.TSHOCK_PERMISSIONS || [])
    .map(
      (sec) => `<details style="margin-bottom:8px"><summary style="cursor:pointer;color:#a9c0cf;font-size:13px">${esc(sec.group)}</summary>
      <div class="perm-grid" style="margin-top:6px">
        ${sec.nodes
          .map(
            (n) => `<label class="perm-item"><input type="checkbox" data-perm="${esc(n.node)}" ${perms.split(',').includes(n.node) ? 'checked' : ''}/>
          <span><code>${esc(n.node)}</code><br><span class="mini muted">${esc(n.desc)}</span></span></label>`
          )
          .join('')}
      </div></details>`
    )
    .join('');

  return `
    <h3><span class="dot"></span>${esc(g.name)} <span class="sub">直接权限 ${(g.permissions || []).length} 项 · 生效权限 ${total.length} 项</span></h3>
    <div class="grid g2" style="gap:12px">
      <label class="field"><span>父组（继承它的权限）</span><input id="groupParent" value="${esc(g.parent || '')}" placeholder="留空表示不继承" /></label>
      <label class="field"><span>聊天颜色 RGB</span><input id="groupColor" value="${esc(g.chatcolor || '')}" placeholder="255,255,255" /></label>
    </div>
    <label class="field"><span>权限列表（逗号分隔，! 开头表示否决）</span>
      <textarea id="groupPerms" rows="4">${esc(value)}</textarea>
    </label>
    <div class="btn-row" style="margin-bottom:12px">
      <button class="btn primary" id="saveGroup">保存这一组</button>
      <button class="btn danger" id="delGroup">删除这一组</button>
    </div>
    <div class="card tight" style="background:#0d161c">
      <div class="mini muted" style="margin-bottom:6px">权限面板（点一行 = 勾选/取消，直接写进上面的输入框）</div>
      ${palette}
    </div>
    <div class="card tight" style="background:#0d161c;margin-top:12px">
      <div class="mini muted" style="margin-bottom:6px">生效权限完整列表（直接权限 + 父组继承，共 ${total.length} 项${neg.length ? '；否决 ' + neg.length + ' 项' : ''}）</div>
      <div class="mini" style="line-height:1.9">${total.map((p) => `<span title="${esc(p)}">${esc(permDesc(p))} <code class="mono muted">${esc(p)}</code></span>`).join('<br>') || '无'}${neg.length ? '<br>否决：' + neg.map((p) => esc(permDesc(p.replace(/^!/,''))) + ' <code class="mono muted">' + esc(p) + '</code>').join('<br>') : ''}</div>
    </div>`;
}

/* ------------------------------ 封禁 ------------------------------ */

async function renderBans(view) {
  const r = await api('/api/bans');
  let bans = [];
  if (r.ok) {
    const raw = r.data.bans || r.data;
    bans = Array.isArray(raw) ? raw : [];
  }

  view.innerHTML = `${serverSelectorBar('查看服务器')}${activeServerInfo().type==='vanilla'?'<div class="empty" style="margin-bottom:16px">原版服没有 TShock 封禁系统，切到 TShock 服务器查看。</div>':''}
  <div class="card" style="margin-bottom:16px">
    <h3><span class="dot"></span>封禁列表 <span class="sub">${bans.length} 条</span></h3>
    ${bans.length ? `<table>
      <thead><tr><th>对象</th><th>类型</th><th>原因</th><th>时间</th><th class="right">操作</th></tr></thead>
      <tbody>${bans
        .map((b) => {
          const id = b.identifier || b.name || b.ip || '';
          const type = b.type || (b.ip ? 'ip' : 'name');
          return `<tr>
            <td class="mono">${esc(id)}</td>
            <td><span class="tag ${type === 'ip' ? 'blue' : ''}">${esc(type)}</span></td>
            <td class="muted">${esc(b.reason || '-')}</td>
            <td class="muted mini">${esc(b.date || b.banned_date || '-')}</td>
            <td class="right"><button class="btn small" data-ban="${esc(id)}" data-type="${esc(type)}">解封</button></td>
          </tr>`;
        })
        .join('')}</tbody></table>` : `<div class="empty">${esc(r.error || '没有封禁记录')}</div>`}
  </div>

  <div class="card">
    <h3><span class="dot"></span>新增封禁</h3>
    <div class="grid g3" style="gap:12px">
      <label class="field"><span>玩家名（可选）</span><input id="banName" placeholder="游戏昵称" /></label>
      <label class="field"><span>IP（可选）</span><input id="banIp" placeholder="1.2.3.4" /></label>
      <label class="field"><span>原因</span><input id="banReason" placeholder="写清原因，方便以后查" /></label>
    </div>
    <button class="btn danger" id="banBtn">封禁</button>
    <div class="note">TShock 的 <code>/bans/create</code> 至少要给名称或 IP 其中一个。误封了就在上面列表点“解封”。</div>
  </div>`;

  view.addEventListener('click', async (e) => {
    if (e.target.id === 'banBtn') {
      const name = $('#banName').value.trim();
      const ip = $('#banIp').value.trim();
      const reason = $('#banReason').value.trim();
      if (!name && !ip) return toast('至少填一个', '名称或 IP', 'err');
      const ok = await confirmDialog({ title: '新增封禁', body: `封禁 <code>${esc(name || ip)}</code>？`, okText: '封禁' });
      if (!ok) return;
      const rr = await api('/api/bans/create', { body: { name, ip, reason } });
      rr.ok ? (toast('已封禁', name || ip), render()) : toast('失败', rr.error, 'err');
      return;
    }
    const b = e.target.closest('[data-ban]');
    if (b) {
      const ban = b.dataset.ban;
      const type = b.dataset.type || 'name';
      const ok = await confirmDialog({ title: '解封', body: `解除对 <code>${esc(ban)}</code> 的封禁？`, okText: '解封', danger: false });
      if (!ok) return;
      const rr = await api('/api/bans/destroy', { body: { ban, type } });
      rr.ok ? (toast('已解封', ban), render()) : toast('失败', rr.error, 'err');
    }
  });
}

/* ------------------------------ 存档与备份 ------------------------------ */

async function loadAutoBackup() {
  const body = $('#abBody');
  if (!body) return;
  const r = await api('/api/autobackup');
  if (!body.isConnected) return;
  if (!r.ok) {
    body.innerHTML = '<div class="empty">读取失败</div>';
    return;
  }
  const s = r.settings || {};
  const sub = $('#abSub');
  if (sub) sub.textContent = s.enabled ? '已开启' : '已关闭';
  body.innerHTML = `
  <div class="ab-row">
    <label class="ab-on"><input type="checkbox" id="abOn" ${s.enabled ? 'checked' : ''} /> 开启自动备份</label>
    <label class="ab-num">每隔 <input id="abEvery" type="number" min="1" max="72" value="${esc(s.everyHours || 6)}" /> 小时</label>
    <label class="ab-num">保留最近 <input id="abKeep" type="number" min="1" max="100" value="${esc(s.keep || 12)}" /> 份</label>
    <button class="btn small primary" id="abSave">保存设置</button>
    <button class="btn small" id="abNow">现在备份一次</button>
  </div>
  <div class="ab-stat">
    <span>上次自动备份：<b>${r.lastRun ? esc(fmtTime(r.lastRun)) : '还没有'}</b></span>
    <span>下次预计：<b>${s.enabled ? esc(fmtTime(r.nextAt)) : '已关闭'}</b></span>
    <span>现有自动备份：<b>${esc(r.count || 0)}</b> 份</span>
    ${r.recent && r.recent.length ? `<span>最近一份：<b>${esc(r.recent[0].name)}</b>（${fmtSize(r.recent[0].size)}）</span>` : ''}
  </div>`;
}

async function renderFiles(view) {
  const [w, p, b, ch] = await Promise.all([api('/api/files?kind=worlds'), api('/api/files?kind=players'), api('/api/backups'), api('/api/characters')]);
  const chars = ch.ok ? (ch.characters||[]) : [];
  const worlds = w.ok ? w.files : [];
  const players = p.ok ? p.files : [];
  const backups = b.ok ? b.backups : [];

  view.innerHTML = `${serverSelectorBar('查看服务器')}
  <div class="card" style="margin-bottom:16px">
    <h3><span class="dot"></span>人物存档 <span class="sub">SSC 服务器存档（账号绑定，不在 .plr 文件里）· ${chars.length} 个</span></h3>
    ${chars.length?`<table><thead><tr><th>账号</th><th>用户组</th><th>生命</th><th>魔力</th><th>物品数</th><th>死亡</th><th>最后上线</th></tr></thead><tbody>${chars.map(c=>`<tr><td><b>${esc(c.name)}</b></td><td><span class="tag">${esc(c.group||'-')}</span></td><td>${esc(c.health)}/${esc(c.maxHealth)}</td><td>${esc(c.mana)}/${esc(c.maxMana)}</td><td>${esc(c.items)}</td><td>PVE ${esc(c.deathsPVE)} · PVP ${esc(c.deathsPVP)}</td><td class="muted mini">${esc(c.lastAccessed||'-')}</td></tr>`).join('')}</tbody></table>`:`<div class="empty">${esc(ch.error||ch.note||'还没有人物存档，进服注册后自动生成')}</div>`}
  </div>
  <div class="grid g2">
    <div class="card">
      <h3><span class="dot"></span>世界存档 <span class="sub">${esc((w.ok && w.dir) || '未配置')}</span></h3>
      ${worlds.length ? fileTable(worlds, 'worlds') : '<div class="empty">没有 .wld 文件</div>'}
    </div>
    <div class="card">
      <h3><span class="dot"></span>角色文件 (.plr) <span class="sub">${esc((p.ok && p.dir) || '未配置')}</span></h3>
      ${players.length ? fileTable(players, 'players') : '<div class="empty">没有 .plr 文件</div>'}
    </div>
  </div>

  <div class="card" style="margin-top:16px" id="abCard">
    <h3><span class="dot"></span>自动备份 <span class="sub" id="abSub">读取中…</span></h3>
    <div id="abBody"><div class="loading">读取中…</div></div>
    <div class="note">按设定的间隔自动把世界和角色存档复制一份，只清理自己产生的 auto 备份，手动备份不会被动。</div>
  </div>

  <div class="card" style="margin-top:16px">
    <h3><span class="dot"></span>备份 <span class="sub">存在 data/backups</span></h3>
    <div class="btn-row" style="margin-bottom:12px">
      <button class="btn primary" id="bkAll">备份世界 + 角色</button>
      <button class="btn" id="bkW">只备份世界</button>
      <button class="btn" id="bkP">只备份角色</button>
    </div>
    ${backups.length ? `<table>
      <thead><tr><th>备份</th><th>文件数</th><th>体积</th><th>时间</th><th class="right">操作</th></tr></thead>
      <tbody>${backups
        .map((x) => `<tr>
          <td class="mono">${esc(x.name)}</td>
          <td>${esc(x.count)}</td>
          <td>${fmtSize(x.size)}</td>
          <td class="muted">${esc(fmtTime(x.mtime))}</td>
          <td class="right nowrap">
            <a class="btn small ghost" href="/api/backups/download?name=${encodeURIComponent(x.name)}">下载 zip</a>
            <button class="btn small" data-restore="${esc(x.name)}">还原…</button>
          </td></tr>`)
        .join('')}</tbody></table>` : '<div class="empty">还没有备份。点上面按钮建第一份。</div>'}
    <div class="note">还原前会先把手上的文件另存一份 <code>.before-restore-时间戳</code>，改坏了还能翻回去。</div>
  </div>`;

  loadAutoBackup();

  view.addEventListener('click', async (e) => {
    if (e.target.id === 'bkAll') return doBackup(['worlds', 'players']);
    if (e.target.id === 'bkW') return doBackup(['worlds']);
    if (e.target.id === 'bkP') return doBackup(['players']);

    const del = e.target.closest('[data-del]');
    if (del) return deleteArchiveFile(del.dataset.kind || 'worlds', del.dataset.del);

    if (e.target.id === 'abSave' || e.target.id === 'abNow') {
      const runNow = e.target.id === 'abNow';
      const on = $('#abOn');
      const every = Number(($('#abEvery') || {}).value || 6);
      const keep = Number(($('#abKeep') || {}).value || 12);
      e.target.disabled = true;
      const r = await api('/api/autobackup', {
        body: { enabled: on ? on.checked : true, everyHours: every, keep, runNow }
      });
      e.target.disabled = false;
      if (!r.ok) return toast('失败', r.error || '保存失败', 'err');
      if (runNow) {
        r.ran && r.ran.ok
          ? toast('备份完成', `${r.ran.name} · ${r.ran.count} 个文件`)
          : toast('没备份', (r.ran && (r.ran.skipped === 'no-paths' ? '先设置存档目录' : '跳过')) || '跳过', 'err');
      } else {
        toast('已保存', on && on.checked ? `每 ${every} 小时备份一次` : '自动备份已关闭');
      }
      loadAutoBackup();
      return;
    }

    const r = e.target.closest('[data-restore]');
    if (r) {
      const backup = r.dataset.restore;
      const kind = await promptDialog({ title: '从备份还原', label: '还原哪一类：worlds（世界）或 players（角色）', value: 'worlds', okText: '下一步' });
      if (!kind || !['worlds', 'players'].includes(kind)) return;
      const name = await promptDialog({ title: '从备份还原', label: '要还原的文件名（例如 Terraria.wld）', placeholder: 'Terraria.wld', okText: '下一步' });
      if (!name) return;
      const ok = await confirmDialog({
        title: '从备份还原',
        body: `用备份 <code>${esc(backup)}</code> 里的 <code>${esc(name)}</code> 覆盖当前文件？<br>建议先在游戏里 <code>/save</code> 并让玩家下线。`,
        okText: '还原'
      });
      if (!ok) return;
      const rr = await api('/api/backups/restore', { body: { backup, kind, name } });
      rr.ok ? toast('已还原', `${name}（旧文件已另存）`) : toast('失败', rr.error, 'err');
    }
  });
}

/* ------------------------------ 控制台 ------------------------------ */

/* 进程状态的人话解读：最常见的两种卡点直接说清楚 */
function procHint(d) {
  if (!d) return '';
  if (d.creating) return '<div class="proc-hint">正在生成世界，别关面板，也别再点启动。</div>';
  if (!d.running) {
    return `<div class="proc-hint">还没启动。先在上面下拉选世界，再点「启动选中世界」${d.worlds ? '' : '；还没有世界的话，用下面「新建世界」先生成一个'}。</div>`;
  }
  if (!d.serverPortOpen && !d.restPortOpen) {
    return `<div class="proc-hint warn">进程在跑，但游戏端口和 REST 端口都没在听 —— 多半是它还停在「选世界」菜单等你敲数字。在下面「服务器输出」的输入框里敲一个序号回车，或者点「停止」重来一次。</div>`;
  }
  if (d.serverPortOpen && !d.restPortOpen) {
    return '<div class="proc-hint warn">游戏端口开了、REST 没开 —— 玩家能进，但面板读不到数据。去「设置」看 REST 开关是不是没开。</div>';
  }
  return '';
}

/* ------------------------- 总控制台（多服务器） ------------------------- */

/**
 * 一台服务器一张卡，点谁就把下面整块换成谁的：
 * TShock 型接 TShock 控制台（进程 / 世界 / /命令），原版型接原版控制台（状态 / 世界 / 准入 / 无斜杠命令）。
 * 选中的那台记在后端 config.activeServer 里，刷新、换设备都还是它。
 */
async function renderConsole(view) {
  let list = [];
  let activeId = (S.info && S.info.activeServer) || '';
  if (S.info && S.info.servers && S.info.servers.length) list = S.info.servers.slice();
  try {
    const r = await api('/api/servers');
    if (r.ok && r.data && (r.data.servers || []).length) {
      list = r.data.servers;
      activeId = r.data.active || activeId;
    }
  } catch {
    /* 拿不到就用 info 里的 */
  }
  const active = list.find((s) => s.id === activeId) || list[0] || null;

  const chipOf = (s) => `
    <div class="srv-chip-wrap">
      <button class="srv-chip${s.id === (active && active.id) ? ' is-active' : ''}" data-srv-id="${esc(s.id)}" type="button">
        <span class="srv-dot${s.running ? ' on' : ''}"></span>
        <span class="srv-name">${esc(s.name || s.id)}</span>
        <span class="srv-meta">${s.type === 'vanilla' ? '原版' : 'TShock'} · ${esc(String(s.port || ''))}${s.running ? ' · 运行中' : ''}</span>
      </button>
      ${s.remote
        ? `<button class="btn small ghost srv-stop" type="button" disabled title="远程世界在下面「全部服务器」里启停">${s.canRemoteControl ? '下面启停' : '只能看'}</button>`
        : `<button class="btn small ghost srv-stop" data-srv-stop="${esc(s.id)}" type="button"${s.running ? '' : ' disabled'} title="${s.running ? '关闭「' + esc(s.name || s.id) + '」这台服务器（不影响其他服务器）' : '「' + esc(s.name || s.id) + '」现在没在跑'}">${s.running ? '关闭' : '已关闭'}</button>`}
    </div>`;

  const _st = S.state || {};
  const _status = _st.status || {};
  const _world = _st.world || {};
  const _on = !!(_st.conn && _st.conn.connected);
  const _port = (active && active.port) || activeGamePort() || _status.port || '';
  const _host = gameHost() || '127.0.0.1';
  view.innerHTML = `
  <div class="card" id="consoleStatus">
    <h3><span class="dot"></span><span id="heroTitle">${esc(_world.name || _status.name || (_on ? '服务器正在运行' : '服务器还没启动'))}</span>
      <span class="sub" id="heroWorld">${_on ? `世界：${esc(_world.name || _status.world || '未知')} · 端口 ${esc(String(_port || '-'))}` : '启动后这里显示世界名与游戏地址'}</span></h3>
    <div class="btn-row">
      <span class="tag ${_on ? 'green' : 'red'}" id="liveConn">${_on ? '● 运行中' : '● 未连接'}</span>
      <span class="tag" id="livePlayersTag">在线 ${esc(String(_status.playercount ?? 0))} / ${esc(String(_status.maxplayers || '?'))}</span>
      ${_port ? `<b>${esc(_host)}:${esc(String(_port))}</b><button class="btn small" id="copyGameAddr" type="button">复制游戏地址</button>` : ''}
      <button class="btn small ghost" data-go="world" type="button">世界操作</button>
      <button class="btn small ghost" data-go="players" type="button">在线玩家</button>
      <button class="btn small ghost" data-go="files" type="button">存档与备份</button>
    </div>
  </div>
  <div class="card" id="srvPicker">
    <h3><span class="dot"></span>服务器 <span class="sub">点一台，下面的进程 / 世界 / 命令 / 准入就全是它的</span></h3>
    <div class="srv-chips" id="srvChips">
      ${list.map(chipOf).join('') || '<span class="mini muted">还没有服务器</span>'}
    </div>
    <div class="btn-row" style="margin-top:12px">
      <button class="btn small primary" id="srvAdd" type="button">+ 新建实例</button>
      ${list.length > 1 ? '<button class="btn small ghost" id="srvDel" type="button">删掉当前这台</button>' : ''}
      <button class="btn small ghost" id="srvReload" type="button">刷新状态</button>
      <button class="btn small ghost" id="srvLibLink" type="button">服务器库 →</button>
    </div>
    <div class="wiz hide" id="srvWizard">
      <div class="wiz-head">
        <span class="wiz-step" data-step="1">1 选类型</span>
        <span class="wiz-step" data-step="2">2 选目录</span>
        <span class="wiz-step" data-step="3">3 起实例</span>
        <span class="wiz-kind" id="wizKindLabel">TShock</span>
      </div>
      <div class="wiz-pane" data-pane="1">
        <div class="btn-row">
          <button class="btn primary" type="button" data-wtype="tshock">TShock 服务端</button>
          <button class="btn primary" type="button" data-wtype="vanilla">原版服务端</button>
        </div>
        <div class="note">TShock 带权限 / 插件 / REST；原版是官方服务端。选完好进第 2 步挑版本。</div>
      </div>
      <div class="wiz-pane hide" data-pane="2">
        <div class="search-row">
          <input id="wizDir" placeholder="服务端目录（含 TShock.Server / TerrariaServer 的那层）" autocomplete="off" />
          <button class="btn small primary" id="wizPick" type="button">选择文件夹</button>
        </div>
        <div class="btn-row">
          <button class="btn small ghost" id="wizTo3" type="button">下一步</button>
        </div>
        <div class="mini" id="wizCheckOut"></div>
        <div class="note">选完目录会自动体检；已导入的版本可以在「服务器库」里看。</div>
      </div>
      <div class="wiz-pane hide" data-pane="3">
        <div class="search-row">
          <input id="wizName" placeholder="实例名字，例如 二服" autocomplete="off" />
          <input id="wizPort" placeholder="游戏端口（留空自动分配）" autocomplete="off" />
        </div>
        <div class="search-row">
          <input id="wizWorlds" placeholder="世界目录（留空 = 根目录 instances 下自动独立目录）" autocomplete="off" />
          <input id="wizHost" placeholder="host（留空 127.0.0.1）" autocomplete="off" />
        </div>
        <div class="search-row">
          <input id="wizMaxPlayers" type="number" min="1" max="255" placeholder="玩家上限（留空 16）" autocomplete="off" />
          <input id="wizPassword" type="password" placeholder="进服密码（留空 = 不设）" autocomplete="new-password" />
        </div>
        <div class="mini muted" id="wizSummary"></div>
        <div class="note" style="margin:6px 0">每个实例的世界单独保存；留空会自动建独立目录，不会和别的实例共用地图。</div>
        <div class="btn-row">
          <button class="btn primary" id="wizCreate" type="button">创建实例</button>
          <button class="btn ghost small" id="wizCancel" type="button">取消</button>
        </div>
      </div>
    </div>
    <div class="netbar${netCollapsed() ? ' is-collapsed' : ''}" id="netBar">
      <div class="netbar-head" role="button" tabindex="0" title="点一下收起 / 展开">
        <span class="netbar-chev" aria-hidden="true">▾</span>
        <b>能不能联机</b>
        <span class="netbar-sum" id="netSum">检查中…</span>
        <span class="netbar-acts">
          <button class="btn small ghost" id="netRefresh" type="button">重新检查</button>
          <button class="btn small ghost" id="netToggle" type="button" aria-expanded="${netCollapsed() ? 'false' : 'true'}">${netCollapsed() ? '展开' : '收起'}</button>
        </span>
      </div>
      <div class="netbar-body" id="netBody"><div class="mini muted">正在看端口和防火墙…</div></div>
    </div>
  </div>
  <div class="card" id="srvOverviewCard">
    <h3><span class="dot"></span>全部服务器 <span class="sub">每台在哪台机器、跑的什么世界、谁在线、有哪些账号</span>
      <span style="margin-left:auto;display:flex;gap:6px;flex-wrap:wrap">
      <button class="btn small ghost" id="srvOverviewRefresh" type="button">刷新总览</button>
      <button class="btn small ghost" id="srvOverviewToggle" type="button" aria-expanded="true">收起</button></span></h3>
    <div class="ov-grid" id="srvOverview"><div class="mini muted">读取中…</div></div>
  </div>
  <div id="consoleBody"></div>`;

  const _copyBtn = $('#copyGameAddr', view);
  if (_copyBtn) _copyBtn.addEventListener('click', async () => {
    const addr = _host + ':' + _port;
    const ok = await copyText(addr);
    toast(ok ? '已复制游戏地址' : '复制被浏览器挡了', addr, ok ? '' : 'err');
  });
  // 「复制 IP」：公网 IP 由后端探测（缓存 5 分钟），查到了才把这个按钮加到「复制游戏地址」旁边
  api('/api/net/ip').then((r) => {
    if (!r || !r.ok || !r.ip) return;
    const anchor = $('#copyGameAddr', view);
    if (!anchor || !document.body.contains(anchor) || $('#copyServerIp', view)) return;
    const b = document.createElement('button');
    b.className = 'btn small ghost';
    b.id = 'copyServerIp';
    b.type = 'button';
    b.textContent = '复制 IP';
    b.title = '复制服务器公网 IP：' + r.ip;
    b.addEventListener('click', async () => {
      const ok = await copyText(r.ip);
      toast(ok ? '已复制公网 IP' : '复制被浏览器挡了', r.ip, ok ? '' : 'err');
    });
    anchor.insertAdjacentElement('afterend', b);
  }).catch(() => {});
  $$('[data-go]', view).forEach((b) => b.addEventListener('click', () => { location.hash = '#/' + b.dataset.go; }));

  const reloadInfo = async () => {
    try {
      S.info = await api('/api/info');
    } catch {
      /* 拉不到就保持旧的 */
    }
  };

  /* ---- 全部服务器总览：每台的机器/世界/在线玩家/账号，远程的能开就给按钮 ---- */
  const ovStateText = { running: '运行中', stopped: '已停止', starting: '启动中', unreachable: '连不上', unknown: '状态未知' };
  /* 收起状态记本地：整卡 plaza.ovCardCollapsed，每台 plaza.ovItemCollapsed（JSON 对象，1=收起 0=展开；
     没记过的默认收起，只留一行状态，点标题行展开看玩家/账号/启停按钮） */
  const ovItemState = () => { try { return JSON.parse(localStorage.getItem('plaza.ovItemCollapsed') || '{}') || {}; } catch { return {}; } };
  const ovCardCollapsed = () => { try { return localStorage.getItem('plaza.ovCardCollapsed') === '1'; } catch { return false; } };
  const applyOvCard = () => {
    const grid = $('#srvOverview', view); const btn = $('#srvOverviewToggle', view);
    const col = ovCardCollapsed();
    if (grid) grid.style.display = col ? 'none' : '';
    if (btn) { btn.textContent = col ? '展开' : '收起'; btn.setAttribute('aria-expanded', col ? 'false' : 'true'); }
  };
  const loadOverview = async (fresh) => {
    const box = $('#srvOverview', view);
    if (!box) return;
    try {
      const r = await api('/api/servers/overview' + (fresh ? '?fresh=1' : ''));
      if (!document.body.contains(view)) return;
      if (!r.ok) { box.innerHTML = `<div class="mini muted">${esc(r.error || '总览读取失败')}</div>`; return; }
      const items = (r.data && r.data.servers) || [];
      const itemState = ovItemState();
      box.innerHTML = items.map((s) => {
        const collapsed = itemState[s.id] !== 0;
        const players = (s.players || []).map((p) => esc(p.nickname || p.username)).filter(Boolean).join('、');
        const accounts = (s.accounts || []).map((a) => esc(a.name) + (a.group && a.group !== 'default' ? `（${esc(a.group)}）` : '')).join('、');
        const ctl = s.canRemoteControl
          ? (s.state === 'running' || s.state === 'starting'
            ? `<button class="btn small ghost" data-ov-stop="${esc(s.id)}" type="button">停止这个世界</button>`
            : `<button class="btn small primary" data-ov-start="${esc(s.id)}" type="button">启动这个世界</button>`)
          : (s.controlNote ? `<span class="mini muted">${esc(s.controlNote)}</span>` : '');
        return `<div class="ov-card${collapsed ? ' is-collapsed' : ''}" data-ov-card="${esc(s.id)}">
          <div class="ov-head" data-ov-toggle="${esc(s.id)}" role="button" tabindex="0" title="点一下收起 / 展开" aria-expanded="${collapsed ? 'false' : 'true'}"><span class="ov-chev" aria-hidden="true">▾</span><b>${esc(s.name)}</b><span class="tag ${s.state === 'running' ? 'green' : s.state === 'stopped' ? 'red' : ''}">${esc(ovStateText[s.state] || s.state)}</span><span class="mini muted ov-sum">${s.machine ? esc(s.machine) + ' · ' : ''}${s.world ? esc(s.world) + ' · ' : ''}${s.playercount != null ? `在线 ${esc(String(s.playercount))} / ${esc(String(s.maxplayers || '?'))}` : '在线人数读不到'}</span></div>
          <div class="ov-body">
          <div class="mini">在线玩家：${players || '无'}</div>
          <div class="mini muted">账号/角色：${accounts || '读不到（世界没在跑时看不了）'}</div>
          ${ctl ? `<div class="btn-row" style="margin-top:6px">${ctl}</div>` : ''}
          </div>
        </div>`;
      }).join('') || '<div class="mini muted">还没有服务器</div>';
    } catch {
      if (document.body.contains(view)) box.innerHTML = '<div class="mini muted">总览读取失败</div>';
    }
  };
  loadOverview(false);
  applyOvCard();
  const ovRefreshBtn = $('#srvOverviewRefresh', view);
  if (ovRefreshBtn) ovRefreshBtn.addEventListener('click', () => loadOverview(true));
  const ovToggleBtn = $('#srvOverviewToggle', view);
  if (ovToggleBtn) ovToggleBtn.addEventListener('click', () => {
    try { localStorage.setItem('plaza.ovCardCollapsed', ovCardCollapsed() ? '0' : '1'); } catch {}
    applyOvCard();
  });

  /* ---------------- 联机体检条 ----------------
     三件事一次说清：端口在不在听、防火墙放没放、是不是云服务器（安全组）。
     文案尽量说人话，别让人去猜「入站规则」「安全组」是什么意思。 */
  let netState = null;
  function netCollapsed() {
    try { return localStorage.getItem('plaza.netCollapsed') === '1'; } catch { return false; }
  }

  const loadNet = async (afterStart) => {
    const body = $('#netBody');
    if (!body) return;
    try {
      const qs = active && active.id ? '?id=' + encodeURIComponent(active.id) : '';
      const r = await api('/api/net/check' + qs);
      if (!document.body.contains(view)) return;
      if (!r.ok) {
        body.innerHTML = `<div class="mini err">${esc(r.error || '体检失败')}</div>`;
        return;
      }
      netState = r.data || {};
      renderNet(afterStart);
    } catch (err) {
      body.innerHTML = `<div class="mini err">体检失败：${esc(String((err && err.message) || err))}</div>`;
    }
  };

  const renderNet = (afterStart) => {
    const d = netState || {};
    const ports = d.ports || [];
    const todo = d.todo || [];
    const warns = todo.filter((t) => t.level === 'warn');
    const sum = $('#netSum');
    if (sum) {
      sum.textContent = warns.length ? `${warns.length} 件事要处理一下` : '看起来能连';
      sum.className = 'netbar-sum ' + (warns.length ? 'warn' : 'ok');
    }
    const body = $('#netBody');
    if (!body) return;

    const whatOf = (p) =>
      p.kind === 'panel' ? '面板网页（手机 / 别的电脑打开）' : p.kind === 'rest' ? 'REST（面板管服务器用，朋友不用管）' : '游戏（朋友进服）';
    const rows = ports
      .map((p) => {
        const isRest = p.kind === 'rest';
        const fw = p.firewall || {};
        const fwText = isRest
          ? '<span class="pill ok">本机自用，不用放行</span>'
          : fw.allowed === true
            ? '<span class="pill ok">防火墙已放行</span>'
            : fw.allowed === false
              ? '<span class="pill bad">防火墙拦着</span>'
              : '<span class="pill warn">防火墙没放行</span>';
        const listenText = p.listening ? '<span class="pill ok">端口在听</span>' : '<span class="pill">端口没听</span>';
        const needOpen = !isRest && fw.allowed !== true;
        return `<div class="net-row">
          <span class="net-what">${esc(whatOf(p))}</span>
          <span class="net-port mono">${p.port}</span>
          ${listenText}${fwText}
          ${needOpen ? `<button class="btn small primary" type="button" data-netopen="${p.port}">放行这个端口</button>` : ''}
        </div>`;
      })
      .join('');

    const lan = d.lan || {};
    const best = lan.best || null;
    const gamePort = (ports.find((p) => p.kind === 'game') || {}).port || 0;
    const pubHost = gameHost();
    const pubIp = d.publicIp || '';
    // 有公网地址（域名 / 公网 IP）时，朋友要填的是公网地址，不是 172.x 内网 IP
    const publicGame = (pubHost || pubIp) ? `${pubHost || pubIp}:${gamePort}` : '';
    const gameAddr = best && gamePort ? `${best.ip}:${gamePort}` : '';
    const todoHTML = todo
      .map(
        (t) =>
          `<div class="net-todo ${t.level}"><span class="net-badge">${t.level === 'ok' ? '✓' : t.level === 'warn' ? '!' : '·'}</span>${esc(t.text)}</div>`
      )
      .join('');

    const manual = d.manual || [];

    body.innerHTML = `
      ${rows}
      ${pubIp ? `<div class="net-addr">这台服务器的公网 IP：<b class="mono">${esc(pubIp)}</b><button class="btn small ghost" type="button" data-nettext="${esc(pubIp)}" data-netlabel="公网 IP">复制 IP</button></div>` : ''}
      ${publicGame ? `<div class="net-addr">朋友在游戏里填：<b class="mono">${esc(publicGame)}</b><button class="btn small ghost" type="button" data-nettext="${esc(publicGame)}" data-netlabel="游戏地址">复制游戏地址</button>${pubHost && pubIp ? `<span class="mini muted">也可以直连 IP：${esc(pubIp + ':' + gamePort)}</span>` : ''}</div>` : gameAddr ? `<div class="net-addr">朋友在游戏里填：<b class="mono">${esc(gameAddr)}</b><button class="btn small ghost" type="button" data-nettext="${esc(gameAddr)}" data-netlabel="游戏地址">复制地址</button><span class="mini muted">（同一个 WiFi / 同一个路由器下）</span></div>` : ''}
      ${todoHTML}
      ${
        manual.length
          ? `<details class="net-cmd"><summary>手动放行命令（面板没权限时会用到）</summary>
               ${manual
                 .map(
                   (c) =>
                     `<div class="net-cmd-row"><code>${esc(c)}</code><button class="btn small ghost" type="button" data-netcopy="${esc(c)}">复制</button></div>`
                 )
                 .join('')}
               <div class="mini muted">Windows：开始菜单搜「PowerShell」→ 右键「以管理员身份运行」→ 粘进去回车。Linux：直接 sudo 跑。</div>
             </details>`
          : ''
      }
      <div class="mini muted" style="margin-top:6px">${
        d.cloud && d.cloud.id
          ? `这台是 ${esc(d.cloud.name)}：本机防火墙放行完，还得去云控制台按上面的端口开安全组，不然外面照样连不进来。`
          : '同一个 WiFi / 同一个路由器下的朋友，按上面的地址直接进；外网联机还要在路由器上做端口映射。'
      }</div>`;

    if (afterStart && warns.length) {
      toast('服务器起来了，但外面还连不进来', '看「能不能联机」这条：端口没放行的话点一下「放行这个端口」', 'err');
    }
  };

  window.__plazaNetCheck = (afterStart) => loadNet(!!afterStart);
  view.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const head = e.target && e.target.closest && e.target.closest('.netbar-head');
    if (!head || e.target.closest('button')) return;
    e.preventDefault();
    head.click();
  });

  view.addEventListener('click', async (e) => {
    if (e.target.id === 'netRefresh') {
      loadNet(false);
      return;
    }
    // 标题行整行可点收起/展开，和「收起」按钮共用同一套状态（localStorage 记住）
    const netHead = e.target.closest && e.target.closest('.netbar-head');
    if (e.target.id === 'netToggle' || (netHead && !e.target.closest('button'))) {
      const bar = $('#netBar');
      if (!bar) return;
      const col = bar.classList.toggle('is-collapsed');
      const btn = $('#netToggle');
      if (btn) {
        btn.textContent = col ? '展开' : '收起';
        btn.setAttribute('aria-expanded', col ? 'false' : 'true');
      }
      try { localStorage.setItem('plaza.netCollapsed', col ? '1' : '0'); } catch {}
      return;
    }
    const open = e.target.closest('[data-netopen]');
    if (open) {
      const ports = String(open.dataset.netopen || '')
        .split(',')
        .map(Number)
        .filter(Boolean);
      const ok = await confirmDialog({
        title: '帮你放行端口',
        body: `要让外面的人连进来，得在系统防火墙里给 <b>${ports.join('、')}</b> 开一条「允许进入」的规则。<br><span class="muted">只加防火墙规则，不动别的东西；不想让面板动手，也可以复制下面的命令自己跑。</span>`,
        okText: '放行',
        danger: false
      });
      if (!ok) return;
      open.disabled = true;
      const r = await api('/api/net/open', { body: { ports } });
      open.disabled = false;
      if (!r.ok) return toast('没放行成功', r.error, 'err');
      const dd = r.data || {};
      if (dd.pending) {
        toast('弹了个系统授权窗口', '点「是」，等它闪一下消失，再点「重新检查」');
        setTimeout(() => loadNet(false), 3000);
      } else if (dd.ok) {
        toast('已放行', dd.note || '');
        setTimeout(() => loadNet(false), 900);
      } else {
        toast('需要你手动跑一下', dd.note || '按下面的命令来', 'err');
        setTimeout(() => loadNet(false), 600);
      }
      return;
    }
    const cp = e.target.closest('[data-netcopy]');
    if (cp) {
      await copyText(cp.dataset.netcopy);
      toast('命令已复制', '用管理员身份的窗口粘进去回车');
      return;
    }
    const nt = e.target.closest('[data-nettext]');
    if (nt) {
      const ok = await copyText(nt.dataset.nettext);
      toast(ok ? '已复制' + (nt.dataset.netlabel || '') : '复制被浏览器挡了', nt.dataset.nettext, ok ? '' : 'err');
      return;
    }
  });

  /* 3 步新建实例向导：选类型 → 选目录 → 起实例 */
  const wiz = { step: 1, kind: 'tshock', dir: '' };
  const showPane = (n) => {
    wiz.step = n;
    view.querySelectorAll('.wiz-pane').forEach((p) => p.classList.toggle('hide', Number(p.dataset.pane) !== n));
    view.querySelectorAll('.wiz-step').forEach((s) => s.classList.toggle('is-on', Number(s.dataset.step) <= n));
    const lbl = $('#wizKindLabel');
    if (lbl) lbl.textContent = wiz.kind === 'vanilla' ? '原版' : 'TShock';
  };
  const wizDirValue = () => (($('#wizDir') || {}).value || '').trim();
  const wizCheckOut = async () => {
    const dir = wizDirValue();
    const box = $('#wizCheckOut');
    if (!dir) {
      if (box) box.innerHTML = '<span class="mini err">还没选版本 / 填目录</span>';
      return false;
    }
    if (box) box.innerHTML = '<span class="mini muted">体检中…</span>';
    const r = await api('/api/library/check', { body: { dir, kind: wiz.kind } });
    if (!r.ok) {
      if (box) box.innerHTML = `<span class="mini err">${esc(r.error || '体检失败')}</span>`;
      return false;
    }
    const info = r.data || {};
    if (box) {
      box.innerHTML = `<ul class="chk">${(info.checks || [])
        .map((c) => `<li class="${c.ok ? 'ok' : c.fatal ? 'err' : 'warn'}">${c.ok ? '✓' : '✕'} ${esc(c.msg)}</li>`)
        .join('')}</ul><div class="mini muted">识别为 ${esc(info.kind === 'vanilla' ? '原版' : 'TShock')} · 版本 ${esc(info.version || '未知')}</div>`;
    }
    return !!info.ok;
  };

  view.addEventListener('click', async (e) => {
    const ovHead = e.target.closest('[data-ov-toggle]');
    if (ovHead && !e.target.closest('button')) {
      const card = ovHead.closest('.ov-card');
      const col = card && card.classList.toggle('is-collapsed');
      ovHead.setAttribute('aria-expanded', col ? 'false' : 'true');
      try {
        const st = ovItemState(); st[ovHead.dataset.ovToggle] = col ? 1 : 0;
        localStorage.setItem('plaza.ovItemCollapsed', JSON.stringify(st));
      } catch {}
      return;
    }
    const ovStart = e.target.closest('[data-ov-start]');
    const ovStop = e.target.closest('[data-ov-stop]');
    if (ovStart || ovStop) {
      const btn = ovStart || ovStop;
      const sid = btn.dataset.ovStart || btn.dataset.ovStop;
      const action = ovStart ? 'start' : 'stop';
      const ok = await confirmDialog({
        title: action === 'start' ? '启动这个世界？' : '停止这个世界？',
        body: action === 'start' ? '会在它所在的机器上把世界拉起来，加载要一会儿。' : '会先广播并存档，再停止这个世界。正在玩的玩家会被断开。',
        okText: action === 'start' ? '启动' : '停止',
        danger: action === 'stop',
      });
      if (!ok) return;
      btn.disabled = true;
      let r = await api('/api/servers/remote-control', { body: { id: sid, action } });
      if (!r.ok && r.data && r.data.needConfirm) {
        const ok2 = await confirmDialog({ title: '还有人在线', body: esc(r.error || ''), okText: '还是停止', danger: true });
        if (ok2) r = await api('/api/servers/remote-control', { body: { id: sid, action, confirmPlayers: true } });
      }
      btn.disabled = false;
      if (!r.ok) return toast(action === 'start' ? '启动失败' : '停止失败', r.error || '', 'err');
      toast(action === 'start' ? '已发送启动' : '已停止', r.note || '');
      setTimeout(() => loadOverview(true), 3000);
      return;
    }
    const srvStop = e.target.closest('[data-srv-stop]');
    if (srvStop) {
      if (srvStop.disabled) return;
      const sid = srvStop.dataset.srvStop;
      const s = list.find((x) => x.id === sid);
      if (!s) return;
      const ok = await confirmDialog({
        title: `关闭「${s.name || s.id}」？`,
        body: `会把 <b>${esc(s.name || s.id)}</b>（${s.type === 'vanilla' ? '原版服' : 'TShock'} · 端口 ${esc(String(s.port || ''))}）关掉，正在玩的玩家会被断开。<br><span class="muted">只关这一台，不影响面板和别的服务器；关闭前会先让它存一次档。</span>`,
        okText: '关闭这台服务器',
        danger: true,
      });
      if (!ok) return;
      srvStop.disabled = true;
      const r = await api('/api/servers/stop', { body: { id: sid } });
      srvStop.disabled = false;
      if (!r.ok) return toast('关闭失败', r.error || r.note || '', 'err');
      toast('已关闭', r.note || ('「' + (s.name || s.id) + '」已关闭'));
      await reloadInfo();
      render();
      return;
    }
    const chip = e.target.closest('[data-srv-id]');
    if (chip) {
      const id = chip.dataset.srvId;
      if (active && id === active.id) return;
      const r = await api('/api/servers/active', { body: { id } });
      if (!r.ok) return toast('切不过去', r.error, 'err');
      await reloadInfo();
      render();
      return;
    }
    if (e.target.id === 'srvAdd') {
      const box = $('#srvWizard');
      if (!box) return;
      const opening = box.classList.contains('hide');
      box.classList.toggle('hide');
      if (opening) {
        wiz.kind = 'tshock';
        wiz.dir = '';
        const inp = $('#wizDir');
        if (inp) inp.value = '';
        const out = $('#wizCheckOut');
        if (out) out.innerHTML = '';
        showPane(1);
        requestAnimationFrame(() => box.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      }
      return;
    }
    if (e.target.id === 'srvLibLink') {
      location.hash = '#/library';
      return;
    }
    const wtype = e.target.closest('[data-wtype]');
    if (wtype) {
      wiz.kind = wtype.dataset.wtype === 'vanilla' ? 'vanilla' : 'tshock';
      wiz.dir = '';
      showPane(2);
      return;
    }
    if (e.target.id === 'wizPick') {
      const btn = e.target;
      const old = btn.innerHTML;
      btn.disabled = true;
      btn.textContent = '选择中…';
      const r = await pickFolderSmart(($('#wizDir') || {}).value || '');
      btn.disabled = false;
      btn.innerHTML = old;
      if (!r || !r.ok) return toast('选择失败', (r && r.error) || '', 'err');
      if (!r.path) return;
      const inp = $('#wizDir');
      if (inp) inp.value = r.path;
      await wizCheckOut();
      return;
    }
    if (e.target.id === 'wizTo3') {
      const pass = await wizCheckOut();
      if (!pass) return toast('先过体检', '这个目录还不能起实例，按上面的红项修一下', 'err');
      const sum = $('#wizSummary');
      if (sum) {
        sum.textContent = `目录 ${wizDirValue()} · ${wiz.kind === 'vanilla' ? '原版' : 'TShock'} · 端口留空就自动分配`;
      }
      showPane(3);
      return;
    }
    if (e.target.id === 'wizCancel') {
      const b = $('#srvWizard');
      if (b) b.classList.add('hide');
      return;
    }
    if (e.target.id === 'wizCreate') {
      const payload = {
        type: wiz.kind,
        kind: wiz.kind,
        dir: wizDirValue(),
        name: (($('#wizName') || {}).value || '').trim(),
        worldsDir: (($('#wizWorlds') || {}).value || '').trim(),
        host: (($('#wizHost') || {}).value || '').trim(),
        serverPassword: (($('#wizPassword') || {}).value || '')
      };
      const mp = Number((($('#wizMaxPlayers') || {}).value || '').trim());
      if (mp) payload.maxPlayers = mp;
      const p = Number((($('#wizPort') || {}).value || '').trim());
      if (p) {
        if (wiz.kind === 'vanilla') payload.port = p;
        else payload.serverPort = p;
      }
      const r = await api('/api/servers/add', { body: payload });
      if (!r.ok) return toast('建不出来', r.error, 'err');
      toast('实例建好了', `${r.data.id} · 端口 ${r.data.port}`);
      await api('/api/servers/active', { body: { id: r.data.id } });
      await reloadInfo();
      render();
      return;
    }
    if (e.target.id === 'srvReload') {
      await reloadInfo();
      render(true);
      return;
    }
    if (e.target.id === 'srvDel') {
      if (!active) return;
      const ok = await confirmDialog({
        title: '删掉这台？',
        body: `<p>会从面板清单里移除 <b>${esc(active.name)}</b>（${esc(active.dir || '')}）。</p><p class="mini muted">只是不再管它，服务器目录和世界文件一个都不会动。</p>`,
        okText: '删掉'
      });
      if (!ok) return;
      const r = await api('/api/servers/remove', { body: { id: active.id } });
      if (!r.ok) return toast('删不掉', r.error, 'err');
      await reloadInfo();
      render();
    }
  });

  // 监听器先挂好，再渲染下半截：TShock 控制台要等 REST，慢的时候按钮不能跟着一起失灵
  const body = $('#consoleBody');
  if (!active) {
    body.innerHTML = '<div class="empty">还没有配置服务器，点上面「新建实例」加一台。</div>';
  } else if (active.type === 'vanilla') {
    await renderVanilla(body, { embedded: true });
  } else {
    await renderTshockConsole(body);
  }
  loadNet(false);
}

/** 服务器库：一套服务端文件一条记录，实例只引用、不复制 */
async function renderLibrary(view) {
  const grab = async () => {
    try {
      const r = await api('/api/library');
      if (r.ok && r.data) return r.data;
    } catch {
      /* 下面给空壳 */
    }
    return { items: [], roots: [] };
  };
  const data = await grab();
  const items = data.items || [];
  const roots = data.roots && data.roots.length ? data.roots : [(S.info && S.info.rootDir) || '/opt'];
  const human = (n) => {
    const b = Number(n || 0);
    if (!b) return '—';
    if (b > 1024 ** 3) return (b / 1024 ** 3).toFixed(2) + ' GB';
    if (b > 1024 ** 2) return (b / 1024 ** 2).toFixed(0) + ' MB';
    return (b / 1024).toFixed(0) + ' KB';
  };
  const fmtDate = (t) => {
    const n = Number(t);
    if (!n) return '—';
    const d = new Date(n > 1e12 ? n : n * 1000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const rowOf = (x) => {
    const refs = x.refs || [];
    const title = x.displayName || x.name || x.version || '未命名';
    const inner = `
      <div class="lib-path" title="${esc(x.dir)}">${esc(x.dir)}</div>
      <div class="lib-sub mini muted">${human(x.sizeBytes)} · ${esc(x.detectedBy || 'import')} · ${fmtDate(x.createdAt)}</div>
      <div class="btn-row">
        <button class="btn small ghost" data-act="rename" type="button">改名</button>
        <button class="btn small ghost" data-act="redetect" type="button">重新识别</button>
        <button class="btn small ghost" data-act="reveal" type="button">打开目录</button>
        <button class="btn small ghost danger" data-act="remove" type="button" ${x.refCount ? 'disabled title="还有实例在用，先删实例"' : ''}>移出库</button>
      </div>`;
    return `
    <div class="lib-row" data-lib="${esc(x.id)}" data-name="${esc(x.name || '')}">
      <div class="lib-head">
        <span class="lib-tag ${x.kind === 'vanilla' ? 'v' : 't'}">${x.kind === 'vanilla' ? '原版' : 'TShock'}</span>
        <b class="lib-ver">${esc(title)}</b>
        ${refs.length ? `<span class="lib-tag ref">${esc(refs.map((r) => r.name + ' · ' + r.port).join('、'))}</span>` : '<span class="lib-tag free">没实例引用</span>'}
        ${x.version ? `<span class="lib-tag" title="识别出的版本号">v${esc(x.version)}</span>` : ''}
        ${x.running ? '<span class="lib-tag run">运行中</span>' : ''}
        ${x.exists === false ? '<span class="lib-tag bad">目录不见了</span>' : ''}
      </div>
      ${refs.length
        ? `<details class="lib-backend"><summary>后端文件（展开）</summary>${inner}</details>`
        : inner}
    </div>`;
  };


  // 按版本分组：版本卡片在上，使用该版本的服务器/文件列在卡片之下，文件只列一次
  const verOf = (x) => x.version || (String(x.name || '').match(/\d+\.\d+\.\d+(?:\.\d+)?/) || ['未知版本'])[0];
  const groups = new Map();
  for (const x of items) {
    const key = (x.kind === 'vanilla' ? 'vanilla' : 'tshock') + ':' + verOf(x);
    if (!groups.has(key)) groups.set(key, { kind: x.kind, version: verOf(x), list: [] });
    groups.get(key).list.push(x);
  }
  const groupList = [...groups.values()].sort((a, b) =>
    (b.list.some((x) => x.running) - a.list.some((x) => x.running)) ||
    String(b.version).localeCompare(String(a.version), undefined, { numeric: true }));
  const groupHtml = groupList.map((g) => {
    const servers = g.list.reduce((n, x) => n + (x.refs ? x.refs.length : 0), 0);
    const running = g.list.filter((x) => x.running).length;
    const open = running > 0;
    return `
    <div class="lib-group">
      <div class="lib-group-head">
        <span class="lib-tag ${g.kind === 'vanilla' ? 'v' : 't'}">${g.kind === 'vanilla' ? '原版' : 'TShock'}</span>
        <b class="lib-group-ver">${g.kind === 'vanilla' ? 'Terraria 原版' : 'TShock'} ${esc(g.version)}</b>
        <span class="mini muted lib-group-sum">${g.list.length} 套文件 · ${servers} 台服务器 · ${running} 台运行中</span>
        <button class="btn small ghost lib-group-toggle" type="button">${open ? '收起' : '展开'}</button>
      </div>
      <div class="lib-group-body"${open ? '' : ' hidden'}>${g.list.map(rowOf).join('')}</div>
    </div>`;
  }).join('');

  view.innerHTML = `
  <div class="card">
    <h3><span class="dot"></span>服务器库 <span class="sub">一套服务端文件 = 一条记录；实例只引用，不复制文件</span></h3>
    <div class="lib-list" id="libList">
      ${items.length ? groupHtml : '<div class="empty">库里还是空的，用下面三种方式接进来一个。</div>'}
    </div>
    <div class="btn-row" style="margin-top:12px">
      <button class="btn small ghost" id="libReload" type="button">刷新</button>
      <span class="mini muted">共 ${items.length} 条</span>
    </div>
  </div>

  <div class="card">
    <h3><span class="dot"></span>接一个文件夹进来 <span class="sub">扫描 / 手填 / 下载，三条路任选</span></h3>

    <div class="lib-block">
      <div class="wf-title">① 扫描根目录 <span class="sub">递归两层，找含 TerrariaServer / TShock.Server 的目录</span></div>
      <div class="search-row">
        <select id="libScanRoot">${roots.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}</select>
        <input id="libScanRoot2" placeholder="或者填根目录里面的子目录" autocomplete="off" />
        <select id="libScanDepth"><option value="2">两层</option><option value="3">三层</option><option value="1">一层</option></select>
        <button class="btn primary" id="libScan" type="button">开始扫描</button>
      </div>
      <div id="libScanOut" class="lib-out"></div>
    </div>

    <div class="lib-block">
      <div class="wf-title">② 直接填路径 <span class="sub">实时体检，过了才入库</span></div>
      <div class="search-row">
        <input id="libImportDir" placeholder="根目录里面的绝对路径" autocomplete="off" />
        <select id="libImportKind"><option value="">自动判断</option><option value="tshock">TShock</option><option value="vanilla">原版</option></select>
        <input id="libImportVer" placeholder="版本（留空自动识别）" autocomplete="off" />
        <button class="btn primary" id="libImport" type="button">入库</button>
      </div>
      <div id="libImportOut" class="mini"></div>
    </div>

    <div class="lib-block">
      <div class="wf-title">③ 一键下载 <span class="sub">按版本拉官方包并解压入库</span></div>
      <div class="search-row">
        <select id="libDlKind"><option value="tshock">TShock</option><option value="vanilla">原版</option></select>
        <input id="libDlVer" placeholder="版本号，例如 1.4.6.1 / 6.2.1" autocomplete="off" />
        <input id="libDlRoot" placeholder="装到哪个根目录（留空 ${esc(roots[0])}）" autocomplete="off" />
        <button class="btn primary" id="libDl" type="button">下载并入库</button>
      </div>
      <div class="note">原版走 terraria.org 官方包；TShock 走 GitHub releases。官方 1.4.6.2 只发了 Windows，Linux 最高到 1.4.6.1 —— 没 Linux 包会直接告诉你，不会假装在下载。</div>
      <div id="libDlOut" class="mini"></div>
    </div>
  </div>`;

  const out = (id, html) => {
    const el = $('#' + id);
    if (el) el.innerHTML = html;
  };

  view.addEventListener('click', async (e) => {
    const tog = e.target.closest('.lib-group-toggle');
    if (tog) {
      const bodyEl = tog.closest('.lib-group').querySelector('.lib-group-body');
      bodyEl.hidden = !bodyEl.hidden;
      tog.textContent = bodyEl.hidden ? '展开' : '收起';
      return;
    }
    const act = e.target.closest('[data-act]');
    if (act) {
      const box = act.closest('[data-lib]');
      const id = box ? box.dataset.lib : '';
      const kind = act.dataset.act;
      if (kind === 'reveal') {
        const r = await api('/api/library/reveal', { body: { id } });
        if (!r.ok) return toast('打不开', r.error, 'err');
        toast('已打开', r.data.dir);
        return;
      }
      if (kind === 'rename') {
        const oldName = (box && box.dataset.name) || '';
        const name = await promptDialog({
          title: '给服务器库条目改名',
          label: '显示名称（只改面板里显示的名字，不动文件夹）',
          value: oldName,
          placeholder: '例如：TShock 1.4.6.2 主服',
          okText: '保存'
        });
        if (!name) return;
        const r = await api('/api/library/rename', { body: { id, name } });
        if (!r.ok) return toast('改名失败', r.error, 'err');
        toast('已改名', name);
        render();
        return;
      }
      if (kind === 'redetect') {
        const r = await api('/api/library/redetect', { body: { id } });
        if (!r.ok) return toast('识别失败', r.error, 'err');
        toast('重新识别完成', `版本 ${r.data.version || '未知'}`);
        render();
        return;
      }
      if (kind === 'remove') {
        const ok = await confirmDialog({
          title: '移出服务器库？',
          body: '<p>只是不再登记这条记录，<b>文件夹和里面的世界文件一个都不删</b>。实例还在用的会被拒绝。</p>',
          okText: '移出库'
        });
        if (!ok) return;
        const r = await api('/api/library/remove', { body: { id } });
        if (!r.ok) return toast('移不掉', r.error, 'err');
        toast('已移出库', '文件夹还在，需要时可以再导入');
        render();
        return;
      }
    }

    if (e.target.id === 'libReload') {
      render(true);
      return;
    }

    if (e.target.id === 'libScan') {
      const root = ((($('#libScanRoot2') || {}).value || '').trim() || (($('#libScanRoot') || {}).value || '').trim());
      const depth = Number((($('#libScanDepth') || {}).value || '2'));
      out('libScanOut', '<span class="mini muted">扫描中，目录多的话要等一会儿…</span>');
      const r = await api('/api/library/scan', { body: { root, depth } });
      if (!r.ok) return out('libScanOut', `<span class="mini err">${esc(r.error)}</span>`);
      const list = r.data.items || [];
      if (!list.length) {
        return out('libScanOut', `<span class="mini muted">${esc(r.data.root)} 下面没找到服务端目录</span>`);
      }
      out(
        'libScanOut',
        `<div class="mini muted">在 ${esc(r.data.root)} 找到 ${list.length} 个</div>` +
          list
            .map(
              (f) => `<div class="scan-row">
          <div class="scan-main">
            <b>${esc(f.kind === 'vanilla' ? '原版' : 'TShock')} ${esc(f.version || '未知版本')}</b>
            <span class="mini muted">${esc(f.dir)}</span>
          </div>
          ${
            f.inLibrary
              ? '<span class="lib-tag ref">已在库</span>'
              : `<button class="btn small primary" data-scan-add="${esc(f.dir)}" data-scan-kind="${esc(f.kind)}" type="button">入库</button>`
          }
        </div>`
            )
            .join('')
      );
      return;
    }

    const scanAdd = e.target.closest('[data-scan-add]');
    if (scanAdd) {
      const r = await api('/api/library/import', { body: { dir: scanAdd.dataset.scanAdd, kind: scanAdd.dataset.scanKind, detectedBy: 'scan' } });
      if (!r.ok) return toast('入库失败', r.error, 'err');
      toast('已入库', r.data.item ? `${r.data.item.kind === 'vanilla' ? '原版' : 'TShock'} ${r.data.item.version || '未知'}` : '');
      render();
      return;
    }

    if (e.target.id === 'libImport') {
      const body = {
        dir: (($('#libImportDir') || {}).value || '').trim(),
        kind: (($('#libImportKind') || {}).value || '').trim(),
        version: (($('#libImportVer') || {}).value || '').trim(),
        detectedBy: 'import'
      };
      if (!body.dir) return toast('要填路径', '填服务器根目录里面的服务端文件夹', 'err');
      out('libImportOut', '<span class="mini muted">体检中…</span>');
      const r = await api('/api/library/import', { body });
      if (!r.ok) return out('libImportOut', `<span class="mini err">${esc(r.error)}</span>`);
      toast(r.data.existed ? '已经在库里了' : '已入库', `${r.data.item.kind === 'vanilla' ? '原版' : 'TShock'} ${r.data.item.version || '未知'}`);
      render();
      return;
    }

    if (e.target.id === 'libDl') {
      const body = {
        kind: (($('#libDlKind') || {}).value || 'tshock'),
        version: (($('#libDlVer') || {}).value || '').trim(),
        root: (($('#libDlRoot') || {}).value || '').trim()
      };
      if (!body.version) return toast('要填版本', '例如 1.4.6.1', 'err');
      out('libDlOut', '<span class="mini muted">下载中，别关页面…</span>');
      const r = await api('/api/library/download', { body });
      if (!r.ok) return out('libDlOut', `<span class="mini err">${esc(r.error)}</span>`);
      toast('下载完成', r.data.item.dir);
      render();
    }
  });
}

async function renderTshockConsole(view) {
  const QC = [
    ['日常', ['/save', '/playing', '/time day', '/time night', '/time noon']],
    ['刷事件', ['/bloodmoon', '/eclipse', '/invade goblins', '/invade pirates', '/rain']],
    ['维护', ['/butcher', '/settle', '/clear', '/version', '/help']]
  ];
  view.innerHTML = `
  <div class="card" id="procCard">
    <h3><span class="dot"></span>服务器进程 <span class="sub">本机 TShock.Server.exe</span></h3>
    <div class="kv-grid" id="procInfo"><div class="info">读取中…</div></div>
    <div id="procHintBox"></div>
    <div class="search-row" style="margin-top:12px">
      <input id="srvMaxPlayers" type="number" min="1" max="255" placeholder="玩家上限（如 19）" title="玩家上限" autocomplete="off" />
      <input id="srvPassword" type="password" placeholder="进服密码（留空不设）" title="进服密码" autocomplete="new-password" />
      <button class="btn small primary" id="srvSaveCfg" type="button">保存</button>
      <button class="btn small ghost" id="srvClearPw" type="button" hidden>清除进服密码</button>
    </div>
    <div class="mini muted" id="srvCfgHint" style="margin-top:4px">启动时面板会自动填人数、端口和密码，不用手动在控制台输入。</div>
    <div class="search-row" style="margin-top:10px">
      <select id="srvWorld" title="启动哪个世界">
        <option value="">（还没有世界）</option>
      </select>
      <button class="btn primary" id="procLaunch">启动选中世界</button>
    </div>
    <div class="mini muted" id="worldScopeHint" style="margin-top:6px"></div>
    <div class="btn-row" style="margin-top:8px">
      <button class="btn ghost" id="procWindow">开黑窗口（手动敲菜单）</button>
      <button class="btn ghost" id="procStop">停止</button>
      <button class="btn ghost" id="procForce">强制结束</button>
      <button class="btn small ghost" id="procRefresh">刷新状态</button>
    </div>
    <div class="world-form">
      <div class="wf-title">新建世界 <span class="sub">面板代你回答菜单，不用手点黑窗口</span></div>
      <div class="search-row">
        <select id="wSize" title="大小">
          <option value="1">小世界</option>
          <option value="2" selected>中世界</option>
          <option value="3">大世界</option>
        </select>
        <select id="wDiff" title="难度">
          <option value="1" selected>经典</option>
          <option value="2">专家</option>
          <option value="3">大师</option>
          <option value="4">旅行</option>
        </select>
        <select id="wEvil" title="邪恶地形">
          <option value="2" selected>腐化</option>
          <option value="3">猩红</option>
          <option value="1">随机</option>
        </select>
      </div>
      <div class="search-row">
        <input id="wName" value="Terraria" placeholder="世界名" />
        <input id="wSeed" placeholder="种子（留空随机）" />
        <button class="btn primary" id="wCreate">开始生成</button>
      </div>
      <div class="search-row">
        <select id="wSeedType" title="世界种子类型（1.4.5 的彩蛋种子）">
          <option value="0" selected>种子类型：生成时让我在面板里点</option>
        </select>
      </div>
      <div class="note" id="seedTypeHint">特殊种子：蜜蜂之惧 / 一醉方休（05162020）/ 十年庆典 / 恒常之地 / 勇者之地 / 无机关 / 再混合 / 天顶剑（最难）/ 天空之岛。选好这一项面板会自己答菜单；选「让我点」就在下面弹选项。</div>
      <div class="note" id="wHint">生成时服务器会被面板接管，输出见下面的「服务器输出」。中小世界一般 30 秒到 2 分钟，生成完它会自己接着开服。</div>
    </div>
    <div class="note" id="procNote">面板会替你回答 TShock 的启动菜单（世界 → 大小 → 难度 → 邪恶 → 名字 → 种子 → 玩家上限 → 端口 → 密码），全程不用碰黑窗口。没世界时先用上面的「新建世界」生成一个。注意：面板关掉，服务器也会跟着停。</div>
  </div>

  <div class="card hide" id="askCard"></div>

  <details class="card fold" id="tAccCard">
    <summary>
      <span class="dot"></span><b>进服密码与准入</b>
      <span class="fold-sum" id="tAccSum">读取中…</span>
    </summary>
    <div class="fold-body">
      <div class="kv-grid" id="tAccInfo"><div class="info">读取中…</div></div>
      <div class="search-row" style="margin-top:12px">
        <input id="tPwd" placeholder="设一个进服密码；清空再保存＝取消密码" autocomplete="off" />
        <button class="btn primary" id="tPwdSave">保存密码</button>
      </div>
      <div class="tabs" id="tModes" style="margin-top:10px">
        <button class="tab" data-tmode="open">开放</button>
        <button class="tab" data-tmode="whitelist">白名单</button>
        <button class="tab" data-tmode="blacklist">黑名单</button>
      </div>
      <div style="margin-top:8px">
        <textarea id="tList" rows="3" placeholder="一行一个名字，例如：&#10;小明&#10;Steve"></textarea>
      </div>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn primary" id="tListSave">保存名单</button>
        <button class="btn ghost" id="tAutoKick">自动踢：开</button>
      </div>
      <div class="note">TShock 本身只有「封禁」（在「封禁」页），没有白名单；这里的白/黑名单是面板自己盯日志实现的：有人进来就比对名字，不在白名单或命中黑名单就立刻 <code>/kick</code>。密码写进 <code>tshock/config.json</code>，运行中用 <code>/password</code> 即时生效。名单只对<b>这台实例</b>生效，原版服那边是另一份。</div>
      <div id="tDeniedList"></div>
    </div>
  </details>

  <div class="card">
    <h3><span class="dot"></span>服务器输出 <span class="sub">stdout / stderr 实时</span></h3>
    ${cmdTargetBar('这个输入框发给')}
    <div class="console-out" id="srvOut"><div class="info">服务器还没被面板启动。回到上面选好世界点「启动选中世界」，日志会一行行滚到这里；已经开着的旧进程，点「刷新状态」也能接上。</div></div>
    <div class="search-row" style="margin-top:10px">
      <input id="srvInput" class="mono" placeholder="直接给服务器敲一行，例如 save / exit / say 维护一下" autocomplete="off" />
      <button class="btn primary" id="srvSend">发送</button>
    </div>
    <div class="btn-row" style="margin-top:10px">
      <button class="btn small ghost" id="clearSrvOut">清屏</button>
      <span class="note" style="margin:0">日志只留在内存里（最近 3000 行），重开面板就清空。</span>
    </div>
  </div>

  <div class="card">
    <h3><span class="dot"></span>服务器控制台 <span class="sub">/v3/server/rawcmd</span></h3>
    ${cmdTargetBar('下面这些命令发给')}
    <div class="console-out" id="out">${S.consoleLog.map((l) => `<div class="${l.cls}">${esc(l.text)}</div>`).join('') || '<div class="info">在这里执行服务器命令，等同在 TShock 控制台里敲。输入 /help 看全部命令。</div>'}</div>
    <div class="search-row" style="margin-top:12px">
      <input id="cmdInput" class="mono" placeholder="/playing　或　/save" autocomplete="off" />
      <button class="btn primary" id="runCmd">执行</button>
    </div>
    <div class="qc-wrap" id="qcTs">
      ${QC.map(
        ([k, list]) =>
          `<div class="qc-row"><span class="qc-k">${esc(k)}</span>${list
            .map((c) => `<button class="btn small ghost" data-cmd="${esc(c)}">${esc(c)}</button>`)
            .join('')}</div>`
      ).join('')}
    </div>
    <div class="ai-line">
      <div class="ai-line-head"><b>AI 一句话</b><span>说人话，它翻成命令，你点了才执行</span></div>
      <div class="search-row">
        <input id="aiAsk" placeholder="例：把时间调到晚上，再来一波血月" autocomplete="off" />
        <button class="btn primary" id="aiAskBtn">生成命令</button>
      </div>
      <div id="aiResult"></div>
    </div>
    <div class="btn-row" style="margin-top:10px">
      <button class="btn small ghost" id="clearOut">清屏</button>
    </div>
    <div class="note">危险命令（/off、/su、/sudo）也能在这里执行，但面板不会拦你——这是你自己服务器的控制台。</div>
  </div>`;

  let cfgDirty = false;
  view.addEventListener('input', (e) => {
    if (e.target && (e.target.id === 'srvMaxPlayers' || e.target.id === 'srvPassword')) cfgDirty = true;
  });
  const renderProc = (d) => {
    const box = $('#procInfo');
    if (!box) return;
    if (!d) {
      box.innerHTML = '<div class="info">读不到进程状态</div>';
      return;
    }
    const tag = d.running
      ? '<span class="pill ok">运行中</span>'
      : '<span class="pill bad">未运行</span>';
    const up = d.uptime ? `${Math.floor(d.uptime / 60000)} 分 ${Math.floor((d.uptime % 60000) / 1000)} 秒` : '—';
    const gen = d.creating
      ? `<div><span class="k">生成中</span><span class="v"><span class="pill warn">正在建「${esc(d.createName || '世界')}」</span>${d.pendingSteps ? ` 还剩 ${d.pendingSteps} 步菜单要答` : ' 等它生成完'}</span></div>`
      : '';
    box.innerHTML = `
      <div><span class="k">状态</span><span class="v">${tag} ${d.pids && d.pids.length ? `PID ${d.pids.join(', ')}${d.managed ? '（面板托管）' : ''}` : ''}</span></div>
      ${gen}
      <div><span class="k">已运行</span><span class="v">${up}</span></div>
      <div><span class="k">${esc(d.serverPort || 7777)} 端口</span><span class="v">${d.serverPortOpen ? '在听（能进游戏）' : '没在听'}</span></div>
      <div><span class="k">${esc(d.restPort || 7878)} REST</span><span class="v">${d.restPortOpen ? '在听（面板能连）' : '没在听'}</span></div>
      <div><span class="k">世界存档</span><span class="v">${d.worlds ? `${d.worlds} 个：${esc((d.worldList || []).slice(0, 4).map((w) => w.name).join('、'))}` : '还没有'}</span></div>
      <div><span class="k">世界目录</span><span class="v mono">${esc(d.worldsDir || '未设置')}</span></div>
      <div><span class="k">终端</span><span class="v">${d.winpty ? 'winpty（能替你应答菜单、能发命令）' : '普通管道（不能应答菜单，只能看日志）'}</span></div>
      <div><span class="k">服务器目录</span><span class="v mono">${esc(d.dir || '未设置')}</span></div>`;
    const scope = $('#worldScopeHint');
    if (scope) {
      const nm = d.instanceName || d.instanceId || '当前实例';
      scope.innerHTML = `<span>当前实例「${esc(nm)}」的世界单独存放，不会和其他服的存档混用</span> · <span>上面的下拉只列本机世界文件，其他世界在各自机器上，从上方服务器列表切换</span> · <a href="#/world">去世界页分类/移入 →</a>`;
    }
    const hb = $('#procHintBox');
    if (hb) hb.innerHTML = procHint(d);
    const mpEl = $('#srvMaxPlayers');
    if (mpEl && !cfgDirty) mpEl.value = d.maxPlayers || 16;
    const pwEl = $('#srvPassword');
    if (pwEl && !cfgDirty) {
      pwEl.value = '';
      pwEl.placeholder = d.hasServerPassword ? '进服密码已设置（留空不改）' : '进服密码（留空不设）';
      pwEl.dataset.hasPassword = d.hasServerPassword ? '1' : '';
      const clr = $('#srvClearPw');
      if (clr) clr.hidden = !d.hasServerPassword;
    }
  };

  const createWorld = async () => {
    const body = {
      createWorld: true,
      size: Number(($('#wSize') || {}).value || 2),
      diff: Number(($('#wDiff') || {}).value || 1),
      evil: Number(($('#wEvil') || {}).value || 2),
      name: (($('#wName') || {}).value || 'Terraria').trim() || 'Terraria',
      seed: (($('#wSeed') || {}).value || '').trim(),
      seedType: Number((($('#wSeedType') || {}).value || '0')),
    };
    srvWrite(`[面板] 开始生成世界：${body.name}（大小 ${body.size} / 难度 ${body.diff} / 邪恶 ${body.evil}${body.seed ? ` / 种子 ${body.seed}` : ''}）`, 'cmd');
    S.askPick = null;
    const r = await api('/api/server/proc/launch', { body });
    if (r.ok) {
      srvSeq = 0;
      srvOut.innerHTML = '';
      srvWrite(`[面板] ${r.note}`, 'cmd');
      [1500, 3000, 6000].forEach((ms) => setTimeout(() => { loadLog(); loadProc(); }, ms));
    } else {
      srvWrite(`[面板] 建世界失败：${r.error}`, 'err');
    }
  };

  const srvOut = $('#srvOut');
  let srvSeq = 0;
  let srvAutoScroll = true;
  srvOut.addEventListener('scroll', () => {
    srvAutoScroll = srvOut.scrollHeight - srvOut.scrollTop - srvOut.clientHeight < 40;
  });

  const srvWrite = (text, cls) => {
    if (!text) return;
    const div = document.createElement('div');
    div.className = cls || '';
    div.textContent = text;
    srvOut.appendChild(div);
    while (srvOut.childElementCount > 1200) srvOut.removeChild(srvOut.firstElementChild);
    if (srvAutoScroll) srvOut.scrollTop = srvOut.scrollHeight;
  };

  const loadLog = async () => {
    const r = await api(`/api/server/proc/log?since=${srvSeq}`);
    if (!document.body.contains(view)) return;
    if (!r.ok || !r.data) return;
    const { lines, seq } = r.data;
    if (srvSeq === 0 && lines.length) {
      srvOut.innerHTML = '';
    }
    lines.forEach((l) => srvWrite(l.m, l.s === 'err' ? 'err' : ''));
    srvSeq = seq;
  };

  const refreshWorldSelect = (list) => {
    const sel = $('#srvWorld');
    if (!sel) return;
    const cur = sel.value;
    const items = list || [];
    if (!items.length) {
      sel.innerHTML = '<option value="">（还没有世界）</option>';
      return;
    }
    sel.innerHTML = items
      .map((w) => `<option value="${esc(w.name)}"${w.name === cur ? ' selected' : ''}>${esc(w.name)}</option>`)
      .join('');
    if (!cur && items.length) sel.value = items[0].name;
  };

  const loadProc = async () => {
    let r;
    try {
      r = await api('/api/server/proc');
    } catch {
      r = { ok: false, error: 'fetch failed' };
    }
    if (!document.body.contains(view)) return;
    if (!r.ok) {
      renderProc(null);
      return;
    }
    renderProc(r.data);
    refreshWorldSelect(r.data.worldList || []);
    fillSeedTypes(r.data.seedTypes || []);
    renderAsk(r.data.ask);
  };

  /** 把服务端给的种子清单填进下拉框（只填一次，别把用户的选择冲掉） */
  const fillSeedTypes = (list) => {
    const sel = $('#wSeedType');
    if (!sel || !list.length || sel.dataset.filled === '1') return;
    sel.dataset.filled = '1';
    sel.innerHTML =
      '<option value="0">种子类型：生成时让我在面板里点</option>' +
      list.map((s) => `<option value="${s.n}">${s.n}. ${esc(s.name)}</option>`).join('');
  };

  /** 服务器停在「选择世界种子」这一屏时，把 10 个选项摆出来让用户点 */
  const renderAsk = (ask) => {
    const card = $('#askCard');
    if (!card) return;
    if (!ask || ask.key !== 'seedtype') {
      card.classList.add('hide');
      card.innerHTML = '';
      return;
    }
    card.classList.remove('hide');
    const pick = S.askPick ? S.askPick.n : null;
    card.innerHTML = `
      <h3><span class="dot"></span>服务器在等你选世界种子 <span class="sub">1.4.5 的彩蛋种子</span></h3>
      <p class="note" style="margin:0 0 10px">服务器把菜单打出来了，等你输入编号（输入 0 = 取消）。点一个就替你答；点完记得点「就这个，开始生成」回车确认。</p>
      <div class="seed-grid">
        ${(ask.options || [])
          .map(
            (s) => `<button class="seed-btn${pick === s.n ? ' active' : ''}" data-seed="${s.n}" type="button">
              <b>${s.n}. ${esc(s.name)}</b><span>${esc(s.desc || '')}</span></button>`
          )
          .join('')}
      </div>
      <div class="btn-row" style="margin-top:10px">
        <button class="btn primary" id="askConfirm" type="button">就这个，开始生成</button>
        <button class="btn ghost small" id="askClose" type="button">先不管</button>
      </div>`;
    card.querySelectorAll('.seed-btn').forEach((b) => {
      b.addEventListener('click', async () => {
        const n = Number(b.dataset.seed || 0);
        // 1 是「常规」，它本来就勾着：直接回车继续，别去把它反勾掉
        const line = n === 1 ? '' : String(n);
        const r = await api('/api/server/proc/input', { body: { line } });
        if (!r.ok) return toast('没答上', r.error, 'err');
        S.askPick = { n };
        card.querySelectorAll('.seed-btn').forEach((x) => x.classList.toggle('active', x === b));
        if (n === 1) {
          toast('常规世界', '已经替你回车继续，服务器开始生成');
          card.classList.add('hide');
        } else {
          toast('已选种子', `${n}. ${b.querySelector('b').textContent.replace(/^\d+\.\s*/, '')} · 再点「就这个，开始生成」确认`);
        }
        setTimeout(loadLog, 500);
      });
    });
    const ok = $('#askConfirm');
    if (ok)
      ok.addEventListener('click', async () => {
        const r = await api('/api/server/proc/input', { body: { line: '' } });
        if (!r.ok) return toast('没答上', r.error, 'err');
        toast('已确认', '服务器开始生成世界了，进度看下面的输出');
        S.askPick = null;
        card.classList.add('hide');
        setTimeout(() => {
          loadLog();
          loadProc();
        }, 800);
      });
    const close = $('#askClose');
    if (close) close.addEventListener('click', () => card.classList.add('hide'));
  };

  /* ---- 准入（白/黑名单 + 进服密码）：和原版服那套同名，只是接口走 /api/tshock ---- */
  let tAccMode = 'open';
  let tAccAuto = true;
  let tAccTick = 0;

  const loadTAcc = async () => {
    const box = $('#tAccInfo');
    if (!box) return;
    let r;
    try {
      r = await api('/api/tshock/access');
    } catch {
      return;
    }
    if (!document.body.contains(view)) return;
    if (!r.ok) {
      box.innerHTML = `<div class="info">${esc(r.error || '读不到准入设置')}</div>`;
      return;
    }
    const a = r.data || {};
    tAccMode = a.mode || 'open';
    tAccAuto = a.autoKick !== false;
    const modeShort = { open: '开放', whitelist: '白名单', blacklist: '黑名单' }[tAccMode] || tAccMode;
    const n = (a.list || []).length;
    const sum = $('#tAccSum');
    if (sum) {
      sum.textContent = `${modeShort} · ${a.password ? '有密码' : '无密码'} · ${n ? n + ' 人名单' : '名单空'} · 自动踢${tAccAuto ? '开' : '关'}`;
    }
    const pwd = a.password
      ? '<span class="pill ok">已设置</span> <span class="mono">' + esc(a.password) + '</span>'
      : '<span class="pill warn">没设</span> 谁都能进';
    box.innerHTML = `
      <div><span class="k">进服密码</span><span class="v">${pwd}</span></div>
      <div><span class="k">准入模式</span><span class="v">${esc(
        { open: '开放（谁都能进）', whitelist: '白名单', blacklist: '黑名单' }[tAccMode] || tAccMode
      )}</span></div>
      <div><span class="k">名单</span><span class="v">${
        n ? n + ' 人：' + esc(a.list.slice(0, 8).join('、')) + (n > 8 ? ' 等' : '') : '空的'
      }</span></div>
      <div><span class="k">自动踢</span><span class="v">${tAccAuto ? '开（不合规矩的进来就踢）' : '关'}</span></div>`;
    document.querySelectorAll('#tModes .tab').forEach((b) => b.classList.toggle('active', b.dataset.tmode === tAccMode));
    const ta = $('#tList');
    if (ta && document.activeElement !== ta) ta.value = (a.list || []).join('\n');
    const ak = $('#tAutoKick');
    if (ak) ak.textContent = '自动踢：' + (tAccAuto ? '开' : '关');
    const pi = $('#tPwd');
    if (pi && document.activeElement !== pi) pi.value = a.password || '';
    const dn = $('#tDeniedList');
    if (dn) {
      const list = a.denied || [];
      dn.innerHTML = list.length
        ? '<div class="mini muted" style="margin-top:8px">最近被拦下：</div>' +
          list
            .slice(0, 8)
            .map((x) => `<div class="mini">· ${esc(x.name)} — ${esc(x.reason)} · ${new Date(x.at).toLocaleTimeString()}</div>`)
            .join('')
        : '';
    }
  };

  view.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.id === 'tPwdSave') {
      const v = (($('#tPwd') || {}).value || '').trim();
      const r = await api('/api/tshock/access', { body: { password: v } });
      toast(r.ok ? '已保存' : '保存失败', r.ok ? v ? '密码：' + v : '已取消密码' : r.error, r.ok ? '' : 'err');
      await loadTAcc();
      return;
    }
    if (t.id === 'tListSave') {
      const v = (($('#tList') || {}).value || '');
      const r = await api('/api/tshock/access', { body: { list: v.split('\n') } });
      toast(r.ok ? '已保存' : '保存失败', r.ok ? '名单 ' + ((r.data && r.data.list) || []).length + ' 人' : r.error, r.ok ? '' : 'err');
      await loadTAcc();
      return;
    }
    if (t.id === 'tAutoKick') {
      const r = await api('/api/tshock/access', { body: { autoKick: !tAccAuto } });
      if (r.ok) toast('自动踢', tAccAuto ? '已关闭（不在名单里也放进来）' : '已开启');
      else toast('没改成', r.error, 'err');
      await loadTAcc();
      return;
    }
    const mb = t.closest('[data-tmode]');
    if (mb) {
      const r = await api('/api/tshock/access', { body: { mode: mb.dataset.tmode } });
      if (r.ok) toast('已切换', mb.textContent.trim());
      else toast('切换失败', r.error, 'err');
      await loadTAcc();
    }
  });

  setTimeout(loadTAcc, 80);
  setTimeout(loadProc, 60);
  setTimeout(loadLog, 60);
  const procTimer = setInterval(() => {
    if (!document.body.contains(view)) {
      clearInterval(procTimer);
      return;
    }
    loadProc();
    loadLog();
    if (++tAccTick % 3 === 0) loadTAcc();
  }, 2500);

  const out = $('#out');
  const push = (text, cls) => {
    S.consoleLog.push({ text, cls });
    if (S.consoleLog.length > 300) S.consoleLog.shift();
    const div = document.createElement('div');
    div.className = cls || '';
    div.textContent = text;
    out.appendChild(div);
    out.scrollTop = out.scrollHeight;
  };

  const run = async (cmd) => {
    if (!cmd) return;
    push(`> ${cmd}`, 'cmd');
    const r = await api('/api/cmd', { body: { cmd } });
    if (r.ok) {
      const d = r.data || {};
      const text = d.response || d.raw || JSON.stringify(d);
      push(String(text), '');
    } else {
      push(`✗ ${r.error}`, 'err');
    }
  };

  view.addEventListener('click', async (e) => {
    if (e.target.id === 'procLaunch') {
      const w = ($('#srvWorld') || {}).value || '';
      if (!w) {
        srvWrite('[面板] 还没有世界，先用下面的「新建世界」生成一个', 'err');
        return;
      }
      const r = await api('/api/server/proc/launch', { body: { world: w } });
      if (r.ok) {
        srvWrite(`[面板] ${r.note || '已启动'}`, 'cmd');
        [1500, 4000, 8000].forEach((ms) => setTimeout(() => { loadLog(); loadProc(); }, ms));
        // 起来了就顺手看一眼外面的朋友能不能连进来
        if (window.__plazaNetCheck) setTimeout(() => window.__plazaNetCheck(true), 4500);
      } else {
        srvWrite(`[面板] 启动失败：${r.error}`, 'err');
      }
    }
    if (e.target.id === 'procStop') {
      const r = await api('/api/server/proc/stop', { body: { force: false } });
      srvWrite(`[面板] ${r.ok ? r.note : '✗ ' + r.error}`, r.ok ? 'cmd' : 'err');
      setTimeout(loadProc, 3000);
      setTimeout(loadLog, 2500);
    }
    if (e.target.id === 'procForce') {
      const r = await api('/api/server/proc/stop', { body: { force: true } });
      srvWrite(`[面板] ${r.ok ? r.note : '✗ ' + r.error}`, r.ok ? 'cmd' : 'err');
      setTimeout(loadProc, 1500);
      setTimeout(loadLog, 1500);
    }
    if (e.target.id === 'srvSaveCfg') {
      const sid = (S.info && S.info.activeServer) || '';
      if (!sid) return;
      const mpEl = $('#srvMaxPlayers');
      const pwEl = $('#srvPassword');
      const n = Number(String((mpEl && mpEl.value) || '').trim() || '16');
      if (!Number.isInteger(n) || n < 1 || n > 255) return toast('人数不对', '玩家上限填 1 到 255 的整数', 'err');
      const body = { id: sid, maxPlayers: n };
      if (pwEl && pwEl.value) body.serverPassword = pwEl.value;
      const r = await api('/api/servers/update', { body });
      if (!r.ok) return toast('保存失败', r.error, 'err');
      cfgDirty = false;
      toast('开服设置已保存', '下次启动自动用面板里的人数、端口和密码');
      loadProc();
      return;
    }
    if (e.target.id === 'srvClearPw') {
      const sid = (S.info && S.info.activeServer) || '';
      if (!sid) return;
      const r = await api('/api/servers/update', { body: { id: sid, serverPassword: '' } });
      if (!r.ok) return toast('保存失败', r.error, 'err');
      cfgDirty = false;
      toast('开服设置已保存', '下次启动自动用面板里的人数、端口和密码');
      loadProc();
      return;
    }
    if (e.target.id === 'procRefresh') loadProc();
    if (e.target.id === 'wCreate') await createWorld();
    if (e.target.id === 'srvSend') {
      const el = $('#srvInput');
      const line = (el.value || '').trim();
      if (!line) return;
      el.value = '';
      const r = await api('/api/server/proc/input', { body: { line } });
      if (!r.ok) srvWrite(`[面板] ${r.error}`, 'err');
      setTimeout(loadLog, 600);
    }
    if (e.target.id === 'procWindow') {
      const r = await api('/api/server/proc/window', { body: {} });
      srvWrite(`[面板] ${r.ok ? r.note : '✗ ' + r.error}`, r.ok ? 'cmd' : 'err');
      setTimeout(loadProc, 3000);
    }
    if (e.target.id === 'clearSrvOut') {
      srvOut.innerHTML = '';
    }
    if (e.target.id === 'runCmd') {
      const input = $('#cmdInput');
      const v = input.value.trim();
      input.value = '';
      run(v);
    }
    const c = e.target.closest('[data-cmd]');
    if (c) run(c.dataset.cmd);
    if (e.target.id === 'aiAskBtn') {
      const input = $('#aiAsk');
      const box = $('#aiResult');
      const text = (input.value || '').trim();
      if (!text) return toast('说点什么', '比如「把时间调到晚上」', 'err');
      const btn = e.target;
      btn.disabled = true;
      btn.textContent = '想…';
      box.innerHTML = '<div class="ai-reply muted">模型正在翻译…</div>';
      const r = await api('/api/ai/nl2cmd', { body: { text } });
      btn.disabled = false;
      btn.textContent = '生成命令';
      if (!r.ok) {
        box.innerHTML = `<div class="ai-reply err">${esc(r.error)}${
          /还没配置|开关|baseURL/.test(r.error || '') ? ' · <a href="#/settings">去设置里配</a>' : ''
        }</div>`;
        return;
      }
      S.aiCmds = r.commands || [];
      S.aiDanger = !!r.dangerous;
      if (!S.aiCmds.length) {
        box.innerHTML = `<div class="ai-reply">${esc(r.reply || '没想出能执行的命令')}${
          r.rejected && r.rejected.length ? `<div class="mini muted">被拦下（不在白名单）：${esc(r.rejected.join('、'))}</div>` : ''
        }</div>`;
        return;
      }
      box.innerHTML = `
        <div class="ai-reply">${esc(r.reply || '')}${r.dangerous ? ' <span class="tag red">会动玩家数据</span>' : ''}</div>
        <div class="qc-row">
          ${S.aiCmds.map((c2, i) => `<button class="btn small" data-aicmd="${i}">${esc(c2)}</button>`).join('')}
          <button class="btn primary small" id="aiRunAll">全部执行</button>
        </div>
        ${r.rejected && r.rejected.length ? `<div class="mini muted">被拦下（不在白名单）：${esc(r.rejected.join('、'))}</div>` : ''}`;
      return;
    }
    const aic = e.target.closest('[data-aicmd]');
    if (aic) {
      const cmd = (S.aiCmds || [])[Number(aic.dataset.aicmd)];
      if (!cmd) return;
      if (S.aiDanger) {
        const ok = await confirmDialog({
          title: '确认执行',
          body: `<p>AI 想执行：<code>${esc(cmd)}</code></p><p class="mini muted">这条会动玩家数据，看清楚再点。</p>`,
          okText: '执行'
        });
        if (!ok) return;
      }
      run(cmd);
      return;
    }
    if (e.target.id === 'aiRunAll') {
      const list = S.aiCmds || [];
      if (!list.length) return;
      const ok = await confirmDialog({
        title: `执行 ${list.length} 条命令`,
        body: `<p>${list.map((x) => `<code>${esc(x)}</code>`).join('<br>')}</p>`,
        okText: '全执行'
      });
      if (!ok) return;
      for (const one of list) await run(one);
      return;
    }
    if (e.target.id === 'clearOut') {
      S.consoleLog = [];
      out.innerHTML = '';
    }
  });
  view.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.id === 'aiAsk' && !e.isComposing) {
      const b = $('#aiAskBtn');
      if (b && !b.disabled) b.click();
      return;
    }
    if (e.key === 'Enter' && e.target.id === 'cmdInput') {
      const v = e.target.value.trim();
      e.target.value = '';
      run(v);
    }
    if (e.key === 'Enter' && e.target.id === 'srvInput') {
      const el = e.target;
      const line = el.value.trim();
      if (!line) return;
      el.value = '';
      api('/api/server/proc/input', { body: { line } }).then((r) => {
        if (!r.ok) srvWrite(`[面板] ${r.error}`, 'err');
        setTimeout(loadLog, 600);
      });
    }
  });
  out.scrollTop = out.scrollHeight;
  setTimeout(loadLog, 300);
}

/* ------------------------------ 命令手册 ------------------------------ */

/* ---- 原版服（Terraria 1.4.6+ 官方跨平台） ---- */

async function renderVanilla(view, opts = {}) {
  const QC = [
    ['常用', ['save', 'playing', 'version', 'seed']],
    ['时间', ['dawn', 'noon', 'dusk', 'midnight']],
    ['管理', ['say 服务器已开启', 'settle', 'kick 玩家名', 'password 我的密码']]
  ];
  view.innerHTML = `
  ${
    opts.embedded
      ? ''
      : `<div class="scope-bar">
    <span class="tag gold">你正在管：原版服务器 · ${esc(String((S.info && S.info.vanilla && S.info.vanilla.port) || 7778))}</span>
    <span class="mini muted">这一页只管原版服。TShock 的玩家、插件、权限在别的页，两边同时开也不冲突。</span>
    <button class="btn small ghost" id="toTshock">去看 TShock 服务器</button>
  </div>`
  }
  <div class="card">
    <h3><span class="dot"></span>原版服务器 <span class="sub">官方跨平台 · 手机和 PC 同版本就能直连</span></h3>
    <div class="kv-grid" id="vInfo"><div class="info">读取中…</div></div>
    <div class="btn-row" style="margin-top:12px">
      <button class="btn primary" id="vStart">启动</button>
      <button class="btn ghost" id="vStop">停止（先存档再退）</button>
      <button class="btn ghost" id="vForce">强制结束</button>
      <button class="btn small ghost" id="vReload">刷新状态</button>
    </div>
    <div class="note">这个服是官方原版，没有 TShock 的账号 / 权限 / 插件。下面的「进服密码与准入」用官方自带的 password 和 kick 把它补成能管的服。</div>
  </div>

  <div class="card">
    <h3><span class="dot"></span>世界 <span class="sub">原版服自己的 Worlds 目录</span></h3>
    <div class="search-row">
      <input id="vwName" placeholder="世界名，例如 新世界" autocomplete="off" />
      <select id="vwSize">
        <option value="1">小（4200×1200）</option>
        <option value="2">中（6400×1800）</option>
        <option value="3">大（8400×2400）</option>
      </select>
      <select id="vwDiff">
        <option value="0">普通</option>
        <option value="1">专家</option>
        <option value="2">大师</option>
        <option value="3">旅途</option>
      </select>
      <input id="vwSeed" placeholder="种子（留空＝随机）" style="max-width:170px" autocomplete="off" />
      <button class="btn primary" id="vwCreate">建世界</button>
    </div>

    <div class="note">原版服新建世界靠 <code>-world</code> + <code>autocreate</code>：这里会临时写一份 config 扔给服务端，<b>难度</b>和<b>种子</b>都写进去了（邪恶只能随机，官方没有这个开关）。建的时候原版服必须先「停止」，建好会自动把 <code>serverconfig.txt</code> 指向新世界，点上面「启动」就进去；进度打在下面的「服务器输出」里，小世界一般 40 秒到 2 分钟。<br>种子这里只认普通数字：<code>12345</code>、<code>999</code> 这种能原样生效；<code>05162020</code>（醉酒）、<code>for the worthy</code>、<code>get fixed boi</code> 这些彩蛋号服务端会当没填、重掷一个随机种子（都实测过）。想玩那几张彩蛋图，就在游戏里建好世界，把 <code>.wld</code> 丢进服务器的 <code>Worlds</code> 文件夹，列表里点「设为默认」。</div>
    <div id="vwList" style="margin-top:10px"><div class="mini muted">读取世界列表…</div></div>
  </div>

  <details class="card fold" id="accCard">
    <summary>
      <span class="dot"></span><b>进服密码与准入</b>
      <span class="fold-sum" id="vAccSum">读取中…</span>
    </summary>
    <div class="fold-body">
      <div class="kv-grid" id="vAccInfo"><div class="info">读取中…</div></div>
      <div class="search-row" style="margin-top:12px">
        <input id="vPwd" placeholder="设一个进服密码；清空再保存＝取消密码" autocomplete="off" />
        <button class="btn primary" id="vPwdSave">保存密码</button>
      </div>
      <div class="tabs" id="vModes" style="margin-top:10px">
        <button class="tab" data-vmode="open">开放</button>
        <button class="tab" data-vmode="whitelist">白名单</button>
        <button class="tab" data-vmode="blacklist">黑名单</button>
      </div>
      <div style="margin-top:8px">
        <textarea id="vList" rows="3" placeholder="一行一个名字，例如：&#10;小明&#10;Steve"></textarea>
      </div>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn primary" id="vListSave">保存名单</button>
        <button class="btn ghost" id="vAutoKick">自动踢：开</button>
      </div>
      <div class="note">白名单＝只有名单里的人能进，其他人一进来就被踢；黑名单＝名单里的人一进来就被踢。名字按游戏内昵称比，不区分大小写。自动踢靠日志里的「某某 已加入」，服务器没打这行日志就抓不到。</div>
      <div id="vOnline" style="margin-top:6px"></div>
      <div id="vDeniedList"></div>
    </div>
  </details>

  <div class="card">
    <h3><span class="dot"></span>服务器输出 <span class="sub">stdout / stderr 实时</span></h3>
    ${cmdTargetBar('这个输入框发给')}
    <div class="console-out" id="vOut"><div class="info">读日志中…</div></div>
    <div class="search-row" style="margin-top:10px">
      <input id="vInput" class="mono" placeholder="原版命令，不带斜杠：save / say 你好 / time noon" autocomplete="off" />
      <button class="btn primary" id="vSend">发送</button>
    </div>
    <div class="qc-wrap">
      ${QC.map(
        ([k, list]) =>
          `<div class="qc-row"><span class="qc-k">${esc(k)}</span>${list
            .map((c) => `<button class="btn small ghost" data-vcmd="${esc(c)}">${esc(c)}</button>`)
            .join('')}</div>`
      ).join('')}
    </div>
    <div class="btn-row" style="margin-top:10px">
      <button class="btn small ghost" id="vClear">清屏</button>
      <span class="note" style="margin:0">日志只留在内存（最近 3000 行），面板一重启就清空。</span>
    </div>
  </div>`;

  const out = $('#vOut');
  let seq = 0;
  let autoScroll = true;
  out.addEventListener('scroll', () => {
    autoScroll = out.scrollHeight - out.scrollTop - out.clientHeight < 40;
  });

  const write = (text, cls) => {
    if (!text) return;
    const div = document.createElement('div');
    div.className = cls || '';
    div.textContent = text;
    out.appendChild(div);
    while (out.childElementCount > 1200) out.removeChild(out.firstElementChild);
    if (autoScroll) out.scrollTop = out.scrollHeight;
  };

  const loadLog = async () => {
    let r;
    try {
      r = await api(`/api/vanilla/log?since=${seq}`);
    } catch {
      return;
    }
    if (!r.ok || !r.data) return;
    const { lines, seq: nextSeq } = r.data;
    if (seq === 0 && lines.length) out.innerHTML = '';
    lines.forEach((l) => write(l.m, l.s === 'err' ? 'err' : l.s === 'panel' ? 'cmd' : ''));
    seq = nextSeq;
  };

  const loadStatus = async () => {
    let r;
    try {
      r = await api('/api/vanilla/status');
    } catch {
      r = { ok: false };
    }
    const box = $('#vInfo');
    if (!box) return;
    if (!r.ok) {
      box.innerHTML = '<div class="info">读不到状态</div>';
      return;
    }
    const d = r.data || {};
    const up = d.uptime ? `${Math.floor(d.uptime / 60000)} 分 ${Math.floor((d.uptime % 60000) / 1000)} 秒` : '—';
    const addr = d.address ? `${d.address}:${d.port}` : `127.0.0.1:${d.port}`;
    box.innerHTML = `
      <div><span class="k">状态</span><span class="v">${d.running ? '<span class="pill ok">运行中</span>' : '<span class="pill bad">未运行</span>'} ${d.pid ? `PID ${d.pid}` : ''}</span></div>
      <div><span class="k">已运行</span><span class="v">${up}</span></div>
      <div><span class="k">${d.port} 端口</span><span class="v">${d.portOpen ? '在听（能进游戏）' : '没在听'}</span></div>
      <div><span class="k">联机地址</span><span class="v mono">${esc(addr)}</span></div>
      <div><span class="k">在线</span><span class="v">${d.players && d.players.length ? d.players.map((p) => esc(p.name)).join('、') : '没人'}</span></div>
      <div><span class="k">服务器目录</span><span class="v mono">${esc(d.dir || '未设置')}${d.dirExists ? '' : '（不存在）'}</span></div>
      ${d.building ? `<div><span class="k">建世界</span><span class="v"><span class="pill warn">正在生成 ${esc(d.buildName || '')}</span> <span class="mini muted">${d.buildStartedAt ? Math.max(0, Math.round((Date.now() - d.buildStartedAt) / 1000)) + ' 秒，看下面输出' : ''}</span></span></div>` : ''}`;
    const online = $('#vOnline');
    if (online) {
      const ps = d.players || [];
      online.innerHTML = ps.length
        ? '<div class="mini muted" style="margin-bottom:4px">在线 ' +
          ps.length +
          ' 人</div>' +
          ps
            .map(
              (p) =>
                `<div class="qc-row" style="margin:4px 0"><span class="tag blue">${esc(p.name)}</span><button class="btn small ghost" data-vkick="${esc(
                  p.name
                )}">踢出</button><button class="btn small ghost" data-vblack="${esc(p.name)}">踢出并拉黑</button></div>`
            )
            .join('')
        : '<div class="mini muted">此刻没人在线</div>';
    }
    const startBtn = $('#vStart');
    if (startBtn) startBtn.disabled = !!d.running;
  };

  let accMode = 'open';
  let accAutoKick = true;

  const loadAccess = async () => {
    let r;
    try {
      r = await api('/api/vanilla/access');
    } catch {
      return;
    }
    if (!r.ok) return;
    const a = r.data || {};
    accMode = a.mode || 'open';
    accAutoKick = a.autoKick !== false;
    const box = $('#vAccInfo');
    const sum = $('#vAccSum');
    if (sum) {
      const modeShort = { open: '开放', whitelist: '白名单', blacklist: '黑名单' }[accMode] || accMode;
      const n = (a.list || []).length;
      sum.textContent = `${modeShort} · ${a.password ? '有密码' : '无密码'} · ${n ? n + ' 人名单' : '名单空'} · 自动踢${accAutoKick ? '开' : '关'}`;
    }
    if (box) {
      const modeText = { open: '开放（谁都能进）', whitelist: '白名单', blacklist: '黑名单' }[accMode] || accMode;
      const pwd = a.password
        ? '<span class="pill ok">已设置</span> <span class="mono">' + esc(a.password) + '</span>'
        : '<span class="pill warn">没设</span> 谁都能进';
      box.innerHTML = `
        <div><span class="k">进服密码</span><span class="v">${pwd}</span></div>
        <div><span class="k">准入模式</span><span class="v">${esc(modeText)}</span></div>
        <div><span class="k">名单</span><span class="v">${
          a.list && a.list.length
            ? a.list.length + ' 人：' + esc(a.list.slice(0, 8).join('、')) + (a.list.length > 8 ? ' 等' : '')
            : '空的'
        }</span></div>
        <div><span class="k">自动踢</span><span class="v">${accAutoKick ? '开（不在名单里的进来就踢）' : '关'}</span></div>`;
    }
    document.querySelectorAll('#vModes .tab').forEach((b) => {
      b.classList.toggle('active', b.dataset.vmode === accMode);
    });
    const ta = $('#vList');
    if (ta && document.activeElement !== ta) ta.value = (a.list || []).join('\n');
    const ak = $('#vAutoKick');
    if (ak) ak.textContent = '自动踢：' + (accAutoKick ? '开' : '关');
    const pwdInput = $('#vPwd');
    if (pwdInput && document.activeElement !== pwdInput) pwdInput.value = a.password || '';
    const dn = $('#vDeniedList');
    if (dn) {
      const list = a.denied || [];
      dn.innerHTML = list.length
        ? '<div class="mini muted" style="margin-top:8px">最近被拦下：</div>' +
          list
            .slice(0, 8)
            .map(
              (x) =>
                `<div class="mini">· ${esc(x.name)} — ${esc(x.reason)} · ${new Date(x.at).toLocaleTimeString()}</div>`
            )
            .join('')
        : '';
    }
  };

  const loadVWorlds = async () => {
    const box = $('#vwList');
    if (!box) return;
    let r;
    try {
      r = await api('/api/vanilla/worlds');
    } catch {
      return;
    }
    if (!r.ok) {
      box.innerHTML = `<div class="mini muted">${esc(r.error || '读不到世界列表')}</div>`;
      return;
    }
    const cur = String(r.current || '').toLowerCase();
    const list = r.worlds || [];
    box.innerHTML = list.length
      ? `<table><thead><tr><th>世界</th><th>大小</th><th>修改时间</th><th class="right">操作</th></tr></thead><tbody>${list
          .map(
            (w) => `<tr>
          <td class="mono">${esc(w.file)} ${w.file.toLowerCase() === cur ? '<span class="pill ok">当前</span>' : ''}</td>
          <td>${fmtSize(w.size)}</td>
          <td class="muted">${esc(fmtTime(w.mtime))}</td>
          <td class="right nowrap">${
            w.file.toLowerCase() === cur
              ? `<button class="btn small ghost" disabled title="已经在用这个世界">正在用</button>
            <button class="btn small danger" disabled title="正在用的世界不能删，先把别的世界「设为默认」">删除</button>`
              : `<button class="btn small" data-vuse="${esc(w.file)}">设为默认</button>
            <button class="btn small danger" data-vdel="${esc(w.file)}">删除</button>`
          }</td></tr>`
          )
          .join('')}</tbody></table>`
      : '<div class="mini muted">Worlds 里还没有世界，上面填个名字建一个</div>';
  };

  const send = async (line) => {    if (!line) return;
    write('> ' + line, 'cmd');
    const r = await api('/api/vanilla/cmd', { body: { line } });
    if (!r.ok) write('✗ ' + r.error, 'err');
  };

  setTimeout(loadStatus, 60);
  setTimeout(loadLog, 60);
  setTimeout(loadAccess, 80);
  setTimeout(loadVWorlds, 90);
  const timer = setInterval(() => {
    if (!document.body.contains(view)) {
      clearInterval(timer);
      return;
    }
    loadStatus();
    loadLog();
    loadAccess();
    loadVWorlds();
  }, 3000);

  view.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.id === 'toTshock') {
      location.hash = '#/console';
      return;
    }
    if (t.id === 'vStart') {
      t.disabled = true;
      const r = await api('/api/vanilla/start', { body: {} });
      if (r.ok) {
        toast('已启动', r.note);
        write('[面板] ' + r.note, 'cmd');
        if (window.__plazaNetCheck) setTimeout(() => window.__plazaNetCheck(true), 4500);
      } else {
        toast('启动失败', r.error, 'err');
        write('[面板] 启动失败：' + r.error, 'err');
      }
      [1500, 4000].forEach((ms) => setTimeout(loadStatus, ms));
      return;
    }
    if (t.id === 'vStop' || t.id === 'vForce') {
      const force = t.id === 'vForce';
      const r = await api('/api/vanilla/stop', { body: { force } });
      if (r.ok) {
        toast('已停止', r.note);
        write('[面板] ' + r.note, 'cmd');
      } else {
        toast('停止失败', r.error, 'err');
      }
      [800, 2500].forEach((ms) => setTimeout(loadStatus, ms));
      return;
    }
    if (t.id === 'vReload') {
      await loadStatus();
      await loadAccess();
      await loadVWorlds();
      toast('已刷新');
      return;
    }

    if (t.id === 'vwCreate') {
      const name = (($('#vwName') || {}).value || '').trim();
      const size = (($('#vwSize') || {}).value || '1');
      const difficulty = (($('#vwDiff') || {}).value || '0');
      const seed = (($('#vwSeed') || {}).value || '').trim();
      if (!name) return toast('先起个名字', '世界名不能为空', 'err');
      const sizeCn = { 1: '小', 2: '中', 3: '大' }[size] || '小';
      const diffCn = { 0: '普通', 1: '专家', 2: '大师', 3: '旅途' }[difficulty] || '普通';
      const ok = await confirmDialog({
        title: '建世界',
        body: `要生成「${esc(name)}」（${sizeCn}世界 · ${diffCn}${seed ? ' · 种子 ' + esc(seed) : ''}）吗？<br>建的时候原版服不能开着，建好会自动把 serverconfig 指过去。`,
        okText: '开始生成',
        danger: false
      });
      if (!ok) return;
      t.disabled = true;
      const r = await api('/api/vanilla/world/create', { body: { name, size, difficulty, seed } });
      if (!r.ok) {
        t.disabled = false;
        return toast('建不了', r.error, 'err');
      }
      toast('开始建世界', r.note);
      write('[面板] ' + r.note, 'cmd');
      setTimeout(() => {
        t.disabled = false;
        loadVWorlds();
      }, 2500);
      return;
    }
    const vuse = t.closest('[data-vuse]');
    if (vuse) {
      const name = vuse.dataset.vuse;
      const r = await api('/api/vanilla/world/use', { body: { name } });
      if (!r.ok) return toast('换不了', r.error, 'err');
      toast('已设为默认', r.note);
      write('[面板] ' + r.note, 'cmd');
      loadVWorlds();
      return;
    }
    const vdel = t.closest('[data-vdel]');
    if (vdel) {
      const name = vdel.dataset.vdel;
      const ok = await confirmDialog({
        title: '删除这个原版世界',
        body: `确认删掉 <code>${esc(name)}</code>？<br><span class="muted">不是直接抹掉：文件会挪进 <code>data\\recycle\\</code>，后悔了能捞回来。当前 serverconfig 指向的那个不能删。</span>`,
        okText: '删除'
      });
      if (!ok) return;
      const r = await api('/api/vanilla/world/delete', { body: { name } });
      if (!r.ok) return toast('删不了', r.error, 'err');
      toast('已删除', `${r.moved.join('、')} 已挪进回收站`);
      loadVWorlds();
      return;
    }
    if (t.id === 'vPwdSave') {
      const v = (($('#vPwd') || {}).value || '').trim();
      const r = await api('/api/vanilla/access', { body: { password: v } });
      toast(r.ok ? '已保存' : '保存失败', r.ok ? v ? '密码：' + v : '已取消密码' : r.error, r.ok ? '' : 'err');
      write('[面板] 进服密码' + (v ? '已设为 ' + v : '已取消'), 'cmd');
      await loadAccess();
      return;
    }
    if (t.id === 'vListSave') {
      const v = (($('#vList') || {}).value || '');
      const r = await api('/api/vanilla/access', { body: { list: v.split('\n') } });
      toast(r.ok ? '已保存' : '保存失败', r.ok ? '名单 ' + ((r.data && r.data.list) || []).length + ' 人' : r.error, r.ok ? '' : 'err');
      await loadAccess();
      return;
    }
    if (t.id === 'vAutoKick') {
      const r = await api('/api/vanilla/access', { body: { autoKick: !accAutoKick } });
      if (r.ok) toast('自动踢', accAutoKick ? '已关闭（不在名单里也放进来）' : '已开启');
      else toast('没改成', r.error, 'err');
      await loadAccess();
      return;
    }
    const modeBtn = t.closest('[data-vmode]');
    if (modeBtn) {
      const r = await api('/api/vanilla/access', { body: { mode: modeBtn.dataset.vmode } });
      if (r.ok) toast('已切换', modeBtn.textContent.trim());
      else toast('切换失败', r.error, 'err');
      await loadAccess();
      return;
    }
    const kicked = t.closest('[data-vkick]') || t.closest('[data-vblack]');
    if (kicked) {
      const isBlack = !!kicked.dataset.vblack;
      const name = kicked.dataset.vkick || kicked.dataset.vblack;
      const r = await api('/api/vanilla/access/kick', { body: { name, black: isBlack } });
      toast(r.ok ? '处理了' : '没成', r.ok ? r.note : r.error, r.ok ? '' : 'err');
      if (r.ok) write('[面板] ' + r.note, 'cmd');
      [600, 1800].forEach((ms) =>
        setTimeout(() => {
          loadStatus();
          loadAccess();
        }, ms)
      );
      return;
    }
    if (t.id === 'vSend') {
      const inp = $('#vInput');
      const v = (inp && inp.value || '').trim();
      if (!v) return;
      inp.value = '';
      await send(v);
      return;
    }
    if (t.id === 'vClear') {
      out.innerHTML = '';
      seq = 0;
      return;
    }
    const chip = t.closest('[data-vcmd]');
    if (chip) await send(chip.dataset.vcmd);
  });

  view.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter' && e.target.id === 'vInput') {
      const v = (e.target.value || '').trim();
      if (!v) return;
      e.target.value = '';
      await send(v);
    }
  });
}

async function renderCommands(view) {
  const cats = window.TSHOCK_COMMAND_CATS || ['全部'];
  if (!S.cmdCat) S.cmdCat = '全部';
  if (!S.cmdQuery) S.cmdQuery = '';

  view.innerHTML = `
  <div class="card">
    ${cmdTargetBar('点“执行”会把命令发给')}
    <div class="search-row">
      <input id="cmdSearch" placeholder="搜命令或说明，例如 give / 时间 / 封禁" value="${esc(S.cmdQuery)}" />
    </div>
    <div class="tabs" id="cmdTabs">
      ${cats.map((c) => `<button class="tab ${S.cmdCat === c ? 'active' : ''}" data-cat="${esc(c)}">${esc(c)}</button>`).join('')}
    </div>
    <div id="cmdTable"></div>
    <div class="note">这些是 TShock 5.x 的常用命令，权限节点供参考；最终以服务器里 <code>/help</code> 为准。点“执行”会直接打进你的服务器。</div>
  </div>`;

  const draw = () => {
    const q = S.cmdQuery.toLowerCase();
    const list = (window.TSHOCK_COMMANDS || []).filter((c) => {
      const okCat = S.cmdCat === '全部' || c.cat === S.cmdCat;
      const okQ = !q || c.cmd.toLowerCase().includes(q) || c.desc.toLowerCase().includes(q) || c.usage.toLowerCase().includes(q) || c.cat.includes(q);
      return okCat && okQ;
    });
    $('#cmdTable').innerHTML = list.length
      ? `<table class="cmd-table">
        <thead><tr><th>命令</th><th>说明</th><th>用法</th><th>权限</th><th class="right">操作</th></tr></thead>
        <tbody>${list
          .map(
            (c) => `<tr>
          <td class="mono nowrap"><b>${esc(c.cmd)}</b>${c.risk >= 2 ? ' <span class="tag red">高危</span>' : c.risk === 1 ? ' <span class="tag gold">注意</span>' : ''}</td>
          <td>${esc(c.desc)}</td>
          <td class="mono mini">${esc(c.usage)}</td>
          <td class="mono mini muted">${esc(c.perm)}</td>
          <td class="right nowrap">
            <button class="btn small ghost" data-copy="${esc(c.cmd)}">复制</button>
            <button class="btn small ${c.risk ? 'danger' : ''}" data-run="${esc(c.cmd)}">执行</button>
          </td></tr>`
          )
          .join('')}</tbody></table>`
      : '<div class="empty">没搜到，换个关键词</div>';
  };
  draw();

  view.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-cat]');
    if (t) {
      S.cmdCat = t.dataset.cat;
      $$('#cmdTabs .tab').forEach((x) => x.classList.toggle('active', x.dataset.cat === S.cmdCat));
      draw();
      return;
    }
    const cp = e.target.closest('[data-copy]');
    if (cp) {
      navigator.clipboard.writeText(cp.dataset.copy).then(() => toast('已复制', cp.dataset.copy), () => toast('复制失败', '手动选中吧', 'err'));
      return;
    }
    const run = e.target.closest('[data-run]');
    if (run) {
      const cmd = run.dataset.run;
      const meta = (window.TSHOCK_COMMANDS || []).find((c) => c.cmd === cmd);
      const need = meta && (meta.usage !== cmd || meta.risk > 0);
      if (need) {
        const ok = await confirmDialog({
          title: '执行命令',
          body: `<code>${esc(meta.usage)}</code><br>${esc(meta.desc)}${meta.risk ? '<br><br><b style="color:#ffb3b3">这是会改变服务器状态的命令。</b>' : ''}<br><br>直接执行会缺参数，建议先去控制台补全。`,
          okText: '仍然执行',
          danger: !!meta.risk
        });
        if (!ok) return;
      }
      doCmd(cmd, cmd);
    }
  });

  $('#cmdSearch').addEventListener('input', (e) => {
    S.cmdQuery = e.target.value;
    draw();
  });
}

/* ------------------------------ 设置 ------------------------------ */

/** 面板密码开关的状态显示：关掉时把改密码输入框收起来，并如实写清风险 */
function paintPwd(info) {
  const i = info || {};
  const on = i.passwordEnabled !== false;
  const cb = $('#pwdOn');
  if (cb) cb.checked = on;
  const body = $('#pwdBody');
  if (body) body.style.display = on ? '' : 'none';
  const note = $('#pwdNote');
  if (!note) return;
  note.innerHTML = on
    ? '开启中：打开面板要先输密码。只想自己本机用、嫌每次输麻烦，就把上面这个开关关掉。'
    : `<b>已关闭：打开面板地址直接进，不用输密码。</b>${
        i.lanOpen
          ? ' 注意面板现在对整个局域网开着，同网段的人也能直接管这台服 —— 建议先把 panelHost 改回 127.0.0.1 再关密码。'
          : ' 面板只监听本机 127.0.0.1，别的机器进不来。'
      }`;
}

/* ----------------------------- 定时自动重启 ----------------------------- */

async function loadAutoRestart() {
  const body = $('#arBody');
  if (!body) return;
  const r = await api('/api/autorestart');
  if (!body.isConnected) return;
  if (!r.ok) {
    body.innerHTML = '<div class="empty">读取失败</div>';
    return;
  }
  const s = r.settings || {};
  const sub = $('#arSub');
  if (sub) sub.textContent = s.enabled ? '已开启' : '已关闭';
  body.innerHTML = `
  <div class="ab-row">
    <label class="ab-on"><input type="checkbox" id="arOn" ${s.enabled ? 'checked' : ''} /> 开启自动重启</label>
    <label class="ab-num">每隔 <input id="arEvery" type="number" min="1" max="168" value="${esc(s.everyHours || 6)}" /> 小时</label>
    <label class="ab-on"><input type="checkbox" id="arIdle" ${s.idleOnly !== false ? 'checked' : ''} /> 只空服重启（有人在线就顺延）</label>
    <button class="btn small primary" id="arSave">保存设置</button>
    <button class="btn small" id="arNow">现在重启一次</button>
  </div>
  <div class="ab-stat">
    <span>上次重启：<b>${r.lastRestart ? esc(fmtTime(r.lastRestart)) : '还没有'}</b>${r.lastRestartMode ? '（' + (r.lastRestartMode === 'manual' ? '手动' : '定时') + '）' : ''}</span>
    <span>下次预计：<b>${s.enabled ? (r.nextAt ? esc(fmtTime(r.nextAt)) : '面板跑满 1 分钟后开始计时') : '已关闭'}</b></span>
    <span>累计重启：<b>${esc(r.count || 0)}</b> 次</span>
    ${r.lastSkip ? `<span>上次跳过：<b>${esc(r.lastSkip)}</b>${r.lastSkipAt ? '（' + esc(fmtTime(r.lastSkipAt)) + '）' : ''}</span>` : ''}
  </div>`;
}


function tokenFormHtml(ts) {
  return `
        <div class="grid g2" style="gap:10px;margin-top:8px">
          <label class="field"><span>地址</span><input id="tsHost" value="${esc(ts.host || '127.0.0.1')}" /></label>
          <label class="field"><span>REST 端口</span><input id="tsPort" value="${esc(ts.restPort || 7878)}" /></label>
          <label class="field"><span>管理员账号</span><input id="tkUser" placeholder="例如 superadmin 或你起的服主名" /></label>
          <label class="field"><span>密码</span><input id="tkPass" type="password" placeholder="管理员账号的密码" /></label>
        </div>
        <label class="ab-on" style="display:flex;gap:8px;align-items:flex-start;margin-top:10px"><input type="checkbox" id="tkLongTerm" checked style="margin-top:3px" /> <span><b>长期令牌（推荐）</b><span class="mini muted">：连接成功后自动把令牌写进 tshock/config.json 的 ApplicationRestTokens，重启游戏后依然有效，面板不用重新连接。</span></span></label>
        <div class="btn-row">
          ${ts.hasToken ? '' : `<button class="btn primary" id="tkCreateOwner" ${ts.localDb ? '' : 'disabled title="当前实例不在本机"'}>一键创建服主账号并连接</button>`}
          <button class="btn ${ts.hasToken ? 'primary' : ''}" id="tsConnect">连接并保存</button>
          <button class="btn" id="tkMakeLong" ${ts.hasToken ? '' : 'disabled'}>把当前令牌设为长期</button>
          <button class="btn ghost" id="useDemo">切回演示模式</button>
        </div>
        <div id="tkResult"></div>
        <div class="note" id="tkHelp"><b>连不上 / 令牌失效了怎么办？</b><b>1</b> 确认游戏服务器已启动、REST 端口没改；<b>2</b> 填管理员账号密码，勾「长期令牌」，点「连接并保存」重新换一张；<b>3</b> 没有管理员账号就用上面「一键创建」，或进游戏 <code>/setup</code> 设一个；<b>4</b> 还不行检查地址/REST 端口是否和游戏配置一致。设为长期后重启游戏一般不用再做这一步。</div>`;
}

/* 游戏域名：优先用设置里配的 gameHost（默认取旧 publicHost）。
   没配时也不能拿面板子域名当游戏地址：panel./admin./console. 开头剥掉一层；
   本机回环返回空，调用方再决定显示什么。 */
function gameHost() {
  const cfg = (S.info && (S.info.gameHost || S.info.publicHost)) || '';
  if (cfg) return cfg;
  const h = String(location.hostname || '').toLowerCase();
  if (!h || h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]') return '';
  const m = h.match(/^(panel|admin|console)\.(.+)$/);
  return m ? m[2] : h;
}


/* 设置页混合布局（参考 GitHub Settings 左侧目录+右侧内容、1Panel 分组导航）：
 * 桌面端目录+内容双栏，手机端目录列表点进子页面（#/settings/<子页>，返回键退回列表）；
 * 轻设置（游戏地址/插件入口/关于）留在总览，重的进子页面，面板安全单独危险区。 */
const SETTINGS_SUBS = [
  { group: '服务器', items: [
    { id: 'connect', card: 'connectCard', title: '接入当前服务器', desc: '改目录、开 REST、换令牌' },
    { id: 'remote', card: 'remoteMachinesCard', title: '远程机器', desc: '世界在别的机器上时填 SSH 远程启停' },
    { id: 'firewall', card: 'autoFirewallCard', title: '自动放行端口', desc: '开服时自动在本机防火墙放行' },
    { id: 'restart', card: 'arCard', title: '定时自动重启', desc: '每台错峰重启，有人在线顺延' },
  ] },
  { group: '面板', items: [
    { id: 'paths', card: 'pathsCard', title: '服务器根目录与存档位置', desc: '根目录、世界与人物存档位置' },
    { id: 'ai', card: 'aiCard', title: 'AI 助手', desc: '填接口地址和模型就能用' },
  ] },
  { group: '安全', items: [
    { id: 'security', card: 'securityCard', title: '面板安全', desc: '面板密码与监听范围，改错可能进不来', danger: true },
  ] },
];
function settingsSubId() {
  const m = (location.hash || '').match(/^#\/settings\/([a-z]+)/);
  return m ? m[1] : '';
}
function applySettingsLayout(view, info) {
  const sub = settingsSubId();
  const flat = SETTINGS_SUBS.flatMap((g) => g.items);
  const cur = flat.find((x) => x.id === sub) || null;
  const ts = info.tshock || {};
  const statusOf = (id) => {
    if (id === 'connect') return ts.hasToken ? '已连接' : '还没连接';
    if (id === 'remote') return ((info.servers || []).length || 0) + ' 个世界';
    if (id === 'firewall') return info.autoFirewallMode === 'all' ? '放行全部游戏端口' : info.autoFirewallMode === 'selected' ? '只放行选中的端口' : '不自动放行';
    if (id === 'security') return info.passwordEnabled === false ? '没设密码' : '已设密码';
    return '';
  };
  const nav = document.createElement('nav');
  nav.className = 'set-nav';
  nav.setAttribute('aria-label', '设置目录');
  nav.innerHTML =
    `<a class="set-nav-item${cur ? '' : ' active'}" href="#/settings"><span class="set-nav-main"><b>总览</b><span class="mini muted">游戏地址和常用入口</span></span><span class="set-chev">›</span></a>` +
    SETTINGS_SUBS.map((g) =>
      `<div class="set-nav-group">${esc(g.group)}</div>` +
      g.items.map((x) =>
        `<a class="set-nav-item${cur && cur.id === x.id ? ' active' : ''}${x.danger ? ' danger' : ''}" href="#/settings/${x.id}"><span class="set-nav-main"><b>${esc(x.title)}</b><span class="mini muted">${esc(x.desc)}</span>${statusOf(x.id) ? `<span class="mini set-status">${esc(statusOf(x.id))}</span>` : ''}</span><span class="set-chev">›</span></a>`
      ).join('')
    ).join('');
  const main = document.createElement('div');
  main.className = 'set-main';
  const back = document.createElement('div');
  back.className = 'set-back';
  back.innerHTML = `<a class="btn small ghost" href="#/settings">‹ 返回设置</a><b>${esc(cur ? cur.title : '')}</b>`;
  main.appendChild(back);
  const grid = view.querySelector('#pathsSecurityGrid');
  [...view.children].forEach((el) => main.appendChild(el));
  const layout = document.createElement('div');
  layout.className = 'set-layout' + (cur ? ' in-sub' : '');
  layout.appendChild(nav);
  layout.appendChild(main);
  view.appendChild(layout);
  // 显隐：总览显示轻设置，子页面只显示对应卡
  const overviewIds = ['detectBox', 'gameHostCard', 'pluginsLinkCard', 'aboutCard'];
  [...main.children].forEach((el) => {
    if (el === back) { el.hidden = !cur; return; }
    if (el === grid) {
      const showPaths = cur && cur.id === 'paths';
      const showSec = cur && cur.id === 'security';
      el.hidden = !(showPaths || showSec);
      const pc = el.querySelector('#pathsCard');
      const sc = el.querySelector('#securityCard');
      if (pc) pc.hidden = !showPaths;
      if (sc) sc.hidden = !showSec;
      el.style.gridTemplateColumns = 'minmax(0,1fr)';
      return;
    }
    if (!cur) { el.hidden = !overviewIds.includes(el.id); return; }
    el.hidden = el.id !== cur.card;
  });
  if (cur) {
    const card = main.querySelector('#' + cur.card);
    if (card) card.classList.remove('is-collapsed');
    const t = $('#pageTitle'); if (t) t.textContent = cur.title;
    const ps = $('#pageSub'); if (ps) ps.textContent = cur.desc;
  }
  window.scrollTo(0, 0);
}

async function renderSettings(view) {
  const info = S.info || {};
  const ts = info.tshock || {};
  const paths = info.paths || {};
  // 自动放行端口三档：登录后 info 带 mode/名单/候选；参观时不带，候选退回实例列表拼
  const afwMode = ['none', 'selected', 'all'].includes(info.autoFirewallMode) ? info.autoFirewallMode : 'none';
  const afwSelected = new Set((Array.isArray(info.autoFirewallPorts) ? info.autoFirewallPorts : []).map(Number));
  let afwCandidates = Array.isArray(info.autoFirewallCandidates) ? info.autoFirewallCandidates.slice() : [];
  if (!afwCandidates.length) {
    const byPort = new Map();
    for (const sv of info.servers || []) {
      const port = Number(sv.port || 0);
      if (!port) continue;
      const names = byPort.get(port) || [];
      if (sv.name && !names.includes(sv.name)) names.push(sv.name);
      byPort.set(port, names);
    }
    afwCandidates = [...byPort.entries()].sort((a, b) => a[0] - b[0]).map(([port, names]) => ({ port, names }));
  }
  for (const port of afwSelected) {
    if (!afwCandidates.some((c) => Number(c.port) === port)) afwCandidates.push({ port, names: ['自定义端口'] });
  }
  afwCandidates.sort((a, b) => Number(a.port) - Number(b.port));
  const afwRows = afwCandidates.map((c) => `
        <label style="display:flex;gap:8px;align-items:center;padding:6px 0;flex-wrap:wrap;min-width:0">
          <input type="checkbox" class="afw-port" value="${esc(String(c.port))}" ${afwSelected.has(Number(c.port)) ? 'checked' : ''} />
          <b>${esc(String(c.port))}</b>
          <span class="mini muted" style="overflow-wrap:anywhere">${esc((c.names || []).join('、'))}</span>
        </label>`).join('');

  view.innerHTML = `
  <div id="detectBox"></div>
  <div class="card" id="connectCard">
    <h3><span class="dot"></span>接入当前服务器 <span class="sub">改目录 / 开 REST / 换令牌（新建实例去「总控制台」）</span></h3>
    <div class="steps">
      <div class="step">
        <b>1 · 找到服务器目录</b>
        <div class="search-row" style="margin:8px 0 0">
          <input id="tsDir" value="${esc(ts.dir || '')}" placeholder="D:\\Games\\TShock" />
          <button class="btn primary" id="tsBrowse"><span class="btn-ic">${icon('folderOpen')}</span>选择文件夹</button>
          <button class="btn" id="tsDetect">检测</button>
        </div>
        <div id="tsDirResult" class="mini muted" style="margin-top:8px">点「选择文件夹」在目录列表里选，选完会自动检测；也可以手动粘路径。</div>
      </div>
      <div class="step">
        <b>2 · 打开 REST 接口</b>
        <p class="mini muted" style="margin:6px 0 8px">面板是靠 TShock 自带的 REST 接口干活的，默认是关的。这一步会改 <code>tshock/config.json</code>（改前自动备份），改完要重启服务器。</p>
        <button class="btn" id="tsEnable">一键开启 REST（7878）</button>
      </div>
      <div class="step">
        <b>3 · 连接服务器</b>
        <p class="mini muted" style="margin:6px 0 8px">连接状态：${ts.longTerm ? '<span class="tag green">已连接 · 长期令牌，重启游戏也不用重连</span>' : ts.hasToken ? '<span class="tag gold">已连接 · 令牌未确认长期</span>' : '<span class="tag">还没连接</span>'}</p>
        ${ts.hasToken ? `
        <details>
          <summary class="mini" style="cursor:pointer">重新连接 / 换令牌（平时不用点）</summary>
          <div style="margin-top:10px">${tokenFormHtml(ts)}</div>
        </details>` : `
        <div class="note"><b>第一次用？</b>面板靠令牌管理服务器，令牌要用游戏里的管理员账号换。没有管理员账号二选一：
          <br/><b>方法一（推荐）</b>：下面填一个账号名和密码，点「一键创建服主账号并连接」，面板直接在游戏账号库里建好并连上，不用进游戏。${ts.localDb ? '' : '<span class="tag gold">当前实例不在本机，此方法不可用</span>'}
          <br/><b>方法二</b>：进游戏，在聊天框输入 <code>/setup</code> 按提示设管理员账号密码（或在服务器控制台执行 <code>user add 账号 密码 superadmin</code>），再回来填下面点「连接并保存」。
        </div>
        ${tokenFormHtml(ts)}`}
      </div>
    </div>
  </div>

  <div class="card" style="margin-top:16px" id="gameHostCard">
    <h3><span class="dot"></span>游戏地址 <span class="sub">玩家在游戏里填的域名 / 公网 IP，和面板地址分开</span></h3>
    <label class="field"><span>游戏域名 <span class="mini muted">（不要带 http:// 和端口；面板挂 panel. 子域名时，这里填主域名）</span></span>
      <input id="gameHostInput" value="${esc(info.gameHost || info.publicHost || '')}" placeholder="例如 example.com 或公网 IP" autocomplete="off" />
    </label>
    <div class="btn-row">
      <button class="btn primary" id="saveGameHost">保存游戏域名</button>
      <span class="mini muted" id="gameHostPreview">${(info.gameHost || info.publicHost) ? '当前游戏地址：' + esc(info.gameHost || info.publicHost) + ':' + esc(String(ts.serverPort || 7777)) : '还没配：自动推导（面板子域名会剥掉 panel. 前缀），建议填上免得给错地址'}</span>
    </div>
    <div class="note">总控制台、联机卡片、体检条里给玩家复制的地址都用这个域名，不会再跟着面板的 panel. 子域名走。留空保存 = 清除，回到自动推导。</div>
  </div>

  <div class="card" style="margin-top:16px" id="autoFirewallCard">
    <h3><span class="dot"></span>自动放行端口 <span class="sub">开服时自动在本机防火墙放行，先选好再保存</span></h3>
    <div class="note">开服时自动在本机防火墙放行选中的端口，没选的不放行；云服务器还要在云控制台开安全组/云防火墙。</div>
    ${info.needsLogin ? '<div class="note">登录后显示当前选择，参观模式只能看不能改。</div>' : ''}
    <label style="display:flex;gap:8px;align-items:center;padding:6px 0;flex-wrap:wrap">
      <input type="radio" name="afwMode" value="none" ${afwMode === 'none' ? 'checked' : ''} /> <b>不自动放行</b>
      <span class="mini muted">不自动放行，朋友连不上时自己去防火墙/云控制台放行。</span>
    </label>
    <label style="display:flex;gap:8px;align-items:center;padding:6px 0;flex-wrap:wrap">
      <input type="radio" name="afwMode" value="selected" ${afwMode === 'selected' ? 'checked' : ''} /> <b>只放行选中的端口</b>
    </label>
    <div id="afwSelectedBox" ${afwMode === 'selected' ? '' : 'hidden'} style="margin:4px 0 8px 24px">
      <div class="mini muted">候选端口来自各实例的游戏端口，也可以自己加。</div>
      <div id="afwList" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:0 16px">${afwRows}</div>
      <div class="search-row" style="margin-top:8px">
        <input id="afwCustom" type="number" min="1" max="65535" placeholder="例如 7777" autocomplete="off" />
        <button class="btn" id="afwAdd">添加</button>
      </div>
    </div>
    <label style="display:flex;gap:8px;align-items:center;padding:6px 0;flex-wrap:wrap">
      <input type="radio" name="afwMode" value="all" ${afwMode === 'all' ? 'checked' : ''} /> <b>放行全部游戏端口</b>
      <span class="mini muted">全部游戏端口都会自动放行，云服务器还要在云控制台开安全组/云防火墙。</span>
    </label>
    <div class="btn-row" style="margin-top:8px">
      <button class="btn primary" id="afwSave">保存自动放行设置</button>
    </div>
  </div>

  <div class="card" style="margin-top:16px" id="remoteMachinesCard" data-c-col-ready="1">
    <h3 style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0"><span class="dot"></span><span style="flex:1 1 auto;min-width:0;overflow-wrap:anywhere">远程机器 <span class="sub">世界在别的机器上时，填它的 SSH，面板就能远程启停和自动重启</span></span><button class="btn small ghost" id="rmCardToggle" type="button" aria-expanded="true">收起</button></h3>
    <div id="rmCardBody">
    <div class="note">流程：加一台机器 → 生成密钥对，把公钥加到目标机 <code>~/.ssh/authorized_keys</code>（或粘贴已有私钥）→ 填启动/停止/状态命令 → 把实例绑到这台机器 → 点测试连接。命令里可用 <code>{service}</code>（实例的服务名）、<code>{world}</code>（世界标识）占位。私钥只存在面板数据目录的单独文件里（权限 600），不会显示出来。</div>
    <div class="note" style="border-color:var(--gold,#c9a227)">警告：这里存的私钥默认等于目标机的完整登录权限。建议给面板在目标机建专用低权限用户，并用受限 authorized_keys 只放行启停/状态命令。</div>
    <div id="rmList"><div class="mini muted">读取中…</div></div>
    <div class="btn-row" style="margin-top:10px">
      <button class="btn" id="rmAdd" type="button">+ 添加远程机器</button>
    </div>
    <div id="rmBindBox" style="margin-top:14px"></div>
    </div>
  </div>

  <div class="card" id="aiCard" style="margin-top:16px">
    <h3><span class="dot"></span>AI 助手 <span class="sub">支持 OpenAI 兼容 / Responses / Claude / Gemini · 填地址和模型名就能用</span></h3>
    <div id="aiState" class="mini muted">读取中…</div>
    <label class="field" style="margin-top:12px"><span>接口协议 <span class="mini muted">（按你用的服务选；OpenAI 兼容的服务都用第一项）</span></span>
      <select id="aiProtocol">
        <option value="openai">OpenAI 兼容（Chat Completions）— DeepSeek / 通义 / Kimi / 智谱 / 豆包方舟 / Ollama 等</option>
        <option value="responses">OpenAI Responses（新接口 /responses）— OpenAI GPT-5 等</option>
        <option value="anthropic">Anthropic Messages（/v1/messages）— Claude 官方 API</option>
        <option value="gemini">Google Gemini（原生 generateContent）</option>
      </select>
    </label>
    <div class="note">三步：<b>1</b> 填 baseURL 和 API Key（在一起填，不用先保存）→ <b>2</b> 自动拉取模型，选一个 → <b>3</b> 点「保存」启用。示例：OpenAI 兼容 <code>https://api.deepseek.com/v1</code>；Responses <code>https://api.openai.com/v1</code>；Claude <code>https://api.anthropic.com</code>（或 …/v1）；Gemini <code>https://generativelanguage.googleapis.com/v1beta</code>。</div>
    <div class="grid g2" style="gap:10px;margin-top:12px">
      <label class="field"><span>1 · baseURL</span><input id="aiBase" placeholder="https://api.deepseek.com/v1" autocomplete="off" /></label>
      <label class="field"><span>1 · API Key <span class="mini muted">（本机模型不用填；留空=用已存的）</span></span><input id="aiKey" type="password" placeholder="sk-..." autocomplete="off" /></label>
    </div>
    <div class="field"><span>2 · 选择模型 <span class="mini muted">（填好上面两个会自动拉取，也可以点按钮手动拉）</span></span>
      <div class="pick-row">
        <select id="aiModelSelect"><option value="">先填 baseURL 和 API Key</option></select>
        <button class="btn small" id="aiModels">拉取模型</button>
      </div>
      <div id="aiModelState" class="mini muted" style="margin-top:6px"></div>
    </div>
    <label class="field"><span>模型名 <span class="mini muted">（选中会自动填到这里，也可以手填新的）</span></span><input id="aiModel" list="aiModelOptions" placeholder="拉取后选择，或直接手填" /></label>
    <datalist id="aiModelOptions"></datalist>
    <label class="field"><span>AI 能碰的范围 <span class="mini muted">（限制它只看见服务器，不翻你电脑其他东西）</span></span>
      <select id="aiScope">
        <option value="server">只碰服务器和面板目录（推荐）</option>
        <option value="machine">整台电脑（权限最大，慎用）</option>
      </select>
    </label>
    <div class="btn-row">
      <button class="btn primary" id="aiSave">3 · 保存并启用</button>
      <button class="btn" id="aiToggle">开关</button>
      <button class="btn ghost" id="aiTest">测试连通</button>
    </div>

    <div class="ep-wrap">
      <div class="ep-head">
        <b>其他 API</b>
        <span class="mini muted" id="epSummary">读取中…</span>
      </div>
      <div id="epList"><div class="info">读取中…</div></div>
      <div id="scanBar" hidden></div>
      <details class="ep-add" id="epAddBox">
        <summary class="btn primary" style="display:inline-block;cursor:pointer" id="epAddSummary">添加其他 API</summary>
        <div class="ep-form" style="margin-top:12px">
          <label class="field"><span>名字</span><input id="epName" placeholder="例如：聚合网关" /></label>
          <label class="field"><span>接口协议</span>
            <select id="epProtocol">
              <option value="openai">OpenAI 兼容（Chat Completions）</option>
              <option value="responses">OpenAI Responses（新接口）</option>
              <option value="anthropic">Anthropic Messages（Claude）</option>
              <option value="gemini">Google Gemini（原生）</option>
            </select>
          </label>
          <div class="grid g2" style="gap:10px">
            <label class="field"><span>1 · baseURL</span><input id="epBase" class="mono" placeholder="https://api.deepseek.com/v1" autocomplete="off" /></label>
            <label class="field"><span>1 · API Key <span class="mini muted">（本机模型不用填）</span></span><input id="epKey" type="password" placeholder="sk-..." autocomplete="off" /></label>
          </div>
          <div class="field"><span>2 · 选择模型 <span class="mini muted">（填好上面两个会自动拉取）</span></span>
            <div class="pick-row">
              <select id="epModelSelect"><option value="">先填 baseURL 和 API Key</option></select>
              <button class="btn small" id="epModels" type="button">拉取模型</button>
            </div>
            <div id="epModelState" class="mini muted" style="margin-top:6px"></div>
          </div>
          <label class="field"><span>模型名 <span class="mini muted">（选中会自动填，也可以手填）</span></span><input id="epModel" class="mono" list="epModelList" placeholder="拉取后选择，或直接手填" /></label>
          <datalist id="epModelList"></datalist>
          <div class="btn-row">
            <button class="btn primary" id="epSave">3 · 保存</button>
            <button class="btn ghost" id="epCancel" hidden>取消编辑</button>
          </div>
        </div>
      </details>
      <div class="auto-row" style="margin-top:10px">
        <label class="auto-on"><input type="checkbox" id="autoBestOn" /> <b>自动选优</b></label>
        <select id="autoBestEvery" class="auto-every">
          <option value="30">每 30 分钟</option>
          <option value="60">每 1 小时</option>
          <option value="180">每 3 小时</option>
          <option value="360">每 6 小时</option>
          <option value="720">每 12 小时</option>
          <option value="1440">每天</option>
        </select>
        <button class="btn small ghost" id="autoBestNow">立即测一轮</button>
        <span class="mini muted" id="autoBestInfo">读取中…</span>
      </div>
    </div>
    <div class="note">OpenAI 兼容：DeepSeek <code>https://api.deepseek.com/v1</code> + <code>deepseek-chat</code>；OpenAI <code>https://api.openai.com/v1</code> + <code>gpt-4o-mini</code>；通义 <code>https://dashscope.aliyuncs.com/compatible-mode/v1</code> + <code>qwen-plus</code>；本机 Ollama <code>http://127.0.0.1:11434/v1</code> + <code>qwen2.5:7b</code>（不要 Key）。Claude 原生：协议选 Anthropic Messages、<code>https://api.anthropic.com</code> + <code>claude-sonnet-4-5</code>；Gemini 原生：协议选 Google Gemini、<code>https://generativelanguage.googleapis.com/v1beta</code> + <code>gemini-2.5-flash</code>。</div>
    <div class="note danger">Key 只存在本机 <code>config.json</code> 里，不会往外发。面板要是开到公网，就别在这台机器上配 Key。</div>

  </div>

  <div class="card" style="margin-top:16px" id="arCard">
    <h3><span class="dot"></span>定时自动重启 <span class="sub" id="arSub">读取中…</span></h3>
    <div id="arBody"><div class="loading">读取中…</div></div>
    <div class="note">连跑太久的 TShock 会慢慢变笨：CPU 顶满、新玩家握手超时进不来。到点自动存档退出再拉起来，等于给它续一口气。开着「只空服重启」就不会把人踢下线，有人在线就往后顺延。</div>
  </div>

  <div class="card" style="margin-top:16px" id="pluginsLinkCard">
    <h3><span class="dot"></span>插件 <span class="sub">已经单独成页</span></h3>
    <div class="note">插件分两套：<a href="#/plugins">面板插件</a> 是给面板自己加功能（面板插件页）；<a href="#/store">TShock 插件</a> 管服务端 .dll。</div>
  </div>

  <div class="grid g2" style="margin-top:16px" id="pathsSecurityGrid">
    <div class="card" id="pathsCard">
      <h3><span class="dot"></span>服务器根目录与存档位置</h3>
      <label class="field"><span>服务器根目录（选版本 / 建实例 / 扫描都只能在这个文件夹里面）</span>
        <div class="pick-row"><input id="pRoot" value="${esc(info.rootDir || '')}" placeholder="例如 /opt/terraria-backends" /><button class="btn small" data-pick="pRoot" data-pick-root="1">选择</button></div>
      </label>
      <label class="field"><span>世界存档目录（.wld，留空 = 默认 ${esc((info.defaultPaths || {}).worlds || '根目录/Worlds')}）</span>
        <div class="pick-row"><input id="pWorlds" value="${esc(paths.worlds || '')}" placeholder="留空用默认位置" /><button class="btn small" data-pick="pWorlds">选择</button></div>
      </label>
      <label class="field"><span>人物存档目录（.plr，留空 = 默认 ${esc((info.defaultPaths || {}).players || '根目录/Players')}）</span>
        <div class="pick-row"><input id="pPlayers" value="${esc(paths.players || '')}" placeholder="留空用默认位置" /><button class="btn small" data-pick="pPlayers">选择</button></div>
      </label>
      <label class="field"><span>插件目录（ServerPlugins）</span>
        <div class="pick-row"><input id="pPlugins" value="${esc(paths.plugins || '')}" placeholder="...\\TShock-6.2.1...\\ServerPlugins" /><button class="btn small" data-pick="pPlugins">选择</button></div>
      </label>
      <button class="btn primary" id="savePaths">保存目录</button>
      <div class="note">根目录改完保存即生效（校验存在且可写）；世界 / 人物位置只能选根目录里面的文件夹，留空恢复默认。换根目录时旧存档位置不在新根里面会自动回到默认位置。</div>
    </div>

    <div class="card danger-zone" id="securityCard">
      <h3><span class="dot"></span>面板安全</h3>
      <label class="ab-on" style="margin-bottom:10px"><input type="checkbox" id="pwdOn" ${info.passwordEnabled === false ? '' : 'checked'} /> 打开面板要输密码</label>
      <div class="note" id="pwdNote"></div>
      <div id="pwdBody">
        <label class="field"><span>新的面板密码</span><input id="newPass" type="password" placeholder="至少 4 位" autocomplete="new-password" /></label>
        <button class="btn" id="savePass">修改密码</button>
      </div>
      <div class="note danger">面板默认对整个局域网开着（0.0.0.0），手机和另一台电脑能直接管这台服，所以密码要够强。只在自己这台机器用，就把下面「监听范围」改回「只有本机」。</div>
      <div class="note">没输密码的人也可以点登录页的「参观模式」进来：各个页面都能看，但启动/停止、改配置、删存档、发命令一律被拒，登录后才恢复。</div>
      <label class="field" style="margin-top:12px"><span>监听范围 <span class="mini muted">（改完要重启面板；游戏服务器不受影响）</span></span>
        <select id="panelBind">
          <option value="lan" ${info.lanOpen ? 'selected' : ''}>整个局域网（手机 / 另一台电脑能远程开面板）</option>
          <option value="local" ${info.lanOpen ? '' : 'selected'}>只有本机（最安全，远程打不开）</option>
        </select>
      </label>
      <button class="btn" id="saveBind">保存监听范围</button>
      <div class="mini muted" id="bindNow">当前：${info.lanOpen ? '对整个局域网开放（' + esc(info.panelHost || '0.0.0.0') + '）' : '只有本机 127.0.0.1'}</div>
    </div>
  </div>

  <div class="card" style="margin-top:16px" id="aboutCard">
    <h3><span class="dot"></span>关于</h3>
    <div class="kv">
      <dt>版本</dt><dd>v${esc(info.version || '1.0.0')}</dd>
      <dt>运行模式</dt><dd>${S.state && S.state.mode === 'demo' ? '演示模式（假数据）' : '真实服务器'}</dd>
      <dt>接口白名单</dt><dd class="mini muted">只放行 TShock 官方端点，面板不会变成任意内网代理</dd>
      <dt>审计日志</dt><dd class="mono mini">data/audit.log</dd>
    </div>
  </div>`;

  view.addEventListener('click', async (e) => {
    const dact = e.target.closest('[data-dact]');
    if (dact) return onDetectAction(dact.dataset.dact);
    const pick = e.target.closest('[data-pick]');
    if (pick) {
      e.preventDefault();
      const input = $('#' + pick.dataset.pick);
      const old = pick.textContent;
      pick.disabled = true;
      pick.textContent = '选…';
      const r = await pickFolderSmart((input && input.value) || '', pick.dataset.pickRoot ? { scope: 'root' } : undefined);
      pick.disabled = false;
      pick.textContent = old;
      if (!r || !r.ok) return toast('选择失败', (r && r.error) || '', 'err');
      if (!r.path) return;
      if (input) input.value = r.path;
      toast('已选中', '记得点下面「保存目录」才会生效');
      return;
    }
    const browse = e.target.closest('#tsBrowse');
    if (browse) {
      const old = browse.innerHTML;
      browse.disabled = true;
      browse.innerHTML = '选择中…';
      const box = $('#tsDirResult');
      if (box) box.innerHTML = '<span style="color:#c9a227">正在打开文件夹列表…</span>';
      const r = await pickFolderSmart(($('#tsDir') || {}).value || '');
      browse.disabled = false;
      browse.innerHTML = old;
      if (!r || !r.ok) {
        if (box) box.innerHTML = `<span style="color:#d9534f">${esc((r && r.error) || '读取目录失败')}</span>`;
        return toast('选择失败', (r && r.error) || '', 'err');
      }
      if (!r.path) {
        if (box) box.textContent = '取消了，目录没变。也可以手动粘路径再点检测。';
        return;
      }
      $('#tsDir').value = r.path;
      if (box) box.textContent = '已选中：' + r.path + '，正在检测…';
      toast('已选中', r.path);
      const det = $('#tsDetect');
      if (det) setTimeout(() => det.click(), 120);
      return;
    }
    if (e.target.id === 'tsDetect') {
      const dir = $('#tsDir').value.trim();
      const box = $('#tsDirResult');
      if (!dir) return toast('缺目录', '填 TShock.Server.exe 所在目录', 'err');
      box.textContent = '检测中…';
      const r = await api('/api/tshock/detect?dir=' + encodeURIComponent(dir));
      if (!r.ok) {
        box.innerHTML = `<span style="color:#ff9b9b">${esc(r.error)}</span>`;
        return;
      }
      box.innerHTML = `
        <div>配置文件：<span class="mono">${esc(r.configPath)}</span></div>
        <div>REST：
          ${r.restEnabled ? `<span class="tag green">已开启 :${esc(r.restPort)}</span>` : '<span class="tag gold">未开启</span>'}
          <span class="tag">游戏端口 ${esc(r.serverPort)}</span>
        </div>
        <div>Worlds：${r.worldsExists ? '有' : '空/没有'} · ServerPlugins：${r.pluginsExists ? r.pluginsCount + ' 个 dll' : '空/没有'}</div>`;
      if (r.restEnabled) $('#tsPort').value = r.restPort;
      return;
    }
    if (e.target.id === 'tsEnable') {
      const dir = $('#tsDir').value.trim();
      if (!dir) return toast('缺目录', '先填目录并点检测', 'err');
      const ok = await confirmDialog({
        title: '改写 tshock/config.json',
        body: `<p>把 <code>RestApiEnabled</code> 改成 <code>true</code>、<code>RestApiPort</code> 设为 <code>${esc($('#tsPort').value || 7878)}</code>。</p>
        <p class="mini muted">改前会自动复制一份 <code>config.json.bak-时间戳</code>。改完必须重启 TShock 服务器才生效。</p>`,
        okText: '改写'
      });
      if (!ok) return;
      const r = await api('/api/tshock/enable-rest', { body: { dir, port: Number($('#tsPort').value) || 7878 } });
      if (!r.ok) return toast('改写失败', r.error, 'err');
      toast('已改好', r.note);
      $('#tsDirResult').innerHTML = `<span class="tag green">REST 已写入 ${esc(r.port)}</span> · 备份：<span class="mono mini">${esc(r.backup.split('\\').pop())}</span>`;
      return;
    }
    if (e.target.id === 'tkCreateOwner') {
      const username = $('#tkUser').value.trim();
      const password = $('#tkPass').value;
      if (!username || !password) return toast('信息不全', '先填要创建的服主账号名和密码', 'err');
      const btn = e.target;
      btn.disabled = true;
      btn.textContent = '创建中…';
      let r = await api('/api/tshock/create-owner', { body: { username, password, dir: ($('#tsDir') || {}).value ? $('#tsDir').value.trim() : '' } });
      if (!r.ok && r.code === 'exists') {
        const okReset = await confirmDialog({ title: '账号已存在', body: `<p>${esc(r.error)}</p><p class="mini muted">重置会把这个账号的密码改成你刚填的，并提升为管理员。游戏里用旧密码登录的人会受影响。</p>`, okText: '重置密码并连接' });
        if (okReset) r = await api('/api/tshock/create-owner', { body: { username, password, reset: true, dir: ($('#tsDir') || {}).value ? $('#tsDir').value.trim() : '' } });
      }
      btn.disabled = false;
      btn.textContent = '一键创建服主账号并连接';
      if (!r.ok) return toast('没创建成', r.error || '', 'err');
      toast('服主账号已' + (r.action === 'reset' ? '重置' : '创建'), '正在用它连接服务器…');
      const c = $('#tsConnect');
      if (c) c.click();
      return;
    }
    if (e.target.id === 'tsConnect') {
      const username = $('#tkUser').value.trim();
      const password = $('#tkPass').value;
      if (!username || !password) return toast('信息不全', '账号密码都要填', 'err');
      const btn = e.target;
      btn.disabled = true;
      btn.textContent = '连接中…';
      const r = await api('/api/tshock/connect', {
        body: {
          host: $('#tsHost').value.trim() || '127.0.0.1',
          port: Number($('#tsPort').value) || 7878,
          username,
          password,
          longTerm: !!($('#tkLongTerm') && $('#tkLongTerm').checked),
          dir: ($('#tsDir') || {}).value ? $('#tsDir').value.trim() : ''
        }
      });
      btn.disabled = false;
      btn.textContent = '连接并保存';
      if (!r.ok) {
        const help = $('#tkHelp');
        if (help) { help.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
        return toast('连接失败', (r.error || '') + '。按下面「令牌失效了怎么办」检查：游戏是否启动、地址和 REST 端口是否正确。', 'err');
      }
      $('#tkPass').value = '';
      const lt = r.longTerm;
      if (lt && lt.ok) toast('连上了', (r.status || '已保存令牌') + (lt.already ? '；已是长期令牌' : '；已写入长期令牌，重启游戏不用重连'));
      else if (lt && !lt.ok) {
        toast('连上了', '令牌已保存，但长期令牌没自动写成，看下面片段手动粘贴', 'err');
        const box = $('#tkResult');
        if (box) box.innerHTML = `<div class="note"><b>自动写入失败：</b>${esc(lt.error || '')}<br/>把下面这段合并进游戏的 <code>tshock/config.json</code>（和 RestApiEnabled 同一层），保存后重启游戏生效：<textarea id="tkSnippet" readonly rows="8" style="width:100%;margin-top:8px">${esc(lt.snippet || '')}</textarea><div class="btn-row"><button class="btn small" id="tkCopySnippet">一键复制配置片段</button></div></div>`;
        await refreshInfo(); await loadState();
        return;
      } else toast('连上了', r.status || '已保存令牌');
      await refreshInfo();
      await loadState();
      render();
      return;
    }
    if (e.target.id === 'tkMakeLong') {
      const btn = e.target;
      btn.disabled = true;
      const r = await api('/api/tshock/long-term-token', { body: { dir: ($('#tsDir') || {}).value ? $('#tsDir').value.trim() : '', username: ($('#tkUser') || {}).value ? $('#tkUser').value.trim() : '' } });
      btn.disabled = false;
      if (!r.ok) return toast('没设成', r.error, 'err');
      const lt = r.longTerm || {};
      if (lt.ok) {
        toast('已设为长期令牌', lt.already ? '当前令牌本来就是长期令牌，重启游戏不用重连' : '已写入 ApplicationRestTokens，重启游戏后生效');
        await refreshInfo(); render();
      } else {
        const box = $('#tkResult');
        if (box) box.innerHTML = `<div class="note"><b>自动写入失败：</b>${esc(lt.error || '')}<br/>把下面这段合并进游戏的 <code>tshock/config.json</code>（和 RestApiEnabled 同一层），保存后重启游戏生效：<textarea id="tkSnippet" readonly rows="8" style="width:100%;margin-top:8px">${esc(lt.snippet || '')}</textarea><div class="btn-row"><button class="btn small" id="tkCopySnippet">一键复制配置片段</button></div></div>`;
        toast('自动写入失败', '已给出可复制的配置片段', 'err');
      }
      return;
    }
    if (e.target.id === 'tkCopySnippet') {
      const ta = $('#tkSnippet');
      if (!ta) return;
      ta.select();
      try { await navigator.clipboard.writeText(ta.value); toast('已复制', '粘进 tshock/config.json 后重启游戏'); }
      catch { document.execCommand && document.execCommand('copy'); toast('已选中', '按 Ctrl+C 复制'); }
      return;
    }
    if (e.target.id === 'useDemo') {
      const r = await api('/api/connect', { body: { mode: 'demo' } });
      r.ok ? toast('已切到演示模式', '现在看到的是假数据') : toast('失败', r.error, 'err');
      await refreshInfo();
      await loadState();
      render();
      return;
    }
    if (e.target.id === 'aiModels') {
      const btn = e.target;
      btn.disabled = true;
      btn.textContent = '拉取中…';
      const d = await aiFillModels(true);
      btn.disabled = false;
      btn.textContent = '拉取模型';
      if (!d) return toast('没拉到', '先填 baseURL 和 API Key 再拉取', 'err');
      const n = (d.live || []).length;
      if (d.error) toast(n ? `拉到 ${n} 个（部分）` : '没拉到', d.error, n ? '' : 'err');
      else toast('拉到 ' + n + ' 个模型', '在下拉里选一个，再点「保存并启用」');
      return;
    }
    if (e.target.id === 'epModels') {
      const btn = e.target; btn.disabled = true; btn.textContent = '拉取中…';
      const d = await epFillModels(true);
      btn.disabled = false; btn.textContent = '拉取模型';
      if (!d) return toast('没拉到', '先填 baseURL 和 API Key 再拉取', 'err');
      const n = (d.live || []).length;
      if (d.error) toast(n ? `拉到 ${n} 个（部分）` : '没拉到', d.error, n ? '' : 'err');
      else toast('拉到 ' + n + ' 个模型', '选一个再点保存');
      return;
    }
    if (e.target.id === 'epSave') {
      const id = S.epEdit || '';
      const body = {
        name: (($('#epName') || {}).value || '').trim(),
        baseUrl: (($('#epBase') || {}).value || '').trim(),
        protocol: (($('#epProtocol') || {}).value || 'openai'),
        apiKey: (($('#epKey') || {}).value || '').trim(),
        model: (($('#epModel') || {}).value || '').trim()
      };
      if (id) body.id = id;
      if (!body.baseUrl) return toast('缺地址', 'baseURL 必填，例如 http://127.0.0.1:8326/v1', 'err');
      const r = await api('/api/ai/endpoints', { body });
      if (!r.ok) return toast('没存上', r.error, 'err');
      const resetEpForm = () => {
        S.epEdit = '';
        ['epName', 'epBase', 'epKey', 'epModel'].forEach((k) => {
          const el = $('#' + k);
          if (el) el.value = '';
        });
        if ($('#epProtocol')) $('#epProtocol').value = 'openai';
        const cb = $('#epCancel');
        if (cb) cb.hidden = true;
        const sb = $('#epSave');
        if (sb) sb.textContent = '3 · 保存';
        const ki = $('#epKey');
        if (ki) ki.placeholder = 'API Key（本机模型留空）';
      };
      resetEpForm();
      toast(id ? '已更新' : '已添加', '点「切换」就能用这套'); const ab=$('#epAddBox'); if(ab) ab.open=false;;
      await loadEps();
      return;
    }
    if (e.target.id === 'epCancel') {
      S.epEdit = '';
      ['epName', 'epBase', 'epKey', 'epModel'].forEach((k) => {
        const el = $('#' + k);
        if (el) el.value = '';
      });
      if ($('#epProtocol')) $('#epProtocol').value = 'openai';
      e.target.hidden = true;
      const sb0 = $('#epSave');
      if (sb0) sb0.textContent = '3 · 保存';
      const ki0 = $('#epKey');
      if (ki0) ki0.placeholder = 'API Key（本机模型留空）';
      return;
    }
    const epAct = e.target.closest('[data-ep-act]');
    if (epAct) {
      const r = await api('/api/ai/endpoints/activate', { body: { id: epAct.dataset.epAct } });
      if (!r.ok) return toast('没切过去', r.error, 'err');
      toast('已切换', r.note);
      const base = $('#aiBase');
      const model = $('#aiModel');
      if (base && r.status) base.value = r.status.baseUrl || '';
      if (model && r.status) model.value = r.status.model || '';
      S.aiModels = null;
      await loadEps();
      await loadAI();
      return;
    }
    const epScan = e.target.closest('[data-ep-scan]');
    if (epScan) {
      S.scanApplied = false;
      const r = await api('/api/ai/probe-all/start', { body: { endpointId: epScan.dataset.epScan } });
      if (!r.ok) return toast('开不了扫描', r.error, 'err');
      toast('开始扫描', r.note);
      await scanPoll(true);
      return;
    }
    if (e.target.id === 'autoBestNow') {
      const btn = e.target;
      const old = btn.textContent;
      btn.disabled = true;
      btn.textContent = '测…';
      await saveAutoBest({ runNow: true });
      btn.disabled = false;
      btn.textContent = old;
      return;
    }
    if (e.target.id === 'scanApply') {
      S.scanApplied = true;
      await applyBest();
      return;
    }
    if (e.target.id === 'scanHide') {
      const b = $('#scanBar');
      if (b) b.hidden = true;
      return;
    }
    if (e.target.id === 'scanCancel') {
      await api('/api/ai/probe-all/cancel', { body: {} });
      toast('已取消', '已经测出来的结果还留着');
      await scanPoll(false);
      return;
    }
    const epProbe = e.target.closest('[data-ep-probe]');
    if (epProbe) {
      const btn = epProbe;
      const old = btn.textContent;
      btn.disabled = true;
      btn.textContent = '测…';
      const r = await api('/api/ai/endpoints/probe', { body: { id: btn.dataset.epProbe } });
      btn.disabled = false;
      btn.textContent = old;
      if (!r.ok) return toast('测不了', r.error, 'err');
      const d = r.data || {};
      toast(
        d.ok ? '通了' : '不通',
        d.ok ? `${d.modelCount} 个模型 · 回话 ${d.chatMs}ms` : d.error || '原因不明',
        d.ok ? '' : 'err'
      );
      await loadEps();
      return;
    }
    const epEdit = e.target.closest('[data-ep-edit]');
    if (epEdit) {
      const ep = ((S.eps || {}).endpoints || []).find((x) => x.id === epEdit.dataset.epEdit);
      if (!ep) return;
      S.epEdit = ep.id;
      if ($('#epName')) $('#epName').value = ep.name || '';
      if ($('#epBase')) $('#epBase').value = ep.baseUrl || '';
      if ($('#epProtocol')) $('#epProtocol').value = ep.protocol || 'openai';
      if ($('#epKey')) $('#epKey').value = '';
      if ($('#epModel')) $('#epModel').value = ep.model || '';
      if ($('#epKey'))
        $('#epKey').placeholder = ep.hasKey ? `已存 Key（尾号 ${ep.keyTail}），留空＝不改` : 'API Key（本机模型留空）';
      if ($('#epSave')) $('#epSave').textContent = '保存修改';
      if ($('#epCancel')) $('#epCancel').hidden = false;
      const ab=$('#epAddBox'); if(ab) ab.open=true;
      if ($('#epName')) $('#epName').focus();
      return;
    }
    const epDel = e.target.closest('[data-ep-del]');
    if (epDel) {
      const ok = await confirmDialog({
        title: '删掉这个 API？',
        body: '<p>只删面板里的记录，不动服务本身。</p>',
        okText: '删掉'
      });
      if (!ok) return;
      const r = await api('/api/ai/endpoints/delete', { body: { id: epDel.dataset.epDel } });
      if (!r.ok) return toast('没删掉', r.error, 'err');
      toast('已删除');
      await loadEps();
      return;
    }
    if (e.target.id === 'aiSave') {
      const baseUrl = $('#aiBase').value.trim();
      const model = $('#aiModel').value.trim();
      const apiKey = $('#aiKey').value.trim();
      if (!baseUrl) return toast('还差一点', '先填 baseURL，模型可以后选', 'err');
      if (!/^https?:\/\//i.test(baseUrl)) return toast('地址格式不对', 'baseURL 要以 http:// 或 https:// 开头', 'err');
      const protocol = ($('#aiProtocol') || {}).value || 'openai';
      const r = await api('/api/ai/config', { body: { protocol, baseUrl, model, apiKey, enabled: !!model, toolScope: ($('#aiScope') || {}).value || 'server' } });
      if (!r.ok) return toast('保存失败', r.error, 'err');
      $('#aiKey').value = '';
      if (model) toast('已保存并启用', 'AI 助手已开启，点「测试连通」验一下');
      else toast('已保存草稿', '地址和 Key 已存，选好模型再点保存就启用');
      loadAI();
      return;
    }
    if (e.target.id === 'aiToggle') {
      const cur = S.ai || {};
      const r = await api('/api/ai/config', { body: { enabled: !cur.enabled } });
      if (!r.ok) return toast('失败', r.error, 'err');
      toast(r.enabled ? '已开启' : '已关闭', r.enabled ? 'AI 功能现在可用' : 'AI 功能先停用');
      loadAI();
      return;
    }
    if (e.target.id === 'aiTest') {
      const btn = e.target;
      btn.disabled = true;
      btn.textContent = '正在问模型…';
      const r = await api('/api/ai/test', { body: { protocol: ($('#aiProtocol') || {}).value || 'openai', baseUrl: ($('#aiBase') || {}).value || '', model: ($('#aiModel') || {}).value || '', apiKey: ($('#aiKey') || {}).value || '' } });
      btn.disabled = false;
      btn.textContent = '测试连通';
      if (!r.ok) return toast('连不上', r.error, 'err');
      toast('通了', `模型回了「${r.reply}」，往返 ${r.ms}ms`);
      loadAI();
      return;
    }
    if (e.target.id === 'saveGameHost') {
      const val = (($('#gameHostInput') || {}).value || '').trim();
      const r = await api('/api/settings/game-host', { body: { gameHost: val } });
      if (!r.ok) return toast('没保存', r.error || '游戏域名格式不对', 'err');
      S.info = S.info || {};
      S.info.gameHost = r.gameHost || '';
      S.info.publicHost = r.publicHost || '';
      const pv = $('#gameHostPreview');
      if (pv) pv.textContent = r.gameHost ? '当前游戏地址：' + r.gameHost + ':' + ((S.info.tshock && S.info.tshock.serverPort) || 7777) : '已清除：自动推导（面板子域名会剥掉 panel. 前缀）';
      toast('已保存', r.gameHost ? '游戏地址改成 ' + r.gameHost : '已清除游戏域名，自动推导');
      return;
    }
    if (e.target.id === 'afwAdd') {
      const input = $('#afwCustom');
      const port = Number((input || {}).value);
      if (!Number.isInteger(port) || port < 1 || port > 65535) return toast('端口号不对', '端口号不对：填 1-65535 的整数', 'err');
      const exist = document.querySelector('.afw-port[value="' + port + '"]');
      if (exist) { exist.checked = true; }
      else {
        const label = document.createElement('label');
        label.style.cssText = 'display:flex;gap:8px;align-items:center;padding:6px 0;flex-wrap:wrap;min-width:0';
        label.innerHTML = '<input type="checkbox" class="afw-port" value="' + port + '" checked /> <b>' + port + '</b> <span class="mini muted">自定义端口</span>';
        const list = $('#afwList');
        if (list) list.appendChild(label);
      }
      if (input) input.value = '';
      return;
    }
    if (e.target.id === 'rmCardToggle') {
      const body = $('#rmCardBody');
      const collapsed = !(body && body.hidden);
      if (body) body.hidden = collapsed;
      e.target.textContent = collapsed ? '展开' : '收起';
      e.target.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      try { localStorage.setItem('plaza.rmCardCollapsed', collapsed ? '1' : '0'); } catch {}
      return;
    }
    const rmToggle = e.target.closest('.rm-toggle');
    if (rmToggle) {
      const box = rmToggle.closest('.rm-machine');
      const body = box && box.querySelector('.rm-body');
      const collapsed = !(body && body.hidden);
      if (body) body.hidden = collapsed;
      if (box) box.classList.toggle('rm-collapsed', collapsed);
      rmToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      const chev = rmToggle.querySelector('.rm-chev');
      if (chev) chev.textContent = collapsed ? '▸' : '▾';
      const last = rmToggle.lastElementChild;
      if (last) last.textContent = collapsed ? '展开' : '收起';
      try {
        const map = JSON.parse(localStorage.getItem('plaza.rmCollapsed') || '{}');
        if (collapsed) map[box.dataset.rm] = 1; else delete map[box.dataset.rm];
        localStorage.setItem('plaza.rmCollapsed', JSON.stringify(map));
      } catch {}
      return;
    }
    if (e.target.id === 'rmAdd') {
      const r = await api('/api/remote-machines', { body: { name: '远程机器', host: '', port: 22, user: 'root', startCmd: '', stopCmd: '', statusCmd: '', proxy: '' } });
      if (!r.ok) return toast('没加成', r.error || '', 'err');
      await loadRemoteMachines();
      return;
    }
    if (e.target.id === 'rmBindToggle') {
      const body = $('#rmBindBody');
      const collapsed = !(body && body.hidden);
      if (body) body.hidden = collapsed;
      e.target.textContent = collapsed ? '展开' : '收起';
      e.target.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      try { localStorage.setItem('plaza.rmBindCollapsed', collapsed ? '1' : '0'); } catch {}
      return;
    }
    const rmGroupToggle = e.target.closest('.rm-group-toggle');
    if (rmGroupToggle) {
      const group = rmGroupToggle.closest('.rm-bind-group');
      const body = group && group.querySelector('.rm-group-body');
      const collapsed = !(body && body.hidden);
      if (body) body.hidden = collapsed;
      if (group) group.classList.toggle('rm-group-collapsed', collapsed);
      rmGroupToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      const chev = rmGroupToggle.querySelector('.rm-group-chev');
      if (chev) chev.textContent = collapsed ? '▸' : '▾';
      const state = rmGroupToggle.querySelector('.rm-group-state');
      if (state) state.textContent = collapsed ? '展开' : '收起';
      try {
        const map = JSON.parse(localStorage.getItem('plaza.rmBindGroupCollapsed') || '{}');
        map[(group && group.dataset.group) || '__local__'] = collapsed ? 1 : 0;
        localStorage.setItem('plaza.rmBindGroupCollapsed', JSON.stringify(map));
      } catch {}
      return;
    }
    const rmChipRemove = e.target.closest('.rm-chip-remove');
    if (rmChipRemove) {
      syncRmBindFromDom();
      const st = rmBindState[rmChipRemove.dataset.bind];
      if (st) st.machineId = '';
      renderRmBind();
      return;
    }
    const rmGroupAdd = e.target.closest('.rm-group-add');
    if (rmGroupAdd) {
      const group = rmGroupAdd.closest('.rm-bind-group');
      const sel = group && group.querySelector('.rm-group-add-sel');
      const wid = sel && sel.value;
      if (!wid) return toast('先选一个世界', '', 'err');
      syncRmBindFromDom();
      if (rmBindState[wid]) rmBindState[wid].machineId = group.dataset.group;
      renderRmBind();
      return;
    }
    if (e.target.id === 'rmBindSave') {
      syncRmBindFromDom();
      const bindings = {};
      for (const [wid, st] of Object.entries(rmBindState)) {
        bindings[wid] = { machineId: st.machineId || '', serviceName: st.serviceName || '', worldKey: st.worldKey || '' };
      }
      const r = await api('/api/remote-machines/bind', { body: { bindings } });
      if (!r.ok) return toast('没保存', r.error || '', 'err');
      toast('已保存', '实例绑定已保存');
      await loadRemoteMachines();
      return;
    }
    const rmBox = e.target.closest('.rm-machine');
    if (rmBox && (e.target.closest('.rm-save') || e.target.closest('.rm-gen') || e.target.closest('.rm-test') || e.target.closest('.rm-del') || e.target.closest('.rm-preset') || e.target.closest('.rm-restricted') || e.target.closest('.rm-restricted-copy'))) {
      const id = rmBox.dataset.rm;
      const out = rmBox.querySelector('.rm-out');
      if (e.target.closest('.rm-preset')) return;
      if (e.target.closest('.rm-save')) {
        const body = {
          id,
          name: rmBox.querySelector('.rm-name').value.trim(),
          host: rmBox.querySelector('.rm-host').value.trim(),
          port: Number(rmBox.querySelector('.rm-port').value || 22),
          user: rmBox.querySelector('.rm-user').value.trim() || 'root',
          startCmd: rmBox.querySelector('.rm-start').value.trim(),
          stopCmd: rmBox.querySelector('.rm-stop').value.trim(),
          statusCmd: rmBox.querySelector('.rm-status').value.trim(),
          proxy: rmBox.querySelector('.rm-proxy').value.trim(),
          privateKey: rmBox.querySelector('.rm-key').value.trim(),
        };
        const r = await api('/api/remote-machines', { body });
        if (!r.ok) return toast('没保存', r.error || '', 'err');
        toast('已保存', '远程机器已保存');
        await loadRemoteMachines();
        return;
      }
      if (e.target.closest('.rm-gen')) {
        const ok = await confirmDialog({ title: '生成新密钥对？', body: '会覆盖这台机器现在存的私钥。生成后把新公钥加到目标机的 authorized_keys。', okText: '生成', danger: true });
        if (!ok) return;
        const r = await api('/api/remote-machines/generate-key', { body: { id } });
        if (!r.ok) return toast('没生成', r.error || '', 'err');
        toast('已生成', r.note || '');
        await loadRemoteMachines();
        return;
      }
      if (e.target.closest('.rm-test')) {
        if (out) out.textContent = '测试中…';
        const r = await api('/api/remote-machines/test', { body: { id } });
        if (out) out.textContent = r.ok ? (r.note || 'SSH 通了') : (r.error || '没通');
        toast(r.ok ? '通了' : '没通', r.ok ? (r.note || '') : (r.error || ''), r.ok ? '' : 'err');
        return;
      }
      if (e.target.closest('.rm-restricted-copy')) {
        const outEl = rmBox.querySelector('.rm-restricted-out');
        const text = outEl ? outEl.value : '';
        try { await navigator.clipboard.writeText(text); toast('已复制'); }
        catch { if (outEl) { outEl.focus(); outEl.select(); document.execCommand('copy'); toast('已复制'); } }
        return;
      }
      if (e.target.closest('.rm-restricted')) {
        const q = (v) => "'" + String(v || '').replace(/'/g, "'\\''") + "'";
        const start = rmBox.querySelector('.rm-start').value.trim() || 'systemctl start {service}';
        const stop = rmBox.querySelector('.rm-stop').value.trim();
        const status = rmBox.querySelector('.rm-status').value.trim() || 'systemctl is-active {service}';
        const pubEl = rmBox.querySelector('.rm-pub');
        const pub = (pubEl && pubEl.value.trim()) || 'ssh-ed25519 AAAA...把这里换成面板生成的公钥... panel';
        const branches = [[start, start], ...(stop ? [[stop, stop]] : []), [status, status]]
          .map(([match, run], i) => `${i ? 'elif' : 'if'} [ "$SSH_ORIGINAL_COMMAND" = ${q(match)} ]; then exec sh -c ${q(run)}`)
          .join('\n');
        const text = [
          '# 1) 在目标机建专用低权限用户，把下面脚本存为 /usr/local/bin/tshock-panel-ctl.sh 并 chmod 755',
          '#!/bin/sh',
          branches,
          'else echo denied >&2; exit 1; fi',
          '',
          '# 2) 把这一行加到该专用用户的 ~/.ssh/authorized_keys（公钥换成面板生成的）',
          `command="/usr/local/bin/tshock-panel-ctl.sh",no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-pty ${pub}`,
        ].join('\n');
        const box = rmBox.querySelector('.rm-restricted-box');
        const outEl = rmBox.querySelector('.rm-restricted-out');
        if (box) box.hidden = false;
        if (outEl) { outEl.value = text; outEl.rows = Math.min(12, text.split('\n').length); }
        return;
      }
      if (e.target.closest('.rm-del')) {
        const ok = await confirmDialog({ title: '删除这台远程机器？', body: '绑定的实例会解绑，存的私钥也会删掉。', okText: '删除', danger: true });
        if (!ok) return;
        const r = await api('/api/remote-machines/delete', { body: { id } });
        if (!r.ok) return toast('没删掉', r.error || '', 'err');
        await loadRemoteMachines();
        return;
      }
    }
    if (e.target.id === 'afwSave') {
      const modeEl = document.querySelector('input[name="afwMode"]:checked');
      const mode = modeEl ? modeEl.value : 'none';
      const ports = [...document.querySelectorAll('.afw-port:checked')].map((el) => Number(el.value));
      const r = await api('/api/settings/auto-firewall-ports', { body: { mode, ports } });
      if (!r.ok) return toast('没保存', r.error || '保存失败', 'err');
      S.info = S.info || {};
      S.info.autoFirewallMode = r.mode;
      S.info.autoFirewallPorts = r.ports || [];
      toast('已保存', '自动放行设置已保存');
      return;
    }
    if (e.target.id === 'savePaths') {
      const r = await api('/api/settings/paths', {
        body: { rootDir: ($('#pRoot') || {}).value ? $('#pRoot').value.trim() : '', worlds: $('#pWorlds').value.trim(), players: $('#pPlayers').value.trim(), plugins: $('#pPlugins').value.trim() }
      });
      r.ok ? (toast('已保存', '目录已更新'), await refreshInfo(), await loadState(), render()) : toast('失败', r.error, 'err');
      return;
    }
    if (e.target.id === 'saveBind') {
      const host = ($('#panelBind') || {}).value || 'lan';
      const r = await api('/api/panel/bind', { body: { host } });
      if (!r.ok) return toast('没改成', r.error, 'err');
      const now = $('#bindNow');
      if (now) now.textContent = `当前：${host === 'lan' ? '对整个局域网开放（0.0.0.0）' : '只有本机 127.0.0.1'} · 已保存，重启面板生效`;
      S.info.lanOpen = host === 'lan';
      S.info.panelHost = host === 'lan' ? '0.0.0.0' : '127.0.0.1';
      toast('已保存', r.note || '重启面板后生效');
      return;
    }
    if (e.target.id === 'savePass') {
      const password = $('#newPass').value.trim();
      if (password.length < 4) return toast('太短', '至少 4 位', 'err');
      const r = await api('/api/password', { body: { password } });
      r.ok ? toast('已修改', '下次登录用新密码') : toast('失败', r.error, 'err');
    }
  });

  view.addEventListener('input', (e) => {
    if (e.target.id === 'aiModel') {
      const sel = $('#aiModelSelect');
      if (sel && [...sel.options].some((o) => o.value === e.target.value.trim())) sel.value = e.target.value.trim();
    }
    if (e.target.id === 'aiBase' || e.target.id === 'aiKey') aiScheduleFetch();
    if (e.target.id === 'epModel') {
      const sel = $('#epModelSelect');
      if (sel && [...sel.options].some((o) => o.value === e.target.value.trim())) sel.value = e.target.value.trim();
    }
    if (e.target.id === 'epBase' || e.target.id === 'epKey') epScheduleFetch();
  });
  view.addEventListener('change', (e) => {
    if (e.target.name === 'afwMode') {
      const box = $('#afwSelectedBox');
      if (box) box.hidden = e.target.value !== 'selected';
    }
    if (e.target.id === 'aiModelSelect' && e.target.value) {
      const m = $('#aiModel');
      if (m) m.value = e.target.value;
      const st = $('#aiModelState');
      if (st) st.textContent = '已选 ' + e.target.value + '，点「保存并启用」生效';
    }
    if (e.target.id === 'aiProtocol' || e.target.id === 'aiBase' || e.target.id === 'aiKey') aiScheduleFetch(150);
    if (e.target.id === 'epModelSelect' && e.target.value) {
      const m = $('#epModel'); if (m) m.value = e.target.value;
      const st = $('#epModelState'); if (st) st.textContent = '已选 ' + e.target.value + '，点「保存」生效';
    }
    if (e.target.id === 'epProtocol' || e.target.id === 'epBase' || e.target.id === 'epKey') epScheduleFetch(150);
  });

  view.addEventListener('change', async (e) => {
    if (e.target.id === 'pwdOn') {
      const on = e.target.checked;
      if (!on) {
        const ok = await confirmDialog({
          title: '关掉面板密码？',
          body: `<p>关掉之后，只要能打开面板地址的人（<span class="mono">${
            S.info && S.info.lanOpen ? '局域网地址' : '本机 127.0.0.1:8791'
          }</span>）都能直接启停服务器、装插件、看备份，一下都不用输密码。</p>
          <p class="mini muted">自己一个人在家的电脑上关掉没问题；回头想开，再点一下这个开关，原来那个密码还在。</p>`,
          okText: '确定关闭',
          danger: true
        });
        if (!ok) {
          e.target.checked = true;
          return;
        }
      }
      const r = await api('/api/password/enabled', { body: { enabled: on } });
      if (!r.ok) {
        e.target.checked = !on;
        return toast('没改成', r.error, 'err');
      }
      S.info.passwordEnabled = on;
      paintPwd(S.info);
      return toast(on ? '已开启密码' : '已关闭密码', on ? '下次打开面板要输密码' : '现在打开面板直接进，不用输密码');
    }
    if (e.target.id === 'autoBestOn') {
      await saveAutoBest({ enabled: e.target.checked });
      return;
    }
    if (e.target.id === 'autoBestEvery') {
      await saveAutoBest({ everyMin: Number(e.target.value) });
      return;
    }
    if (e.target.id === 'arSave' || e.target.id === 'arNow') {
      const runNow = e.target.id === 'arNow';
      const on = $('#arOn');
      const every = Number(($('#arEvery') || {}).value || 6);
      const idle = $('#arIdle');
      e.target.disabled = true;
      const r = await api('/api/autorestart', {
        body: { enabled: on ? on.checked : true, everyHours: every, idleOnly: idle ? idle.checked : true, runNow },
      });
      e.target.disabled = false;
      if (!r.ok && !runNow) return toast('保存失败', r.error || '', 'err');
      if (runNow) {
        r.ok ? toast('已重启', r.note || '服务器重启完成') : toast('没重启', r.note || r.error || '跳过', 'err');
      } else {
        toast('已保存', on && on.checked ? `每 ${every} 小时检查一次` : '自动重启已关闭');
      }
      loadAutoRestart();
      return;
    }
  });

  loadDetect();
  /* ---- 远程机器设置 ---- */
  const RM_PRESETS = {
    systemd: { startCmd: 'systemctl start {service}', stopCmd: 'systemctl stop {service}', statusCmd: 'systemctl is-active {service}' },
    script: { startCmd: '/root/start-world.sh {world}', stopCmd: '', statusCmd: '' },
  };
  let rmData = { machines: [], instances: [] };
  const rmCollapsedMap = () => { try { const x = JSON.parse(localStorage.getItem('plaza.rmCollapsed') || '{}'); return x && typeof x === 'object' ? x : {}; } catch { return {}; } };
  const rmMachineHtml = (m) => {
    const collapsed = !!rmCollapsedMap()[m.id];
    return `
    <div class="rm-machine${collapsed ? ' rm-collapsed' : ''}" data-rm="${esc(m.id)}" style="border:1px solid var(--line);border-radius:10px;padding:12px;margin-top:10px;min-width:0">
      <button class="rm-toggle" type="button" aria-expanded="${collapsed ? 'false' : 'true'}" title="点一下收起 / 展开" style="display:flex;align-items:center;gap:8px;width:100%;min-width:0;background:none;border:0;color:inherit;cursor:pointer;padding:2px 0;text-align:left;font:inherit">
        <span class="rm-chev" aria-hidden="true">${collapsed ? '▸' : '▾'}</span>
        <b style="flex:1 1 auto;min-width:0;overflow-wrap:anywhere">${esc(m.name || '远程机器')}</b>
        <span class="tag ${m.hasKey ? 'green' : ''}" style="flex:none">${m.hasKey ? '已配置私钥' : '还没配私钥'}</span>
        ${m.host ? `<span class="mini muted" style="flex:0 1 auto;min-width:0;overflow-wrap:anywhere">${esc(m.host)}</span>` : ''}
        <span class="mini muted" style="flex:none">${collapsed ? '展开' : '收起'}</span>
      </button>
      <div class="rm-body"${collapsed ? ' hidden' : ''}>
      <div class="grid g2" style="gap:10px;margin-top:10px">
        <label class="field"><span>名称</span><input class="rm-name" value="${esc(m.name || '')}" placeholder="例如 阿里云" autocomplete="off" /></label>
        <label class="field"><span>地址（IP 或域名）</span><input class="rm-host" value="${esc(m.host || '')}" placeholder="例如 1.2.3.4" autocomplete="off" /></label>
        <label class="field"><span>SSH 端口</span><input class="rm-port" type="number" min="1" max="65535" value="${esc(String(m.port || 22))}" autocomplete="off" /></label>
        <label class="field"><span>账号</span><input class="rm-user" value="${esc(m.user || 'root')}" autocomplete="off" /></label>
      </div>
      <label class="field"><span>命令模板</span>
        <select class="rm-preset">
          <option value="">自己填</option>
          <option value="systemd">systemd 服务（systemctl）</option>
          <option value="script">启动脚本（停止走游戏内 /exit）</option>
        </select>
      </label>
      <label class="field"><span>启动命令</span><input class="rm-start" value="${esc(m.startCmd || '')}" placeholder="systemctl start {service}" autocomplete="off" /></label>
      <label class="field"><span>停止命令 <span class="mini muted">（留空 = 用 REST /exit 存档退出）</span></span><input class="rm-stop" value="${esc(m.stopCmd || '')}" placeholder="systemctl stop {service}" autocomplete="off" /></label>
      <label class="field"><span>状态命令 <span class="mini muted">（输出 active / inactive）</span></span><input class="rm-status" value="${esc(m.statusCmd || '')}" placeholder="systemctl is-active {service}" autocomplete="off" /></label>
      <label class="field"><span>代理 <span class="mini muted">（可选；目标机只在内网/组网里时填，如 Tailscale 的 SOCKS5）</span></span><input class="rm-proxy" value="${esc(m.proxy || '')}" placeholder="socks5://127.0.0.1:1055" autocomplete="off" /></label>
      <div class="mini muted">私钥：${m.hasKey ? '已配置' + (m.fingerprint ? ' · 指纹 ' + esc(m.fingerprint) : '') : '还没配'}</div>
      ${m.publicKey ? `<label class="field"><span>公钥（加到目标机 ~/.ssh/authorized_keys）</span><textarea class="rm-pub" rows="2" readonly>${esc(m.publicKey)}</textarea></label>` : ''}
      <label class="field"><span>粘贴已有私钥 <span class="mini muted">（留空不改；无密码的私钥）</span></span><textarea class="rm-key" rows="2" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" autocomplete="off"></textarea></label>
      <div class="btn-row">
        <button class="btn small primary rm-save" type="button">保存这台机器</button>
        <button class="btn small rm-gen" type="button">生成密钥对</button>
        <button class="btn small rm-test" type="button">测试连接</button>
        <button class="btn small ghost rm-restricted" type="button">受限钥匙示例</button>
        <button class="btn small ghost rm-del" type="button">删除</button>
      </div>
      <div class="rm-restricted-box" hidden>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;margin-top:8px">
          <span class="mini muted" style="flex:1 1 auto;min-width:0;overflow-wrap:anywhere">受限钥匙示例（公钥换成面板生成的，加到目标机专用用户）</span>
          <button class="btn small rm-restricted-copy" type="button">复制</button>
        </div>
        <textarea class="rm-restricted-out mono" rows="4" readonly style="overflow-wrap:anywhere;width:100%;box-sizing:border-box;margin-top:6px"></textarea>
      </div>
      <div class="mini rm-out" style="margin-top:6px"></div>
      </div>
    </div>`;
  };
  let rmBindState = {};
  const syncRmBindFromDom = () => {
    document.querySelectorAll('.rm-world-chip').forEach((chip) => {
      const st = rmBindState[chip.dataset.bind];
      if (!st) return;
      const sv = chip.querySelector('.rm-bind-service');
      const wk = chip.querySelector('.rm-bind-world');
      if (sv) st.serviceName = sv.value.trim();
      if (wk) st.worldKey = wk.value.trim();
    });
  };
  const rmWorldChip = (inst, bound) => {
    const st = rmBindState[inst.id] || {};
    return `
      <div class="rm-world-chip" data-bind="${esc(inst.id)}" style="border:1px solid var(--line);border-radius:8px;padding:8px 10px;min-width:0">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0">
          <b style="flex:1 1 auto;min-width:0;overflow-wrap:anywhere">${esc(inst.name)}</b>
          ${bound ? `<button class="btn small ghost rm-chip-remove" type="button" data-bind="${esc(inst.id)}">移除</button>` : ''}
        </div>
        <details style="margin-top:4px;min-width:0">
          <summary class="mini muted" style="cursor:pointer">高级（一般不用填）</summary>
          <div class="mini muted" style="margin:6px 0">服务名是 systemd 服务名、世界标识是启动脚本参数，命令模板里用到才需要填，已填好的不用动。</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;min-width:0">
            <label class="field" style="flex:1 1 160px;min-width:0"><span>服务名（systemd 服务名）</span><input class="rm-bind-service" style="min-width:0;max-width:100%;box-sizing:border-box" value="${esc(st.serviceName || '')}" placeholder="例如 terraria-zenith" autocomplete="off" /></label>
            <label class="field" style="flex:1 1 160px;min-width:0"><span>世界标识（启动脚本参数）</span><input class="rm-bind-world" style="min-width:0;max-width:100%;box-sizing:border-box" value="${esc(st.worldKey || '')}" placeholder="例如 zenith" autocomplete="off" /></label>
          </div>
        </details>
      </div>`;
  };
  const renderRmBind = () => {
    const bind = $('#rmBindBox', view);
    if (!bind) return;
    let bindCollapsed = false;
    try { bindCollapsed = localStorage.getItem('plaza.rmBindCollapsed') === '1'; } catch {}
    const insts = rmData.instances || [];
    const unbound = insts.filter((x) => !(rmBindState[x.id] && rmBindState[x.id].machineId));
    const addRow = (mid) => unbound.length ? `
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;min-width:0;margin-top:8px">
          <select class="rm-group-add-sel" style="flex:1 1 160px;min-width:0;max-width:100%">
            <option value="">选择要加进来的世界</option>
            ${unbound.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}
          </select>
          <button class="btn small rm-group-add" type="button">加入这台机器</button>
        </div>` : '';
    const groupCollapsedMap = (() => { try { const x = JSON.parse(localStorage.getItem('plaza.rmBindGroupCollapsed') || '{}'); return x && typeof x === 'object' ? x : {}; } catch { return {}; } })();
    const groupDefaultCollapsed = (rmData.machines.length + 1) >= 4;
    const groupHtml = (mid, title, list, bound, hint) => {
      const key = mid || '__local__';
      const collapsed = key in groupCollapsedMap ? !!groupCollapsedMap[key] : groupDefaultCollapsed;
      return `
      <div class="rm-bind-group${collapsed ? ' rm-group-collapsed' : ''}" data-group="${esc(mid)}" style="border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin-top:10px;min-width:0">
        <button class="rm-group-toggle" type="button" aria-expanded="${collapsed ? 'false' : 'true'}" title="点一下收起 / 展开" style="display:flex;align-items:center;gap:8px;width:100%;min-width:0;background:none;border:0;color:inherit;cursor:pointer;padding:2px 0;text-align:left;font:inherit">
          <span class="rm-group-chev" aria-hidden="true" style="flex:none">${collapsed ? '▸' : '▾'}</span>
          <b style="flex:1 1 auto;min-width:0;overflow-wrap:anywhere">${esc(title)}</b>
          <span class="mini muted" style="flex:none"><span>跑着</span> ${list.length} <span>个世界</span></span>
          <span class="mini muted rm-group-state" style="flex:none">${collapsed ? '展开' : '收起'}</span>
        </button>
        <div class="rm-group-body"${collapsed ? ' hidden' : ''}>
        ${hint ? `<div class="mini muted" style="margin:4px 0 0">${hint}</div>` : ''}
        <div style="display:grid;gap:8px;margin-top:8px;min-width:0">
          ${list.length ? list.map((x) => rmWorldChip(x, bound)).join('') : '<div class="mini muted">还没绑世界</div>'}
        </div>
        ${bound ? addRow(mid) : ''}
        </div>
      </div>`;
    };
    bind.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0">
        <b style="flex:1 1 auto;min-width:0">哪台机器跑哪些世界</b>
        <button class="btn small ghost" id="rmBindToggle" type="button" aria-expanded="${bindCollapsed ? 'false' : 'true'}">${bindCollapsed ? '展开' : '收起'}</button>
      </div>
      <div id="rmBindBody"${bindCollapsed ? ' hidden' : ''}>
      <div class="mini muted" style="margin:4px 0 8px">按机器看：每台云服务器下面是它跑的世界。加错了点世界旁边的「移除」，再加到对的机器，最后点「保存绑定」。</div>` +
      rmData.machines.map((m) => groupHtml(m.id, m.name || m.id, insts.filter((x) => rmBindState[x.id] && rmBindState[x.id].machineId === m.id), true, '')).join('') +
      groupHtml('', '本机 / 未绑定', unbound, false, '这些世界在本机跑，或还没选机器；要远程管就把它们加到上面某台机器。') +
      `<div class="btn-row" style="margin-top:10px"><button class="btn small primary" id="rmBindSave" type="button">保存绑定</button></div>
      </div>`;
  };
  const loadRemoteMachines = async () => {
    const box = $('#rmList', view);
    if (!box) return;
    try {
      const r = await api('/api/remote-machines');
      if (!document.body.contains(view)) return;
      if (!r.ok) { box.innerHTML = `<div class="mini muted">${esc(r.error || '登录后才能看远程机器设置')}</div>`; return; }
      rmData = r.data || rmData;
      box.innerHTML = rmData.machines.map(rmMachineHtml).join('') || '<div class="mini muted">还没有远程机器，点下面添加。</div>';
      rmBindState = {};
      for (const inst of rmData.instances || []) {
        rmBindState[inst.id] = { machineId: inst.remoteMachineId || '', serviceName: inst.serviceName || '', worldKey: inst.worldKey || '' };
      }
      renderRmBind();
    } catch {
      if (document.body.contains(view)) box.innerHTML = '<div class="mini muted">远程机器读取失败</div>';
    }
  };
  const applyRmCardCollapse = () => {
    let collapsed = false;
    try { collapsed = localStorage.getItem('plaza.rmCardCollapsed') === '1'; } catch {}
    const body = $('#rmCardBody', view);
    const btn = $('#rmCardToggle', view);
    if (body) body.hidden = collapsed;
    if (btn) { btn.textContent = collapsed ? '展开' : '收起'; btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true'); }
  };
  applyRmCardCollapse();
  loadRemoteMachines();
  view.addEventListener('change', (e) => {
    const sel = e.target.closest('.rm-preset');
    if (!sel || !RM_PRESETS[sel.value]) return;
    const box = sel.closest('.rm-machine');
    if (!box) return;
    box.querySelector('.rm-start').value = RM_PRESETS[sel.value].startCmd;
    box.querySelector('.rm-stop').value = RM_PRESETS[sel.value].stopCmd;
    box.querySelector('.rm-status').value = RM_PRESETS[sel.value].statusCmd;
  });

  applySettingsLayout(view, info);
  loadAI();
  loadEps();
  loadAutoBest();
  loadAutoRestart();
  paintPwd(S.info);
  S.epEdit = '';
  setTimeout(() => scanPoll(false), 700);
}


/* ---------------------- 插件（独立页 P5-2） ---------------------- */

/** P5-5：面板原生插件（跑在 worker 线程里的小 js，不碰游戏服务端） */
function panelPluginsCardHtml() {
  return `
  <div class="card" id="panelPluginCard" style="margin-top:16px">
    <h3><span class="dot"></span>面板插件 <span class="sub">实验 · 给面板自己加功能（不改面板代码）</span></h3>
    <div id="ppState" class="mini muted">读取中…</div>
    <div id="ppList"></div>
    <div class="row-actions" style="margin-top:10px">
      <button class="btn small" id="ppInstall">从文件夹装…</button>
      <button class="btn small ghost" id="ppExample">装示例插件</button>
      <span class="mini muted">一个文件夹 = 一个插件：<code>panel-plugin.json</code> + <code>index.js</code></span>
    </div>
    <details style="margin-top:10px">
      <summary class="mini">插件怎么写（点开看规范和示例代码）</summary>
      <div class="mini muted" style="margin-top:8px">
        放在 <code>data\\plugins\\&lt;id&gt;\\</code>，两个文件。<br>
        <code>panel-plugin.json</code>：<code>{"id","name","version","main","apiVersion":1,"permissions":["log","state.read"],"description"}</code><br>
        <code>index.js</code>（CommonJS）：可用 <code>panel.log(文本)</code>（要 <code>log</code> 权限）、
        <code>panel.state()</code>（要 <code>state.read</code>，返回 <code>{running,players,world,port,mode}</code>）、
        <code>panel.ready({...})</code>。<br>
        插件跑在独立线程里，写错、抛异常、死循环都只影响它自己；<b>崩了会自动停用</b>，不会把面板带走。
      </div>
      <pre id="ppExampleCode" class="mono" style="margin-top:8px;max-height:220px;overflow:auto;font-size:12px;line-height:1.5"></pre>
    </details>
  </div>
  `;
}

async function loadPanelPlugins() {
  const st = $('#ppState');
  const box = $('#ppList');
  if (!box) return;
  const r = await api('/api/panel-plugins');
  if (!r.ok) {
    if (st) st.textContent = '读不到：' + (r.error || '');
    return;
  }
  const d = r.data || {};
  const list = d.list || [];
  if (st) {
    st.innerHTML = list.length
      ? `共 ${list.length} 个 · 在跑 ${list.filter((x) => x.running).length} 个 · 接口版本 v${esc(String(d.apiVersion || 1))}`
      : '还没有面板插件。可以先「装示例插件」看看效果，再照着写自己的。';
  }
  box.innerHTML = list
    .map((x) => {
      const badge = x.running
        ? '<span class="badge ok">在跑</span>'
        : x.enabled
          ? '<span class="badge warn">已启用·没跑起来</span>'
          : '<span class="badge">已停用</span>';
      const err = x.error ? `<div class="mini" style="color:var(--danger);margin-top:4px">${esc(x.error)}</div>` : '';
      const ready = x.ready && x.ready.msg ? `<div class="mini muted" style="margin-top:4px">插件说：${esc(String(x.ready.msg))}</div>` : '';
      const perms = (x.permissions || []).map((p) => `<code>${esc(p)}</code>`).join(' ');
      return `<div class="diag-row">
        <div style="flex:1;min-width:0">
          <div><b>${esc(x.name || x.id)}</b> <span class="mini muted">v${esc(x.version || '?')} · ${esc(x.id)}</span> ${badge}</div>
          <div class="mini muted" style="margin-top:2px">${esc(x.description || '没写说明')}</div>
          <div class="mini muted" style="margin-top:2px">权限：${perms || '<span class="muted">无</span>'}</div>
          ${ready}${err}
        </div>
        <div class="row-actions" style="flex:none">
          ${x.enabled ? `<button class="btn small ghost" data-pp="disable" data-id="${esc(x.id)}">停用</button>` : `<button class="btn small" data-pp="enable" data-id="${esc(x.id)}">启用</button>`}
          <button class="btn small ghost" data-pp="reload" data-id="${esc(x.id)}">重载</button>
          <button class="btn small ghost" data-pp="uninstall" data-id="${esc(x.id)}">卸载</button>
        </div>
      </div>`;
    })
    .join('');
}

function bindPanelPluginsEvents(view) {
  view.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-pp]');
    if (!act) return;
    const id = act.dataset.id;
    const kind = act.dataset.pp;
    act.disabled = true;
    try {
      if (kind === 'uninstall') {
        const ok = await confirmDialog({
          title: '卸载面板插件 ' + id + '？',
          body: '<p>会把 <code>data\\plugins\\' + esc(id) + '</code> 整个删掉，插件写的设置也一起没了。</p>',
          okText: '卸载',
        });
        if (!ok) return;
      }
      const r = await api('/api/panel-plugins/' + kind, { body: { id } });
      if (!r.ok) toast('没成功', r.error || '', 'err');
      else toast('好了', kind === 'enable' ? '插件已启用' : kind === 'disable' ? '插件已停用' : kind === 'reload' ? '插件已重载' : '插件已卸载');
      await loadPanelPlugins();
    } finally {
      act.disabled = false;
    }
  });

  view.addEventListener('click', async (e) => {
    if (e.target.id === 'ppExample') {
      const btn = e.target;
      btn.disabled = true;
      try {
        const r = await api('/api/panel-plugins/example', { body: {} });
        if (!r.ok) return toast('装示例失败', r.error || '', 'err');
        toast('示例插件装好了', '去下面看看它在跑，日志里每 30 秒会有一行');
        await loadPanelPlugins();
      } finally {
        btn.disabled = false;
      }
      return;
    }
    if (e.target.id === 'ppInstall') {
      const btn = e.target;
      btn.disabled = true;
      try {
        const pk = await api('/api/panel-plugins/pick', { body: {} });
        if (!pk.ok) { if (!pk.cancelled) toast('没选成', pk.error || '', 'err'); return; }
        if (!pk.path) return;
        const r = await api('/api/panel-plugins/install', { body: { path: pk.path } });
        if (!r.ok) return toast('装不上', r.error || '', 'err');
        toast('装好了', r.id + ' 正在跑');
        await loadPanelPlugins();
      } finally {
        btn.disabled = false;
      }
    }
  });
}

async function renderPlugins(view) {
  view.innerHTML = `
  <div class="note">这一页是<b>面板插件</b>：一个文件夹 + 一段 js，给面板自己加功能（定时做事、接自己的服务、改页面数据），不用改面板代码，也不会碰游戏服务端。<br>
    <b>TShock 插件</b>是另一套：服务端 <code>.dll</code>，管「游戏里有什么功能」，在 <a href="#/store">TShock 插件</a> 页装。</div>
  ${panelPluginsCardHtml()}
  `;
  bindPanelPluginsEvents(view);
  loadPanelPlugins();
  api('/api/panel-plugins/example')
    .then((r) => {
      const pre = $('#ppExampleCode');
      if (pre && r.ok) pre.textContent = (r.data.howto || '') + '\n\npanel-plugin.json\n' + JSON.stringify(r.data.manifest, null, 2) + '\n\nindex.js\n' + (r.data.main || '');
    })
    .catch(() => {});
}

function warnIfLanOpen() {
  if (!S.info || !S.info.lanOpen) return;
  const key = 'plaza.lanWarn.' + new Date().toISOString().slice(0, 10);
  try {
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, '1');
  } catch {
    /* 隐私模式写不了就每次都提示，反正不算错 */
  }
  toast(
    '面板开到了局域网',
    `现在是 ${S.info.panelHost}，同网段的人都能打开这个页面。确认密码够强；只想自己用就把 panelHost 改回 127.0.0.1。`,
    'err'
  );
}

/* --------------------------- 首启向导（P4-1） ---------------------------
 * 只在「一次都没配好过」时出现。三步：管什么服 → 服务端在哪 → 确认。
 * 不求花哨，只求一个没用过这软件的人能照着点完，然后看见自己的地址。
 */

const WIZ = { step: 1, type: 'tshock', tsDir: '', vDir: '', dirs: [], scanning: false, err: '' };

async function maybeWizard() {
  // 参观模式（没登录）不弹首启向导：向导最后要保存配置，没登录也保存不了，徒增困惑
  if (S.guest) return;
  let st;
  try {
    st = await api('/api/onboard/status');
  } catch {
    return;
  }
  const d = (st && st.data) || {};
  if (d.onboarded) return;
  if (d.hasTshock || d.hasVanilla) return; // 已经配好，别再打扰
  WIZ.step = 1;
  WIZ.tsDir = '';
  WIZ.vDir = '';
  WIZ.err = '';
  $('#wizard').classList.remove('hide');
  bindWizard();
  paintWizard();
}

function closeWizard() {
  $('#wizard').classList.add('hide');
}

function paintWizard() {
  const box = $('#wizard');
  if (!box) return;
  const dots = [1, 2, 3]
    .map((i) => `<i class="wiz-dot${WIZ.step >= i ? ' on' : ''}"></i>`)
    .join('');
  let body = '';
  if (WIZ.step === 1) {
    const pick = (id, title, sub, tag) => `
      <button class="wiz-pick${WIZ.type === id ? ' on' : ''}" data-wiz="type" data-val="${id}">
        <b>${title}</b><span class="mini muted">${sub}</span>${tag ? `<span class="tag gold">${tag}</span>` : ''}
      </button>`;
    body = `
      <p class="muted">先说你打算开哪一种。选错了也能在「设置」里改，不用重来。</p>
      <div class="wiz-grid">
        ${pick('tshock', 'TShock 服务器', '带插件、能管权限、能装经济/商店。大多数人的选择。', '推荐')}
        ${pick('vanilla', '原版服务器', '官方服务端，手机和电脑同版本能直连。版本新、不改玩法。', '')}
        ${pick('both', '两个都要', '两个端口各开一个，互不影响（7777 / 7778）。', '')}
      </div>`;
  } else if (WIZ.step === 2) {
    const rows = WIZ.dirs.length
      ? WIZ.dirs
          .map(
            (p) => `<button class="wiz-dir${WIZ.tsDir === p ? ' on' : ''}" data-wiz="dir" data-val="${esc(p)}">
        <span class="mono mini">${esc(p)}</span></button>`
          )
          .join('')
      : '';
    body = `
      <p class="muted">面板要知道服务端在哪。选过一次就记住了，以后不用再选。</p>
      <div class="search-row" style="margin:10px 0">
        <input id="wizTsDir" class="mono" placeholder="例如 D:\\Games\\TShock" value="${esc(WIZ.tsDir)}" />
        <button class="btn" data-wiz="scan">${WIZ.scanning ? '扫描中…' : '自动扫描'}</button>
        <button class="btn ghost" data-wiz="browse">选文件夹</button>
      </div>
      ${WIZ.err ? `<div class="note danger">${esc(WIZ.err)}</div>` : ''}
      ${rows ? `<div class="mini muted" style="margin-bottom:4px">扫到这些，点一个就填上：</div><div class="wiz-dirs">${rows}</div>` : ''}
      ${WIZ.type !== 'vanilla' ? '' : '<div class="note">原版服务端目录等会儿在「设置」里选也一样，这里可以先跳过。</div>'}`;
  } else {
    body = `
      <p class="muted">就这样。点完成后进总控制台，那里启动服务器。</p>
      <div class="wiz-sum">
        <div><span class="mini muted">管哪种服</span><b>${WIZ.type === 'tshock' ? 'TShock' : WIZ.type === 'vanilla' ? '原版' : '两个都要'}</b></div>
        <div><span class="mini muted">服务端目录</span><b class="mono mini">${esc(WIZ.tsDir || '（没选，之后在设置里选）')}</b></div>
      </div>
      <div class="note">下一步：总控制台 →「启动服务器」。还没有世界的话，会先让你新建一个（大小 / 难度 / 名字）。</div>`;
  }
  box.innerHTML = `
  <div class="wiz-card">
    <div class="wiz-head">
      <div><h2>第一次用，三步配好</h2><div class="mini muted">配完就不用再看这一页了</div></div>
      <div class="wiz-dots">${dots}</div>
    </div>
    <div class="wiz-body">${body}</div>
    <div class="wiz-foot">
      <button class="btn ghost" data-wiz="skip">跳过，我自己配</button>
      <div class="row-actions">
        ${WIZ.step > 1 ? '<button class="btn ghost" data-wiz="back">上一步</button>' : ''}
        <button class="btn primary" data-wiz="${WIZ.step === 3 ? 'finish' : 'next'}">${WIZ.step === 3 ? '完成，去总控制台' : '下一步'}</button>
      </div>
    </div>
  </div>`;
}

function bindWizard() {
  const box = $('#wizard');
  if (!box || box.dataset.bound) return;
  box.dataset.bound = '1';
  box.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-wiz]');
    if (!b) return;
    const act = b.dataset.wiz;
    if (act === 'type') {
      WIZ.type = b.dataset.val;
      paintWizard();
      return;
    }
    if (act === 'dir') {
      WIZ.tsDir = b.dataset.val;
      paintWizard();
      return;
    }
    if (act === 'browse') {
      const r = await pickFolderSmart(WIZ.tsDir || '');
      if (r && r.ok && r.path) {
        WIZ.tsDir = r.path;
        paintWizard();
      } else if (r && r.ok === false) toast('选择失败', r.error || '', 'err');
      return;
    }
    if (act === 'scan') {
      WIZ.scanning = true;
      paintWizard();
      let r;
      try {
        r = await api('/api/detect/auto');
      } catch (err) {
        r = { ok: false, error: err.message };
      }
      WIZ.scanning = false;
      const items = (r && r.items) || [];
      const dirItem = items.find((x) => x.key === 'dir') || {};
      WIZ.dirs = dirItem.dirs && dirItem.dirs.length ? dirItem.dirs : dirItem.dir ? [dirItem.dir] : [];
      if (WIZ.dirs.length === 1) WIZ.tsDir = WIZ.dirs[0];
      WIZ.err = WIZ.dirs.length ? '' : '没扫到 TShock 服务端。把下载的压缩包解压到任意位置，再点一次；或者直接「选文件夹」。';
      paintWizard();
      return;
    }
    if (act === 'back') {
      WIZ.step = Math.max(1, WIZ.step - 1);
      paintWizard();
      return;
    }
    if (act === 'next') {
      const input = $('#wizTsDir');
      if (input) WIZ.tsDir = input.value.trim();
      if (WIZ.step === 2 && WIZ.type !== 'vanilla' && !WIZ.tsDir) {
        WIZ.err = '还没选服务端目录。点「自动扫描」或「选文件夹」。';
        paintWizard();
        return;
      }
      WIZ.err = '';
      WIZ.step = Math.min(3, WIZ.step + 1);
      paintWizard();
      return;
    }
    if (act === 'skip') {
      await api('/api/onboard/done', { body: {} });
      closeWizard();
      toast('行，自己配', '「设置」页有完整的目录配置');
      return;
    }
    if (act === 'finish') {
      b.disabled = true;
      if (WIZ.tsDir || WIZ.vDir) {
        const r = await api('/api/onboard/save', { body: { tshockDir: WIZ.type === 'vanilla' ? '' : WIZ.tsDir, vanillaDir: WIZ.vDir } });
        if (!r.ok) {
          b.disabled = false;
          WIZ.err = r.error || '保存失败';
          WIZ.step = 2;
          paintWizard();
          return;
        }
      }
      await api('/api/onboard/done', { body: {} });
      closeWizard();
      S.info = await api('/api/info');
      await refreshInfo();
      location.hash = '#/console';
      toast('配好了', '去点「启动服务器」');
    }
  });
}

/* ----------------------------- 诊断（P4-3） ----------------------------- */

async function renderDiagnose(view) {
  view.innerHTML = `
  <div class="card">
    <h3><span class="dot"></span>诊断 <span class="sub">这台机器哪里不对，一次说清</span></h3>
    <div class="note">每项只说三件事：什么状态、为什么、怎么修。发给别人之前用「导出诊断包」，里面的密钥会自动打码。</div>
    <div class="row-actions" style="margin-top:10px">
      <button class="btn primary" id="diagRun">重新检查</button>
      <button class="btn" id="diagExport" data-visit-deny>导出诊断包</button>
    </div>
  </div>
  <div id="diagList" class="card"><div class="mini muted"><span class="spinner"></span> 正在检查…</div></div>`;

  const paint = async () => {
    const box = $('#diagList');
    if (!box) return;
    box.innerHTML = '<div class="mini muted"><span class="spinner"></span> 正在检查…</div>';
    let r;
    try {
      r = await api('/api/diag');
    } catch (e) {
      box.innerHTML = `<div class="note danger">检查失败：${esc(e.message)}</div>`;
      return;
    }
    // 参观模式（没登录）：诊断信息里有环境细节，服务端不给看，这里把原因说清楚
    if (!r || !r.ok) {
      box.innerHTML = `<div class="note">${esc((r && r.error) || '检查需要登录后才能看。')}</div>`;
      return;
    }
    const d = (r && r.data) || {};
    const sm = d.summary || {};
    const rows = (d.items || [])
      .map((it) => {
        const tone = it.status === 'ok' ? 'green' : it.status === 'warn' ? 'gold' : it.status === 'fail' ? 'red' : '';
        return `<div class="diag-row ${esc(it.status)}">
        <div class="diag-top"><b>${esc(it.label)}</b>${tone ? `<span class="tag ${tone}">${it.status === 'ok' ? '正常' : it.status === 'warn' ? '注意' : '要修'}</span>` : '<span class="tag">可跳过</span>'}</div>
        <div class="mini muted">${esc(it.detail || '')}</div>
        ${it.fix ? `<div class="mini diag-fix">怎么修：${esc(it.fix)}</div>` : ''}
      </div>`;
      })
      .join('');
    box.innerHTML = `
      <h3 style="margin-bottom:6px">${esc(sm.headline || '检查完成')}</h3>
      <div class="mini muted" style="margin-bottom:10px">面板 ${esc(sm.version || '')} · Node ${esc(sm.node || '')} · ${esc(sm.platform || '')}</div>
      ${rows}`;
  };

  view.addEventListener('click', async (e) => {
    if (e.target.id === 'diagRun') return paint();
    if (e.target.id === 'diagExport') {
      e.preventDefault();
      toast('正在打包', '日志 + 脱敏配置 + 检查结果');
      window.location.href = '/api/diag/export';
    }
  });

  paint();
}

/* --------------------------- 更新角标（P7-3） --------------------------- */

async function loadUpdateBadge() {
  const el = $('#updateBadge');
  if (!el) return;
  let r;
  try {
    r = await api('/api/update/check');
  } catch {
    return;
  }
  if (!r || !r.hasNew) {
    el.hidden = true;
    return;
  }
  const v = (r.latest && r.latest.version) || '';
  el.hidden = false;
  el.textContent = '有新版本 v' + v;
  el.title = (r.latest && r.latest.notes) || '';
  el.href = (r.latest && (r.latest.page || r.latest.url)) || '#';
  el.target = '_blank';
  el.rel = 'noopener';
}


function epCardHtml(e) {
  const active = S.eps && S.eps.active === e.id;
  return `<div class="ep-card${active ? ' on' : ''}">
    <div class="ep-top">
      <b>${esc(e.name)}</b>
      ${active ? '<span class="tag green">正在用</span>' : ''}
      <span class="mini muted mono">${esc(e.model || '未选模型')}</span>
      <span style="flex:1"></span>
      <button class="btn small ${active ? 'ghost' : 'primary'}" data-ep-act="${e.id}"${active ? ' disabled' : ''}>${active ? '已是当前' : '切换'}</button>
      <button class="btn small ghost" data-ep-edit="${e.id}">编辑</button>
      <button class="btn small ghost" data-ep-del="${e.id}">删除</button>
    </div>
  </div>`;
}

async function loadEps() {
  const box = $('#epList');
  if (!box) return;
  let r;
  try {
    r = await api('/api/ai/endpoints');
  } catch {
    r = { ok: false };
  }
  if (!r.ok) {
    box.innerHTML = '<div class="info">读不到 API 列表</div>';
    return;
  }
  S.eps = r.data || { endpoints: [] };
  const list = S.eps.endpoints || [];
  const totalModels = list.reduce((n, e) => n + (e.modelCount || 0), 0);
  const sum = $('#epSummary');
  if (sum) sum.textContent = list.length ? `共 ${list.length} 个` : '';
  box.innerHTML = list.length ? list.map(epCardHtml).join('') : '<div class="info">还没有其他 API。</div>';
  const dl = $('#epModelList');
  if (dl) {
    const allModels = [...new Set(list.flatMap((e) => e.models || []))].sort();
    dl.innerHTML = allModels.map((m) => `<option value="${esc(m)}"></option>`).join('');
  }
}

let scanTimer = null;
let autoTimer = null;
let autoRefreshTimer = null;

function fmtClock(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function autoBestLine(d) {
  if (!d) return '读取中…';
  const bits = [];
  if (!d.enabled) {
    bits.push('已关闭（打开后会自动测全表并切到最快可用的）');
  } else {
    bits.push('上次 ' + fmtClock(d.lastAt) + (d.nextAt ? ' · 下次 ' + fmtClock(d.nextAt) : ' · 还没跑过'));
  }
  const m = d.meta || {};
  if (m && m.note) bits.push(m.note);
  if (d.scanning) bits.push('正在扫…');
  return bits.join(' · ');
}

async function loadAutoBest() {
  let r;
  try {
    r = await api('/api/ai/autobest');
  } catch {
    return;
  }
  if (!r.ok) return;
  const d = r.data || {};
  S.autoBest = d;
  const on = $('#autoBestOn');
  if (on) on.checked = !!d.enabled;
  const ev = $('#autoBestEvery');
  if (ev) ev.value = String(d.everyMin || 180);
  const info = $('#autoBestInfo');
  if (info) info.textContent = autoBestLine(d);
  // 后台自动选优把模型换了，页面上的模型栏和卡片要跟着变
  if (d.model && S.autoBestModel && S.autoBestModel !== d.model) {
    const m = $('#aiModel');
    if (m) m.value = d.model;
    S.aiModels = null;
    loadEps();
  }
  if (d.model) S.autoBestModel = d.model;
  if (autoTimer) {
    clearTimeout(autoTimer);
    autoTimer = null;
  }
  // 正在自动扫的时候，进度条那边也要跟着动
  if (d.scanning) autoTimer = setTimeout(() => scanPoll(false), 1500);
  // 设置页开着的时候隔一会儿刷一下状态，后台换了模型能看见
  if (autoRefreshTimer) clearTimeout(autoRefreshTimer);
  autoRefreshTimer = setTimeout(() => {
    if ($('#autoBestInfo')) loadAutoBest();
  }, 15000);
}

async function saveAutoBest(body) {
  const r = await api('/api/ai/autobest', { body });
  if (!r.ok) return toast('没保存上', r.error, 'err');
  S.autoBest = r.data;
  const info = $('#autoBestInfo');
  if (info) info.textContent = autoBestLine(r.data);
  if (r.run && r.run.started) {
    toast('自动选优开始', '正在测 ' + r.run.total + ' 个模型，跑完自己切到最快的');
    S.scanApplied = true; // 后台已经会自动 apply，前端别抢
    await scanPoll(false);
  } else if (r.run && r.run.skipped) {
    toast('这轮没跑', r.run.skipped);
  } else {
    toast('已保存', r.data.enabled ? '每 ' + r.data.everyMin + ' 分钟自动测一遍' : '自动选优已关闭');
  }
  await loadEps();
}

async function applyBest() {
  const ap = await api('/api/ai/probe-all/apply', { body: {} });
  if (!ap.ok) return toast('没换成', ap.error, 'err');
  toast('自动选好了', ap.note);
  S.aiModels = null;
  const m = $('#aiModel');
  if (m && ap.model) m.value = ap.model;
  const base = $('#aiBase');
  if (base && ap.status) base.value = ap.status.baseUrl || '';
  await loadEps();
  await loadAI();
}

async function scanPoll(show) {
  if (scanTimer) {
    clearTimeout(scanTimer);
    scanTimer = null;
  }
  let r;
  try {
    r = await api('/api/ai/probe-all/status');
  } catch {
    return;
  }
  if (!r.ok) return;
  const d = r.data || {};
  const bar = $('#scanBar');
  if (!bar) return;
  if (!d.total) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  if (d.running) {
    const pct = Math.round((d.done / Math.max(1, d.total)) * 100);
    bar.innerHTML = `<div class="scan-box">
      <div class="scan-line"><b>正在逐个测模型 ${d.done} / ${d.total}</b>
      <span class="mini muted">能用 ${d.okCount} · 不能用 ${d.badCount}</span>
      <button class="btn small ghost" id="scanCancel">取消</button></div>
      <div class="scan-track"><i style="width:${pct}%"></i></div></div>`;
    scanTimer = setTimeout(() => scanPoll(), 1500);
    return;
  }
  const best = (d.ok || [])[0];
  bar.innerHTML = `<div class="scan-box done">
    <div class="scan-line"><b>测完了：${d.okCount} 个能用 / 共 ${d.total}</b>
    <span class="mini muted">${
      best ? '最快：' + esc(best.model) + ' · ' + best.ms + 'ms' : '这个网关没有一个模型能回话'
    }</span>
    ${d.okCount ? '<button class="btn small primary" id="scanApply">换成最快的</button>' : ''}
    <button class="btn small ghost" id="scanHide">收起</button></div></div>`;
  if (show && d.okCount && !S.scanApplied) {
    S.scanApplied = true;
    await applyBest();
  }
}

let aiFetchTimer = null;
let aiFetchSeq = 0;
// 填好 baseURL（+Key）后自动拉取：停手 900ms 再拉，拉取静默进行，结果写在下拉下面一行
function aiScheduleFetch(delay) {
  const base = (($('#aiBase') || {}).value || '').trim();
  if (!/^https?:\/\//i.test(base)) return;
  if (aiFetchTimer) clearTimeout(aiFetchTimer);
  aiFetchTimer = setTimeout(() => { aiFillModels(true); }, delay == null ? 900 : delay);
}

async function aiFillModels(force) {
  const sel = $('#aiModelSelect');
  const box = $('#aiModelOptions');
  const state = $('#aiModelState');
  if (!sel || !box) return null;
  const baseUrl = (($('#aiBase') || {}).value || '').trim();
  const apiKey = (($('#aiKey') || {}).value || '').trim();
  const protocol = ($('#aiProtocol') || {}).value || 'openai';
  if (!baseUrl) {
    if (state) state.textContent = '先填 baseURL 和 API Key，会自动拉取模型';
    return null;
  }
  const seq = ++aiFetchSeq;
  if (state) state.textContent = '正在用刚填的地址和 Key 拉取模型…';
  let r;
  try {
    r = S.guest ? await api('/api/ai/models') : await api('/api/ai/models', { body: { protocol, baseUrl, apiKey } });
  } catch {
    r = { ok: false };
  }
  if (seq !== aiFetchSeq || !sel.isConnected) return null; // 又改了输入，旧结果作废
  if (!r.ok) {
    if (state) state.innerHTML = '<span style="color:#ff9b9b">拉取失败：' + esc(r.error || '读不到模型列表') + '</span>';
    return null;
  }
  const data = S.aiModels = r.data || {};
  const live = (data.live || []).filter(Boolean);
  const all = [...new Set([...live, ...(data.saved || [])])].filter(Boolean);
  box.innerHTML = all.map((m) => `<option value="${esc(m)}"></option>`).join('');
  const cur = (($('#aiModel') || {}).value || '').trim();
  if (live.length) {
    sel.innerHTML = `<option value="">拉到 ${live.length} 个模型，点这里选一个</option>` + live.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
    if (live.includes(cur)) {
      sel.value = cur;
      if (state) state.textContent = `拉到 ${live.length} 个模型，当前已选 ${cur}，点「保存并启用」生效`;
    } else {
      const pick = live.find((m) => /conatus-free/i.test(m)) || live[0];
      sel.value = pick;
      const mi = $('#aiModel'); if (mi) mi.value = pick;
      if (state) state.textContent = cur
        ? `拉到 ${live.length} 个模型，「${cur}」不在列表里，已自动选 ${pick}，点「保存并启用」生效`
        : `拉到 ${live.length} 个模型，已自动选 ${pick}，点「保存并启用」生效`;
    }
  } else {
    sel.innerHTML = '<option value="">没拉到模型（可手填模型名）</option>';
    if (state) state.innerHTML = '<span style="color:#ff9b9b">' + esc(data.error || '没拉到模型列表') + '</span>';
  }
  return data;
}

let epFetchTimer = null;
let epFetchSeq = 0;
function epScheduleFetch(delay) {
  const base = (($('#epBase') || {}).value || '').trim();
  if (!/^https?:\/\//i.test(base)) return;
  if (epFetchTimer) clearTimeout(epFetchTimer);
  epFetchTimer = setTimeout(() => { epFillModels(true); }, delay == null ? 900 : delay);
}
async function epFillModels(force) {
  const sel = $('#epModelSelect');
  const box = $('#epModelList');
  const state = $('#epModelState');
  if (!sel || !box) return null;
  const baseUrl = (($('#epBase') || {}).value || '').trim();
  const apiKey = (($('#epKey') || {}).value || '').trim();
  const protocol = ($('#epProtocol') || {}).value || 'openai';
  if (!baseUrl) { if (state) state.textContent = '先填 baseURL 和 API Key，会自动拉取模型'; return null; }
  const seq = ++epFetchSeq;
  if (state) state.textContent = '正在用刚填的地址和 Key 拉取模型…';
  let r;
  try { r = S.guest ? await api('/api/ai/models') : await api('/api/ai/models', { body: { protocol, baseUrl, apiKey } }); }
  catch { r = { ok: false }; }
  if (seq !== epFetchSeq || !sel.isConnected) return null;
  if (!r.ok) { if (state) state.innerHTML = '<span style="color:#ff9b9b">拉取失败：' + esc(r.error || '读不到模型列表') + '</span>'; return null; }
  const data = r.data || {};
  const live = (data.live || []).filter(Boolean);
  const all = [...new Set([...live, ...(data.saved || [])])].filter(Boolean);
  box.innerHTML = all.map((m) => `<option value="${esc(m)}"></option>`).join('');
  const cur = (($('#epModel') || {}).value || '').trim();
  if (live.length) {
    sel.innerHTML = `<option value="">拉到 ${live.length} 个模型，点这里选一个</option>` + live.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
    if (live.includes(cur)) { sel.value = cur; if (state) state.textContent = `拉到 ${live.length} 个模型，当前已选 ${cur}`; }
    else {
      const pick = live.find((m) => /conatus-free/i.test(m)) || live[0];
      sel.value = pick; const mi = $('#epModel'); if (mi) mi.value = pick;
      if (state) state.textContent = cur ? `拉到 ${live.length} 个模型，「${cur}」不在列表里，已自动选 ${pick}` : `拉到 ${live.length} 个模型，已自动选 ${pick}`;
    }
  } else {
    sel.innerHTML = '<option value="">没拉到模型（可手填模型名）</option>';
    if (state) state.innerHTML = '<span style="color:#ff9b9b">' + esc(data.error || '没拉到模型列表') + '</span>';
  }
  return data;
}

async function loadAI() {
  const box = $('#aiState');
  if (!box) return;
  let r;
  try {
    r = await api('/api/ai/status');
  } catch {
    r = { ok: false };
  }
  if (!box.isConnected) return;
  if (!r.ok) {
    box.innerHTML = '<span style="color:#ff9b9b">读不到 AI 配置</span>';
    return;
  }
  S.ai = r;
  const base = $('#aiBase');
  const model = $('#aiModel');
  if (base && !base.value) base.value = r.baseUrl || '';
  if (model && !model.value) model.value = r.model || '';
  if ($('#aiModelSelect') && r.baseUrl) aiFillModels();
  if ($('#aiScope')) $('#aiScope').value = r.toolScope || 'server';
  if ($('#aiProtocol') && r.protocol) $('#aiProtocol').value = r.protocol;
  const tail = r.hasKey ? ` · Key 尾号 ${esc(r.keyTail)}` : ' · 无 Key（本机模型）';
  const proto = r.protocolLabel || r.protocol || 'OpenAI 兼容';
  if (r.enabled && r.configured) {
    box.innerHTML = `<span class="tag green">已开启</span> ${esc(r.model)} · ${esc(proto)} · ${esc(r.baseUrl)}${tail}`;
  } else if (r.configured) {
    box.innerHTML = `<span class="tag gold">已填好，但开关是关的</span> ${esc(r.model)} · ${esc(proto)} · ${esc(r.baseUrl)}${tail}`;
  } else if (r.baseUrl) {
    box.innerHTML = `<span class="tag gold">已存草稿</span> ${esc(r.baseUrl)}${tail} · 还差选个模型再保存启用`;
  } else {
    box.innerHTML = `<span class="tag">还没配置</span> 选协议、填地址和模型名就能用（默认 OpenAI 兼容）`;
  }
}

async function refreshInfo() {
  const info = await api('/api/info');
  if (info && info.ok) S.info = info;
}

/* ------------------------------ 启动 ------------------------------ */

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const password = $('#loginPassword').value;
  const r = await api('/api/login', { body: { password } });
  if (!r.ok) {
    $('#loginHint').textContent = r.error || '密码不对';
    return;
  }
  $('#loginPassword').value = '';
  try { localStorage.removeItem('plaza.guest'); } catch {}
  // 参观中登进来：整页重载一次最干净（轮询、定时器、按钮全按已登录状态重新来）
  if (S.guest) return location.reload();
  boot();
});

/* 登录页「参观模式（不用密码）」：不输密码先看看各个页面，只看不改；
   参观中再点开登录框时，这颗按钮就变成「继续参观（先不登录）」，点它只是关掉登录框。 */
const loginHomeBtn = $('#loginHomeBtn');
if (loginHomeBtn) loginHomeBtn.addEventListener('click', goHome);
$('#loginGuestBtn').addEventListener('click', async () => {
  if ($('#app').classList.contains('hide')) {
    try { localStorage.setItem('plaza.guest', '1'); } catch {}
    $('#login').classList.add('hide');
    await enterApp(true);
  } else {
    closeLoginOverlay();
  }
});

async function doLogout() {
  try { localStorage.removeItem('plaza.guest'); } catch {}
  await api('/api/logout', { method: 'POST' });
  // 密码关着的时候「退出」等于没退出（再进来还是免密），直接说清楚，别让人以为卡住了
  if (S.info && S.info.passwordEnabled === false) {
    toast('密码已关闭', '退出后重新打开还是直接进。想真正挡住别人，去「设置」把「打开面板要输密码」勾上');
    return;
  }
  location.reload();
}
$('#logoutBtn').addEventListener('click', doLogout);
const logoutTopBtn = $('#logoutTop');
if (logoutTopBtn) logoutTopBtn.addEventListener('click', doLogout);

/* 窄屏抽屉：☰ 开，点遮罩/点菜单项关 */
const appShell = $('#app');
$('#navToggle').addEventListener('click', () => appShell.classList.toggle('nav-open'));
$('#navMask').addEventListener('click', () => appShell.classList.remove('nav-open'));
document.addEventListener('click', (e) => {
  if (e.target.closest && e.target.closest('.nav-item')) appShell.classList.remove('nav-open');
});

/* 宽屏：左侧栏目可收起成图标条，记住选择（下次打开还是收着的） */
const NAV_COLLAPSE_KEY = 'plazaNavCollapsed';
function applyNavCollapsed(on) {
  appShell.classList.toggle('nav-collapsed', !!on);
  const btn = $('#navCollapse');
  if (btn) {
    btn.title = on ? '展开左侧栏目' : '收起左侧栏目，给内容腾地方';
    btn.setAttribute('aria-expanded', on ? 'false' : 'true');
  }
  // 页面里有按宽度算的东西（时间轴、图表、卡片分栏），宽度变了让它重算
  setTimeout(() => {
    window.dispatchEvent(new Event('resize'));
    if (window.PlazaTour) window.PlazaTour.__reflow && window.PlazaTour.__reflow();
  }, 240);
}
applyNavCollapsed(localStorage.getItem(NAV_COLLAPSE_KEY) === '1');
$('#navCollapse').addEventListener('click', () => {
  const on = !appShell.classList.contains('nav-collapsed');
  applyNavCollapsed(on);
  localStorage.setItem(NAV_COLLAPSE_KEY, on ? '1' : '0');
});

$('#modalCancel').addEventListener('click', () => closeModal(false));
$('#modalOk').addEventListener('click', () => closeModal(true));
$('#modal').addEventListener('click', (e) => {
  if (e.target.id === 'modal') closeModal(false);
});
/* Esc 关弹窗（确认框和窄屏抽屉都管） */
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const m = $('#modal');
  if (m && !m.classList.contains('hide')) {
    closeModal(false);
    return;
  }
  if (appShell.classList.contains('nav-open')) appShell.classList.remove('nav-open');
});

/* 返回守卫：面板内第一次返回 -> 总控制台+提示，2.5秒内第二次 -> 退出到登录页。
   登录页（未进面板）返回直接回主页（配置的 homeUrl / 主域名 / 同 IP:80），不卡不反复提示。 */
(function backGuard() {
  let armedAt = 0, exitAt = 0;
  // 栏目点击是 hash 跳转；部分安卓浏览器点 hash 链接也会触发 popstate，
  // 曾被误判为按返回键（点任何栏目都跳总控制台+提示）。用 hashchange
  // 记录区分：刚发生 hash 跳转的 popstate 是栏目点击，不是真返回。
  let navAt = 0, navHash = '', prevNavHash = '', suppressNav = false;
  function inApp() { return !$('#app').classList.contains('hide'); }
  function arm() {
    try { history.pushState({ plazaGuard: 1 }, '', location.href); armedAt = Date.now(); } catch {}
  }
  window.__plazaArmBack = arm;
  window.addEventListener('hashchange', () => {
    if (suppressNav) { suppressNav = false; return; }
    navAt = Date.now();
    prevNavHash = navHash;
    navHash = location.hash;
  });
  window.addEventListener('popstate', (e) => {
    // 延迟一小会儿判定：若紧接着/刚才是 hashchange，说明是栏目点击
    setTimeout(() => {
      if (Date.now() - navAt < 250 && location.hash === navHash) { arm(); return; }
      if (e && e.state && e.state.plazaGuard) { arm(); return; }
      if (Date.now() - armedAt < 800 && Date.now() >= exitAt) { arm(); return; }
      if (location.hash === '#/settings' && prevNavHash.indexOf('#/settings/') === 0) { arm(); return; }
      if (!inApp()) { goHome(); return; }
      const modal = $('#modal');
      if (modal && !modal.classList.contains('hide')) { closeModal(false); arm(); return; }
      if (!$('#login').classList.contains('hide')) { closeLoginOverlay(); arm(); return; }
      if (Date.now() < exitAt) { exitAt = 0; doLogout(); return; }
      suppressNav = location.hash !== '#/console';
      location.hash = '#/console';
      exitAt = Date.now() + 2500;
      toast('再退一次退出控制台', '已回到总控制台');
      arm();
    }, 60);
  });
})();


/* ------------------------------ 会话保持 + 输入草稿 ------------------------------
 * 挂后台回来不退出：服务端会话 7 天滑动续期（见 server.js），这里在页面
 * 重新可见/从 bfcache 恢复时静默打一次 /api/info 续 cookie；真过期了也只
 * 盖登录框、保留当前页面和已输入内容，登回来接着用。
 * 输入草稿：主要输入框（有 id 的 input/textarea/select）边打边存 localStorage，
 * 切出去/页面被系统回收/刷新回来自动恢复；保存类请求成功后清掉。
 * API Key/密码/令牌类字段绝不存草稿（按 id 和 type 双重排除）。 */
(function keepAliveAndDrafts() {
  const DRAFT_PREFIX = 'plaza.draft.';
  const DRAFT_TTL = 7 * 24 * 60 * 60 * 1000;
  const SENSITIVE = /(key|password|passwd|token|secret)/i;
  const lastRestore = new Map(); // id -> {v, at} 防恢复触发重渲染死循环

  function draftable(el) {
    if (!el || !el.id || el.disabled || el.readOnly) return false;
    if (el.dataset && el.dataset.noDraft != null) return false;
    if (SENSITIVE.test(el.id)) return false;
    const tag = el.tagName;
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag !== 'INPUT') return false;
    return !['password', 'file', 'hidden', 'checkbox', 'radio', 'submit', 'button'].includes((el.type || 'text').toLowerCase());
  }
  function saveDraft(el) {
    if (!draftable(el)) return;
    const v = String(el.value == null ? '' : el.value);
    try {
      if (!v || v.length > 5000) localStorage.removeItem(DRAFT_PREFIX + el.id);
      else localStorage.setItem(DRAFT_PREFIX + el.id, JSON.stringify({ v, t: Date.now() }));
    } catch {}
  }
  function restoreDraft(el) {
    if (!draftable(el) || el.dataset.draftDone) return;
    el.dataset.draftDone = '1';
    let raw = null;
    try { raw = localStorage.getItem(DRAFT_PREFIX + el.id); } catch {}
    if (!raw) return;
    let d = null;
    try { d = JSON.parse(raw); } catch {}
    if (!d || typeof d.v !== 'string' || Date.now() - (d.t || 0) > DRAFT_TTL) {
      try { localStorage.removeItem(DRAFT_PREFIX + el.id); } catch {}
      return;
    }
    if (el.value === d.v) return;
    if (el.tagName === 'SELECT' && !Array.from(el.options).some((o) => o.value === d.v)) return;
    el.value = d.v;
    const prev = lastRestore.get(el.id);
    const now = Date.now();
    lastRestore.set(el.id, { v: d.v, at: now });
    // 2 秒内同值重复恢复（重渲染）只填值不发事件，防死循环
    if (prev && prev.v === d.v && now - prev.at < 2000) return;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function scanDrafts(root) {
    if (!root || !root.querySelectorAll) return;
    if (root.id && draftable(root)) restoreDraft(root);
    root.querySelectorAll('input[id], textarea[id], select[id]').forEach(restoreDraft);
  }
  document.addEventListener('input', (e) => saveDraft(e.target), true);
  document.addEventListener('change', (e) => saveDraft(e.target), true);
  // 切后台前把当前聚焦输入也落一份（input 事件一般已存，这是兜底）
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveDraft(document.activeElement);
  });
  let scanQueued = false;
  new MutationObserver((muts) => {
    if (scanQueued) return;
    if (!muts.some((m) => m.addedNodes && m.addedNodes.length)) return;
    scanQueued = true;
    requestAnimationFrame(() => { scanQueued = false; scanDrafts(document.body); });
  }).observe(document.body, { childList: true, subtree: true });
  scanDrafts(document.body);

  // 保存类请求成功：清当前页面输入框的草稿（命令发送、AI/端点保存、设置保存等）
  window.__plazaClearDraftsFor = function (path) {
    if (!/(save|config|settings|ai|endpoint|command|broadcast|password|create|update)/i.test(path)) return;
    document.querySelectorAll('#view input[id], #view textarea[id], #view select[id], #modal input[id], #modal textarea[id], #modal select[id]').forEach((el) => {
      if (!draftable(el)) return;
      try { localStorage.removeItem(DRAFT_PREFIX + el.id); } catch {}
    });
  };

  // 回到前台静默续期；真过期只盖登录框，不销毁当前页面/输入
  let checking = false;
  async function recheckSession() {
    if (checking || document.visibilityState !== 'visible') return;
    if ($('#app').classList.contains('hide') || S.guest) return;
    checking = true;
    try {
      const info = await api('/api/info');
      if (info && info.ok) S.info = info;
      if (info && info.needsLogin && !S.guest) {
        openLoginOverlay();
        toast('登录已过期', '输入面板密码继续，刚才填的内容还在', 'warn');
      }
    } catch {} finally { checking = false; }
  }
  document.addEventListener('visibilitychange', recheckSession);
  window.addEventListener('pageshow', recheckSession);
  window.addEventListener('focus', recheckSession);
})();

boot();
