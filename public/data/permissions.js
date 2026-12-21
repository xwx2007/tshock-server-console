/* TShock 权限节点完整清单：由服务器 GroupList 实际节点生成，含插件节点。 */
window.TSHOCK_PERMISSIONS = [
  {
    "group": "超级管理员",
    "nodes": [
      {
        "node": "*",
        "desc": "全部权限（超级管理员）"
      }
    ]
  },
  {
    "group": "插件（经济/家点/圈地/TPA/分队）",
    "nodes": [
      {
        "node": "autoteam.toggle",
        "desc": "开关自动分队"
      },
      {
        "node": "economics.bank.pay",
        "desc": "经济：转账"
      },
      {
        "node": "economics.bank.query",
        "desc": "经济：查余额"
      },
      {
        "node": "economics.deal.use",
        "desc": "经济：玩家交易"
      },
      {
        "node": "economics.regain",
        "desc": "经济：物品回收"
      },
      {
        "node": "essentials.find",
        "desc": "查找玩家"
      },
      {
        "node": "essentials.home.delete",
        "desc": "删除家点"
      },
      {
        "node": "essentials.home.tp",
        "desc": "传送回家点"
      },
      {
        "node": "essentials.tp.back",
        "desc": "返回上个位置"
      },
      {
        "node": "essentials.tpallow",
        "desc": "允许他人传送到自己"
      },
      {
        "node": "house.use",
        "desc": "私人领域圈地"
      },
      {
        "node": "tprequest.gettpr",
        "desc": "查看传送请求"
      },
      {
        "node": "tprequest.tpat",
        "desc": "接受传送请求"
      },
      {
        "node": "tprequest.tpauto",
        "desc": "自动接受传送请求"
      }
    ]
  },
  {
    "group": "账号",
    "nodes": [
      {
        "node": "tshock.account.changepassword",
        "desc": "修改自己密码"
      },
      {
        "node": "tshock.account.login",
        "desc": "登录账号"
      },
      {
        "node": "tshock.account.logout",
        "desc": "退出登录"
      },
      {
        "node": "tshock.account.register",
        "desc": "注册账号"
      },
      {
        "node": "tshock.accountinfo.check",
        "desc": "查看账号信息"
      },
      {
        "node": "tshock.accountinfo.details",
        "desc": "查看账号详情"
      }
    ]
  },
  {
    "group": "管理员",
    "nodes": [
      {
        "node": "tshock.admin.antibuild",
        "desc": "禁止建造管理"
      },
      {
        "node": "tshock.admin.ban",
        "desc": "封禁玩家"
      },
      {
        "node": "tshock.admin.broadcast",
        "desc": "全服广播"
      },
      {
        "node": "tshock.admin.group",
        "desc": "管理用户组"
      },
      {
        "node": "tshock.admin.itemban",
        "desc": "禁用物品管理"
      },
      {
        "node": "tshock.admin.kick",
        "desc": "踢出玩家"
      },
      {
        "node": "tshock.admin.mute",
        "desc": "禁言玩家"
      },
      {
        "node": "tshock.admin.noban",
        "desc": "免于被封禁"
      },
      {
        "node": "tshock.admin.nokick",
        "desc": "免于被踢出"
      },
      {
        "node": "tshock.admin.projectileban",
        "desc": "禁用弹幕管理"
      },
      {
        "node": "tshock.admin.region",
        "desc": "区域保护管理"
      },
      {
        "node": "tshock.admin.savessi",
        "desc": "保存 SSC 背包"
      },
      {
        "node": "tshock.admin.seeplayerids",
        "desc": "查看玩家 ID"
      },
      {
        "node": "tshock.admin.tempgroup",
        "desc": "临时用户组"
      },
      {
        "node": "tshock.admin.tileban",
        "desc": "禁用方块管理"
      },
      {
        "node": "tshock.admin.userinfo",
        "desc": "查看用户信息"
      },
      {
        "node": "tshock.admin.viewlogs",
        "desc": "查看日志"
      },
      {
        "node": "tshock.admin.warp",
        "desc": "管理传送点"
      }
    ]
  },
  {
    "group": "聊天与杂项",
    "nodes": [
      {
        "node": "tshock.annoy",
        "desc": "整蛊玩家"
      },
      {
        "node": "tshock.buff.others",
        "desc": "给他人加增益"
      },
      {
        "node": "tshock.buff.self",
        "desc": "给自己加增益"
      },
      {
        "node": "tshock.canchat",
        "desc": "可以聊天"
      },
      {
        "node": "tshock.clear",
        "desc": "清理地面物品"
      },
      {
        "node": "tshock.godmode",
        "desc": "无敌模式"
      },
      {
        "node": "tshock.godmode.other",
        "desc": "给他人无敌"
      },
      {
        "node": "tshock.heal",
        "desc": "治疗"
      },
      {
        "node": "tshock.info",
        "desc": "查看服务器信息"
      },
      {
        "node": "tshock.kill",
        "desc": "击杀玩家"
      },
      {
        "node": "tshock.partychat",
        "desc": "队伍聊天"
      },
      {
        "node": "tshock.projectiles.usebanned",
        "desc": "使用被禁弹幕"
      },
      {
        "node": "tshock.reservedslot",
        "desc": "保留席位"
      },
      {
        "node": "tshock.sendemoji",
        "desc": "发送表情"
      },
      {
        "node": "tshock.slap",
        "desc": "拍打玩家"
      },
      {
        "node": "tshock.su",
        "desc": "切换超级管理员"
      },
      {
        "node": "tshock.superadmin.*",
        "desc": "超级管理员全部权限"
      },
      {
        "node": "tshock.synclocalarea",
        "desc": "同步周围区域"
      },
      {
        "node": "tshock.thirdperson",
        "desc": "第三人称视角"
      },
      {
        "node": "tshock.tiles.usebanned",
        "desc": "使用被禁方块"
      },
      {
        "node": "tshock.warp",
        "desc": "使用传送点"
      },
      {
        "node": "tshock.whisper",
        "desc": "私聊"
      }
    ]
  },
  {
    "group": "服务器配置",
    "nodes": [
      {
        "node": "tshock.cfg.*",
        "desc": "服务器配置全部"
      },
      {
        "node": "tshock.cfg.createdumps",
        "desc": "生成转储文件"
      },
      {
        "node": "tshock.cfg.maintenance",
        "desc": "维护/关服重启"
      },
      {
        "node": "tshock.cfg.whitelist",
        "desc": "白名单管理"
      }
    ]
  },
  {
    "group": "反作弊豁免（谨慎授予）",
    "nodes": [
      {
        "node": "tshock.ignore.damage",
        "desc": "免伤害检测"
      },
      {
        "node": "tshock.ignore.dropbanneditem",
        "desc": "免禁物品掉落检测"
      },
      {
        "node": "tshock.ignore.hp",
        "desc": "免生命异常检测"
      },
      {
        "node": "tshock.ignore.itemstack",
        "desc": "免物品堆叠检测"
      },
      {
        "node": "tshock.ignore.liquid",
        "desc": "免液体检测"
      },
      {
        "node": "tshock.ignore.mp",
        "desc": "免魔力异常检测"
      },
      {
        "node": "tshock.ignore.paint",
        "desc": "免涂漆检测"
      },
      {
        "node": "tshock.ignore.placetile",
        "desc": "免放置检测"
      },
      {
        "node": "tshock.ignore.projectile",
        "desc": "免弹幕检测"
      },
      {
        "node": "tshock.ignore.removetile",
        "desc": "免挖掘检测"
      },
      {
        "node": "tshock.ignore.sendtilesquare",
        "desc": "免区域同步检测"
      }
    ]
  },
  {
    "group": "物品",
    "nodes": [
      {
        "node": "tshock.item.give",
        "desc": "给予物品"
      },
      {
        "node": "tshock.item.spawn",
        "desc": "生成物品"
      },
      {
        "node": "tshock.item.usebanned",
        "desc": "使用被禁物品"
      }
    ]
  },
  {
    "group": "旅途模式",
    "nodes": [
      {
        "node": "tshock.journey.biomespreadfreeze",
        "desc": "旅途：冻结生态蔓延"
      },
      {
        "node": "tshock.journey.godmode",
        "desc": "旅途：无敌"
      },
      {
        "node": "tshock.journey.placementrange",
        "desc": "旅途：放置范围"
      },
      {
        "node": "tshock.journey.rain.freeze",
        "desc": "旅途：冻结雨"
      },
      {
        "node": "tshock.journey.rain.strength",
        "desc": "旅途：雨强度"
      },
      {
        "node": "tshock.journey.research",
        "desc": "旅途：研究复制"
      },
      {
        "node": "tshock.journey.setdifficulty",
        "desc": "旅途：设难度"
      },
      {
        "node": "tshock.journey.setspawnrate",
        "desc": "旅途：设刷怪率"
      },
      {
        "node": "tshock.journey.time.freeze",
        "desc": "旅途：冻结时间"
      },
      {
        "node": "tshock.journey.time.set",
        "desc": "旅途：设时间"
      },
      {
        "node": "tshock.journey.time.setspeed",
        "desc": "旅途：时间速度"
      },
      {
        "node": "tshock.journey.wind.freeze",
        "desc": "旅途：冻结风"
      },
      {
        "node": "tshock.journey.wind.strength",
        "desc": "旅途：风强度"
      }
    ]
  },
  {
    "group": "NPC",
    "nodes": [
      {
        "node": "tshock.npc.butcher",
        "desc": "屠杀 NPC"
      },
      {
        "node": "tshock.npc.clearanglerquests",
        "desc": "清除渔夫任务"
      },
      {
        "node": "tshock.npc.hurttown",
        "desc": "伤害城镇 NPC"
      },
      {
        "node": "tshock.npc.invade",
        "desc": "触发入侵"
      },
      {
        "node": "tshock.npc.maxspawns",
        "desc": "设最大刷怪"
      },
      {
        "node": "tshock.npc.rename",
        "desc": "NPC 改名"
      },
      {
        "node": "tshock.npc.spawnboss",
        "desc": "生成 Boss"
      },
      {
        "node": "tshock.npc.spawnmob",
        "desc": "生成怪物"
      },
      {
        "node": "tshock.npc.spawnpets",
        "desc": "生成宠物"
      },
      {
        "node": "tshock.npc.spawnrate",
        "desc": "设刷怪率"
      },
      {
        "node": "tshock.npc.startdd2",
        "desc": "开启撒旦军队"
      },
      {
        "node": "tshock.npc.startinvasion",
        "desc": "开启入侵"
      },
      {
        "node": "tshock.npc.summonboss",
        "desc": "召唤 Boss"
      }
    ]
  },
  {
    "group": "REST 接口",
    "nodes": [
      {
        "node": "tshock.rest.*",
        "desc": "REST 接口全部"
      }
    ]
  },
  {
    "group": "SSC 服务器角色",
    "nodes": [
      {
        "node": "tshock.ssc.upload",
        "desc": "上传 SSC 人物"
      },
      {
        "node": "tshock.ssc.upload.others",
        "desc": "上传他人 SSC 人物"
      }
    ]
  },
  {
    "group": "传送",
    "nodes": [
      {
        "node": "tshock.tp.allothers",
        "desc": "传送所有人"
      },
      {
        "node": "tshock.tp.block",
        "desc": "传送到方块"
      },
      {
        "node": "tshock.tp.demonconch",
        "desc": "恶魔海螺传送"
      },
      {
        "node": "tshock.tp.getpos",
        "desc": "查看坐标"
      },
      {
        "node": "tshock.tp.home",
        "desc": "传送回家"
      },
      {
        "node": "tshock.tp.magicconch",
        "desc": "魔法海螺传送"
      },
      {
        "node": "tshock.tp.npc",
        "desc": "传送到 NPC"
      },
      {
        "node": "tshock.tp.others",
        "desc": "传送他人"
      },
      {
        "node": "tshock.tp.override",
        "desc": "强制传送"
      },
      {
        "node": "tshock.tp.pos",
        "desc": "传送到坐标"
      },
      {
        "node": "tshock.tp.pylon",
        "desc": "晶塔传送"
      },
      {
        "node": "tshock.tp.rod",
        "desc": "混沌传送杖"
      },
      {
        "node": "tshock.tp.self",
        "desc": "传送自己"
      },
      {
        "node": "tshock.tp.silent",
        "desc": "静默传送"
      },
      {
        "node": "tshock.tp.spawn",
        "desc": "传送到出生点"
      },
      {
        "node": "tshock.tp.tppotion",
        "desc": "传送药水"
      },
      {
        "node": "tshock.tp.wormhole",
        "desc": "虫洞药水传送"
      }
    ]
  },
  {
    "group": "世界",
    "nodes": [
      {
        "node": "tshock.world.*",
        "desc": "世界管理全部"
      },
      {
        "node": "tshock.world.editspawn",
        "desc": "编辑出生点保护"
      },
      {
        "node": "tshock.world.modify",
        "desc": "修改世界（挖/放）"
      },
      {
        "node": "tshock.world.movenpc",
        "desc": "移动 NPC"
      },
      {
        "node": "tshock.world.paint",
        "desc": "涂漆"
      },
      {
        "node": "tshock.world.time.*",
        "desc": "世界时间全部"
      },
      {
        "node": "tshock.world.time.set",
        "desc": "设置世界时间"
      },
      {
        "node": "tshock.world.worldupgrades",
        "desc": "世界升级（生命果等）"
      }
    ]
  }
];
