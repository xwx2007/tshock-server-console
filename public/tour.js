'use strict';

/**
 * 新手引导 —— 一步一步指给你看，说人话。
 * 只做三件事：把目标元素高亮出来、旁边弹一句话、告诉你怎么关。
 * 规则：可跳过、可重看（右上角「新手引导」），看过一次就不再自动弹。
 */
(function () {
  const KEY = 'plazaTourDone';

  const STEPS = [
    {
      sel: '#nav',
      title: '左边这一列 = 全部功能',
      text: '总览、世界、玩家、文件备份、服务器库……点哪个进哪个。点错了也不要紧，不会弄坏服务器。'
    },
    {
      sel: '.nav-item[data-route="console"]',
      title: '「总控制台」平时用得最多',
      text: '启动 / 停止服务器、看输出、敲命令、管进服的人，都在这一页。'
    },
    {
      sel: '.srv-chips',
      title: '一张卡片 = 一台服务器',
      text: '点一下卡片，下面所有东西（进程、世界、命令、名单）都会跟着切成这一台。绿灯亮着就是它在跑。'
    },
    {
      sel: '#srvAdd',
      title: '想再开一台，点这里',
      text: '三步：选类型（TShock / 原版）→ 选版本（从服务器库挑，或者现场下载）→ 起名字和端口。端口冲突会自动避开。'
    },
    {
      sel: '#netBar',
      title: '「能不能联机」——朋友连不上先看这里',
      text: '它告诉你：端口在不在听、系统防火墙放没放、是不是云服务器（云的那台还得去控制台开安全组）。没放行的点「放行这个端口」，会弹一次系统授权，点「是」就行。'
    },
    {
      sel: '#procCard',
      title: '启动 / 停止 / 新建世界',
      text: '选好世界点「启动选中世界」，服务端要回答的那串菜单面板替你答。想自己敲就点「开黑窗口」。'
    },
    {
      sel: '#srvOut',
      title: '服务器输出：它说的话都在这',
      text: '谁进来了、谁被踢了、存档成功没有，全在这滚动。下面那行输入框可以直接给服务器敲命令，比如 save。'
    },
    {
      sel: '#tAccCard',
      title: '进服密码与准入',
      text: '设密码、拉白名单 / 黑名单、自动踢人。点一下标题就展开，平时收起来不占地。这份名单只对当前这台生效。'
    },
    {
      sel: '.nav-item[data-route="library"]',
      title: '服务器库：一套服务端文件登记一次',
      text: '同一个版本可以给好几台实例共用（世界各写各的）。扫描、手填路径、按版本号一键下载，三条路都能入库。'
    },
    {
      sel: '#tourBtn',
      title: '忘了就点这里再看一遍',
      text: '右上角这个「新手引导」随时能重开。现在开始用吧——先去「总控制台」把你的服务器点起来。'
    }
  ];

  let steps = [];
  let idx = 0;
  let mask = null;
  let hole = null;
  let tip = null;

  function build() {
    if (mask) return;
    mask = document.createElement('div');
    mask.className = 'tour-mask';
    hole = document.createElement('div');
    hole.className = 'tour-hole';
    tip = document.createElement('div');
    tip.className = 'tour-tip';
    tip.innerHTML = `
      <div class="tour-tip-head">
        <b id="tourTitle"></b>
        <span id="tourStep" class="tour-step"></span>
        <button class="tour-x" type="button" id="tourClose" title="关闭新手引导（Esc）" aria-label="关闭新手引导">×</button>
      </div>
      <div class="tour-tip-text" id="tourText"></div>
      <div class="tour-tip-actions">
        <button class="tour-skip" type="button" id="tourSkip">跳过，我知道了</button>
        <span class="tour-spacer"></span>
        <button class="btn small ghost" type="button" id="tourPrev">上一步</button>
        <button class="btn small primary" type="button" id="tourNext">下一步</button>
      </div>`;
    document.body.appendChild(mask);
    document.body.appendChild(hole);
    document.body.appendChild(tip);

    mask.addEventListener('click', (e) => e.stopPropagation());
    tip.querySelector('#tourClose').addEventListener('click', close);
    tip.querySelector('#tourSkip').addEventListener('click', close);
    tip.querySelector('#tourPrev').addEventListener('click', () => go(idx - 1));
    tip.querySelector('#tourNext').addEventListener('click', () => {
      if (idx >= steps.length - 1) close();
      else go(idx + 1);
    });
  }

  function visible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  }

  function place(el) {
    if (!tip) return;
    const pad = 6;
    const r = el.getBoundingClientRect();
    const top = Math.max(0, r.top - pad);
    const left = Math.max(0, r.left - pad);
    hole.style.top = top + 'px';
    hole.style.left = left + 'px';
    hole.style.width = Math.min(window.innerWidth - left, r.width + pad * 2) + 'px';
    hole.style.height = Math.min(window.innerHeight - top, r.height + pad * 2) + 'px';

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 12;
    const tw = Math.min(360, vw - 24);
    tip.style.width = tw + 'px';
    // 先定宽再读高度，句子换行后的真实高度才算得准
    const th = Math.min(tip.offsetHeight, vh - 24);

    // 目标比屏幕一半还高（侧栏、整块卡片）就别上下贴了，会顶出屏幕：
    // 这时放它旁边、纵向贴住它上部，保证整块提示框都在视口里
    const tall = r.height > vh * 0.55;
    let tipTop;
    let tipLeft;
    if (tall) {
      tipTop = Math.max(gap, Math.min(vh - th - gap, r.top + 24));
      const rightSide = r.right + gap;
      tipLeft = Math.max(gap, Math.min(vw - tw - gap, rightSide));
    } else {
      const below = r.bottom + gap;
      const above = r.top - gap - th;
      let useBelow = below + th <= vh - gap;
      if (!useBelow && above < gap) useBelow = true;
      tipTop = useBelow ? below : above;
      // 兜底：还是越界就贴边，绝不让按钮那一行被窗口切掉
      tipTop = Math.max(gap, Math.min(tipTop, vh - th - gap));
      const centerX = r.left + r.width / 2;
      tipLeft = Math.max(gap, Math.min(vw - tw - gap, centerX - tw / 2));
      tip.classList.toggle('is-below', useBelow);
    }
    if (tall) tip.classList.remove('is-below');
    tip.style.top = tipTop + 'px';
    tip.style.left = tipLeft + 'px';
  }

  // 窄屏（手机 / 小窗口）侧栏是收起的抽屉，讲侧栏里的条目之前先把它拉开
  function maybeOpenNav(el, done) {
    const nav = document.querySelector('#nav');
    const toggle = document.querySelector('#navToggle');
    const inNav = nav && el && (el === nav || nav.contains(el));
    if (!inNav) return done();
    const r = nav.getBoundingClientRect();
    const offscreen = r.right <= 4 || r.left < -4;
    if (offscreen && toggle && getComputedStyle(toggle).display !== 'none') {
      toggle.click();
      return setTimeout(done, 280);
    }
    done();
  }

  function go(i, dir) {
    if (!tip || !steps.length) return;
    const step = dir === -1 ? -1 : 1;
    if (i < 0) i = 0;
    if (i > steps.length - 1) i = steps.length - 1;
    idx = i;
    const st = steps[idx];
    const el = document.querySelector(st.sel);
    if (!el) {
      // 这一步要讲的东西这页没有（比如当前是原版服、没有 TShock 准入卡），直接跳过去
      const next = i + step;
      if (next < 0 || next > steps.length - 1) return close();
      return go(next, dir);
    }
    tip.querySelector('#tourTitle').textContent = st.title;
    tip.querySelector('#tourText').textContent = st.text;
    tip.querySelector('#tourStep').textContent = idx + 1 + ' / ' + steps.length;
    tip.querySelector('#tourPrev').style.visibility = idx === 0 ? 'hidden' : 'visible';
    tip.querySelector('#tourNext').textContent = idx === steps.length - 1 ? '开始用' : '下一步';
    maybeOpenNav(el, () => {
      if (!tip) return;
      const r = el.getBoundingClientRect();
      if (r.top < 40 || r.bottom > window.innerHeight - 40) {
        try {
          el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        } catch {
          el.scrollIntoView();
        }
      }
      // 等滚动/重排落地再定位
      setTimeout(() => { if (tip) place(el); }, 60);
    });
  }

  function onResize() {
    const st = steps[idx];
    const el = st && document.querySelector(st.sel);
    if (el) place(el);
  }

  function close() {
    localStorage.setItem(KEY, '1');
    if (mask) mask.remove();
    if (hole) hole.remove();
    if (tip) tip.remove();
    mask = hole = tip = null;
    window.removeEventListener('resize', onResize);
    window.removeEventListener('scroll', onResize, true);
    document.removeEventListener('keydown', onKey);
  }

  function onKey(e) {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowRight') go(idx + 1, 1);
    else if (e.key === 'ArrowLeft') go(idx - 1, -1);
  }

  function start(opts) {
    if (mask) return;
    // 引导讲的是总控制台，先把页面切过去；切完等它渲染好再开始
    const hash = (location.hash || '').replace(/^#\/?/, '').split('?')[0] || 'console';
    if (hash !== 'console') {
      location.hash = '#/console';
      waitThenRun();
      return;
    }
    run();
  }

  function waitThenRun(tries) {
    const n = tries == null ? 0 : tries;
    if (document.querySelector('#srvChips')) return run();
    if (n > 25) return run(); // 5 秒还没出来就带着现有的东西讲
    setTimeout(() => waitThenRun(n + 1), 200);
  }

  function run() {
    // 侧栏收成图标条时先展开，不然第 1 步是「指着一条 68px 的窄边讲全部功能」
    const appEl = document.querySelector('#app');
    const cbtn = document.querySelector('#navCollapse');
    if (appEl && appEl.classList.contains('nav-collapsed') && cbtn && getComputedStyle(cbtn).display !== 'none') {
      cbtn.click();
    }
    build();
    steps = STEPS.filter((s) => document.querySelector(s.sel));
    // 绝不让用户「看着屏幕外框」：侧栏收起时，第一步改讲左上角的 ☰
    const nav = document.querySelector('#nav');
    const toggle = document.querySelector('#navToggle');
    if (nav && toggle && getComputedStyle(toggle).display !== 'none' && nav.getBoundingClientRect().right <= 4) {
      const i = steps.findIndex((s) => s.sel === '#nav');
      if (i >= 0) {
        steps[i] = {
          sel: '#navToggle',
          title: '左上角 ☰ = 全部功能',
          text: '窗口窄的时候左边那一列收起来了，点这个按钮展开：总览、世界、玩家、文件备份、服务器库都在里面。点错了也不要紧，不会弄坏服务器。'
        };
      }
    }
    if (!steps.length) {
      close();
      return;
    }
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onResize, true);
    document.addEventListener('keydown', onKey);
    go(0, 1);
    // 页面懒加载的元素（体检条）晚一点到位，重算两次
    setTimeout(() => { if (tip) go(idx, 1); }, 800);
  }

  window.PlazaTour = {
    start,
    close,
    /** 侧栏收起/展开、窗口变化后重新贴一次高亮框 */
    __reflow() {
      if (!tip) return;
      const st = steps[idx];
      const el = st && document.querySelector(st.sel);
      if (el) place(el);
    },
    /** 没看过就自动弹一次；命令行 / 设置里想强制也可以传 true */
    maybeStart(force) {
      if (!force && localStorage.getItem(KEY)) return;
      setTimeout(() => {
        // 用户已经点去别的栏目了就别把人拽回总控制台，下次打开再讲
        const h = (location.hash || '').replace(/^#\/?/, '').split('?')[0];
        if (!force && h && h !== 'console') return;
        start();
      }, 900);
    },
    seen() {
      return !!localStorage.getItem(KEY);
    }
  };
})();
