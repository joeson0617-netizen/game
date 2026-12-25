// The runner and the Worker must select exactly the same candidate. Only
// aggregate paired counts may cross this boundary, never examples or decks.
const fields=['pairs','better','worse','same','baseWins','candidateWins','errors'];
const validPairs=n=>Number.isSafeInteger(n)&&n>0&&n<=2000;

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
  const eligible=(r,i)=>lineTest?(r.better>r.worse&&r.changedActions>0&&(!lineTest.discover||r.changedDeck>0)):!batch||(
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

// Every two comparisons cover both starting orders. Cycle every race before
// repeating one. Over eight visits per race each seat sees all four combinations
// of starter (or AI construction) variants, including mirror matches.
export function fixture(seed,i,races,ownCount=2,opponentLines=null){
  const round=Math.floor(i/2),visit=Math.floor(round/races.length),slot=round%races.length;
  const seat=1+((slot^visit^seed)&1);
  const other=races[(seed+slot)%races.length],enemyCount=opponentLines?.[other]?.length||2;
  // Each starting-player pair sees identical decks. Stagger opponent
  // rotation so two multi-line races do not always face the same pairing.
  return {seat,first:i%2?3-seat:seat,other,
    ownRound:ownCount>2?(visit+slot+(seed>>>1))%ownCount:(visit^(visit>>1)^(slot>>1)^(seed>>1))&1,
    enemyRound:enemyCount>2?(visit+Math.floor(visit/ownCount)+slot+(seed>>>2))%enemyCount:((visit>>1)^(visit>>2)^(slot>>2)^(seed>>2))&1};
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
