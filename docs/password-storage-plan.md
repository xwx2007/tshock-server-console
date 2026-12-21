# 面板密码存储迁移方案（未实施，待单独排期）

现状：面板密码以明文存于 config.json 的 panelPassword（文件权限 600），
登录比对走 SHA-256 后 timingSafeEqual。AI 配置读取已递归打码，但文件本身
一旦泄露（备份、误传、目录权限失守）密码即暴露，且与服务器 token / AI Key
同文件。

目标：config.json 只存密码哈希，不存明文；旧配置平滑迁移，不锁死老用户。

## 方案

1. 存储格式：`panelPasswordHash: { algo: "scrypt", N: 16384, r: 8, p: 1,
   salt: "<base64 16B>", hash: "<base64 32B>" }`，用 Node 内置 crypto.scrypt，
   不引新依赖。校验用 timingSafeEqual。
2. 迁移时机：启动 loadConfig 时若只有明文 panelPassword 且非占位值，
   立即算哈希写回并删明文（走原子写 + last-good，迁移前自动留档）；
   panelPasswordSet 语义不变。CLI --password 与首启随机临时密码同样只存哈希，
   临时密码只在交互终端打印一次（现状已如此）。
3. 改密接口：验当前密码改为验哈希；新密码只写哈希。改密后吊销其他会话
   的现有逻辑不变。
4. 连带项（同批或分批）：tshock token、AI apiKey、服务器密码仍在 config
   明文——哈希救不了需要原文的凭据。长期方案是 AES-256-GCM 加密 +
   密钥放 config 外（环境变量或 600 密钥文件，Windows 走 DPAPI），
   需单独设计密钥丢失恢复流程，不与本次哈希迁移混做。
5. 验证：老配置升级后旧密码能登录、config 里无明文、改密/弱密码拒收/
   首启强制设密/参观模式回归全过（smoke 增加断言）；回滚靠 last-good
   与迁移前留档，但回滚后明文会回来，需提醒用户改密。
6. 风险：迁移写回失败不能锁死——哈希写成功并复读校验后才删明文；
   任一步失败保留原明文并在日志告警，下次启动重试。

未实施原因：涉及登录命脉与全部老用户配置，按 P0 范围先留方案，
单独排期并真机验证后再上。
