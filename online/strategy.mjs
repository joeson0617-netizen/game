// Only human decisions contribute to learning. A match contributes at most one vote
// per name, action pair and feature, including multiple-copy and infinite-loop cards.
export const levels=['easy','normal','hard'];
export const TRIAL_PAIRS=512;
export function features(report,actor){
  const deck=report.decks[actor-1];
  const events=report.events.filter(e=>e.actor===actor);
  const ones=xs=>[...new Set(xs)].filter(Boolean);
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
    arrange:events.filter(e=>e.kind==='arrange').length
  };
}
export function propose(level,samples,catalog){
  // Never fit weights from just one fortunate match or a single winner.
  if(samples.length<12)return null;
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
  const rule={attack,play:rank('play',4),keep:rank('keep',3),include:level==='easy'?[]:rank('include',6),
    spells:rank('spells',3),counters:rank('counters',4).map(x=>JSON.parse(x)),
    pairs:rank('pairs',3).map(x=>JSON.parse(x)),protect:rank('protect',3)};
  return attack||Object.values(rule).some(x=>x.length)?rule:null;
}
// Exact paired sign test on discordant outcomes, one-sided. The game settles ties by seat.
export function gate(r){
  const fields=['pairs','better','worse','same','baseWins','candidateWins','errors'];
  if(!r||Object.keys(r).length!==fields.length||fields.some(k=>!Number.isSafeInteger(r[k])||r[k]<0||r[k]>TRIAL_PAIRS)||
    r.pairs+r.errors!==TRIAL_PAIRS||r.better+r.worse+r.same!==r.pairs||
    r.candidateWins-r.baseWins!==r.better-r.worse||r.baseWins<r.worse||r.baseWins>r.worse+r.same)return null;
  if(r.errors)return {passed:false,reason:'對戰中斷，保留原策略'};
  if(r.better-r.worse<Math.ceil(.02*TRIAL_PAIRS))return {passed:false,reason:'勝率提升未達 2 個百分點'};
  const n=r.better+r.worse;
  let term=2**(-n),prob=term;
  for(let k=1;k<=r.worse;k++){term*= (n-k+1)/k;prob+=term}
  return prob<=.025?{passed:true,reason:'配對比較通過，已套用'}:{passed:false,reason:'改善證據不足，保留原策略'};
}
