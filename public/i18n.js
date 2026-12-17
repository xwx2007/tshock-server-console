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

  var lang = 'zh-CN';
  try { lang = localStorage.getItem(STORE_KEY) || 'zh-CN'; } catch (e) { lang = 'zh-CN'; }
  if (!LANGS.some(function (l) { return l.code === lang; })) lang = 'zh-CN';

  var MAX_KEY = 400;
  var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, NOSCRIPT: 1, CODE: 1, PRE: 1 };
  var ATTRS = ['title', 'placeholder', 'aria-label'];

  var touched = [];      // {node, src} 或 {el, attr, src}
  var suppress = false;  // 自己改 DOM 时不被 MutationObserver 当成外部变化
  var timer = null;

  var RULES = { tpl: [], prefix: [] };
  var EFFECTIVE = null;   // 合并「回退语言」后的有效字典
  var EFFECTIVE_FOR = '';

  /* 主语言（简中）不翻译；英文只查英文；繁体只查繁体。
     其余六种语言缺词条时先回退英文，再找不到才保留中文。 */
  function effectiveTable() {
    if (lang === 'zh-CN') return null;
    if (EFFECTIVE_FOR === lang) return EFFECTIVE;
    var base = DICT[lang] || {};
    if (lang === 'zh-TW' || lang === 'en') {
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
        try { RULES.tpl.push({ re: new RegExp('^' + src + '$'), val: v, n: ph.length }); } catch (e) {}
      } else if (k.charAt(0) === '*') {
        RULES.prefix.push({ k: k.slice(1), val: v });
      }
    });
    RULES.tpl.sort(function (a, b) { return b.re.source.length - a.re.source.length; });
    RULES.prefix.sort(function (a, b) { return b.k.length - a.k.length; });
  }

  function lookup(key) {
    var t = table();
    if (!t) return null;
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
    if (!root.querySelectorAll) return;
    var els = root.querySelectorAll('[title],[placeholder],[aria-label]');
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

  /* 改 DOM 期间压住 MutationObserver；MutationObserver 的回调是微任务，
     在本轮同步代码之后的第一个微任务里触发，所以用 Promise 微任务再放开。 */
  function silent(fn) {
    suppress = true;
    try { fn(); } finally {
      Promise.resolve().then(function () { suppress = false; });
    }
  }

  var titleSrc = null;   // <title> 是中文原文，切换语言时要从这里还原

  function scan(root) {
    if (!table()) return;
    var target = root && root.nodeType === 1 ? root : document.body;
    if (!target) return;
    silent(function () {
      scanText(target);
      scanAttrs(target);
      if (target === document.body) {
        if (titleSrc === null) titleSrc = document.title;
        var tv = lookup((titleSrc || '').trim());
        if (tv && tv !== document.title) document.title = tv;
      }
    });
  }

  function restore() {
    silent(function () {
      for (var i = 0; i < touched.length; i++) {
        var t = touched[i];
        try {
          if (t.node) t.node.nodeValue = t.src;
          else if (t.el) t.el.setAttribute(t.attr, t.src);
        } catch (e) { /* 节点已被替换，忽略 */ }
      }
      touched.length = 0;
      if (titleSrc !== null) document.title = titleSrc;
    });
  }

  function rescanAll() {
    restore();
    scan(document.body);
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
    /* 先把 DOM 还原成中文原文，再按新语言扫一遍。
       顺序不能反：反了就是拿旧语言的文本去查新语言的字典，什么都查不到，
       所以以前切完语言必须刷新一次才生效。 */
    restore();
    lang = code;
    try { localStorage.setItem(STORE_KEY, lang); } catch (e) { /* 隐私模式 */ }
    document.documentElement.lang = lang;
    compileRules();
    scan(document.body);
    refreshUI();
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
    compileRules();
    if (lang !== 'zh-CN') scan(document.body);

    var mo = new MutationObserver(function () {
      if (suppress) return;
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (document.querySelector('#langBtn') === null) buildUI();
        scan(document.body);
      }, 120);
    });
    if (document.body) mo.observe(document.body, { childList: true, subtree: true, characterData: true });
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
