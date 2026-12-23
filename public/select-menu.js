/* select-menu.js — 全站下拉自定义菜单
 * 原生 <select> 保留在 DOM 里做数据层（value / change 事件 / 表单语义不变），
 * 界面换成圆角触发器 + 分组菜单（optgroup 显示为分组标题），不再弹浏览器原生下拉。
 * 动态渲染的 select 由 MutationObserver 自动接管；程序改 value / options 会同步触发器文案。
 */
(function () {
  'use strict';
  if (window.__cselInstalled) return;
  window.__cselInstalled = true;

  var openState = null; // { sel, wrap, trigger, menu }
  var seq = 0;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function optText(o) { return o ? String(o.textContent || '').replace(/\s+/g, ' ').trim() : ''; }
  function stateDot(text) {
    if (/运行中|running/i.test(text)) return '<i class="csel-dot on"></i>';
    if (/已停止|未开启|stopped|offline/i.test(text)) return '<i class="csel-dot"></i>';
    return '';
  }

  function sync(sel) {
    var st = sel.__csel;
    if (!st) return;
    var cur = sel.options[sel.selectedIndex] || null;
    var label = optText(cur);
    if (st.label.textContent !== label) st.label.textContent = label;
    st.trigger.disabled = !!sel.disabled;
    st.wrap.classList.toggle('is-disabled', !!sel.disabled);
    var title = sel.getAttribute('title') || '';
    if (title) st.trigger.title = title; else st.trigger.removeAttribute('title');
    var aria = sel.getAttribute('aria-label') || title;
    if (aria) st.trigger.setAttribute('aria-label', aria);
  }

  function closeMenu(refocus) {
    if (!openState) return;
    var st = openState;
    openState = null;
    st.menu.remove();
    st.wrap.classList.remove('is-open');
    st.trigger.setAttribute('aria-expanded', 'false');
    if (refocus) st.trigger.focus();
  }

  function position(st) {
    var r = st.trigger.getBoundingClientRect();
    var vw = document.documentElement.clientWidth;
    var vh = document.documentElement.clientHeight;
    var width = Math.min(Math.max(r.width, 320), vw - 16);
    var left = Math.min(Math.max(8, r.left), Math.max(8, vw - width - 8));
    st.menu.style.width = width + 'px';
    st.menu.style.left = left + 'px';
    var below = vh - r.bottom - 12;
    var above = r.top - 12;
    var want = Math.min(st.menu.scrollHeight, 420);
    if (below >= Math.min(want, 220) || below >= above) {
      st.menu.style.top = (r.bottom + 8) + 'px';
      st.menu.style.maxHeight = Math.max(140, Math.min(420, below)) + 'px';
      st.menu.classList.remove('is-up');
    } else {
      st.menu.style.maxHeight = Math.max(140, Math.min(420, above)) + 'px';
      st.menu.style.top = Math.max(8, r.top - 8 - Math.min(want, Math.max(140, Math.min(420, above)))) + 'px';
      st.menu.classList.add('is-up');
    }
  }

  function buildMenu(sel, st) {
    var menu = document.createElement('div');
    menu.className = 'csel-menu';
    menu.id = 'csel-menu-' + (++seq);
    menu.setAttribute('role', 'listbox');
    var aria = sel.getAttribute('aria-label') || sel.getAttribute('title');
    if (aria) menu.setAttribute('aria-label', aria);
    var html = '';
    var idx = 0;
    function opt(o) {
      var my = idx++;
      var text = optText(o);
      var selNow = my === sel.selectedIndex;
      var dis = o.disabled || (o.parentNode && o.parentNode.disabled);
      return '<button type="button" class="csel-opt' + (selNow ? ' is-selected' : '') + '" role="option" aria-selected="' + selNow + '" data-idx="' + my + '"' + (dis ? ' disabled' : '') + '>' +
        stateDot(text) +
        '<span class="csel-opt-text">' + esc(text) + '</span>' +
        (selNow ? '<span class="csel-check">✓</span>' : '') +
        '</button>';
    }
    Array.prototype.forEach.call(sel.children, function (child) {
      if (child.tagName === 'OPTGROUP') {
        var inner = Array.prototype.map.call(child.children, function (o) { return o.tagName === 'OPTION' ? opt(o) : ''; }).join('');
        html += '<div class="csel-group"><div class="csel-group-head">' + esc(child.label || '') + '</div>' + inner + '</div>';
      } else if (child.tagName === 'OPTION') {
        html += opt(child);
      }
    });
    menu.innerHTML = html;
    menu.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('.csel-opt') : null;
      if (!btn || btn.disabled) return;
      choose(sel, st, Number(btn.getAttribute('data-idx')));
    });
    menu.addEventListener('keydown', function (e) { menuKey(e, sel, st); });
    return menu;
  }

  function choose(sel, st, idx) {
    var changed = sel.selectedIndex !== idx;
    sel.selectedIndex = idx;
    sync(sel);
    closeMenu(true);
    if (changed) {
      sel.dispatchEvent(new Event('input', { bubbles: true }));
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function focusOpt(menu, dir) {
    var opts = Array.prototype.slice.call(menu.querySelectorAll('.csel-opt:not(:disabled)'));
    if (!opts.length) return;
    var cur = opts.indexOf(document.activeElement);
    var next = cur < 0
      ? (menu.querySelector('.csel-opt.is-selected:not(:disabled)') || opts[0])
      : opts[Math.min(opts.length - 1, Math.max(0, cur + dir))];
    next.focus();
    next.scrollIntoView({ block: 'nearest' });
  }

  function menuKey(e, sel, st) {
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(true); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); focusOpt(st.menu, 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); focusOpt(st.menu, -1); }
    else if (e.key === 'Home') { e.preventDefault(); var f = st.menu.querySelector('.csel-opt:not(:disabled)'); if (f) f.focus(); }
    else if (e.key === 'End') { e.preventDefault(); var all = st.menu.querySelectorAll('.csel-opt:not(:disabled)'); if (all.length) all[all.length - 1].focus(); }
    else if (e.key === 'Tab') { closeMenu(false); }
  }

  function openMenu(sel, st) {
    if (sel.disabled) return;
    if (openState && openState.sel === sel) { closeMenu(true); return; }
    closeMenu(false);
    sync(sel);
    var menu = buildMenu(sel, st);
    document.body.appendChild(menu);
    st.menu = menu;
    openState = { sel: sel, wrap: st.wrap, trigger: st.trigger, menu: menu };
    st.wrap.classList.add('is-open');
    st.trigger.setAttribute('aria-expanded', 'true');
    st.trigger.setAttribute('aria-controls', menu.id);
    position(openState);
    var target = menu.querySelector('.csel-opt.is-selected:not(:disabled)') || menu.querySelector('.csel-opt:not(:disabled)');
    if (target) { target.focus({ preventScroll: true }); target.scrollIntoView({ block: 'nearest' }); }
  }

  function enhance(sel) {
    if (!sel || sel.__csel || sel.multiple) return;
    if (sel.hasAttribute('data-no-csel')) return;
    var size = Number(sel.getAttribute('size') || 0);
    if (size > 1) return;
    if (!sel.parentNode) return;

    var wrap = document.createElement('div');
    wrap.className = 'csel' + (sel.className ? ' ' + sel.className : '');
    if (sel.getAttribute('data-u')) wrap.setAttribute('data-u', sel.getAttribute('data-u'));
    sel.removeAttribute('data-u');

    var trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'csel-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.innerHTML = '<span class="csel-label"></span><span class="csel-chev" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></span>';

    sel.parentNode.insertBefore(wrap, sel);
    wrap.appendChild(trigger);
    wrap.appendChild(sel);
    sel.classList.add('csel-native');
    sel.setAttribute('tabindex', '-1');
    sel.setAttribute('aria-hidden', 'true');

    var st = { wrap: wrap, trigger: trigger, label: trigger.querySelector('.csel-label'), menu: null };
    sel.__csel = st;

    trigger.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      openMenu(sel, st);
    });
    trigger.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); openMenu(sel, st); }
    });
    sel.addEventListener('change', function () { sync(sel); });
    sel.addEventListener('input', function () { sync(sel); });

    /* 程序改 value / selectedIndex 时同步触发器文案 */
    ['value', 'selectedIndex'].forEach(function (prop) {
      var desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, prop);
      if (!desc || !desc.set || !desc.get) return;
      try {
        Object.defineProperty(sel, prop, {
          configurable: true,
          enumerable: true,
          get: function () { return desc.get.call(sel); },
          set: function (v) { desc.set.call(sel, v); sync(sel); }
        });
      } catch (err) { /* 忽略，MutationObserver 仍会兜底 */ }
    });

    sync(sel);
  }

  function scan(root) {
    if (!root) return;
    if (root.tagName === 'SELECT') enhance(root);
    if (root.querySelectorAll) root.querySelectorAll('select').forEach(enhance);
  }

  document.addEventListener('click', function (e) {
    if (openState && !openState.menu.contains(e.target) && !openState.wrap.contains(e.target)) closeMenu(false);
    var lab = e.target.closest ? e.target.closest('label[for]') : null;
    if (lab) {
      var target = document.getElementById(lab.getAttribute('for'));
      if (target && target.tagName === 'SELECT' && target.__csel && !target.disabled) {
        e.preventDefault();
        openMenu(target, target.__csel);
      }
    }
  }, true);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && openState) closeMenu(true);
  });
  window.addEventListener('resize', function () { if (openState) position(openState); });
  var scrollQueued = false;
  document.addEventListener('scroll', function (e) {
    if (!openState || scrollQueued) return;
    if (e.target && e.target.classList && e.target.classList.contains('csel-menu')) return;
    scrollQueued = true;
    requestAnimationFrame(function () { scrollQueued = false; if (openState) position(openState); });
  }, true);

  var queued = false;
  var scanRoots = new Set();
  new MutationObserver(function (muts) {
    muts.forEach(function (m) {
      /* 只扫新增子树里的 select：旧写法任何 DOM 变动都全文档 scan 一遍 */
      if (m.addedNodes) m.addedNodes.forEach(function (n) {
        if (n.nodeType === 1 && (n.tagName === 'SELECT' || (n.querySelector && n.querySelector('select')))) scanRoots.add(n);
      });
      var t = m.target;
      if (t && t.tagName === 'SELECT' && t.__csel) sync(t);
      if (t && (t.tagName === 'OPTION' || t.tagName === 'OPTGROUP')) {
        var s = t.closest ? t.closest('select') : null;
        if (s && s.__csel) sync(s);
      }
      if (m.type === 'attributes' && t && t.tagName === 'SELECT' && t.__csel) sync(t);
    });
    if (openState && !document.contains(openState.sel)) closeMenu(false);
    if (!scanRoots.size || queued) return;
    queued = true;
    requestAnimationFrame(function () {
      queued = false;
      var roots = Array.from(scanRoots); scanRoots.clear();
      roots.forEach(function (r) { if (r.isConnected) scan(r); });
    });
  }).observe(document.documentElement, {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ['disabled', 'title', 'aria-label', 'selected', 'label']
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { scan(document.body); });
  else scan(document.body);
})();
