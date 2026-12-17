import catalog from './catalog.json' with {type:'json'};
import {buildDeck} from './room.mjs';
import {BUILD,SIMULATOR} from './learning-version.mjs';
import {features,levels,propose,gate,TRIAL_PAIRS} from './strategy.mjs';

const send=(body,status=200)=>Response.json(body,{status,headers:{'cache-control':'private, no-store'}});
const fail=(error,status=400)=>send({error},status);
const ok=data=>send({ok:true,...data});
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const seat=n=>n===1||n===2;
const card=n=>typeof n==='string'&&Object.hasOwn(catalog.cards,n);
const kinds=['play','summon','spell','counter','effect','attackWin','attackLoss','arrange','rear','front'];
// Last published runner without a simulator field. This is the digest
// measured against its exact Git checkout, not a minimum version number.
const runner102='29f679fd1fdf5bab10fd8718a25e9c91c0ecab484dd4a3f8cc05ba84c8d1d542';
function compatibleRunner(b){
  if(!Number.isSafeInteger(b.build)||b.build<98)return false;
  if(b.simulator!==undefined)return b.simulator===SIMULATOR;
  return b.build===BUILD||b.build===102&&SIMULATOR===runner102;
}

// Rebuild a canonical, bounded record. No personal labels, seat credentials, note
// text, opening hands, shuffle order, IP, user IDs, or per-match time in storage.
export function cleanReport(r,paired,archived=false){
  if(!exact(r,['build','mode','level','scores','first','winner','decks','events'])||
    !(archived?Number.isSafeInteger(r.build)&&r.build>=81&&r.build<=BUILD:r.build===BUILD)||
    !seat(r.first)||!seat(r.winner)||!Array.isArray(r.scores)||r.scores.length!==2||
    !r.scores.every(s=>Number.isInteger(s)&&Math.abs(s)<10000)||
    !Array.isArray(r.events)||!r.events.length||r.events.length>1000||
    !Array.isArray(r.decks)||r.decks.length!==2)return null;
  if(paired?r.mode!=='online'||r.level!=='pvp':
    !levels.includes(r.level)||!['adventure','solo'].includes(r.mode)||r.mode==='adventure'&&r.level!=='easy')return null;
  const decks=[];
  for(const d of r.decks){
    if(!exact(d,['race','cards'])||!d.cards||typeof d.cards!=='object'||Array.isArray(d.cards)||
        Object.keys(d.cards).length>512||!Object.keys(d.cards).every(card))return null;
    try{buildDeck(d)}catch{return null}
    decks.push({race:d.race,cards:Object.fromEntries(Object.keys(d.cards).sort().map(n=>[n,d.cards[n]]))});
  }
  const events=[];
  let last=1;
  for(const e of r.events){
    if(!exact(e,['turn','actor','kind','card','target'])||!seat(e.actor)||!Number.isInteger(e.turn)||e.turn<last||e.turn>200||
        !kinds.includes(e.kind)||(e.kind==='arrange'?e.card!=='':!card(e.card))||e.target!==''&&!card(e.target))return null;
    last=e.turn;
    events.push({turn:last,actor:e.actor,kind:e.kind,card:e.card,target:e.target});
  }
  return {build:r.build,mode:r.mode,level:r.level,first:r.first,winner:r.winner,scores:r.scores,decks,events};
}
// The old AI report explicitly offered a game to the administrator to improve
// AI play. Read only the original attachment and standard heading. Never copy
// prose or derive a card from a partial name, a guessed action or a deck list.
export function historyReport(record,created){
  const b=record.battle;
  if(record.learning||record.kind!=='改善建議'||record.category!=='AI 對戰'||b?.version!==1)return null;
  const [head,result,player,ai]=record.description.split(/\r?\n/);
  const match=/^AI 戰況 v(\d+) · (單機|冒險) · (簡單|普通|困難) · 第 (\d+) 回合$/.exec(head);
  if(!match||match[2]!==b.mode||match[3]!==b.difficulty||Number(match[4])!==b.turns.at(-1)?.turn||
      !result?.startsWith((b.firstPlayer===1?'玩家':'AI')+'先手 · '+(b.winner===1?'玩家':'AI')+'獲勝 · '))return null;
  const scores=[player,ai].map((line,i)=>{
    const prefix=(i?'AI '+b.ai.race:'玩家 '+b.player.race)+' · 總分 ';
    return line?.startsWith(prefix)?Number(/^(-?\d+) · 獎勵 /.exec(line.slice(prefix.length))?.[1]):NaN;
  });
  const build=Number(match[1]),events=[];
  for(const {turn,actions} of b.turns){
    for(const {actor,text} of actions){
      const add=(kind,name='',target='')=>{
        if((kind==='arrange'||card(name))&&(!target||card(target)))events.push({actor,turn,kind,card:name,target});
      };
      let m;
      if(text==='選擇佈陣')add('arrange');
      else if((m=/^(打出單位|召喚單位|效果發動) (.+?)(?: [FB][1-5])?$/.exec(text)))
        add(m[1]==='打出單位'?'play':m[1]==='召喚單位'?'summon':'effect',m[2]);
      else if((m=/^使用魔法 (.+)$/.exec(text)))add('spell',m[1]);
      else if((m=/^以「([^」]+)」反制「([^」]+)」$/.exec(text)))add('counter',m[1],m[2]);
      else if((m=/^魔法炸彈客 · 除外自身與牌庫頂一張牌，使「([^」]+)」無效並除外。$/.exec(text)))add('counter','魔法炸彈客',m[1]);
      else if((m=/^[FB][1-5] (.+)（攻 -?\d+）進攻 [FB][1-5] (.+)（[攻星] -?\d+） · (進攻|防守)方勝$/.exec(text)))
        add(m[3]==='進攻'?'attackWin':'attackLoss',m[1],m[2]);
    }
  }
  const report=cleanReport({build,events,scores,level:({簡單:'easy',普通:'normal',困難:'hard'})[b.difficulty],
    first:b.firstPlayer,winner:b.winner,mode:b.mode==='冒險'?'adventure':'solo',
    decks:[b.player,b.ai].map(d=>({race:d.race,cards:Object.fromEntries([...d.main,...d.extra].map(c=>[c.name,c.count]))}))},false,true);
  if(!report||!matchesBattle(b,report)||!report.events.some(e=>e.actor===1&&e.kind==='play'))return null;
  // Freeze the historical set by server receipt time. An editable v95 heading
  // in a new, unshared report cannot make it eligible for learning.
  const eligible=build<99&&Number.isFinite(Date.parse(created))&&Date.parse(created)<Date.parse('2026-12-17T14:53:39Z');
  return {report,eligible};
}
function matchesBattle(battle,r){
  if(!r||!battle||r.mode!==(battle.mode==='冒險'?'adventure':'solo')||
    r.level!==({簡單:'easy',普通:'normal',困難:'hard'})[battle.difficulty]||
    r.first!==battle.firstPlayer||r.winner!==battle.winner)return false;
  return [battle.player,battle.ai].every((side,i)=>{
    const d=r.decks[i],all=side.main.concat(side.extra);
    return d.race===side.race&&all.length===Object.keys(d.cards).length&&
      new Set(all.map(c=>c.name)).size===all.length&&
      all.every(c=>d.cards[c.name]===c.count)&&
      side.main.every(c=>!catalog.cards[c.name].extra)&&side.extra.every(c=>catalog.cards[c.name].extra);
  });
}
const empty=()=>({easy:{},normal:{},hard:{}});
// Only the feedback Worker has this bridge. The Pages adapter never accepts
// a public import by id or forwards a player's letter to the learning object.
export function manualLearning(dispatch){
  return {
    build:BUILD,
    history:historyReport,
    validate(battle,raw,stored=false){
      return matchesBattle(battle,cleanReport(raw,false,stored));
    },
    async deliver(report,legacy=false){
      const res=await dispatch(new Request('https://learning.internal/'+(legacy?'legacy':'manual'),{
        method:'POST',body:JSON.stringify(report)
      }));
      if(!res.ok)return 'pending';
      const data=await res.json();
      if(data.ok!==true)return 'pending';
      return data.duplicate?'duplicate':'included';
    }
  };
}
const fingerprint=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),n=>n.toString(16).padStart(2,'0')).join('');
// Old logs lack placement events, but still have the ordered public plays.
// This relaxed comparison is used only when reconciling the frozen archive
// against a separately shared automatic report from the same release.
const matchKey=r=>JSON.stringify([r.build,r.mode,r.level,r.first,r.winner,r.scores,r.decks,
  r.events.filter(e=>['play','summon','spell'].includes(e.kind)).map(e=>[e.turn,e.actor,e.kind,e.card])]);
export function createLearningInbox(sql,atomic){
  sql('CREATE TABLE IF NOT EXISTS studies(seq INTEGER PRIMARY KEY AUTOINCREMENT,hash TEXT UNIQUE,build INTEGER,body TEXT)');
  sql('CREATE TABLE IF NOT EXISTS observations(seq INTEGER, race TEXT, sample TEXT)');
  sql('CREATE INDEX IF NOT EXISTS observations_race ON observations(race,seq)');
  sql('CREATE INDEX IF NOT EXISTS observations_seq ON observations(seq)');
  sql('CREATE TABLE IF NOT EXISTS learner(id INTEGER PRIMARY KEY,body TEXT)');
  const state=()=>{
    const s=JSON.parse(sql('SELECT body FROM learner WHERE id=1')[0]?.body||'null');
    if(!s)return {build:BUILD,revision:0,policy:empty(),previous:null,paused:false,seen:{},history:[],job:null};
    if(s.build!==BUILD){
      // A trial is tied to its exact simulator. Keep the last approved policy,
      // rollback point, counters, validation history and moderation settings.
      if(s.job)delete s.seen[s.job.level+'|'+s.job.race];
      for(const item of s.history)item.build??=s.build;
      s.job=null;s.build=BUILD;
      save(s);
    }
    return s;
  };
  const save=s=>sql('INSERT OR REPLACE INTO learner(id,body) VALUES(1,?)',JSON.stringify(s));
  const current=s=>({build:BUILD,revision:s.revision,policy:s.policy});
  const conflict=()=>fail('版本或驗證工作已變更，請重新整理',409);
  async function ingest(raw,paired,manual=false,legacy=false){
    const report=cleanReport(raw,paired,manual);
    if(!report)return fail('請檢查遊戲版本、牌組與戰況格式');
    if(legacy&&report.build>=99)return fail('不適用舊版補入');
    const body=JSON.stringify(report),hash=await fingerprint(body);
    return atomic(()=>{
      if(sql('SELECT 1 FROM studies WHERE hash=?',hash).length)return ok(manual?{duplicate:true}:undefined);
      if(legacy&&report.build===98){
        const key=matchKey(report);
        const candidates=sql("SELECT body FROM studies WHERE build=98 AND json_extract(body,'$.scores')=? AND json_extract(body,'$.decks')=?",JSON.stringify(report.scores),JSON.stringify(report.decks));
        if(candidates.some(row=>matchKey(JSON.parse(row.body))===key))return ok({duplicate:true});
      }
      const s=state(),minute=Math.floor(Date.now()/60000);
      if(s.minute!==minute){s.minute=minute;s.count=0}
      if(!paired&&s.count>=120)return fail('請稍後再試',429);
      if(!paired)s.count++;
      save(s);
      const {seq}=sql('INSERT INTO studies(hash,build,body) VALUES(?,?,?) RETURNING seq',hash,report.build,
        legacy?JSON.stringify({...report,source:'legacy'}):body)[0];
      // Avoid forced short openings, only learn from players, never feed a CPU its own choices.
      if(report.events.at(-1).turn>=3&&[1,2].every(p=>report.events.some(e=>e.actor===p))){
        for(const p of paired?[1,2]:[1]){
          const sample=features(report,p);
          if(sample.play.length)sql('INSERT INTO observations VALUES(?,?,?)',seq,report.decks[p-1].race,JSON.stringify(sample));
        }
      }
      if(seq>2000){
        sql('DELETE FROM observations WHERE seq<=?',seq-2000);
        sql('DELETE FROM studies WHERE seq<=?',seq-2000);
      }
      return ok();
    });
  }
  function nextJob(s){
    if(s.paused)return null;
    if(s.job)return s.job;
    const races=sql('SELECT race,max(seq) latest,count(distinct seq) n FROM observations GROUP BY race HAVING count(distinct seq)>=12 ORDER BY n DESC,race');
    const tasks=races.flatMap(r=>levels.map(level=>({...r,level,key:level+'|'+r.race})))
      .filter(t=>t.latest>(s.seen[t.key]||0)).sort((a,b)=>(s.seen[a.key]||0)-(s.seen[b.key]||0));
    for(const {race,level,key,latest} of tasks){
      const data=sql('SELECT sample FROM observations WHERE race=? ORDER BY seq DESC LIMIT 240',race);
      const rule=propose(level,data.map(r=>JSON.parse(r.sample)),catalog);
      s.seen[key]=latest;
      if(!rule||JSON.stringify(rule)===JSON.stringify(s.policy[level][race]))continue;
      const candidate={...s.policy,[level]:{...s.policy[level],[race]:rule}};
      s.job={id:crypto.randomUUID(),build:BUILD,revision:s.revision,level,race,base:s.policy,candidate,
        pairs:TRIAL_PAIRS,seed:crypto.getRandomValues(new Uint32Array(1))[0]};
      break;
    }
    save(s);
    return s.job;
  }
  function control(path,b){
    const s=state();
    if(path==='policy')return ok(current(s));
    if(path==='dashboard'){
      const before=b.before??Number.MAX_SAFE_INTEGER;
      if(!Number.isSafeInteger(before)||before<1)return fail('分頁位置無效');
      const rows=sql('SELECT seq,body FROM studies WHERE seq<? ORDER BY seq DESC LIMIT 31',before);
      const next=rows.length>30?rows[29].seq:null;
      const total=sql('SELECT count(*) n FROM studies')[0].n;
      const pending=s.job?{race:s.job.race,level:s.job.level}:null;
      return ok({...current(s),manualHistory:b.manualHistory===true,total,paused:s.paused,canRollback:!!s.previous,history:s.history,pending,next,
        reports:rows.slice(0,30).map(r=>JSON.parse(r.body))});
    }
    if(path==='trial'){
      if(!compatibleRunner(b))return ok({job:null,deferred:true,workerBuild:BUILD});
      const job=nextJob(s);
      // The requester checks its local build. Bind the stored job to the
      // actual Worker revision and validate its token again on submission.
      return ok({job:job&&{...job,build:b.build},workerBuild:BUILD});
    }
    if(b.revision!==s.revision||(path==='submit'?!compatibleRunner(b):b.build!==BUILD))return conflict();
    if(path==='submit'){
      const job=s.job;
      if(!job||s.paused||b.id!==job.id||job.revision!==s.revision)return conflict();
      const decision=gate(b.result);
      if(!decision)return fail('驗證數據不完整');
      if(decision.passed){s.previous=s.policy;s.policy=job.candidate}
      if(b.result.errors)delete s.seen[job.level+'|'+job.race];
      s.history.unshift({at:Date.now(),id:s.revision+1,build:BUILD,runnerBuild:b.build,level:job.level,race:job.race,...b.result,...decision});
      s.history.length=Math.min(s.history.length,60);
      s.job=null;s.revision++;save(s);return ok(decision);
    }
    if(path==='pause'||path==='resume')s.paused=path==='pause';
    else if(path==='rollback'&&s.previous){
      s.policy=s.previous;s.previous=null;s.paused=true;
    }else if(path==='disable'){
      s.previous=s.policy;s.policy=empty();s.paused=true;
    }else return conflict();
    if(s.job)delete s.seen[s.job.level+'|'+s.job.race];
    s.job=null;s.revision++;save(s);
    return ok();
  }
  return async request=>{
    const url=new URL(request.url),path=url.pathname.slice(1);
    if(url.hostname!=='learning.internal'||request.method!=='POST')return fail('操作無效',403);
    const b=await request.json();
    if(['solo','paired','manual','legacy'].includes(path))return ingest(b,path==='paired',path==='manual'||path==='legacy',path==='legacy');
    return atomic(()=>control(path,b));
  };
}
