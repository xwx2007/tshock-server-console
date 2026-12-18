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
 */
const fs = require('fs');
const path = require('path');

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

function openDb(dbPath) {
  // node:sqlite 是 Node 22+ 内置；老 Node 没有就跳过（不影响开服）
  const { DatabaseSync } = require('node:sqlite');
  return new DatabaseSync(dbPath);
}

/**
 * 确保 dir 这套 TShock 里有固定服主账号，且用户名不区分大小写唯一。
 * 返回 {ok, action}；任何失败都只记录、不抛错，绝不挡开服。
 */
function ensureOwnerAccount(dir, dataDir, log) {
  const say = typeof log === 'function' ? log : () => {};
  try {
    if (!dir) return { ok: false, action: 'no-dir' };
    const tshockDir = path.join(dir, 'tshock');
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
      say('owner', `已给 ${dir} 预置服主账号库（${ownerName} / ${OWNER_GROUP}）`);
      return { ok: true, action: 'seeded-template-db' };
    }

    const db = openDb(dbPath);
    try {
      const hasUsers = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='Users'").get();
      if (!hasUsers) return { ok: false, action: 'no-users-table' };

      // 用户名唯一（不区分大小写）：大小写变体不能重复注册
      try {
        db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_nocase ON Users(Username COLLATE NOCASE)');
      } catch (e) {
        say('owner', `${dir} 用户名唯一索引创建失败（可能已有大小写重复账号）：${e.message}`);
      }

      const row = db.prepare('SELECT ID, Username, Password, Usergroup FROM Users WHERE Username = ? COLLATE NOCASE').get(ownerName);
      if (row) {
        // 已存在：只校正名字大小写和权限组，不动密码；把当前哈希同步回模板，
        // 这样在游戏里改了服主密码，新实例也会跟上。
        if (row.Username !== ownerName || row.Usergroup !== OWNER_GROUP) {
          db.prepare('UPDATE Users SET Username = ?, Usergroup = ? WHERE ID = ?').run(ownerName, OWNER_GROUP, row.ID);
          say('owner', `${dir} 服主账号已校正为 ${ownerName} / ${OWNER_GROUP}`);
        }
        if (row.Password && (!tpl || tpl.passwordHash !== row.Password)) {
          writeTemplate(dataDir, { username: ownerName, group: OWNER_GROUP, passwordHash: row.Password, updatedAt: new Date().toISOString() });
        }
        return { ok: true, action: 'exists' };
      }

      if (!tpl) {
        say('owner', `${dir} 没有服主账号 ${ownerName}，且模板为空，无法自动补`);
        return { ok: false, action: 'no-template' };
      }
      const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
      db.prepare(
        'INSERT INTO Users (Username, Password, UUID, Usergroup, Registered, LastAccessed, KnownIPs) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(ownerName, tpl.passwordHash, '', OWNER_GROUP, now, now, '');
      say('owner', `已给 ${dir} 自动补上服主账号 ${ownerName} / ${OWNER_GROUP}`);
      return { ok: true, action: 'inserted' };
    } finally {
      try { db.close(); } catch {}
    }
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
    const key = path.resolve(s.dir);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ dir: s.dir, ...ensureOwnerAccount(s.dir, dataDir, log) });
  }
  return out;
}

module.exports = { OWNER_NAME, OWNER_GROUP, ensureOwnerAccount, ensureOwnerForServers, readTemplate };
