// This process deliberately gets no deployment or learning credentials.
import {readFileSync,existsSync} from 'node:fs';
import {Script} from 'node:vm';
import {Worker,isMainThread,workerData,parentPort} from 'node:worker_threads';
import {availableParallelism} from 'node:os';
import assert from 'node:assert/strict';
import {BUILD} from './learning-version.mjs';

// Every two comparisons cover both starting orders. Cycle every race before
// repeating one. Over eight visits per race each seat sees all four combinations
// of starter (or AI construction) variants, including mirror matches.
function fixture(seed,i,races){
  const round=Math.floor(i/2),visit=Math.floor(round/races.length),slot=round%races.length;
  const seat=1+((slot^visit^seed)&1);
  return {seat,first:i%2?3-seat:seat,other:races[(seed+slot)%races.length],
    ownRound:(visit^(visit>>1)^(slot>>1)^(seed>>1))&1,
    enemyRound:((visit>>1)^(visit>>2)^(slot>>2)^(seed>>2))&1};
}

// The game shuffles in object-key order. Adding one learned flex card earlier
// than another would otherwise permute many unchanged cards under the same
// seed, even when the final lists are identical. Reuse the incumbent's slots
// before the game's normal shuffle. Never change a count or the extra zone.
function alignSlots(reference,deck){
  if(reference===deck)return deck;
  const cards={},unused=new Set(Object.keys(deck.cards));
  const added=[...unused].filter(name=>!Object.hasOwn(reference.cards,name));
  for(const [name,n] of Object.entries(reference.cards)){
    const card=unused.has(name)?name:added.find(x=>unused.has(x)&&deck.cards[x]===n);
    if(card){cards[card]=deck.cards[card];unused.delete(card)}
  }
  for(const name of unused)cards[name]=deck.cards[name];
  return {...deck,cards};
}

function createArena(job){
  const root=new URL('../',import.meta.url);
  const html=readFileSync(new URL(existsSync(new URL('index.html',root))?'index.html':'game/index.html',root),'utf8');
  assert.ok(html.includes('/* LEARNING_BUILD */'+BUILD+';'));
  const g=globalThis,tasks=[],nodes=new Map();
  const elem=()=>({style:{},value:'',dataset:{},innerHTML:'',addEventListener(){},appendChild(){}});
  let time=0,random=1,first,rules,seat,trace;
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
  if(job.diagnostics===true){
    const record=g.aiRecordAction;
    g.aiRecordAction=(actor,kind,card,target)=>{
      if(actor===seat&&g.DUEL&&!g.DUEL.gameResult)
        trace.push([g.DUEL.turn,kind,card?.name,target?.name]);
      return record(actor,kind,card,target);
    };
  }
  const races=g.playableRaces(),cache=new Map();
  function deck(race,level,rival,round,rule){
    const scout=level==='hard'?rival:level==='normal'?{race:rival?.race}:null;
    const key=JSON.stringify([race,level,scout?.race,scout?.cards,round,rule]);
    if(!cache.has(key)){
      // Building an AI deck must not advance the match RNG. Keep a stable
      // construction stream even if the browser adds another random choice.
      random=(job.seed^Math.imul(1+races.indexOf(race),0x9e3779b1)^round)>>>0;
      const d=g.aiBuildRaceDeck(race,level,scout,round,rule);
      assert.ok(d);assert.deepEqual(g.validateOfficialDeck(d),[]);
      if(level==='easy')assert.deepEqual(d.cards,g.raceStarters(race)[round%g.raceStarters(race).length].cards);
      cache.set(key,d);
    }
    return cache.get(key);
  }
  const {level,race,base,seed}=job;
  return function match(i,policy){
    const setup=fixture(seed>>>0,i,races);
    const {other,ownRound,enemyRound}=setup;
    ({seat,first}=setup);
    const enemyRule=base[level]?.[other]||null,ownRule=policy[level]?.[race]||null;
    const incumbent=base[level]?.[race]||null;
    // Freeze the adversary against the incumbent's opening list in both arms.
    const reference=level==='hard'?deck(race,level,null,ownRound,incumbent):{race};
    const enemy=deck(other,level,reference,enemyRound,enemyRule);
    const original=deck(race,level,enemy,ownRound,incumbent);
    const own=alignSlots(original,deck(race,level,enemy,ownRound,ownRule));
    nodes.clear();tasks.length=time=0;random=(seed+Math.imul(i,2654435761))>>>0;
    g.DUEL=g.PENDING=null;g.MULL_SEL={};g.EFFECT_ENGINE.eventSeq=0;
    if(job.diagnostics===true)trace=[];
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
    const margin=g.calcScore(seat).total-g.calcScore(3-seat).total;
    assert.ok(Number.isFinite(margin));
    const win=d.gameResult.winner===seat?1:0;
    if(job.diagnostics!==true)return {win};
    return {win,margin,setup,trace:JSON.stringify(trace),deck:JSON.stringify(own.cards)};
  };
}
const zero=()=>({pairs:0,better:0,worse:0,same:0,baseWins:0,candidateWins:0,errors:0});
const delta=()=>({changedDeck:0,changedActions:0,baseMargin:0,candidateMargin:0});
const counters=diagnostics=>diagnostics?{...zero(),diagnostics:{...delta(),byOpponent:{}}}:zero();
const opponent=()=>({pairs:0,baseWins:0,candidateWins:0,seat1:0,first:0,...delta(),cells:{}});
function tally(out,a,b){
  out.pairs++;out.baseWins+=a.win;out.candidateWins+=b.win;
  out[a.win===b.win?'same':a.win>b.win?'worse':'better']++;
  if(!out.diagnostics)return;
  // Only aggregate counts ever leave the worker, never decks or action logs.
  const {other,seat,first,ownRound,enemyRound}=a.setup;
  const d=out.diagnostics,row=d.byOpponent[other]??=opponent();
  row.pairs++;row.baseWins+=a.win;row.candidateWins+=b.win;
  row.seat1+=+(seat===1);row.first+=+(seat===first);
  const cell=[seat,first,ownRound,enemyRound].join('/');
  row.cells[cell]=(row.cells[cell]||0)+1;
  for(const r of [d,row]){
    r.changedDeck+=+(a.deck!==b.deck);
    r.changedActions+=+(a.trace!==b.trace);
    r.baseMargin+=a.margin;r.candidateMargin+=b.margin;
  }
}
function merge(out,part){
  for(const [k,v] of Object.entries(part)){
    if(typeof v==='number')out[k]=(out[k]||0)+v;
    else merge(out[k]??={},v);
  }
}
if(!isMainThread&&workerData?.xtcgTrial){
  const {job,start,stride,variants}=workerData,match=createArena(job);
  const results=variants.map(()=>counters(job.diagnostics===true));
  function failure(out,i,e){
    if(!out.errors++)console.error('試驗中斷',i,String(e?.message).slice(0,120));
  }
  for(let i=start;i<job.pairs;i+=stride){
    let a;
    try{a=match(i,job.base)}catch(e){for(const out of results)failure(out,i,e);continue}
    for(const [index,policy] of variants.entries()){
      const out=results[index];
      try{tally(out,a,match(i,policy))}catch(e){failure(out,i,e)}
    }
  }
  parentPort.postMessage(results);
}
export async function simulate(job){
  return (await simulateVariants(job,[job.candidate]))[0];
}
export async function simulateVariants(job,variants){
  assert.equal(job.build,BUILD);
  assert.ok(Number.isSafeInteger(job.pairs)&&job.pairs>0&&job.pairs<=2000);
  assert.ok(Array.isArray(variants)&&variants.length>0);
  const stride=Math.min(4,availableParallelism(),Math.ceil(job.pairs/32),job.threads||4);
  assert.ok(Number.isSafeInteger(stride)&&stride>0);
  const {race,level,build,base,pairs,seed,diagnostics}=job;
  const batch=await Promise.all(Array.from({length:stride},(_,start)=>new Promise((resolve,reject)=>{
    const w=new Worker(new URL(import.meta.url),{env:{},execArgv:[],workerData:{
      xtcgTrial:true,job:{race,level,build,base,pairs,seed,diagnostics},variants,start,stride}});
    const timeout=setTimeout(()=>{w.terminate();reject(Error('超過驗證時間'))},25*60*1000);
    w.once('message',resolve);w.once('error',reject);
    w.once('exit',n=>{clearTimeout(timeout);if(n)reject(Error('驗證程序異常結束'))});
  })));
  const results=variants.map(()=>counters(diagnostics===true));
  for(const rows of batch)for(const [index,row] of rows.entries())merge(results[index],row);
  return results;
}
