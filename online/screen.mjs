// The runner and the Worker must select exactly the same candidate. Only
// aggregate paired counts may cross this boundary, never examples or decks.
const fields=['pairs','better','worse','same','baseWins','candidateWins','errors'];
const validPairs=n=>Number.isSafeInteger(n)&&n>0&&n<=2000;

// The treatment is one bounded decision rule. No policy or deck replacement.
export const decisionNames={tempo:'攻守節奏',reserve:'防牌與反制',finish:'終盤得分',pivot:'性格應變'};
export const personaNames={assault:'進攻型',guard:'防守型',adaptive:'自適應型'};
export function decisionGroups(names){
  const rows=[],personas=Object.keys(personaNames),levels=['normal','hard'];
  // Round-robin races. Alternate levels and personalities across adjacent groups.
  for(let i=0;i<Math.max(...Object.values(names).map(x=>x.length));i++){
    for(let round=0;round<6;round++)for(const [n,[race,lines]] of Object.entries(names).entries()){
      if(!lines[i])continue;
      const level=levels[(round+n)%2],persona=personas[(round+n)%3];
      const scope=[level,race,i,persona].join('|');
      rows.push({scope,level,race,persona,index:i,baseIndex:i,title:lines[i]+' · '+personaNames[persona]});
    }
  }
  return rows;
}

export function validResult(r,pairs){
  return validPairs(pairs)&&!!r&&typeof r==='object'&&!Array.isArray(r)&&
    Object.keys(r).length===fields.length&&fields.every(k=>Object.hasOwn(r,k)&&
      Number.isSafeInteger(r[k])&&r[k]>=0&&r[k]<=pairs)&&
    r.pairs+r.errors===pairs&&r.better+r.worse+r.same===r.pairs&&
    r.baseWins>=r.worse&&r.baseWins<=r.worse+r.same&&
    r.candidateWins-r.baseWins===r.better-r.worse;
}

const breadth=['aliasOf','improvedRaces','regressedRaces','affectedRaces'];
export function validScreen(results,pairs,count,{allowErrors=false,requireCoverage=false}={}){
  if(!Array.isArray(results)||!Number.isInteger(count)||count<1||count>4||results.length!==count)return false;
  // The arms use identical incumbent games. Even with missing pairs their
  // ranges for the incumbent's full win count must still intersect.
  let lower=0,upper=pairs;
  const measured=requireCoverage||results.some(r=>r&&breadth.some(k=>Object.hasOwn(r,k)));
  for(const [i,row] of results.entries()){
    if(!row||typeof row!=='object'||Array.isArray(row))return false;
    const {changedDeck,changedActions,aliasOf,improvedRaces,regressedRaces,affectedRaces,...outcome}=row;
    if(!validResult(outcome,pairs)||(!allowErrors&&row.errors))return false;
    // A pair can change both deck and actions. A swing without either
    // kind of evidence signals a broken comparison, not a candidate win.
    if(![changedDeck,changedActions].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=row.pairs)||
        changedDeck+changedActions<row.better+row.worse)return false;
    if(measured){
      if(![improvedRaces,regressedRaces,affectedRaces].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=19)||
        improvedRaces>row.better||regressedRaces>row.worse||improvedRaces+regressedRaces>affectedRaces||
        affectedRaces>Math.min(row.pairs,changedDeck+changedActions)||!!affectedRaces!==changed(row)||
        (row.better>row.worse&&!improvedRaces)||(row.worse>row.better&&!regressedRaces)||
        !Number.isSafeInteger(aliasOf)||aliasOf< -1||aliasOf>=i)return false;
      if(aliasOf>=0){
        const earlier=results[aliasOf];
        if(row.errors||earlier.aliasOf!==-1||Object.keys(row).some(k=>k!=='aliasOf'&&earlier[k]!==row[k]))return false;
      }
    }
    lower=Math.max(lower,row.baseWins);
    upper=Math.min(upper,row.baseWins+row.errors);
  }
  return lower<=upper;
}

export const changed=row=>row.changedDeck>0||row.changedActions>0;

export function chooseVariant(results,pairs,batch=null,lineTest=null){
  if(!validScreen(results,pairs,results?.length))return -1;
  // No change in wins is still meaningful when the actual decisions
  // differ. An identical replay never competes with an active proposal.
  const eligible=(r,i)=>lineTest?((!lineTest.persona||!r.changedDeck)&&r.better>r.worse&&r.changedActions>0&&(!(lineTest.discover||lineTest.profile?.swap)||r.changedDeck>0)):!batch||(
    batch[i].key==='組牌'?r.changedDeck>0:
    batch[i].key==='打法'?r.changedActions>0:changed(r));
  const anyGain=results.some((r,i)=>eligible(r,i)&&r.better>r.worse);
  let best=-Infinity,index=-1;
  for(const [i,r] of results.entries()){
    // D = +1 for a swing win, -1 for a swing loss, 0 otherwise. Penalize
    // volatile trades by half the estimated standard error of sum(D).
    // This is a ranking heuristic only. The independent holdout still has
    // to pass the original statistical and effect size checks.
    const net=r.better-r.worse;
    if(!changed(r)||!eligible(r,i)||r.aliasOf>=0||(anyGain&&net<=0))continue;
    const uncertainty=Math.sqrt(Math.max(0,r.better+r.worse-net*net/pairs));
    // Prefer gains across opponents to a lucky sweep of one race. This is
    // only a screen; it never changes the independent acceptance test.
    const spread=(r.improvedRaces||0)-(r.regressedRaces||0);
    const score=net-.5*uncertainty+.4*spread;
    if(score>best){best=score;index=i}
  }
  return index;
}

// Both the runner and the inbox derive the same follow-up from the first
// screen. Manual requests, line discovery and focus controls keep their gates.
export function screenPlan(job,rows){
  const index=chooseVariant(rows,job.screenPairs,job.batchId?job.variants:null,job.lineTest);
  if(index<0||!job.smart)return {index};
  const row=rows[index],gain=row.better-row.worse;
  if(gain<0)return {index:-1,reason:'初選可用方案均退步，暫停此案並保留原策略'};
  const explore=job.experiment&&job.experiment.round%4===1&&row.changedActions>0;
  if(!gain&&!explore)return {index:-1,reason:'初選勝場持平，保留觀察，等待新證據',observe:true};
  return {index,extend:!job.league&&gain<.02*job.screenPairs};
}
export function finishScreen(job,rows,follow){
  const plan=screenPlan(job,rows);
  if(!plan.extend)return follow===undefined?plan:null;
  if(!validScreen([follow],job.screenPairs,1,{allowErrors:true,requireCoverage:true}))return null;
  if(follow.errors)return {index:-1,interrupted:true};
  if(job.lineTest?.persona&&follow.changedDeck)return {index:-1,reason:'加測牌組不一致，保留原策略'};
  const first=rows[plan.index];
  const net=first.better-first.worse+follow.better-follow.worse;
  if(net<=0||follow.better<follow.worse)
    return {index:-1,reason:'加測後未能維持提升，保留觀察',observe:true};
  return plan;
}

// Visit each race once per sweep, retiring individual races once every
// pairing is covered. Swap seats on each subsequent cycle.
// Keep both seats and both variants on the same opponent. Unsupported
// profiles fall back to the incumbent rather than inventing player evidence.
export function opponentKind(job,i,other){
  const m=job.mix;
  if(!m||job.level==='easy'||job.focus||job.league||job.lineTest)return 'current';
  const slot=(Math.floor((i+(job.offset||0))/2)+(job.seed%10))%10;
  if(slot<4&&m.players?.[other])return 'human';
  if((slot===7||slot===8)&&m.build)return 'history';
  return slot===9?'pressure':'current';
}
export function opponentCounts(job,races,names,n){
  const grid=makeFixtures(job,races,names),counts={human:0,current:0,history:0,pressure:0};
  for(let i=0;i<n;i++)counts[opponentKind(job,i,grid.at(i).other)]++;
  return counts;
}
export function makeFixtures(job,races,names){
  const {level,race,seed,base,lineTest,league,focus,control}=job;
  const opponents=focus?races.filter(r=>control?r!==focus:r===focus):races;
  const count=r=>level==='easy'?2:names[r].length+(base?.[level]?.[r]?.lineLab?.extra?.length||0);
  const own=count(race);
  const roster=lineTest&&opponents.flatMap(r=>Array.from({length:count(r)},(_,i)=>[r,i]));
  const total=opponents.reduce((n,r)=>n+count(r),0)*(lineTest?1:own);
  if(lineTest)return {total,own,at:i=>lineFixture(seed,i,roster,lineTest.baseIndex)};
  // League screens have 76 comparisons per opponent style.
  if(league)return {total,own,at:i=>fixture(seed,i,opponents,own)};
  return cycleFixtures(seed,opponents,own,count);
}
function cycleFixtures(seed,opponents,own,count){
  const total=opponents.reduce((n,r)=>n+count(r),0)*own;
  const cells=[];
  let slot=0,visit=0;
  function at(i){
    const pair=Math.floor(i/2),index=pair%total,lap=Math.floor(pair/total);
    while(cells.length<=index){
      const other=opponents[(seed+slot)%opponents.length],enemy=count(other);
      if(visit<own*enemy){
        // Each diagonal repeats after lcm(own,enemy). Shift diagonals
        // then, including where both sides have three or four branches.
        const [ownRound,enemyRound]=cross(seed,slot,visit,own,enemy);
        cells.push({other,ownRound,enemyRound,parity:(slot^visit^seed)&1});
      }
      if(++slot===opponents.length){slot=0;visit++}
    }
    const {other,ownRound,enemyRound,parity}=cells[index];
    const seat=1+(parity^(lap&1));
    return {seat,first:i%2?3-seat:seat,other,ownRound,enemyRound};
  }
  return {at,total,own};
}
function cross(seed,slot,visit,a,b){
  let g=a,r=b;
  while(r)[g,r]=[r,g%r];
  const offset=Math.floor(visit/(a*b/g));
  return [(visit+slot+(seed>>>1))%a,(visit+offset+slot+(seed>>>2))%b];
}

// Reconstruct only completed pairs. Never count failed games, league
// style probes or historical runs without a known pairing plan.
export function pairingCoverage(job,races,names,start,n){
  if(!n||job.league)return;
  const grid=makeFixtures(job,races,names),seen=new Set(),foes=new Set();
  for(let i=start;i<start+n;i+=2){
    const {other,ownRound,enemyRound}=grid.at(i);
    seen.add(other+'|'+ownRound+'|'+enemyRound);foes.add(other);
  }
  return {covered:seen.size,total:grid.total,races:foes.size,pairs:n};
}

// Every two comparisons cover both starting orders. Cycle every race before
// repeating one. Over eight visits per race each seat sees all four combinations
// of starter (or AI construction) variants, including mirror matches.
export function fixture(seed,i,races,ownCount=2,opponentLines=null){
  const round=Math.floor(i/2),visit=Math.floor(round/races.length),slot=round%races.length;
  const seat=1+((slot^visit^seed)&1);
  if(opponentLines)return cycleFixtures(seed,races,ownCount,r=>opponentLines[r]?.length||2).at(i);
  const other=races[(seed+slot)%races.length];
  // Each starting-player pair sees identical decks. Stagger opponent
  // rotation so two multi-line races do not always face the same pairing.
  return {seat,first:i%2?3-seat:seat,other,
    ownRound:ownCount>2?(visit+slot+(seed>>>1))%ownCount:(visit^(visit>>1)^(slot>>1)^(seed>>1))&1,
    enemyRound:((visit>>1)^(visit>>2)^(slot>>2)^(seed>>2))&1};
}

// Cycle through every active line in both starting orders before repeating.
// Both arms see the same rival and the same seed, including mirror matches.
export function lineFixture(seed,i,opponents,ownRound){
  const pair=Math.floor(i/2),n=opponents.length,lap=Math.floor(pair/n);
  const seat=1+((pair^lap^seed)&1);
  const [other,enemyRound]=opponents[(pair+(seed>>>1))%n];
  return {seat,first:i%2?3-seat:seat,other,ownRound,enemyRound};
}

// Aggregate-only research telemetry. It is never part of the holdout.
export function validStudy(data,screen,reference){
  const keys=(x,names)=>x&&typeof x==='object'&&!Array.isArray(x)&&
    Object.keys(x).length===names.length&&names.every(n=>Object.hasOwn(x,n));
  const count=(n,max)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
  if(!keys(data,['forks','unavailable','styles',...(reference?['version']:[])])||
     !count(data.unavailable,38)||!Array.isArray(data.styles)||data.styles.length!==screen.length)return false;
  const {forks,unavailable,styles,version}=data;
  if(unavailable===38?!keys(forks,fields)||fields.some(k=>forks[k]!==0):
     !validResult(forks,38-unavailable))return false;
  for(const [i,cells] of styles.entries()){
    if(!Array.isArray(cells)||cells.length!==4||screen[i].pairs!==304||screen[i].errors)return false;
    const alias=screen[i].aliasOf;
    for(const [j,c] of cells.entries()){
      if(!keys(c,['base','wins'])||!count(c.base,76)||!count(c.wins,76)||c.base!==styles[0][j].base||
         alias>=0&&c.wins!==styles[alias][j].wins)return false;
    }
    // Net changes by style cannot require more flips than the paired totals.
    if(cells.reduce((s,c)=>s+Math.max(0,c.wins-c.base),0)>screen[i].better||
       cells.reduce((s,c)=>s+Math.max(0,c.base-c.wins),0)>screen[i].worse||
       cells.reduce((s,c)=>s+c.base,0)!==screen[i].baseWins||
       cells.reduce((s,c)=>s+c.wins,0)!==screen[i].candidateWins)return false;
  }
  if(reference){
    if(!validResult(version,152))return false;
    const current=styles[0][0].base+styles[0][1].base;
    if(version.candidateWins>current||current>version.candidateWins+version.errors)return false;
  }
  return true;
}
