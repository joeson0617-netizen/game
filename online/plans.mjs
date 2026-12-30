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

export function researchPlan({race,level,samples=[],negative=[],catalog,current,round=0,weak=false}){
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

  if(weak){
    // Keep support and opponent-diversity checks from tacticBook. Do not
    // overwrite the incumbent, even when a recent losing streak is large.
    const book=tacticBook(race,samples,catalog);
    const delta={contextual:true,tempo};
    for(const {field,card} of book.slice().reverse())
      delta[field]=uniq([card,...(delta[field]||prior[field])],bounds[field]);
    if(book.length)add('近期真人連動與敗局調整',delta);
  }
  if(variants.length<4)add('局勢戰術',{tempo:prior.tempo===tempo?(tempo==='rally'?'reserve':'rally'):tempo});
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
// compile-club-v214.mjs，僅供既有流派產生待測方案，不能當成真人實戰或新流派證據。
const clubPairs={
  "植物園":[[],[]],
  "勇者公會":[[["小魔寶箱","這個怪物",3,1],["小魔寶箱","揹著牢籠的巨魔",3,1],["小魔寶箱","公平勇者",3,1]],[["小魔寶箱","揹著牢籠的巨魔",3,1],["公平勇者","揹著牢籠的巨魔",3,1],["藥水NPC","揹著牢籠的巨魔",3,1]],[["公平勇者","這個怪物",3,1],["小魔寶箱","公平勇者",3,1],["藥水NPC","小魔寶箱",3,1]],[["藥水NPC","小魔寶箱",3,1],["藥水NPC","這個怪物",3,1],["藥水NPC","揹著牢籠的巨魔",3,1]]],
  "馬戲團":[[["喵草","馬戲團團長",4,1],["火圈巨熊","馬戲團團長",3,1],["鐵桶猴子","馬戲團團長",3,1]],[["喵草","興奮噁心的觀眾",3,1],["火圈巨熊","興奮噁心的觀眾",3,1],["馬戲團好夥伴","興奮噁心的觀眾",3,1]],[["火圈巨熊","馬戲團好夥伴",3,1],["喵草","馬戲團深夜小丑",4,1],["喵草","馬戲團好夥伴",3,1]]],
  "歡樂島":[[["女王石","好大雞排",3,1],["刈包","好大雞排",3,1],["沒花鹿","刈包",2,1]],[["西小弟","萬字大叔",1,0],["西小弟","詐胡牌",1,0],["西小弟","東大哥",1,0]],[["紅中哥","萬字大叔",1,0],["紅中哥","詐胡牌",1,0],["紅中哥","龍虎派師姐",1,0]]],
  "虛擬世界":[[["做夢冒險者","闆娘助手",4,-1],["闆娘追隨者","女武神",4,1],["闆娘助手","闆娘追隨者",4,-1]],[["小骨灰","迷你骨灰",6,0],["小骨灰","亡靈病患兄弟",6,0],["小骨灰","亡靈護士長",6,0]]],
  "碳碳族":[[["大樹","吹碳子",1,1],["大樹","吸管接龍",1,1],["大樹","旅人電動車",1,1]],[["大樹","綠碳子",1,1],["大樹","吹碳子",1,1],["大樹","吸管接龍",1,1]]],
  "發電獸":[[["風力發電獸","地熱發電獸",2,1],["風力發電獸","-2度C 冷氣旅人",2,1],["碳排放收集獸","天然氣發電獸",1,1]],[["碳排放收集獸","燃油發電獸",4,1],["碳排放收集獸","燃煤發電獸",3,0],["碳排放收集獸","核能發電獸",2,0]]],
  "妖怪村莊":[[["牆壁妖怪","九尾妖狐",5,0],["雨傘妖怪","九尾妖狐",5,0],["長脖子的女人","九尾妖狐",5,0]],[["牆壁妖怪","雨傘妖怪",7,-1],["牆壁妖怪","雪女",8,-1],["牆壁妖怪","長脖子的女人",7,-1]]],
  "山羊族":[[["飛天山羊","魔法山羊",2,1],["盜版山羊","魔法山羊",2,1],["黑山羊","魔法山羊",2,1]],[["紅山羊","魔法山羊",1,1],["紅山羊","呆山羊",1,1],["紅山羊","黑山羊",1,1]]],
  "蒸汽世界":[[["小烏鴉","蒸汽半械人",2,1],["黑暗道具 充能增幅器","蒸汽半械人",2,1],["維修員 阿莫德","蒸汽半械人",2,1]],[["黑暗道具 充能增幅器","維修員 阿莫德",2,1],["維修員 阿莫德","黑暗商人 皮皮",2,1],["維修員 阿莫德","蒸汽半械人",2,1]]],
  "骷髏人":[[["除屍雞","炸骷",3,0],["炸骷","老骷",3,0],["炸骷","骷妖",2,1]],[["除屍雞","惡靈幫騎士",1,-1],["炸骷","惡靈幫騎士",1,-1],["惡靈幫騎士","饒舌骷",1,-1]],[["除屍雞","迷你骷",2,1],["炸骷","迷你骷",2,1],["除屍雞","骷髏頭",1,0]]],
  "機械軍團":[[["X-200","人口安全局審查員",1,1],["抗性機器人","人口安全局審查員",1,1],["磁場搗亂機","人口安全局審查員",1,1]],[["鋼鐵哥","X-200",3,1],["X-200","抗性機器人",3,1],["X-200","磁場搗亂機",3,1]],[["鋼鐵哥","X-200",3,1],["鋼鐵哥","抗性機器人",3,1],["X-200","抗性機器人",3,1]]],
  "甜點王國":[[["水晶糖","千層派",3,1],["巧克大力士","千層派",2,1],["麻鼠","千層派",2,1]],[["小熊軟糖","大熊軟糖",5,1],["小熊軟糖","水晶糖",3,1],["幻影軟糖","科學怪薑餅人",2,1]]],
  "獸人":[[["女獸人 卡煞","符咒獸人",2,1],["女獸人 卡煞","獸人弓箭手",2,1],["符咒獸人","獸人血戰幫 嗜血獸人",1,1]],[["找不到飛斧的飛斧獸人","委託者 戴比",2,1],["找不到飛斧的飛斧獸人","獸人爺爺",2,1],["符咒獸人","獸人武器商",1,1]],[["符咒獸人","獸人爺爺",3,1],["女獸人 卡煞","符咒獸人",2,1],["獸人弓箭手","符咒獸人",2,1]]],
  "喵喵賊":[[["喵女","虎老大",5,-1],["喵女","次元突擊喵",5,-1],["喵女","老喵",4,-1]],[["喵女","虎老大",5,-1],["騎士喵","導遊喵",4,-1],["喵女","次元突擊喵",5,-1]],[["幽靈喵","醫療喵",4,-1],["喵女","老喵",4,-1],["幽靈喵","黑喵",4,-1]],[["靴喵","導遊喵",1,-1],["靴喵","忍喵",1,-1],["靴喵","騎士喵",1,-1]]],
  "特殊旅人":[[["機械旅人","惡魔旅人",3,1],["旅店常客","樹葉旅人",2,1],["旅店常客","惡魔旅人",2,1]],[["機械旅人","惡魔旅人",3,1],["旅店常客","革命旅人",2,1],["旅店常客","樹葉旅人",2,1]],[["機械旅人","惡魔旅人",3,1],["旅店常客","惡魔旅人",2,1],["泡澡旅人","惡魔旅人",2,1]]],
  "進化野人":[[["學會做盾牌的野人","學會做長矛的野人",6,-1],["學會投資的野人","學會做長矛的野人",5,-1],["學會戰術的野人","學會做長矛的野人",5,-1]],[["超級賽野人","超級賽野人II",5,0],["超級賽野人","智慧野人",4,-1],["超級賽野人","巨大野人",4,-1]],[["超級賽野人","寶寶野人",2,1],["寶寶野人","超級賽野人II",2,1],["寶寶野人","智慧野人",2,1]],[["寶寶野人","神父野人",1,1],["寶寶野人","野人傳教士",1,1],["寶寶野人","打造神殿的野人",1,1]]],
  "藝術品":[[["拿波崙","尿尿小男童",4,0],["牆壁上的香蕉","尿尿小男童",4,0],["尿尿小男童","梵老爹",3,-1]],[["牆壁上的香蕉","大鵰 像",11,-1],["牆壁上的香蕉","最後的早餐",9,-1],["牆壁上的香蕉","沉思的男人",8,-1]],[["牆壁上的香蕉","大鵰 像",11,-1],["牆壁上的香蕉","沉思的男人",8,-1],["牆壁上的香蕉","頸部痠痛的女人",8,-1]]],
  "妖精":[[["風流妖精","妖精女王 梅瑟琳",3,-1],["妖精女孩 小英","妖精女王 梅瑟琳",3,-1],["妖精戰士長 葛登","妖精女王 梅瑟琳",2,-1]],[["黑妖精女王護衛隊","黑妖精長老 奧爾",1,-1],["黑妖精女王護衛隊","黑妖精貪婪者 絲娜",1,-1],["黑妖精女王護衛隊","黑妖精女王 莫拉娜",1,-1]],[["風流妖精","妖精司令 艾文",3,-1],["妖精女孩 小英","妖精司令 艾文",3,-1],["淨化老妖精","妖精司令 艾文",2,0]]]
};
export function clubCandidates(race,parent,catalog){
  return (clubPairs[race]?.[parent]||[]).filter(([a,b])=>catalog.cards[a]?.free&&
    [a,b].every(n=>catalog.cards[n]?.unit&&!catalog.cards[n].extra&&!catalog.cards[n].banned&&
      CORE_CHOICES[n]?.[0]===race&&(CORE_CHOICES[n][1]&(1<<parent))))
    .map(([a,b,count,bias])=>({cards:[a,b],count,bias,source:'club'}));
}
// Only main-deck anchors become pins. Extra summons can occur between two
// anchors (e.g. the Count reviving bombs), but never vote for a main-deck slot.
const lineStages={opening:'開局',middle:'第 5 回合起',countdown:'倒數'};
const stageOf=e=>e.countdown?'countdown':e.turn<=4?'opening':'middle';
export function lineEvidence(race,reports,catalog){
  const routes=new Map();
  for(const r of reports)for(const p of r.mode==='online'?[1,2]:[1]){
    const d=r.decks[p-1];
    if(r.source==='review'||d?.race!==race)continue;
    const main=Object.entries(d.cards).filter(([n])=>!catalog.cards[n]?.extra).sort(([a],[b])=>a<b?-1:1);
    if(main.reduce((s,[,k])=>s+k,0)!==20)continue;
    const id=JSON.stringify(main),attack=new Set(),seen=new Set();
    let last,unit;
    function pair(a,b){
      if(!a||a.card===b.card||b.turn-a.turn>1)return;
      const cards=[a.card,b.card];
      if(!cards.some(n=>CORE_CHOICES[n][0]===race&&catalog.cards[n].unit))return;
      // The payoff determines the window, including a turn 4 → 5 transition.
      const stage=stageOf(b),key=JSON.stringify([stage,...cards]);
      if(!routes.has(key))routes.set(key,{stage,cards,decks:new Set(),wins:0,attacks:0});
      seen.add(routes.get(key));
    }
    for(const e of r.events){
      if(e.actor!==p)continue;
      if(e.kind==='attackWin'||e.kind==='attackLoss')attack.add(stageOf(e));
      if(!['play','summon','spell','effect'].includes(e.kind)||!d.cards[e.card])continue;
      const c=catalog.cards[e.card],owner=CORE_CHOICES[e.card]?.[0];
      if(!c||c.extra||c.banned||c.god||!(owner===race||owner===''&&!c.unit))continue;
      // Keep the unit-to-unit track even when a spell is played in between.
      if(c.unit&&(e.kind==='play'||e.kind==='summon')){
        if(unit!==last)pair(unit,e);
        unit=e;
      }
      pair(last,e);
      last=e;
    }
    for(const row of seen){
      if(row.decks.has(id))continue;
      row.decks.add(id);row.wins+=Number(r.winner===p);row.attacks+=Number(attack.has(row.stage));
    }
  }
  return [...routes.values()].filter(r=>r.decks.size>=3)
    .map(({cards,stage,decks,wins,attacks})=>({cards,stage,count:decks.size,wins,attacks}))
    .sort((a,b)=>b.count-a.count||b.wins-a.wins);
}

// One isolated challenger at a time. Other policies must retain all previously
// accepted line changes. A new branch competes against its nearest ancestor.
// 第一次及每三輪的內建單卡對照。來源是本機牌表檢視，絕不當作玩家證據。
// 必須通過牌表實變、初選和獨立留出驗證，才會儲存到 lineLab。
export const LINE_SWAPS={
  '魔法羊群':['大雷擊','山羊術'],'恐怖錄影帶':['前線號角','山羊術'],'獻祭移位':['前線號角','山羊術'],
  '三元麻將':['魔法炸彈客','糖葫蘆小童'],'混合機械':['機械大豬','星兔浪人號-S'],
  '惡靈幫除外':['大骷','墓地運輸者 凱拉'],'牡羊封鎖':['魔化森林妖精','妖精前線指揮家'],
  '醉拳蘑菇':['山賊 詐欺師','金幣蘑菇'],'觀眾上靶':['直排輪布偶裝熊熊','馬戲團深夜小丑'],
  '樂園回召':['黃金旅人','山羊勇者 魔羯座'],'玩具店偷襲':['騎士喵','喵喵球'],
  '雙線偷襲':['幽靈喵','保喵'],'騎士追擊':['幽靈喵','魔拳喵喵'],'星兔戰線':['旅人車車','星兔英雄號-H']
};
function swapProposal({race,index,current,manual,retry}){
  const name=LINE_NAMES[race][index],swap=LINE_SWAPS[name];
  const old=current?.lineLab,prior=old?.edits?.[index];
  if(!swap||prior?.swap)return null;
  const [out,add]=swap;
  // Some personalities use an alternate at the same mana cost.
  const alternate=add==='山羊術'?(out==='大雷擊'?'復活術':'復原魔法'):null;
  const pinned=[...OPENINGS[race][index],...(manual?.shared||[]),...(manual?.common||[]),
    ...(manual?.lines?.[index]||[]),...(prior?.cards||[])];
  if(pinned.includes(out)||pinned.includes(add)||manual?.bans.some(pair=>pair.every(c=>pinned.includes(c)||c===add)))return null;
  const profile={parent:index,cards:prior?.cards||[],pressure:prior?.pressure||1,...(prior?.stage&&{stage:prior.stage}),swap,...(alternate&&{alternate}),...(prior&&{prior})};
  const title='單卡驗證 · '+name+' · '+out+(alternate?'／'+alternate:'')+' → '+add;
  if(retry&&(retry.title!==title||JSON.stringify(retry.profile)!==JSON.stringify(profile)))return null;
  const lineLab={edits:{...old?.edits,[index]:profile},extra:old?.extra||[]};
  return {variant:{key:title,rule:{...blank(),...current,lineLab}},
    test:{index,parent:index,baseIndex:index,discover:false,title,support:0,profile,source:'swap',...(retry&&{retryOf:retry.at})}};
}
export function lineProposal({race,current,manual,catalog,evidence,index,round,discover,retry,review=false}){
  let sourceRound=round;
  if(!discover&&(retry?.profile?.swap||!retry&&review)){
    const swap=swapProposal({race,index:retry?.index??index,current,manual,retry});
    if(retry||swap&&round%3===0)return swap;
    // Reserved single-card rounds must not always consume the same time window.
    if(swap)sourceRound-=Math.ceil(round/3);
  }
  const groups=OPENINGS[race],n=groups.length;
  const old=current?.lineLab||{},extra=[...(old.extra||[])],edits={...old.edits};
  function fits(parent,cards){
    const forced=new Set([...cards,...(manual?.shared||[]),...(manual?.common||[]),...(manual?.lines?.[parent]||[])]);
    const hasUnit=cards.some(n=>CORE_CHOICES[n]?.[0]===race&&catalog.cards[n]?.unit);
    return cards.every(c=>{
      const [owner,mask]=CORE_CHOICES[c]||[];
      return (owner===race||owner===''&&hasUnit&&!catalog.cards[c]?.unit)&&(mask&(1<<parent));
    })&&[...forced].reduce((sum,n)=>sum+(CORE_CHOICES[n]?.[2]??Infinity),0)<=15&&
      !manual?.bans.some(pair=>pair.every(c=>forced.has(c)));
  }
  let parent,sample,cards,pressure,stage;
  if(retry){
    // Rebuild only the interrupted profile on top of today's policy and locks.
    // v201 stored the two cards and stance only in the generated title.
    parent=retry.parent;
    if(!groups[parent])return null;
    if(retry.profile){
      ({cards,pressure,stage}=retry.profile);
      if(stage&&!Object.hasOwn(lineStages,stage))return null;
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
    sample={count:retry.support,source:retry.source};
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
    // 真人對局有實際出牌順序，社團只有主牌共現與攻略傾向，分開輪試、絕不合計票數。
    const live=evidence.filter(row=>row.cards.some(c=>groups[parent].includes(c))&&fits(parent,row.cards));
    const club=clubCandidates(race,parent,catalog).filter(row=>fits(parent,row.cards));
    // Rotate time windows independently so frequent openings cannot starve finishes.
    const sources=[...Object.keys(lineStages).map(stage=>live.filter(r=>r.stage===stage)),
      live.filter(r=>!r.stage),club].filter(rows=>rows.length);
    if(sources.length){
      const rows=sources[sourceRound%sources.length];
      sample=rows[Math.floor(sourceRound/sources.length)%rows.length];
    }
    const pool=groups[parent].filter(c=>catalog.cards[c]?.unit&&fits(parent,[c]));
    const open=pool.filter(c=>catalog.cards[c].free);
    const first=open[round%open.length];
    const follow=pool.filter(c=>c!==first);
    cards=index>=n?previous.cards:sample?.cards||[first,follow[round%follow.length]].filter(Boolean);
    if(!fits(parent,cards))return null;
    if(index>=n){
      stage=previous.stage;
      sample=evidence.find(row=>row.stage===stage&&row.cards.every((v,i)=>v===cards[i]));
    }
    if(previous&&previous.stage===(stage||sample?.stage)&&cards.join('|')===previous.cards.join('|'))pressure=previous.pressure>1?.9:1.12;
  }
  const aggressive=sample?.source==='club'?(sample.bias?sample.bias>0:round%2===0):
    sample?sample.attacks*2>=sample.count:round%2===0;
  pressure??=aggressive?1.12:.9;
  stage??=sample?.stage;
  const profile={parent,cards,pressure,...(stage&&{stage})};
  if(index<n)edits[index]=profile;else extra[index-n]=profile;
  const title=(discover?'新流派':'流派優化')+' · '+(cards.join('＋')||LINE_NAMES[race][parent])+(pressure>1?' · 進攻':' · 守勢')+(stage?' · '+lineStages[stage]:'');
  if(retry&&title!==retry.title)return null;
  const variant={key:title,rule:{...blank(),...current,lineLab:{edits,extra}}};
  return {variant,test:{index,parent,baseIndex:discover?parent:index,discover,title,support:sample?.count||0,
    profile,...(sample?.source==='club'&&{source:'club'}),...(retry&&{retryOf:retry.at})}};
}

// Compact player evidence. No actor identity, opponent, timeline, deck ID or
// complete list leaves this function. Weight a repeated list only once for slots.
const clubFormations={"植物園":[[],[]],"勇者公會":[["藥水NPC","這個怪物","揹著牢籠的巨魔","公平勇者","魔法炸彈客","光榮回歸"],["藥水NPC","小魔寶箱","這個怪物","魔族四天王 賢者","公平勇者","魔法炸彈客"],["小魔寶箱","這個怪物","揹著牢籠的巨魔","魔族四天王 賢者","魔法炸彈客","法力回收壺"],["小魔寶箱","這個怪物","揹著牢籠的巨魔","魔族四天王 賢者","公平勇者","魔法炸彈客"]],"馬戲團":[["馬戲團深夜小丑","喵草","表演還沒結束","飛機大砲","興奮噁心的觀眾","火圈巨熊"],["馬戲團深夜小丑","喵草","火圈巨熊","鐵桶猴子","馬戲團團長","直排輪布偶裝熊熊"],["喵草","馬戲團團長","表演還沒結束","飛機大砲","興奮噁心的觀眾","火圈巨熊"]],"歡樂島":[["魔法炸彈客","山羊術","旺來酥","女王石","刈包","法術保護"],["魔法炸彈客","和平巨人","招魂","山羊術"],[]],"虛擬世界":[["山羊術","虛擬酒館","法力回收壺","魔法炸彈客","法術保護","闆娘追隨者"],["迷你骨灰","復活的亡靈蘑菇","亡靈護士","大骨灰","亡靈醫院院長","亡靈醫院"]],"碳碳族":[[],[]],"發電獸":[["魔法炸彈客","地熱發電獸","-2度C 冷氣旅人","燃油發電獸","碳排放收集獸","生質能發電獸"],["魔法炸彈客","燃油發電獸","-2度C 冷氣旅人","招魂","盾牌人偶","法力回收壺"]],"妖怪村莊":[["雪女","雨傘妖怪","牆壁妖怪","土蜘蛛","長脖子的女人","山羊術"],["雪女","雨傘妖怪","山羊術","終極無效化","座敷童子","九尾妖狐"]],"山羊族":[["飛天山羊","羊商人","盜版山羊","黑山羊","幽靈山羊","恐怖稻草人"],[]],"蒸汽世界":[["魔法炸彈客","黑暗商人 皮皮","黑暗道具 充能增幅器","維修員 阿莫德","招魂","山羊術"],["黑暗道具 充能增幅器","魔法炸彈客","黑暗商人 皮皮","蒸汽半械人","招魂","山羊術"]],"骷髏人":[["除屍雞","老骷","瘋狂粉絲","招魂","山羊術","迷你骷"],["除屍雞","炸骷","老骷","瘋狂粉絲","招魂","山羊術"],["除屍雞","老骷","炸骷","死亡馬車","骷妖","瘋狂粉絲"]],"機械軍團":[[],["抗性機器人","磁場搗亂機","鋼鐵哥","緊急維修廠","恐怖的垃圾收藏家","盾牌人偶"],["抗性機器人","磁場搗亂機","機械師 瑪琪","緊急維修廠","恐怖的垃圾收藏家","盾牌人偶"]],"甜點王國":[["魔法炸彈客","法術保護","法力回收壺","糖果拳","水晶糖","巧克大力士"],["法力回收壺","糖果拳","魔法炸彈客","法術保護","招魂","水晶糖"]],"獸人":[["獸人弓箭手","符咒獸人","魔法炸彈客","肌肉魔法","法術保護","魔抗鐵拳"],["魔法炸彈客","法術保護","武器繳納","委託者 戴比","符咒獸人","獸人爺爺"],["魔法炸彈客","法術保護","武器繳納","獸人爺爺","符咒獸人的符咒帽","委託者 戴比"]],"喵喵賊":[["終極無效化","法力回收壺","老喵","醫療喵","黑喵","叮噹喵"],["次元突擊喵","虎老大","法力回收壺","終極無效化","老喵","醫療喵"],["終極無效化","醫療喵","黑喵","魔法反制","法力回收壺","次元突擊喵"],["山羊術","魔法炸彈客","法力回收壺","喵女","次元突擊喵","騎士喵"]],"特殊旅人":[["惡魔旅人","法力回收壺","法術保護","山羊術","小陷阱","樹葉旅人"],["惡魔旅人","法力回收壺","法術保護","樹葉旅人","旅人紀念碑","泡澡旅人"],["山羊術","法術保護","法力回收壺","魔法炸彈客","招魂","觀光阿姨"]],"進化野人":[["法術保護","學會做盾牌的野人","山羊術","智慧野人","巨大野人","超級賽野人"],["法術保護","山羊術","智慧野人","巨大野人","學會做長矛的野人","學會做盾牌的野人"],["法術保護","魔法炸彈客","魔法反制","山羊術","超級賽野人","超級賽野人II"],[]],"藝術品":[["牆壁上的香蕉","大鵰 像","魔法炸彈客","觀光阿姨","梵老爹","拿波崙"],["魔法炸彈客","大鵰 像","觀光阿姨","星空","梵老爹","沉思的男人"],["牆壁上的香蕉","魔法炸彈客","觀光阿姨","梵老爹","最後的早餐","萌娜麗莎的大笑"]],"妖精":[["奇異妖精","妖精司令 艾文","妖精女孩 小英","風流妖精","終極無效化","守墓黑妖精 薩德"],[],["觀光阿姨","魔法炸彈客","奇異妖精","妖精女王 梅瑟琳","妖精女孩 小英","風流妖精"]]};
export function rosterPlan({race,index},reports,catalog){
  const signature=OPENINGS[race][index],community=clubFormations[race]?.[index]||[];
  const main=n=>{
    const c=catalog.cards[n],id=CORE_CHOICES[n];
    return c&&!c.extra&&!c.banned&&id&&(!id[0]||id[0]===race)&&!!(id[1]&(1<<index));
  };
  const votes=new Map(),sequences=new Map(),decks=new Set();
  let games=0;
  for(const report of reports){
    const counted=new Set(),moves=new Set(),seen=new Set();
    for(const actor of report.mode==='online'?[1,2]:[1])vote(report,actor,counted,moves,seen);
    if(counted.size)games++;
  }
  function vote(report,actor,counted,moves,seen){
    const d=report.decks[actor-1];
    if(report.source==='review'||d?.race!==race)return;
    const cards=Object.keys(d.cards).filter(n=>!catalog.cards[n]?.extra).sort();
    const fit=signature.filter(n=>d.cards[n]).length;
    if(fit<Math.min(2,signature.length)||cards.reduce((v,n)=>v+d.cards[n],0)!==20)return;
    const id=JSON.stringify(cards.map(n=>[n,d.cards[n]]));
    const used=new Set(),window=[];
    for(const e of report.events){
      if(e.actor!==actor||!['play','summon','effect','spell','counter'].includes(e.kind)||
         !d.cards[e.card]||!main(e.card))continue;
      used.add(e.card);
      if(window.at(-1)?.card===e.card)continue;
      window.push(e);
      while(window.length>3||window[0].turn<e.turn-4)window.shift();
      if(window.length<2||new Set(window.map(x=>x.card)).size!==window.length||
         !catalog.cards[window[0].card].unit)continue;
      const steps=window.map(x=>x.card),stage=stageOf(e),key=JSON.stringify([stage,steps]);
      if(seen.has(key))continue;
      seen.add(key);
      const xs=sequences.get(key)||{steps,stage,count:0,wins:0};
      xs.count++;xs.wins+=Number(report.winner===actor);sequences.set(key,xs);
    }
    for(const n of cards){
      if(!main(n)||signature.includes(n))continue;
      const v=votes.get(n)||{name:n,count:0,fit:0,used:0,wins:0};
      if(!decks.has(id))v.fit+=fit;
      if(!counted.has(n)){v.count++;counted.add(n)}
      if(used.has(n)&&!moves.has(n)){v.used++;moves.add(n)}
      v.wins+=Number(used.has(n)&&report.winner===actor);
      votes.set(n,v);
    }
    decks.add(id);
  }
  const rank=v=>v.fit+Math.min(6,v.used+v.wins)+Number(community.includes(v.name))*3;
  const picks=[...votes.values()].filter(v=>v.count>=3).sort((a,b)=>rank(b)-rank(a)).slice(0,5).map(v=>v.name);
  const weight=x=>(x.count+x.wins)*x.steps.length;
  const route=[...sequences.values()].filter(x=>x.count>=3).sort((a,b)=>weight(b)-weight(a))[0];
  const guild=race==='勇者公會'&&index===2;
  // The guild's two token engines are complementary. Retain counter slots
  // from the current opponent-aware list instead of publishing a player list.
  const pack=guild?['小魔隊長','小魔護士','葉靈訓練師 米兒','魔族四天王 賢者','睡眠反擊拳','削弱藥水']:[];
  const steps=route?.steps||signature.slice(0,3);
  const cards=[...new Set([...pack,...steps.filter(n=>!signature.includes(n)),...picks,...community])]
    .filter(main).slice(0,8);
  return {formation:{cards,steps,stage:route?.stage||'any'},games,lists:decks.size,club:community.length};
}

// Preserve the v233 guild candidate and the composition of any incumbent.
// A layout-only comparison must use the same underlying locks and card order.
export function rosterVariants(t,proposal,current){
  const {formation}=proposal;
  if(t.race==='勇者公會'&&t.index===2)return [{key:'玩家連動與混合配牌',formation}];
  const layout=current?.layout|| (current?'legacy':'keep');
  return [
    {key:'原配牌＋流派連動',formation:{...formation,linePlan:234,layout,cards:current?.cards||[]}},
    {key:'混合配牌＋流派連動',formation:{...formation,linePlan:234,layout:'mix'}}
  ];
}
