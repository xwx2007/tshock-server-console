/* 轻量 Sentry 前端报错上报（零依赖小文件，defer 加载不挡登录页）。
   DSN 由后端 /api/sentry-config 登录后下发（config.sentryDsn）；没配置/未登录时拿不到，
   本脚本直接退出、不装监听、不发请求，别人不用 Sentry 时零影响。 */
(function () {
  'use strict';
  var sent = 0;
  var seen = {};
  var dsn = '';
  var release = '';

  function parseDsn(raw) {
    try {
      var u = new URL(raw);
      var pid = u.pathname.replace(/\//g, '');
      if (!u.username || !/^\d+$/.test(pid)) return null;
      return { origin: u.protocol + '//' + u.host, key: u.username, pid: pid };
    } catch (e) { return null; }
  }

  function send(type, value, stack) {
    var p = parseDsn(dsn);
    if (!p || sent >= 20) return;
    var fp = type + '|' + value;
    var now = Date.now();
    if (seen[fp] && now - seen[fp] < 60000) return;
    seen[fp] = now;
    sent++;
    var eventId = '';
    try {
      var buf = new Uint8Array(16);
      crypto.getRandomValues(buf);
      eventId = Array.prototype.map.call(buf, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    } catch (e) { eventId = String(now) + String(Math.random()).slice(2); }
    var event = {
      event_id: eventId,
      timestamp: now / 1000,
      platform: 'javascript',
      level: 'error',
      logger: 'tshock-panel',
      release: release || undefined,
      environment: 'production',
      tags: { runtime: 'frontend' },
      exception: { values: [{ type: String(type || 'Error').slice(0, 200), value: String(value || '').slice(0, 2000) }] },
      extra: stack ? { stack: String(stack).slice(0, 4000) } : undefined,
      request: { url: location.href.split('?')[0], headers: { 'User-Agent': navigator.userAgent } },
      sdk: { name: 'tshock-panel-lite', version: '1.0' }
    };
    var payload = JSON.stringify(event);
    var envelope =
      JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString(), dsn: dsn }) + '\n' +
      JSON.stringify({ type: 'event', length: new Blob([payload]).size }) + '\n' +
      payload + '\n';
    try {
      fetch(p.origin + '/api/' + p.pid + '/envelope/', {
        method: 'POST',
        keepalive: true,
        headers: {
          'Content-Type': 'application/x-sentry-envelope',
          'X-Sentry-Auth': 'Sentry sentry_version=7, sentry_client=tshock-panel-lite/1.0, sentry_key=' + p.key
        },
        body: envelope
      }).catch(function () {});
    } catch (e) { /* 上报失败绝不影响面板本身 */ }
  }

  var started = false;
  // DSN 登录后才下发：未登录时接口回 401，本脚本先退出；登录成功后 app.js 会再调一次
  window.__panelSentryInit = function () {
    if (started) return;
    fetch('/api/sentry-config', { credentials: 'same-origin' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (cfg) {
      if (!cfg || !cfg.dsn || started) return; // 没配 Sentry / 还没登录：什么都不做
      started = true;
      dsn = cfg.dsn;
      release = cfg.release || '';
      window.addEventListener('error', function (ev) {
        // 资源加载错误（img/script 404）不报，只报 JS 异常
        if (!ev.message && !ev.error) return;
        send((ev.error && ev.error.name) || 'Error', ev.message || (ev.error && ev.error.message), ev.error && ev.error.stack);
      });
      window.addEventListener('unhandledrejection', function (ev) {
        var r = ev.reason;
        send((r && r.name) || 'UnhandledRejection', (r && r.message) || String(r), r && r.stack);
      });
      window.__panelSentryTest = function () {
        send('PanelSentryTest', '前端 Sentry 测试错误（手动触发）', new Error('frontend sentry test').stack);
      };
    })
    .catch(function () {});
  };
  window.__panelSentryInit();
})();
