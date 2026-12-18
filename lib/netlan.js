'use strict';

/**
 * 局域网地址探测 —— 给「联机」用。
 *
 * 为什么要这么麻烦：一台装了虚拟机 / Clash / Tailscale / 各种 VPN 的电脑，
 * os.networkInterfaces() 会吐出七八个 IPv4，其中一半是别人根本连不上的虚拟网卡
 * （VMware VMnet8、WSL、TAP 之类）。直接取第一个经常取到 192.168.80.1 这种
 * 只有虚拟机认识的地址，朋友填进去就是「连接超时」。
 * 所以这里给每张网卡打分，把「真实 WiFi / 有线网卡上的内网地址」排到最前面。
 */

const os = require('os');
const net = require('net');
const { execFileSync } = require('child_process');

const VIRTUAL_HINTS = [
  'vmware', 'virtualbox', 'vbox', 'hyper-v', 'vethernet', 'wsl', 'docker',
  'tailscale', 'zerotier', 'radmin', 'openvpn', 'wireguard', 'wintun', 'tap', 'tun',
  'clash', 'mihomo', 'npcap', 'loopback', 'meta', 'sangfor', 'easyconnect', 'virtual'
];

const VPN_HINTS = ['tailscale', 'zerotier', 'radmin', 'openvpn', 'wireguard', 'wintun', 'clash', 'mihomo', 'easyconnect', 'sangfor'];

function isVirtual(name) {
  const n = String(name || '').toLowerCase();
  return VIRTUAL_HINTS.some((h) => n.includes(h));
}

function isVpn(name) {
  const n = String(name || '').toLowerCase();
  return VPN_HINTS.some((h) => n.includes(h));
}

function isPrivate(ip) {
  return /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}

/** 网卡排序权重：真实内网网卡 > 真实公网 > 虚拟内网 > 虚拟其它 */
function score(x) {
  let s = 0;
  if (!x.virtual) s += 8;
  if (x.private) s += 4;
  if (/^192\.168\./.test(x.ip)) s += 2;
  if (/^10\./.test(x.ip)) s += 1;
  if (x.vpn) s -= 3;
  return s;
}

/** 给每张网卡一句人话标签，界面上直接显示，省得用户猜 */
function tagOf(x) {
  if (x.vpn) return 'VPN / 虚拟组网 · 朋友一般不填这个';
  if (x.virtual) return '虚拟网卡（虚拟机/容器）· 别用';
  if (!x.private) return '公网地址 · 除非做过端口映射，不然连不进来';
  return '可用 · 同一个 WiFi 或同一个路由器下填这个';
}

function collect({ gamePort = 7777, panelPort = 8791, publicHost = '' } = {}) {
  const ifaces = os.networkInterfaces();
  const list = [];
  for (const name of Object.keys(ifaces)) {
    for (const a of ifaces[name] || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal) continue;
      if (/^169\.254\./.test(a.address)) continue; // 没拿到 DHCP 时的链路本地地址，别人连不上
      if (a.address === '0.0.0.0') continue;
      const virtual = isVirtual(name);
      const vpn = isVpn(name);
      const privateIp = isPrivate(a.address);
      list.push({
        name,
        ip: a.address,
        mac: a.mac && a.mac !== '00:00:00:00:00:00' ? a.mac : '',
        virtual,
        vpn,
        private: privateIp,
        tag: tagOf({ virtual, vpn, private: privateIp })
      });
    }
  }
  list.sort((a, b) => score(b) - score(a));

  const best = list.find((x) => !x.virtual && x.private) || list[0] || null;
  return {
    gamePort,
    panelPort,
    best,
    list,
    gameAddress: publicHost ? `${publicHost}:${gamePort}` : (best ? `${best.ip}:${gamePort}` : `127.0.0.1:${gamePort}`),
    panelAddress: best ? `http://${best.ip}:${panelPort}` : '',
    count: list.length
  };
}

/**
 * 端口有没有在监听 —— 只看 netstat 的 LISTENING 记录，绝不真的去 connect。
 *
 * 踩过的坑：之前这里是「连一下看通不通」，结果每次打开总览都往 7777 丢一个
 * 连上就断的连接。泰拉瑞亚服务端会把它 accept 下来、卡在半关闭状态，
 * 主循环随即不再处理新连接——症状是进程活着、面板 REST 正常，但游戏进不去。
 * 所以这里改成纯只读查询。
 */
function portOpen(port) {
  const p = Number(port);
  if (!p) return Promise.resolve(false);
  try {
    let out = '';
    if (process.platform === 'win32') {
      out = execFileSync('netstat', ['-ano', '-p', 'TCP'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 4000,
        maxBuffer: 8 * 1024 * 1024
      });
    } else {
      out = execFileSync('ss', ['-ltn'], { encoding: 'utf8', timeout: 4000 });
    }
    const re = new RegExp(':' + p + '\\s+\\S+\\s+LISTENING|:' + p + '\\s', 'i');
    const hit = out
      .split(/\r?\n/)
      .some((line) => (process.platform === 'win32' ? /LISTENING/i.test(line) : true) && re.test(line));
    return Promise.resolve(hit);
  } catch {
    return Promise.resolve(false);
  }
}

module.exports = { collect, portOpen, isPrivate, isVirtual };
