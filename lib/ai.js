'use strict';

/**
 * 极简的 OpenAI 兼容客户端。
 *
 * 为什么只做这一种协议：现在国内外的服务（OpenAI、DeepSeek、通义、Kimi、智谱、
 * 豆包方舟、各家中转站、以及本机的 Ollama / LM Studio / vLLM）基本都开了
 * `/v1/chat/completions` 这个形状的接口。只按这个形状写，只要改 baseURL + 模型名
 * 就能换服务商，不用为每家写一份适配代码。
 */

const DEFAULT_TIMEOUT = 60000;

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

class AI {
  constructor(cfg) {
    this.cfg = {};
    this.set(cfg);
  }

  set(cfg) {
    this.cfg = Object.assign(
      {
        enabled: false,
        baseUrl: '',
        apiKey: '',
        model: '',
        timeoutMs: DEFAULT_TIMEOUT,
        temperature: 0.3
      },
      cfg || {}
    );
  }

  /** 填了地址和模型就算配好了（Key 不是必须的：本机 Ollama 不要 Key） */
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
      baseUrl: this.cfg.baseUrl || '',
      model: this.cfg.model || '',
      hasKey: !!key,
      keyTail: key ? key.slice(-4) : '',
      timeoutMs: this.cfg.timeoutMs || DEFAULT_TIMEOUT
    };
  }

  endpoint() {
    let b = trimSlash(this.cfg.baseUrl);
    if (!/\/chat\/completions$/.test(b)) b += '/chat/completions';
    return b;
  }

  async chat(messages, opts) {
    const o = opts || {};
    if (!this.configured) {
      return { ok: false, error: 'AI 还没配置：去「设置」页填 baseURL 和模型名' };
    }
    if (!this.usable && !o.force) {
      return { ok: false, error: 'AI 助手开关是关的：去「设置」页打开' };
    }
    const body = {
      model: String(this.cfg.model).trim(),
      messages,
      stream: false,
      temperature: typeof o.temperature === 'number' ? o.temperature : this.cfg.temperature
    };
    if (o.maxTokens) body.max_tokens = o.maxTokens;

    const headers = { 'Content-Type': 'application/json' };
    if (this.cfg.apiKey) headers.Authorization = 'Bearer ' + this.cfg.apiKey;

    const t0 = Date.now();
    let res;
    let text;
    try {
      res = await fetch(this.endpoint(), {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.cfg.timeoutMs || DEFAULT_TIMEOUT)
      });
      text = await res.text();
    } catch (e) {
      const msg = e && e.name === 'TimeoutError' ? '请求超时，模型太久没回' : (e && e.message) || String(e);
      return { ok: false, error: '连不上：' + msg };
    }

    if (!res.ok) {
      let hint = '';
      if (res.status === 401 || res.status === 403) hint = '（Key 不对或没权限）';
      else if (res.status === 404) hint = '（baseURL 或模型名不对）';
      else if (res.status === 429) hint = '（限流或余额不够）';
      else if (res.status >= 500) hint = '（服务端自己出错了）';
      return { ok: false, error: `HTTP ${res.status} ${hint} ${String(text).slice(0, 240)}`.trim() };
    }

    let json;
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, error: '返回的不是 JSON：' + String(text).slice(0, 240) };
    }
    const choice = json && Array.isArray(json.choices) ? json.choices[0] : null;
    const content = choice && choice.message ? choice.message.content : null;
    if (typeof content !== 'string') {
      return { ok: false, error: '返回里没有 choices[0].message.content' };
    }
    if (!content.trim() && !(o && o.allowEmpty)) {
      const fr = choice && choice.finish_reason;
      return {
        ok: false,
        error:
          '模型回了个空消息' +
          (fr ? '（finish_reason=' + fr + '）' : '') +
          '，多半是 max_tokens 太小被推理过程吃掉，或这个模型不支持非流式'
      };
    }
    return { ok: true, content, ms: Date.now() - t0, usage: json.usage || null };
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

module.exports = { AI };
