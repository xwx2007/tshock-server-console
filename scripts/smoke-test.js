#!/usr/bin/env node
/* 接口冒烟测试：干净副本起面板，走一遍首启与关键接口，全部通过才 exit 0。
 *
 *   node scripts/smoke-test.js            # 默认端口 18791
 *   SMOKE_PORT=19000 node scripts/smoke-test.js
 *
 * 做法：把 server.js/lib/public 等拷到临时目录（不碰你的 config.json/data），
 * 用临时配置起服务，测完杀掉并删临时目录。零依赖，只要 Node 18+。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.SMOKE_PORT || 18791);
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'smoke-test-password';
let failures = 0;

function check(name, ok, extra) {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${extra ? ' — ' + extra : ''}`);
  if (!ok) failures++;
}

async function req(method, p, body, cookie, extraHeaders) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'content-type': 'application/json', origin: BASE, ...(cookie ? { cookie } : {}), ...(extraHeaders || {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) { /* 非 JSON 响应 */ }
  return { status: r.status, json, text, setCookie: r.headers.get('set-cookie') || '' };
}

async function waitUp(child, timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (child.exitCode !== null) throw new Error('面板进程提前退出，code=' + child.exitCode);
    try {
      const r = await fetch(BASE + '/api/info');
      if (r.status) return;
    } catch (_) { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('面板 ' + timeoutMs + 'ms 内没起来');
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-smoke-'));
  for (const item of ['server.js', 'lib', 'public', 'package.json', 'config.example.json']) {
    fs.cpSync(path.join(ROOT, item), path.join(tmp, item), { recursive: true });
  }
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.example.json'), 'utf8'));
  cfg.panelPort = PORT;
  cfg.panelHost = '127.0.0.1';
  cfg.panelPassword = PASSWORD;
  cfg.panelPasswordSet = true; // 模拟已设置过密码的老用户，首启强制设密另测
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify(cfg, null, 2));

  const child = spawn(process.execPath, ['server.js', '--port', String(PORT)], {
    cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });

  // 示例配置必须是空密码 + 未设置，防占位密码随包分发
  for (const f of ['config.example.json', 'config/config.linux.example.json']) {
    const ex = JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    check('示例配置无明文密码 ' + f, !ex.panelPassword && ex.panelPasswordSet === false,
      'panelPassword=' + JSON.stringify(ex.panelPassword) + ' set=' + ex.panelPasswordSet);
  }

  try {
    await waitUp(child, 15000);
    // 旧明文密码启动迁移：config 只剩 scrypt 哈希，明文被删（旧密码下面登录仍应成功）
    const migratedCfg = JSON.parse(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8'));
    check('面板密码迁移为哈希', !migratedCfg.panelPassword && migratedCfg.panelPasswordHash && migratedCfg.panelPasswordHash.algo === 'scrypt',
      'plain=' + JSON.stringify(migratedCfg.panelPassword));
    check('面板能起来', true);

    const home = await req('GET', '/');
    check('首页 200', home.status === 200);

    const info = await req('GET', '/api/info');
    check('/api/info 未登录可读且标记 needsLogin',
      info.status === 200 && info.json && info.json.needsLogin === true,
      'status=' + info.status);

    const bad = await req('POST', '/api/login', { password: 'wrong-password' });
    check('错密码登录被拒', bad.status === 401 || (bad.json && bad.json.ok === false),
      'status=' + bad.status);

    const writeAnon = await req('POST', '/api/settings/auto-firewall-ports', { mode: 'all', ports: [] });
    check('未登录写接口 401', writeAnon.status === 401, 'status=' + writeAnon.status);

    const login = await req('POST', '/api/login', { password: PASSWORD });
    const cookie = (login.setCookie || '').split(';')[0];
    check('正确密码登录成功并下发 cookie',
      login.status === 200 && !!cookie, 'status=' + login.status);

    const info2 = await req('GET', '/api/info', null, cookie);
    check('登录后 /api/info 不再 needsLogin',
      info2.status === 200 && info2.json && !info2.json.needsLogin);

    const badMode = await req('POST', '/api/settings/auto-firewall-ports',
      { mode: 'bogus', ports: [] }, cookie);
    check('自动放行非法 mode 被拒（400）', badMode.status === 400, 'status=' + badMode.status);

    const rm = await req('GET', '/api/remote-machines', null, cookie);
    check('远程机器列表接口通', rm.status === 200, 'status=' + rm.status);
    const rmAnon = await req('GET', '/api/remote-machines');
    const rmAnonList = (rmAnon.json && rmAnon.json.data && rmAnon.json.data.machines) || [];
    check('远程机器未登录只回演示机器',
      rmAnon.status === 200 && rmAnonList.every((m) => String(m.id).startsWith('demo-')),
      'status=' + rmAnon.status);

    check('已设置密码不触发强制设密', info2.json && info2.json.mustSetPassword === false);
    const guestServers = await req('GET', '/api/servers');
    check('参观模式只回演示实例（7 个通用示例世界）',
      guestServers.status === 200 && guestServers.json && guestServers.json.data &&
      guestServers.json.data.servers.length === 7 &&
      guestServers.json.data.servers.every((x) => String(x.id).startsWith('demo-')) &&
      guestServers.json.data.servers.every((x) => String(x.name).includes('示例世界')),
      'count=' + (guestServers.json && guestServers.json.data && guestServers.json.data.servers.length));
    const guestBackups = await req('GET', '/api/backups');
    check('参观备份只回演示备份',
      guestBackups.status === 200 && guestBackups.json &&
      (guestBackups.json.backups || []).every((b) => String(b.name).includes('示例世界')));
    check('未登录 info 不透露是否未设密码', info.json && info.json.mustSetPassword === false);
    // 参观白名单：不在白名单的只读接口未登录一律 401（黑名单时代漏过这几个）
    for (const p of ['/api/backups/files', '/api/backups/download?name=x', '/api/files/download',
      '/api/remote-machines/deploy/status?id=dep_x', '/api/store/unpack/progress?id=x',
      '/api/ai/probe-all/status', '/api/server/proc/log', '/api/fs/list', '/api/net/ip',
      '/api/password/state', '/api/diag/export',
      '/api/item-icon?name=Zenith', '/api/store',
      '/api/tshock/versions', '/api/update/check', '/api/ai/status', '/api/diag', '/api/audit']) {
      const r = await req('GET', p);
      check('参观白名单外 ' + p + ' 401', r.status === 401, 'status=' + r.status);
    }
    // 占位/弱密码与短密码拒收（下限 10 位，示例文案全在占位集里）
    for (const weak of ['password', '换成你自己的密码', '换成你自己的', '改成你自己的强密码',
      'your-password', 'change-me-please', 'admin123', 'short', '123456789']) {
      const r = await req('POST', '/api/password', { password: weak }, cookie);
      check('弱密码拒收 ' + weak, r.status === 400, 'status=' + r.status);
    }
    // 改密必须验当前密码；改完吊销其他会话、保留当前会话
    const login2 = await req('POST', '/api/login', { password: PASSWORD });
    const cookie2 = (login2.setCookie || '').split(';')[0];
    const noCurrent = await req('POST', '/api/password', { password: 'new-smoke-password-1' }, cookie);
    check('改密不带当前密码被拒', noCurrent.status === 403, 'status=' + noCurrent.status);
    const wrongCurrent = await req('POST', '/api/password',
      { password: 'new-smoke-password-1', currentPassword: 'not-the-password' }, cookie);
    check('改密当前密码错被拒', wrongCurrent.status === 403, 'status=' + wrongCurrent.status);
    const changed = await req('POST', '/api/password',
      { password: 'new-smoke-password-1', currentPassword: PASSWORD }, cookie);
    check('改密验当前密码后成功', changed.status === 200, 'status=' + changed.status);
    const kickedInfo = await req('GET', '/api/info', null, cookie2);
    check('改密后其他会话被吊销', kickedInfo.json && kickedInfo.json.needsLogin === true);
    const meInfo = await req('GET', '/api/info', null, cookie);
    check('改密后旧会话作废', meInfo.json && meInfo.json.needsLogin === true);
    const newCookie = (changed.setCookie || '').split(';')[0];
    const newInfo = await req('GET', '/api/info', null, newCookie);
    check('改密后新会话有效', !!newCookie && newInfo.json && !newInfo.json.needsLogin);
    // 经反代不许关密码；跨站 Sec-Fetch 写请求被拒
    const proxiedOff = await req('POST', '/api/password/enabled', { enabled: false }, newCookie,
      { 'x-forwarded-for': '203.0.113.7', 'x-forwarded-proto': 'https', origin: 'https://127.0.0.1:' + PORT });
    check('带转发头禁止关密码', proxiedOff.status === 409, 'status=' + proxiedOff.status);
    const crossSite = await req('POST', '/api/password/enabled', { enabled: true }, newCookie,
      { 'sec-fetch-site': 'cross-site' });
    check('Sec-Fetch 跨站写请求被拒', crossSite.status === 403, 'status=' + crossSite.status);
    // Host 白名单：伪造陌生域名 Host 的写请求被拒（DNS rebinding 防线）
    const evilHostStatus = await new Promise((resolve) => {
      const http = require('http');
      const body = JSON.stringify({ enabled: true });
      const r = http.request({ host: '127.0.0.1', port: PORT, path: '/api/password/enabled', method: 'POST',
        headers: { 'content-type': 'application/json', origin: BASE, 'content-length': Buffer.byteLength(body),
          host: 'evil.example.com', cookie } }, (resp) => { resp.resume(); resp.on('end', () => resolve(resp.statusCode)); });
      r.on('error', () => resolve(0));
      r.end(body);
    });
    check('陌生 Host 写请求被拒', evilHostStatus === 403, 'status=' + evilHostStatus);
    // 登录在途计数：同 IP 并行爆破应有 429（用转发头换一个测试 IP，不锁本机）
    const parallel = await Promise.all(Array.from({ length: 6 }, () =>
      req('POST', '/api/login', { password: 'wrong-password' }, null,
        { 'x-forwarded-for': '203.0.113.9' })));
    check('登录并行爆破被在途计数限流',
      parallel.some((r) => r.status === 429), 'statuses=' + parallel.map((r) => r.status).join(','));
    // 未登录限流：同一测试 IP 刷 320 次应触发 429
    let saw429 = false;
    for (let i = 0; i < 320 && !saw429; i += 40) {
      const batch = await Promise.all(Array.from({ length: 40 }, () =>
        req('GET', '/api/info', null, null, { 'x-forwarded-for': '203.0.113.10' })));
      saw429 = batch.some((r) => r.status === 429);
    }
    check('未登录请求限流触发 429', saw429);
    // 版本不外露：未登录 /api/info 与首页都不带版本号；登录后 info 版本与 package.json 一致
    const pkgVer = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
    check('未登录 info 不带版本', info.json && !info.json.version);
    check('首页不写死版本', !home.text.includes('v' + pkgVer));
    const infoVer = await req('GET', '/api/info', null, newCookie);
    check('登录后版本一致 info=' + pkgVer, infoVer.json && infoVer.json.version === pkgVer);
    // Sentry DSN 登录后才下发
    const sentryAnon = await req('GET', '/api/sentry-config', null, null, { 'x-forwarded-for': '203.0.113.11' });
    check('未登录 sentry-config 401', sentryAnon.status === 401, 'status=' + sentryAnon.status);
    const sentryAuth = await req('GET', '/api/sentry-config', null, newCookie);
    check('登录后 sentry-config 200', sentryAuth.status === 200 && sentryAuth.json && sentryAuth.json.ok === true);
    // tshock/connect SSRF：私网/回环非白名单口/链路本地一律 400，不真发连接
    for (const [h, p] of [['127.0.0.1', 8791], ['192.168.1.1', 7878], ['10.0.0.1', 7878], ['169.254.169.254', 80], ['localhost', 8791]]) {
      const r = await req('POST', '/api/tshock/connect', { host: h, port: p, username: 'x', password: 'y' }, newCookie);
      check(`connect 拦截 ${h}:${p}`, r.status === 400, 'status=' + r.status);
    }
    // 本机 REST 白名单口 127.0.0.1:7878 不被 SSRF 拦（连不上回 502，不是 400）
    const localRest = await req('POST', '/api/tshock/connect',
      { host: '127.0.0.1', port: 7878, username: 'x', password: 'y' }, newCookie);
    check('connect 本机 REST 白名单放行', localRest.status !== 400, 'status=' + localRest.status);
    // 登录锁定按 IP：一个 IP 错 5 次被锁，另一个 IP 仍可登录（转发头模拟反代真实 IP）
    for (let i = 0; i < 5; i++) {
      await req('POST', '/api/login', { password: 'wrong-password' }, null, { 'x-forwarded-for': '203.0.113.20' });
    }
    const lockedIp = await req('POST', '/api/login', { password: 'new-smoke-password-1' }, null,
      { 'x-forwarded-for': '203.0.113.20' });
    check('错 5 次的 IP 被锁定', lockedIp.status === 429, 'status=' + lockedIp.status);
    const otherIp = await req('POST', '/api/login', { password: 'new-smoke-password-1' }, null,
      { 'x-forwarded-for': '203.0.113.21' });
    check('其他 IP 不受锁定影响', otherIp.status === 200, 'status=' + otherIp.status);
    // 参观 demo 标记：vanilla/stats 未登录只回演示数据且带 _demo
    const vAnon = await req('GET', '/api/vanilla/status', null, null, { 'x-forwarded-for': '203.0.113.12' });
    check('未登录 vanilla/status 为 demo', vAnon.status === 200 && vAnon.json && vAnon.json._demo === true);
    const sAnon = await req('GET', '/api/stats/online', null, null, { 'x-forwarded-for': '203.0.113.13' });
    check('未登录 stats/online 为 demo', sAnon.status === 200 && sAnon.json && sAnon.json._demo === true);
    for (const f of ['commands.js', 'permissions.js', 'items.js']) {
      const r = await req('GET', '/data/' + f);
      check('数据文件 /data/' + f + ' 200', r.status === 200 && r.text.length > 1000, 'status=' + r.status);
    }
    const missing = await req('GET', '/data/nope.js');
    check('缺失静态 js 如实 404', missing.status === 404, 'status=' + missing.status);
  } catch (e) {
    check('冒烟流程', false, e.message);
    console.log('--- 面板日志尾部 ---\n' + log.split('\n').slice(-20).join('\n'));
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 500));
    try { child.kill('SIGKILL'); } catch (_) { /* 已退出 */ }
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log(failures ? `\n冒烟失败 ${failures} 项` : '\n冒烟全部通过');
  process.exit(failures ? 1 : 0);
}

main();
