'use strict';
/**
 * 更新检查：只做一件事——问一个静态 latest.json，比版本号，有新版本就在角落提一句。
 * 不弹窗、不自动下载、不上传任何信息（请求里只有 User-Agent）。
 *
 * 更新源地址同样过 SSRF 校验（lib/ssrf.js）：私网/回环 feed 直接拒绝，
 * 已有配置里存了私网 feed 也只是这里报错提示，不崩。
 *
 * latest.json 格式：
 * { "version": "1.2.0", "notes": "…", "url": "https://…/ServerConsole-Setup.exe",
 *   "sha256": "…", "page": "https://…/releases" }
 */

const { checkUrlSync, fetchPublic, assertNotPrivateUrl } = require('./ssrf');

function parse(v) {
  return String(v || '')
    .trim()
    .replace(/^v/i, '')
    .split(/[.\-+]/)
    .map((x) => {
      const n = parseInt(x, 10);
      return Number.isFinite(n) ? n : 0;
    });
}

/** 返回 1 / 0 / -1；预发布版（1.2.0-rc1）算比正式版小 */
function compare(a, b) {
  const A = parse(a);
  const B = parse(b);
  const preA = /-/.test(String(a || ''));
  const preB = /-/.test(String(b || ''));
  for (let i = 0; i < Math.max(A.length, B.length); i++) {
    const x = A[i] || 0;
    const y = B[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  if (preA && !preB) return -1;
  if (!preA && preB) return 1;
  return 0;
}

const cache = { at: 0, latest: null, error: '' };

async function check(feed, current, opts) {
  opts = opts || {};
  const url = String(feed || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, skipped: true, error: '没配更新源（update.feed）', current };
  }
  // 同步层先拦字面私网（缓存命中也不放行）；域名解析层在 fetchPublic 里逐跳查
  const checked = checkUrlSync(url, '更新源地址');
  if (!checked.ok) return { ok: false, error: checked.error, current };
  if (!opts.force && cache.latest && Date.now() - cache.at < 1000 * 60 * 30) {
    return { ok: true, cached: true, current, latest: cache.latest, hasNew: compare(cache.latest.version, current) > 0 };
  }
  try {
    const r = await fetchPublic(url, {
      headers: { 'User-Agent': 'tshock-plaza-updater', Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    }, { label: '更新源地址' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    if (!j || !j.version) throw new Error('latest.json 里没有 version');
    cache.at = Date.now();
    cache.latest = j;
    cache.error = '';
    return { ok: true, current, latest: j, hasNew: compare(j.version, current) > 0 };
  } catch (e) {
    cache.error = e.message || String(e);
    if (e && e.code === 'SSRF_BLOCKED') return { ok: false, error: cache.error, current };
    return { ok: false, error: '检查更新失败：' + cache.error, current };
  }
}

// assertNotPrivateUrl 供保存 update.feed 的路由做含 DNS 解析的完整校验（async）
module.exports = { check, compare, assertNotPrivateUrl };
