'use strict';

/**
 * AI 客户端：支持 4 种接口协议，配置里用 protocol 切换。
 *   openai    —— OpenAI 兼容 POST {base}/chat/completions（DeepSeek / 通义 / Kimi / 智谱 / 豆包方舟 / OpenRouter …，默认）
 *                本地模型（Ollama / LM Studio）直连私网/回环地址会被 SSRF 拦截（见 lib/ssrf.js），需经公网域名/反向代理接入
 *   responses —— OpenAI Responses API  POST {base}/responses（OpenAI 新接口，GPT-5 等）
 *   anthropic —— Anthropic Messages API POST {base}/messages（Claude 原生，x-api-key + anthropic-version）
 *   gemini    —— Google Gemini 原生     POST {base}/models/{model}:generateContent（x-goog-api-key）
 *
 * 统一返回形状：{ ok, content, ms, usage, finish } 或 { ok:false, error }
 * 模型列表统一用 listModels()，各协议自动拼 /models 和鉴权头。
 */

const { assertNotPrivateUrl, fetchPublic } = require('./ssrf');

const DEFAULT_TIMEOUT = 60000;

const PROTOCOLS = [
  { id: 'openai', label: 'OpenAI 兼容（Chat Completions）' },
  { id: 'responses', label: 'OpenAI Responses（新接口）' },
  { id: 'anthropic', label: 'Anthropic Messages（Claude）' },
  { id: 'gemini', label: 'Google Gemini（原生）' },
];

function normProtocol(p) {
  const s = String(p || '').trim().toLowerCase();
  if (s === 'responses' || s === 'openai-responses' || s === 'response') return 'responses';
  if (s === 'anthropic' || s === 'claude' || s === 'messages') return 'anthropic';
  if (s === 'gemini' || s === 'google' || s === 'google-gemini') return 'gemini';
  return 'openai';
}

function protocolLabel(p) {
  const id = normProtocol(p);
  const hit = PROTOCOLS.find((x) => x.id === id);
  return hit ? hit.label : id;
}

function trimSlash(s) {
  return String(s || '').trim().replace(/\/+$/, '');
}

/**
 * 从一段文字里捞出第一个完整的 JSON 对象。
 * 为什么不用 lastIndexOf('}')：模型经常在 JSON 后面又补一段解释、甚至再吐一个对象，
 * 一刀切到最后一个 '}' 就会把中间的文字一起吞进去，JSON.parse 直接炸。
 */
function pickJsonObject(text) {
  const s = String(text || '');
  const start = s.indexOf('{');
  if (start < 0) return '';
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return '';
}

function strContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => (typeof c === 'string' ? c : c && (c.text || c.content || '')))
      .join('');
  }
  if (content == null) return '';
  return String(content);
}


/* ---- 发给模型前的脱敏 ----------------------------------------------------
 * 工具返回（日志/审计/文件/玩家列表）会拼进 messages 发到外部 AI 服务。
 * 这里是最后一道闸：已知密钥原文、常见密钥形状、密码/令牌赋值、公网 IP、UUID
 * 一律打码。局域网/本机 IP 保留（联机地址本来就要告诉用户）。 */
function redactSecrets(text, extraSecrets) {
  let s = String(text == null ? '' : text);
  for (const sec of extraSecrets || []) {
    const v = String(sec || '').trim();
    if (v.length >= 6) s = s.split(v).join('***');
  }
  s = s.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '***私钥已脱敏***');
  s = s.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 ***');
  s = s.replace(/\b(sk-[A-Za-z0-9_-]{12,}|rc-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g, '***');
  s = s.replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '***');
  // URL 里的账号密码与查询串密钥：https://user:pass@host / ?token=xxx
  s = s.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/@\s:]+:[^/@\s]+@/gi, '$1***:***@');
  s = s.replace(/([?&](?:token|password|passwd|pwd|api[_-]?key|secret|access[_-]?key)=)[^&\s"']+/gi, '$1***');
  // "password": "xxx" / password=xxx / 密码：xxx / ServerPassword xxx
  s = s.replace(/((?:panelPassword|serverPassword|password|passwd|pwd|api[_-]?key|access[_-]?key|secret|token|sentryDsn|private[_-]?key|面板密码|进服密码|密码|令牌|密钥)\\?["']?\s*[:=：]\s*\\?["']?)([^"'\s,}\]]+)/gi, '$1***');
  s = s.replace(/(\/password\s+)\S+/gi, '$1***');
  // UUID（玩家身份标识）
  s = s.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '***uuid***');
  // 公网 IPv4 打码，私网/本机保留
  s = s.replace(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g, (m, a, b) => {
    const x = Number(a), y = Number(b);
    if (x === 127 || x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || x === 0) return m;
    return x + '.*.*.*';
  });
  return s;
}
/* tool_calls.arguments 里常塞着命令和参数（密码、Key、公网 IP 都可能在里面），
 * 之前只脱 content 会漏掉这一路。arguments 多数是 JSON 字符串：能解析就按
 * 键名整值打码（password/token/… 的值不管长什么样都换成 ***）再逐个字符串
 * 过 redactSecrets；解析不了就整串过 redactSecrets。 */
const SENSITIVE_ARG_KEY = /(^|[_-])(password|passwd|pwd|api[_-]?key|access[_-]?key|secret|token|private[_-]?key|authorization|cookie|sentryDsn)([_-]|$)|密码|令牌|密钥/i;
function redactArgValue(value, extraSecrets, key) {
  if (key && SENSITIVE_ARG_KEY.test(String(key))) return '***';
  if (typeof value === 'string') return redactSecrets(value, extraSecrets);
  if (Array.isArray(value)) return value.map((v) => redactArgValue(v, extraSecrets, ''));
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) out[k] = redactArgValue(value[k], extraSecrets, k);
    return out;
  }
  return value;
}
function redactToolArguments(args, extraSecrets) {
  if (typeof args === 'string') {
    const t = args.trim();
    if (t.startsWith('{') || t.startsWith('[')) {
      try {
        return JSON.stringify(redactArgValue(JSON.parse(t), extraSecrets, ''));
      } catch { /* 不是合法 JSON，落到整串脱敏 */ }
    }
    return redactSecrets(args, extraSecrets);
  }
  if (args && typeof args === 'object') return redactArgValue(args, extraSecrets, '');
  return args;
}
function redactMessages(messages, extraSecrets) {
  return (Array.isArray(messages) ? messages : []).map((m) => {
    if (!m || typeof m !== 'object') return m;
    let out = m;
    if (typeof m.content === 'string') out = { ...out, content: redactSecrets(m.content, extraSecrets) };
    else if (Array.isArray(m.content)) {
      out = { ...out, content: m.content.map((c) => (c && typeof c.text === 'string' ? { ...c, text: redactSecrets(c.text, extraSecrets) } : c)) };
    }
    if (Array.isArray(m.tool_calls)) {
      out = {
        ...out,
        tool_calls: m.tool_calls.map((tc) => {
          if (!tc || typeof tc !== 'object') return tc;
          let next = tc;
          if (tc.function && typeof tc.function === 'object' && 'arguments' in tc.function) {
            next = { ...next, function: { ...tc.function, arguments: redactToolArguments(tc.function.arguments, extraSecrets) } };
          }
          if ('arguments' in tc) next = { ...next, arguments: redactToolArguments(tc.arguments, extraSecrets) };
          return next;
        }),
      };
    }
    if (m.function_call && typeof m.function_call === 'object' && 'arguments' in m.function_call) {
      out = { ...out, function_call: { ...m.function_call, arguments: redactToolArguments(m.function_call.arguments, extraSecrets) } };
    }
    return out;
  });
}

/**
 * 按协议拼出 { url, headers, body }。
 * messages 是统一格式 [{ role:'system'|'user'|'assistant', content:'...' }]。
 */
function buildChatRequest(cfg, protocol, messages, opts) {
  const o = opts || {};
  const base0 = trimSlash(cfg.baseUrl);
  const model = String(cfg.model || '').trim();
  const apiKey = String(cfg.apiKey || '').trim();
  const temperature = typeof o.temperature === 'number' ? o.temperature : cfg.temperature;
  const maxTokens = Number(o.maxTokens) || 0;
  const headers = { 'Content-Type': 'application/json' };
  const list = Array.isArray(messages) ? messages : [];

  if (protocol === 'anthropic') {
    let base = base0.replace(/\/messages$/, '');
    let url;
    if (/\/v1$/.test(base)) url = base + '/messages';
    else url = base + '/v1/messages';
    if (apiKey) headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
    const sys = [];
    const msgs = [];
    for (const m of list) {
      const role = m.role === 'assistant' ? 'assistant' : m.role === 'system' ? 'system' : 'user';
      const text = strContent(m.content);
      if (role === 'system') sys.push(text);
      else if (msgs.length && msgs[msgs.length - 1].role === role) msgs[msgs.length - 1].content += '\n\n' + text;
      else msgs.push({ role, content: text });
    }
    if (!msgs.length) msgs.push({ role: 'user', content: 'hi' });
    // Claude 的 messages 必须以 user 开头
    if (msgs[0].role !== 'user') msgs.unshift({ role: 'user', content: '（继续）' });
    const body = { model, max_tokens: maxTokens || 1024, messages: msgs };
    if (sys.length) body.system = sys.join('\n\n');
    if (typeof temperature === 'number') body.temperature = temperature;
    return { url, headers, body };
  }

  if (protocol === 'gemini') {
    let base = base0.replace(/\/models\/.+?:generateContent$/, '').replace(/\/models$/, '');
    if (!/\/(v1beta|v1|v1alpha)$/.test(base)) base += '/v1beta';
    const url = base + '/models/' + encodeURIComponent(model) + ':generateContent';
    if (apiKey) headers['x-goog-api-key'] = apiKey;
    const sys = [];
    const contents = [];
    for (const m of list) {
      const text = strContent(m.content);
      if (m.role === 'system') {
        sys.push(text);
        continue;
      }
      const role = m.role === 'assistant' ? 'model' : 'user';
      if (contents.length && contents[contents.length - 1].role === role) contents[contents.length - 1].parts[0].text += '\n\n' + text;
      else contents.push({ role, parts: [{ text }] });
    }
    if (!contents.length) contents.push({ role: 'user', parts: [{ text: 'hi' }] });
    if (contents[0].role !== 'user') contents.unshift({ role: 'user', parts: [{ text: '（继续）' }] });
    const body = { contents, generationConfig: {} };
    if (sys.length) body.system_instruction = { parts: [{ text: sys.join('\n\n') }] };
    if (typeof temperature === 'number') body.generationConfig.temperature = temperature;
    if (maxTokens) body.generationConfig.maxOutputTokens = maxTokens;
    return { url, headers, body };
  }

  if (protocol === 'responses') {
    let base = base0.replace(/\/responses$/, '');
    const url = base + '/responses';
    if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
    const sys = [];
    const input = [];
    for (const m of list) {
      const text = strContent(m.content);
      if (m.role === 'system') sys.push(text);
      else input.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: text });
    }
    if (!input.length) input.push({ role: 'user', content: 'hi' });
    const body = { model, input };
    if (sys.length) body.instructions = sys.join('\n\n');
    if (typeof temperature === 'number') body.temperature = temperature;
    if (maxTokens) body.max_output_tokens = maxTokens;
    return { url, headers, body };
  }

  // openai 兼容（默认）
  let base = base0.replace(/\/chat\/completions$/, '');
  const url = base + '/chat/completions';
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
  const body = { model, messages: list, stream: false, temperature };
  if (maxTokens) body.max_tokens = maxTokens;
  return { url, headers, body };
}

/** 把各协议的返回解析成 { ok, content, usage, finish } */
function parseChatResponse(protocol, json) {
  if (!json || typeof json !== 'object') return { ok: false, error: '返回不是 JSON 对象' };
  if (protocol === 'anthropic') {
    if (json.error) return { ok: false, error: String(json.error.message || json.error.type || 'Anthropic 返回错误') };
    const blocks = Array.isArray(json.content) ? json.content : [];
    const text = blocks
      .filter((b) => b && (b.type === 'text' || typeof b.text === 'string'))
      .map((b) => b.text || '')
      .join('');
    return { ok: true, content: text, usage: json.usage || null, finish: json.stop_reason || '' };
  }
  if (protocol === 'gemini') {
    if (json.error) return { ok: false, error: String(json.error.message || 'Gemini 返回错误') };
    const cand = Array.isArray(json.candidates) ? json.candidates[0] : null;
    const parts = cand && cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
    const text = parts
      .map((p) => (p && typeof p.text === 'string' ? p.text : ''))
      .join('');
    const finish = (cand && cand.finishReason) || (json.promptFeedback && json.promptFeedback.blockReason) || '';
    return { ok: true, content: text, usage: json.usageMetadata || null, finish };
  }
  if (protocol === 'responses') {
    if (json.error) return { ok: false, error: String(json.error.message || json.error.code || 'Responses 返回错误') };
    let text = '';
    if (typeof json.output_text === 'string' && json.output_text) text = json.output_text;
    if (!text && Array.isArray(json.output)) {
      for (const item of json.output) {
        if (!item) continue;
        if (item.type === 'output_text' && typeof item.text === 'string') {
          text += item.text;
          continue;
        }
        if (Array.isArray(item.content)) {
          for (const c of item.content) {
            if (c && (c.type === 'output_text' || c.type === 'text') && typeof c.text === 'string') text += c.text;
          }
        }
      }
    }
    if (!text && json.incomplete_details && json.incomplete_details.reason) {
      return { ok: true, content: '', usage: json.usage || null, finish: json.incomplete_details.reason };
    }
    return { ok: true, content: text, usage: json.usage || null, finish: json.status || '' };
  }
  // openai 兼容
  const choice = json && Array.isArray(json.choices) ? json.choices[0] : null;
  const content = choice && choice.message ? choice.message.content : null;
  if (typeof content !== 'string') {
    if (json.error) return { ok: false, error: String(json.error.message || json.error.code || '服务返回错误') };
    return { ok: false, error: '返回里没有 choices[0].message.content' };
  }
  return { ok: true, content, usage: json.usage || null, finish: choice.finish_reason || '' };
}

/**
 * 发一次对话（不走全局配置，直接传 cfg：{ baseUrl, apiKey, model, protocol, temperature, timeoutMs }）。
 * 面板连通测试、端点探测、批量测速都走这一个口子。
 */
async function chatOnce(cfg, messages, opts) {
  const o = opts || {};
  const c = Object.assign({ protocol: 'openai', baseUrl: '', apiKey: '', model: '', temperature: 0.3, timeoutMs: DEFAULT_TIMEOUT }, cfg || {});
  const base0 = trimSlash(c.baseUrl);
  const model = String(c.model || '').trim();
  if (!base0 || !model) return { ok: false, error: 'AI 还没配置：去「设置」页填 baseURL 和模型名' };
  const protocol = normProtocol(c.protocol);
  if (!/^https?:\/\//i.test(base0)) return { ok: false, error: 'baseURL 要以 http:// 或 https:// 开头' };
  // SSRF：私网/回环端点直接拒绝（已有配置存了私网地址也只是这里报错，不崩）
  try {
    await assertNotPrivateUrl(base0, 'AI 端点地址');
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
  if (protocol === 'gemini' && !String(c.apiKey || '').trim()) return { ok: false, error: 'Gemini 需要 API Key' };
  let req;
  try {
    req = buildChatRequest(c, protocol, redactMessages(messages, [c.apiKey]), o);
  } catch (e) {
    return { ok: false, error: '组装请求失败：' + ((e && e.message) || e) };
  }
  const t0 = Date.now();
  let res;
  let text;
  try {
    res = await fetchPublic(req.url, {
      method: 'POST',
      headers: req.headers,
      body: JSON.stringify(req.body),
      signal: AbortSignal.timeout(Number(c.timeoutMs) || DEFAULT_TIMEOUT),
    }, { label: 'AI 端点地址' });
    text = await res.text();
  } catch (e) {
    if (e && e.code === 'SSRF_BLOCKED') return { ok: false, error: e.message };
    const msg = e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? '请求超时，模型太久没回' : (e && e.message) || String(e);
    return { ok: false, error: '连不上：' + msg };
  }
  if (!res.ok) {
    let hint = '';
    if (res.status === 401 || res.status === 403) hint = '（Key 不对或没权限）';
    else if (res.status === 404) hint = '（baseURL、模型名或协议选错了）';
    else if (res.status === 429) hint = '（限流或余额不够）';
    else if (res.status >= 500) hint = '（服务端自己出错了）';
    return { ok: false, error: `HTTP ${res.status} ${hint} ${redactSecrets(text, [c.apiKey]).slice(0, 240)}`.trim(), status: res.status };
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: '返回的不是 JSON：' + redactSecrets(text, [c.apiKey]).slice(0, 240) };
  }
  const pr = parseChatResponse(protocol, json);
  const ms = Date.now() - t0;
  if (!pr.ok) return { ok: false, error: pr.error, ms };
  if (!String(pr.content || '').trim() && !o.allowEmpty) {
    return {
      ok: false,
      error: '模型回了个空消息' + (pr.finish ? '（' + pr.finish + '）' : '') + '，多半是 max_tokens 太小被推理过程吃掉，或这个模型不支持非流式',
      ms,
    };
  }
  return { ok: true, content: pr.content, ms, usage: pr.usage || null, finish: pr.finish || '', protocol };
}

/** 拉模型列表：按协议拼地址和鉴权头，统一返回 { ok, models:[], error } */
async function listModels(cfg, timeoutMs) {
  const c = cfg || {};
  const protocol = normProtocol(c.protocol);
  const base0 = trimSlash(c.baseUrl);
  const apiKey = String(c.apiKey || '').trim();
  if (!base0) return { ok: false, models: [], error: '还没填 baseURL' };
  if (!/^https?:\/\//i.test(base0)) return { ok: false, models: [], error: 'baseURL 要以 http:// 或 https:// 开头' };
  try {
    await assertNotPrivateUrl(base0, 'AI 端点地址');
  } catch (e) {
    return { ok: false, models: [], error: (e && e.message) || String(e) };
  }
  const headers = {};
  let url;
  if (protocol === 'anthropic') {
    let base = base0.replace(/\/messages$/, '');
    url = /\/v1$/.test(base) ? base + '/models' : base + '/v1/models';
    if (apiKey) headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (protocol === 'gemini') {
    let base = base0.replace(/\/models\/.+?:generateContent$/, '').replace(/\/models$/, '');
    if (!/\/(v1beta|v1|v1alpha)$/.test(base)) base += '/v1beta';
    url = base + '/models';
    if (apiKey) headers['x-goog-api-key'] = apiKey;
  } else {
    let base = base0.replace(/\/(chat\/completions|responses)$/, '');
    url = base + '/models';
    if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
  }
  try {
    const r = await fetchPublic(url, { headers, signal: AbortSignal.timeout(timeoutMs || 12000) }, { label: 'AI 端点地址' });
    const j = await r.json().catch(() => null);
    if (!r.ok) {
      const detail = j && j.error && (j.error.message || j.error.type) ? ' ' + (j.error.message || j.error.type) : '';
      let hint = '';
      if (r.status === 401 || r.status === 403) hint = 'API Key 不对或没填（不要 Key 的服务除外），检查 Key 有没有填错、是不是这个服务的 Key。';
      else if (r.status === 404) hint = 'baseURL 或协议选错了，这个地址没有模型列表接口。';
      else if (r.status === 429) hint = '被限流了，或额度/余额不够。';
      return { ok: false, models: [], status: r.status, error: ('HTTP ' + r.status + ' ' + hint + detail).trim() };
    }
    const arr = (j && (j.data || j.models || j.result)) || [];
    let models = (Array.isArray(arr) ? arr : [])
      .map((x) => (typeof x === 'string' ? x : x && (x.id || x.name || x.model)))
      .filter(Boolean)
      .map((x) => String(x))
      .map((s) => (protocol === 'gemini' ? s.replace(/^models\//, '') : s));
    models = [...new Set(models)].slice(0, 300);
    return { ok: true, models, error: '' };
  } catch (e) {
    if (e && e.code === 'SSRF_BLOCKED') return { ok: false, models: [], error: e.message };
    const msg = e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? '拉取超时' : '拉不到：' + ((e && e.message) || e);
    return { ok: false, models: [], error: msg };
  }
}

class AI {
  constructor(cfg) {
    this.cfg = {};
    this.set(cfg);
  }

  set(cfg) {
    this.cfg = Object.assign(
      {
        enabled: false,
        protocol: 'openai',
        baseUrl: '',
        apiKey: '',
        model: '',
        timeoutMs: DEFAULT_TIMEOUT,
        temperature: 0.3,
      },
      cfg || {}
    );
    this.cfg.protocol = normProtocol(this.cfg.protocol);
  }

  /** 填了地址和模型就算配好了（Key 不是必须的：不要 Key 的 OpenAI 兼容中转也能连；私网/回环地址会在发请求时被 SSRF 拦截） */
  get configured() {
    return !!(trimSlash(this.cfg.baseUrl) && String(this.cfg.model || '').trim());
  }

  get usable() {
    return this.configured && !!this.cfg.enabled;
  }

  status() {
    const key = String(this.cfg.apiKey || '');
    return {
      configured: this.configured,
      enabled: !!this.cfg.enabled,
      protocol: normProtocol(this.cfg.protocol),
      protocolLabel: protocolLabel(this.cfg.protocol),
      baseUrl: this.cfg.baseUrl || '',
      model: this.cfg.model || '',
      hasKey: !!key,
      keyTail: key ? key.slice(-4) : '',
      timeoutMs: this.cfg.timeoutMs || DEFAULT_TIMEOUT,
      temperature: typeof this.cfg.temperature === 'number' ? this.cfg.temperature : 0.3,
    };
  }

  async chat(messages, opts) {
    const o = opts || {};
    if (!this.configured) {
      return { ok: false, error: 'AI 还没配置：去「设置」页填 baseURL 和模型名' };
    }
    if (!this.usable && !o.force) {
      return { ok: false, error: 'AI 助手开关是关的：去「设置」页打开' };
    }
    const r = await chatOnce(this.cfg, messages, o);
    if (!r.ok) return { ok: false, error: r.error };
    return { ok: true, content: r.content, ms: r.ms, usage: r.usage || null };
  }

  /** 让模型输出一段 JSON 并把最外层对象捞出来（模型常裹 markdown 代码块） */
  async chatJson(messages, opts) {
    const r = await this.chat(messages, opts);
    if (!r.ok) return r;
    const raw = r.content;
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
    const candidate = (fenced ? fenced[1] : raw).trim();
    const obj = pickJsonObject(candidate);
    if (!obj) {
      return { ok: false, error: '模型没给出 JSON：' + raw.slice(0, 200) };
    }
    try {
      return { ok: true, data: JSON.parse(obj), ms: r.ms, usage: r.usage };
    } catch (e) {
      // 兜底：有些模型会留尾逗号 {"a":1,}，清一遍再试
      try {
        return { ok: true, data: JSON.parse(obj.replace(/,\s*([}\]])/g, '$1')), ms: r.ms, usage: r.usage };
      } catch {
        return { ok: false, error: 'JSON 解析失败：' + (e && e.message) };
      }
    }
  }
}

module.exports = { AI, chatOnce, listModels, normProtocol, protocolLabel, PROTOCOLS, redactSecrets, redactMessages, assertNotPrivateUrl };