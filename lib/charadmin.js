'use strict';

/**
 * 角色 / 世界深度管理（charadmin）：离线 SSC 角色、背包、经济、区域/房屋/传送点/
 * 封禁名单、账号字段，以及在线操作与世界控制。
 *
 * 接入方式（server.js 里加两行，本模块不自己起服务、不改现有路由）：
 *   const charadmin = require('./lib/charadmin');
 *   charadmin.register({ route, sendJson, readBody, audit, logLine,
 *     getConfig: () => config, activeServerOf, callTs, getSession, passwordOn });
 * 鉴权复用面板会话：register 要求传入 getSession + passwordOn，每个接口先自查
 * 登录态（参观模式 GET 默认放行，所以不能只靠 route 的 auth 标记）。
 * 另外建议把 charadmin.ROUTES 里的 GET 路径并入 server.js 的 GUEST_DENY 双保险。
 *
 * 数据库路径从实例配置推导：instance.dbPath（若有）→ <dataDir>/tshock/tshock.sqlite
 * → <dir>/tshock/tshock.sqlite → config.tshock.dir/tshock/tshock.sqlite；
 * 插件库（essentials.sqlite 等）扫同一 tshock 目录下的 *.sqlite 自动发现表。
 * 所有写库前先 VACUUM INTO 一份 .panel-backup-<时间>.sqlite（每库保留最近 10 份），
 * 备份失败就中止写入。表结构一律 PRAGMA 内省，列不存在就如实报不支持，不硬猜。
 *
 * 做不到 / 需注意（前端应把 note/warning 原样提示）：
 *  - 远程实例（remote:true）的数据库不在本机：离线编辑、集合、经济一律不支持，
 *    不拿本机库冒充；在线 rawcmd 与世界控制仍可走该实例的 REST。血蓝同步全部
 *    机器时远程实例跳过并在结果里逐台报告。MySQL/Postgres 的 StorageType 不支持。
 *  - 玩家在线时改 SSC（血蓝/背包/字段）：TShock 内存里那份会在存档/下线时覆盖
 *    数据库，本模块会 best-effort 查在线名单并在响应里带 onlineWarning。
 *  - 区域/房屋/传送点/封禁/家/经济是直改数据库：核心与插件多半有内存缓存，
 *    运行中改可能不立即生效、甚至被回写覆盖；稳妥做法是停服改或改完重载/重启。
 *  - 队伍（team）：tsCharacter 有 team 列才可离线改；没有列的版本队伍不落库
 *    （AutoTeam 插件规则决定），本模块报 teamSupported:false，不假装改了。
 *  - godmode / rain / hardmode 本质是 toggle：传布尔值时先读 /world/read 当前
 *    状态，同态跳过；读不到状态时退化为 toggle 并在结果里警告。
 *  - MOTD 无 REST 写接口：写 tshock/motd.txt，下次登录（或重载）生效。
 *  - 经济/家/在线时长靠表名与列名发现（Economics、EssentialsPlus 等插件表名
 *    不统一）；找不到表就返回 found:false 与已扫到的库表清单，不编造余额。
 *  - 临时组是会话级 rawcmd /tempgroup，玩家离线无效；物品/buff/前缀名称不做
 *    字典校验，命令原文与 TShock 回显都会回传，前端据此判断成败。
 *  - /tp、/gbuff、/give 参数顺序按 TShock 6 语法拼，未在真机逐条验证；
 *    若某版本顺序不同，看响应里的 cmd 与 response 即可定位。
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { TShockClient } = require('./rest');

/* ------------------------------------------------------------------ */
/* 常量与小工具                                                        */
/* ------------------------------------------------------------------ */

const ROUTES = [
  'GET /api/charadmin/characters',
  'GET /api/charadmin/character',
  'GET /api/charadmin/character/inventory',
  'POST /api/charadmin/character/vitals',
  'POST /api/charadmin/character/vitals/sync',
  'POST /api/charadmin/character/fields',
  'POST /api/charadmin/character/inventory',
  'POST /api/charadmin/account',
  'GET /api/charadmin/economy',
  'POST /api/charadmin/economy/set',
  'GET /api/charadmin/collections',
  'GET /api/charadmin/collection',
  'POST /api/charadmin/collection/upsert',
  'POST /api/charadmin/collection/delete',
  'POST /api/charadmin/online',
  'GET /api/charadmin/world',
  'POST /api/charadmin/world'
];

const BOOST_COLUMNS = [
  'ateArtisanBread', 'usedAegisCrystal', 'usedAegisFruit', 'usedArcaneCrystal',
  'usedGalaxyPearl', 'usedGummyWorm', 'usedAmbrosia', 'extraAccessory',
  'unlockedBiomeTorches', 'usingBiomeTorches', 'happyFunTorchTime'
];

/* 逻辑集合 → 候选表。插件表名不统一，所以精确名优先、正则兜底，
   economy/playtime 还要求有像余额/时长的列，避免误认别的表。 */
const COLLECTIONS = {
  regions: { label: '区域', names: ['Regions'], re: /^regions?$/i },
  houses: { label: '房屋', names: ['HouseRegions', 'HousingRegions', 'Houses'], re: /house|housing/i },
  warps: { label: '传送点', names: ['Warps'], re: /^warps?$/i },
  itemBans: { label: '物品封禁', names: ['ItemBans'], re: /^item_?bans?$/i },
  projectileBans: { label: '弹幕封禁', names: ['ProjectileBans', 'ProjBans'], re: /^(projectile|proj)_?bans?$/i },
  tileBans: { label: '方块封禁', names: ['TileBans'], re: /^tile_?bans?$/i },
  homes: { label: '家', names: ['Homes', 'EssentialsHomes', 'PlayerHomes'], re: /(^|_)homes?$/i },
  economy: {
    label: '经济余额', names: ['Economics', 'Economy', 'BankAccounts', 'SEconomy', 'Balances'],
    re: /econ|bank|balance|money|currency/i, needColumn: /balance|money|amount|currency|coins?/i
  },
  playtime: {
    label: '在线时长', names: ['PlayTime', 'Playtime', 'OnlineTime', 'PlayerActivity'],
    re: /play_?time|online_?time|activity/i, needColumn: /time|seconds|minutes|hours|duration/i
  }
};

function fail(status, error) {
  const e = new Error(error);
  e.status = status;
  return e;
}
function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function has(body, key) { return isObj(body) && body[key] !== undefined && body[key] !== null && body[key] !== ''; }

function intIn(value, min, max, label) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw fail(400, `${label} 必须是 ${min}~${max} 的整数`);
  }
  return n;
}
function numIn(value, min, max, label) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw fail(400, `${label} 必须是 ${min}~${max} 的数字`);
  }
  return n;
}
/* 玩家名/物品名进 rawcmd 前的清洗：禁引号、反斜杠、控制字符，带空格自动加引号 */
function cmdArg(value, label) {
  const s = String(value == null ? '' : value).trim();
  if (!s || s.length > 80 || /["\\\u0000-\u001f\u007f]/.test(s)) {
    throw fail(400, `${label} 不合法（不能为空、不能含引号或控制字符）`);
  }
  return /\s/.test(s) ? `"${s}"` : s;
}
function cleanName(value, label) {
  const s = String(value == null ? '' : value).trim();
  if (!s || s.length > 64 || /[\u0000-\u001f\u007f]/.test(s)) {
    throw fail(400, `${label || '名称'} 不合法`);
  }
  return s;
}
function stamp() {
  const d = new Date();
  const p = (n, w) => String(n).padStart(w || 2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}
function quoteIdent(name) {
  return '"' + String(name).replace(/"/g, '""') + '"';
}
function pct(cur, max) {
  const c = Number(cur); const m = Number(max);
  if (!Number.isFinite(c) || !Number.isFinite(m) || m <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((c / m) * 1000) / 10));
}

/* ------------------------------------------------------------------ */
/* SQLite 层：node:sqlite（Node 22+）优先，老 Node 走 python3 兜底，   */
/* 与 lib/owner.js 同一套路。写操作统一：备份 → 事务 → 提交。          */
/* ------------------------------------------------------------------ */

let nodeSqlite; // undefined=没试过，null=不可用
function loadNodeSqlite() {
  if (nodeSqlite !== undefined) return nodeSqlite;
  try { nodeSqlite = require('node:sqlite'); } catch { nodeSqlite = null; }
  return nodeSqlite;
}

function backupPathFor(dbPath) {
  const dir = path.dirname(dbPath);
  const base = path.basename(dbPath).replace(/\.(sqlite|db)$/i, '');
  return path.join(dir, `${base}.panel-backup-${stamp()}.sqlite`);
}
function pruneBackups(dbPath, keep) {
  try {
    const dir = path.dirname(dbPath);
    const base = path.basename(dbPath).replace(/\.(sqlite|db)$/i, '');
    const olds = fs.readdirSync(dir)
      .filter((f) => f.startsWith(base + '.panel-backup-') && f.endsWith('.sqlite'))
      .sort();
    while (olds.length > (keep || 10)) {
      try { fs.unlinkSync(path.join(dir, olds.shift())); } catch { break; }
    }
  } catch { /* 清理失败不影响主流程 */ }
}

const DB_PY = `
import sys, json, sqlite3
d = json.load(sys.stdin)
db_path, readonly, backup = d["db"], bool(d.get("readonly")), d.get("backup") or ""
uri = "file:" + db_path.replace("?", "%3f") + ("?mode=ro" if readonly else "")
db = sqlite3.connect(uri, uri=True, timeout=5)
db.row_factory = sqlite3.Row
out = {"results": [], "backup": ""}
try:
    db.execute("PRAGMA busy_timeout=5000")
    if backup:
        db.execute("VACUUM INTO ?", (backup,))
        out["backup"] = backup
    if not readonly:
        db.execute("BEGIN IMMEDIATE")
    for st in d["statements"]:
        cur = db.execute(st["sql"], st.get("params") or [])
        rows = [dict(r) for r in cur.fetchall()] if cur.description else []
        out["results"].append({"rows": rows, "changes": max(cur.rowcount, 0)})
    if not readonly:
        db.commit()
except Exception as e:
    try: db.rollback()
    except Exception: pass
    print(json.dumps({"error": str(e)}))
    sys.exit(0)
finally:
    db.close()
print(json.dumps(out))
`;

function normParams(params) {
  return (params || []).map((v) => {
    if (v === undefined) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'bigint') return Number(v);
    return v;
  });
}

/**
 * 执行一组语句。opts: { readonly, backup:true 写前备份 }
 * 返回 { results: [{rows, changes}], backup: 备份路径或 '' }
 */
function dbRun(dbPath, statements, opts) {
  const o = opts || {};
  const stmts = (statements || []).map((s) => ({ sql: s.sql, params: normParams(s.params) }));
  const backup = o.backup && !o.readonly ? backupPathFor(dbPath) : '';
  const sqlite = loadNodeSqlite();
  if (sqlite) {
    const db = new sqlite.DatabaseSync(dbPath, o.readonly ? { readOnly: true } : {});
    try {
      db.exec('PRAGMA busy_timeout=5000');
      if (backup) {
        // VACUUM INTO 不接受绑定参数；路径由本模块生成，单引号转义即可
        db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
      }
      if (!o.readonly) db.exec('BEGIN IMMEDIATE');
      const results = [];
      try {
        for (const st of stmts) {
          const head = st.sql.trimStart().slice(0, 6).toUpperCase();
          if (head.startsWith('SELECT') || head.startsWith('PRAGMA') || head.startsWith('WITH')) {
            const rows = db.prepare(st.sql).all(...st.params)
              .map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'bigint' ? Number(v) : v])));
            results.push({ rows, changes: 0 });
          } else {
            const info = db.prepare(st.sql).run(...st.params);
            results.push({ rows: [], changes: Number(info.changes || 0) });
          }
        }
        if (!o.readonly) db.exec('COMMIT');
      } catch (e) {
        if (!o.readonly) { try { db.exec('ROLLBACK'); } catch {} }
        throw e;
      }
      if (backup) pruneBackups(dbPath, 10);
      return { results, backup };
    } finally {
      try { db.close(); } catch {}
    }
  }
  const payload = JSON.stringify({ db: dbPath, readonly: !!o.readonly, backup, statements: stmts });
  let lastErr = null;
  for (const bin of ['python3', 'python']) {
    try {
      const out = execFileSync(bin, ['-c', DB_PY], {
        input: payload, timeout: 30000, windowsHide: true, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024
      });
      const parsed = JSON.parse(String(out).trim().split('\n').pop());
      if (parsed.error) throw fail(500, '数据库操作失败：' + parsed.error);
      if (backup) pruneBackups(dbPath, 10);
      return { results: parsed.results || [], backup: parsed.backup || '' };
    } catch (e) {
      lastErr = e;
      if (e && e.status) throw e;
      if (e && e.code !== 'ENOENT') break;
    }
  }
  throw fail(500, '这台机器没有 node:sqlite 也没有 python3，读不了数据库：' + ((lastErr && lastErr.message) || ''));
}
function dbQuery(dbPath, sql, params) {
  return dbRun(dbPath, [{ sql, params }], { readonly: true }).results[0].rows;
}
function tableColumns(dbPath, table) {
  return dbQuery(dbPath, `PRAGMA table_info(${quoteIdent(table)})`)
    .map((r) => ({ name: r.name, type: String(r.type || ''), notnull: !!r.notnull, pk: Number(r.pk || 0), dflt: r.dflt_value }));
}
function listTables(dbPath) {
  return dbQuery(dbPath, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .map((r) => r.name);
}

/* ------------------------------------------------------------------ */
/* 实例与数据库路径推导                                                */
/* ------------------------------------------------------------------ */

function tshockDirsFor(config, inst) {
  const dirs = [];
  const add = (d) => {
    if (!d) return;
    const base = path.resolve(String(d));
    const cand = path.basename(base).toLowerCase() === 'tshock' ? base : path.join(base, 'tshock');
    if (!dirs.includes(cand)) dirs.push(cand);
  };
  if (inst) { add(inst.dataDir); add(inst.dir); }
  if (config && config.tshock) add(config.tshock.dir);
  return dirs;
}

/** 该实例本机能找到的全部 sqlite 库：主库 tshock.sqlite 在前，插件库随后 */
function dbFilesFor(config, inst) {
  const out = [];
  const push = (p) => { if (p && !out.includes(p)) out.push(p); };
  if (inst && (inst.dbPath || inst.sqlitePath)) push(path.resolve(String(inst.dbPath || inst.sqlitePath)));
  const dirs = tshockDirsFor(config, inst);
  for (const d of dirs) push(path.join(d, 'tshock.sqlite'));
  for (const d of dirs) {
    let names = [];
    try { names = fs.readdirSync(d); } catch { continue; }
    for (const n of names.sort()) {
      if (!/\.(sqlite|db)$/i.test(n)) continue;
      if (n.includes('.panel-backup-') || n.includes('.bak')) continue;
      push(path.join(d, n));
      if (out.length >= 12) break;
    }
  }
  return out.filter((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
}

function mainDbFor(config, inst) {
  if (inst && inst.remote) {
    throw fail(400, `实例「${inst.name || inst.id}」在远程机器上，数据库不在本机，离线编辑不支持（在线操作可走 REST）`);
  }
  if (inst && inst.type === 'vanilla') throw fail(400, '原版服没有 TShock 数据库');
  const files = dbFilesFor(config, inst);
  const main = files.find((p) => path.basename(p).toLowerCase() === 'tshock.sqlite') || files[0];
  if (!main) {
    const tried = tshockDirsFor(config, inst).map((d) => path.join(d, 'tshock.sqlite')).join('、');
    throw fail(404, `没找到 tshock.sqlite（找过：${tried || '无实例目录'}）。服务器还没成功启动过，或实例目录没配对`);
  }
  return main;
}

/** 在该实例全部库里找逻辑集合对应的表；找不到返回 null（附已扫清单由调用方拼） */
function findCollection(config, inst, kind) {
  const def = COLLECTIONS[kind];
  if (!def) throw fail(400, '未知集合：' + kind + '（可选 ' + Object.keys(COLLECTIONS).join('/') + '）');
  const files = dbFilesFor(config, inst);
  const scanned = [];
  const candidates = [];
  for (const dbPath of files) {
    let tables = [];
    try { tables = listTables(dbPath); } catch { continue; }
    scanned.push({ db: dbPath, tables });
    for (const t of tables) {
      const exact = def.names.some((n) => n.toLowerCase() === t.toLowerCase());
      if (!exact && !def.re.test(t)) continue;
      let columns = [];
      try { columns = tableColumns(dbPath, t); } catch { continue; }
      if (def.needColumn && !exact && !columns.some((c) => def.needColumn.test(c.name))) continue;
      candidates.push({ kind, label: def.label, dbPath, table: t, columns, exact });
    }
  }
  candidates.sort((a, b) => Number(b.exact) - Number(a.exact));
  const hit = candidates[0] || null;
  if (hit) hit.scanned = scanned;
  return hit;
}

function collectionMeta(hit) {
  return {
    kind: hit.kind, label: hit.label, db: hit.dbPath, table: hit.table,
    columns: hit.columns.map((c) => ({ name: c.name, type: c.type, pk: c.pk > 0, notnull: c.notnull }))
  };
}

/* 按列类型把前端传来的值收敛；未知列直接报错并列出可用列，防拼错列名静默失败 */
function coerceValues(columns, values, label) {
  if (!isObj(values) || !Object.keys(values).length) throw fail(400, `${label} 不能为空`);
  const byName = new Map(columns.map((c) => [c.name.toLowerCase(), c]));
  const out = {};
  for (const [k, v] of Object.entries(values)) {
    const col = byName.get(String(k).toLowerCase());
    if (!col) {
      throw fail(400, `没有这一列：${k}（可用列：${columns.map((c) => c.name).join(', ')}）`);
    }
    if (v === null) { out[col.name] = null; continue; }
    const t = col.type.toUpperCase();
    if (/INT/.test(t)) {
      const n = Number(v);
      if (!Number.isInteger(n)) throw fail(400, `${col.name} 必须是整数`);
      out[col.name] = n;
    } else if (/REAL|FLOA|DOUB|NUME|DECI/.test(t)) {
      const n = Number(v);
      if (!Number.isFinite(n)) throw fail(400, `${col.name} 必须是数字`);
      out[col.name] = n;
    } else if (typeof v === 'boolean') {
      out[col.name] = v ? 1 : 0;
    } else {
      const s = String(v);
      if (s.length > 4000) throw fail(400, `${col.name} 太长（上限 4000 字）`);
      out[col.name] = s;
    }
  }
  return out;
}

function whereFromKey(columns, key) {
  const coerced = coerceValues(columns, key, 'key（定位行用的主键/唯一列）');
  const parts = [];
  const params = [];
  for (const [k, v] of Object.entries(coerced)) {
    if (v === null) parts.push(`${quoteIdent(k)} IS NULL`);
    else { parts.push(`${quoteIdent(k)} = ?`); params.push(v); }
  }
  return { sql: parts.join(' AND '), params, coerced };
}

/* ------------------------------------------------------------------ */
/* 背包字符串：格子以 ~ 分隔，每格 netId,stack,prefix[,favorited…]     */
/* 编辑时只重写被改的格子，其余格子原文保留，避免版本差异丢字段。      */
/* ------------------------------------------------------------------ */

const SLOT_SECTIONS = [
  [0, 49, '背包'], [50, 53, '钱币'], [54, 57, '弹药'],
  [58, 77, '装备/时装'], [78, 87, '染料'], [88, 92, '饰品栏'], [93, 97, '饰品染料'],
  [98, 137, '存钱罐'], [138, 177, '保险箱'], [178, 178, '垃圾桶'],
  [179, 218, '护卫熔炉'], [219, 258, '虚空袋'], [259, 349, '装备预设/扩展']
];
function slotSection(slot) {
  for (const [lo, hi, name] of SLOT_SECTIONS) if (slot >= lo && slot <= hi) return name;
  return '扩展';
}

function parseInventory(raw) {
  const text = raw == null ? '' : String(raw);
  if (!text) return [];
  return text.split('~').map((seg, slot) => {
    const parts = seg.split(',');
    const netId = Number(parts[0]) || 0;
    const stack = Number(parts[1]) || 0;
    const prefix = Number(parts[2]) || 0;
    return {
      slot, section: slotSection(slot), netId, stack, prefix,
      empty: netId === 0 || stack === 0,
      extra: parts.slice(3).join(','),
      raw: seg
    };
  });
}

function buildInventory(slots) {
  return slots.map((s) => {
    if (s.raw != null && !s.dirty) return s.raw;
    const base = `${s.netId},${s.stack},${s.prefix}`;
    return s.extra ? `${base},${s.extra}` : base;
  }).join('~');
}

/* ------------------------------------------------------------------ */
/* 账号 / 角色行                                                       */
/* ------------------------------------------------------------------ */

function characterColumns(dbPath) {
  const tables = listTables(dbPath);
  if (!tables.some((t) => t.toLowerCase() === 'users')) {
    throw fail(404, '这个库里没有 Users 表，可能不是 TShock 主库');
  }
  const userCols = tableColumns(dbPath, 'Users');
  const hasChar = tables.some((t) => t.toLowerCase() === 'tscharacter');
  const charCols = hasChar ? tableColumns(dbPath, 'tsCharacter') : [];
  return { userCols, charCols, hasChar };
}
const colOf = (cols, name) => cols.find((c) => c.name.toLowerCase() === name.toLowerCase()) || null;

function accountSelect(dbPath) {
  const { userCols, charCols, hasChar } = characterColumns(dbPath);
  const u = (name, alias) => {
    const c = colOf(userCols, name);
    return c ? `u.${quoteIdent(c.name)} AS ${alias}` : `NULL AS ${alias}`;
  };
  const c = (name, alias) => {
    const col = hasChar ? colOf(charCols, name) : null;
    return col ? `c.${quoteIdent(col.name)} AS ${alias}` : `NULL AS ${alias}`;
  };
  const sql = `SELECT ${[
    u('ID', 'id'), u('Username', 'name'), u('Usergroup', 'grp'), u('UUID', 'uuid'),
    u('Registered', 'registered'), u('LastAccessed', 'lastAccessed'), u('KnownIPs', 'knownIps'),
    hasChar ? 'c.Account AS charAccount' : 'NULL AS charAccount',
    c('Health', 'health'), c('MaxHealth', 'maxHealth'), c('Mana', 'mana'), c('MaxMana', 'maxMana'),
    c('Inventory', 'inventory'), c('spawnX', 'spawnX'), c('spawnY', 'spawnY'),
    c('questsCompleted', 'questsCompleted'), c('deathsPVE', 'deathsPVE'), c('deathsPVP', 'deathsPVP'),
    c('team', 'team'), c('currentLoadoutIndex', 'currentLoadoutIndex'),
    ...BOOST_COLUMNS.map((name) => c(name, 'boost_' + name))
  ].join(', ')} FROM Users u ${hasChar ? 'LEFT JOIN tsCharacter c ON c.Account = u.ID' : ''}`;
  return { sql, userCols, charCols, hasChar };
}

function shapeCharacter(row, charCols) {
  const boosts = {};
  for (const name of BOOST_COLUMNS) {
    const col = colOf(charCols || [], name);
    if (col && row['boost_' + name] !== undefined) boosts[name] = !!Number(row['boost_' + name]);
  }
  const inv = row.inventory ? parseInventory(row.inventory) : [];
  return {
    id: row.id, name: row.name, group: row.grp || '',
    uuid: row.uuid || '', hasUuid: !!row.uuid,
    registered: row.registered || '', lastAccessed: row.lastAccessed || '',
    knownIps: row.knownIps ? String(row.knownIps).split(/[,;\s]+/).filter(Boolean) : [],
    hasCharacter: row.charAccount != null,
    health: row.health, maxHealth: row.maxHealth, mana: row.mana, maxMana: row.maxMana,
    healthPct: pct(row.health, row.maxHealth), manaPct: pct(row.mana, row.maxMana),
    spawnX: row.spawnX, spawnY: row.spawnY,
    questsCompleted: row.questsCompleted, deathsPVE: row.deathsPVE, deathsPVP: row.deathsPVP,
    team: row.team, teamSupported: !!colOf(charCols || [], 'team'),
    currentLoadoutIndex: row.currentLoadoutIndex,
    itemCount: inv.filter((s) => !s.empty).length,
    inventorySlots: inv.length,
    boosts
  };
}

function listCharacters(dbPath) {
  const { sql, charCols, hasChar } = accountSelect(dbPath);
  const rows = dbQuery(dbPath, sql + ' ORDER BY u.ID');
  return { characters: rows.map((r) => shapeCharacter(r, charCols)), hasChar, charCols };
}

function findAccount(dbPath, nameOrId) {
  const { sql, charCols } = accountSelect(dbPath);
  let rows;
  if (isObj(nameOrId) && nameOrId.id != null) {
    rows = dbQuery(dbPath, sql + ' WHERE u.ID = ?', [intIn(nameOrId.id, 1, 1e9, '账号 ID')]);
  } else {
    const name = cleanName(isObj(nameOrId) ? nameOrId.name : nameOrId, '玩家名');
    rows = dbQuery(dbPath, sql + ' WHERE u.Username = ? COLLATE NOCASE', [name]);
  }
  if (!rows.length) throw fail(404, '没有这个账号（先确认名字拼写，或玩家还没注册）');
  return { row: rows[0], shaped: shapeCharacter(rows[0], charCols), charCols };
}

/** 更新 tsCharacter 一行；没有角色行时按 create 决定建不建。返回 {backup, created} */
function updateCharacter(dbPath, account, values, create) {
  const { charCols, hasChar } = characterColumns(dbPath);
  if (!hasChar) throw fail(404, '这个库里没有 tsCharacter 表（SSC 没开过？）');
  const entries = Object.entries(values).filter(([, v]) => v !== undefined);
  if (!entries.length) throw fail(400, '没有要改的字段');
  for (const [k] of entries) {
    if (!colOf(charCols, k)) throw fail(400, `这个版本的 tsCharacter 没有 ${k} 列，改不了`);
  }
  const exists = dbQuery(dbPath, 'SELECT Account FROM tsCharacter WHERE Account = ?', [account.id]).length > 0;
  let stmt;
  let created = false;
  if (exists) {
    stmt = {
      sql: `UPDATE tsCharacter SET ${entries.map(([k]) => `${quoteIdent(colOf(charCols, k).name)} = ?`).join(', ')} WHERE Account = ?`,
      params: [...entries.map(([, v]) => v), account.id]
    };
  } else if (create) {
    const cols = ['Account', ...entries.map(([k]) => colOf(charCols, k).name)];
    stmt = {
      sql: `INSERT INTO tsCharacter (${cols.map(quoteIdent).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
      params: [account.id, ...entries.map(([, v]) => v)]
    };
    created = true;
  } else {
    throw fail(404, `账号「${account.name}」还没有 SSC 角色行（没进过服？）。要强行建一行就带 create:true`);
  }
  const r = dbRun(dbPath, [stmt], { backup: true });
  return { backup: r.backup, created };
}

/* ------------------------------------------------------------------ */
/* 路由注册                                                            */
/* ------------------------------------------------------------------ */

function register(helpers) {
  const h = helpers || {};
  const missing = ['route', 'sendJson', 'readBody', 'getSession', 'passwordOn']
    .filter((k) => typeof h[k] !== 'function');
  if (typeof h.getConfig !== 'function' && !isObj(h.config)) missing.push('getConfig');
  if (missing.length) {
    throw new Error('charadmin.register 缺少 helpers：' + missing.join(', ') +
      '（鉴权必须复用面板的 getSession/passwordOn，不接受无鉴权注册）');
  }
  const { route, sendJson, readBody } = h;
  const audit = typeof h.audit === 'function' ? h.audit : () => {};
  const config = () => (typeof h.getConfig === 'function' ? h.getConfig() : h.config);

  function add(method, pathname, handler) {
    route(method, pathname, async (req, res, url) => {
      // 参观模式下 GET 默认放行，这里每个接口自查登录态，不靠 GUEST_DENY 名单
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
    const cfg = config() || {};
    const list = Array.isArray(cfg.servers) ? cfg.servers : [];
    if (id) {
      const hit = list.find((s) => String(s.id) === String(id));
      if (!hit) throw fail(404, '没有这个实例：' + id);
      return hit;
    }
    if (typeof h.activeServerOf === 'function') {
      const act = h.activeServerOf(cfg);
      if (act) return act;
    }
    return list.find((s) => s.id === cfg.activeServer) || list[0] || {
      id: 'tshock-1', name: 'TShock 主服', type: 'tshock',
      host: (cfg.tshock || {}).host, restPort: (cfg.tshock || {}).restPort,
      token: (cfg.tshock || {}).token, dir: (cfg.tshock || {}).dir
    };
  }
  const sourceOf = (inst, dbPath) => ({
    instanceId: inst ? inst.id : '', instanceName: inst ? (inst.name || inst.id) : '',
    remote: !!(inst && inst.remote), db: dbPath || ''
  });

  async function restCall(inst, pathname, params) {
    const cfg = config() || {};
    const isActive = inst && String(inst.id) === String(cfg.activeServer || (instanceOf() || {}).id);
    if (isActive && typeof h.callTs === 'function') return h.callTs(pathname, params || {});
    const client = new TShockClient({
      host: (inst && inst.host) || (cfg.tshock || {}).host || '127.0.0.1',
      restPort: Number((inst && inst.restPort) || (cfg.tshock || {}).restPort || 7878),
      token: (inst && inst.token) || '',
      timeoutMs: 6000
    });
    return client.call(pathname, params || {});
  }
  async function rawcmd(inst, cmd) {
    const r = await restCall(inst, '/v3/server/rawcmd', { cmd });
    const response = r && r.data && typeof r.data.response === 'string' ? r.data.response : '';
    return { ok: !!(r && r.ok), cmd, response, error: r && r.ok ? '' : ((r && r.error) || 'REST 没通') };
  }
  /* 在线名单 best-effort：查不到返回 null（未知），不挡离线编辑 */
  async function onlineNames(inst) {
    try {
      const r = await restCall(inst, '/v2/players/list');
      if (!r || !r.ok || !r.data || !Array.isArray(r.data.players)) return null;
      const set = new Set();
      for (const p of r.data.players) {
        for (const n of [p.nickname, p.username, p.name]) if (n) set.add(String(n).toLowerCase());
      }
      return set;
    } catch { return null; }
  }
  async function onlineWarning(inst, name) {
    const set = await onlineNames(inst);
    if (!set) return { online: null, warning: '没查到在线名单（REST 不通或服务器没开）；若玩家在线，改动可能被存档覆盖' };
    const online = set.has(String(name).toLowerCase());
    return {
      online,
      warning: online ? `「${name}」正在线：TShock 内存里的角色会在存档/下线时覆盖这次修改，建议让他下线后再改` : ''
    };
  }

  function relatedRows(inst, kind, account) {
    let hit = null;
    try { hit = findCollection(config(), inst, kind); } catch { return { found: false }; }
    if (!hit) return { found: false };
    const keyCols = hit.columns.filter((c) => /account|user|player|owner|name/i.test(c.name));
    if (!keyCols.length) return { found: true, ...collectionMeta(hit), rows: [], note: '表里没有像账号/玩家名的列，匹配不到这个人' };
    const parts = [];
    const params = [];
    for (const c of keyCols) {
      parts.push(`CAST(${quoteIdent(c.name)} AS TEXT) = ? COLLATE NOCASE`);
      params.push(String(account.name));
      if (/account|user_?id|player_?id|owner_?id/i.test(c.name)) {
        parts.push(`CAST(${quoteIdent(c.name)} AS TEXT) = ?`);
        params.push(String(account.id));
      }
    }
    let rows = [];
    try {
      rows = dbQuery(hit.dbPath,
        `SELECT * FROM ${quoteIdent(hit.table)} WHERE ${parts.join(' OR ')} LIMIT 20`, params);
    } catch { rows = []; }
    return { found: true, ...collectionMeta(hit), rows };
  }

  /* ---- 离线角色列表 / 详情 ---- */
  add('GET', '/api/charadmin/characters', async (req, res, url) => {
    const inst = instanceOf(url.searchParams.get('instanceId'));
    const dbPath = mainDbFor(config(), inst);
    const { characters, hasChar } = listCharacters(dbPath);
    const online = await onlineNames(inst);
    for (const c of characters) c.online = online ? online.has(String(c.name).toLowerCase()) : null;
    sendJson(res, 200, {
      ok: true, characters, hasCharacterTable: hasChar, source: sourceOf(inst, dbPath),
      note: hasChar ? '' : '这个库还没有 tsCharacter 表（SSC 没开过），血蓝背包都是空的'
    });
  });

  add('GET', '/api/charadmin/character', async (req, res, url) => {
    const inst = instanceOf(url.searchParams.get('instanceId'));
    const dbPath = mainDbFor(config(), inst);
    const name = url.searchParams.get('name');
    const id = url.searchParams.get('id');
    if (!name && !id) throw fail(400, '缺少玩家名 name（或账号 id）');
    const { shaped } = findAccount(dbPath, id ? { id } : { name });
    sendJson(res, 200, {
      ok: true, character: shaped, source: sourceOf(inst, dbPath),
      economy: relatedRows(inst, 'economy', shaped),
      homes: relatedRows(inst, 'homes', shaped),
      playtime: relatedRows(inst, 'playtime', shaped)
    });
  });

  add('GET', '/api/charadmin/character/inventory', async (req, res, url) => {
    const inst = instanceOf(url.searchParams.get('instanceId'));
    const dbPath = mainDbFor(config(), inst);
    const name = url.searchParams.get('name');
    if (!name) throw fail(400, '缺少玩家名 name');
    const { row, shaped } = findAccount(dbPath, { name });
    const slots = parseInventory(row.inventory);
    sendJson(res, 200, {
      ok: true, name: shaped.name, hasCharacter: shaped.hasCharacter,
      slots, slotCount: slots.length, itemCount: shaped.itemCount, source: sourceOf(inst, dbPath),
      note: shaped.hasCharacter ? '' : '还没有 SSC 角色行，背包是空的'
    });
  });

  /* ---- 血蓝 ---- */
  function parseVitals(body) {
    const v = {};
    if (has(body, 'health')) v.Health = intIn(body.health, 0, 10000, '当前血量');
    if (has(body, 'maxHealth')) v.MaxHealth = intIn(body.maxHealth, 1, 10000, '血量上限');
    if (has(body, 'mana')) v.Mana = intIn(body.mana, 0, 10000, '当前蓝量');
    if (has(body, 'maxMana')) v.MaxMana = intIn(body.maxMana, 0, 10000, '蓝量上限');
    if (!Object.keys(v).length) throw fail(400, '至少给一个：health / maxHealth / mana / maxMana');
    if (v.Health != null && v.MaxHealth != null && v.Health > v.MaxHealth) throw fail(400, '当前血量不能超过血量上限');
    if (v.Mana != null && v.MaxMana != null && v.Mana > v.MaxMana) throw fail(400, '当前蓝量不能超过蓝量上限');
    return v;
  }
  function applyVitals(dbPath, name, vitals, create) {
    const { row, shaped } = findAccount(dbPath, { name });
    const values = { ...vitals };
    const adjusted = [];
    // 只降上限时把当前值一并钳到新上限，免得出现 500/100 这种怪状态
    if (values.MaxHealth != null && values.Health == null && Number(row.health) > values.MaxHealth) {
      values.Health = values.MaxHealth; adjusted.push('health 已随上限钳到 ' + values.MaxHealth);
    }
    if (values.MaxMana != null && values.Mana == null && Number(row.mana) > values.MaxMana) {
      values.Mana = values.MaxMana; adjusted.push('mana 已随上限钳到 ' + values.MaxMana);
    }
    const r = updateCharacter(dbPath, shaped, values, create);
    const after = findAccount(dbPath, { name }).shaped;
    return { character: after, backup: r.backup, created: r.created, adjusted };
  }
  /* 同步到全部本机机器：同库去重，远程/原版/没库/没账号逐台报告不中断 */
  function syncVitalsEverywhere(name, vitals, create, exceptDb) {
    const cfg = config() || {};
    const results = [];
    const seen = new Set(exceptDb ? [path.resolve(exceptDb)] : []);
    for (const inst of cfg.servers || []) {
      const base = { instanceId: inst.id, instanceName: inst.name || inst.id };
      if (inst.type === 'vanilla') { results.push({ ...base, ok: false, skipped: '原版服没有 SSC' }); continue; }
      if (inst.remote) { results.push({ ...base, ok: false, skipped: '远程机器，数据库不在本机' }); continue; }
      let dbPath;
      try { dbPath = mainDbFor(cfg, inst); } catch (e) { results.push({ ...base, ok: false, skipped: e.message }); continue; }
      if (seen.has(path.resolve(dbPath))) { results.push({ ...base, ok: true, skipped: '与已同步的实例共用同一数据库' }); continue; }
      seen.add(path.resolve(dbPath));
      try {
        const r = applyVitals(dbPath, name, vitals, create);
        results.push({ ...base, ok: true, db: dbPath, backup: r.backup, created: r.created });
      } catch (e) {
        results.push({ ...base, ok: false, db: dbPath, error: e.message });
      }
    }
    return results;
  }

  add('POST', '/api/charadmin/character/vitals', async (req, res) => {
    const body = await readBody(req);
    const inst = instanceOf(body.instanceId);
    const name = cleanName(body.name, '玩家名');
    const vitals = parseVitals(body);
    const dbPath = mainDbFor(config(), inst);
    const warn = await onlineWarning(inst, name);
    const r = applyVitals(dbPath, name, vitals, !!body.create);
    const synced = body.syncAll ? syncVitalsEverywhere(name, vitals, !!body.create, dbPath) : null;
    audit(req, 'charadmin.vitals', { instanceId: inst.id, name, vitals, syncAll: !!body.syncAll }, 'ok');
    sendJson(res, 200, {
      ok: true, character: r.character, backup: r.backup, created: r.created,
      adjusted: r.adjusted, online: warn.online, warning: warn.warning,
      synced, source: sourceOf(inst, dbPath)
    });
  });

  add('POST', '/api/charadmin/character/vitals/sync', async (req, res) => {
    const body = await readBody(req);
    const inst = instanceOf(body.instanceId);
    const name = cleanName(body.name, '玩家名');
    const dbPath = mainDbFor(config(), inst);
    const { row } = findAccount(dbPath, { name });
    if (row.charAccount == null) throw fail(404, `「${name}」在源实例还没有 SSC 角色行，没什么可同步的`);
    const vitals = { Health: row.health, MaxHealth: row.maxHealth, Mana: row.mana, MaxMana: row.maxMana };
    const synced = syncVitalsEverywhere(name, vitals, !!body.create, dbPath);
    audit(req, 'charadmin.vitals.sync', { instanceId: inst.id, name, vitals }, 'ok');
    sendJson(res, 200, { ok: true, name, vitals, synced, source: sourceOf(inst, dbPath) });
  });

  /* ---- 角色字段：出生点 / 死亡 / 钓鱼 / 永久增益 / 队伍 ---- */
  add('POST', '/api/charadmin/character/fields', async (req, res) => {
    const body = await readBody(req);
    const inst = instanceOf(body.instanceId);
    const name = cleanName(body.name, '玩家名');
    const dbPath = mainDbFor(config(), inst);
    const { shaped, charCols } = findAccount(dbPath, { name });
    const values = {};
    const unsupported = [];
    if (body.clearSpawn) { values.spawnX = -1; values.spawnY = -1; }
    if (has(body, 'spawnX')) values.spawnX = intIn(body.spawnX, -1, 10000, '出生点 X');
    if (has(body, 'spawnY')) values.spawnY = intIn(body.spawnY, -1, 10000, '出生点 Y');
    if (body.resetDeaths) { values.deathsPVE = 0; values.deathsPVP = 0; }
    if (has(body, 'deathsPVE')) values.deathsPVE = intIn(body.deathsPVE, 0, 1000000, 'PVE 死亡数');
    if (has(body, 'deathsPVP')) values.deathsPVP = intIn(body.deathsPVP, 0, 1000000, 'PVP 死亡数');
    if (has(body, 'questsCompleted')) values.questsCompleted = intIn(body.questsCompleted, 0, 100000, '钓鱼任务数');
    if (has(body, 'team')) {
      const team = intIn(body.team, 0, 5, '队伍（0 无/1 红/2 绿/3 蓝/4 黄/5 粉）');
      if (colOf(charCols, 'team')) values.team = team;
      else unsupported.push('team：这个版本的 tsCharacter 没有 team 列，队伍不落库（AutoTeam 规则或游戏内手动选队）');
    }
    const boostApplied = [];
    const boostSkipped = [];
    const wantBoosts = {};
    if (body.boostsAll) for (const b of BOOST_COLUMNS) wantBoosts[b] = true;
    if (isObj(body.boosts)) {
      for (const [k, v] of Object.entries(body.boosts)) {
        if (!BOOST_COLUMNS.includes(k)) throw fail(400, '未知永久增益字段：' + k + '（可选 ' + BOOST_COLUMNS.join(', ') + '）');
        wantBoosts[k] = !!v;
      }
    }
    for (const [k, v] of Object.entries(wantBoosts)) {
      if (colOf(charCols, k)) { values[k] = v ? 1 : 0; boostApplied.push(k); }
      else boostSkipped.push(k);
    }
    if (!Object.keys(values).length) {
      throw fail(400, unsupported.length ? unsupported.join('；') : '没有要改的字段');
    }
    const warn = await onlineWarning(inst, name);
    const r = updateCharacter(dbPath, shaped, values, !!body.create);
    const after = findAccount(dbPath, { name }).shaped;
    audit(req, 'charadmin.fields', { instanceId: inst.id, name, fields: Object.keys(values) }, 'ok');
    sendJson(res, 200, {
      ok: true, character: after, applied: Object.keys(values), unsupported,
      boostApplied, boostSkipped, backup: r.backup, created: r.created,
      online: warn.online, warning: warn.warning, source: sourceOf(inst, dbPath)
    });
  });

  /* ---- 背包精确编辑 ---- */
  add('POST', '/api/charadmin/character/inventory', async (req, res) => {
    const body = await readBody(req);
    const inst = instanceOf(body.instanceId);
    const name = cleanName(body.name, '玩家名');
    if (!Array.isArray(body.edits) || !body.edits.length || body.edits.length > 100) {
      throw fail(400, 'edits 必须是 1~100 条的数组：[{slot, netId?, stack?, prefix?, clear?}]');
    }
    const dbPath = mainDbFor(config(), inst);
    const { row, shaped } = findAccount(dbPath, { name });
    if (row.charAccount == null && !body.create) {
      throw fail(404, `「${name}」还没有 SSC 角色行。要强行建一行就带 create:true（背包从空格起）`);
    }
    const slots = parseInventory(row.inventory);
    const changed = [];
    for (const edit of body.edits) {
      if (!isObj(edit)) throw fail(400, 'edits 每条必须是对象');
      const slot = intIn(edit.slot, 0, 349, '格子序号');
      while (slots.length <= slot) {
        slots.push({ slot: slots.length, section: slotSection(slots.length), netId: 0, stack: 0, prefix: 0, empty: true, extra: '', raw: '0,0,0' });
      }
      const cur = { ...slots[slot], dirty: true };
      if (edit.clear) {
        cur.netId = 0; cur.stack = 0; cur.prefix = 0;
      } else {
        if (has(edit, 'netId')) cur.netId = intIn(edit.netId, -100, 10000, '物品 ID');
        if (has(edit, 'stack')) cur.stack = intIn(edit.stack, 0, 9999, '数量');
        if (has(edit, 'prefix')) cur.prefix = intIn(edit.prefix, 0, 100, '前缀 ID');
        if (cur.netId === 0) { cur.stack = 0; cur.prefix = 0; }
        else if (cur.stack < 1) throw fail(400, `格子 ${slot}：有物品时数量至少 1（想删物品用 clear:true）`);
      }
      cur.empty = cur.netId === 0 || cur.stack === 0;
      slots[slot] = cur;
      changed.push({ slot, section: cur.section, netId: cur.netId, stack: cur.stack, prefix: cur.prefix, empty: cur.empty });
    }
    const warn = await onlineWarning(inst, name);
    const r = updateCharacter(dbPath, shaped, { Inventory: buildInventory(slots) }, !!body.create);
    audit(req, 'charadmin.inventory', { instanceId: inst.id, name, edits: changed }, 'ok');
    sendJson(res, 200, {
      ok: true, name, changed, slotCount: slots.length, backup: r.backup, created: r.created,
      online: warn.online, warning: warn.warning, source: sourceOf(inst, dbPath)
    });
  });

  /* ---- 账号字段：UUID / IP / 永久组 / 临时组 ---- */
  add('POST', '/api/charadmin/account', async (req, res) => {
    const body = await readBody(req);
    const inst = instanceOf(body.instanceId);
    const name = cleanName(body.name, '玩家名');
    const dbPath = mainDbFor(config(), inst);
    const { shaped, charCols } = findAccount(dbPath, { name });
    void charCols;
    const { userCols } = characterColumns(dbPath);
    const values = {};
    if (body.uuidReset) {
      if (!colOf(userCols, 'UUID')) throw fail(400, 'Users 表没有 UUID 列');
      values[colOf(userCols, 'UUID').name] = '';
    } else if (has(body, 'uuid')) {
      if (!colOf(userCols, 'UUID')) throw fail(400, 'Users 表没有 UUID 列');
      const uuid = String(body.uuid).trim();
      if (!/^[0-9a-fA-F-]{8,64}$/.test(uuid)) throw fail(400, 'UUID 格式不对');
      values[colOf(userCols, 'UUID').name] = uuid;
    }
    if (body.clearKnownIps) {
      if (!colOf(userCols, 'KnownIPs')) throw fail(400, 'Users 表没有 KnownIPs 列');
      values[colOf(userCols, 'KnownIPs').name] = '';
    } else if (Array.isArray(body.knownIps)) {
      if (!colOf(userCols, 'KnownIPs')) throw fail(400, 'Users 表没有 KnownIPs 列');
      const ips = body.knownIps.map((x) => String(x).trim()).filter(Boolean);
      if (ips.length > 50 || ips.some((ip) => !/^[0-9a-fA-F:.]+$/.test(ip))) throw fail(400, 'knownIps 里有不像 IP 的值');
      values[colOf(userCols, 'KnownIPs').name] = ips.join(',');
    }
    if (has(body, 'group')) {
      if (!colOf(userCols, 'Usergroup')) throw fail(400, 'Users 表没有 Usergroup 列');
      const group = cleanName(body.group, '权限组');
      const tables = listTables(dbPath);
      if (tables.some((t) => t.toLowerCase() === 'grouplist')) {
        const hit = dbQuery(dbPath, 'SELECT GroupName FROM GroupList WHERE GroupName = ? COLLATE NOCASE', [group]);
        if (!hit.length) throw fail(400, `没有这个权限组：${group}（先去权限组页建，或核对拼写）`);
      }
      values[colOf(userCols, 'Usergroup').name] = group;
    }
    let backup = '';
    if (Object.keys(values).length) {
      const entries = Object.entries(values);
      const r = dbRun(dbPath, [{
        sql: `UPDATE Users SET ${entries.map(([k]) => `${quoteIdent(k)} = ?`).join(', ')} WHERE ID = ?`,
        params: [...entries.map(([, v]) => v), shaped.id]
      }], { backup: true });
      backup = r.backup;
    }
    let tempGroup = null;
    if (isObj(body.tempGroup)) {
      const group = cleanName(body.tempGroup.group, '临时组');
      let duration = '';
      if (has(body.tempGroup, 'minutes')) duration = intIn(body.tempGroup.minutes, 1, 60 * 24 * 30, '临时组分钟数') + 'm';
      else if (has(body.tempGroup, 'duration')) {
        duration = String(body.tempGroup.duration).trim();
        if (!/^(\d+[dhms])+$/.test(duration)) throw fail(400, 'duration 格式如 30m / 2h / 1d12h');
      }
      tempGroup = await rawcmd(inst, `/tempgroup ${cmdArg(name, '玩家名')} ${cmdArg(group, '临时组')}${duration ? ' ' + duration : ''}`);
      tempGroup.note = '临时组是会话级的，玩家必须在线；离线时 TShock 会回找不到玩家';
    }
    if (!Object.keys(values).length && !tempGroup) throw fail(400, '没有要改的字段');
    const after = findAccount(dbPath, { name }).shaped;
    audit(req, 'charadmin.account', {
      instanceId: inst.id, name, fields: Object.keys(values),
      tempGroup: tempGroup ? tempGroup.cmd : ''
    }, 'ok');
    sendJson(res, 200, {
      ok: true, character: after, applied: Object.keys(values), backup, tempGroup,
      note: values.UUID === '' ? 'UUID 已清空：玩家下次登录会重新绑定，UUID 校验类插件可能要求重新验证' : '',
      source: sourceOf(inst, dbPath)
    });
  });

  /* ---- 经济余额 ---- */
  function economyShape(hit) {
    const balanceCol = hit.columns.find((c) => /balance/i.test(c.name)) ||
      hit.columns.find((c) => /money|amount|currency|coins?/i.test(c.name));
    const accountCol = hit.columns.find((c) => /account|user|player|owner|name/i.test(c.name));
    return { balanceCol: balanceCol ? balanceCol.name : '', accountCol: accountCol ? accountCol.name : '' };
  }

  add('GET', '/api/charadmin/economy', async (req, res, url) => {
    const inst = instanceOf(url.searchParams.get('instanceId'));
    if (inst.remote) throw fail(400, '远程实例的经济库不在本机，读不到');
    const hit = findCollection(config(), inst, 'economy');
    if (!hit) {
      const scanned = dbFilesFor(config(), inst).map((db) => {
        let tables = [];
        try { tables = listTables(db); } catch {}
        return { db, tables };
      });
      return sendJson(res, 200, {
        ok: true, found: false, rows: [], scanned, source: sourceOf(inst),
        note: '没发现经济表（Economics/SEconomy/BankAccounts 等）。插件可能没装、用了别的库文件，或余额存在内存/外部库'
      });
    }
    const shape = economyShape(hit);
    const rows = dbQuery(hit.dbPath, `SELECT * FROM ${quoteIdent(hit.table)} LIMIT 500`)
      .map((r) => ({
        ...r,
        _account: shape.accountCol ? r[shape.accountCol] : null,
        _balance: shape.balanceCol ? r[shape.balanceCol] : null
      }));
    sendJson(res, 200, {
      ok: true, found: true, rows, ...shape, meta: collectionMeta(hit), source: sourceOf(inst, hit.dbPath),
      note: '直改数据库：经济插件若有内存缓存，运行中改的余额可能被覆盖或要重载才显示'
    });
  });

  add('POST', '/api/charadmin/economy/set', async (req, res) => {
    const body = await readBody(req);
    const inst = instanceOf(body.instanceId);
    if (inst.remote) throw fail(400, '远程实例的经济库不在本机，改不了');
    const hit = findCollection(config(), inst, 'economy');
    if (!hit) throw fail(404, '没发现经济表，改不了余额（先 GET /api/charadmin/economy 看扫到了哪些库）');
    const shape = economyShape(hit);
    if (!shape.balanceCol || !shape.accountCol) {
      throw fail(400, `表 ${hit.table} 里认不出账号列/余额列（列：${hit.columns.map((c) => c.name).join(', ')}），请用集合接口按列名精确改`);
    }
    if (has(body, 'balance') === has(body, 'delta')) throw fail(400, 'balance（设为）和 delta（增减）二选一');
    const amount = numIn(has(body, 'balance') ? body.balance : body.delta, -1e12, 1e12, '金额');
    // 账号定位：优先按名字匹配账号列，其次把名字解析成账号 ID 再匹配（插件常存 ID）
    const name = cleanName(body.name || body.account, '玩家名');
    let accountValue = name;
    let rows = dbQuery(hit.dbPath,
      `SELECT * FROM ${quoteIdent(hit.table)} WHERE CAST(${quoteIdent(shape.accountCol)} AS TEXT) = ? COLLATE NOCASE LIMIT 5`, [name]);
    if (!rows.length) {
      try {
        const { shaped } = findAccount(mainDbFor(config(), inst), { name });
        rows = dbQuery(hit.dbPath,
          `SELECT * FROM ${quoteIdent(hit.table)} WHERE CAST(${quoteIdent(shape.accountCol)} AS TEXT) = ? LIMIT 5`, [String(shaped.id)]);
        if (rows.length) accountValue = shaped.id;
      } catch { /* 主库里也没有这个人，下面按无行处理 */ }
    }
    let backup = '';
    let created = false;
    if (rows.length > 1) throw fail(409, `经济表里有 ${rows.length} 行匹配「${name}」，不敢乱改；用集合接口按主键精确改`);
    if (rows.length === 1) {
      const before = Number(rows[0][shape.balanceCol]) || 0;
      const after = has(body, 'balance') ? amount : before + amount;
      const r = dbRun(hit.dbPath, [{
        sql: `UPDATE ${quoteIdent(hit.table)} SET ${quoteIdent(shape.balanceCol)} = ? WHERE CAST(${quoteIdent(shape.accountCol)} AS TEXT) = ?`,
        params: [after, String(rows[0][shape.accountCol])]
      }], { backup: true });
      backup = r.backup;
      audit(req, 'charadmin.economy.set', { instanceId: inst.id, name, before, after }, 'ok');
      return sendJson(res, 200, {
        ok: true, name, account: rows[0][shape.accountCol], before, after, backup, created,
        meta: collectionMeta(hit), source: sourceOf(inst, hit.dbPath),
        note: '直改数据库：插件缓存可能覆盖，游戏里没变就重载插件或重启世界再看'
      });
    }
    if (!body.insert) throw fail(404, `经济表里没有「${name}」的行（玩家可能还没产生过经济记录）。要新建行带 insert:true`);
    if (has(body, 'delta')) throw fail(400, '新建行只能用 balance 给初始余额');
    const r = dbRun(hit.dbPath, [{
      sql: `INSERT INTO ${quoteIdent(hit.table)} (${quoteIdent(shape.accountCol)}, ${quoteIdent(shape.balanceCol)}) VALUES (?, ?)`,
      params: [accountValue, amount]
    }], { backup: true });
    backup = r.backup; created = true;
    audit(req, 'charadmin.economy.set', { instanceId: inst.id, name, before: null, after: amount, created }, 'ok');
    sendJson(res, 200, {
      ok: true, name, account: accountValue, before: null, after: amount, backup, created,
      meta: collectionMeta(hit), source: sourceOf(inst, hit.dbPath),
      note: '已新建经济行；插件若要求其他列非空或有缓存，游戏里可能还不认，重载后再看'
    });
  });

  /* ---- 集合：区域 / 房屋 / 传送点 / 封禁 / 家 / 在线时长 ---- */
  add('GET', '/api/charadmin/collections', async (req, res, url) => {
    const inst = instanceOf(url.searchParams.get('instanceId'));
    if (inst.remote) throw fail(400, '远程实例的数据库不在本机，读不到集合');
    const out = {};
    for (const kind of Object.keys(COLLECTIONS)) {
      const hit = findCollection(config(), inst, kind);
      out[kind] = hit ? { found: true, ...collectionMeta(hit) } : { found: false, label: COLLECTIONS[kind].label };
    }
    const scanned = dbFilesFor(config(), inst).map((db) => {
      let tables = [];
      try { tables = listTables(db); } catch {}
      return { db, tables };
    });
    sendJson(res, 200, { ok: true, collections: out, scanned, source: sourceOf(inst) });
  });

  add('GET', '/api/charadmin/collection', async (req, res, url) => {
    const inst = instanceOf(url.searchParams.get('instanceId'));
    if (inst.remote) throw fail(400, '远程实例的数据库不在本机，读不到集合');
    const kind = String(url.searchParams.get('kind') || '');
    const hit = findCollection(config(), inst, kind);
    if (!hit) {
      return sendJson(res, 200, {
        ok: true, found: false, kind, label: COLLECTIONS[kind] ? COLLECTIONS[kind].label : kind,
        rows: [], source: sourceOf(inst),
        note: '没发现对应的表（插件没装或表名不在候选里）。GET /api/charadmin/collections 可看全部库表'
      });
    }
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 200));
    const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
    let rows;
    try {
      rows = dbQuery(hit.dbPath, `SELECT rowid AS __rowid, * FROM ${quoteIdent(hit.table)} LIMIT ? OFFSET ?`, [limit, offset]);
    } catch {
      rows = dbQuery(hit.dbPath, `SELECT * FROM ${quoteIdent(hit.table)} LIMIT ? OFFSET ?`, [limit, offset]);
    }
    const total = dbQuery(hit.dbPath, `SELECT COUNT(*) AS n FROM ${quoteIdent(hit.table)}`)[0].n;
    sendJson(res, 200, {
      ok: true, found: true, rows, total, limit, offset,
      meta: collectionMeta(hit), source: sourceOf(inst, hit.dbPath)
    });
  });

  add('POST', '/api/charadmin/collection/upsert', async (req, res) => {
    const body = await readBody(req);
    const inst = instanceOf(body.instanceId);
    if (inst.remote) throw fail(400, '远程实例的数据库不在本机，改不了集合');
    const kind = String(body.kind || '');
    const hit = findCollection(config(), inst, kind);
    if (!hit) throw fail(404, `没发现 ${kind} 对应的表，写不了（表不存在时不擅自建表，插件装好后自会建）`);
    const values = coerceValues(hit.columns, body.values, 'values');
    let backup = '';
    let action = 'insert';
    if (isObj(body.key) && Object.keys(body.key).length) {
      const where = whereFromKey(hit.columns, body.key);
      const existing = dbQuery(hit.dbPath,
        `SELECT COUNT(*) AS n FROM ${quoteIdent(hit.table)} WHERE ${where.sql}`, where.params)[0].n;
      if (existing > 1) throw fail(409, `key 匹配到 ${existing} 行，不敢批量改；把 key 写得更精确（主键）`);
      if (existing === 1) {
        const entries = Object.entries(values);
        const r = dbRun(hit.dbPath, [{
          sql: `UPDATE ${quoteIdent(hit.table)} SET ${entries.map(([k]) => `${quoteIdent(k)} = ?`).join(', ')} WHERE ${where.sql}`,
          params: [...entries.map(([, v]) => v), ...where.params]
        }], { backup: true });
        backup = r.backup; action = 'update';
      }
    }
    if (action === 'insert') {
      const merged = { ...(isObj(body.key) ? coerceValues(hit.columns, body.key, 'key') : {}), ...values };
      const entries = Object.entries(merged);
      const r = dbRun(hit.dbPath, [{
        sql: `INSERT INTO ${quoteIdent(hit.table)} (${entries.map(([k]) => quoteIdent(k)).join(', ')}) VALUES (${entries.map(() => '?').join(', ')})`,
        params: entries.map(([, v]) => v)
      }], { backup: true });
      backup = r.backup;
    }
    audit(req, 'charadmin.collection.upsert', { instanceId: inst.id, kind, table: hit.table, action, key: body.key || null }, 'ok');
    sendJson(res, 200, {
      ok: true, kind, action, backup, meta: collectionMeta(hit), source: sourceOf(inst, hit.dbPath),
      note: '直改数据库：核心/插件缓存可能不立即生效或回写覆盖，改完建议重载或重启世界确认'
    });
  });

  add('POST', '/api/charadmin/collection/delete', async (req, res) => {
    const body = await readBody(req);
    const inst = instanceOf(body.instanceId);
    if (inst.remote) throw fail(400, '远程实例的数据库不在本机，改不了集合');
    const kind = String(body.kind || '');
    const hit = findCollection(config(), inst, kind);
    if (!hit) throw fail(404, `没发现 ${kind} 对应的表`);
    if (!isObj(body.key) || !Object.keys(body.key).length) throw fail(400, '删除必须给 key（主键/唯一列），不做全表删');
    const where = whereFromKey(hit.columns, body.key);
    const existing = dbQuery(hit.dbPath,
      `SELECT COUNT(*) AS n FROM ${quoteIdent(hit.table)} WHERE ${where.sql}`, where.params)[0].n;
    if (!existing) throw fail(404, '没有匹配的行');
    if (existing > 1 && !body.allowMany) throw fail(409, `key 匹配到 ${existing} 行；确认要全删带 allowMany:true`);
    const r = dbRun(hit.dbPath, [{
      sql: `DELETE FROM ${quoteIdent(hit.table)} WHERE ${where.sql}`, params: where.params
    }], { backup: true });
    audit(req, 'charadmin.collection.delete', { instanceId: inst.id, kind, table: hit.table, key: body.key, deleted: existing }, 'ok');
    sendJson(res, 200, {
      ok: true, kind, deleted: existing, backup: r.backup, meta: collectionMeta(hit),
      source: sourceOf(inst, hit.dbPath),
      note: '直改数据库：核心/插件缓存可能把已删行写回来，删完建议重载或重启世界确认'
    });
  });

  /* ---- 在线操作（REST rawcmd） ---- */
  add('POST', '/api/charadmin/online', async (req, res) => {
    const body = await readBody(req);
    const inst = instanceOf(body.instanceId);
    const action = String(body.action || '');
    const player = cmdArg(body.player, '玩家名');
    let cmd = '';
    let note = '';
    if (action === 'heal') {
      cmd = `/heal ${player}` + (has(body, 'amount') ? ' ' + intIn(body.amount, 1, 10000, '治疗量') : '');
    } else if (action === 'buff') {
      const buff = has(body, 'buffId') ? String(intIn(body.buffId, 1, 1000, 'buff ID')) : cmdArg(body.buffName, 'buff 名');
      const seconds = has(body, 'seconds') ? intIn(body.seconds, -1, 86400 * 7, 'buff 秒数') : 3600;
      if (seconds === 0) throw fail(400, 'buff 秒数不能为 0（-1 表示超长）');
      cmd = `/gbuff ${player} ${buff} ${seconds}`;
    } else if (action === 'godmode') {
      cmd = `/godmode ${player}`;
      note = 'godmode 是开关式命令：再发一次就是关，面板读不到当前状态';
    } else if (action === 'tp') {
      if (has(body, 'targetPlayer')) {
        cmd = `/tp ${player} ${cmdArg(body.targetPlayer, '目标玩家名')}`;
      } else {
        const x = intIn(body.x, 0, 10000, '目标 X（格）');
        const y = intIn(body.y, 0, 10000, '目标 Y（格）');
        cmd = `/tp ${player} ${x} ${y}`;
      }
    } else if (action === 'give') {
      const item = has(body, 'itemId') ? String(intIn(body.itemId, 1, 10000, '物品 ID')) : cmdArg(body.itemName, '物品名');
      const amount = has(body, 'amount') ? intIn(body.amount, 1, 9999, '数量') : 1;
      cmd = `/give ${item} ${player} ${amount}`;
      if (has(body, 'prefixId')) cmd += ' ' + intIn(body.prefixId, 0, 100, '前缀 ID');
      else if (has(body, 'prefixName')) cmd += ' ' + cmdArg(body.prefixName, '前缀名');
    } else {
      throw fail(400, '不支持的操作：' + action + '（可选 heal/buff/godmode/tp/give）');
    }
    const r = await rawcmd(inst, cmd);
    audit(req, 'charadmin.online.' + action, { instanceId: inst.id, cmd }, r.ok ? 'ok' : r.error);
    sendJson(res, r.ok ? 200 : 502, {
      ok: r.ok, action, cmd: r.cmd, response: r.response, error: r.error, note,
      source: sourceOf(inst)
    });
  });

  /* ---- 世界控制 ---- */
  function tshockFile(inst, name) {
    for (const d of tshockDirsFor(config(), inst)) {
      const p = path.join(d, name);
      try { if (fs.statSync(p).isFile()) return p; } catch {}
    }
    return '';
  }
  function tshockDirExisting(inst) {
    for (const d of tshockDirsFor(config(), inst)) {
      try { if (fs.statSync(d).isDirectory()) return d; } catch {}
    }
    return '';
  }
  function backupFile(p) {
    const bak = `${p}.bak-${stamp()}`;
    fs.copyFileSync(p, bak);
    return bak;
  }
  function readWorldState(inst) {
    return restCall(inst, '/world/read').then((r) => {
      const data = r && r.ok && isObj(r.data) ? r.data : null;
      const pick = (re) => {
        if (!data) return null;
        for (const [k, v] of Object.entries(data)) {
          if (re.test(k)) return v === true || v === 1 || String(v).toLowerCase() === 'true';
        }
        return null;
      };
      return { data, raining: pick(/rain/i), hardmode: pick(/hard_?mode/i), error: r && r.ok ? '' : ((r && r.error) || '') };
    }).catch(() => ({ data: null, raining: null, hardmode: null, error: 'REST 没通' }));
  }

  add('GET', '/api/charadmin/world', async (req, res, url) => {
    const inst = instanceOf(url.searchParams.get('instanceId'));
    const state = await readWorldState(inst);
    const motdPath = tshockFile(inst, 'motd.txt');
    let motd = '';
    if (motdPath) { try { motd = fs.readFileSync(motdPath, 'utf8'); } catch {} }
    const cfgPath = tshockFile(inst, 'config.json');
    let spawnRate = null; let maxSpawns = null; let hasServerPassword = null;
    if (cfgPath) {
      try {
        const j = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
        const s = j.Settings || j;
        spawnRate = s.DefaultSpawnRate != null ? Number(s.DefaultSpawnRate) : null;
        maxSpawns = s.DefaultMaximumSpawns != null ? Number(s.DefaultMaximumSpawns) : null;
        hasServerPassword = !!String(s.ServerPassword || '');
      } catch {}
    }
    sendJson(res, 200, {
      ok: true, world: state.data, raining: state.raining, hardmode: state.hardmode,
      restError: state.error, motd, motdPath, configPath: cfgPath,
      spawnRate, maxSpawns, hasServerPassword, source: sourceOf(inst),
      note: 'spawnRate/maxSpawns/hasServerPassword 读自 tshock/config.json（运行中改过的刷怪率以游戏内为准）'
    });
  });

  add('POST', '/api/charadmin/world', async (req, res) => {
    const body = await readBody(req);
    const inst = instanceOf(body.instanceId);
    const fields = ['rain', 'windSpeed', 'hardmode', 'spawnRate', 'maxSpawns', 'motd', 'serverPassword'];
    if (!fields.some((f) => body[f] !== undefined)) {
      throw fail(400, '至少给一个：' + fields.join(' / '));
    }
    const results = {};
    const state = (body.rain !== undefined || body.hardmode !== undefined)
      ? await readWorldState(inst) : { raining: null, hardmode: null };

    if (body.rain !== undefined) {
      if (body.rain === 'toggle' || state.raining === null) {
        const r = await rawcmd(inst, '/rain');
        results.rain = { ...r, warning: body.rain === 'toggle' ? '' : '读不到当前下雨状态，已按开关式切换，结果看 response' };
      } else if (!!body.rain === state.raining) {
        results.rain = { ok: true, skipped: state.raining ? '已经在下雨' : '已经没下雨' };
      } else {
        results.rain = await rawcmd(inst, '/rain');
      }
    }
    if (body.windSpeed !== undefined) {
      const v = numIn(body.windSpeed, -1, 1, '风速（-1~1，负数向西）');
      results.windSpeed = await rawcmd(inst, `/wind ${v}`);
    }
    if (body.hardmode !== undefined) {
      if (body.hardmode === 'toggle' || state.hardmode === null) {
        const r = await rawcmd(inst, '/hardmode');
        results.hardmode = { ...r, warning: body.hardmode === 'toggle' ? '' : '读不到当前困难模式状态，已按开关式切换，结果看 response' };
      } else if (!!body.hardmode === state.hardmode) {
        results.hardmode = { ok: true, skipped: state.hardmode ? '已经是困难模式' : '已经不是困难模式' };
      } else {
        results.hardmode = await rawcmd(inst, body.hardmode ? '/hardmode' : '/stophardmode');
      }
    }
    // 刷怪率/上限：rawcmd 立即生效 + 写 config.json 保重启后还在
    const spawnWrites = {};
    if (body.spawnRate !== undefined) {
      const v = intIn(body.spawnRate, 1, 100000, '刷怪率（越小刷得越快，默认 600）');
      results.spawnRate = await rawcmd(inst, `/spawnrate ${v}`);
      spawnWrites.DefaultSpawnRate = v;
    }
    if (body.maxSpawns !== undefined) {
      const v = intIn(body.maxSpawns, 0, 1000, '最大刷怪数');
      results.maxSpawns = await rawcmd(inst, `/maxspawns ${v}`);
      spawnWrites.DefaultMaximumSpawns = v;
    }
    if (body.motd !== undefined) {
      const motd = String(body.motd);
      if (motd.length > 4000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(motd)) {
        results.motd = { ok: false, error: 'MOTD 太长（上限 4000 字）或含控制字符' };
      } else {
        const dir = tshockDirExisting(inst);
        if (!dir) {
          results.motd = { ok: false, error: '没找到本机 tshock 目录（远程实例或目录没配），MOTD 写不了' };
        } else {
          const p = path.join(dir, 'motd.txt');
          let bak = '';
          try {
            if (fs.existsSync(p)) bak = backupFile(p);
            fs.writeFileSync(p, motd, 'utf8');
            results.motd = { ok: true, path: p, backup: bak, note: '已写 motd.txt，下次登录（或重载）时玩家看到新 MOTD' };
          } catch (e) {
            results.motd = { ok: false, error: '写 motd.txt 失败：' + e.message };
          }
        }
      }
    }
    if (body.serverPassword !== undefined || Object.keys(spawnWrites).length) {
      const cfgPath = tshockFile(inst, 'config.json');
      if (!cfgPath) {
        if (body.serverPassword !== undefined) {
          results.serverPassword = { ok: false, error: '没找到本机 tshock/config.json（远程实例或还没启动过），密码写不了' };
        }
        for (const k of Object.keys(spawnWrites)) {
          const key = k === 'DefaultSpawnRate' ? 'spawnRate' : 'maxSpawns';
          if (results[key]) results[key].persisted = false;
        }
      } else {
        try {
          const j = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
          const s = j.Settings || j;
          Object.assign(s, spawnWrites);
          let pw = null;
          if (body.serverPassword !== undefined) {
            pw = String(body.serverPassword);
            if (pw.length > 64 || /[\s"'\\\u0000-\u001f]/.test(pw)) {
              throw fail(400, '进服密码不能含空格/引号/控制字符，上限 64 字（空字符串=取消密码）');
            }
            s.ServerPassword = pw;
          }
          const bak = backupFile(cfgPath);
          fs.writeFileSync(cfgPath, JSON.stringify(j, null, 2), { encoding: 'utf8', mode: 0o600 });
          try { fs.chmodSync(cfgPath, 0o600); } catch {}
          for (const k of Object.keys(spawnWrites)) {
            const key = k === 'DefaultSpawnRate' ? 'spawnRate' : 'maxSpawns';
            if (results[key]) { results[key].persisted = true; results[key].configBackup = bak; }
          }
          if (pw !== null) {
            const r = await rawcmd(inst, pw ? `/serverpassword ${pw}` : '/serverpassword');
            results.serverPassword = {
              ok: true, hasServerPassword: !!pw, configPath: cfgPath, backup: bak,
              liveApplied: r.ok, liveResponse: r.response,
              note: r.ok ? '已写 config.json 并立即生效' : '已写 config.json（重启后生效）；立即生效的命令没成功：' + r.error
            };
            if (typeof h.saveConfig === 'function') {
              try { inst.serverPassword = pw; h.saveConfig(); } catch {}
            }
          }
        } catch (e) {
          if (body.serverPassword !== undefined && !results.serverPassword) {
            results.serverPassword = { ok: false, error: e.message };
          }
          for (const k of Object.keys(spawnWrites)) {
            const key = k === 'DefaultSpawnRate' ? 'spawnRate' : 'maxSpawns';
            if (results[key]) results[key].persisted = false;
          }
        }
      }
    }
    const allOk = Object.values(results).every((r) => r && r.ok);
    audit(req, 'charadmin.world', {
      instanceId: inst.id,
      fields: Object.keys(results),
      passwordSet: body.serverPassword !== undefined ? !!String(body.serverPassword) : undefined
    }, allOk ? 'ok' : 'partial');
    sendJson(res, 200, { ok: allOk, results, source: sourceOf(inst) });
  });

  return { routes: ROUTES.slice() };
}

module.exports = {
  register,
  ROUTES,
  COLLECTIONS,
  BOOST_COLUMNS,
  parseInventory,
  buildInventory,
  slotSection,
  // 供集成方/测试复用与自检
  _internals: { dbRun, dbQuery, listTables, tableColumns, tshockDirsFor, dbFilesFor, mainDbFor, findCollection }
};
