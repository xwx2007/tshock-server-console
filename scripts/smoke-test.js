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

async function req(method, p, body, cookie) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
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

  try {
    await waitUp(child, 15000);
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
    check('远程机器列表未登录 401', rmAnon.status === 401, 'status=' + rmAnon.status);

    check('已设置密码不触发强制设密', info2.json && info2.json.mustSetPassword === false);
    const guestServers = await req('GET', '/api/servers');
    check('参观模式只回演示实例',
      guestServers.status === 200 && guestServers.json && guestServers.json.data &&
      guestServers.json.data.servers.length === 1 && guestServers.json.data.servers[0].id === 'demo-1');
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
