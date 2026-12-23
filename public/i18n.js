/* 面板多语言（i18n）
 *
 * 做法：不改 app.js 里上千处模板字符串，而是以「中文原文」为键查字典，
 * 在 DOM 上就地替换文本节点和 title / placeholder / aria-label。
 * 好处：静态 HTML 和 JS 动态生成的文案用同一份字典，加语言只要多一个 dict 文件。
 * 代价：带变量的句子（如「已运行 3 小时」）匹配不上，会保留中文。
 */
(function () {
  'use strict';

  var STORE_KEY = 'plazaLang';

  var LANGS = [
    { code: 'zh-CN', name: '简体中文' },
    { code: 'zh-TW', name: '繁體中文' },
    { code: 'en', name: 'English' },
    { code: 'ru', name: 'Русский' },
    { code: 'es', name: 'Español' },
    { code: 'fr', name: 'Français' },
    { code: 'de', name: 'Deutsch' },
    { code: 'pt', name: 'Português' },
    { code: 'ko', name: '한국어' },
    { code: 'vi', name: 'Tiếng Việt' }
  ];

  var DICT = window.PlazaI18N_DICT || {};
  window.PlazaI18N_DICT = DICT;

  /* 语言包懒加载：简中是原文，不需要任何字典；切到其他语言时才按序加载。
     以前 index.html 一次性 defer 全部 14 个语言包（约 1.15MB），简中用户全浪费。 */
  var DICT_FILES = [
    '/i18n-a.js?v=1','/i18n-b.js?v=1','/i18n-c.js?v=1','/i18n-d.js?v=1',
    '/i18n-e.js?v=1','/i18n-f.js?v=1','/i18n-g.js?v=1','/i18n-h.js?v=1',
    '/i18n-i.js?v=1','/i18n-j.js?v=2','/i18n-k.js?v=4','/i18n-l.js?v=2',
    '/i18n-m.js?v=2','/i18n-n.js?v=3','/i18n-o.js?v=3','/i18n-p.js?v=1','/i18n-q.js?v=2','/i18n-r.js?v=1','/i18n-s.js?v=1','/i18n-t.js?v=1','/i18n-u.js?v=1','/i18n-v.js?v=2','/i18n-w.js?v=1','/i18n-x.js?v=1','/i18n-y.js?v=1','/i18n-z.js?v=2'
  ];
  var dictsLoaded = false;
  var dictsLoading = null;
  function loadDicts() {
    if (dictsLoaded) return Promise.resolve();
    if (dictsLoading) return dictsLoading;
    /* 26 个语言包并行下载、按插入顺序执行（async=false 保证后包覆盖先包的顺序不变）；
       旧写法串行链式加载，非简中用户首屏要等 26 个往返。 */
    dictsLoading = Promise.all(DICT_FILES.map(function (src) {
      return new Promise(function (resolve) {
        var sc = document.createElement('script');
        sc.async = false;
        sc.src = src;
        sc.onload = resolve;
        sc.onerror = resolve;
        document.head.appendChild(sc);
      });
    })).then(function () {
      dictsLoaded = true;
      EFFECTIVE = null; EFFECTIVE_FOR = '';
    });
    return dictsLoading;
  }

  var lang = 'zh-CN';
  try { lang = localStorage.getItem(STORE_KEY) || 'zh-CN'; } catch (e) { lang = 'zh-CN'; }
  if (!LANGS.some(function (l) { return l.code === lang; })) lang = 'zh-CN';

  var MAX_KEY = 400;
  var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, NOSCRIPT: 1, CODE: 1, PRE: 1 };
  var ATTRS = ['title', 'placeholder', 'aria-label'];

  var touched = [];      // {node, src} 或 {el, attr, src}
  var mo = null;         // MutationObserver
  var pending = null;    // 待扫描的根节点集合（增量）
  var flushQueued = false;

  var RULES = { tpl: [], prefix: [] };
  var EFFECTIVE = null;   // 合并「回退语言」后的有效字典
  var EFFECTIVE_FOR = '';

  /* 主语言（简中）不翻译；其他语言以自己词库为准，
     缺词条时回退英文（避免缺翻译时又跳回中文），英文本身直接用自己的。 */
  function effectiveTable() {
    if (lang === 'zh-CN') return null;
    if (EFFECTIVE_FOR === lang) return EFFECTIVE;
    var base = DICT[lang] || {};
    if (lang === 'en') {
      EFFECTIVE = base;
    } else {
      var merged = {};
      var en = DICT.en || {};
      var k;
      for (k in en) if (Object.prototype.hasOwnProperty.call(en, k)) merged[k] = en[k];
      for (k in base) if (Object.prototype.hasOwnProperty.call(base, k)) merged[k] = base[k];
      EFFECTIVE = merged;
    }
    EFFECTIVE_FOR = lang;
    return EFFECTIVE;
  }

  function table() {
    return effectiveTable();
  }

  function escRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /* 规则：
   *   key 含 {n}（数字）或 {s}（任意文字） -> 模板，例：'{n} 端口'、'剩余 {s}'
   *   key 以 * 开头 -> 前缀替换，例：'*本机 '
   */
  function compileRules() {
    if (typeof lookupCache !== 'undefined' && lookupCache) lookupCache.clear();
    RULES.tpl = [];
    RULES.prefix = [];
    var t = table();
    EFFECTIVE = t;
    if (!t) return;
    Object.keys(t).forEach(function (k) {
      var v = t[k];
      if (typeof v !== 'string' || !v) return;
      if (k.indexOf('{n}') >= 0 || k.indexOf('{s}') >= 0) {
        var parts = k.split(/\{n\}|\{s\}/);
        var ph = k.match(/\{n\}|\{s\}/g) || [];
        var src = '';
        for (var i = 0; i < parts.length; i++) {
          src += escRe(parts[i]);
          if (i < ph.length) src += ph[i] === '{n}' ? '(\\d+(?:\\.\\d+)?)' : '([\\s\\S]+?)';
        }
        try { RULES.tpl.push({ re: new RegExp('^' + src + '$'), val: v, n: ph.length, lit: k.replace(/\{n\}|\{s\}/g, '').length }); } catch (e) {}
      } else if (k.charAt(0) === '*') {
        RULES.prefix.push({ k: k.slice(1), val: v });
      }
    });
    RULES.tpl.sort(function (a, b) { return (b.lit - a.lit) || (b.re.source.length - a.re.source.length); });
    RULES.prefix.sort(function (a, b) { return b.k.length - a.k.length; });
  }

  var lookupCache = new Map();
  function lookup(key) {
    var t = table();
    if (!t) return null;
    /* 动态文案每轮轮询都重查：模板正则逐条试很贵，结果缓存（切语言时清空） */
    if (lookupCache.has(key)) return lookupCache.get(key);
    var out = lookupUncached(key, t);
    if (lookupCache.size > 3000) lookupCache.clear();
    lookupCache.set(key, out);
    return out;
  }
  function lookupUncached(key, t) {
    var exact = t[key];
    if (typeof exact === 'string' && exact) return exact;
    /* 文案里夹着换行和缩进时，折叠空白再查一次 */
    var norm = key.replace(/\s+/g, ' ');
    if (norm !== key) {
      exact = t[norm];
      if (typeof exact === 'string' && exact) return exact;
    }

    for (var i = 0; i < RULES.tpl.length; i++) {
      var m = RULES.tpl[i].re.exec(key) || (norm !== key ? RULES.tpl[i].re.exec(norm) : null);
      if (m) {
        var out = RULES.tpl[i].val;
        for (var g = 1; g < m.length; g++) {
          var cap = m[g];
          /* 捕获到的片段如果本身是词典里的词（如默认实例名、相对时间），也顺手翻掉 */
          var inner = t[cap];
          if (typeof inner !== 'string' || !inner) {
            for (var k = 0; k < RULES.tpl.length; k++) {
              var mm = RULES.tpl[k].re.exec(cap);
              if (mm) {
                var sub = RULES.tpl[k].val;
                for (var h = 1; h < mm.length; h++) {
                  (function (v) { sub = sub.replace(/\{n\}|\{s\}/, function () { return v; }); })(mm[h]);
                }
                inner = sub;
                break;
              }
            }
          }
          (function (v) { out = out.replace(/\{n\}|\{s\}/, function () { return v; }); })(typeof inner === 'string' && inner ? inner : cap);
        }
        return out;
      }
    }
    for (var j = 0; j < RULES.prefix.length; j++) {
      var p = RULES.prefix[j];
      if (p.k && key.indexOf(p.k) === 0 && key.length > p.k.length) {
        return p.val + key.slice(p.k.length);
      }
    }
    return null;
  }

  function keepSpace(raw, key, val) {
    var i = raw.indexOf(key);
    if (i < 0) return val;
    return raw.slice(0, i) + val + raw.slice(i + key.length);
  }

  function scanText(root) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var node;
    while ((node = walker.nextNode())) {
      var parent = node.parentNode;
      if (!parent) continue;
      if (SKIP_TAGS[parent.nodeName]) continue;
      if (parent.closest && parent.closest('[data-i18n-skip]')) continue;
      var raw = node.nodeValue;
      if (!raw) continue;
      var key = raw.trim();
      if (!key || key.length > MAX_KEY) continue;
      var val = lookup(key);
      if (!val || val === key) continue;
      touched.push({ node: node, src: raw });
      node.nodeValue = keepSpace(raw, key, val);
    }
  }

  function scanAttrs(root) {
    if (!root) return;
    var sel = '[title],[placeholder],[aria-label]';
    var els = root.querySelectorAll ? Array.prototype.slice.call(root.querySelectorAll(sel)) : [];
    /* 新增的节点本身（如导航按钮/折叠标题）也有 title 等属性，querySelectorAll 不含自身，需单独补上 */
    if (root.nodeType === 1 && root.matches && root.matches(sel)) els.unshift(root);
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      for (var a = 0; a < ATTRS.length; a++) {
        var attr = ATTRS[a];
        var raw = el.getAttribute(attr);
        if (!raw) continue;
        var key = raw.trim();
        if (!key || key.length > MAX_KEY) continue;
        var val = lookup(key);
        if (!val || val === key) continue;
        touched.push({ el: el, attr: attr, src: raw });
        el.setAttribute(attr, keepSpace(raw, key, val));
      }
    }
  }

  var titleSrc = null;   // <title> 是中文原文，切换语言时要从这里还原

  function pruneTouched() {
    if (touched.length < 5000) return;
    var keep = [];
    for (var i = 0; i < touched.length; i++) {
      var t = touched[i];
      if ((t.node && t.node.isConnected) || (t.el && t.el.isConnected)) keep.push(t);
    }
    touched = keep;
  }

  /* 同步整页/子树扫描（启动与切换语言时使用）。
     扫描会改动 DOM，期间先断掉观察器，扫完再接上，避免自己的改动又触发一轮扫描。 */
  function scan(root) {
    if (!table()) return;
    var target = root && root.nodeType === 1 ? root : document.body;
    if (!target) return;
    if (mo) mo.disconnect();
    scanText(target);
    scanAttrs(target);
    if (target === document.body) {
      if (titleSrc === null) titleSrc = document.title;
      var tv = lookup((titleSrc || '').trim());
      if (tv && tv !== document.title) document.title = tv;
    }
    pruneTouched();
    if (mo) startObserver();
  }

  function restore() {
    for (var i = 0; i < touched.length; i++) {
      var t = touched[i];
      try {
        if (t.node && t.node.isConnected) t.node.nodeValue = t.src;
        else if (t.el && t.el.isConnected) t.el.setAttribute(t.attr, t.src);
      } catch (e) { /* 节点已被替换，忽略 */ }
    }
    touched = [];
    if (titleSrc !== null) document.title = titleSrc;
  }

  function rescanAll() {
    if (mo) mo.disconnect();
    restore();
    if (lang !== 'zh-CN') scan(document.body);
    if (mo) startObserver();
  }

  /* 增量扫描：只处理新插入/改动的节点，不再每次轮询都扫整页；
     用微任务调度，在浏览器绘制之前完成翻译，不会闪一下中文。 */
  function queueRoot(root) {
    if (!root || root.nodeType !== 1) return;
    if (!pending) pending = new Set();
    if (pending.size < 120) pending.add(root);
    else pending.add(document.body); // 改动太多时合并成一次整页扫描
  }

  function scheduleFlush() {
    if (flushQueued) return;
    flushQueued = true;
    Promise.resolve().then(flushPending);
  }

  function flushPending() {
    flushQueued = false;
    var roots = pending ? Array.from(pending) : [];
    pending = null;
    if (!table() || !roots.length) return;
    /* 扫描会改文本/属性，期间断开观察器，避免自己的改动又触发一轮扫描（自触发循环） */
    if (mo) mo.disconnect();
    /* 去掉被其他待扫根节点包含的子节点，避免重复扫描 */
    var list = [];
    for (var i = 0; i < roots.length; i++) {
      var r = roots[i];
      if (!r || !r.isConnected) continue;
      var covered = false;
      for (var j = 0; j < roots.length; j++) {
        var o = roots[j];
        if (o !== r && o && o.contains && o.contains(r)) { covered = true; break; }
      }
      if (!covered) list.push(r);
    }
    for (var k = 0; k < list.length; k++) {
      scanText(list[k]);
      scanAttrs(list[k]);
    }
    pruneTouched();
    if (mo) startObserver();
  }

  function onMutations(muts) {
    if (lang === 'zh-CN') return;
    for (var i = 0; i < muts.length; i++) {
      var m = muts[i];
      if (m.type === 'childList') {
        for (var j = 0; j < m.addedNodes.length; j++) {
          var n = m.addedNodes[j];
          if (n.nodeType === 1) queueRoot(n);
          else if (n.nodeType === 3 && n.parentNode && n.parentNode.nodeType === 1) queueRoot(n.parentNode);
        }
      } else if (m.type === 'characterData') {
        if (m.target && m.target.parentNode && m.target.parentNode.nodeType === 1) queueRoot(m.target.parentNode);
      } else if (m.type === 'attributes') {
        if (m.target && m.target.nodeType === 1) queueRoot(m.target);
      }
    }
    if (pending && pending.size) {
      scheduleFlush();
      if (document.querySelector('#langBtn') === null) buildUI();
    }
  }

  function startObserver() {
    if (!mo) mo = new MutationObserver(onMutations);
    if (document.body) {
      mo.observe(document.body, {
        childList: true, subtree: true, characterData: true,
        attributes: true, attributeFilter: ATTRS
      });
    }
  }

  /* ---------- 语言切换 UI ---------- */

  function currentName() {
    for (var i = 0; i < LANGS.length; i++) if (LANGS[i].code === lang) return LANGS[i].name;
    return '简体中文';
  }

  function shortName() {
    if (lang === 'zh-CN') return '简中';
    if (lang === 'zh-TW') return '繁中';
    return lang.toUpperCase();
  }

  function buildUI() {
    if (document.querySelector('#langBtn')) return;
    var right = document.querySelector('.topbar-right');
    if (!right) return;

    var wrap = document.createElement('div');
    wrap.className = 'lang-wrap';

    var btn = document.createElement('button');
    btn.className = 'btn ghost small';
    btn.id = 'langBtn';
    btn.type = 'button';
    btn.title = '界面语言';
    btn.setAttribute('aria-haspopup', 'true');
    btn.innerHTML = '<span class="lang-globe">🌐</span><span id="langLabel"></span><span class="lang-caret">▾</span>';

    var menu = document.createElement('div');
    menu.className = 'lang-menu';
    menu.hidden = true;

    LANGS.forEach(function (l) {
      var item = document.createElement('button');
      item.type = 'button';
      item.className = 'lang-item';
      item.dataset.code = l.code;
      item.textContent = l.name;
      item.addEventListener('click', function () {
        setLang(l.code);
        menu.hidden = true;
      });
      menu.appendChild(item);
    });

    btn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      menu.hidden = !menu.hidden;
    });
    document.addEventListener('click', function () { menu.hidden = true; });
    menu.addEventListener('click', function (ev) { ev.stopPropagation(); });

    wrap.appendChild(btn);
    wrap.appendChild(menu);

    var anchor = document.querySelector('#tourBtn');
    if (anchor && anchor.parentNode === right) right.insertBefore(wrap, anchor);
    else right.appendChild(wrap);

    refreshUI();
  }

  function refreshUI() {
    var label = document.querySelector('#langLabel');
    if (label) label.textContent = shortName();
    var btn = document.querySelector('#langBtn');
    if (btn) {
      var lbl = lookup('界面语言') || '界面语言';
      var colon = (lang === 'zh-CN' || lang === 'zh-TW') ? '：' : ': ';
      btn.title = lbl + colon + currentName();
    }
    var items = document.querySelectorAll('.lang-item');
    for (var i = 0; i < items.length; i++) {
      items[i].classList.toggle('active', items[i].dataset.code === lang);
    }
  }

  function setLang(code) {
    if (!LANGS.some(function (l) { return l.code === code; })) return;
    if (code !== 'zh-CN' && !dictsLoaded) {
      loadDicts().then(function () { setLang(code); });
      return;
    }
    if (mo) mo.disconnect();
    /* 先把 DOM 还原成中文原文，再按新语言扫一遍。
       顺序不能反：反了就是拿旧语言的文本去查新语言的字典，什么都查不到。 */
    restore();
    lang = code;
    try { localStorage.setItem(STORE_KEY, lang); } catch (e) { /* 隐私模式 */ }
    document.documentElement.lang = lang;
    compileRules();
    if (lang !== 'zh-CN') scan(document.body);
    refreshUI();
    if (mo) startObserver();
    try {
      document.dispatchEvent(new CustomEvent('plaza:lang', { detail: { lang: lang } }));
    } catch (e) { /* 老浏览器 */ }
    /* 侧栏收起后文字宽度会变，通知引导重排 */
    setTimeout(function () {
      try { if (window.PlazaTour && PlazaTour.__reflow) PlazaTour.__reflow(); } catch (e) {}
    }, 60);
  }

  /* ---------- 启动 ---------- */

  function boot() {
    document.documentElement.lang = lang;
    buildUI();
    if (lang !== 'zh-CN' && !dictsLoaded) {
      loadDicts().then(function () {
        compileRules();
        scan(document.body);
        refreshUI();
      });
    } else {
      compileRules();
      if (lang !== 'zh-CN') scan(document.body);
    }
    startObserver();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.PlazaI18N = {
    get lang() { return lang; },
    langs: LANGS,
    set: setLang,
    rescan: rescanAll,
    t: function (key) { return lookup(key) || key; }
  };
})();
