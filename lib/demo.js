'use strict';
/**
 * 演示模式：没有真实 TShock 服务器时，用这套假数据把界面完整跑起来。
 * 所有返回结构都对齐 TShock REST 的字段名，前端不需要写第二套逻辑。
 */

const now = () => Date.now();

const WORLD = {
  name: '示例世界一',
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
    { nickname: '服主', username: 'owner', group: 'owner', class: 'warrior', classCn: '战士', classColor: 'FFD700', classClaimed: ['开荒','肉前','肉后','终局'], world: '示例世界一', balance: 1921, ip: '192.168.1.10', active: true, state: 10, team: 0, hp: 500, maxhp: 500, mana: 200, maxmana: 200, position: '2140, 512', deaths: 3 },
    { nickname: '小鱼干', username: 'fish', group: 'admin', class: 'mage', classCn: '法师', classColor: 'B388FF', classClaimed: ['开荒','肉前','肉后'], world: '示例世界一', balance: 864, ip: '192.168.1.23', active: true, state: 10, team: 0, hp: 320, maxhp: 400, mana: 120, maxmana: 200, position: '1890, 498', deaths: 7 },
    { nickname: 'Builder', username: 'builder', group: 'default', class: 'warrior', classCn: '战士', classColor: 'FF5252', classClaimed: ['开荒','肉前'], world: '示例世界一', balance: 320, ip: '192.168.1.31', active: true, state: 10, team: 0, hp: 100, maxhp: 100, mana: 20, maxmana: 20, position: '2210, 530', deaths: 1 },
    { nickname: '阿伟', username: 'awei', group: 'default', class: 'ranger', classCn: '射手', classColor: '69F0AE', classClaimed: ['开荒'], world: '示例世界二', balance: 128, ip: '192.168.1.44', active: true, state: 10, team: 0, hp: 260, maxhp: 400, mana: 80, maxmana: 120, position: '1200, 640', deaths: 12 },
    { nickname: '月亮', username: 'moon', group: 'default', class: 'summoner', classCn: '召唤', classColor: 'FFD54F', classClaimed: ['开荒','肉前','肉后'], world: '示例世界三', balance: 512, ip: '192.168.1.52', active: true, state: 10, team: 1, hp: 380, maxhp: 400, mana: 160, maxmana: 200, position: '840, 320', deaths: 4 },
    { nickname: 'Kira', username: 'kira', group: 'vip', class: 'warrior', classCn: '战士', classColor: 'FF5252', classClaimed: ['开荒','肉前','肉后'], world: '示例世界四', balance: 733, ip: '192.168.1.61', active: true, state: 10, team: 2, hp: 450, maxhp: 500, mana: 100, maxmana: 100, position: '1560, 700', deaths: 9 },
    { nickname: '老陈', username: 'chen', group: 'default', class: 'mage', classCn: '法师', classColor: 'B388FF', classClaimed: ['开荒','肉前'], world: '示例世界五', balance: 96, ip: '192.168.1.77', active: true, state: 10, team: 0, hp: 180, maxhp: 300, mana: 200, maxmana: 200, position: '2010, 540', deaths: 15 },
    { nickname: 'Nova', username: 'nova', group: 'default', class: 'ranger', classCn: '射手', classColor: '69F0AE', classClaimed: ['开荒','肉前','肉后','终局'], world: '示例世界七', balance: 1105, ip: '192.168.1.88', active: true, state: 10, team: 3, hp: 500, maxhp: 500, mana: 140, maxmana: 200, position: '3100, 460', deaths: 2 }
  ],
  users: [
    { id: 1, name: '服主', group: 'owner' },
    { id: 2, name: '小鱼干', group: 'admin' },
    { id: 3, name: 'builder', group: 'default' },
    { id: 4, name: 'awei', group: 'default' },
    { id: 5, name: 'moon', group: 'default' },
    { id: 6, name: 'kira', group: 'vip' },
    { id: 7, name: 'chen', group: 'default' },
    { id: 8, name: 'nova', group: 'default' },
    { id: 9, name: 'offline_guest', group: 'default' }
  ],
  groups: [
    { name: 'guest', parent: null, chatcolor: '255,255,255' },
    { name: 'default', parent: 'guest', chatcolor: '255,255,255' },
    { name: 'trustedadmin', parent: 'default', chatcolor: '0,255,0' },
    { name: 'admin', parent: 'trustedadmin', chatcolor: '255,255,0' },
    { name: 'superadmin', parent: 'admin', chatcolor: '255,0,0' },
    { name: 'owner', parent: 'superadmin', chatcolor: '255,215,0' },
    { name: 'vip', parent: 'default', chatcolor: '255,193,7' }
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
  阿伟: [{ netID: 1, name: 'Copper Shortsword', stack: 1, prefix: 0 }, { netID: 2997, name: 'Wormhole Potion', stack: 999, prefix: 0 }],
  月亮: [{ netID: 5005, name: 'Terraprisma', stack: 1, prefix: 0 }, { netID: 75, name: 'Gold Coin', stack: 512, prefix: 0 }],
  Kira: [{ netID: 3063, name: 'Meowmere', stack: 1, prefix: 82 }, { netID: 75, name: 'Gold Coin', stack: 733, prefix: 0 }],
  老陈: [{ netID: 4956, name: 'Last Prism', stack: 1, prefix: 0 }],
  Nova: [{ netID: 3540, name: 'Vortex Beater', stack: 1, prefix: 82 }, { netID: 2997, name: 'Wormhole Potion', stack: 999, prefix: 0 }]
};

const LOGS = [];
function log(line) {
  LOGS.unshift({ at: now(), line });
  if (LOGS.length > 200) LOGS.pop();
}

const demo = {
  isDemo: true,

  status() {
    const players = STATE.players.filter((p) => p.world === '示例世界一').map((p) => ({
      nickname: p.nickname,
      username: p.username,
      group: p.group,
      active: p.active,
      state: p.state,
      team: p.team,
      hp: p.hp,
      maxhp: p.maxhp,
      position: p.position, class: p.class, classCn: p.classCn, classColor: p.classColor, classClaimed: p.classClaimed, world: p.world, balance: p.balance
    }));
    return {
      ok: true,
      data: {
        name: '示例世界一（演示）',
        port: 7777,
        playercount: players.length,
        maxplayers: 8,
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
          deaths: p.deaths, class: p.class, classCn: p.classCn, classColor: p.classColor, classClaimed: p.classClaimed, world: p.world, balance: p.balance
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
        class: p.class, classCn: p.classCn, classColor: p.classColor, balance: p.balance, world: p.world,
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
      superadmin: ['*'],
      owner: ['*'],
      vip: ['tshock.playing', 'tshock.info', 'tshock.home', 'tshock.warp']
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

/* ---- 参观模式多世界示例：7 个通用示例世界、3 台示例机器 ---- */
const DEMO_WORLDS = [
  { id: 'demo-1', name: '示例世界一（演示）', world: '示例世界一', machine: '本机', machineId: '', port: 7777, restPort: 7878, state: 'running', difficulty: '普通', size: '大世界', seed: '常规', remote: false, canRemoteControl: false },
  { id: 'demo-2', name: '示例世界二（演示）', world: '示例世界二', machine: '远程机器 A', machineId: 'demo-machine-a', port: 7778, restPort: 7879, state: 'running', difficulty: '大师', size: '大世界', seed: '常规', remote: true, canRemoteControl: true },
  { id: 'demo-3', name: '示例世界三（演示）', world: '示例世界三', machine: '远程机器 B', machineId: 'demo-machine-b', port: 7779, restPort: 7880, state: 'running', difficulty: '普通', size: '小世界', seed: '常规', remote: true, canRemoteControl: true },
  { id: 'demo-4', name: '示例世界四（演示）', world: '示例世界四', machine: '远程机器 B', machineId: 'demo-machine-b', port: 7780, restPort: 7881, state: 'running', difficulty: '专家', size: '小世界', seed: '常规', remote: true, canRemoteControl: true },
  { id: 'demo-5', name: '示例世界五（演示）', world: '示例世界五', machine: '远程机器 C', machineId: 'demo-machine-c', port: 7781, restPort: 7882, state: 'running', difficulty: '大师', size: '小世界', seed: '常规', remote: true, canRemoteControl: true },
  { id: 'demo-6', name: '示例世界六（演示）', world: '示例世界六', machine: '远程机器 C', machineId: 'demo-machine-c', port: 7782, restPort: 7883, state: 'stopped', difficulty: '专家', size: '小世界', seed: '常规', remote: true, canRemoteControl: true },
  { id: 'demo-7', name: '示例世界七（演示）', world: '示例世界七', machine: '远程机器 C', machineId: 'demo-machine-c', port: 7783, restPort: 7884, state: 'running', difficulty: '大师', size: '小世界', seed: '常规', remote: true, canRemoteControl: true }
];
const demoPlayersIn = (world) => STATE.players.filter((p) => p.world === world);
demo.worlds = () => DEMO_WORLDS.map((w) => ({ ...w }));
demo.servers = () => DEMO_WORLDS.map((w, i) => ({
  id: w.id, name: w.name, type: 'tshock', dir: '', host: '127.0.0.1', port: w.port, restPort: w.restPort,
  running: w.state === 'running', machine: w.machine, remote: w.remote, canRemoteControl: w.canRemoteControl,
  controlNote: '', active: i === 0, libraryId: 'demo-lib', version: '6.2.2', sharedDir: true, worldsDir: '',
  world: w.world, difficulty: w.difficulty
}));
demo.overview = () => DEMO_WORLDS.map((w, i) => {
  const ps = w.state === 'running' ? demoPlayersIn(w.world) : [];
  return {
    id: w.id, name: w.name, type: 'tshock', machine: w.machine, active: i === 0,
    canRemoteControl: w.canRemoteControl, remote: w.remote, controlNote: '',
    state: w.state, world: w.world, difficulty: w.difficulty,
    playercount: w.state === 'running' ? ps.length : 0, maxplayers: 8,
    players: ps.map((p) => ({ nickname: p.nickname, username: p.username, group: p.group, class: p.class, classCn: p.classCn, classColor: p.classColor })),
    accounts: STATE.users.map((u) => ({ name: u.name, group: u.group }))
  };
});
demo.worldInstances = () => DEMO_WORLDS.map((w, i) => ({
  id: w.id, name: w.name, type: 'tshock', port: w.port, running: w.state === 'running', isActive: i === 0,
  worldsDir: '', machine: w.machine, worlds: [{ name: w.world, file: w.world + '.wld' }]
}));
demo.library = () => [{
  id: 'demo-lib', kind: 'tshock', name: 'TShock 示例', displayName: 'TShock 6.2.2（演示）', dir: '', version: '6.2.2',
  running: true, exists: true, refCount: DEMO_WORLDS.length,
  refs: DEMO_WORLDS.map((w) => ({ id: w.id, name: w.name, port: w.port, worldName: w.world })),
  refNames: DEMO_WORLDS.map((w) => w.name), sizeBytes: 0, detectedBy: 'demo', createdAt: now()
}];
demo.characters = () => ({
  characters: STATE.players.map((p, i) => ({
    id: String(i + 1), name: p.nickname, account: p.username, group: p.group, online: true,
    ip: p.ip, uuid: '', home: p.world, position: p.position,
    hp: p.hp, maxHp: p.maxhp, mp: p.mana, maxMp: p.maxmana, balance: p.balance,
    class: p.class, classCn: p.classCn, classColor: p.classColor,
    fields: { 职业: p.classCn, 所在世界: p.world, 死亡次数: p.deaths, 已领套装: (p.classClaimed || []).join(' / ') },
    inventory: (INVENTORIES[p.nickname] || []).map((it, slot) => ({ slot, ...it })),
    armor: [], dyes: [], misc: [], piggy: [], safe: [], void: []
  })),
  machines: [
    { id: 'local', name: '本机', online: true },
    { id: 'demo-machine-a', name: '远程机器 A', online: true },
    { id: 'demo-machine-b', name: '远程机器 B', online: true },
    { id: 'demo-machine-c', name: '远程机器 C', online: true }
  ],
  world: { name: '示例世界一', difficulty: '普通', mode: 0 },
  buffs: [],
  warps: [{ name: '出生点', x: 4200, y: 300 }, { name: '竞技场', x: 4600, y: 280 }, { name: '地牢', x: 800, y: 420 }]
});
demo.economy = () => ({
  accounts: STATE.players.map((p, i) => ({ id: i + 1, name: p.username, account: p.username, balance: p.balance })),
  currency: '金币'
});
demo.manage = (kind) => {
  const data = {
    regions: [
      { id: 1, name: '出生点保护区', x: 4100, y: 250, width: 200, height: 120, owner: '服主', group: 'owner', protected: true },
      { id: 2, name: '竞技场', x: 4500, y: 220, width: 160, height: 100, owner: '小鱼干', group: 'admin', protected: true }
    ],
    houses: [{ id: 1, name: '月亮的小屋', owner: 'moon', x: 4300, y: 300, width: 30, height: 18 }],
    warps: demo.characters().warps.map((w, i) => ({ id: i + 1, ...w, public: true })),
    bans: STATE.bans.map((b, i) => ({ id: i + 1, identifier: b.identifier, type: b.type, reason: b.reason, expires: '' })),
    homes: STATE.players.map((p, i) => ({ id: i + 1, owner: p.username, name: '家', x: 4200 + i * 40, y: 300 })),
    ips: [{ id: 1, ip: '192.168.1.10', mode: 'allow', note: '服主（演示）' }],
    uuids: [],
    tempgroups: [{ id: 1, player: 'builder', group: 'vip', expires: '', note: '演示' }]
  };
  return { items: data[kind] || [] };
};
demo.remoteMachines = () => ({
  machines: [
    { id: 'demo-machine-a', name: '远程机器 A', host: 'demo-a.example', port: 22, user: 'root', startCmd: '', stopCmd: '', statusCmd: '', proxy: '', hasKey: true, keyFingerprint: '演示', sshState: 'ok', sshTestOkAt: now() - 3600000 },
    { id: 'demo-machine-b', name: '远程机器 B', host: 'demo-b.example', port: 22, user: 'root', startCmd: '', stopCmd: '', statusCmd: '', proxy: '', hasKey: true, keyFingerprint: '演示', sshState: 'untested', sshTestOkAt: 0 },
    { id: 'demo-machine-c', name: '远程机器 C', host: '', port: 22, user: 'root', startCmd: '', stopCmd: '', statusCmd: '', proxy: '', hasKey: false, keyFingerprint: '演示', sshState: 'none', sshTestOkAt: 0 }
  ],
  instances: DEMO_WORLDS.map((w) => ({ id: w.id, name: w.name, machine: w.machine, remoteMachineId: w.machineId, serviceName: '', worldKey: w.world }))
});
demo.files = (kind) => kind === 'players'
  ? STATE.players.map((p) => ({ name: p.nickname + '.plr', size: 18432, mtime: now() - 3600000 }))
  : DEMO_WORLDS.map((w) => ({ name: w.world + '.wld', size: 7340032, mtime: now() - 1800000 }));
demo.backups = () => DEMO_WORLDS.slice(0, 4).map((w, i) => ({
  name: w.world + '-backup-' + (i + 1) + '.zip', size: 5242880 + i * 1048576, mtime: now() - (i + 1) * 21600000
}));
demo.onlineStats = () => Array.from({ length: 24 }, (_, i) => ({
  t: now() - (23 - i) * 300000, n: [2,3,3,4,5,6,7,8,7,6,5,5,6,7,8,8,7,6,6,7,8,8,8,8][i]
}));
demo.installedPlugins = () => [
  'Chameleon.dll', 'EssentialsPlus.dll', 'HouseRegion.dll', 'TeleportRequest.dll',
  'Economics.Core.dll', 'AutoClear.dll', 'ExampleClasses.dll', 'ExampleAntiCheat.dll',
  'ExampleAliases.dll', 'ExampleBossDamage.dll'
].map((file, i) => ({ file, size: 20480 + i * 4096, mtime: now() - 86400000, enabled: true }));

module.exports = demo;
