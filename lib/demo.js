'use strict';
/**
 * 演示模式：没有真实 TShock 服务器时，用这套假数据把界面完整跑起来。
 * 所有返回结构都对齐 TShock REST 的字段名，前端不需要写第二套逻辑。
 */

const now = () => Date.now();

const WORLD = {
  name: '示例世界',
  size: { width: 8400, height: 2400 },
  time: '13:47',
  daytime: true,
  bloodmoon: false,
  invasionsize: 0,
  _demo: true
};

const STATE = {
  autosave: true,
  players: [
    { nickname: '服主', username: 'owner', group: 'superadmin', ip: '192.168.1.10', active: true, state: 10, team: 0, hp: 500, maxhp: 500, mana: 200, maxmana: 200, position: '2140, 512', deaths: 3 },
    { nickname: '小鱼干', username: 'fish', group: 'trustedadmin', ip: '192.168.1.23', active: true, state: 10, team: 0, hp: 320, maxhp: 400, mana: 120, maxmana: 200, position: '1890, 498', deaths: 7 },
    { nickname: 'Builder', username: 'builder', group: 'default', ip: '192.168.1.31', active: true, state: 10, team: 0, hp: 100, maxhp: 100, mana: 20, maxmana: 20, position: '2210, 530', deaths: 1 },
    { nickname: '阿伟', username: 'awei', group: 'default', ip: '192.168.1.44', active: true, state: 10, team: 0, hp: 0, maxhp: 100, mana: 20, maxmana: 20, position: '1200, 640', deaths: 12 }
  ],
  users: [
    { id: 1, name: '服主', group: 'superadmin' },
    { id: 2, name: '小鱼干', group: 'trustedadmin' },
    { id: 3, name: 'builder', group: 'default' },
    { id: 4, name: 'awei', group: 'default' }
  ],
  groups: [
    { name: 'guest', parent: null, chatcolor: '255,255,255' },
    { name: 'default', parent: 'guest', chatcolor: '255,255,255' },
    { name: 'trustedadmin', parent: 'default', chatcolor: '0,255,0' },
    { name: 'admin', parent: 'trustedadmin', chatcolor: '255,255,0' },
    { name: 'superadmin', parent: 'admin', chatcolor: '255,0,0' }
  ],
  bans: [
    { identifier: 'Griefer_01', reason: '恶意破坏出生点', date: '2026-11-30T12:00:00Z', type: 'name' },
    { identifier: '10.0.0.66', reason: '刷物品脚本', date: '2026-12-02T08:12:00Z', type: 'ip' }
  ]
};

const INVENTORIES = {
  服主: [
    { netID: 757, name: 'Zenith', stack: 1, prefix: 82 },
    { netID: 4956, name: 'Last Prism', stack: 1, prefix: 82 },
    { netID: 1553, name: 'Rod of Discord', stack: 1, prefix: 0 },
    { netID: 1326, name: 'Cell Phone', stack: 1, prefix: 0 },
    { netID: 58, name: 'Life Crystal', stack: 32, prefix: 0 },
    { netID: 29, name: 'Life Crystal', stack: 20, prefix: 0 },
    { netID: 75, name: 'Gold Coin', stack: 999, prefix: 0 }
  ],
  小鱼干: [
    { netID: 3063, name: 'Meowmere', stack: 1, prefix: 82 },
    { netID: 5005, name: 'Terraprisma', stack: 1, prefix: 0 },
    { netID: 1290, name: 'Shiny Red Balloon', stack: 1, prefix: 0 },
    { netID: 71, name: 'Silver Coin', stack: 480, prefix: 0 }
  ],
  Builder: [
    { netID: 2, name: 'Dirt Block', stack: 999, prefix: 0 },
    { netID: 30, name: 'Wood', stack: 999, prefix: 0 },
    { netID: 94, name: 'Stone Block', stack: 999, prefix: 0 },
    { netID: 8, name: 'Torch', stack: 287, prefix: 0 }
  ],
  阿伟: [{ netID: 1, name: 'Copper Shortsword', stack: 1, prefix: 0 }]
};

const LOGS = [];
function log(line) {
  LOGS.unshift({ at: now(), line });
  if (LOGS.length > 200) LOGS.pop();
}

const demo = {
  isDemo: true,

  status() {
    const players = STATE.players.map((p) => ({
      nickname: p.nickname,
      username: p.username,
      group: p.group,
      active: p.active,
      state: p.state,
      team: p.team,
      hp: p.hp,
      maxhp: p.maxhp,
      position: p.position
    }));
    return {
      ok: true,
      data: {
        name: '示例服务器（演示数据）',
        port: 7777,
        playercount: STATE.players.length,
        maxplayers: 16,
        world: WORLD.name,
        players,
        rules: [{ AutoSave: STATE.autosave }, { DisableBuild: false }, { ServerPassword: false }],
        _demo: true
      }
    };
  },

  world() {
    return { ok: true, data: { ...WORLD } };
  },

  players() {
    return {
      ok: true,
      data: {
        players: STATE.players.map((p) => ({
          nickname: p.nickname,
          username: p.username,
          group: p.group,
          ip: p.ip,
          active: p.active,
          state: p.state,
          team: p.team,
          hp: p.hp,
          maxhp: p.maxhp,
          mana: p.mana,
          maxmana: p.maxmana,
          position: p.position,
          deaths: p.deaths
        })),
        _demo: true
      }
    };
  },

  player(name) {
    const p = STATE.players.find((x) => x.nickname === name || x.username === name);
    if (!p) return { ok: false, status: 404, error: `没有找到玩家 ${name}` };
    return {
      ok: true,
      data: {
        nickname: p.nickname,
        username: p.username,
        group: p.group,
        ip: p.ip,
        position: p.position,
        hp: p.hp,
        maxhp: p.maxhp,
        mana: p.mana,
        maxmana: p.maxmana,
        inventory: INVENTORIES[p.nickname] || [],
        buffs: [],
        _demo: true
      }
    };
  },

  users() {
    return { ok: true, data: { users: STATE.users, _demo: true } };
  },
  userCreate({ user, group, password }) {
    if (!user || !password) return { ok: false, status: 400, error: '用户名和密码不能为空' };
    if (STATE.users.some((u) => u.name === user)) return { ok: false, status: 400, error: '账号已存在' };
    STATE.users.push({ id: STATE.users.length + 1, name: user, group: group || 'default' });
    log(`[演示] 创建账号 ${user}（组：${group || 'default'}）`);
    return { ok: true, data: { response: `已创建账号 ${user}` } };
  },
  userUpdate({ user, password, group }) {
    const u = STATE.users.find((x) => x.name === user);
    if (!u) return { ok: false, status: 404, error: '账号不存在' };
    if (group) u.group = group;
    log(`[演示] 更新账号 ${user}${password ? '（重置密码）' : ''}${group ? `（组：${group}）` : ''}`);
    return { ok: true, data: { response: `已更新账号 ${user}` } };
  },
  userDestroy({ user }) {
    const idx = STATE.users.findIndex((x) => x.name === user);
    if (idx < 0) return { ok: false, status: 404, error: '账号不存在' };
    STATE.users.splice(idx, 1);
    log(`[演示] 删除账号 ${user}`);
    return { ok: true, data: { response: `已删除账号 ${user}` } };
  },

  groups() {
    return { ok: true, data: { groups: STATE.groups, _demo: true } };
  },
  group(name) {
    const g = STATE.groups.find((x) => x.name === name);
    if (!g) return { ok: false, status: 404, error: '用户组不存在' };
    const perms = {
      guest: ['tshock.playing', 'tshock.info'],
      default: ['tshock.playing', 'tshock.info', 'tshock.account.changepassword', 'tshock.home'],
      trustedadmin: ['tshock.admin.kick', 'tshock.admin.mute', 'tshock.world.time', 'tshock.world.save', 'tshock.tp'],
      admin: ['tshock.admin', 'tshock.world.save', 'tshock.broadcast', 'tshock.item', 'tshock.give'],
      superadmin: ['*']
    };
    return {
      ok: true,
      data: {
        name: g.name,
        parent: g.parent,
        chatcolor: g.chatcolor,
        permissions: perms[g.name] || [],
        negatedpermissions: [],
        totalpermissions: perms[g.name] || [],
        _demo: true
      }
    };
  },
  groupUpdate({ group, parent, chatcolor, permissions }) {
    const g = STATE.groups.find((x) => x.name === group);
    if (!g) return { ok: false, status: 404, error: '用户组不存在' };
    if (parent) g.parent = parent;
    if (chatcolor) g.chatcolor = chatcolor;
    log(`[演示] 更新用户组 ${group}${permissions ? ` 权限：${permissions}` : ''}`);
    return { ok: true, data: { response: `已更新用户组 ${group}` } };
  },

  bans() {
    return { ok: true, data: { bans: STATE.bans, _demo: true } };
  },
  banCreate({ ip, name, reason }) {
    STATE.bans.push({ identifier: ip || name, reason: reason || '', date: new Date().toISOString(), type: ip ? 'ip' : 'name' });
    log(`[演示] 新增封禁 ${ip || name}`);
    return { ok: true, data: { response: '已添加封禁' } };
  },
  banDestroy({ ban }) {
    const idx = STATE.bans.findIndex((x) => x.identifier === ban);
    if (idx < 0) return { ok: false, status: 404, error: '没有找到该封禁记录' };
    STATE.bans.splice(idx, 1);
    log(`[演示] 解除封禁 ${ban}`);
    return { ok: true, data: { response: '已解除封禁' } };
  },

  rawcmd(cmd) {
    log(`[演示] 执行 ${cmd}`);
    if (/^\/?playing/i.test(cmd)) {
      return { ok: true, data: { response: `在线玩家（${STATE.players.length}）：${STATE.players.map((p) => p.nickname).join(', ')}`, _demo: true } };
    }
    if (/^\/?save/i.test(cmd)) {
      return { ok: true, data: { response: '世界已保存。', _demo: true } };
    }
    if (/^\/?time/i.test(cmd)) {
      return { ok: true, data: { response: '时间已设置为 12:00:00（演示）', _demo: true } };
    }
    return { ok: true, data: { response: `[演示模式] 已记录命令：${cmd}`, _demo: true } };
  },

  playerAction({ action, player, reason }) {
    const p = STATE.players.find((x) => x.nickname === player || x.username === player);
    if (!p) return { ok: false, status: 404, error: `没有找到在线玩家 ${player}` };
    const word = { kick: '踢出', ban: '封禁', mute: '禁言', unmute: '解除禁言', kill: '击杀' }[action] || action;
    if (action === 'kick' || action === 'ban') p.active = false;
    log(`[演示] ${word} ${player}${reason ? `（${reason}）` : ''}`);
    return { ok: true, data: { response: `已${word} ${player}`, _demo: true } };
  },

  broadcast({ msg }) {
    log(`[演示] 广播：${msg}`);
    return { ok: true, data: { response: '广播已发送', _demo: true } };
  },

  autosave({ enabled }) {
    STATE.autosave = enabled;
    return { ok: true, data: { response: `自动保存已${enabled ? '开启' : '关闭'}`, _demo: true } };
  },

  logs() {
    return { ok: true, data: { logs: LOGS, _demo: true } };
  }
};

module.exports = demo;
