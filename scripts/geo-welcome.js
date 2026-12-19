// 运维示例脚本（非面板必需）：按自己服务器的端口/令牌路径/文案改后再用。
// 按 IP 国家给新进玩家发对应语言欢迎/规则（TShock 本身语言是全局的，无法逐人切换核心提示）
const fs=require('fs');
const token=fs.readFileSync('/root/rest-token.txt','utf8').trim();
const seen=new Set(); let first=true;
const MSG={
 CN:'欢迎来到 开荒服！/help 看指令，/house 圈地，禁止作弊和破坏他人建筑。',
 TW:'歡迎來到 開荒服！/help 看指令，/house 圈地，禁止作弊和破壞他人建築。',
 HK:'歡迎來到 開荒服！/help 看指令，/house 圈地，禁止作弊和破壞他人建築。',
 KR:'서버에 오신 것을 환영합니다! /help 명령어, /house 토지 보호. 치트/파괴 금지.',
 RU:'Добро пожаловать на 本服务器! /help — команды, /house — защита участка. Читы и гриферство запрещены.',
 ES:'¡Bienvenido a 本服务器! /help comandos, /house proteger terreno. Sin trampas ni griefing.',
 DE:'Willkommen auf 本服务器! /help Befehle, /house Grundstücksschutz. Cheats/Griefing verboten.',
 FR:'Bienvenue sur ! /help commandes, /house protection. Triche et grief interdits.',
 EN:'Welcome to 本服务器! /help for commands, /house to protect land. No cheating or griefing.'
};
const langOf=c=>MSG[c]?c:'EN';
async function api(path,params={}){
 const u=new URL('http://127.0.0.1:7879'+path);
 u.searchParams.set('token',token);
 for(const[k,v]of Object.entries(params))u.searchParams.set(k,v);
 const r=await fetch(u,{signal:AbortSignal.timeout(5000)}); return r.json().catch(()=>({}));
}
async function tick(){
 try{
  const d=await api('/v2/players/list');
  const players=(d.players||[]).map(p=>p.nickname);
  for(const name of players){
   if(seen.has(name))continue;
   seen.add(name);
   if(first)continue; // 启动时已在线的不打扰
   const info=await api('/v3/players/read',{player:name});
   let cc='EN';
   if(info.ip && !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(info.ip)){
     try{const g=await (await fetch('http://ip-api.com/json/'+info.ip+'?fields=countryCode',{signal:AbortSignal.timeout(5000)})).json(); cc=g.countryCode||'EN';}catch{}
   } else cc='CN';
   const msg=MSG[langOf(cc)];
   await api('/v3/server/rawcmd',{cmd:`/whisper ${name} ${msg}`});
   console.log(new Date().toISOString(),name,info.ip||'',cc);
  }
  for(const n of [...seen]) if(!players.includes(n)) seen.delete(n);
  first=false;
 }catch(e){console.error(e.message)}
}
setInterval(tick,10000); tick();
