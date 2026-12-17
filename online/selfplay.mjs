// This process deliberately gets no deployment or learning credentials.
import {readFileSync,existsSync} from 'node:fs';
import {Script} from 'node:vm';
import {Worker,isMainThread,workerData,parentPort} from 'node:worker_threads';
import {availableParallelism} from 'node:os';
import assert from 'node:assert/strict';
import {BUILD} from './learning-version.mjs';

function createArena(){
  const root=new URL('../',import.meta.url);
  const html=readFileSync(new URL(existsSync(new URL('index.html',root))?'index.html':'game/index.html',root),'utf8');
  assert.ok(html.includes('/* LEARNING_BUILD */'+BUILD+';'));
  const g=globalThis,tasks=[],nodes=new Map();
  const elem=()=>({style:{},value:'',dataset:{},innerHTML:'',addEventListener(){},appendChild(){}});
  let time=0,random=1,first,rules;
  const no=()=>{throw Error('自我對戰中斷，等待人工選擇')};
  const doc={readyState:'loading',body:elem(),createElement:elem,addEventListener(){},querySelectorAll:()=>[],
    getElementById(id){if(!nodes.has(id))nodes.set(id,elem());return nodes.get(id)}};
  Object.assign(g,{window:g,document:doc,localStorage:{getItem(){},setItem(){}},location:{},
    setTimeout(fn,ms=0){const t={fn,at:time+ms};tasks.push(t);return t},clearTimeout(t){if(t)t.cancelled=true},
    prompt:no,confirm:no,alert(m){if(!String(m).startsWith('遊戲結束'))no()}});
  // Same rules & AI before browser-only generator wrapping. No room replay or DOM modals.
  const engine=readFileSync(new URL('./rules.generated.mjs',import.meta.url),'utf8').replaceAll('\r\n','\n');
  const body=engine.split('=makeHost(seed);\n')[1]?.split('\nCARDS=DEFAULT_CARDS;\nwindow.XLW_ROOM_SERVER=true;')[0];
  assert.ok(body?.includes('function aiLearningPolicy(')&&!body.includes('window.XLW_ROOM_SERVER=true;'));
  new Script(body+'\ninitData(DEFAULT_CARDS,"study");xlw41InstallPresetDecks();').runInThisContext();
  for(const [,code] of [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].slice(2))new Script(code).runInThisContext();
  g.renderDuelBoard=()=>{};
  g.AI_ENABLED[1]=g.AI_ENABLED[2]=true;
  Math.random=()=>{let x=random=(random+0x6d2b79f5)>>>0;x=Math.imul(x^(x>>>15),x|1);x^=x+Math.imul(x^(x>>>7),x|61);return ((x^(x>>>14))>>>0)/4294967296};
  const choose=g.chooseLocalOrder;
  g.chooseLocalOrder=()=>{g.DUEL.learned=rules;return choose(first)};
  const races=g.playableRaces(),cache=new Map();
  function deck(race,level,rival,round,rule){
    const scout=level==='hard'?rival:level==='normal'?{race:rival?.race}:null;
    const key=JSON.stringify([race,level,scout?.race,scout?.cards,round%2,rule]);
    if(!cache.has(key)){
      const d=g.aiBuildRaceDeck(race,level,scout,round,rule);
      assert.ok(d);assert.deepEqual(g.validateOfficialDeck(d),[]);
      if(level==='easy')assert.deepEqual(d.cards,g.raceStarters(race)[round%g.raceStarters(race).length].cards);
      cache.set(key,d);
    }
    return cache.get(key);
  }
  return function match({level,race,base,candidate,seed},i,test){
    nodes.clear();tasks.length=time=0;random=(seed+Math.imul(i,2654435761))>>>0;
    g.DUEL=g.PENDING=null;g.MULL_SEL={};g.EFFECT_ENGINE.eventSeq=0;
    const seat=1+((i>>1)%2);
    first=i%2?3-seat:seat;
    const other=races[(seed+Math.floor(i/2))%races.length],round=Math.floor(i/2);
    const enemyRule=base[level]?.[other]||null,ownRule=(test?candidate:base)[level]?.[race]||null;
    // Freeze the adversary against the incumbent's opening list in both arms.
    const reference=level==='hard'?deck(race,level,null,round,base[level]?.[race]||null):{race};
    const enemy=deck(other,level,reference,round,enemyRule);
    const own=deck(race,level,enemy,round,ownRule);
    rules={[seat]:ownRule,[3-seat]:enemyRule};
    for(const p of [1,2]){
      const key='bench'+p;
      g.STORE.list[key]=p===seat?own:enemy;
      doc.getElementById('dP'+p).value=key;
    }
    doc.getElementById('aiDifficulty').value=level;
    g.startDuel();
    const d=g.DUEL;
    assert.equal(d.firstPlayer,first);assert.equal(d.aiDifficulty,level);
    assert.equal(g.aiLearningPolicy(seat),ownRule);
    for(let step=0;step<5000&&!d.gameResult;step++){
      tasks.sort((a,b)=>a.at-b.at);
      const t=tasks.shift();
      assert.ok(t,'排程中斷');
      if(t.cancelled)continue;
      time=t.at;t.fn();
      if(d._aiTacticError||d.logs.some(l=>/效果條件判定錯誤|效果目標條件錯誤|效果引擎錯誤|效果佇列超過/.test(l)))throw Error('引擎錯誤');
    }
    assert.ok([1,2].includes(d.gameResult?.winner),'未完成');
    for(const p of [1,2])assert.ok(Number.isFinite(g.calcScore(p).total));
    return d.gameResult.winner===seat?1:0;
  };
}
const zero=()=>({pairs:0,better:0,worse:0,same:0,baseWins:0,candidateWins:0,errors:0});
if(!isMainThread&&workerData?.xtcgTrial){
  const {job,start,stride}=workerData,match=createArena(),out=zero();
  for(let i=start;i<job.pairs;i+=stride){
    try{
      const a=match(job,i,false),b=match(job,i,true);
      out.pairs++;out.baseWins+=a;out.candidateWins+=b;
      out[a===b?'same':a>b?'worse':'better']++;
    }catch(e){if(!out.errors++)console.error('試驗中斷',i,e.message.slice(0,120))}
  }
  parentPort.postMessage(out);
}
export async function simulate(job){
  assert.equal(job.build,BUILD);
  assert.ok(Number.isSafeInteger(job.pairs)&&job.pairs>0&&job.pairs<=2000);
  const stride=Math.min(4,availableParallelism(),Math.ceil(job.pairs/32));
  const batch=await Promise.all(Array.from({length:stride},(_,start)=>new Promise((resolve,reject)=>{
    const w=new Worker(new URL(import.meta.url),{env:{},execArgv:[],workerData:{xtcgTrial:true,job,start,stride}});
    const timeout=setTimeout(()=>{w.terminate();reject(Error('超過驗證時間'))},25*60*1000);
    w.once('message',resolve);w.once('error',reject);
    w.once('exit',n=>{clearTimeout(timeout);if(n)reject(Error('驗證程序異常結束'))});
  })));
  const result=zero();
  for(const row of batch)for(const k of Object.keys(result))result[k]+=row[k];
  return result;
}
