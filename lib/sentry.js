'use strict';
/**
 * 轻量 Sentry 报错上报（零依赖，不引官方 SDK，避免拖慢面板/打包体积）。
 * DSN 来自 config.sentryDsn 或环境变量 SENTRY_DSN；没填 = 完全不加载、不发任何请求，
 * 别人不用 Sentry 时零影响。DSN 本身是公开标识（前端也要用），不是密钥，
 * 但仍只写进本机 config.json，绝不硬编码进公开仓库。
 */
const https = require('https');
const http = require('http');
const crypto = require('crypto');

let dsn = '';
let parsed = null; // {protocol, host, port, publicKey, projectId}
let release = '';
let environment = 'production';
const seen = new Map(); // 指纹 -> 上次发送时间，防同一报错刷爆额度
const DEDUPE_MS = 60 * 1000;
let sentThisHour = 0;
let hourStart = Date.now();
const MAX_PER_HOUR = 100;

function parseDsn(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    const projectId = u.pathname.replace(/\//g, '');
    if (!u.username || !projectId || !/^\d+$/.test(projectId)) return null;
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return {
      protocol: u.protocol,
      host: u.hostname,
      port: u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80),
      publicKey: u.username,
      projectId,
    };
  } catch {
    return null;
  }
}

function init(opts = {}) {
  dsn = String(opts.dsn || process.env.SENTRY_DSN || '').trim();
  parsed = dsn ? parseDsn(dsn) : null;
  if (dsn && !parsed) dsn = ''; // 填错就当没开，绝不因为上报配置把面板搞挂
  release = String(opts.release || '');
  environment = String(opts.environment || process.env.SENTRY_ENVIRONMENT || 'production');
  return !!parsed;
}

function enabled() { return !!parsed; }
function publicDsn() { return parsed ? dsn : ''; }

function parseStack(stack) {
  if (!stack) return undefined;
  const frames = [];
  for (const line of String(stack).split('\n').slice(1, 51)) {
    const m = line.match(/at\s+(?:(.+?)\s+\()?(.+?):(\d+):(\d+)\)?$/);
    if (!m) continue;
    frames.push({
      function: (m[1] || '?').trim(),
      filename: m[2],
      lineno: Number(m[3]),
      colno: Number(m[4]),
      in_app: !m[2].includes('node_modules') && !m[2].startsWith('node:'),
    });
  }
  return frames.length ? { frames: frames.reverse() } : undefined;
}

function scrub(v, depth = 0) {
  // 上报前脱敏：密码/令牌/Key 类字段一律抹掉，别把秘密发去第三方
  if (depth > 4) return '[depth]';
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => scrub(x, depth + 1));
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v).slice(0, 40)) {
      out[k] = /pass|token|secret|key|cookie|auth/i.test(k) ? '[redacted]' : scrub(val, depth + 1);
    }
    return out;
  }
  if (typeof v === 'string') return v.slice(0, 2000);
  return v;
}

function send(event) {
  return new Promise((resolve) => {
    if (!parsed) return resolve(null);
    const now = Date.now();
    if (now - hourStart > 3600 * 1000) { hourStart = now; sentThisHour = 0; }
    if (sentThisHour >= MAX_PER_HOUR) return resolve(null);
    const fp = (event.exception?.values?.[0]?.type || '') + '|' + (event.exception?.values?.[0]?.value || event.message || '');
    if (now - (seen.get(fp) || 0) < DEDUPE_MS) return resolve(null);
    seen.set(fp, now);
    if (seen.size > 500) seen.clear();
    sentThisHour++;

    const eventId = crypto.randomBytes(16).toString('hex');
    event.event_id = eventId;
    const payload = JSON.stringify(event);
    const envelope =
      JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString(), dsn }) + '\n' +
      JSON.stringify({ type: 'event', length: Buffer.byteLength(payload) }) + '\n' +
      payload + '\n';
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.request({
      host: parsed.host,
      port: parsed.port,
      path: `/api/${parsed.projectId}/envelope/`,
      method: 'POST',
      timeout: 5000,
      headers: {
        'Content-Type': 'application/x-sentry-envelope',
        'Content-Length': Buffer.byteLength(envelope),
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=tshock-panel-lite/1.0, sentry_key=${parsed.publicKey}`,
      },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode >= 200 && res.statusCode < 300 ? eventId : null));
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.end(envelope);
  });
}

function baseEvent(level, tags, extra) {
  return {
    timestamp: Date.now() / 1000,
    platform: 'node',
    level: level || 'error',
    logger: 'tshock-panel',
    release: release || undefined,
    environment,
    tags: Object.assign({ runtime: 'backend' }, tags || {}),
    extra: extra ? scrub(extra) : undefined,
    sdk: { name: 'tshock-panel-lite', version: '1.0' },
  };
}

function captureException(err, opts = {}) {
  if (!parsed) return Promise.resolve(null);
  const e = err instanceof Error ? err : new Error(String(err));
  const event = baseEvent(opts.level, opts.tags, opts.extra);
  event.exception = {
    values: [{
      type: e.name || 'Error',
      value: String(e.message || e).slice(0, 2000),
      stacktrace: parseStack(e.stack),
    }],
  };
  if (opts.message) event.message = { formatted: String(opts.message).slice(0, 2000) };
  return send(event);
}

function captureMessage(message, opts = {}) {
  if (!parsed) return Promise.resolve(null);
  const event = baseEvent(opts.level || 'info', opts.tags, opts.extra);
  event.message = { formatted: String(message).slice(0, 2000) };
  return send(event);
}

module.exports = { init, enabled, publicDsn, captureException, captureMessage, parseDsn };
