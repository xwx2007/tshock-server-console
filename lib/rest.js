'use strict';
/**
 * TShock REST 客户端
 * 只允许访问白名单端点，避免面板变成一个可任意打内网的代理。
 */

const ALLOWED = [
  '/v2/server/status',
  '/v2/server/broadcast',
  '/v2/server/off',
  '/v3/server/rawcmd',
  '/v3/server/reload',
  '/v3/server/rules',
  '/v2/server/motd',
  '/v2/token/create',
  '/tokentest',
  '/lists/players',
  '/v2/players/list',
  '/v2/players/read',
  '/v3/players/read',
  '/v2/players/kick',
  '/v2/players/ban',
  '/v2/players/kill',
  '/v2/players/mute',
  '/v2/players/unmute',
  '/lists/players',
  '/world/read',
  '/v2/world/save',
  '/v2/world/butcher',
  '/world/meteor',
  '/world/bloodmoon',
  '/v3/world/bloodmoon',
  '/v2/world/autosave/state',
  '/v2/users/list',
  '/v2/users/activelist',
  '/v2/users/read',
  '/v2/users/create',
  '/v2/users/update',
  '/v2/users/destroy',
  '/v2/groups/list',
  '/v2/groups/read',
  '/v2/groups/create',
  '/v2/groups/update',
  '/v2/groups/destroy',
  '/v2/bans/list',
  '/v2/bans/read',
  '/bans/create',
  '/v2/bans/destroy'
];

class TShockClient {
  constructor(config) {
    this.config = config || {};
  }

  get base() {
    const host = (this.config.host || '127.0.0.1').trim();
    const port = Number(this.config.restPort) || 7878;
    return `http://${host}:${port}`;
  }

  get token() {
    return this.config.token || '';
  }

  isAllowed(pathname) {
    return ALLOWED.some((p) => pathname === p || pathname.startsWith(p + '/') || pathname.startsWith(p + '?'));
  }

  /**
   * @param {string} pathname 形如 /v2/server/status
   * @param {object} params 查询参数
   */
  async call(pathname, params = {}) {
    if (!this.isAllowed(pathname)) {
      return { ok: false, status: 0, error: `端点未授权: ${pathname}`, data: null, ms: 0 };
    }
    const url = new URL(this.base + pathname);
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === '') continue;
      url.searchParams.set(k, String(v));
    }
    if (this.token && !url.searchParams.has('token')) url.searchParams.set('token', this.token);

    const started = Date.now();
    try {
      const res = await fetch(url, {
        method: 'GET',
        signal: AbortSignal.timeout(Number(this.config.timeoutMs) || 8000),
        headers: { Accept: 'application/json' }
      });
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
      const ms = Date.now() - started;
      const providerStatus = data && data.status !== undefined ? String(data.status) : String(res.status);
      const failed = res.status >= 400 || (providerStatus !== '200' && providerStatus !== '' && providerStatus !== 'undefined');
      return {
        ok: !failed,
        status: res.status,
        providerStatus,
        data,
        ms,
        error: failed ? pickError(data, res.status) : undefined,
        endpoint: pathname
      };
    } catch (err) {
      const ms = Date.now() - started;
      return { ok: false, status: 0, ms, data: null, error: explain(err, this.base), endpoint: pathname };
    }
  }
}

function pickError(data, status) {
  if (!data) return `HTTP ${status}`;
  if (typeof data.error === 'string') return data.error;
  if (typeof data.response === 'string') return data.response;
  if (typeof data.raw === 'string') return `HTTP ${status}: ${data.raw.slice(0, 200)}`;
  return `HTTP ${status}`;
}

function explain(err, base) {
  // Node 18+ 的 fetch 会把底层错误包一层：真正原因在 err.cause.code 里
  const cause = (err && err.cause) || {};
  const code = String(cause.code || (err && err.code) || (err && err.name) || '');
  const msg = String((err && err.message) || '');
  const off = `连不上 ${base} —— 服务器没启动，或者 REST 没开（tshock/config.json 里 RestApiEnabled 要是 true）。先去「控制台」把服务器拉起来`;
  if (/ECONNREFUSED/i.test(code)) return off;
  if (/TimeoutError|ETIMEDOUT|CONNECT_TIMEOUT|timeout/i.test(code)) return `连接超时：${base}（服务器没开，或 REST 端口被防火墙拦了）`;
  if (/ENOTFOUND|EAI_AGAIN/i.test(code)) return `找不到主机：${base}`;
  if (/fetch failed/i.test(msg)) return off;
  return `请求失败：${msg || String(err)}`;
}

module.exports = { TShockClient, ALLOWED };
