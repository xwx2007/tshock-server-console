'use strict';
const crypto = require('crypto');

/**
 * 多 API 端点管理。
 *
 * 一个端点 = 一套 baseURL + Key + 当前模型，彼此独立；
 * 「启用」哪个就把它的地址/Key/模型写进 config.ai，AI 助手当场换过去。
 *
 * 存在 data/ai-endpoints.json。Key 明文落盘（和 config.json 一样只在本机），
 * 但返回给页面时只给尾号，避免整个 Key 在页面源码/截图里裸奔。
 */

const fs = require('fs');
const path = require('path');
const { normProtocol } = require('./ai');
const { checkUrlSync, assertNotPrivateUrl } = require('./ssrf');

const state = { file: '', active: '', endpoints: [] };

/* 已有文件里若存了私网/回环端点：照常加载显示、不崩、不擅自删，
 * 只是保存（upsert）时会被拒、发请求时被 lib/ai.js 拦截并提示改公网地址。 */
function load(file) {
  state.file = file;
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j && Array.isArray(j.endpoints)) {
      state.endpoints = j.endpoints
        .filter((e) => e && e.baseUrl)
        .map((e) => ({
          id: String(e.id || ''),
          name: String(e.name || '').trim() || String(e.baseUrl),
          baseUrl: String(e.baseUrl || '').trim(),
          protocol: normProtocol(e.protocol),
          apiKey: String(e.apiKey || ''),
          model: String(e.model || '').trim(),
          models: Array.isArray(e.models) ? e.models.map(String).slice(0, 300) : [],
          lastCheck: e.lastCheck || null
        }));
      state.active = String(j.active || '');
    }
  } catch {
    /* 第一次跑 */
  }
  return state;
}

function save() {
  try {
    fs.mkdirSync(path.dirname(state.file), { recursive: true });
    fs.writeFileSync(
      state.file,
      JSON.stringify({ active: state.active, endpoints: state.endpoints }, null, 2),
      { encoding: 'utf8', mode: 0o600 }
    );
    try { fs.chmodSync(state.file, 0o600); } catch {}
    return true;
  } catch {
    return false;
  }
}

function newId() {
  return 'ep_' + crypto.randomBytes(16).toString('hex');
}

function tail(key) {
  const k = String(key || '');
  return k ? k.slice(-4) : '';
}

/** 给页面看的版本：不带 Key 明文 */
function view() {
  return {
    active: state.active,
    endpoints: state.endpoints.map((e) => ({
      id: e.id,
      name: e.name,
      baseUrl: e.baseUrl,
      protocol: normProtocol(e.protocol),
      hasKey: !!e.apiKey,
      keyTail: tail(e.apiKey),
      model: e.model,
      modelCount: (e.models || []).length,
      models: (e.models || []).slice(0, 300),
      lastCheck: e.lastCheck
    }))
  };
}

function get(id) {
  return state.endpoints.find((e) => e.id === id) || null;
}

/**
 * 新增或更新。
 * body: {id?, name?, baseUrl, apiKey?, model?, keepKey?}
 * - 不给 id 就新建
 * - 更新时不传 apiKey 表示保留旧的
 */
function upsert(body) {
  const b = body || {};
  const baseUrl = String(b.baseUrl || '').trim();
  if (!baseUrl) return { ok: false, error: 'baseURL 不能为空' };
  // 保存时先拦私网/回环（同步层：字面 IP、localhost、内网后缀；域名解析层
  // 在发请求时由 assertNotPrivateUrl 兜底，upsert 是同步接口等不了 DNS）。
  // 校验放在改 state 之前，拒绝时不留半成品端点。
  const checked = checkUrlSync(baseUrl, 'AI 端点地址');
  if (!checked.ok) return { ok: false, error: checked.error };
  let e = b.id ? get(String(b.id)) : null;
  if (!e) {
    e = { id: newId(), name: '', baseUrl, protocol: 'openai', apiKey: '', model: '', models: [], lastCheck: null };
    state.endpoints.push(e);
  }
  e.baseUrl = baseUrl;
  if (typeof b.protocol === 'string' && b.protocol.trim()) e.protocol = normProtocol(b.protocol);
  if (!e.protocol) e.protocol = 'openai';
  if (typeof b.name === 'string' && b.name.trim()) e.name = b.name.trim();
  else if (!e.name) e.name = baseUrl.replace(/^https?:\/\//, '').replace(/\/v1\/?$/, '');
  if (typeof b.apiKey === 'string' && b.apiKey.trim()) e.apiKey = b.apiKey.trim();
  if (b.clearKey) e.apiKey = '';
  if (typeof b.model === 'string') e.model = b.model.trim();
  save();
  return { ok: true, endpoint: e };
}

function remove(id) {
  const before = state.endpoints.length;
  state.endpoints = state.endpoints.filter((e) => e.id !== id);
  if (state.active === id) state.active = '';
  save();
  return before !== state.endpoints.length;
}

function setActive(id) {
  const e = get(id);
  if (!e) return null;
  state.active = id;
  save();
  return e;
}

function setModels(id, models) {
  const e = get(id);
  if (!e) return null;
  e.models = Array.isArray(models) ? models.map(String).slice(0, 300) : [];
  save();
  return e;
}

function setCheck(id, check) {
  const e = get(id);
  if (!e) return null;
  e.lastCheck = check;
  save();
  return e;
}

module.exports = {
  load,
  save,
  view,
  get,
  upsert,
  remove,
  setActive,
  setModels,
  setCheck,
  state,
  // 供保存路由做含 DNS 解析的完整校验（async）：await assertNotPrivateUrl(baseUrl, 'AI 端点地址')
  assertNotPrivateUrl
};