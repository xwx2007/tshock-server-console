#!/usr/bin/env node
/* SSH 密码登录助手：ssh 需要密码时调用本脚本，它解密面板存的 SSH 密码并输出。
 * 密码 AES-256-GCM 加密存 data/keys/<机器id>.pw.enc，主密钥 data/keys/.panel-secret（均 600）。
 * 只从环境变量拿机器 id 和 keys 目录，不接受命令行参数，避免密码出现在进程列表里。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
try {
  const id = String(process.env.PANEL_SSH_MACHINE_ID || '').replace(/[^A-Za-z0-9_-]/g, '');
  const dir = String(process.env.PANEL_SSH_KEYS_DIR || path.join(__dirname, '..', 'data', 'keys'));
  if (!id) process.exit(1);
  const secret = Buffer.from(fs.readFileSync(path.join(dir, '.panel-secret'), 'utf8').trim(), 'base64');
  const payload = JSON.parse(fs.readFileSync(path.join(dir, id + '.pw.enc'), 'utf8'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', secret, Buffer.from(payload.iv, 'base64'));
  decipher.setAAD(Buffer.from(id));
  decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
  const password = Buffer.concat([decipher.update(Buffer.from(payload.data, 'base64')), decipher.final()]).toString('utf8');
  process.stdout.write(password + '\n');
} catch {
  process.exit(1);
}
