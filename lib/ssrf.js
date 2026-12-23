'use strict';

/**
 * SSRF 防护：面板会按用户填的地址发请求（AI 端点 / update.feed / 插件下载），
 * 这些地址一律不许指向私网、回环、链路本地等非公网目标，否则填个
 * http://127.0.0.1:8791/... 就能让面板自己打自己、或探内网服务。
 *
 * 两层校验，存和用各一份：
 *   checkUrlSync(url, label)      同步层：协议、字面 IP、localhost/内网后缀域名。
 *                                 保存时用（upsert 等同步接口没法等 DNS）。
 *   assertNotPrivateUrl(url, label) 异步层：同步层 + DNS 解析，解析出的地址
 *                                 只要有一个是非公网就拒绝（防域名 rebinding 到内网）。
 *                                 真正发请求前用。
 *   fetchPublic(url, init, opts)  发请求专用：每一跳（含重定向 Location）都过
 *                                 assertNotPrivateUrl，跨源重定向时摘掉鉴权头。
 *
 * 注意：本地模型（Ollama / LM Studio 直连 127.0.0.1）会被这里拦下，这是
 * 有意为之——要接本地模型，请经公网域名/反向代理暴露后再填那个地址。
 * 已有配置里若存了私网地址，加载不崩、照常显示，只是发请求时被拒绝并提示。
 *
 * 残余风险：assert 与 fetch 之间域名理论上可二次解析到不同地址（TOCTOU），
 * 靠 DNS TTL=0 的 rebinding 仍有极小窗口；要彻底钉死需带自定义 lookup 的
 * undici dispatcher，本项目零依赖，先做到解析校验 + 重定向逐跳校验。
 */

const dns = require('dns');
const net = require('net');

const DNS_TIMEOUT_MS = 5000;

function blockedError(message, reason) {
  const e = new Error(message);
  e.code = 'SSRF_BLOCKED';
  // reason: 'private' 确认指向私网 / 'dns' 解析失败无法确认 / 'invalid' 地址本身不合法
  e.ssrfReason = reason || 'private';
  return e;
}

function privateMsg(label, host, resolved) {
  return (
    label + '指向私网/本机地址（' + host + (resolved ? ' → ' + resolved : '') + '），已拦截：' +
    '面板不允许访问内网/回环地址。如需接本机或局域网服务（如本地模型），请改用公网域名或反向代理地址。'
  );
}

/* ---------------- IP 判定：非公网一律算私网 ---------------- */

function isNonPublicIpv4(a, b, c) {
  if (a === 0) return true; // 0.0.0.0/8 本机/未指定
  if (a === 10) return true; // 私网
  if (a === 127) return true; // 回环
  if (a === 169 && b === 254) return true; // 链路本地（含云元数据 169.254.169.254）
  if (a === 172 && b >= 16 && b <= 31) return true; // 私网
  if (a === 192 && b === 168) return true; // 私网
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 共享地址空间
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF 协议分配 / TEST-NET-1
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  // 198.18.0.0/15 基准测试段故意不拦：Clash/mihomo 的 fake-ip 默认就用这个池子，
  // 开了 fake-ip 的机器上所有域名都解析到这里，拦了等于把全部公网端点误杀。
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 中继（已废弃）
  if (a >= 224) return true; // 组播 + 保留（含 255.255.255.255）
  return false;
}

/** 把 IPv6 文本展开成 8 组 16 位数；解析不了返回 null */
function parseIpv6(s) {
  let str = String(s || '').trim().toLowerCase();
  const zone = str.indexOf('%');
  if (zone >= 0) str = str.slice(0, zone);
  // 尾部内嵌 IPv4：::ffff:127.0.0.1
  const v4 = str.match(/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const hi = ((Number(v4[1]) << 8) | Number(v4[2])).toString(16);
    const lo = ((Number(v4[3]) << 8) | Number(v4[4])).toString(16);
    str = str.slice(0, v4.index) + hi + ':' + lo;
  }
  const halves = str.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  let parts;
  if (halves.length === 2) {
    if (head.length + tail.length > 8) return null;
    parts = head.concat(new Array(8 - head.length - tail.length).fill('0'), tail);
  } else {
    parts = head;
  }
  if (parts.length !== 8) return null;
  const groups = parts.map((p) => parseInt(p || '0', 16));
  if (groups.some((g) => !Number.isFinite(g) || g < 0 || g > 0xffff)) return null;
  return groups;
}

function embeddedIpv4NonPublic(hi, lo) {
  return isNonPublicIpv4(hi >> 8, hi & 0xff, lo >> 8);
}

function isNonPublicIpv6(s) {
  const g = parseIpv6(s);
  if (!g) return true; // 解析不了的 IPv6 按不安全处理
  if (g.every((x) => x === 0)) return true; // :: 未指定
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1 回环
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 链路本地
  if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 站点本地（已废弃）
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 唯一本地
  if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 组播
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 文档示例段
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64 丢弃段
  if (g[0] === 0x5f00) return true; // SRv6 SID 段
  // 内嵌 IPv4 的写法：映射/兼容/NAT64/6to4，内嵌的是私网就拦
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return embeddedIpv4NonPublic(g[6], g[7]); // ::ffff:a.b.c.d
  if (g.slice(0, 6).every((x) => x === 0)) return embeddedIpv4NonPublic(g[6], g[7]); // ::a.b.c.d（兼容，已废弃）
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) return true; // 64:ff9b:1::/48 本地 NAT64
  if (g[0] === 0x0064 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return embeddedIpv4NonPublic(g[6], g[7]); // 64:ff9b::/96
  if (g[0] === 0x2002) return embeddedIpv4NonPublic(g[1], g[2]); // 2002::/16 6to4
  return false;
}

/** ip 是不是非公网地址（私网/回环/链路本地/保留…）；认不出的按非公网算 */
function isPrivateIp(ip) {
  const s = String(ip || '').trim().replace(/^\[|\]$/g, '');
  const kind = net.isIP(s);
  if (kind === 4) {
    const p = s.split('.').map(Number);
    return isNonPublicIpv4(p[0], p[1], p[2]);
  }
  if (kind === 6) return isNonPublicIpv6(s);
  return true;
}

/* ---------------- URL 校验 ---------------- */

const INTERNAL_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.home', '.lan', '.corp', '.private'];

/**
 * 同步校验：协议、凭据、字面 IP、localhost 与内网后缀域名、单标签主机名。
 * 返回 { ok:true, url:URL } 或 { ok:false, error }，不抛。
 */
function checkUrlSync(rawUrl, label) {
  const name = label || '地址';
  let url;
  try {
    url = new URL(String(rawUrl || '').trim());
  } catch {
    return { ok: false, reason: 'invalid', error: name + '不合法，检查一下是不是完整的 http(s) 地址' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: 'invalid', error: name + '要以 http:// 或 https:// 开头' };
  }
  if (url.username || url.password) {
    return { ok: false, reason: 'invalid', error: name + '里不要带账号密码（user:pass@），请去掉后再填' };
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return { ok: false, reason: 'invalid', error: name + '里没有主机名' };
  if (host === 'localhost' || INTERNAL_SUFFIXES.some((s) => host.endsWith(s))) {
    return { ok: false, reason: 'private', error: privateMsg(name, host) };
  }
  const bare = host.replace(/^\[|\]$/g, '');
  if (net.isIP(bare)) {
    if (isPrivateIp(bare)) return { ok: false, reason: 'private', error: privateMsg(name, host) };
    return { ok: true, url };
  }
  // 纯数字/十六进制拼的主机名（0x7f000001 这类 URL 解析器多半已归一成 IP，
  // 没归一的也不放行，免得被下游解析器当 IP 用）
  if (/^[0-9a-fx.]+$/i.test(host) && /\d/.test(host)) {
    return { ok: false, reason: 'private', error: privateMsg(name, host) };
  }
  // 单标签主机名（http://nas、http://ollama:11434）只可能靠内网 DNS/hosts 解析
  if (!host.includes('.')) {
    return { ok: false, reason: 'private', error: privateMsg(name, host) };
  }
  return { ok: true, url };
}

/**
 * 完整校验：同步层 + DNS 解析。解析出的地址只要有一个非公网就拒绝
 * （防 rebinding：域名看起来是公网的，解析却落到内网）。
 * 解析失败也拒绝（fail-closed）：确认不了是公网，就不发这个请求。
 * 通过时返回 URL 对象；不通过抛带 code='SSRF_BLOCKED' 的 Error，message 可直接给用户看。
 */
async function assertNotPrivateUrl(rawUrl, label) {
  const name = label || '地址';
  const sync = checkUrlSync(rawUrl, name);
  if (!sync.ok) throw blockedError(sync.error, sync.reason);
  const url = sync.url;
  const host = url.hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return url; // 字面公网 IP，同步层已判过
  let addrs;
  try {
    addrs = await Promise.race([
      dns.promises.lookup(host, { all: true, verbatim: true }),
      new Promise((_, reject) => {
        const t = setTimeout(() => reject(Object.assign(new Error('DNS 解析超时'), { code: 'ETIMEOUT' })), DNS_TIMEOUT_MS);
        if (t.unref) t.unref();
      }),
    ]);
  } catch (e) {
    throw blockedError(
      name + '的域名解析失败（' + host + (e && e.code ? '，' + e.code : '') + '），无法确认它指向公网，已拦截。检查地址拼写和本机网络后再试。',
      'dns'
    );
  }
  const list = (Array.isArray(addrs) ? addrs : []).map((a) => (a && a.address) || '').filter(Boolean);
  if (!list.length) {
    throw blockedError(name + '的域名解析不到地址（' + host + '），无法确认它指向公网，已拦截。', 'dns');
  }
  const bad = list.find((ip) => isPrivateIp(ip));
  if (bad) throw blockedError(privateMsg(name, host, bad));
  return url;
}

/* ---------------- 带校验的 fetch ---------------- */

function normalizeHeaders(headers) {
  const out = {};
  if (!headers) return out;
  if (typeof headers.forEach === 'function' && typeof headers.get === 'function') {
    headers.forEach((v, k) => { out[k] = v; });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const pair of headers) if (pair && pair[0]) out[String(pair[0])] = String(pair[1] == null ? '' : pair[1]);
    return out;
  }
  for (const k of Object.keys(headers)) out[k] = headers[k];
  return out;
}

const SENSITIVE_HEADERS = ['authorization', 'x-api-key', 'x-goog-api-key', 'cookie', 'proxy-authorization'];

/**
 * fetch 的安全版：首跳和每一跳重定向都先过 assertNotPrivateUrl，
 * 跨源重定向摘掉鉴权头（别把 AI Key 跟着 302 送去别家）。
 * init 只用到 method/headers/body/signal，和现有调用点一致。
 */
async function fetchPublic(rawUrl, init, opts) {
  const o = opts || {};
  const label = o.label || '地址';
  const maxRedirects = typeof o.maxRedirects === 'number' ? o.maxRedirects : 5;
  let url = String(rawUrl || '');
  let method = String((init && init.method) || 'GET').toUpperCase();
  let body = init && init.body;
  let headers = normalizeHeaders(init && init.headers);
  const signal = init && init.signal;
  for (let hop = 0; ; hop++) {
    const checked = await assertNotPrivateUrl(url, label);
    const res = await fetch(checked, { method, headers, body, signal, redirect: 'manual' });
    const location = res.headers && typeof res.headers.get === 'function' ? res.headers.get('location') : '';
    if (![301, 302, 303, 307, 308].includes(res.status) || !location) return res;
    if (hop >= maxRedirects) {
      try { if (res.body) await res.body.cancel(); } catch { /* 已断 */ }
      throw new Error(label + '重定向次数过多（超过 ' + maxRedirects + ' 次），已放弃');
    }
    let next;
    try {
      next = new URL(location, checked);
    } catch {
      return res; // Location 不合法就把原响应交回去，让调用方按状态码报错
    }
    try { if (res.body) await res.body.cancel(); } catch { /* 已断 */ }
    if (next.origin !== checked.origin) {
      const kept = {};
      for (const k of Object.keys(headers)) {
        if (!SENSITIVE_HEADERS.includes(k.toLowerCase())) kept[k] = headers[k];
      }
      headers = kept;
    }
    // 303 一律转 GET；301/302 遇到 POST 按浏览器/undici 的惯例也转 GET 并丢 body
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
      method = 'GET';
      body = undefined;
      const kept = {};
      for (const k of Object.keys(headers)) {
        if (!['content-type', 'content-length'].includes(k.toLowerCase())) kept[k] = headers[k];
      }
      headers = kept;
    }
    url = next.href;
  }
}

module.exports = { assertNotPrivateUrl, checkUrlSync, fetchPublic, isPrivateIp };
