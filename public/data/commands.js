/*
 * TShock 命令手册数据集（前端使用）
 * risk: 0 普通 / 1 危险（需二次确认） / 2 极高危（关闭服务器、删档类）
 * 说明：命令与权限节点以 TShock 5.x 为准，实际以服务器内 /help 输出为最终依据。
 */
window.TSHOCK_COMMANDS = [
  // ---------- 世界 ----------
  { cmd: "/save", cat: "世界", desc: "立即保存当前世界到磁盘", usage: "/save", perm: "tshock.world.save", risk: 0 },
  { cmd: "/settle", cat: "世界", desc: "让全图液体（水/岩浆/蜂蜜）立刻沉降稳定", usage: "/settle", perm: "tshock.world.settle", risk: 0 },
  { cmd: "/time", cat: "世界", desc: "查看或设置世界时间", usage: "/time [day|noon|night|midnight|HH:MM]", perm: "tshock.world.time", risk: 0 },
  { cmd: "/butcher", cat: "世界", desc: "清除全图 NPC/怪物（可选是否连友好 NPC 一起）", usage: "/butcher", perm: "tshock.world.butcher", risk: 0 },
  { cmd: "/meteor", cat: "世界", desc: "在世界上砸下一颗陨石", usage: "/meteor", perm: "tshock.world.meteor", risk: 1 },
  { cmd: "/bloodmoon", cat: "世界", desc: "切换血月状态（白天也能触发）", usage: "/bloodmoon [true|false]", perm: "tshock.world.bloodmoon", risk: 0 },
  { cmd: "/eclipse", cat: "世界", desc: "立即触发日食", usage: "/eclipse", perm: "tshock.world.eclipse", risk: 0 },
  { cmd: "/rain", cat: "世界", desc: "切换下雨 / 沙尘暴（1.4 世界天气）", usage: "/rain [start|stop]", perm: "tshock.world.rain", risk: 0 },
  { cmd: "/invasion", cat: "世界", desc: "手动触发入侵事件（哥布林 / 雪人 / 海盗 / 火星人）", usage: "/invasion [goblin|snowman|pirate|martian]", perm: "tshock.world.invasion", risk: 0 },
  { cmd: "/maxspawns", cat: "世界", desc: "设置全服最大刷怪数", usage: "/maxspawns <数量>", perm: "tshock.world.maxspawns", risk: 0 },
  { cmd: "/spawnrate", cat: "世界", desc: "设置刷怪速率倍数", usage: "/spawnrate <倍率>", perm: "tshock.world.spawnrate", risk: 0 },
  { cmd: "/hardmode", cat: "世界", desc: "切换困难模式（1.4 世界难度）", usage: "/hardmode [true|false]", perm: "tshock.world.hardmode", risk: 1 },

  // ---------- 服务器 ----------
  { cmd: "/serverinfo", cat: "服务器", desc: "查看服务器端口、玩家数、世界名等", usage: "/serverinfo", perm: "tshock.info", risk: 0 },
  { cmd: "/version", cat: "服务器", desc: "查看 TShock 与 Terraria 版本", usage: "/version", perm: "tshock.info", risk: 0 },
  { cmd: "/rest", cat: "服务器", desc: "查看 REST API 状态", usage: "/rest", perm: "tshock.info", risk: 0 },
  { cmd: "/reload", cat: "服务器", desc: "重载 config.json 与插件配置（部分项需重启生效）", usage: "/reload", perm: "tshock.cfg", risk: 0 },
  { cmd: "/off", cat: "服务器", desc: "保存世界并关闭服务器", usage: "/off", perm: "tshock.cfg", risk: 2 },
  { cmd: "/off-nosave", cat: "服务器", desc: "不保存直接关闭服务器", usage: "/off-nosave", perm: "tshock.cfg", risk: 2 },
  { cmd: "/serverpassword", cat: "服务器", desc: "修改进服密码", usage: "/serverpassword <新密码>", perm: "tshock.cfg", risk: 1 },
  { cmd: "/checkupdates", cat: "服务器", desc: "检查 TShock 是否有新版本", usage: "/checkupdates", perm: "tshock.cfg", risk: 0 },
  { cmd: "/displaylogs", cat: "服务器", desc: "在游戏内查看最近日志", usage: "/displaylogs", perm: "tshock.log", risk: 0 },
  { cmd: "/motd", cat: "服务器", desc: "查看当前进服欢迎语", usage: "/motd", perm: "tshock.info", risk: 0 },
  { cmd: "/rules", cat: "服务器", desc: "查看服务器规则文本", usage: "/rules", perm: "tshock.info", risk: 0 },

  // ---------- 玩家 ----------
  { cmd: "/playing", cat: "玩家", desc: "列出当前在线玩家", usage: "/playing", perm: "tshock.playing", risk: 0 },
  { cmd: "/kick", cat: "玩家", desc: "把玩家踢下线", usage: "/kick <玩家> [原因]", perm: "tshock.admin.kick", risk: 1 },
  { cmd: "/ban", cat: "玩家", desc: "封禁玩家（名称 / 账号 / IP）", usage: "/ban <玩家> [原因]", perm: "tshock.admin.ban", risk: 1 },
  { cmd: "/mute", cat: "玩家", desc: "禁言玩家", usage: "/mute <玩家>", perm: "tshock.admin.mute", risk: 0 },
  { cmd: "/unmute", cat: "玩家", desc: "解除禁言", usage: "/unmute <玩家>", perm: "tshock.admin.mute", risk: 0 },
  { cmd: "/kill", cat: "玩家", desc: "杀死玩家", usage: "/kill <玩家>", perm: "tshock.admin.kill", risk: 1 },
  { cmd: "/heal", cat: "玩家", desc: "治疗玩家（回满血量）", usage: "/heal <玩家>", perm: "tshock.admin.heal", risk: 0 },
  { cmd: "/godmode", cat: "玩家", desc: "切换自己/指定玩家的无敌模式", usage: "/godmode [玩家]", perm: "tshock.admin.god", risk: 1 },
  { cmd: "/buff", cat: "玩家", desc: "给玩家加 buff", usage: "/buff <buffID|名称> <时长秒> [玩家]", perm: "tshock.admin.buff", risk: 0 },
  { cmd: "/hp", cat: "玩家", desc: "设置玩家当前生命值", usage: "/hp <数值> [玩家]", perm: "tshock.admin.hp", risk: 1 },
  { cmd: "/userinfo", cat: "玩家", desc: "查看玩家详细信息（别名 /ui）", usage: "/userinfo <玩家>", perm: "tshock.account.info", risk: 0 },
  { cmd: "/accountinfo", cat: "玩家", desc: "查看账号信息（别名 /ai）", usage: "/accountinfo <玩家>", perm: "tshock.account.info", risk: 0 },

  // ---------- 物品 ----------
  { cmd: "/give", cat: "物品", desc: "直接给玩家背包里塞物品（可指定前缀）", usage: "/give <物品名|ID> [数量] [玩家]", perm: "tshock.give", risk: 0 },
  { cmd: "/item", cat: "物品", desc: "在自己脚下生成物品（别名 /i）", usage: "/item <物品名|ID> [数量]", perm: "tshock.item", risk: 0 },
  { cmd: "/clear", cat: "物品", desc: "清理地面上散落的物品掉落", usage: "/clear", perm: "tshock.clear", risk: 0 },
  { cmd: "/itemban", cat: "物品", desc: "禁用/放行某物品（对指定用户组）", usage: "/itemban <allow|disallow> <物品ID> <用户组>", perm: "tshock.itemban", risk: 0 },
  { cmd: "/itemban list", cat: "物品", desc: "列出所有被禁用的物品", usage: "/itemban list [页码]", perm: "tshock.itemban", risk: 0 },
  { cmd: "/projban", cat: "物品", desc: "禁用/放行某射弹", usage: "/projban <allow|disallow> <射弹ID> <用户组>", perm: "tshock.projban", risk: 0 },
  { cmd: "/tileban", cat: "物品", desc: "禁用/放行某方块", usage: "/tileban <allow|disallow> <方块ID> <用户组>", perm: "tshock.tileban", risk: 0 },

  // ---------- 传送 ----------
  { cmd: "/tp", cat: "传送", desc: "传送到某个玩家身边", usage: "/tp <玩家>", perm: "tshock.tp", risk: 0 },
  { cmd: "/tphere", cat: "传送", desc: "把玩家传送到自己身边", usage: "/tphere <玩家>", perm: "tshock.tp.others", risk: 0 },
  { cmd: "/tppos", cat: "传送", desc: "传送到指定坐标", usage: "/tppos <x> <y> [玩家]", perm: "tshock.tp", risk: 0 },
  { cmd: "/spawn", cat: "传送", desc: "传送到世界出生点", usage: "/spawn", perm: "tshock.spawn", risk: 0 },
  { cmd: "/home", cat: "传送", desc: "回自己的家 / 设置家", usage: "/home [set|del]", perm: "tshock.home", risk: 0 },
  { cmd: "/warp", cat: "传送", desc: "传送点管理：add / del / list / send", usage: "/warp <add|del|list|send> [名称] [玩家]", perm: "tshock.warp", risk: 0 },
  { cmd: "/pos", cat: "传送", desc: "查看自己或他人的坐标", usage: "/pos [玩家]", perm: "tshock.pos", risk: 0 },

  // ---------- 账号 ----------
  { cmd: "/register", cat: "账号", desc: "注册账号（玩家在游戏内使用）", usage: "/register <密码>", perm: "-", risk: 0 },
  { cmd: "/login", cat: "账号", desc: "登录账号", usage: "/login <密码>", perm: "-", risk: 0 },
  { cmd: "/logout", cat: "账号", desc: "退出登录", usage: "/logout", perm: "-", risk: 0 },
  { cmd: "/account", cat: "账号", desc: "修改自己的账号密码", usage: "/account <新密码>", perm: "tshock.account.changepassword", risk: 0 },
  { cmd: "/user", cat: "账号", desc: "账号管理：add / del / group / password", usage: "/user <add|del|group|password> <用户名> [参数]", perm: "tshock.admin.user", risk: 1 },

  // ---------- 权限组 ----------
  { cmd: "/group", cat: "权限组", desc: "用户组管理：add / del / parent / addperm / delperm / listperm / color / prefix / suffix", usage: "/group <子命令> <组名> [参数]", perm: "tshock.admin.group", risk: 1 },
  { cmd: "/tempgroup", cat: "权限组", desc: "临时把人提升到某用户组一段时间", usage: "/tempgroup <玩家> <用户组> <时间>", perm: "tshock.admin.tempgroup", risk: 1 },
  { cmd: "/su", cat: "权限组", desc: "临时提权到 superadmin（需谨慎）", usage: "/su", perm: "tshock.su", risk: 2 },
  { cmd: "/sudo", cat: "权限组", desc: "以指定玩家身份执行一条命令", usage: "/sudo <玩家> <命令>", perm: "tshock.sudo", risk: 1 },

  // ---------- 封禁 ----------
  { cmd: "/banlist", cat: "封禁", desc: "查看封禁列表", usage: "/banlist [页码]", perm: "tshock.admin.ban", risk: 0 },
  { cmd: "/unban", cat: "封禁", desc: "解除封禁（按名称或 IP）", usage: "/unban <名称|IP>", perm: "tshock.admin.ban", risk: 1 },

  // ---------- 区域保护 ----------
  { cmd: "/region", cat: "区域保护", desc: "区域管理：define / delete / info / list / protect / share / set", usage: "/region <子命令> [参数]", perm: "tshock.admin.region", risk: 1 },
  { cmd: "/antibuild", cat: "区域保护", desc: "切换禁止建筑模式", usage: "/antibuild", perm: "tshock.antibuild", risk: 0 },
  { cmd: "/protectspawn", cat: "区域保护", desc: "切换出生点保护", usage: "/protectspawn", perm: "tshock.protectspawn", risk: 0 },
  { cmd: "/whitelist", cat: "区域保护", desc: "白名单管理：add / del / list", usage: "/whitelist <add|del|list> [IP]", perm: "tshock.admin.whitelist", risk: 1 },

  // ---------- SSC ----------
  { cmd: "/overridessc", cat: "SSC", desc: "临时用服务器存档覆盖某玩家的本地角色", usage: "/overridessc <玩家>", perm: "tshock.ssc.override", risk: 1 },
  { cmd: "/savessc", cat: "SSC", desc: "把服务器端角色数据全部写回存档", usage: "/savessc", perm: "tshock.ssc.save", risk: 1 },
  { cmd: "/uploadssc", cat: "SSC", desc: "把玩家当前角色数据上传存到服务器", usage: "/uploadssc [玩家]", perm: "tshock.ssc.upload", risk: 1 },

  // ---------- 聊天 ----------
  { cmd: "/broadcast", cat: "聊天", desc: "全服广播（别名 /bc、/say）", usage: "/broadcast <消息>", perm: "tshock.broadcast", risk: 0 },
  { cmd: "/whisper", cat: "聊天", desc: "私聊某个玩家", usage: "/whisper <玩家> <消息>", perm: "-", risk: 0 },
  { cmd: "/reply", cat: "聊天", desc: "回复上一条私聊", usage: "/reply <消息>", perm: "-", risk: 0 },
  { cmd: "/party", cat: "聊天", desc: "队伍频道聊天", usage: "/party <消息>", perm: "-", risk: 0 },

  // ---------- 其他 ----------
  { cmd: "/help", cat: "其他", desc: "查看命令帮助（以服务器实际输出为准）", usage: "/help [命令]", perm: "-", risk: 0 },
  { cmd: "/aliases", cat: "其他", desc: "查看命令别名列表", usage: "/aliases", perm: "tshock.info", risk: 0 },
  { cmd: "/id", cat: "其他", desc: "按名称查询物品 / NPC / 射弹 ID", usage: "/id <名称>", perm: "tshock.info", risk: 0 },
  { cmd: "/seed", cat: "其他", desc: "查看当前世界种子", usage: "/seed", perm: "tshock.info", risk: 0 },
  { cmd: "/pvp", cat: "其他", desc: "切换 PVP 状态", usage: "/pvp", perm: "tshock.pvp", risk: 0 },
  { cmd: "/muteall", cat: "其他", desc: "全服禁言 / 解除全服禁言", usage: "/muteall", perm: "tshock.admin.muteall", risk: 1 },
  { cmd: "/sm", cat: "其他", desc: "查看某玩家的简短信息", usage: "/sm <玩家>", perm: "tshock.info", risk: 0 }
];

window.TSHOCK_COMMAND_CATS = ["全部", "世界", "服务器", "玩家", "物品", "传送", "账号", "权限组", "封禁", "区域保护", "SSC", "聊天", "其他"];
