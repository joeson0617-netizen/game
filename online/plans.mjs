// Only aggregated, repeatable hypotheses go to the runner. Keep human
// examples separate from the AI's own setbacks, including in small cohorts.
import {propose,risks,failureSummary} from './strategy.mjs';
import {OPENINGS,STYLE_PACKS,CORE_CHOICES,LINE_NAMES} from './learning-version.mjs';
import {tune} from './study-model.mjs';
export const screenPairs=152; // 19 opponents × four line combinations × two starting orders.
const blank=()=>({attack:0,play:[],keep:[],include:[],spells:[],counters:[],pairs:[],protect:[],chains:[],avoid:[],caution:[],matchups:[]});
const uniq=(xs,limit)=>[...new Map(xs.map(x=>[JSON.stringify(x),x])).values()].slice(0,limit);
const has=rule=>!!rule&&(rule.attack!==0||Object.values(rule).some(x=>Array.isArray(x)&&x.length));
const bounds={play:4,keep:3,include:6,spells:3,counters:4,pairs:3,protect:3,chains:3};
const pairFields=new Set(['counters','pairs','chains']);

// One vote per match per action, even for a mirror match. An all-win cohort
// can suggest an experiment but cannot estimate the lift of its own plays.
function positives(samples,level,usable,minSupport){
  const out=blank(),wins=samples.filter(s=>s.won).length,losses=samples.length-wins;
  for(const [k,max] of Object.entries(bounds)){
    if(k==='include'&&level==='easy')continue;
    const stats=new Map();
    for(const [i,s] of samples.entries())for(const value of new Set(s[k]||[])){
      const card=pairFields.has(k)?JSON.parse(value):value;
      if(!usable(k,card))continue;
      const item=stats.get(value)||{card,w:new Set(),l:new Set(),rivals:new Set()};
      if(s.won){item.w.add(s.seq??i);item.rivals.add(s.opponent)}
      else item.l.add(s.seq??i);
      stats.set(value,item);
    }
    out[k]=[...stats.values()].filter(t=>t.w.size>=minSupport&&
        (!losses||t.w.size/wins>t.l.size/losses))
      .map(t=>({...t,score:((t.w.size+1)/(wins+2)-(t.l.size+1)/(losses+2))*
        (1-1/(t.w.size+1))+.03*Math.min(4,t.rivals.size)}))
      .sort((a,b)=>b.score-a.score||b.w.size-a.w.size).slice(0,max).map(t=>t.card);
  }
  return out;
}
function availability(race,level,catalog){
  const starters=level==='easy'?catalog.starters.filter(([r])=>r===race).map(([,xs])=>new Set(xs)):null;
  return (k,value)=>{
    const names=Array.isArray(value)?value:[value];
    const own=k==='counters'?names.slice(1):names;
    if(own.some(n=>!n||n==='小旅人'||!Object.hasOwn(catalog.cards,n)))return false;
    if(starters&&!starters.some(deck=>own.every(n=>deck.has(n))))return false;
    const meta=catalog.cards[own[0]];
    if(k==='keep')return !!meta.free&&!meta.extra;
    if(k==='play')return !!meta.unit&&!meta.extra;
    if(k==='include')return !meta.extra&&!meta.banned&&meta.limit>0&&
      (meta.race===race||catalog.neutral.includes(meta.race));
    if(k==='pairs')return own.every(n=>catalog.cards[n].unit&&!catalog.cards[n].extra);
    if(k==='chains')return !catalog.cards[own[1]].extra;
    return true;
  };
}
// Repeated AI mistakes only nominate remedies. They never add human wins.
function remedies(level,negative,rows,model,catalog){
  const ai=rows.filter(t=>t.level===level&&t.full);
  if(negative.length<3)return null;
  const rule=tune({...blank(),...risks(negative)},level,ai,model,catalog);
  // Across different opposing races, look for the same missing response
  // in at least three losses. Do not infer missing cards from a lost battle.
  const prefers=new Map();
  if(level!=='easy')for(const row of ai){
    if(row.won||!row.threats?.length)continue;
    for(const name of new Set(row.advice||[]))prefers.set(name,(prefers.get(name)||0)+1);
  }
  rule.include=[...prefers].filter(([,n])=>n>=3).sort((a,b)=>b[1]-a[1]).slice(0,3).map(([name])=>name);
  return has(rule)?rule:null;
}
function clean(rule,usable,support){
  const out={...rule};
  for(const [k,n] of Object.entries(bounds)){
    out[k]=uniq([...(rule[k]||[]),...(support?.[k]||[])].filter(c=>usable(k,c)),n);
  }
  out.matchups=(rule.matchups||[]).map(m=>({...m,
    ...Object.fromEntries(['play','protect','spells'].map(k=>[k,(m[k]||[]).filter(c=>usable(k,c))]))
  })).filter(m=>m.attack||m.play.length||m.spells.length||m.protect.length||m.reserve||m.answers?.length);
  return out;
}
export function plan({race,level,games,samples,negative,rows,model,catalog,current}){
  const wins=samples.filter(x=>x.won).length;
  const full=games>=12&&wins>=3&&samples.length-wins>=3;
  const use=availability(race,level,catalog);
  const positive=games>=3&&wins>=2?positives(samples,level,use,full?3:2):blank();
  const defense=remedies(level,negative,rows,model,catalog);
  const base=full?propose(level,samples,catalog,negative):null;
  const prior={...blank(),...current};
  delete prior.adaptive;
  const alternatives=new Map();
  if(level!=='easy')for(const row of negative)for(const pair of new Set(row.replayPairs||[]))
    alternatives.set(pair,(alternatives.get(pair)||0)+1);
  const replayTargets=[...alternatives].filter(([,n])=>n>=3)
    .sort((a,b)=>b[1]-a[1]).map(([pair])=>JSON.parse(pair))
    .filter(([a,b])=>catalog.cards[a]?.unit&&catalog.cards[b]?.unit).slice(0,3);
  const track=full?'human':has(positive)?'pilot':defense||replayTargets.length?'defense':'waiting';
  const variants=[];
  if(track==='waiting')return {track,variants};
  const reserve=defense?clean(defense,use):null;
  let combined=base?clean(tune(base,level,rows,model,catalog),use,positive):
    {...positive,...(reserve&&{avoid:reserve.avoid,caution:reserve.caution,matchups:reserve.matchups,
      include:uniq([...reserve.include,...positive.include],6)})};
  // No human signal: preserve the approved baseline, experiment only with
  // supported defensive changes.
  if(!base&&!has(positive)&&reserve)combined={...prior,
    avoid:uniq([...reserve.avoid,...prior.avoid],4),caution:uniq([...reserve.caution,...prior.caution],3),
    matchups:uniq([...reserve.matchups,...prior.matchups.filter(m=>!reserve.matchups.some(x=>x.race===m.race))],4),
    include:uniq([...reserve.include,...prior.include],6)};
  const signature=rule=>JSON.stringify({...blank(),...rule});
  const seen=new Set([signature(prior)]);
  function add(key,rule){
    if(!has(rule)||seen.has(signature(rule)))return;
    seen.add(signature(rule));
    variants.push({key,rule:{...rule,adaptive:true}});
  }
  if(replayTargets.length)add('敗局重演改選目標',{...prior,replayTargets});
  add('綜合調整',combined);
  if(has(positive)||base){
    const action={...combined,include:prior.include,matchups:combined.matchups.map(({answers,...m})=>m)};
    add('出牌與站位',action);
    if(level!=='easy'&&combined.include.length){
      add('單卡調整',{...prior,include:combined.include});
    }
    // Compare the same action plan with and without timing constraints,
    // holding deck preferences fixed. Previously two deck variants could
    // add the exact same card to an already tightly constrained deck.
    if(level!=='easy'&&has(action)&&variants.length<4){
      add('時機與連動',{...action,contextual:true});
    }
    if(level!=='easy'&&combined.include.length&&variants.length<4){
      // Try a card that fills a different role before adding already held staples.
      const role=combined.include.filter(n=>!catalog.cards[n].unit&&
        !['法力回收壺','山羊術','魔法反制'].includes(n));
      // The general arm tries the first eligible card. Prefer a different
      // racial spell here rather than testing the same neutral twice.
      const alt=role.slice(1).find(n=>catalog.cards[n].race===race)||role[1];
      if(alt)add('魔法搭配',{...prior,include:uniq([alt,...role,...combined.include],6)});
    }
    if(variants.length<4&&combined.keep.length)add('開局優先',{...prior,keep:combined.keep,
      play:combined.keep,opening:true});
    if(variants.length<4&&(combined.play.length||combined.pairs.length||combined.chains.length)){
      add('單位連動',{...prior,play:combined.play,pairs:combined.pairs,chains:combined.chains});
    }
  }
  if(variants.length<4&&reserve)add('防守與反制',reserve);
  if(level!=='easy'&&variants.length<4&&reserve)add('防守時機',{...reserve,contextual:true});
  // Test new matchup entries separately. A general change may not replace
  // an approved opponent-specific response without a targeted comparison.
  const targets=new Map(),general=[],signatures=new Set([signature(prior)]);
  for(const {key,rule} of variants.slice(0,4)){
    for(const entry of rule.matchups||[]){
      const old=prior.matchups.find(m=>m.race===entry.race);
      if(!targets.has(entry.race)&&JSON.stringify(old)!==JSON.stringify(entry))
        targets.set(entry.race,entry);
    }
    const next={...rule,matchups:prior.matchups};
    if(!next.replayTargets&&prior.replayTargets)next.replayTargets=prior.replayTargets;
    for(const k of ['research','tempo'])if(prior[k])next[k]=prior[k];
    const id=signature({...next,adaptive:undefined});
    if(has(next)&&!signatures.has(id)){general.push({key,rule:next});signatures.add(id)}
  }
  return {track,variants:general,targets:[...targets.values()]};
}

// Video observations are prompts for a controlled experiment, never votes
// for a card or a match result. Preserve the incumbent outside the tested keys.
// Only propose new comparisons. An old result never becomes a win in a new trial.
export function reviewResearch(old,variants){
  const c=old.comparison,net=c?.pairs?(c.candidateWins-c.baseWins)/c.pairs:null;
  let rank,label,arms=variants;
  if(net>=.01){rank=0;label='接近門檻，優先重驗'}
  else if(net>0){rank=1;label='曾有提升，重新比較'}
  else if(old.state==='unchanged'||old.state==='skipped'||old.inactive){
    rank=4;label='沒有有效變化，分開檢查換牌與操作';
    arms=variants.filter(v=>v.key!=='組牌與打法');
  }else{
    rank=net!==null&&net<=-.02?3:2;
    if(rank===3){
      label='明顯退步，排除原方案並拆開測試';
      arms=variants.filter(v=>v.key!==old.variant&&v.key!=='組牌與打法');
    }else{
      label='效果不明，分開比較打法與組牌';
      arms=variants.filter(v=>v.key!=='組牌與打法');
    }
  }
  if(!arms.length)label='缺少不同方案，待補線索';
  return {rank,label,arms};
}

export function videoPlan(lesson,level,catalog,current){
  if(!['normal','hard'].includes(level))return [];
  const prior={...blank(),...current};
  const use=availability(lesson.race,level,catalog);
  const variants=[],seen=new Set([JSON.stringify(prior)]);
  function add(key,patch,flags){
    const rule={...prior,...flags};
    for(const [k,values] of Object.entries(patch)){
      const eligible=values.filter(v=>use(k,v));
      rule[k]=uniq([...eligible,...prior[k]],bounds[k]);
    }
    const sig=JSON.stringify(rule);
    if(seen.has(sig))return;
    seen.add(sig);
    variants.push({key,rule:{...rule,adaptive:true}});
  }
  // Test a complete list independently of the single-card flex experiment.
  const cats=lesson.id==='guide-cats-budget'&&lesson.race==='喵喵賊';
  const deck=cats?{}:{include:lesson.deck};
  const playFlags=cats?{catRelay:true}:{},deckFlags=cats?{catBudget:true}:{};
  add('打法',lesson.tactics,playFlags);
  add('組牌',deck,deckFlags);
  add('組牌與打法',{...deck,...lesson.tactics},{...deckFlags,...playFlags});
  return variants;
}

export function targetedRule(current,entry){
  const rule=current||{...blank(),adaptive:true};
  return {...rule,matchups:[entry,...(rule.matchups||[]).filter(m=>m.race!==entry.race)]};
}

// A connected package, not independent top cards. Mirror matches get only
// one vote per edge. Built-in opening trials fill gaps without inventing wins.
function coreStudy(race,samples,catalog,allowed,round){
  const edges=new Map();
  for(const [i,s] of samples.entries()){
    for(const field of ['pairs','chains'])for(const value of s[field]||[]){
      const [a,b]=JSON.parse(value);
      const source=catalog.cards[a];
      const extra=source?.extra&&!source.banned&&field==='chains'&&
        (source.race===race||catalog.neutral.includes(source.race));
      if(a===b||(!allowed(a)&&!extra)||!allowed(b)||field==='pairs'&&
         (!catalog.cards[a].unit||!catalog.cards[b].unit))continue;
      const key=field+value,row=edges.get(key)||{a,b,field,w:new Set(),l:new Set()};
      (s.won?row.w:row.l).add(s.seq??i);
      edges.set(key,row);
    }
  }
  const supported=[...edges.values()].filter(e=>e.w.size>=2&&e.w.size>e.l.size)
    .sort((x,y)=>y.w.size-x.w.size);
  const names=new Set(),links={pairs:[],chains:[]};
  const attach=({a,b,field})=>{
    names.add(a);names.add(b);
    links[field].push([a,b]);
  };
  if(supported.length)attach(supported[round%supported.length]);
  while(names.size&&names.size<5){
    const edge=supported.find(e=>names.has(e.a)!==names.has(e.b));
    if(!edge)break;
    attach(edge);
  }
  if(names.size<3){
    const hints=OPENINGS[race]?.[round%OPENINGS[race].length]||[];
    const starter=catalog.starters.find(([r])=>r===race)?.[1]||[];
    for(const b of [...hints,...starter]){
      if(names.size>=3)break;
      if(names.has(b)||!allowed(b)||!catalog.cards[b].unit)continue;
      const a=[...names].at(-1);
      if(!a)names.add(b);
      else attach({a,b,field:names.size===1?'pairs':'chains'});
    }
  }
  return {pool:[...names],links};
}

export function researchPlan({race,level,samples=[],negative=[],catalog,current,round=0}){
  if(!['normal','hard'].includes(level))return [];
  const prior={...blank(),...current},variants=[];
  const availabilityForDeck=availability(race,level,catalog);
  const allowed=n=>availabilityForDeck('include',n)&&!catalog.cards[n].god;
  const usage=new Map();
  for(const [i,s] of samples.entries())for(const name of s.include||[]){
    if(!usage.has(name))usage.set(name,new Set());
    usage.get(name).add(s.seq??i);
  }
  // Rotate ties within each budget class, so unseen cards also get a turn.
  const classes=new Map();
  for(const [n,c] of Object.entries(catalog.cards)){
    if(!allowed(n))continue;
    const key=c.unit?(c.free?'free':'tribute'):c.cost;
    if(!classes.has(key))classes.set(key,[]);
    classes.get(key).push(n);
  }
  const pool=[];
  for(const cards of classes.values()){
    const offset=round*2%cards.length;
    const rotated=[...cards.slice(offset),...cards.slice(0,offset)];
    rotated.sort((a,b)=>(usage.get(a)?.size||0)-(usage.get(b)?.size||0));
    pool.push(...rotated.slice(0,2));
  }
  const add=(key,delta)=>{
    const rule={...prior,...delta};
    if(JSON.stringify(rule)!==JSON.stringify(prior))variants.push({key,rule});
  };
  if(!prior.catBudget){
    add('冷門單卡',{research:{kind:'single',pool}});
    add('雙卡與費用配置',{research:{kind:'double',pool}});
  }
  const core=coreStudy(race,samples,catalog,allowed,round);
  if(core.pool.length>=3){
    add('多卡與跨回合連動',{contextual:true,...(!prior.catBudget&&{research:{kind:'core',pool:core.pool}}),
      pairs:uniq([...core.links.pairs,...prior.pairs],5),chains:uniq([...core.links.chains,...prior.chains],5)});
  }
  const clues=failureSummary(negative);
  const shortage=Math.max(clues['防守缺牌']||0,clues['反制缺牌']||0);
  const tempo=shortage>=2&&shortage>=(clues['落後至少 5 分']||0)?'reserve':
    clues['落後至少 5 分']>=2?'rally':round%2?'reserve':'rally';
  add('局勢戰術',{tempo:prior.tempo===tempo?(tempo==='rally'?'reserve':'rally'):tempo});
  return variants;
}

// Live view of consented human observations. No player identifiers or full
// decks. A mirror match counts once, including for the opponent threshold.
export function tacticBook(race,samples,catalog){
  const use=availability(race,'normal',catalog),groups=new Map();
  for(const [i,row] of samples.entries()){
    for(const field of ['keep','pairs','chains','protect','spells','counters']){
      for(const token of row[field]||[]){
        const card=pairFields.has(field)?JSON.parse(token):token;
        if(!use(field,card))continue;
        const own=field==='counters'?[card[1]]:Array.isArray(card)?card:[card];
        if(!own.every(n=>{
          const c=catalog.cards[n];
          return c&&!c.banned&&(c.race===race||catalog.neutral.includes(c.race));
        }))continue;
        const id=JSON.stringify([field,card]);
        const entry=groups.get(id)||{field,card,games:new Set(),wins:new Set(),opponents:new Set()};
        const seq=row.seq??i;
        entry.games.add(seq);
        if(row.won){
          entry.wins.add(seq);
          if(catalog.races.includes(row.opponent))entry.opponents.add(row.opponent);
        }
        groups.set(id,entry);
      }
    }
  }
  return [...groups.values()].map(({field,card,games,wins,opponents})=>
    ({field,card,games:games.size,wins:wins.size,opponents:opponents.size}))
    .filter(x=>x.wins>=3&&x.opponents>=2&&x.wins/x.games>=.6)
    .sort((a,b)=>(b.wins+1)/(b.games+2)-(a.wins+1)/(a.games+2)||b.games-a.games).slice(0,8);
}

// Four challengers share the incumbent's opponents. All hints, even a
// better branch of a replay, still require a fresh ordinary holdout.
export function leaguePlan(input){
  const {race,current,samples,level,catalog,forks}=input;
  if(!['normal','hard'].includes(level)||current?.catBudget)return [];
  const prior={...blank(),...current},book=tacticBook(race,samples||[],catalog);
  const variants=researchPlan(input).filter(v=>['冷門單卡','雙卡與費用配置'].includes(v.key));
  const seen=new Set([prior,...variants.map(v=>v.rule)].map(r=>JSON.stringify(r)));
  function add(key,rule){
    const id=JSON.stringify(rule);
    if(!seen.has(id)){variants.push({key,rule});seen.add(id)}
  }
  const swing=forks&&!forks.errors&&forks.pairs>=12?forks.baseWins-forks.candidateWins:0;
  for(const [i,pool] of STYLE_PACKS.entries()){
    const lead=i?'守勢':'搶攻';
    const rule={...prior,tempo:i?'reserve':'rally',
      attack:(i?-1:1)*(level==='normal'?5:8),
      research:{kind:'single',pool}};
    const anchors=OPENINGS[race][i].filter(n=>catalog.cards[n]?.unit&&!catalog.cards[n].extra);
    rule.play=uniq([...anchors,...prior.play],5);
    if(book.length&&i===0){
      rule.contextual=true;
      for(const {field,card} of book.slice().reverse())rule[field]=uniq([card,...rule[field]],bounds[field]);
    }
    const prefer=swing>=3&&!i||swing<=-3&&i;
    if(prefer)rule.attack+=i?-1:1;
    add(lead+(book.length&&i===0?'與真人戰術':'配牌')+(prefer?' · 重演線索':''),rule);
  }
  return variants;
}

// Only aggregate votes leave this function. Count a full legal human main
// deck once per route, even across replays, skins and extra-zone changes.
export function lineEvidence(race,reports,catalog){
  const routes=new Map();
  const eligible=n=>CORE_CHOICES[n]?.[0]===race&&catalog.cards[n]?.unit;
  for(const r of reports)for(const p of r.mode==='online'?[1,2]:[1]){
    const d=r.decks[p-1];
    if(d?.race!==race)continue;
    const main=Object.entries(d.cards).filter(([n])=>!catalog.cards[n]?.extra).sort(([a],[b])=>a<b?-1:1);
    if(main.reduce((s,[,k])=>s+k,0)!==20)continue;
    const id=JSON.stringify(main);
    const turns=r.events.filter(e=>e.actor===p&&e.turn<=4);
    const units=turns.filter(e=>['play','summon'].includes(e.kind)&&eligible(e.card)&&d.cards[e.card]);
    const aggressive=turns.some(e=>['attackWin','attackLoss'].includes(e.kind));
    for(const [j,a] of units.entries()){
      if(a.turn>3||!catalog.cards[a.card].free)continue;
      const b=units.slice(j+1).find(e=>e.card!==a.card&&e.turn-a.turn<=1);
      if(!b)continue;
      const cards=[a.card,b.card],key=JSON.stringify(cards);
      if(!routes.has(key))routes.set(key,{cards,decks:new Set(),wins:0,attacks:0});
      const row=routes.get(key);
      if(row.decks.has(id))continue;
      row.decks.add(id);row.wins+=Number(r.winner===p);row.attacks+=Number(aggressive);
    }
  }
  return [...routes.values()].filter(r=>r.decks.size>=3)
    .map(({cards,decks,wins,attacks})=>({cards,count:decks.size,wins,attacks}))
    .sort((a,b)=>b.count-a.count||b.wins-a.wins);
}

// One isolated challenger at a time. Other policies must retain all previously
// accepted line changes. A new branch competes against its nearest ancestor.
export function lineProposal({race,current,manual,catalog,evidence,index,round,discover,retry}){
  const groups=OPENINGS[race],n=groups.length;
  const old=current?.lineLab||{},extra=[...(old.extra||[])],edits={...old.edits};
  function fits(parent,cards){
    const forced=[...cards,...(manual?.shared||[]),...(manual?.common||[]),...(manual?.lines[parent]||[])];
    return cards.every(c=>CORE_CHOICES[c]?.[0]===race&&(CORE_CHOICES[c][1]&(1<<parent)))&&
      !manual?.bans.some(pair=>pair.every(c=>forced.includes(c)));
  }
  let parent,sample,cards,pressure;
  if(retry){
    // Rebuild only the interrupted profile on top of today's policy and locks.
    // v201 stored the two cards and stance only in the generated title.
    parent=retry.parent;
    if(!groups[parent])return null;
    if(retry.profile){
      ({cards,pressure}=retry.profile);
    }else if(retry.build===201){
      const [,names,stance]=retry.title.split(' · ');
      cards=names===LINE_NAMES[race][parent]?[]:names.split('＋');
      pressure=stance==='進攻'?1.12:.9;
    }else return null;
    if(!Array.isArray(cards)||cards.length>2||![1.12,.9].includes(pressure)||!fits(parent,cards))return null;
    if(discover){
      if(retry.support<3||cards.length!==2||extra.length>=90||
         [...extra,...Object.values(edits)].some(v=>cards.every(c=>v.cards.includes(c))))return null;
      index=n+extra.length;
    }else{
      index=retry.index;
      if((index<n?index:extra[index-n]?.parent)!==parent)return null;
    }
    sample={count:retry.support};
  }else if(discover){
    for(const row of evidence){
      if(groups.some(line=>row.cards.every(c=>line.includes(c)))||
        [...extra,...Object.values(edits)].some(v=>row.cards.every(c=>v.cards.includes(c))))continue;
      parent=groups.map((line,i)=>({i,score:row.cards.filter(c=>line.includes(c)).length}))
        .filter(x=>fits(x.i,row.cards)).sort((a,b)=>b.score-a.score)[0]?.i;
      if(parent==null)continue;
      sample=row;cards=row.cards;break;
    }
    if(!cards||extra.length>=90)return null;
    index=n+extra.length;
  }else{
    const previous=index<n?edits[index]:extra[index-n];
    parent=index<n?index:previous.parent;
    sample=evidence.find(row=>row.cards.some(c=>groups[parent].includes(c))&&fits(parent,row.cards));
    const pool=groups[parent].filter(c=>catalog.cards[c]?.unit&&fits(parent,[c]));
    const open=pool.filter(c=>catalog.cards[c].free);
    const first=open[round%open.length];
    const follow=pool.filter(c=>c!==first);
    cards=index>=n?previous.cards:sample?.cards||[first,follow[round%follow.length]].filter(Boolean);
    if(!fits(parent,cards))return null;
    if(index>=n)sample=evidence.find(row=>row.cards.every((v,i)=>v===cards[i]));
    if(previous)pressure=previous.pressure>1?.9:1.12;
  }
  pressure??=(sample?sample.attacks*2>=sample.count:round%2===0)?1.12:.9;
  const profile={parent,cards,pressure};
  if(index<n)edits[index]=profile;else extra[index-n]=profile;
  const title=(discover?'新流派':'流派優化')+' · '+(cards.join('＋')||LINE_NAMES[race][parent])+(pressure>1?' · 進攻':' · 守勢');
  if(retry&&title!==retry.title)return null;
  const variant={key:title,rule:{...blank(),...current,lineLab:{edits,extra}}};
  return {variant,test:{index,parent,baseIndex:discover?parent:index,discover,title,support:sample?.count||0,
    profile,...(retry&&{retryOf:retry.at})}};
}
