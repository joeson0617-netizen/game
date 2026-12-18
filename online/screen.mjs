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

export function validScreen(results,pairs,count,{allowErrors=false}={}){
  if(!Array.isArray(results)||!Number.isInteger(count)||count<1||count>4||results.length!==count)return false;
  // The arms use identical incumbent games. Even with missing pairs their
  // ranges for the incumbent's full win count must still intersect.
  let lower=0,upper=pairs;
  for(const row of results){
    if(!row||typeof row!=='object'||Array.isArray(row))return false;
    const {changedDeck,changedActions,...outcome}=row;
    if(!validResult(outcome,pairs)||(!allowErrors&&row.errors))return false;
    // A pair can change both deck and actions. A swing without either
    // kind of evidence signals a broken comparison, not a candidate win.
    if(![changedDeck,changedActions].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=row.pairs)||
        changedDeck+changedActions<row.better+row.worse)return false;
    lower=Math.max(lower,row.baseWins);
    upper=Math.min(upper,row.baseWins+row.errors);
  }
  return lower<=upper;
}

export const changed=row=>row.changedDeck>0||row.changedActions>0;

export function chooseVariant(results,pairs){
  if(!validScreen(results,pairs,results?.length))return -1;
  // No change in wins is still meaningful when the actual decisions
  // differ. An identical replay never competes with an active proposal.
  const anyGain=results.some(r=>r.better>r.worse);
  let best=-Infinity,index=-1;
  for(const [i,r] of results.entries()){
    // D = +1 for a swing win, -1 for a swing loss, 0 otherwise. Penalize
    // volatile trades by half the estimated standard error of sum(D).
    // This is a ranking heuristic only. The independent holdout still has
    // to pass the original statistical and effect size checks.
    const net=r.better-r.worse;
    if(!changed(r)||(anyGain&&net<=0))continue;
    const uncertainty=Math.sqrt(Math.max(0,r.better+r.worse-net*net/pairs));
    const score=net-.5*uncertainty;
    if(score>best){best=score;index=i}
  }
  return index;
}
