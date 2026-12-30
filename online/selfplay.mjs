// This process deliberately gets no deployment or learning credentials.
import {readFileSync,existsSync} from 'node:fs';
import {Script} from 'node:vm';
import {Worker,isMainThread,workerData,parentPort} from 'node:worker_threads';
import {availableParallelism} from 'node:os';
import assert from 'node:assert/strict';
import {BUILD,LINE_NAMES} from './learning-version.mjs';

import {makeFixtures,opponentKind} from './screen.mjs';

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

// Main and extra cards are stored together in deck.cards. Compare counts, not
// object insertion order, starter labels, artwork, or the shuffled draw pile.
function composition(deck){
  return JSON.stringify(Object.keys(deck.cards).sort().map(name=>[name,deck.cards[name]]));
}

// Observe the tested seat at commit points, never the candidates visited by
// AI planning or scores in the log. This runs entirely inside an arena worker.
function observeDecisions(g,note){
  const {aiRecordAction,exchangeHandCards,emitCardEvent,paMoveUnit,chooseZoneCard,recordPublicChoice}=g;
  const actions=new Set(['play','summon','effect','spell','counter','arrange']);
  g.aiRecordAction=(actor,kind,card,target)=>{
    // Attack and counter outcomes are consequences, not new decisions.
    if(actions.has(kind)){
      const slots=[];
      if(card&&(kind==='play'||kind==='summon'||kind==='effect')){
        for(const p of [1,2])for(const [key,u] of Object.entries(g.getP(p).slots))
          if(u?.card===card)slots.push([p,key]);
      }
      note(actor,kind,card?.name,target?.name,slots);
    }
    return aiRecordAction(actor,kind,card,target);
  };
  g.exchangeHandCards=(p,indices)=>{
    note(p,'exchange',indices.map(i=>[i,g.getP(p).hand[i]?.name]));
    return exchangeHandCards(p,indices);
  };
  g.emitCardEvent=(timing,data)=>{
    if(timing==='attack_phase')note(data.player,timing);
    if(timing==='attack_declared'){
      const {player,slot,card,detail}=data;
      note(player,timing,card.name,slot,g.getP(player).slots[slot]?.multiTargets?.slice()||[detail.target]);
    }
    if(timing==='machine_fusion')note(data.player,timing,data.slot,data.detail.to,data.detail.mecha);
    return emitCardEvent(timing,data);
  };
  g.paMoveUnit=(...args)=>{
    const [p,from,to,actor=p]=args;
    const moved=paMoveUnit(...args);
    if(moved)note(actor,'move',p,from,to);
    return moved;
  };
  g.recordPublicChoice=(p,message,legacy)=>{
    note(p,'choice',message);
    return recordPublicChoice(p,message,legacy);
  };
  g.chooseZoneCard=(...args)=>{
    const [p,cards]=args,index=chooseZoneCard(...args);
    if(index>=0&&cards[index]!=null){
      const selected=cards[index];
      const key=selected.key??selected.k??selected.slot;
      note(p,'zone',selected.zone,selected.card?.name||selected.name,
        typeof key==='string'||typeof key==='number'?key:null);
    }
    return index;
  };
}

// Never copy an arbitrary engine message, stack, board or deck into public
// Actions logs. Only named failure classes and simulation coordinates leave.
const faults=[
  ['效果條件判定錯誤','effect_condition'],['效果目標條件錯誤','effect_target'],
  ['效果引擎錯誤','effect_engine'],['效果佇列超過','effect_queue']
];
export function engineFault(d){
  if(d._ruleFault)return d._ruleFault.code;
  if(d._aiTacticError){
    const code=d._aiTacticError.reason;
    return ['phase_guard_exceeded','attack_without_legal_attacker'].includes(code)?code:'ai_tactic';
  }
  const line=d.logs.find(l=>/效果條件判定錯誤|效果目標條件錯誤|效果引擎錯誤|效果佇列超過/.test(l));
  return line&&faults.find(([prefix])=>line.includes(prefix))?.[1];
}
class SimulationFault extends Error{
  constructor(code,d,setup){
    super(code);
    this.context={code,turn:d.turn,phase:d.phIdx,active:d.active,...setup};
  }
}

// Local regression fixtures use the same engine. Worker jobs never supply a
// callback and keep the scheduled opponent grid and policy unchanged.
// Optional process-local challenger. Neither workerData nor a remote validation
// job can supply a player list. Normal comparisons still build both arms.
export function createArena(job,fixtureAt=null,localDeck=null,localPersona=null){
  // Only the private paired harness supplies a fourth argument. No remote job can set it.
  if(localPersona)assert.ok(job.lineTest&&!fixtureAt&&!localDeck&&!job.lineTest.persona&&['assault','guard','adaptive'].includes(localPersona));
  const root=new URL('../',import.meta.url);
  const html=readFileSync(new URL(existsSync(new URL('index.html',root))?'index.html':'game/index.html',root),'utf8');
  assert.ok(html.includes('/* LEARNING_BUILD */'+BUILD+';'));
  const g=globalThis,tasks=[],nodes=new Map();
  const elem=()=>({style:{},value:'',dataset:{},innerHTML:'',addEventListener(){},appendChild(){}});
  let time=0,random=1,first,rules,seat,trace,trial;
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
  g.XLW_VALIDATION=true;
  g.renderDuelBoard=()=>{};
  g.AI_ENABLED[1]=g.AI_ENABLED[2]=true;
  Math.random=()=>{let x=random=(random+0x6d2b79f5)>>>0;x=Math.imul(x^(x>>>15),x|1);x^=x+Math.imul(x^(x>>>7),x|61);return ((x^(x>>>14))>>>0)/4294967296};
  const choose=g.chooseLocalOrder;
  g.chooseLocalOrder=()=>{
    g.DUEL.learned=rules;
    // Resolve each seat separately. A mirror match must not upgrade the opponent.
    if(job.decisions||job.lineTest?.persona){
      const codes={};
      for(const p of [1,2]){
        const scope=g.aiDecisionScope(job.level,g.getP(p));
        if(p===seat&&job.lineTest?.persona)assert.equal(scope,job.lineTest.scope);
        const code=p===seat&&trial?trial:job.decisions?.[scope];
        if(code)codes[p]=code;
      }
      g.DUEL.decisionTrials=codes;
    }
    return choose(first);
  };
  const track=job.measureChanges===true||job.diagnostics===true;
  if(track)observeDecisions(g,(actor,...decision)=>{
    const d=g.DUEL;
    if(actor===seat&&d&&!d.gameResult)trace.push([d.turn,d.active,d.phIdx,...decision]);
  });
  // Never clone a live duel or export a snapshot. Re-run the seeded match
  // to the same legal choice, checking both the board and random stream.
  let probe;
  if(job.league||job.mix){
    const select=g.selectTactic;
    g.selectTactic=mode=>{
      const d=g.DUEL;
      if(!probe||probe.used||d.active!==seat||d.phIdx!==3||d.tacticMode||
         !g.canSelectMainAction(seat)||!g.hasLegalAttack(seat))return select(mode);
      if(job.mix&&d.turn<3)return select(mode);
      const signature=JSON.stringify([random,d.turn,d.firstPlayer,d.countdown,d.stars,d.p1,d.p2]);
      if(probe.expected){
        assert.equal(mode,probe.expected.mode);
        if(probe.expected.signature!==signature)throw Error('盤面重演不一致');
        mode=mode==='attack'?'arrange':'attack';
      }
      probe.used={signature,mode};
      const accepted=select(mode);
      assert.ok(accepted);
      return accepted;
    };
  }
  const races=g.playableRaces(),cache=new Map();
  assert.ok(!job.focus||races.includes(job.focus));
  function deck(race,level,rival,round,rule,style=null,personality='adaptive',formation){
    const scout=level==='hard'?rival:level==='normal'?{race:rival?.race}:null;
    const key=JSON.stringify([race,level,scout?.race,scout?.cards,round,rule,style,personality,formation===null?false:formation]);
    if(!cache.has(key)){
      // Building an AI deck must not advance the match RNG. Keep a stable
      // construction stream even if the browser adds another random choice.
      random=(job.seed^Math.imul(1+races.indexOf(race),0x9e3779b1)^round)>>>0;
      // The two arms share the same personality. Keep league and starter profiles unchanged.
      const persona=level!=='easy'&&style==null?personality:null;
      let config=job.cores?.[race];
      if(formation!==undefined){
        const current=Array.isArray(config)?{learned:config}:config;
        config={...current,formations:{...current?.formations,[job.lineTest.scope]:formation}};
      }
      const d=g.aiBuildRaceDeck(race,level,scout,round,rule,false,style,persona,config);
      assert.ok(d);assert.deepEqual(g.validateOfficialDeck(d),[]);
      if(level==='easy')assert.deepEqual(d.cards,g.raceStarters(race)[round%g.raceStarters(race).length].cards);
      cache.set(key,d);
    }
    return cache.get(key);
  }
  const {level,base,seed,lineTest}=job;
  if(localDeck){
    assert.ok(lineTest&&!lineTest.persona&&!fixtureAt&&localDeck.race===job.race);
    assert.equal(localDeck.aiLine,lineTest.baseIndex);
    assert.deepEqual(g.validateOfficialDeck(localDeck),[]);
  }
  const grid=fixtureAt?null:makeFixtures(job,races,LINE_NAMES);
  // One cache per fixture, after alignment. Include ordered deck slots AND
  // the effective route/steps. Equal names alone do not imply equal play.
  const reuse=job.lineTest?.roster&&job.measureCoverage&&!job.league&&!job.mix;
  let lastPair=-1;
  const outcomes=new Map();
  return function match(i,policy,branch=null){
    probe=branch;
    const testing=lineTest&&policy!==base;
    trial=testing&&lineTest.persona?policy.decisionCode:null;
    if(testing&&lineTest.persona)assert.ok(trial);
    const setup=fixtureAt?fixtureAt(i):grid.at(i+(job.offset||0));
    const race=fixtureAt?setup.race:job.race;
    const {other,ownRound,enemyRound}=setup;
    ({seat,first}=setup);
    const current=base[level]?.[other]||null,ownRule=policy[level]?.[race]||null;
    const kind=fixtureAt?'current':opponentKind(job,i,other);
    // Preserve the current legal line grid and manual core rules. Only the
    // opponent's policy changes. No raw player list enters an Actions run.
    const fallback={attack:0,keep:[],play:[],spells:[],pairs:[],protect:[],chains:[],include:[],counters:[],matchups:[]};
    let enemyRule=current;
    if(kind!=='current'){
      const style=kind==='human'?job.mix.players[other]:kind==='history'?job.mix.history[other]:
        {...current,attack:10,tempo:'rally'};
      enemyRule=style||current?.lineLab?{...fallback,...style,lineLab:current?.lineLab}:null;
      setup.opponentKind=kind;
    }
    const incumbent=base[level]?.[race]||null;
    // Freeze the adversary against the incumbent's opening list in both arms.
    // A card missing only in one personality must be tested there. Change
    // personalities between pairs, never between seats or trial arms.
    const persona=localPersona||localDeck?.aiPersona||lineTest?.formStyle||lineTest?.persona||(lineTest?.profile?.swap?['adaptive','assault','guard'][Math.floor((i+(job.offset||0))/2)%3]:'adaptive');
    const reference=level==='hard'?deck(race,level,null,ownRound,incumbent,null,persona):{race};
    const style=job.league&&i>=152?2+enemyRound:null;
    const enemy=fixtureAt?setup.enemy:deck(other,level,reference,enemyRound,enemyRule,style);
    if(fixtureAt){
      assert.equal(enemy.race,other);
      assert.ok(!g.validateOfficialDeck(enemy).length,'回歸牌組不合法');
    }
    if(job.league)setup.style=style??enemyRound;
    const original=deck(race,level,enemy,ownRound,incumbent,null,persona);
    const challenger=testing&&localDeck?localDeck:deck(race,level,enemy,testing?lineTest.index:ownRound,ownRule,null,persona,
      testing&&lineTest.roster?policy.formation:undefined);
    if(testing&&lineTest.roster){
      assert.ok(Object.hasOwn(policy,'formation'));
      if(policy.formation?.layout==='keep')assert.equal(composition(original),composition(challenger));
      assert.equal(g.aiDecisionScope(level,challenger),lineTest.scope);
    }
    // A targeted swap may not fit the opponent-specific deck. Keep that paired
    // control unchanged. A wholly unchanged deck cannot pass the screen.
    if(testing&&lineTest.persona)assert.equal(composition(original),composition(challenger));
    if(testing&&!lineTest.roster&&!localPersona&&!lineTest.persona&&!lineTest.profile?.swap&&!challenger.aiProfile)throw Error('流派與核心限制不相容');
    const own=alignSlots(original,challenger);
    let fingerprint;
    if(reuse&&!branch){
      if(lastPair!==i){lastPair=i;outcomes.clear()}
      fingerprint=JSON.stringify([own,enemy,ownRule,enemyRule,trial,persona,seat,first]);
      if(outcomes.has(fingerprint))return outcomes.get(fingerprint);
    }
    nodes.clear();tasks.length=time=0;random=(seed+Math.imul(i+(job.offset||0),2654435761))>>>0;
    g.DUEL=g.PENDING=null;g.MULL_SEL={};g.EFFECT_ENGINE.eventSeq=0;
    if(track)trace=[];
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
    if(level!=='easy'){
      assert.equal(g.getP(seat).aiPersona,persona);
      assert.ok(g.aiTacticalMode(seat));
      if(style==null)assert.equal(g.getP(3-seat).aiPersona,'adaptive');
    }
    for(let step=0;step<5000&&!d.gameResult;step++){
      tasks.sort((a,b)=>a.at-b.at);
      const t=tasks.shift();
      assert.ok(t,'排程中斷');
      if(t.cancelled)continue;
      time=t.at;t.fn();
      const fault=engineFault(d);
      if(fault)throw new SimulationFault(fault,d,setup);
    }
    if(d._ruleFault)throw new SimulationFault(d._ruleFault.code,d,setup);
    assert.ok([1,2].includes(d.gameResult?.winner),'未完成');
    const margin=g.calcScore(seat).total-g.calcScore(3-seat).total;
    assert.ok(Number.isFinite(margin));
    const win=d.gameResult.winner===seat?1:0;
    if(!track)return {win,setup};
    const result={win,margin,setup,trace:JSON.stringify(trace),deck:composition(own)};
    if(fingerprint)outcomes.set(fingerprint,result);
    return result;
  };
}
const zero=()=>({pairs:0,better:0,worse:0,same:0,baseWins:0,candidateWins:0,errors:0});
const changes=()=>({changedDeck:0,changedActions:0});
const delta=()=>({...changes(),baseMargin:0,candidateMargin:0});
const counters=job=>({...zero(),...(job.measureChanges===true&&changes()),
  ...(job.diagnostics===true&&{diagnostics:{...delta(),byOpponent:{}}})});
const opponent=()=>({pairs:0,baseWins:0,candidateWins:0,seat1:0,first:0,...delta(),cells:{}});
function tally(out,a,b){
  out.pairs++;out.baseWins+=a.win;out.candidateWins+=b.win;
  out[a.win===b.win?'same':a.win>b.win?'worse':'better']++;
  if(Object.hasOwn(out,'changedDeck')){
    out.changedDeck+=+(a.deck!==b.deck);
    out.changedActions+=+(a.trace!==b.trace);
  }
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
// Compare the tested side's actual choices in each fixture, before discarding
// the traces. Equal win counts or even equal change counts are not duplicates.
function observeCoverage(out,a,b,earlier){
  const coverage=out.coverage??={matches:{},races:{}};
  const row=coverage.races[a.setup.other]??={net:0,affected:0};
  row.net+=b.win-a.win;
  if(a.deck!==b.deck||a.trace!==b.trace)row.affected++;
  for(const [i,v] of earlier.entries()){
    if(v&&v.deck===b.deck&&v.trace===b.trace)
      coverage.matches[i]=(coverage.matches[i]||0)+1;
  }
}
function summarizeCoverage(out){
  // Seat and starting order for a single opponent span workers. Count a race
  // only after combining the wins from every visit, including offsetting ones.
  const {matches={},races={}}=out.coverage||{};
  delete out.coverage;
  out.aliasOf=-1;
  if(!out.errors&&out.pairs){
    for(const i of Object.keys(matches)){
      if(matches[i]===out.pairs){out.aliasOf=Number(i);break}
    }
  }
  const rows=Object.values(races);
  out.improvedRaces=rows.filter(r=>r.net>0).length;
  out.regressedRaces=rows.filter(r=>r.net<0).length;
  out.affectedRaces=rows.filter(r=>r.affected>0).length;
}
if(!isMainThread&&workerData?.xtcgTrial){
  const {job,cursor,variants,observe}=workerData,match=createArena(job);
  const results=variants.map(()=>counters(job));
  if(job.mix&&job.measureChanges&&!job.offset)results[0].replay={tested:0,rescued:0,errors:0};
  if(job.league){
    results[0].study={forks:zero(),unavailable:0,...(job.reference&&{version:zero()})};
    for(const out of results)out.styles=Object.fromEntries([0,1,2,3].map(n=>[n,{base:0,wins:0}]));
  }
  function failure(out,i,e,arm){
    if(!out.errors++)console.error('試驗中斷',JSON.stringify({
      build:job.build,level:job.level,race:job.race,seed:job.seed,index:i,arm,
      stage:job.control?'control':job.measureChanges?'screen':'trial',
      ...(e instanceof SimulationFault?e.context:{code:'simulation_exception'})
    }));
  }
  // Lease original indices, never a new seed. Both seats and every arm of a pair
  // stay together. Slow matchups cannot stall an otherwise idle worker.
  const take=()=>Atomics.add(cursor,0,1);
  for(let i=take();i<job.pairs;i=take()){
    // Resumption is restricted to the single formal comparison. The index
    // remains the original fixture index even after changing worker counts.
    if(job.resume&&job.resume[i]!=='-'){
      const code=Number(job.resume[i]);
      tally(results[0],{win:code>>1},{win:code&1});
      continue;
    }
    let a,code;
    const review=results[0].replay;
    const branch=(job.league&&i<38||review&&i<24)?{}:null;
    try{a=match(i,job.base,branch)}catch(e){for(const out of results)failure(out,i,e,'base');continue}
    if(review&&branch?.used&&!a.win){
      // Revisit a lost seeded game. This extra play is diagnostic only.
      try{
        const fork={expected:branch.used},alt=match(i,job.base,fork);
        if(!fork.used)throw Error('未抵達原決策');
        review.tested++;review.rescued+=alt.win;
      }catch{review.errors++}
    }
    if(job.league){
      const lab=results[0].study;
      if(branch){
        if(!branch.used)lab.unavailable++;
        else try{
          const replay={expected:branch.used};
          const alternate=match(i,job.base,replay);
          if(!replay.used)throw Error('重演未抵達同一盤面');
          const attack=branch.used.mode==='attack';
          tally(lab.forks,attack?a:alternate,attack?alternate:a);
        }catch{lab.forks.errors++}
      }
      if(job.reference&&i<152){
        // Compare only the tested race's archived policy. The opponent,
        // opening order and current rules are common to both versions.
        try{
          const prior=job.reference.rule;
          const old=JSON.stringify(prior)===JSON.stringify(job.base[job.level]?.[job.race]??null)
            ?a:match(i,{[job.level]:{[job.race]:prior}});
          tally(lab.version,old,a);
        }catch{lab.version.errors++}
      }
    }
    // Each incumbent game is shared across variants. Count it once, even if
    // several candidates used the same opening and random stream.
    if(job.measureLines){
      const {other,ownRound}=a.setup;
      const wins=((results[0].lineWins??={})[other]??=Object.fromEntries(Array.from({length:LINE_NAMES[job.race].length+(job.base[job.level]?.[job.race]?.lineLab?.extra?.length||0)},(_,i)=>[i,0])));
      wins[ownRound]+=a.win;
    }
    const earlier=job.measureCoverage?[]:null;
    for(const [index,policy] of variants.entries()){
      const out=results[index];
      try{
        const b=match(i,policy);
        if(earlier){
          observeCoverage(out,a,b,earlier);
          earlier[index]=b;
        }
        if(job.league){
          const cell=out.styles[a.setup.style];
          cell.base+=a.win;
          cell.wins+=b.win;
        }
        tally(out,a,b);
        if(job.resume)code=a.win*2+b.win;
      }catch(e){failure(out,i,e,index+1)}
    }
    if(observe)parentPort.postMessage({step:1,index:i,code});
  }
  parentPort.postMessage(results);
}
export async function simulate(job,progress){
  return (await simulateVariants(job,[job.candidate],progress))[0];
}
export async function simulateVariants(job,variants,progress){
  let completed=0;
  const {signal}=job;
  signal?.throwIfAborted();
  assert.equal(job.build,BUILD);
  assert.ok(Number.isSafeInteger(job.pairs)&&job.pairs>0&&job.pairs<=2000);
  assert.ok(Array.isArray(variants)&&variants.length>0);
  if(job.resume!==undefined){
    assert.ok((job.lineTest?.roster||job.lineTest?.persona)&&variants.length===1&&!job.measureChanges&&
      !job.measureLines&&!job.diagnostics&&!job.league&&!job.mix&&!job.offset&&!job.control);
    assert.equal(typeof job.resume,'string');
    assert.ok(job.resume.length===job.pairs&&!/[^0123-]/.test(job.resume));
    completed=job.resume.replaceAll('-','').length;
  }
  // Avoid cold-starting a full set of arenas for the last few checkpoint holes.
  const cursor=new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const stride=Math.min(6,availableParallelism(),Math.max(1,Math.ceil((job.pairs-completed)/24)),job.threads||6);
  assert.ok(Number.isSafeInteger(stride)&&stride>0);
  const {race,level,build,base,pairs,seed,diagnostics,measureLines,measureChanges}=job;
  const measureCoverage=measureChanges===true&&job.measureCoverage===true;
  if(job.league)assert.ok(pairs===304&&measureCoverage&&!job.focus&&['normal','hard'].includes(level));
  const pool=new Set();
  const batch=await Promise.all(Array.from({length:stride},()=>new Promise((resolve,reject)=>{
    const w=new Worker(new URL(import.meta.url),{env:{},execArgv:[],workerData:{
      xtcgTrial:true,observe:!!progress,job:{resume:job.resume,mix:job.mix,offset:job.offset,decisions:job.decisions,cores:job.cores,lineTest:job.lineTest,league:job.league,reference:job.reference,focus:job.focus,control:job.control,race,level,build,base,pairs,seed,diagnostics,measureLines,measureChanges,measureCoverage},variants,cursor}});
    pool.add(w);
    const timeout=setTimeout(()=>{w.terminate();reject(Error('超過驗證時間'))},25*60*1000);
    const stop=()=>{clearTimeout(timeout);w.terminate();reject(signal.reason)};
    signal?.addEventListener('abort',stop,{once:true});
    w.on('message',row=>{
      if(signal?.aborted)return;
      if(row.step===1)progress(++completed,row.index,row.code);
      else resolve(row);
    });w.once('error',reject);
    w.once('exit',n=>{pool.delete(w);signal?.removeEventListener('abort',stop);clearTimeout(timeout);if(n)reject(Error('驗證程序異常結束'))});
  }))).catch(async e=>{
    // No late worker may mutate a saved slot during a fresh retry.
    await Promise.allSettled([...pool].map(w=>w.terminate()));
    throw e;
  });
  const results=variants.map(()=>counters(job));
  for(const rows of batch)for(const [index,row] of rows.entries())merge(results[index],row);
  if(job.league){
    const study=results[0].study;
    delete results[0].study;
    study.styles=results.map(row=>{
      const stats=Object.values(row.styles);
      delete row.styles;
      return stats;
    });
    results.study=study;
  }
  if(results[0].replay){
    results.replay=results[0].replay;
    delete results[0].replay;
  }
  if(measureCoverage)results.forEach(summarizeCoverage);
  return results;
}
