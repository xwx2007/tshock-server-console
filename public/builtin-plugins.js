/* 内置面板插件前端：清单/开关/声明式设置渲染 + 各插件行为。独立文件，不改 app.js 核心。
   插件页出现 #panelPluginCard 时，在其上方插入内置插件区。 */
(function () {
  'use strict';
  var state = { list: [] };
  var timers = { alert: null, status: null };
  var knownPlayers = null;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function api(path, body) {
    return fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})
      .then(function (r) { return r.json(); }).catch(function () { return { ok: false }; });
  }
  function plugin(id) { return state.list.find(function (x) { return x.id === id; }); }
  function toast(t, m) { if (typeof window.toast === 'function') window.toast(t, m); }

  /* ---------- 样式 ---------- */
  var css = document.createElement('style');
  css.textContent = [
    '.bp-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px;margin-top:12px}',
    '.bp-card{border:1px solid var(--line);border-radius:8px;padding:14px;background:var(--panel)}',
    '.bp-head{display:flex;align-items:center;gap:8px}',
    '.bp-head b{flex:1;min-width:0}',
    '.bp-switch{position:relative;width:44px;height:24px;flex:none;cursor:pointer}',
    '.bp-switch input{opacity:0;width:0;height:0}',
    '.bp-switch i{position:absolute;inset:0;background:var(--line-2,#3e4652);border-radius:999px;transition:.2s}',
    '.bp-switch i:before{content:"";position:absolute;width:18px;height:18px;left:3px;top:3px;background:#fff;border-radius:50%;transition:.2s}',
    '.bp-switch input:checked + i{background:var(--accent)}',
    '.bp-switch input:checked + i:before{transform:translateX(20px)}',
    '.bp-set{margin-top:10px;display:grid;gap:8px}',
    '.bp-set label{font-size:13px;color:var(--muted);display:grid;gap:4px}',
    '.bp-set input,.bp-set select,.bp-set textarea{background:var(--bg-2);color:var(--text);border:1px solid var(--line);border-radius:6px;padding:8px;font:inherit;font-size:14px;width:100%}',
    '.bp-quick{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}',
    '#bpStatusBar{display:inline-flex;gap:10px;align-items:center;padding:4px 12px;border:1px solid var(--line);border-radius:999px;font-size:13px;color:var(--muted);margin-left:8px;white-space:nowrap}',
    '.btn.primary{background:var(--accent)!important;border-color:var(--accent-dim)!important;color:#1c1408!important}',
    '.btn.primary:hover{filter:brightness(1.12)}',
    'a{color:var(--accent)}',
    '.nav-item.active{background:color-mix(in srgb,var(--accent) 22%,transparent)!important;border-color:color-mix(in srgb,var(--accent) 45%,transparent)!important;color:var(--accent)!important}',
    '.logo-mark,.brand-mark{background:var(--accent)!important}',
    '.card h3 .dot{background:var(--accent)!important}',
    'input:focus,select:focus,textarea:focus{border-color:var(--accent)!important;outline-color:color-mix(in srgb,var(--accent) 55%,transparent)!important}',
    '::selection{background:color-mix(in srgb,var(--accent) 45%,transparent)}',
    '@media(max-width:760px){#bpStatusBar{display:none}.bp-grid{grid-template-columns:1fr}}',
  ].join('');
  document.head.appendChild(css);

  /* ---------- 插件行为 ---------- */
  var THEMES = { torch: '#e9a13b', slime: '#57c84b', mana: '#4aa8e0', corrupt: '#9b6dd6', crimson: '#e04a5a' };
  function applyTheme() {
    var p = plugin('theme');
    var c = p && p.enabled ? THEMES[p.values.color] : null;
    var vars = ['--accent', '--gold', '--accent-dim', '--warn'];
    if (c) { vars.forEach(function (v) { document.body.style.setProperty(v, c); document.documentElement.style.setProperty(v, c); }); }
    else { vars.forEach(function (v) { document.body.style.removeProperty(v); document.documentElement.style.removeProperty(v); }); }
  }

  function pollPlayers() {
    if (document.hidden) return; // 后台不轮询，回前台下一轮补
    var alertP = plugin('online-alert');
    var statusP = plugin('statusbar');
    if ((!alertP || !alertP.enabled) && (!statusP || !statusP.enabled)) return;
    api('/api/players').then(function (r) {
      var players = (r && r.data && r.data.players) || [];
      var names = players.map(function (x) { return x.nickname || x.name || x.username || ''; }).filter(Boolean);
      if (alertP && alertP.enabled) {
        if (knownPlayers) {
          names.filter(function (n) { return knownPlayers.indexOf(n) < 0; }).forEach(function (n) {
            toast('🔔 有人上线', n + ' 进入了服务器');
            if (alertP.values.sound === 'on') { try { new Audio('data:audio/wav;base64,UklGRl9vT19XQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YU' ).play(); } catch (e) {} }
          });
        }
        knownPlayers = names;
      }
      if (statusP && statusP.enabled) paintStatus(names.length);
    });
  }
  function paintStatus(count) {
    var bar = document.getElementById('bpStatusBar');
    if (!bar) {
      var right = document.querySelector('.topbar-right');
      if (!right) return;
      bar = document.createElement('span'); bar.id = 'bpStatusBar';
      right.insertBefore(bar, right.firstChild);
    }
    api('/api/state').then(function (r) {
      var st = (r && r.status) || {};
      var world = st.world || (r && r.world && r.world.name) || '';
      bar.textContent = '📌 ' + (world ? world + ' · ' : '') + '在线 ' + count + (st.port ? ' · 端口 ' + st.port : '');
    });
  }
  function applyPolling() {
    if (timers.alert) clearInterval(timers.alert);
    knownPlayers = null;
    pollPlayers();
    timers.alert = setInterval(pollPlayers, 20000);
    var statusP = plugin('statusbar');
    if (!statusP || !statusP.enabled) { var b = document.getElementById('bpStatusBar'); if (b) b.remove(); }
  }
  function applyAll() { applyTheme(); applyPolling(); }

  /* ---------- 插件页渲染（声明式设置） ---------- */
  function settingHtml(p, s) {
    var v = p.values[s.key];
    if (s.type === 'select') {
      return '<label>' + esc(s.label) + '<select data-bp-set="' + esc(s.key) + '">' +
        s.options.map(function (o) { return '<option value="' + esc(o.value) + '"' + (o.value === v ? ' selected' : '') + '>' + esc(o.label) + '</option>'; }).join('') + '</select></label>';
    }
    if (s.type === 'textarea') return '<label>' + esc(s.label) + '<textarea rows="4" data-bp-set="' + esc(s.key) + '">' + esc(v) + '</textarea></label>';
    return '<label>' + esc(s.label) + '<input type="' + (s.type === 'number' ? 'number' : 'text') + '" data-bp-set="' + esc(s.key) + '" value="' + esc(v) + '" placeholder="' + esc(s.placeholder || '') + '"></label>';
  }
  function cardHtml(p) {
    var extra = '';
    if (p.id === 'quickcmd' && p.enabled) {
      extra = '<div class="bp-quick">' + String(p.values.commands || '').split('\n').map(function (c) { return c.trim(); }).filter(Boolean)
        .map(function (c) { return '<button class="btn small" data-bp-cmd="' + esc(c) + '">' + esc(c) + '</button>'; }).join('') + '</div>';
    }
    if (p.id === 'broadcast' && p.enabled) extra = '<div class="bp-quick"><button class="btn small" data-bp-bcast="1">立即发一次</button></div>';
    return '<div class="bp-card" data-bp-card="' + esc(p.id) + '">' +
      '<div class="bp-head"><span>' + esc(p.icon || '🧩') + '</span><b>' + esc(p.name) + '</b>' +
      '<span class="mini muted">v' + esc(p.version) + '</span>' +
      '<label class="bp-switch"><input type="checkbox" data-bp-toggle="' + esc(p.id) + '"' + (p.enabled ? ' checked' : '') + '><i></i></label></div>' +
      '<div class="mini muted" data-u="u15">' + esc(p.description) + '</div>' +
      '<div class="mini muted">作者：' + esc(p.author || '') + (p.enabled ? ' · <span data-u="u118">已启用</span>' : ' · 已停用') + '</div>' +
      (p.settings && p.settings.length ? '<div class="bp-set">' + p.settings.map(function (s) { return settingHtml(p, s); }).join('') +
        '<button class="btn small" data-bp-save="' + esc(p.id) + '">保存设置</button></div>' : '') +
      extra + '</div>';
  }
  function renderInto(box) {
    box.innerHTML = '<h3><span class="dot"></span>内置插件 <span class="sub">开关即时生效，设置保存后应用</span></h3>' +
      '<div class="bp-grid">' + state.list.map(cardHtml).join('') + '</div>';
  }
  function bind(box) {
    if (box.dataset.bpBound) return;
    box.dataset.bpBound = '1';
    box.addEventListener('change', function (e) {
      var t = e.target.closest('[data-bp-toggle]');
      if (!t) return;
      api('/api/builtin-plugins/toggle', { id: t.dataset.bpToggle, enabled: t.checked }).then(function (r) {
        if (r.ok) { state.list = r.list; applyAll(); renderInto(box); toast('插件' + (t.checked ? '已启用' : '已停用'), ''); }
      });
    });

    box.addEventListener('input', function (e) {
      var inp = e.target.closest('[data-bp-set]'); if (!inp) return;
      var card = inp.closest('[data-bp-card]'); if (!card) return;
      var id = card.dataset.bpCard;
      if (id !== 'theme') return;
      var p = plugin(id); if (!p) return;
      var values = {};
      card.querySelectorAll('[data-bp-set]').forEach(function (i) { values[i.dataset.bpSet] = i.value; });
      p.values = Object.assign({}, p.values, values);
      applyTheme();
    });
    box.addEventListener('click', function (e) {
      var save = e.target.closest('[data-bp-save]');
      if (save) {
        var card = save.closest('[data-bp-card]');
        var values = {};
        card.querySelectorAll('[data-bp-set]').forEach(function (i) { values[i.dataset.bpSet] = i.value; });
        api('/api/builtin-plugins/settings', { id: save.dataset.bpSave, values: values }).then(function (r) {
          if (r.ok) { state.list = r.list; applyAll(); renderInto(box); toast('设置已保存', ''); }
          else toast('保存失败', r.error || '');
        });
        return;
      }
      var cmd = e.target.closest('[data-bp-cmd]');
      if (cmd) {
        cmd.disabled = true;
        api('/api/cmd', { cmd: cmd.dataset.bpCmd }).then(async function (r) {
          if (!r.ok && r.data && r.data.needConfirm && typeof window.confirmDialog === 'function') {
            const ok = await window.confirmDialog({ title: '危险命令', body: String(r.error || cmd.dataset.bpCmd).replace(/</g, '&lt;'), okText: '确认执行' });
            if (ok) r = await api('/api/cmd', { cmd: cmd.dataset.bpCmd, confirmDanger: true });
          }
          cmd.disabled = false;
          toast(r.ok ? '命令已发送' : '发送失败', cmd.dataset.bpCmd + (r.ok ? '' : '：' + (r.error || '')));
        });
        return;
      }
      if (e.target.closest('[data-bp-bcast]')) {
        var p = plugin('broadcast');
        api('/api/broadcast', { msg: p.values.message }).then(function (r) { toast(r.ok ? '广播已发送' : '发送失败', r.error || ''); });
      }
    });
  }
  function ensureBox() {
    var anchor = document.getElementById('panelPluginCard');
    if (!anchor || document.getElementById('builtinPluginCard')) return;
    var box = document.createElement('div');
    box.className = 'card'; box.id = 'builtinPluginCard'; box.style.marginTop = '16px';
    anchor.parentNode.insertBefore(box, anchor);
    renderInto(box); bind(box);
  }

  var lastSig = '';
  function load() {
    if (document.hidden) return;
    api('/api/builtin-plugins').then(function (r) {
      if (!r.ok) return;
      state.list = r.list || [];
      /* 每分钟刷新清单只为同步开关；签名没变就别重置轮询，
         否则上线提醒的已知名单每分钟清零、状态条闪烁 */
      var sig = state.list.map(function (p) { return p.id + ':' + (p.enabled ? 1 : 0) + ':' + JSON.stringify(p.values || {}); }).join('|');
      if (sig !== lastSig) { lastSig = sig; applyAll(); }
      ensureBox();
    });
  }
  new MutationObserver(function (muts) {
    if (!/plugins/.test(location.hash || '')) return; // 锚点只在插件页，别在每页扫新增节点
    for (var i = 0; i < muts.length; i++) for (var j = 0; j < muts[i].addedNodes.length; j++) {
      var n = muts[i].addedNodes[j];
      if (n.nodeType === 1 && (n.id === 'panelPluginCard' || (n.querySelector && n.querySelector('#panelPluginCard')))) { ensureBox(); return; }
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load); else load();
  setInterval(load, 60000);
})();
