'use strict';

/**
 * 新手引导 —— 一步一步指给你看，说人话。
 * 只做三件事：把目标元素高亮出来、旁边弹一句话、告诉你怎么关。
 * 规则：可跳过、可重看（右上角「新手引导」），看过一次就不再自动弹。
 */
(function () {
  const KEY = 'plazaTourDone';

  // 基础 4 步，每步目标元素在对应页面真实存在；有远程机器且 SSH 没测通时，中间插入 SSH 步（分流）
  const SSH_STEP = {
    route: 'settings/remote', sel: '#remoteMachinesCard', task: 'ssh',
    title: '先配 SSH，才能管远程机器',
    text: '你有别的云服务器要管：每台填地址、生成密钥对把公钥加到目标机，再点「测试连接」，标签变「SSH 已测通」才算配好（已填未测通还管不了）。只管面板这台不用 SSH、本机不用填私钥。测通后点「我做完了，检查」。'
  };
  const STEPS = [
    {
      route: 'console', sel: '#nav',
      title: '先认路：左边 = 全部功能',
      text: '模型就三层：云服务器 → 它上面装的 TShock（一个 TShock 能同时跑多个世界）→ 世界。只管面板这台不用 SSH；要管别的云服务器，先配 SSH 并测通，没配只能管当前机器。接下来带你真做两件事：建一个世界、开启服务器。'
    },
    {
      route: 'createcmd', sel: '#createWorldCard', task: 'build',
      title: '第 1 件：建一个世界',
      text: '先在上面选云服务器，再选大小/难度、起个名（撞名会自动加序号），点「开始生成」就行，不用再确认。种子在「高级」里，不填就随机。生成要几分钟，建好后点「我做完了，检查」。'
    },
    {
      route: 'console', sel: '#consoleStatus', task: 'start',
      title: '第 2 件：开启服务器',
      text: '回到总控制台，顶部大按钮就是开/停当前世界：没开时点「▶ 开启」，开着时它变成停止（停止才会弹确认）。旁边「复制地址」把游戏地址发给朋友。绿灯亮后点「我做完了，检查」。'
    },
    {
      route: 'console', sel: '#tourBtn',
      title: '忘了就点这里再看一遍',
      text: '右上角「新手引导」随时重开。世界建好、服务器开起来，你已经会用了。发命令去「世界管理」页的命令框，先选世界再发。'
    }
  ];

  // 切页必须走返回守卫的程序跳转入口：直接改 location.hash 会触发 popstate，
  // 守卫误判成按返回键把引导关掉（第一步点「下一步」引导就消失）
  function navHash(route) {
    const h = '#/' + route;
    if (window.__plazaNavTo) window.__plazaNavTo(h);
    else location.hash = h;
  }

  let steps = [];
  let idx = 0;
  let mask = null;
  let hole = null;
  let tip = null;

  async function checkTask(kind) {
    if (kind === 'owner') {
      const r = await fetch('/api/owner/default').then((x) => x.json()).catch(() => null);
      return !!(r && r.configured);
    }
    if (kind === 'build') {
      try { if (localStorage.getItem('panelTourWorldBuilt')) return true; } catch {}
      const out = document.querySelector('#ccOut');
      return !!(out && /已建好|完成/.test(out.textContent || ''));
    }
    if (kind === 'ssh') {
      const r = await fetch('/api/remote-machines').then((x) => x.json()).catch(() => null);
      const remote = ((r && r.data && r.data.machines) || []).filter((m) => !m.local);
      if (!remote.length) return true;
      const stateOf = (m) => (['none', 'untested', 'ok'].includes(m.sshState) ? m.sshState : (m.host && m.hasKey ? 'untested' : 'none'));
      return remote.some((m) => stateOf(m) === 'ok');
    }
    if (kind === 'start') {
      const r = await fetch('/api/servers').then((x) => x.json()).catch(() => null);
      const list = (r && r.data && r.data.servers) || [];
      return list.some((x) => x.running);
    }
    return true;
  }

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
    tip.querySelector('#tourPrev').addEventListener('click', () => go(idx - 1, -1));
    tip.querySelector('#tourNext').addEventListener('click', async () => {
      const st = steps[idx];
      if (st && st.task && !st._passed) {
        const ok = await checkTask(st.task).catch(() => false);
        if (ok) { st._passed = true; }
        else if (!st._tried) {
          st._tried = true;
          tip.querySelector('#tourText').textContent = st.text + '（还没检测到完成：做完再点一次检查；暂时不想做就再点一次跳过这一步。）';
          tip.querySelector('#tourNext').textContent = '跳过这一步';
          return;
        }
      }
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
    const hash = (location.hash || '').replace(/^#\/?/, '').split('?')[0] || 'console';
    if (st.route && hash !== st.route) {
      navHash(st.route);
      let tries = 0;
      const waitEl = () => {
        if (!tip) return;
        if (document.querySelector(st.sel) || tries++ > 25) return go(idx, dir);
        setTimeout(waitEl, 200);
      };
      return setTimeout(waitEl, 250);
    }
    let el = document.querySelector(st.sel);
    if (el && !visible(el)) el = document.querySelector('#tourBtnSide') && visible(document.querySelector('#tourBtnSide')) ? document.querySelector('#tourBtnSide') : null;
    if (mask) mask.style.pointerEvents = st.task ? 'none' : '';
    if (!el) {
      const next = i + step;
      if (next < 0 || next > steps.length - 1) return close();
      return go(next, dir);
    }
    tip.querySelector('#tourTitle').textContent = st.title;
    tip.querySelector('#tourText').textContent = st.text;
    tip.querySelector('#tourStep').textContent = idx + 1 + ' / ' + steps.length;
    tip.querySelector('#tourPrev').style.visibility = idx === 0 ? 'hidden' : 'visible';
    tip.querySelector('#tourNext').textContent = idx === steps.length - 1 ? '开始用' : (st.task && !st._passed ? '我做完了，检查' : '下一步');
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
      navHash('console');
      waitThenRun();
      return;
    }
    run();
  }

  function waitThenRun(tries) {
    const n = tries == null ? 0 : tries;
    if (document.querySelector('#consoleStatus')) return run();
    if (n > 25) return run(); // 5 秒还没出来就带着现有的东西讲
    setTimeout(() => waitThenRun(n + 1), 200);
  }

  async function run() {
    // 侧栏收成图标条时先展开，不然第 1 步是「指着一条 68px 的窄边讲全部功能」
    const appEl = document.querySelector('#app');
    const cbtn = document.querySelector('#navCollapse');
    if (appEl && appEl.classList.contains('nav-collapsed') && cbtn && getComputedStyle(cbtn).display !== 'none') {
      cbtn.click();
    }
    steps = STEPS.slice();
    // SSH 分流：已经加了远程机器但还没一台测通，就在建世界之前先带去配 SSH；
    // 没加远程机器（只管本机）不插这步，不拿 SSH 打扰单机用户
    try {
      const r = await Promise.race([
        fetch('/api/remote-machines').then((x) => x.json()),
        new Promise((res) => setTimeout(() => res(null), 2500))
      ]);
      const remote = ((r && r.data && r.data.machines) || []).filter((m) => !m.local);
      const stateOf = (m) => (['none', 'untested', 'ok'].includes(m.sshState) ? m.sshState : (m.host && m.hasKey ? 'untested' : 'none'));
      if (remote.length && !remote.some((m) => stateOf(m) === 'ok')) steps.splice(1, 0, { ...SSH_STEP });
      else if (remote.length) steps[1] = { ...steps[1], text: steps[1].text + '（你的远程机器 SSH 已测通，可以直接选那台建。）' };
    } catch {}
    build();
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
