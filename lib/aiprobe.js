'use strict';

/**
 * 批量探测一个网关下所有模型哪些真能用。
 *
 * 为什么要并发池：一个聚合网关动辄两三百个模型，串行一个个试得好几分钟，
 * 所以开 10 路并发、每个模型最多等 10 秒；跑完把结果落盘，页面轮询看进度。
 *
 * 只发一句 "hi" + max_tokens=1，成本可以忽略。
 */

const fs = require('fs');

const LIMIT = 10;
const TIMEOUT = 10000;
const MAX_MODELS = 300;

const state = {
  file: '',
  job: null
};

function load(file) {
  state.file = file;
  return state;
}

function readAll() {
  try {
    const j = JSON.parse(fs.readFileSync(state.file, 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch {
    return {};
  }
}

function saveAll(o) {
  try {
    fs.writeFileSync(state.file, JSON.stringify(o), 'utf8');
    return true;
  } catch {
    return false;
  }
}

/** 某个端点上次的检测结果 {at, results:[{model,ok,ms,err}]} */
function readCheck(epId) {
  return readAll()[epId] || null;
}

function writeCheck(epId, results) {
  const all = readAll();
  all[epId] = { at: Date.now(), results };
  saveAll(all);
}

async function testOne(base, apiKey, model) {
  const t0 = Date.now();
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
  try {
    const r = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 1,
        temperature: 0,
        stream: false
      }),
      signal: AbortSignal.timeout(TIMEOUT)
    });
    const ms = Date.now() - t0;
    const j = await r.json().catch(() => null);
    if (r.ok && j && (j.choices || j.output || j.result)) return { model, ok: true, ms, err: '' };
    const detail =
      (j && j.error && (j.error.message || j.error.code)) || (j && j.message) || 'HTTP ' + r.status;
    return { model, ok: false, ms, err: String(detail).slice(0, 160) };
  } catch (err) {
    return {
      model,
      ok: false,
      ms: Date.now() - t0,
      err: err.name === 'TimeoutError' || err.name === 'AbortError' ? '超时（10 秒）' : '连接失败'
    };
  }
}

/**
 * 开扫。不 await，直接跑在后台，页面靠 status() 轮询。
 * job 里 ok 按耗时升序排，第一个就是"最快可用"。
 */
function scan(opts) {
  const o = opts || {};
  if (state.job && state.job.running) {
    return { ok: false, error: '上一轮还在扫，等它跑完或者先取消' };
  }
  const list = (Array.isArray(o.models) ? o.models : []).slice(0, MAX_MODELS);
  if (!list.length) return { ok: false, error: '这个端点还没拉到模型列表，先点一次「测连通 + 数模型」' };
  const base = String(o.baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) return { ok: false, error: '端点没有 baseURL' };

  const job = {
    endpointId: String(o.endpointId || ''),
    total: list.length,
    done: 0,
    ok: [],
    bad: [],
    running: true,
    cancelled: false,
    auto: !!o.auto, // 定时自动选优触发的扫描，页面上标一下来源
    startedAt: Date.now(),
    finishedAt: 0
  };
  state.job = job;

  (async () => {
    let idx = 0;
    const runners = Array.from({ length: Math.min(LIMIT, list.length) }, async () => {
      while (idx < list.length) {
        if (job.cancelled) return;
        const model = list[idx++];
        const r = await testOne(base, o.apiKey || '', model);
        job.done++;
        if (r.ok) job.ok.push(r);
        else job.bad.push(r);
      }
    });
    await Promise.all(runners);
    job.running = false;
    job.finishedAt = Date.now();
    job.ok.sort((a, b) => a.ms - b.ms);
    // 中途取消就别覆盖上一次的完整结果，免得「可用 62」被截断成半截
    if (!job.cancelled) writeCheck(job.endpointId, [...job.ok, ...job.bad]);
    if (!job.cancelled && typeof o.onDone === 'function') {
      try {
        o.onDone(job);
      } catch {
        /* 回调出错别影响扫描本身 */
      }
    }
  })();

  return { ok: true, total: job.total };
}

function cancel() {
  if (state.job && state.job.running) {
    state.job.cancelled = true;
    return true;
  }
  return false;
}

function status() {
  const j = state.job;
  if (!j) return { running: false, total: 0, done: 0, ok: [], bad: [], okCount: 0, badCount: 0 };
  return {
    running: j.running,
    cancelled: j.cancelled,
    endpointId: j.endpointId,
    auto: !!j.auto,
    total: j.total,
    done: j.done,
    okCount: j.ok.length,
    badCount: j.bad.length,
    startedAt: j.startedAt,
    finishedAt: j.finishedAt,
    ok: j.ok.slice(0, 300),
    bad: j.bad.slice(0, 80)
  };
}

module.exports = { load, scan, cancel, status, readCheck, writeCheck, state };