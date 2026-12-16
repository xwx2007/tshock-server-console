/*
 * TShock 常用权限节点（参考表）
 * 作用：权限组编辑页的“权限面板”，点一下就把节点加进输入框。
 * 节点名以 TShock 5.x 为准，个别插件可能自定义节点。
 */
window.TSHOCK_PERMISSIONS = [
  {
    group: "管理员基础",
    nodes: [
      { node: "tshock.admin", desc: "管理员总开关（多数管理命令的父节点）" },
      { node: "tshock.admin.kick", desc: "踢人" },
      { node: "tshock.admin.ban", desc: "封禁 / 解封 / 查看封禁列表" },
      { node: "tshock.admin.mute", desc: "禁言 / 解除禁言" },
      { node: "tshock.admin.muteall", desc: "全服禁言" },
      { node: "tshock.admin.kill", desc: "杀死玩家" },
      { node: "tshock.admin.heal", desc: "治疗玩家" },
      { node: "tshock.admin.god", desc: "对自己开启无敌" },
      { node: "tshock.admin.god.others", desc: "对他人开启无敌" },
      { node: "tshock.admin.hp", desc: "修改玩家血量" },
      { node: "tshock.admin.buff", desc: "给玩家加 buff" },
      { node: "tshock.admin.item", desc: "查看他人背包物品信息" },
      { node: "tshock.admin.user", desc: "账号增删改" },
      { node: "tshock.admin.group", desc: "用户组增删改" },
      { node: "tshock.admin.tempgroup", desc: "临时提权" },
      { node: "tshock.admin.region", desc: "区域（领地）管理" },
      { node: "tshock.admin.warp", desc: "传送点管理" },
      { node: "tshock.admin.whitelist", desc: "白名单管理" }
    ]
  },
  {
    group: "世界操作",
    nodes: [
      { node: "tshock.world.save", desc: "保存世界" },
      { node: "tshock.world.settle", desc: "液体沉降" },
      { node: "tshock.world.time", desc: "修改世界时间" },
      { node: "tshock.world.butcher", desc: "清理 NPC" },
      { node: "tshock.world.meteor", desc: "召唤陨石" },
      { node: "tshock.world.bloodmoon", desc: "切换血月" },
      { node: "tshock.world.eclipse", desc: "触发日食" },
      { node: "tshock.world.invasion", desc: "触发入侵事件" },
      { node: "tshock.world.maxspawns", desc: "设置最大刷怪数" },
      { node: "tshock.world.spawnrate", desc: "设置刷怪速率" }
    ]
  },
  {
    group: "物品与建造",
    nodes: [
      { node: "tshock.item", desc: "生成物品（/item）" },
      { node: "tshock.give", desc: "直接给玩家物品（/give）" },
      { node: "tshock.clear", desc: "清理掉落物" },
      { node: "tshock.itemban", desc: "物品禁用管理" },
      { node: "tshock.projban", desc: "射弹禁用管理" },
      { node: "tshock.tileban", desc: "方块禁用管理" },
      { node: "tshock.antibuild", desc: "禁止建筑开关" },
      { node: "tshock.protectspawn", desc: "出生点保护开关" }
    ]
  },
  {
    group: "传送",
    nodes: [
      { node: "tshock.tp", desc: "传送到他人" },
      { node: "tshock.tp.others", desc: "把他人传送过来" },
      { node: "tshock.spawn", desc: "回出生点" },
      { node: "tshock.home", desc: "设置 / 使用自己的家" },
      { node: "tshock.warp", desc: "使用传送点" },
      { node: "tshock.pos", desc: "查看坐标" }
    ]
  },
  {
    group: "服务器与聊天",
    nodes: [
      { node: "tshock.cfg", desc: "服务器配置级操作（reload / off / 关服）" },
      { node: "tshock.broadcast", desc: "全服广播" },
      { node: "tshock.info", desc: "查看服务器信息" },
      { node: "tshock.playing", desc: "查看在线玩家" },
      { node: "tshock.log", desc: "游戏内查看日志" },
      { node: "tshock.pvp", desc: "切换 PVP" },
      { node: "tshock.su", desc: "临时超级管理员（极高危）" },
      { node: "tshock.sudo", desc: "以他人身份执行命令（高危）" }
    ]
  },
  {
    group: "反作弊豁免（谨慎授予）",
    nodes: [
      { node: "tshock.ignore.ssc", desc: "绕过 SSC 校验" },
      { node: "tshock.ignore.damage", desc: "绕过伤害校验" },
      { node: "tshock.ignore.projectile", desc: "绕过射弹校验" },
      { node: "tshock.ignore.itemstack", desc: "绕过物品堆叠校验" },
      { node: "tshock.ignore.banneditem", desc: "可持有被禁物品" },
      { node: "tshock.ignore.place", desc: "绕过放置校验" },
      { node: "tshock.ignore.getitem", desc: "绕过拾取校验" },
      { node: "tshock.ignore.noclip", desc: "允许穿墙（noclip）" },
      { node: "tshock.ignore.hp", desc: "绕过血量校验" },
      { node: "tshock.ignore.mana", desc: "绕过法力校验" },
      { node: "tshock.ignore.buff", desc: "绕过 buff 校验" },
      { node: "tshock.ignore.liquid", desc: "绕过液体校验" }
    ]
  },
  {
    group: "SSC 服务器角色",
    nodes: [
      { node: "tshock.ssc.override", desc: "用服务器存档覆盖玩家角色" },
      { node: "tshock.ssc.save", desc: "保存全部 SSC 数据" },
      { node: "tshock.ssc.upload", desc: "上传玩家角色数据" }
    ]
  },
  {
    group: "REST 接口",
    nodes: [
      { node: "tshock.rest.users.view", desc: "REST：查看账号" },
      { node: "tshock.rest.users.manage", desc: "REST：管理账号" },
      { node: "tshock.rest.bans.view", desc: "REST：查看封禁" },
      { node: "tshock.rest.bans.manage", desc: "REST：管理封禁" },
      { node: "tshock.rest.groups.view", desc: "REST：查看用户组" },
      { node: "tshock.rest.groups.manage", desc: "REST：管理用户组" },
      { node: "tshock.rest.kick", desc: "REST：踢人" },
      { node: "tshock.rest.mute", desc: "REST：禁言" },
      { node: "tshock.rest.kill", desc: "REST：杀玩家" },
      { node: "tshock.rest.cfg", desc: "REST：保存世界 / 配置类" },
      { node: "tshock.rest.causeevents", desc: "REST：触发世界事件" }
    ]
  },
  {
    group: "账号（普通玩家）",
    nodes: [
      { node: "tshock.account.changepassword", desc: "修改自己的密码" },
      { node: "tshock.account.info", desc: "查看账号信息" }
    ]
  }
];
