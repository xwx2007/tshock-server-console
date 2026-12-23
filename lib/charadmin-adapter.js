'use strict';

/**
 * charadmin 适配层：把前端 public/charadmin.js 约定的端点映射到后端
 * lib/charadmin.js 的逻辑，不改前端、也不改后端。
 *
 * 前端约定端点                          后端实际端点
 *   GET  /api/charadmin/characters     GET characters + 逐人 GET character/inventory
 *                                      + GET economy（余额）+ GET collection?kind=warps
 *   POST /api/charadmin/character/update
 *                                      character/vitals、character/inventory、
 *                                      character/fields、account（组/临时组）
 *   POST /api/charadmin/online/action  POST online（heal/buff/godmode/tp）
 *                                      + rawcmd（/warp send）；mana/clearBuffs 无对应
 *                                      TShock 命令，如实报错不假装成功
 *   GET  /api/charadmin/economy        GET economy（rows -> accounts 形状转换）
 *   POST /api/charadmin/economy        POST economy/set（set/balance、add|subtract/delta、
 *                                      transfer 两笔 delta，失败尝试回滚）
 *   GET/POST /api/charadmin/manage/:kind
 *                                      regions/houses/warps/homes -> collection 系列
 *                                      （字段名按表结构内省翻译）；bans -> 直读 Bans 表
 *                                      （后端集合里没有玩家封禁，用其 _internals；
 *                                      分页 ?page=&pageSize=，兼容 limit/offset，
 *                                      无参默认第一页 500 条同旧行为）；
 *                                      tempgroups -> account.tempGroup；
 *                                      ips/uuids 无独立表，如实说明不支持
 *   POST /api/charadmin/world          rain/wind -> 后端 world；time/bloodmoon/eclipse/
 *                                      invasion/boss/meteor/butcher/settle/save/autosave/
 *                                      difficulty（/worldmode + 存档）-> REST/rawcmd；
 *                                      slimeRain/sandstorm/
 *                                      lanternNight/party 无标准命令，如实报错
 *
 * 做法：用捕获式 route 注册后端，把 handler 收进表里；除被适配层接管的
 * 三条（GET characters、GET economy、POST world）外，其余后端路由原样
 * 注册到面板。适配层内部调用后端 handler 时传假 req（带原请求的
 * headers/socket 供会话与审计用，__body 供 readBody 包装直接取），
 * 假 res 收 sendJson 的输出。这样后端鉴权、备份、校验全部复用。
 *
 * 同步语义：请求体 syncAllMachines/syncAll 为真时对全部实例执行
 * （血蓝走后端 syncAll 一次同步全部本机库）；machineIds 非空时只对
 * 勾选实例逐台执行；都没有时只对当前实例。主实例失败直接报错，
 * 其余实例失败汇总进 warning，不掩盖。
 */

const charadmin = require('./charadmin');
const { TShockClient } = require('./rest');

const MANAGE_KINDS = ['regions', 'houses', 'warps', 'bans', 'homes', 'ips', 'uuids', 'tempgroups'];
const COLLECTION_KINDS = { regions: 'regions', houses: 'houses', warps: 'warps', homes: 'homes' };

/* 背包分区：前端 section+slot <-> SSC Inventory 绝对格号。
   misc 拼钱币/弹药（50-57）与饰品栏（88-92）；93-97 饰品染料、178 垃圾桶、
   179-218 护卫熔炉、259+ 预设前端没有对应分区，不展示也改不了。 */
const SECTIONS = [
  { key: 'inventory', ranges: [[0, 49]] },
  { key: 'armor', ranges: [[58, 77]] },
  { key: 'dyes', ranges: [[78, 87]] },
  { key: 'misc', ranges: [[50, 57], [88, 92]] },
  { key: 'piggy', ranges: [[98, 137]] },
  { key: 'safe', ranges: [[138, 177]] },
  { key: 'void', ranges: [[219, 258]] }
];
const SECTION_PAD = { armor: 20, dyes: 10, misc: 13 };

function absToSection(absSlot) {
  for (const s of SECTIONS) {
    let base = 0;
    for (const [lo, hi] of s.ranges) {
      if (absSlot >= lo && absSlot <= hi) return { section: s.key, slot: base + (absSlot - lo) };
      base += hi - lo + 1;
    }
  }
  return null;
}
function sectionToAbs(section, slot) {
  const s = SECTIONS.find((x) => x.key === section);
  if (!s || !Number.isInteger(slot) || slot < 0) return null;
  let base = 0;
  for (const [lo, hi] of s.ranges) {
    const size = hi - lo + 1;
    if (slot < base + size) return lo + (slot - base);
    base += size;
  }
  return null;
}

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function fail(status, error) { const e = new Error(error); e.status = status; return e; }
function cmdArg(value, label) {
  const s = String(value == null ? '' : value).trim();
  if (!s || s.length > 80 || /["\\\u0000-\u001f\u007f]/.test(s)) {
    throw fail(400, `${label} 不合法（不能为空、不能含引号或控制字符）`);
  }
  return /\s/.test(s) ? `"${s}"` : s;
}

function register(helpers) {
  const h = helpers || {};
  const missing = ['route', 'sendJson', 'readBody', 'getSession', 'passwordOn', 'getConfig', 'activeServerOf', 'callTs']
    .filter((k) => typeof h[k] !== 'function');
  if (missing.length) throw new Error('charadmin-adapter.register 缺少 helpers：' + missing.join(', '));
  const { route, sendJson } = h;
  const audit = typeof h.audit === 'function' ? h.audit : () => {};
  const config = () => h.getConfig() || {};

  /* ---- 注册后端并捕获 handler ---- */
  const backend = new Map(); // "METHOD path" -> handler
  charadmin.register({
    route: (method, pathname, handler) => backend.set(method + ' ' + pathname, handler),
    sendJson,
    readBody: async (req) => (req && req.__body !== undefined ? req.__body : h.readBody(req)),
    audit,
    logLine: h.logLine,
    getConfig: h.getConfig,
    activeServerOf: h.activeServerOf,
    callTs: h.callTs,
    getSession: h.getSession,
    passwordOn: h.passwordOn,
    saveConfig: h.saveConfig
  });
  const OVERRIDDEN = new Set(['GET /api/charadmin/characters', 'GET /api/charadmin/economy', 'POST /api/charadmin/world']);
  for (const [key, handler] of backend) {
    if (OVERRIDDEN.has(key)) continue;
    const sp = key.indexOf(' ');
    route(key.slice(0, sp), key.slice(sp + 1), handler);
  }

  /* 内部调用后端 handler，返回 {status, json} */
  async function callBackend(req, method, pathname, opts) {
    const o = opts || {};
    const handler = backend.get(method + ' ' + pathname);
    if (!handler) return { status: 404, json: { ok: false, error: '后端没有这个接口：' + pathname } };
    const qs = o.query ? '?' + new URLSearchParams(o.query).toString() : '';
    const fakeReq = {
      method, url: pathname + qs,
      headers: (req && req.headers) || {},
      socket: (req && req.socket) || {},
      __body: o.body !== undefined ? o.body : {}
    };
    const fakeRes = {
      statusCode: 0, body: '',
      writeHead(status) { this.statusCode = status; },
      end(body) { this.body = body == null ? '' : String(body); }
    };
    await handler(fakeReq, fakeRes, new URL(fakeReq.url, 'http://localhost'));
    let json = null;
    try { json = JSON.parse(fakeRes.body); } catch { /* 非 JSON 时下面兜底 */ }
    return { status: fakeRes.statusCode || 500, json: json || { ok: false, error: '后端返回了非 JSON 内容' } };
  }

  /* 适配层自己的路由：与后端一致先自查登录态（参观模式 GET 默认放行） */
  function add(method, pathname, handler) {
    route(method, pathname, async (req, res, url) => {
      if (h.passwordOn() && !h.getSession(req)) {
        return sendJson(res, 401, { ok: false, error: '要登录后才能用角色管理。先点右上角「登录」输入面板密码。', needLogin: true, guest: true });
      }
      try {
        await handler(req, res, url || new URL(req.url, 'http://localhost'));
      } catch (e) {
        const status = e && e.status ? e.status : (/请求体/.test(String(e && e.message)) ? 400 : 500);
        sendJson(res, status, { ok: false, error: status >= 500 ? '服务器内部错误，细节已记进面板日志' : ((e && e.message) || '请求失败') });
      }
    });
  }

  function instanceOf(id) {
    const cfg = config();
    const list = Array.isArray(cfg.servers) ? cfg.servers : [];
    if (id) return list.find((s) => String(s.id) === String(id)) || null;
    return h.activeServerOf(cfg) || list[0] || null;
  }
  function machines() {
    return (config().servers || []).map((s) => ({ id: String(s.id), name: s.name || String(s.id), remote: !!s.remote }));
  }
  /* 当前世界在远程机器上：数据库不在本机，离线编辑（角色/经济/区域等）不读不报错，
     返回 remote 标记让前端隐藏离线区；世界控制与在线操作仍走该实例 REST。 */
  function activeRemote() { const a = instanceOf(); return !!(a && a.remote); }
  const REMOTE_NOTE = '当前世界在远程机器上，离线编辑（角色数值、经济、区域等）已隐藏；世界控制和在线操作走 REST 在线执行。';
  /* 目标实例：[undefined]=只当前实例；否则 id 列表（当前实例排第一） */
  function targetIds(body) {
    const cfg = config();
    const list = cfg.servers || [];
    const active = h.activeServerOf(cfg);
    const activeId = active ? String(active.id) : '';
    let ids = null;
    if (body && (body.syncAllMachines || body.syncAll)) ids = list.map((s) => String(s.id));
    else if (body && Array.isArray(body.machineIds) && body.machineIds.length) ids = body.machineIds.map(String);
    if (!ids || !ids.length) return [undefined];
    ids = [...new Set(ids)];
    ids.sort((a, b) => (a === activeId ? -1 : b === activeId ? 1 : 0));
    return ids;
  }
  function instanceName(id) {
    if (!id) { const a = instanceOf(); return a ? (a.name || a.id) : '当前实例'; }
    const s = instanceOf(id);
    return s ? (s.name || s.id) : id;
  }
  /**
   * 对每个目标实例执行 fn(instanceId) -> {status, json}。
   * 主实例（第一个）失败抛错带其 error；其余失败收进 warnings。
   * 返回 {primary: json, warnings: [string], notes: [string]}
   */
  async function forTargets(body, fn) {
    const ids = targetIds(body);
    const warnings = [];
    const notes = [];
    let primary = null;
    for (let i = 0; i < ids.length; i++) {
      const r = await fn(ids[i]);
      const json = (r && r.json) || { ok: false, error: '无响应' };
      if (!json.ok) {
        // 后端 world 这类接口把错误放在 results.<字段>.error 里，提出来别只报「执行失败」
        let errText = json.error || '';
        if (!errText && isObj(json.results)) {
          errText = Object.entries(json.results)
            .filter(([, v]) => v && !v.ok)
            .map(([k, v]) => `${k}：${v.error || v.warning || '失败'}`).join('；');
        }
        if (i === 0) throw fail(r.status && r.status >= 400 ? r.status : 400, errText || '执行失败');
        warnings.push(`同步到「${instanceName(ids[i])}」失败：${errText || '未知错误'}`);
        continue;
      }
      if (i === 0) primary = json;
      if (json.warning) warnings.push(json.warning);
      if (json.note) notes.push(json.note);
      if (Array.isArray(json.synced)) {
        for (const s of json.synced) {
          if (!s.ok && !s.skipped) warnings.push(`同步到「${s.instanceName || s.instanceId}」失败：${s.error || '未知错误'}`);
        }
      }
    }
    return { primary: primary || { ok: true }, warnings, notes };
  }
  function reply(res, extra, agg) {
    const warning = [...new Set((agg && agg.warnings) || [])].join('；');
    const note = [...new Set((agg && agg.notes) || [])].join('；');
    sendJson(res, 200, { ok: true, ...(extra || {}), ...(note ? { note } : {}), ...(warning ? { warning } : {}) });
  }

  /* 非当前实例的 REST 直连（当前实例走面板 callTs，含演示模式与连接状态） */
  async function restFor(instanceId, pathname, params) {
    const cfg = config();
    const active = h.activeServerOf(cfg);
    if (!instanceId || (active && String(instanceId) === String(active.id))) {
      return h.callTs(pathname, params || {});
    }
    const inst = instanceOf(instanceId);
    if (!inst) return { ok: false, error: '没有这个实例：' + instanceId, data: null };
    const client = new TShockClient({
      host: inst.host || (cfg.tshock || {}).host || '127.0.0.1',
      restPort: Number(inst.restPort || (cfg.tshock || {}).restPort || 7878),
      token: inst.token || '',
      timeoutMs: 6000
    });
    return client.call(pathname, params || {});
  }
  async function rawcmdFor(instanceId, cmd) {
    const r = await restFor(instanceId, '/v3/server/rawcmd', { cmd });
    const response = r && r.data && typeof r.data.response === 'string' ? r.data.response : '';
    return {
      status: r && r.ok ? 200 : 502,
      json: r && r.ok
        ? { ok: true, cmd, response, note: response ? `命令 ${cmd} 回显：${response}` : '' }
        : { ok: false, cmd, error: (r && r.error) || 'REST 没通' }
    };
  }

  /* ================= 角色列表（富集形状） ================= */
  add('GET', '/api/charadmin/characters', async (req, res) => {
    if (activeRemote()) {
      return sendJson(res, 200, { ok: true, remote: true, offlineSupported: false, characters: [], machines: machines(), warps: [], note: REMOTE_NOTE });
    }
    const base = await callBackend(req, 'GET', '/api/charadmin/characters');
    if (!base.json.ok) {
      return sendJson(res, base.status, { ...base.json, characters: [], machines: machines(), warps: [] });
    }
    // 余额（经济表认不出/没装时为空，不挡角色列表）
    const balanceByKey = new Map();
    try {
      const eco = await callBackend(req, 'GET', '/api/charadmin/economy');
      if (eco.json.ok && eco.json.found) {
        for (const row of eco.json.rows || []) {
          if (row._account != null) balanceByKey.set(String(row._account).toLowerCase(), row._balance);
        }
      }
    } catch { /* 余额是附加信息 */ }
    // 传送点名（给传送下拉用）
    let warps = [];
    try {
      const w = await callBackend(req, 'GET', '/api/charadmin/collection', { query: { kind: 'warps', limit: '200' } });
      if (w.json.ok && w.json.found) {
        warps = (w.json.rows || []).map((row) => {
          const k = Object.keys(row).find((x) => /^(warp_?name|name)$/i.test(x));
          return k ? { name: String(row[k]) } : null;
        }).filter(Boolean);
      }
    } catch { /* 同上 */ }

    const characters = [];
    for (const c of base.json.characters || []) {
      const sections = {};
      for (const s of SECTIONS) sections[s.key] = [];
      let invNote = '';
      try {
        const inv = await callBackend(req, 'GET', '/api/charadmin/character/inventory', { query: { name: c.name } });
        if (inv.json.ok) {
          for (const slot of inv.json.slots || []) {
            if (slot.empty) continue;
            const pos = absToSection(slot.slot);
            if (!pos) continue; // 前端无对应分区的格子不展示
            sections[pos.section].push({
              slot: pos.slot, netID: slot.netId, name: '', stack: slot.stack, prefix: slot.prefix
            });
          }
        } else invNote = inv.json.error || '';
      } catch (e) { invNote = e.message; }
      // 常用分区补空格子让用户能点选放入；存钱罐/保险箱/虚空袋有物品才展示
      for (const [key, pad] of Object.entries(SECTION_PAD)) {
        const have = new Set(sections[key].map((x) => x.slot));
        for (let i = 0; i < pad; i++) {
          if (!have.has(i)) sections[key].push({ slot: i, netID: 0, name: '', stack: 0, prefix: 0 });
        }
        sections[key].sort((a, b) => a.slot - b.slot);
      }
      const out = {
        id: String(c.id), name: c.name, account: c.name, group: c.group || '',
        online: !!c.online, ip: (c.knownIps || []).join(', '), uuid: c.uuid || '',
        home: '', tempGroup: '', position: '',
        hp: c.health == null ? 0 : c.health, maxHp: c.maxHealth == null ? 0 : c.maxHealth,
        mp: c.mana == null ? 0 : c.mana, maxMp: c.maxMana == null ? 0 : c.maxMana,
        fields: {
          spawnX: c.spawnX, spawnY: c.spawnY,
          deathsPVE: c.deathsPVE, deathsPVP: c.deathsPVP,
          questsCompleted: c.questsCompleted,
          ...(c.teamSupported ? { team: c.team } : {}),
          ...(c.boosts || {})
        },
        inventory: sections.inventory, armor: sections.armor, dyes: sections.dyes, misc: sections.misc,
        ...(sections.piggy.length ? { piggy: sections.piggy } : {}),
        ...(sections.safe.length ? { safe: sections.safe } : {}),
        ...(sections.void.length ? { void: sections.void } : {}),
        ...(invNote ? { inventoryError: invNote } : {})
      };
      const bal = balanceByKey.has(String(c.name).toLowerCase())
        ? balanceByKey.get(String(c.name).toLowerCase())
        : balanceByKey.get(String(c.id).toLowerCase());
      if (bal !== undefined) out.balance = bal;
      characters.push(out);
    }
    sendJson(res, 200, {
      ok: true, characters, machines: machines(), warps,
      source: base.json.source, note: base.json.note || ''
    });
  });

  /* ================= 角色更新 ================= */
  add('POST', '/api/charadmin/character/update', async (req, res) => {
    const body = await h.readBody(req);
    const name = String(body.name || body.account || '').trim();
    if (!name) throw fail(400, '缺少玩家名 name');
    const changes = isObj(body.changes) ? body.changes : {};
    const fields = isObj(changes.fields) ? changes.fields : null;

    /* ---- 先校验不支持的改法，避免改一半才报错 ---- */
    const invEdits = [];
    if (Array.isArray(changes.inventory)) {
      for (const it of changes.inventory) {
        const abs = sectionToAbs(String(it.section || 'inventory'), Number(it.slot));
        if (abs === null) throw fail(400, `格子位置不认识：${it.section} 第 ${it.slot} 格`);
        if ((it.netID === null || it.netID === undefined) && it.name) {
          throw fail(400, `离线改格子需要填数字物品 ID，物品名「${it.name}」没法换算（面板物品表只有名字没有 ID）。填数字 ID，或去「背包」页在线发放。`);
        }
        const netId = Number(it.netID) || 0;
        if (netId === 0) invEdits.push({ slot: abs, clear: true });
        else invEdits.push({ slot: abs, netId, stack: Number(it.stack) || 1, prefix: Number(it.prefix) || 0 });
      }
    }
    let groupChange = '';
    let tempGroup = '';
    const fieldValues = {};
    const boostValues = {};
    const dropped = [];
    if (fields) {
      if (fields.name && String(fields.name).trim() !== name) {
        throw fail(400, '改角色名/账号名不支持（会牵动 UUID、权限组与各插件记录）。要换名请在游戏里重新注册账号。');
      }
      if (fields.account && String(fields.account).trim() !== String(body.account || name).trim()) {
        throw fail(400, '改账号名不支持（会牵动 UUID、权限组与各插件记录）。');
      }
      if (fields.home && String(fields.home).trim()) {
        throw fail(400, '家的位置在本页改不了（Essentials 家数据格式各插件不一）。去下方「家的位置」管理里改，或游戏内 /home set。');
      }
      if (fields.tempGroup && String(fields.tempGroup).trim()) tempGroup = String(fields.tempGroup).trim();
      // 组没变就不下发，免得组名不在 GroupList 里时保存字段被误伤
      if (fields.group && String(fields.group).trim()) {
        let current = null;
        try {
          const cur = await callBackend(req, 'GET', '/api/charadmin/character', { query: { name } });
          if (cur.json.ok && cur.json.character) current = cur.json.character.group || '';
        } catch { /* 查不到就照常下发 */ }
        if (current === null || String(fields.group).trim() !== current) groupChange = String(fields.group).trim();
      }
      for (const [k, v] of Object.entries(fields)) {
        if (['name', 'account', 'group', 'tempGroup', 'home'].includes(k)) continue;
        if (['spawnX', 'spawnY', 'deathsPVE', 'deathsPVP', 'questsCompleted', 'team'].includes(k)) {
          if (v !== null && v !== undefined && v !== '') fieldValues[k] = Number(v);
        } else if (charadmin.BOOST_COLUMNS.includes(k)) {
          boostValues[k] = !!v;
        } else dropped.push(k);
      }
    }
    const vitals = {};
    if (changes.hp !== undefined) vitals.health = changes.hp;
    if (changes.maxHp !== undefined) vitals.maxHealth = changes.maxHp;
    if (changes.mp !== undefined) vitals.mana = changes.mp;
    if (changes.maxMp !== undefined) vitals.maxMana = changes.maxMp;
    const hasVitals = Object.keys(vitals).length > 0;
    const hasFields = Object.keys(fieldValues).length > 0 || Object.keys(boostValues).length > 0;
    if (!hasVitals && !invEdits.length && !hasFields && !groupChange && !tempGroup) {
      throw fail(400, '没有可保存的改动');
    }

    const agg = { warnings: [], notes: [] };
    const merge = (a) => { agg.warnings.push(...a.warnings); agg.notes.push(...a.notes); };

    if (hasVitals) {
      if (body.syncAllMachines || body.syncAll) {
        // 后端 syncAll 一次同步全部本机库（远程逐台报告）
        const r = await callBackend(req, 'POST', '/api/charadmin/character/vitals',
          { body: { name, ...vitals, syncAll: true } });
        if (!r.json.ok) throw fail(r.status >= 400 ? r.status : 400, r.json.error || '保存数值失败');
        merge(await forTargets({ machineIds: [] }, async () => r));
      } else {
        merge(await forTargets(body, (instanceId) =>
          callBackend(req, 'POST', '/api/charadmin/character/vitals', { body: { name, ...vitals, instanceId } })));
      }
    }
    if (invEdits.length) {
      merge(await forTargets(body, (instanceId) =>
        callBackend(req, 'POST', '/api/charadmin/character/inventory', { body: { name, edits: invEdits, instanceId } })));
    }
    if (hasFields) {
      merge(await forTargets(body, (instanceId) =>
        callBackend(req, 'POST', '/api/charadmin/character/fields', {
          body: { name, ...fieldValues, ...(Object.keys(boostValues).length ? { boosts: boostValues } : {}), instanceId }
        })));
    }
    if (groupChange || tempGroup) {
      merge(await forTargets(body, (instanceId) =>
        callBackend(req, 'POST', '/api/charadmin/account', {
          body: {
            name, instanceId,
            ...(groupChange ? { group: groupChange } : {}),
            ...(tempGroup ? { tempGroup: { group: tempGroup } } : {})
          }
        })));
    }
    if (dropped.length) agg.warnings.push('这些字段本页不支持、没有保存：' + dropped.join(', '));
    audit(req, 'charadmin.adapter.character.update', { name, parts: { vitals: hasVitals, inventory: invEdits.length, fields: hasFields, group: !!groupChange, tempGroup: !!tempGroup } }, 'ok');
    reply(res, {}, agg);
  });

  /* ================= 在线操作 ================= */
  add('POST', '/api/charadmin/online/action', async (req, res) => {
    const body = await h.readBody(req);
    const player = String(body.player || '').trim();
    if (!player) throw fail(400, '缺少玩家名 player');
    const action = String(body.action || '');
    let agg;
    if (action === 'heal') {
      agg = await forTargets(body, (instanceId) =>
        callBackend(req, 'POST', '/api/charadmin/online', { body: { action: 'heal', player, instanceId } }));
    } else if (action === 'mana') {
      throw fail(400, 'TShock 没有回满魔力的命令（/heal 只回血）。可以给增益「Mana Regeneration」，或等自然回复。');
    } else if (action === 'clearBuffs') {
      throw fail(400, 'TShock 没有清除全部增益的命令，增益到期会自己消失。');
    } else if (action === 'buff') {
      agg = await forTargets(body, (instanceId) =>
        callBackend(req, 'POST', '/api/charadmin/online', {
          body: { action: 'buff', player, buffId: body.buffId, seconds: Number(body.duration) || 300, instanceId }
        }));
    } else if (action === 'godmode') {
      agg = await forTargets(body, (instanceId) =>
        callBackend(req, 'POST', '/api/charadmin/online', { body: { action: 'godmode', player, instanceId } }));
      agg.warnings.push('无敌是开关式命令：面板读不到当前状态，这次发送是切换一次（开/关按钮效果相同），以游戏内提示为准');
    } else if (action === 'teleport') {
      const targetType = String(body.targetType || '');
      if (targetType === 'player') {
        if (!body.target) throw fail(400, '没有可选的在线玩家');
        agg = await forTargets(body, (instanceId) =>
          callBackend(req, 'POST', '/api/charadmin/online', { body: { action: 'tp', player, targetPlayer: body.target, instanceId } }));
      } else if (targetType === 'xy') {
        agg = await forTargets(body, (instanceId) =>
          callBackend(req, 'POST', '/api/charadmin/online', { body: { action: 'tp', player, x: body.x, y: body.y, instanceId } }));
      } else if (targetType === 'warp') {
        if (!body.target) throw fail(400, '没有可选的传送点');
        agg = await forTargets(body, (instanceId) =>
          rawcmdFor(instanceId, `/warp send ${cmdArg(body.target, '传送点名')} ${cmdArg(player, '玩家名')}`));
      } else if (targetType === 'home') {
        const cur = await callBackend(req, 'GET', '/api/charadmin/character', { query: { name: player } });
        const c = cur.json && cur.json.character;
        if (!c || !(Number(c.spawnX) >= 0) || !(Number(c.spawnY) >= 0)) {
          throw fail(400, '这个角色没有床出生点记录，传不回家。用坐标传送，或让他在游戏里先睡床设出生点。');
        }
        agg = await forTargets(body, (instanceId) =>
          callBackend(req, 'POST', '/api/charadmin/online', { body: { action: 'tp', player, x: c.spawnX, y: c.spawnY, instanceId } }));
        agg.notes.push(`已按床出生点坐标 ${c.spawnX}, ${c.spawnY} 传送`);
      } else if (targetType === 'spawn') {
        const r = await restFor(undefined, '/world/read');
        const data = r && r.ok && isObj(r.data) ? r.data : {};
        const pick = (re) => {
          const k = Object.keys(data).find((x) => re.test(x));
          return k ? Number(data[k]) : NaN;
        };
        const x = pick(/spawn.*x/i);
        const y = pick(/spawn.*y/i);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          throw fail(400, '读不到世界出生点坐标（/world/read 没给），传不了出生点。用坐标传送代替。');
        }
        agg = await forTargets(body, (instanceId) =>
          callBackend(req, 'POST', '/api/charadmin/online', { body: { action: 'tp', player, x, y, instanceId } }));
        agg.notes.push(`已按世界出生点坐标 ${x}, ${y} 传送`);
      } else {
        throw fail(400, '不支持的传送目标：' + targetType);
      }
    } else {
      throw fail(400, '不支持的在线操作：' + action);
    }
    audit(req, 'charadmin.adapter.online.' + action, { player }, 'ok');
    reply(res, {}, agg);
  });

  /* ================= 经济 ================= */
  add('GET', '/api/charadmin/economy', async (req, res) => {
    if (activeRemote()) {
      return sendJson(res, 200, { ok: true, remote: true, offlineSupported: false, found: false, accounts: [], currency: '', note: REMOTE_NOTE });
    }
    const r = await callBackend(req, 'GET', '/api/charadmin/economy');
    if (!r.json.ok) return sendJson(res, r.status, { ...r.json, accounts: [] });
    const accounts = (r.json.rows || []).map((row) => ({
      id: String(row._account), name: String(row._account), account: String(row._account),
      balance: row._balance == null ? 0 : row._balance
    }));
    sendJson(res, 200, {
      ok: true, found: !!r.json.found, accounts, currency: '',
      note: r.json.note || '', meta: r.json.meta || null, source: r.json.source
    });
  });

  add('POST', '/api/charadmin/economy', async (req, res) => {
    const body = await h.readBody(req);
    const name = String(body.name || body.account || '').trim();
    const action = String(body.action || '');
    const amount = Number(body.amount);
    if (!name) throw fail(400, '缺少账户名');
    if (!Number.isFinite(amount)) throw fail(400, '金额必须是数字');
    const setBalance = (instanceId, who, payload) =>
      callBackend(req, 'POST', '/api/charadmin/economy/set', { body: { name: who, ...payload, instanceId } });
    let agg;
    if (action === 'set') {
      agg = await forTargets(body, (instanceId) => setBalance(instanceId, name, { balance: amount }));
    } else if (action === 'add' || action === 'subtract') {
      agg = await forTargets(body, (instanceId) =>
        setBalance(instanceId, name, { delta: action === 'add' ? amount : -amount }));
    } else if (action === 'transfer') {
      const to = String(body.to || '').trim();
      if (!to) throw fail(400, '转账要填收款人');
      if (to.toLowerCase() === name.toLowerCase()) throw fail(400, '不能转给自己');
      if (!(amount > 0)) throw fail(400, '转账金额必须大于 0');
      agg = await forTargets(body, async (instanceId) => {
        const out = await setBalance(instanceId, name, { delta: -amount });
        if (!out.json.ok) return out;
        const into = await setBalance(instanceId, to, { delta: amount });
        if (!into.json.ok) {
          const back = await setBalance(instanceId, name, { delta: amount });
          return {
            status: into.status,
            json: {
              ok: false,
              error: `转给「${to}」失败：${into.json.error || '未知错误'}；已${back.json.ok ? '把钱退回转出账户' : '尝试退款但退款也失败，请手动核对余额'}`
            }
          };
        }
        return { status: 200, json: { ok: true, note: `已从「${name}」转 ${amount} 给「${to}」` } };
      });
    } else {
      throw fail(400, '不支持的经济操作：' + action + '（可选 set/add/subtract/transfer）');
    }
    audit(req, 'charadmin.adapter.economy.' + action, { name, amount, to: body.to || '' }, 'ok');
    reply(res, {}, agg);
  });

  /* ================= 通用管理 manage/:kind ================= */
  const FIELD_COLS = {
    name: ['RegionName', 'WarpName', 'HouseName', 'HomeName', 'Name'],
    x: ['X1', 'X', 'PosX', 'PositionX', 'WarpX', 'HomeX'],
    y: ['Y1', 'Y', 'PosY', 'PositionY', 'WarpY', 'HomeY'],
    width: ['Width', 'W'],
    height: ['Height', 'H'],
    owner: ['Owner', 'OwnerName', 'Account', 'PlayerName', 'Username', 'UserIds'],
    group: ['GroupName', 'Group', 'Groups'],
    protected: ['Protected', 'Protection', 'IsProtected'],
    public: ['Public', 'IsPublic']
  };
  const NUM_FIELDS = new Set(['x', 'y', 'width', 'height']);
  const BOOL_FIELDS = new Set(['protected', 'public']);
  const colIn = (columns, candidates) => {
    const byLower = new Map((columns || []).map((c) => [String(c.name || c).toLowerCase(), c.name || c]));
    for (const cand of candidates) {
      const hit = byLower.get(cand.toLowerCase());
      if (hit) return hit;
    }
    return '';
  };
  const rowVal = (row, col) => {
    if (!col) return undefined;
    const k = Object.keys(row).find((x) => x.toLowerCase() === col.toLowerCase());
    return k ? row[k] : undefined;
  };

  function collectionRowToItem(row, columns) {
    const item = { id: row.Id != null ? row.Id : (row.ID != null ? row.ID : (row.id != null ? row.id : row.__rowid)) };
    for (const [field, candidates] of Object.entries(FIELD_COLS)) {
      const col = colIn(columns, candidates);
      const v = rowVal(row, col);
      if (v !== undefined) item[field] = BOOL_FIELDS.has(field) ? !!Number(v) : v;
    }
    const x1 = Number(rowVal(row, colIn(columns, ['X1'])));
    const x2 = Number(rowVal(row, colIn(columns, ['X2'])));
    const y1 = Number(rowVal(row, colIn(columns, ['Y1'])));
    const y2 = Number(rowVal(row, colIn(columns, ['Y2'])));
    if (item.width === undefined && Number.isFinite(x1) && Number.isFinite(x2)) item.width = x2 - x1;
    if (item.height === undefined && Number.isFinite(y1) && Number.isFinite(y2)) item.height = y2 - y1;
    return item;
  }
  function itemToValues(item, columns) {
    const values = {};
    const dropped = [];
    for (const [field, candidates] of Object.entries(FIELD_COLS)) {
      if (!(field in item)) continue;
      const v = item[field];
      const col = colIn(columns, candidates);
      if (!col) {
        const meaningful = BOOL_FIELDS.has(field) ? !!v : (v !== null && v !== undefined && String(v).trim() !== '');
        if (meaningful) dropped.push(field);
        continue;
      }
      if (BOOL_FIELDS.has(field)) values[col] = v ? 1 : 0;
      else if (NUM_FIELDS.has(field)) { if (v !== null && v !== undefined && v !== '') values[col] = Number(v); }
      else if (v !== null && v !== undefined) values[col] = String(v);
    }
    // 宽高落到 X2/Y2（区域表是两角坐标，没有 Width 列）
    const x2col = colIn(columns, ['X2']);
    const y2col = colIn(columns, ['Y2']);
    const xcol = colIn(columns, FIELD_COLS.x);
    const ycol = colIn(columns, FIELD_COLS.y);
    if (x2col && xcol && values[xcol] !== undefined && item.width !== null && item.width !== undefined && item.width !== '') {
      values[x2col] = Number(values[xcol]) + Number(item.width);
      const di = dropped.indexOf('width'); if (di >= 0) dropped.splice(di, 1);
    }
    if (y2col && ycol && values[ycol] !== undefined && item.height !== null && item.height !== undefined && item.height !== '') {
      values[y2col] = Number(values[ycol]) + Number(item.height);
      const di = dropped.indexOf('height'); if (di >= 0) dropped.splice(di, 1);
    }
    return { values, dropped };
  }
  async function fetchCollection(req, kind, instanceId) {
    const r = await callBackend(req, 'GET', '/api/charadmin/collection',
      { query: { kind, limit: '500', ...(instanceId ? { instanceId } : {}) } });
    return r;
  }
  function keyForRow(row, columns) {
    const pkCols = (columns || []).filter((c) => c.pk).map((c) => c.name);
    const key = {};
    for (const col of pkCols) {
      const v = rowVal(row, col);
      if (v !== undefined && v !== null) key[col] = v;
    }
    if (Object.keys(key).length) return key;
    const idCol = colIn(columns, ['Id', 'ID']);
    if (idCol && rowVal(row, idCol) != null) return { [idCol]: rowVal(row, idCol) };
    const nameCol = colIn(columns, FIELD_COLS.name);
    if (nameCol && rowVal(row, nameCol) != null) return { [nameCol]: rowVal(row, nameCol) };
    return null;
  }
  function findRow(rows, id) {
    return (rows || []).find((row) => {
      const rid = row.Id != null ? row.Id : (row.ID != null ? row.ID : (row.id != null ? row.id : row.__rowid));
      return String(rid) === String(id);
    }) || null;
  }

  /* bans：后端集合没有玩家封禁表，用其 _internals 直读 Bans 表 */
  function bansTable(instanceId) {
    const inst = instanceOf(instanceId);
    if (!inst) throw fail(404, '没有这个实例');
    if (inst.remote) throw fail(400, '远程实例的数据库不在本机，封禁名单读不到');
    const { dbFilesFor, listTables, tableColumns } = charadmin._internals;
    for (const dbPath of dbFilesFor(config(), inst)) {
      let tables = [];
      try { tables = listTables(dbPath); } catch { continue; }
      const table = tables.find((t) => /^bans$/i.test(t));
      if (table) return { dbPath, table, columns: tableColumns(dbPath, table) };
    }
    return null;
  }
  const BAN_PREFIX = { ip: 'ip:', uuid: 'uuid:', name: '' };
  function banRowToItem(row) {
    const ident = String(rowVal(row, 'Identifier') || '');
    let type = 'name';
    let identifier = ident;
    if (/^ip:/i.test(ident)) { type = 'ip'; identifier = ident.slice(3); }
    else if (/^uuid:/i.test(ident)) { type = 'uuid'; identifier = ident.slice(5); }
    return {
      id: row.Id != null ? row.Id : (row.ID != null ? row.ID : row.__rowid),
      identifier, type,
      reason: rowVal(row, 'Reason') || '',
      expires: rowVal(row, 'Expiration') || rowVal(row, 'Expiry') || rowVal(row, 'Expires') || ''
    };
  }
  function banValues(item, columns) {
    const values = {};
    const dropped = [];
    const type = ['name', 'ip', 'uuid'].includes(item.type) ? item.type : 'name';
    const identifier = String(item.identifier || '').trim();
    if (!identifier) throw fail(400, '封禁对象不能为空');
    const idCol = colIn(columns, ['Identifier']);
    if (!idCol) throw fail(400, 'Bans 表没有 Identifier 列，认不出封禁对象列');
    values[idCol] = BAN_PREFIX[type] + identifier;
    const reasonCol = colIn(columns, ['Reason']);
    if (item.reason) { if (reasonCol) values[reasonCol] = String(item.reason); else dropped.push('reason'); }
    const expCol = colIn(columns, ['Expiration', 'Expiry', 'Expires']);
    if (item.expires) { if (expCol) values[expCol] = String(item.expires); else dropped.push('expires'); }
    return { values, dropped };
  }
  const quoteIdent = (n) => '"' + String(n).replace(/"/g, '""') + '"';

  /* bans 分页参数：?page=1&pageSize=50（page 也可填 last 跳最后一页），
     兼容 ?limit=&offset= 写法；都不带时 page=1、pageSize=500，
     与旧版「一次最多回 500 条」的行为一致，老调用不用改。
     pageSize 上限 500，防一次把整表拉爆；非法值回落默认值不报错。 */
  const BAN_PAGE_MAX = 500;
  function banPageParams(url) {
    const q = url && url.searchParams ? url.searchParams : new URLSearchParams();
    const intOf = (name, dflt) => {
      const n = Number(q.get(name));
      return q.has(name) && Number.isFinite(n) ? Math.floor(n) : dflt;
    };
    const pageSize = Math.min(BAN_PAGE_MAX, Math.max(1, intOf('pageSize', intOf('limit', BAN_PAGE_MAX))));
    if (q.has('offset')) {
      const offset = Math.max(0, intOf('offset', 0));
      return { pageSize, offset, page: Math.floor(offset / pageSize) + 1, fromOffset: true, last: false };
    }
    const last = q.get('page') === 'last';
    const page = last ? 1 : Math.min(1000000, Math.max(1, intOf('page', 1)));
    return { pageSize, offset: (page - 1) * pageSize, page, fromOffset: false, last };
  }
  /* 按 id 直查一条封禁（update/delete 定位用），不再扫前 500 条找，
     第 501 条之后也能改删。先按 Id 列查、查不到再按 rowid 查
     （Id 列存在但为空时前端拿到的 id 是 rowid）；WITHOUT ROWID 表
     没有 rowid，退到不带 rowid 的查法。 */
  function findBanRow(hit, idCol, id) {
    const { dbQuery } = charadmin._internals;
    const table = quoteIdent(hit.table);
    const tries = [];
    if (idCol) tries.push([`SELECT rowid AS __rowid, * FROM ${table} WHERE CAST(${quoteIdent(idCol)} AS TEXT) = ? LIMIT 1`, [String(id)]]);
    if (Number.isFinite(Number(id)) && String(id).trim() !== '') {
      tries.push([`SELECT rowid AS __rowid, * FROM ${table} WHERE rowid = ? LIMIT 1`, [Number(id)]]);
    }
    if (idCol) tries.push([`SELECT * FROM ${table} WHERE CAST(${quoteIdent(idCol)} AS TEXT) = ? LIMIT 1`, [String(id)]]);
    for (const [sql, params] of tries) {
      try {
        const rows = dbQuery(hit.dbPath, sql, params);
        if (rows.length) return rows[0];
      } catch { /* 这条查法不适用于这张表（如无 rowid），试下一条 */ }
    }
    return null;
  }

  for (const kind of MANAGE_KINDS) {
    add('GET', '/api/charadmin/manage/' + kind, async (req, res, url) => {
      if (activeRemote() && kind !== 'tempgroups') {
        return sendJson(res, 200, { ok: true, remote: true, offlineSupported: false, found: false, items: [], note: REMOTE_NOTE });
      }
      if (kind === 'ips' || kind === 'uuids') {
        return sendJson(res, 200, {
          ok: true, items: [],
          note: 'IP/UUID 没有独立名单表：每个账号的已知 IP 与 UUID 在上方角色卡片的字段里看。本页不提供名单增删。'
        });
      }
      if (kind === 'tempgroups') {
        return sendJson(res, 200, {
          ok: true, items: [],
          note: '临时组是会话级的，面板读不到当前名单；「新建一条」会给在线玩家设临时组。'
        });
      }
      if (kind === 'bans') {
        const paging = banPageParams(url);
        const hit = bansTable(undefined);
        if (!hit) {
          return sendJson(res, 200, {
            ok: true, items: [], found: false,
            total: 0, page: 1, pageSize: paging.pageSize, totalPages: 1, offset: 0, hasMore: false,
            note: '没找到 Bans 表（服务器还没启动过，或数据库不在本机）'
          });
        }
        const { dbQuery } = charadmin._internals;
        const totalRow = dbQuery(hit.dbPath, `SELECT COUNT(*) AS total FROM ${quoteIdent(hit.table)}`)[0] || {};
        const total = Number(totalRow.total) || 0;
        const totalPages = Math.max(1, Math.ceil(total / paging.pageSize));
        // page=last 或页码超界时落到最后一页（删掉末页最后一条后重拉不会看到空页）；
        // offset 写法保持原义，超界就回空列表。
        let { page, offset } = paging;
        if (!paging.fromOffset) {
          if (paging.last || page > totalPages) page = totalPages;
          offset = (page - 1) * paging.pageSize;
        }
        // 稳定排序分页才不会漏/重：优先 rowid，WITHOUT ROWID 表退到 Id 列
        const idCol = colIn(hit.columns, ['Id', 'ID']);
        let rows;
        try {
          rows = dbQuery(hit.dbPath,
            `SELECT rowid AS __rowid, * FROM ${quoteIdent(hit.table)} ORDER BY rowid LIMIT ? OFFSET ?`,
            [paging.pageSize, offset]);
        } catch {
          rows = dbQuery(hit.dbPath,
            `SELECT * FROM ${quoteIdent(hit.table)}${idCol ? ` ORDER BY ${quoteIdent(idCol)}` : ''} LIMIT ? OFFSET ?`,
            [paging.pageSize, offset]);
        }
        return sendJson(res, 200, {
          ok: true, found: true, items: rows.map(banRowToItem),
          total, page, pageSize: paging.pageSize, totalPages, offset,
          hasMore: offset + rows.length < total,
          note: '直改数据库：运行中改封禁可能被内存缓存覆盖，改完建议重载或重启世界确认'
        });
      }
      const r = await fetchCollection(req, COLLECTION_KINDS[kind], undefined);
      if (!r.json.ok) return sendJson(res, r.status, { ...r.json, items: [] });
      const columns = (r.json.meta && r.json.meta.columns) || [];
      sendJson(res, 200, {
        ok: true, found: !!r.json.found,
        items: (r.json.rows || []).map((row) => collectionRowToItem(row, columns)),
        note: r.json.note || (r.json.found ? '直改数据库：核心/插件缓存可能不立即生效，改完建议重载或重启世界确认' : '')
      });
    });

    add('POST', '/api/charadmin/manage/' + kind, async (req, res) => {
      const body = await h.readBody(req);
      const action = String(body.action || '');
      const item = isObj(body.item) ? body.item : {};
      if (!['create', 'update', 'delete'].includes(action)) throw fail(400, '不支持的操作：' + action);

      if (kind === 'ips' || kind === 'uuids') {
        throw fail(400, 'IP/UUID 没有独立名单表，本页不支持增删。账号的已知 IP 与 UUID 在上方角色卡片字段里看。');
      }
      if (kind === 'tempgroups') {
        if (action === 'delete') throw fail(400, '临时组没法远程撤销，等它到期或玩家下线自动失效。');
        const player = String(item.player || '').trim();
        const group = String(item.group || '').trim();
        if (!player || !group) throw fail(400, '临时组要填玩家和组名');
        const agg = await forTargets(body, (instanceId) =>
          callBackend(req, 'POST', '/api/charadmin/account', { body: { name: player, tempGroup: { group }, instanceId } }));
        if (item.expires) agg.warnings.push('到期时间本页没法设定（临时组时长走命令参数），已按默认时长设置');
        audit(req, 'charadmin.adapter.manage.tempgroups', { player, group }, 'ok');
        return reply(res, {}, agg);
      }
      if (kind === 'bans') {
        const agg = await forTargets(body, async (instanceId) => {
          const hit = bansTable(instanceId);
          if (!hit) return { status: 404, json: { ok: false, error: '没找到 Bans 表' } };
          const { dbRun } = charadmin._internals;
          const idCol = colIn(hit.columns, ['Id', 'ID']);
          try {
            if (action === 'create') {
              const { values, dropped } = banValues(item, hit.columns);
              const entries = Object.entries(values);
              const r = dbRun(hit.dbPath, [{
                sql: `INSERT INTO ${quoteIdent(hit.table)} (${entries.map(([k]) => quoteIdent(k)).join(', ')}) VALUES (${entries.map(() => '?').join(', ')})`,
                params: entries.map(([, v]) => v)
              }], { backup: true });
              return { status: 200, json: { ok: true, backup: r.backup, ...(dropped.length ? { warning: '这些字段表里没有对应列、没保存：' + dropped.join(', ') } : {}) } };
            }
            // update/delete 按 id 直查定位行（不扫列表，第 501 条之后也找得到）
            const row = findBanRow(hit, idCol, body.id);
            if (!row) return { status: 404, json: { ok: false, error: '没有这一条封禁记录（可能已被删，刷新看看）' } };
            const where = idCol && rowVal(row, idCol) != null
              ? { sql: `${quoteIdent(idCol)} = ?`, params: [rowVal(row, idCol)] }
              : { sql: 'rowid = ?', params: [row.__rowid] };
            if (action === 'delete') {
              const r = dbRun(hit.dbPath, [{ sql: `DELETE FROM ${quoteIdent(hit.table)} WHERE ${where.sql}`, params: where.params }], { backup: true });
              return { status: 200, json: { ok: true, backup: r.backup } };
            }
            const { values, dropped } = banValues(item, hit.columns);
            const entries = Object.entries(values);
            const r = dbRun(hit.dbPath, [{
              sql: `UPDATE ${quoteIdent(hit.table)} SET ${entries.map(([k]) => `${quoteIdent(k)} = ?`).join(', ')} WHERE ${where.sql}`,
              params: [...entries.map(([, v]) => v), ...where.params]
            }], { backup: true });
            return { status: 200, json: { ok: true, backup: r.backup, ...(dropped.length ? { warning: '这些字段表里没有对应列、没保存：' + dropped.join(', ') } : {}) } };
          } catch (e) {
            return { status: e.status || 500, json: { ok: false, error: e.message } };
          }
        });
        audit(req, 'charadmin.adapter.manage.bans.' + action, { id: body.id || '' }, 'ok');
        return reply(res, {}, agg);
      }

      /* regions/houses/warps/homes -> 后端 collection */
      const collKind = COLLECTION_KINDS[kind];
      const agg = await forTargets(body, async (instanceId) => {
        const cur = await fetchCollection(req, collKind, instanceId);
        if (!cur.json.ok) return cur;
        if (!cur.json.found) {
          return { status: 404, json: { ok: false, error: cur.json.note || `没发现 ${kind} 对应的表（插件没装或表名不在候选里）` } };
        }
        const columns = (cur.json.meta && cur.json.meta.columns) || [];
        if (action === 'create') {
          const { values, dropped } = itemToValues(item, columns);
          if (!Object.keys(values).length) return { status: 400, json: { ok: false, error: '填的字段在表里都没有对应列，建不了' } };
          const r = await callBackend(req, 'POST', '/api/charadmin/collection/upsert',
            { body: { kind: collKind, values, instanceId } });
          if (r.json.ok && dropped.length) r.json.warning = '这些字段表里没有对应列、没保存：' + dropped.join(', ');
          return r;
        }
        const row = findRow(cur.json.rows, body.id);
        if (!row) return { status: 404, json: { ok: false, error: '没有这一条记录（可能已被删，刷新看看）' } };
        const key = keyForRow(row, columns);
        if (!key) return { status: 400, json: { ok: false, error: '这张表认不出主键/唯一列，不敢改删这一条' } };
        if (action === 'delete') {
          return callBackend(req, 'POST', '/api/charadmin/collection/delete',
            { body: { kind: collKind, key, instanceId } });
        }
        const { values, dropped } = itemToValues(item, columns);
        if (!Object.keys(values).length) return { status: 400, json: { ok: false, error: '填的字段在表里都没有对应列，改不了' } };
        const r = await callBackend(req, 'POST', '/api/charadmin/collection/upsert',
          { body: { kind: collKind, key, values, instanceId } });
        if (r.json.ok && dropped.length) r.json.warning = '这些字段表里没有对应列、没保存：' + dropped.join(', ');
        return r;
      });
      audit(req, `charadmin.adapter.manage.${kind}.${action}`, { id: body.id || '' }, 'ok');
      reply(res, {}, agg);
    });
  }

  /* ================= 世界控制 ================= */
  const UNSUPPORTED_WORLD = {
    slimeRain: '史莱姆雨没有标准 TShock 命令（只能自然触发或装插件），本页不支持。',
    sandstorm: '沙尘暴没有独立开关命令（/rain 是雨/沙尘暴一起切换的天气命令），本页不支持单独控制。',
    lanternNight: '灯笼夜没有标准 TShock 命令（击败 Boss 后自然触发），本页不支持。',
    party: '派对没有标准 TShock 命令（/party 是队伍聊天），本页不支持。'
  };
  add('POST', '/api/charadmin/world', async (req, res) => {
    const body = await h.readBody(req);
    const action = String(body.action || '');
    if (UNSUPPORTED_WORLD[action]) throw fail(400, UNSUPPORTED_WORLD[action]);
    const restAction = (pathname) => async (instanceId) => {
      const r = await restFor(instanceId, pathname);
      return {
        status: r && r.ok ? 200 : 502,
        json: r && r.ok
          ? { ok: true, note: r.data && r.data.response ? String(r.data.response) : '' }
          : { ok: false, error: (r && r.error) || 'REST 没通' }
      };
    };
    let agg;
    switch (action) {
      case 'time': {
        const v = String(body.value || '').trim();
        if (!/^\d{1,2}:\d{2}$/.test(v)) throw fail(400, '时间格式像 13:45 这样填');
        agg = await forTargets(body, (instanceId) => rawcmdFor(instanceId, `/time ${v}`));
        break;
      }
      case 'bloodmoon':
        agg = await forTargets(body, restAction('/world/bloodmoon/' + (body.enabled ? 'true' : 'false')));
        break;
      case 'eclipse':
        if (!body.enabled) throw fail(400, '日食只能触发、不能取消，等它自己结束。');
        agg = await forTargets(body, (instanceId) => rawcmdFor(instanceId, '/eclipse'));
        break;
      case 'rain':
        agg = await forTargets(body, (instanceId) =>
          callBackend(req, 'POST', '/api/charadmin/world', { body: { rain: !!body.enabled, instanceId } }));
        break;
      case 'difficulty': {
        // TShock 原生 /worldmode（别名 /gamemode）运行时改难度，改完立即存档落盘
        const v = String(body.value || '').trim().toLowerCase();
        const modes = { normal: '普通', classic: '普通', expert: '专家', master: '大师', journey: '旅途', creative: '旅途' };
        if (!modes[v]) throw fail(400, '不认识的世界难度：' + v + '（可选 normal/expert/master/journey）');
        agg = await forTargets(body, async (instanceId) => {
          const r = await rawcmdFor(instanceId, `/worldmode ${v}`);
          if (!r.json.ok) return r;
          const resp = Array.isArray(r.json.response) ? r.json.response.join(' ') : String(r.json.response || '');
          if (/用法错误|invalid|error/i.test(resp)) {
            return { status: 502, json: { ok: false, error: '改难度被服务器拒绝：' + resp } };
          }
          const s = await restAction('/v2/world/save')(instanceId);
          return {
            status: 200,
            json: {
              ok: true,
              note: `「${instanceName(instanceId)}」难度已改为${modes[v]}（${v}）` +
                (resp ? '，服务器回显：' + resp : '') +
                (s.json.ok ? '，已存档' : '，但存档失败：' + (s.json.error || '未知') + '，重启前记得手动存档'),
              ...(s.json.ok ? {} : { warning: `「${instanceName(instanceId)}」难度已改但存档失败，重启前记得手动存档` })
            }
          };
        });
        break;
      }
      case 'wind': {
        const v = Number(body.value);
        if (!Number.isFinite(v)) throw fail(400, '风速必须是数字（-1~1）');
        agg = await forTargets(body, (instanceId) =>
          callBackend(req, 'POST', '/api/charadmin/world', { body: { windSpeed: v, instanceId } }));
        break;
      }
      case 'invasion': {
        const v = String(body.value || '').trim().toLowerCase();
        if (!['goblin', 'snowman', 'pirate', 'pumpkin', 'frost', 'martian', 'lunar'].includes(v)) {
          throw fail(400, '不认识的入侵类型：' + v);
        }
        agg = await forTargets(body, (instanceId) => rawcmdFor(instanceId, `/invasion ${v}`));
        break;
      }
      case 'boss': {
        const v = String(body.value || '').trim();
        if (!v) throw fail(400, '没选 Boss');
        agg = await forTargets(body, (instanceId) => rawcmdFor(instanceId, `/spawnboss ${cmdArg(v, 'Boss 名')}`));
        break;
      }
      case 'meteor':
        agg = await forTargets(body, restAction('/world/meteor'));
        break;
      case 'butcher':
        agg = await forTargets(body, restAction('/v2/world/butcher'));
        break;
      case 'settle':
        agg = await forTargets(body, (instanceId) => rawcmdFor(instanceId, '/settle'));
        break;
      case 'save':
        agg = await forTargets(body, restAction('/v2/world/save'));
        break;
      case 'autosave':
        agg = await forTargets(body, restAction('/v2/world/autosave/state/' + (body.enabled ? 'true' : 'false')));
        break;
      default:
        throw fail(400, '不支持的世界操作：' + action);
    }
    audit(req, 'charadmin.adapter.world.' + action, { value: body.value, enabled: body.enabled }, 'ok');
    reply(res, {}, agg);
  });

  return { routes: [...backend.keys()] };
}

module.exports = { register, MANAGE_KINDS, _test: { absToSection, sectionToAbs } };
