// 运维示例脚本（非面板必需）：按自己服务器的端口/令牌路径/文案改后再用。
// 在线同名防双开：监控两后端在线玩家，同名（大小写不敏感）第二个持续>6秒踢后到者
const fs=require('fs');
const token=fs.readFileSync('/root/rest-token.txt','utf8').trim();
const BACKENDS=[{name:'Terraria',port:7878},{name:'测试',port:7879}];
const GRACE_MS=6000, POLL_MS=4000, KICK_COOLDOWN_MS=30000;
let seen=new Map(); // key backend|lower -> {backend,port,name,firstSeen}
let dupSince=new Map(); // lower -> ts
let lastKick=new Map();
async function api(port,path,params={}){
  const u=new URL(`http://127.0.0.1:${port}${path}`);
  u.searchParams.set('token',token);
  for(const[k,v]of Object.entries(params))u.searchParams.set(k,v);
  const r=await fetch(u,{signal:AbortSignal.timeout(5000)});
  return r.json().catch(()=>({}));
}
async function tick(){
  const now=Date.now();
  const current=new Map();
  for(const b of BACKENDS){
    try{
      const d=await api(b.port,'/v2/players/list');
      for(const p of (d.players||[])){
        const name=p.nickname||p.name||'';
        if(!name)continue;
        const key=b.port+'|'+name.toLowerCase();
        const exist=current.get(key);
        if(exist){exist._n++;continue}
        const prev=seen.get(key);
        current.set(key,{backend:b.name,port:b.port,name,firstSeen:prev?prev.firstSeen:now,_n:1});
      }
    }catch(e){console.error(new Date().toISOString(),b.name,e.message)}
  }
  seen=current;
  // 按名字分组
  const groups=new Map();
  for(const e of seen.values()){
    const k=e.name.toLowerCase();
    if(!groups.has(k))groups.set(k,[]);
    groups.get(k).push(e);
  }
  for(const [lower,entries] of groups){
    const total=entries.reduce((s,e)=>s+(e._n||1),0);
    if(total<2){dupSince.delete(lower);continue}
    if(!dupSince.has(lower)){dupSince.set(lower,now);console.log(new Date().toISOString(),'duplicate detected',entries[0].name,entries.map(e=>e.backend).join('+'))}
    if(now-dupSince.get(lower)<GRACE_MS)continue; // 切换世界宽限
    if(now-(lastKick.get(lower)||0)<KICK_COOLDOWN_MS)continue;
    // 后到者：firstSeen 最大；同后端双开则踢该后端一个
    const later=[...entries].sort((a,b)=>b.firstSeen-a.firstSeen)[0];
    lastKick.set(lower,now);
    console.log(new Date().toISOString(),'kicking duplicate',later.name,'on',later.backend);
    try{
      const r=await api(later.port,'/v3/server/rawcmd',{cmd:`/kick "${later.name}" 该账号已在线，不能重复加入`});
      console.log(new Date().toISOString(),'kick result',JSON.stringify(r).slice(0,200));
    }catch(e){console.error('kick failed',e.message)}
    dupSince.delete(lower);
  }
  for(const k of [...dupSince.keys()])if(!groups.has(k))dupSince.delete(k);
}
setInterval(tick,POLL_MS);tick();
console.log(new Date().toISOString(),'dup-guard started');
