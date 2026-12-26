// Only humans supply positive examples. Observed combat and counter outcomes
// provide a separate risk estimate. Repeated actions in one match get one vote.
export const levels=['easy','normal','hard'];
export const TRIAL_PAIRS=512;
const ones=xs=>[...new Set(xs)].filter(Boolean);
const pair=(a,b)=>JSON.stringify([a,b]);

// A counter declaration can itself be negated, or fail to pay its cost. Only
// a resolved counter is evidence of a failed spell, even in historical reports.
export function failures(report,p){
  const failed=[];
  for(const e of report.events){
    if(!e.card||!e.target)continue;
    if(e.actor===p&&e.kind==='attackLoss')failed.push(['loss',e.card,e.target,e.turn]);
    if(e.actor===3-p&&e.kind==='counterHit')failed.push(['counter',e.target,e.card,e.turn]);
  }
  return failed;
}

function outcomes(report,p){
  const lost=[],wins=[],countered=[],casts=[];
  for(const [kind,card,target] of failures(report,p)){
    (kind==='loss'?lost:countered).push(pair(card,target));
    if(kind==='counter')casts.push(card);
  }
  for(const e of report.events){
    if(e.actor!==p||!e.card)continue;
    if(e.kind==='attackWin'&&e.target)wins.push(pair(e.card,e.target));
    // v111 and earlier have no counter resolution event. Their casts cannot
    // be treated as successful when computing the denominator for v112.
    if(e.kind==='spell'&&(report.build==null||report.build>=112))casts.push(e.card);
  }
  return {losses:ones(lost),wins:ones(wins),countered:ones(countered),casts:ones(casts)};
}

// One opportunity per finished solo loss and pair. A recorded alternative is
// a hypothesis about this exchange only, never a win in the training set.
export function replayPairs(report){
  if(report.mode!=='solo'||report.winner!==1)return [];
  const found=new Set();
  for(const t of report.replays||[]){
    const o=t.outcome;
    if(o.win||o.card!==t.card||o.target!==t.target||o.to!==t.to)continue;
    const choice=t.options.slice(1).filter(x=>x.from&&x.win&&x.score>0&&x.to!==t.to)
      .sort((a,b)=>b.score-a.score)[0];
    if(!choice)continue;
    const card=(p,k)=>t.board.find(([side,key])=>side===p&&key===k)?.[2];
    const a=card(2,choice.from),b=card(1,choice.to);
    if(a&&b&&b!==t.target)found.add(pair(a,b));
  }
  return [...found];
}

// 同難度、AI 種族、對手種族、先後手逐層配對。最近兩個有樣本的版本只作警示，
// 不以真人勝率直接撤銷或採用策略。輸入只含已授權單機的彙總欄位。
export function humanTrends(rows,build){
  const groups=new Map(),totals=new Map();
  for(const r of rows){
    const key=r.level+'|'+r.race;
    const group=groups.get(key)||new Map();groups.set(key,group);
    const versions=group.get(r.build)||new Map();group.set(r.build,versions);
    const stratum=r.enemy+'|'+r.first;
    const cell=versions.get(stratum)||{n:0,w:0};versions.set(stratum,cell);
    cell.n++;cell.w+=r.win;
    const id=r.build+'|'+r.level;
    const total=totals.get(id)||{build:r.build,level:r.level,n:0,w:0,first:0,firstWins:0};
    totals.set(id,total);total.n++;total.w+=r.win;
    if(r.first===2){total.first++;total.firstWins+=r.win;}
  }
  const comparisons=[];
  for(const [key,versions] of groups){
    const current=versions.get(build),previous=Math.max(...[...versions.keys()].filter(b=>b<build));
    if(!current||!Number.isFinite(previous))continue;
    let n=0,old=0,now=0;
    for(const [id,r] of current){
      const before=versions.get(previous)?.get(id);
      if(!before)continue;
      const weight=Math.min(r.n,before.n);
      old+=weight*before.w/before.n;now+=weight*r.w/r.n;n+=weight;
    }
    if(!n)continue;
    const delta=(now-old)/n;
    // Conservative lower bound on sample size and a two-proportion screen.
    const pooled=(old+now)/(2*n);
    const alert=n>=12&&delta<=-.10&&-delta>=1.96*Math.sqrt(2*pooled*(1-pooled)/n);
    comparisons.push({key,previous,n,delta,alert});
  }
  return {versions:[...totals.values()].sort((a,b)=>b.build-a.build||levels.indexOf(a.level)-levels.indexOf(b.level)),
    comparisons:comparisons.sort((a,b)=>Number(b.alert)-Number(a.alert)||a.delta-b.delta)};
}

// Learn a bounded style from repeated public moves, not individual deck lists.
export function imitatePlayers(rows){
  const samples=[...new Map(rows.map(r=>[r.seq,r])).values()];
  if(samples.length<3)return null;
  function common(field,limit){
    const count=new Map();
    for(const row of samples)for(const name of new Set(row[field]||[]))
      if(name!=='小旅人')count.set(name,(count.get(name)||0)+1);
    return [...count].filter(([,n])=>n>=Math.max(3,Math.ceil(samples.length*.2)))
      .sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,limit).map(([name])=>name);
  }
  const pace=samples.reduce((v,r)=>v+Math.sign((r.attacks||0)-(r.arrange||0)),0);
  const rule={play:common('play',4),keep:common('keep',3),spells:common('spells',3),
    protect:common('protect',3),include:common('include',5),attack:Math.round(8*pace/samples.length)};
  return Object.values(rule).some(x=>x?.length)?rule:null;
}

// Solo/adventure only. A simulated alternative may strengthen a repeated,
// observed loss. It can never supply an extra sample or become an action label.
export function setbacks(report){
  if(report.mode==='online')return {losses:[],wins:[],countered:[],casts:[],safer:[]};
  const data=outcomes(report,2),safer=[];
  for(const replay of report.replays||[]){
    const result=replay.outcome;
    if(result?.win!==false||!result.target||!result.card)continue;
    if(!report.events.some(e=>e.actor===2&&e.kind==='attackLoss'&&e.turn===result.turn&&
      e.card===result.card&&e.target===result.target))continue;
    // A transfer may change the final defender. Learn the actual combat pair,
    // and compare alternative declarations with the original selection.
    if(replay.options?.some(o=>o.win&&o.score>0&&o.from&&o.to&&
      (o.from!==replay.from||o.to!==replay.to)))safer.push(pair(result.card,result.target));
  }
  const signals=new Set();
  if(report.winner===1){
    signals.add('敗局');
    if(report.scores?.[0]-report.scores?.[1]>=5)signals.add('落後至少 5 分');
    for(const {defense,counter} of report.decisions||[]){
      for(const [label,d] of [['防守',defense],['反制',counter]]){
        if(d.empty)signals.add(label+'缺牌');
        if(d.blocked)signals.add(label+'受限');
        if(d.held)signals.add(label+'保留未用');
      }
    }
  }
  return {...data,safer:ones(safer),signals:[...signals]};
}

// Old samples still carry combat and replay evidence. Missing decision logs
// are unknown, never an inferred shortage. Count each clue once per match.
export function failureSummary(rows){
  const counts=new Map();
  for(const row of rows){
    const labels=new Set(row.signals||[]);
    if(row.losses?.length)labels.add('進攻落敗');
    if(row.countered?.length)labels.add('施法遭反制');
    if(row.safer?.length)labels.add('重播有更佳攻擊選擇');
    for(const label of labels)counts.set(label,(counts.get(label)||0)+1);
  }
  return Object.fromEntries(counts);
}

// Keep only the boundary between consecutive turns, not every pair of cards
// in a long combo. An intervening opponent action may separate the two plays.
function turnChains(events){
  const turns=new Map(),chains=[];
  for(const e of events){
    if(!e.card||e.card==='小旅人'||!['play','summon','spell'].includes(e.kind))continue;
    if(!turns.has(e.turn))turns.set(e.turn,[]);
    turns.get(e.turn).push(e.card);
  }
  for(const [turn,cards] of turns){
    const next=turns.get(turn+1);
    if(!next)continue;
    for(const a of cards.slice(-2))for(const b of next.slice(0,2)){
      if(a!==b)chains.push(pair(a,b));
    }
  }
  return ones(chains);
}

export function features(report,actor){
  const deck=report.decks[actor-1];
  const events=report.events.filter(e=>e.actor===actor);
  const units=events.filter(e=>['play','summon'].includes(e.kind));
  const pairs=[];
  for(let i=1;i<units.length;i++){
    const a=units[i-1],b=units[i];
    if(a.turn===b.turn&&a.card!==b.card)pairs.push(JSON.stringify([a.card,b.card]));
  }
  return {
    won:report.winner===actor,
    play:ones(units.map(e=>e.card)),
    keep:ones(units.filter(e=>e.turn<=2&&e.kind==='play').map(e=>e.card)),
    spells:ones(events.filter(e=>e.kind==='spell').map(e=>e.card)),
    counters:ones(events.filter(e=>e.kind==='counter'&&e.target&&e.card!=='魔法炸彈客')
      .map(e=>JSON.stringify([e.target,e.card]))),
    include:ones(events.filter(e=>['play','spell','counter'].includes(e.kind)&&Object.hasOwn(deck.cards,e.card)).map(e=>e.card)),
    pairs:ones(pairs),protect:ones(events.filter(e=>e.kind==='rear').map(e=>e.card)),
    attacks:events.filter(e=>e.kind==='attackWin'||e.kind==='attackLoss').length,
    arrange:events.filter(e=>e.kind==='arrange').length,
    opponent:report.decks[2-actor]?.race||'',
    chains:turnChains(events),
    ...outcomes(report,actor)
  };
}

// A bad outcome on its own is not a strategic mistake. Require repeated
// failures against the same target and compare against successful attempts.
export function risks(rows){
  const attacks=new Map(),spells=new Map(),casts=new Map();
  const bump=(map,key,field)=>{
    if(!map.has(key))map.set(key,{key,hits:0,wins:0,safer:0});
    map.get(key)[field]++;
  };
  for(const row of rows){
    for(const key of row.losses||[])bump(attacks,key,'hits');
    for(const key of row.wins||[])bump(attacks,key,'wins');
    for(const key of row.safer||[])bump(attacks,key,'safer');
    for(const key of row.countered||[])bump(spells,key,'hits');
    for(const card of row.casts||[])casts.set(card,(casts.get(card)||0)+1);
  }
  const top=(map,limit,accept)=>[...map.values()].filter(t=>t.hits>=3&&accept(t))
    .sort((a,b)=>b.hits-a.hits||b.safer-a.safer||a.wins-b.wins||a.key.localeCompare(b.key))
    .slice(0,limit).map(t=>JSON.parse(t.key));
  return {
    avoid:top(attacks,4,t=>t.safer>=2?2*t.hits>=3*t.wins:t.hits>=2*t.wins),
    caution:top(spells,3,t=>2*t.hits>casts.get(JSON.parse(t.key)[0]))
  };
}

function preferences(level,samples,catalog,matchup=false){
  const wins=samples.filter(s=>s.won),losses=samples.filter(s=>!s.won);
  if(Math.min(wins.length,losses.length)<3)return null;
  function rank(field,n){
    const counts=new Map();
    for(const s of samples)for(const name of s[field]||[]){
      if(name==='小旅人'||(field==='include'&&catalog.cards[name]?.extra))continue;
      if(!counts.has(name))counts.set(name,{name,w:0,l:0});
      counts.get(name)[s.won?'w':'l']++;
    }
    for(const t of counts.values())t.lift=t.w/wins.length-t.l/losses.length;
    return [...counts.values()].filter(t=>t.w>=3&&t.lift>=.08)
      .sort((a,b)=>b.lift-a.lift||b.w-a.w||a.name.localeCompare(b.name)).slice(0,n).map(t=>t.name);
  }
  const rate=rows=>rows.reduce((sum,s)=>sum+s.attacks/Math.max(1,s.attacks+s.arrange),0)/rows.length;
  const delta=rate(wins)-rate(losses);
  const cap={easy:3,normal:6,hard:10}[level];
  const attack=Math.abs(delta)<.08?0:Math.round(Math.max(-1,Math.min(1,delta*2))*cap);
  if(matchup)return {attack,play:rank('play',2),spells:rank('spells',2),protect:rank('protect',2)};
  return {attack,play:rank('play',4),keep:rank('keep',3),include:level==='easy'?[]:rank('include',6),
    spells:rank('spells',3),counters:rank('counters',4).map(x=>JSON.parse(x)),
    pairs:rank('pairs',3).map(x=>JSON.parse(x)),protect:rank('protect',3),
    chains:rank('chains',3).map(x=>JSON.parse(x))};
}
function hasSignal(rule){
  return rule.attack!==0||Object.values(rule).some(x=>Array.isArray(x)&&x.length);
}
export function propose(level,samples,catalog,negative=[]){
  // AI mistakes are never counted toward the human sample or win thresholds.
  if(samples.length<12)return null;
  const rule=preferences(level,samples,catalog);
  if(!rule)return null;
  const groups=new Map();
  for(const sample of samples){
    const race=sample.opponent;
    if(!race||!catalog.races?.includes(race))continue;
    if(!groups.has(race))groups.set(race,[]);
    groups.get(race).push(sample);
  }
  const matchups=[];
  const bySize=[...groups].sort(([a,x],[b,y])=>y.length-x.length||a.localeCompare(b));
  for(const [race,rows] of bySize){
    const vs=preferences(level,rows,catalog,true);
    if(vs&&hasSignal(vs))matchups.push({race,...vs});
    if(matchups.length===4)break;
  }
  const candidate={...rule,...risks([...samples,...negative]),matchups};
  return hasSignal(candidate)?candidate:null;
}
// Exact paired sign test on discordant outcomes, one-sided. The game settles ties by seat.
export function gate(r,total=TRIAL_PAIRS,alpha=.025){
  if(![512,1024].includes(total))return null;
  const fields=['pairs','better','worse','same','baseWins','candidateWins','errors'];
  if(!r||Object.keys(r).length!==fields.length||fields.some(k=>!Number.isSafeInteger(r[k])||r[k]<0||r[k]>total)||
    r.pairs+r.errors!==total||r.better+r.worse+r.same!==r.pairs||
    r.candidateWins-r.baseWins!==r.better-r.worse||r.baseWins<r.worse||r.baseWins>r.worse+r.same)return null;
  if(r.errors)return {passed:false,reason:'對戰中斷，保留原策略'};
  if(r.better-r.worse<Math.ceil(.02*total))return {passed:false,reason:'勝率提升未達 2 個百分點'};
  const n=r.better+r.worse;
  let term=2**(-n),prob=term;
  for(let k=1;k<=r.worse;k++){term*= (n-k+1)/k;prob+=term}
  return prob<=alpha?{passed:true,reason:'配對比較通過，已套用'}:{passed:false,reason:'改善證據不足，保留原策略'};
}
