'use strict';
/**
 * 固定服主账号：每个 TShock 实例（新服务器 / 新世界）自动带同一个 owner。
 *
 * 原理：面板多实例共用同一套服务端目录时，账号本来就在同一份
 * tshock/tshock.sqlite 里，天然全实例通用；引用另一套服务端目录的新实例
 * 则在新增 / 启动前把模板里的服主账号补进它自己的数据库。
 * 模板只存 BCrypt 哈希（data/owner-account.json，0600），不存明文密码。
 * 全新目录还没有数据库时，先把 data/owner-template.sqlite（只含权限组 +
 * 服主账号的精简库）放进去，TShock 首次启动会补齐其余表。
 *
 * 默认腐竹由用户在面板「账号」页自己输入名字和密码设置（source:'panel'）；
 * 面板里设的密码优先，已有实例的旧哈希不会反向覆盖它。
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// 服主名可配置：环境变量 TSHOCK_OWNER_NAME，或 data/owner-account.json 模板里的 username；都没设则不自动建服主
const OWNER_NAME = process.env.TSHOCK_OWNER_NAME || '';
const OWNER_GROUP = 'owner';

function templateJsonPath(dataDir) {
  return path.join(dataDir, 'owner-account.json');
}
function templateDbPath(dataDir) {
  return path.join(dataDir, 'owner-template.sqlite');
}
function readTemplate(dataDir) {
  try {
    const t = JSON.parse(fs.readFileSync(templateJsonPath(dataDir), 'utf8'));
    if (t && t.username && t.passwordHash) return t;
  } catch {}
  return null;
}
function writeTemplate(dataDir, tpl) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(templateJsonPath(dataDir), JSON.stringify(tpl, null, 2), { mode: 0o600 });
    try { fs.chmodSync(templateJsonPath(dataDir), 0o600); } catch {}
  } catch {}
}
/** 默认腐竹状态（不含哈希，给界面显示用） */
function defaultStatus(dataDir) {
  const tpl = readTemplate(dataDir);
  return {
    configured: !!tpl,
    username: tpl ? tpl.username : '',
    group: OWNER_GROUP,
    updatedAt: tpl ? tpl.updatedAt || '' : '',
    templateDb: fs.existsSync(templateDbPath(dataDir))
  };
}
/** 清除默认腐竹（模板 json + 精简库一起删，已有世界账号不受影响） */
function clearDefault(dataDir) {
  for (const p of [templateJsonPath(dataDir), templateDbPath(dataDir),
    templateDbPath(dataDir) + '-wal', templateDbPath(dataDir) + '-shm']) {
    try { fs.rmSync(p, { force: true }); } catch {}
  }
  return defaultStatus(dataDir);
}

function openDb(dbPath) {
  // node:sqlite 是 Node 22+ 内置；老 Node 没有就走 python3 兜底（ensureInDb 先试 python）
  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch {
    throw new Error('这台机器的 Node 没有内置 sqlite（要 Node 22+），也没有可用的 python3 兜底：升级 Node 到 22+ 或装 python3');
  }
  return new DatabaseSync(dbPath);
}

/* 老 Node（如 Node 18）没有 node:sqlite，用 python3 同步补账号。
   sync=true 用于刚预置的模板库：把腐竹行强制对齐模板（名字/组/哈希）。 */
const ENSURE_PY = `
import sys, json, sqlite3, time
d = json.load(sys.stdin)
db_path, username, group, pw_hash, sync = d["db"], d["username"], d["group"], d.get("passwordHash") or "", bool(d.get("sync"))
db = sqlite3.connect(db_path, timeout=5)
try:
    if not db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='Users'").fetchone():
        print(json.dumps({"ok": False, "action": "no-users-table"})); sys.exit(0)
    try:
        db.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_nocase ON Users(Username COLLATE NOCASE)")
    except Exception:
        pass
    try:
        if db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='GroupList'").fetchone():
            if db.execute("SELECT 1 FROM GroupList WHERE GroupName='owner'").fetchone():
                db.execute("UPDATE GroupList SET Parent='superadmin', Commands='*' WHERE GroupName='owner'")
            else:
                db.execute("INSERT INTO GroupList (GroupName, Parent, Commands, ChatColor, Prefix, Suffix) VALUES ('owner', 'superadmin', '*', '255,070,070', '[腐竹] ', '')")
    except Exception:
        pass
    row = db.execute("SELECT ID, Username, Password, Usergroup FROM Users WHERE Username = ? COLLATE NOCASE", (username,)).fetchone()
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    if row:
        if sync and pw_hash:
            db.execute("UPDATE Users SET Username = ?, Password = ?, Usergroup = ? WHERE ID = ?", (username, pw_hash, group, row[0]))
            db.commit()
            print(json.dumps({"ok": True, "action": "synced", "passwordHash": pw_hash})); sys.exit(0)
        if row[1] != username or row[3] != group:
            db.execute("UPDATE Users SET Username = ?, Usergroup = ? WHERE ID = ?", (username, group, row[0]))
            db.commit()
        print(json.dumps({"ok": True, "action": "exists", "passwordHash": row[2] or ""})); sys.exit(0)
    if not pw_hash:
        print(json.dumps({"ok": False, "action": "no-template"})); sys.exit(0)
    db.execute("INSERT INTO Users (Username, Password, UUID, Usergroup, Registered, LastAccessed, KnownIPs) VALUES (?, ?, '', ?, ?, ?, '')",
               (username, pw_hash, group, now, now))
    db.commit()
    print(json.dumps({"ok": True, "action": "inserted", "passwordHash": pw_hash}))
finally:
    db.close()
`;

function ensureViaPython(dbPath, ownerName, tpl, sync) {
  const payload = JSON.stringify({
    db: dbPath,
    username: ownerName,
    group: OWNER_GROUP,
    passwordHash: tpl ? tpl.passwordHash : '',
    sync: !!sync
  });
  let lastErr = null;
  for (const bin of ['python3', 'python']) {
    try {
      const out = execFileSync(bin, ['-c', ENSURE_PY], {
        input: payload,
        timeout: 30000,
        windowsHide: true,
        encoding: 'utf8'
      });
      return JSON.parse(String(out).trim().split('\n').pop());
    } catch (e) {
      lastErr = e;
      if (e && e.code !== 'ENOENT') break;
    }
  }
  throw lastErr || new Error('no python');
}

function ensureViaNodeSqlite(dbPath, ownerName, tpl, sync) {
  const db = openDb(dbPath);
  try {
    const hasUsers = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='Users'").get();
    if (!hasUsers) return { ok: false, action: 'no-users-table' };
    try {
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_nocase ON Users(Username COLLATE NOCASE)');
    } catch {}
    try {
      const hasGroups = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='GroupList'").get();
      if (hasGroups) {
        const g = db.prepare("SELECT GroupName FROM GroupList WHERE GroupName='owner'").get();
        if (g) db.prepare("UPDATE GroupList SET Parent='superadmin', Commands='*' WHERE GroupName='owner'").run();
        else db.prepare("INSERT INTO GroupList (GroupName, Parent, Commands, ChatColor, Prefix, Suffix) VALUES ('owner', 'superadmin', '*', '255,070,070', '[腐竹] ', '')").run();
      }
    } catch {}
    const row = db.prepare('SELECT ID, Username, Password, Usergroup FROM Users WHERE Username = ? COLLATE NOCASE').get(ownerName);
    if (row) {
      if (sync && tpl) {
        db.prepare('UPDATE Users SET Username = ?, Password = ?, Usergroup = ? WHERE ID = ?')
          .run(ownerName, tpl.passwordHash, OWNER_GROUP, row.ID);
        return { ok: true, action: 'synced', passwordHash: tpl.passwordHash };
      }
      if (row.Username !== ownerName || row.Usergroup !== OWNER_GROUP) {
        db.prepare('UPDATE Users SET Username = ?, Usergroup = ? WHERE ID = ?').run(ownerName, OWNER_GROUP, row.ID);
      }
      return { ok: true, action: 'exists', passwordHash: row.Password || '' };
    }
    if (!tpl) return { ok: false, action: 'no-template' };
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
    db.prepare(
      'INSERT INTO Users (Username, Password, UUID, Usergroup, Registered, LastAccessed, KnownIPs) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(ownerName, tpl.passwordHash, '', OWNER_GROUP, now, now, '');
    return { ok: true, action: 'inserted', passwordHash: tpl.passwordHash };
  } finally {
    try { db.close(); } catch {}
  }
}

function ensureInDb(dbPath, ownerName, tpl, sync) {
  try {
    return ensureViaPython(dbPath, ownerName, tpl, sync);
  } catch (e) {
    // python 不可用（多见于 Windows 打包版）再试 Node 内置 sqlite
    return ensureViaNodeSqlite(dbPath, ownerName, tpl, sync);
  }
}

/**
 * 确保 dir 这套 TShock 里有固定服主账号，且用户名不区分大小写唯一。
 * 返回 {ok, action}；任何失败都只记录、不抛错，绝不挡开服。
 */
function ensureOwnerAccount(dir, dataDir, log, instanceDataDir) {
  const say = typeof log === 'function' ? log : () => {};
  try {
    if (!dir) return { ok: false, action: 'no-dir' };
    const tshockDir = instanceDataDir ? path.join(instanceDataDir, 'tshock') : path.join(dir, 'tshock');
    const dbPath = path.join(tshockDir, 'tshock.sqlite');
    const tpl = readTemplate(dataDir);
    const ownerName = OWNER_NAME || (tpl && tpl.username) || '';
    if (!ownerName) return { ok: false, action: 'no-owner-configured' };

    if (!fs.existsSync(dbPath)) {
      const tplDb = templateDbPath(dataDir);
      if (!fs.existsSync(tplDb)) {
        say('owner', `${dir} 还没有账号库，也没有服主模板，等首次启动生成后再补`);
        return { ok: false, action: 'no-db-no-template' };
      }
      fs.mkdirSync(tshockDir, { recursive: true });
      fs.copyFileSync(tplDb, dbPath);
      try { fs.chmodSync(dbPath, 0o600); } catch {}
      // 模板库可能是旧的，把腐竹行对齐当前模板（名字/组/哈希）
      try { ensureInDb(dbPath, ownerName, tpl, true); } catch (e) {
        say('owner', `${dir} 预置后对齐服主账号失败：${e && e.message}`);
      }
      say('owner', `已给 ${dir} 预置服主账号库（${ownerName} / ${OWNER_GROUP}）`);
      return { ok: true, action: 'seeded-template-db' };
    }

    const r = ensureInDb(dbPath, ownerName, tpl, false);
    if (r.ok && r.action === 'inserted') {
      say('owner', `已给 ${dir} 自动补上服主账号 ${ownerName} / ${OWNER_GROUP}`);
    }
    if (r.ok && r.action === 'exists' && r.passwordHash) {
      // 游戏里改了服主密码时同步回模板；但用户在面板里亲手设的默认腐竹不被覆盖
      if (!tpl || (tpl.source !== 'panel' && tpl.passwordHash !== r.passwordHash)) {
        writeTemplate(dataDir, {
          username: ownerName,
          group: OWNER_GROUP,
          passwordHash: r.passwordHash,
          source: 'instance',
          updatedAt: new Date().toISOString()
        });
      }
    }
    if (!r.ok && r.action === 'no-template') {
      say('owner', `${dir} 没有服主账号 ${ownerName}，且模板为空，无法自动补`);
    }
    return { ok: !!r.ok, action: r.action };
  } catch (e) {
    say('owner', `服主账号补齐失败（${dir}）：${e && e.message}`);
    return { ok: false, action: 'error', error: String((e && e.message) || e) };
  }
}

/** 对面板里所有 TShock 实例各补一次（同一目录只补一次） */
function ensureOwnerForServers(servers, dataDir, log) {
  const seen = new Set();
  const out = [];
  for (const s of servers || []) {
    if (!s || s.type === 'vanilla' || !s.dir) continue;
    const key = path.resolve(s.dataDir || s.dir);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ dir: s.dir, ...ensureOwnerAccount(s.dir, dataDir, log, s.dataDir) });
  }
  return out;
}

module.exports = {
  OWNER_NAME,
  OWNER_GROUP,
  ensureOwnerAccount,
  ensureOwnerForServers,
  readTemplate,
  writeTemplate,
  defaultStatus,
  clearDefault,
  templateJsonPath,
  templateDbPath
};
