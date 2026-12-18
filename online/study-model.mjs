// Online, deterministic two-hidden-layer classifier. One balanced update per
// accepted match. Store the model in the learning DO, never on the game client.
// Scores only rank proposals for paired validation, not estimated win rates.
const kinds=['play','include','spells','protect','pairs','chains','battle','duelSpell','answer'];
const widths=[kinds.length+4+8,10,6,1];
const unique=xs=>[...new Set(xs)];
function idVector(text){
  let n=2166136261;
  for(const c of text)n=Math.imul(n^c.codePointAt(0),16777619);
  return [0,8,16,24].map(s=>((n>>>s)&255)/127.5-1);
}
export function newModel(){
  let seed=71311;
  const rand=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296-.5);
  return {games:0,signals:0,layers:widths.slice(1).map((size,i)=>
    Array.from({length:size},()=>Array.from({length:widths[i]+1},(_,j)=>
      j===widths[i]?0:rand()*Math.sqrt(12/(widths[i]+size)))))};
}
function input(row,item,catalog){
  const [kind,a,b]=item,meta=catalog.cards[a];
  return [...kinds.map(k=>Number(k===kind)),Math.min(1,(meta?.cost||0)/5),Number(meta?.race===row.race),
    row.spells/20,Math.min(1,row.defense/6),...idVector(row.race+'|'+row.other),...idVector(a+'|'+b)];
}
function forward(layers,x){
  const values=[x];
  for(const [i,layer] of layers.entries()){
    const v=values[i];
    values.push(layer.map(w=>{
      let sum=w[v.length];
      for(let j=0;j<v.length;j++)sum+=v[j]*w[j];
      return i+1===layers.length?1/(1+Math.exp(-sum)):Math.tanh(sum);
    }));
  }
  return values;
}
export function predict(model,row,item,catalog){
  return forward(model.layers,input(row,item,catalog)).at(-1)[0];
}
// Supervision comes from observed outcomes. Unit duels and countered spells
// have a local outcome. Deck and play preferences use the human match result.
// AI hypotheses about absent cards are NOT examples of successful card use.
export function trainingRows(report,review,catalog){
  const paired=report.mode==='online';
  return review.lessons.map(lesson=>{
    const p=lesson.seat,person=paired||p===1,deck=report.decks[p-1],profile=review.profiles[p-1];
    const won=+(report.winner===p),items=[],seen=new Set();
    const push=(k,a,b,y,w)=>{
      if(!a||!Object.hasOwn(catalog.cards,a)||b&&!Object.hasOwn(catalog.cards,b))return;
      const id=JSON.stringify([k,a,b,y]);
      if(!seen.has(id)&&items.length<64){items.push([k,a,b,y,w]);seen.add(id)}
    };
    for(const e of report.events){
      if(e.actor===p&&e.target&&['attackWin','attackLoss'].includes(e.kind))
        push('battle',e.card,e.target,+(e.kind==='attackWin'),1);
      if(e.actor!==p&&e.kind==='counterHit')push('duelSpell',e.target,e.card,0,1);
      if(person&&e.actor===p&&e.kind==='counterHit')push('answer',e.card,e.target,1,1);
    }
    if(person){
      for(const k of ['play','spells','protect','pairs','chains']){
        for(const value of lesson[k]||[]){
          const [a,b='']=Array.isArray(value)?value:[value];push(k,a,b,won,1);
        }
      }
      const played=new Set(report.events.filter(e=>e.actor===p&&['play','spell','counter'].includes(e.kind)).map(e=>e.card));
      for(const name of Object.keys(deck.cards)){
        if(!catalog.cards[name]?.extra&&name!=='小旅人')push('include',name,'',won,played.has(name)?1:.12);
      }
    }
    const full=report.events.at(-1)?.turn>=3&&[1,2].every(seat=>report.events.some(e=>e.actor===seat));
    const info=profile.deck;
    // Use the AI's missing opportunities as evidence for a deck or mulligan
    // experiment. Never assert that a specific response would have succeeded.
    const gaps={defense:0,counter:0};
    if(!person)for(const d of report.decisions||[]){
      for(const k of ['defense','counter'])gaps[k]+=d[k].empty;
    }
    const need=[];
    if(gaps.defense)need.push(...['盾牌人偶','削弱藥水','睡眠反擊拳','和平巨人'].filter(n=>Object.hasOwn(deck.cards,n)));
    if(gaps.counter)need.push(...['魔法反制','終極無效化','魔法炸彈客','法術保護'].filter(n=>Object.hasOwn(deck.cards,n)));
    return {race:deck.race,other:report.decks[2-p].race,level:person?'human':report.level,won,
      spells:info.spells,defense:info.defense,full,items,need,
      advice:person?[]:unique(lesson.answer||[]).slice(0,6),
      threats:unique(lesson.threats||[]).slice(0,6)};
  });
}
export function trainMatch(model,rows,catalog){
  const layers=model.layers;
  const gradients=layers.map(layer=>layer.map(w=>w.map(()=>0)));
  let count=0,weight=0;
  for(const row of rows)for(const item of row.items){
    const values=forward(layers,input(row,item,catalog));
    const strength=item[4]*(row.full?1:.15);
    // Sigmoid + binary cross-entropy. Accumulate all gradients before updating
    // so P1 and P2 order does not change the match's contribution.
    let delta=[(values.at(-1)[0]-item[3])*strength];
    for(let i=layers.length-1;i>=0;i--){
      const x=values[i],prior=x.map(()=>0);
      for(let k=0;k<delta.length;k++){
        const d=delta[k],w=layers[i][k],g=gradients[i][k];
        for(let j=0;j<x.length;j++){g[j]+=d*x[j];prior[j]+=d*w[j]}
        g[x.length]+=d;
      }
      delta=prior.map((d,j)=>d*(1-x[j]*x[j]));
    }
    count++;weight+=strength;
  }
  if(count){
    const rate=.085/Math.max(weight,5);
    layers.forEach((layer,i)=>layer.forEach((w,k)=>w.forEach((v,j)=>{
      w[j]=Math.max(-3,Math.min(3,v*.9999-rate*gradients[i][k][j]));
    })));
    model.games++;model.signals+=count;
  }
  return count;
}
const allowed=(card,race,catalog)=>{
  const c=catalog.cards[card];
  return c&&!c.banned&&!c.extra&&c.limit>0&&(c.race===race||catalog.neutral.includes(c.race));
};
// Do not publish an individual report or the classifier. Only bounded lists
// supported by repeated evidence are serialized in the proposed game policy.
export function tune(rule,level,rows,model,catalog){
  if(!rule||!rows.length)return rule;
  const candidates=new Map(),opponents=new Map(),reserve=new Map();
  const tally=(kind,a,b,score,win)=>{
    const key=JSON.stringify([kind,a,b]);
    const stats=candidates.get(key)||{kind,a,b,n:0,w:0,quality:0};
    stats.n++;stats.w+=win;stats.quality+=score;candidates.set(key,stats);
  };
  for(const row of rows){
    if(!row.full||row.level!=='human'&&row.level!==level)continue;
    const human=row.level==='human';
    for(const item of row.items){
      const [kind,a,b,y,w]=item;
      if(!human||w<1||a==='小旅人')continue;
      tally(kind,a,b,predict(model,row,item,catalog),y);
    }
    if(!human&&row.need?.length){
      if(!reserve.has(row.other))reserve.set(row.other,new Map());
      const held=reserve.get(row.other);
      for(const name of row.need){
        const r=held.get(name)||{name,n:0,losses:0};
        r.n++;r.losses+=1-row.won;
        held.set(name,r);
      }
    }
    if(level==='easy'||human||!row.advice.length||!row.threats.length)continue;
    if(!opponents.has(row.other))opponents.set(row.other,new Map());
    const responses=opponents.get(row.other);
    for(const name of row.advice){
      if(!allowed(name,row.race,catalog))continue;
      const r=responses.get(name)||{name,n:0,losses:0,sum:0};
      r.n++;r.losses+=1-row.won;
      r.sum+=predict(model,row,['include',name,''],catalog);
      responses.set(name,r);
    }
  }
  function prefer(kind,limit){
    const top=[...candidates.values()].filter(t=>t.kind===kind&&t.w>=3&&t.w>t.n/2)
      .map(t=>({...t,score:(t.w+1)/(t.n+2)*.55+.45*t.quality/t.n}))
      .sort((a,b)=>b.score-a.score||b.n-a.n||a.a.localeCompare(b.a));
    const base=rule[kind]||[],pairs=kind==='pairs'||kind==='chains';
    const ranked=top.filter(t=>kind!=='include'||allowed(t.a,rows[0].race,catalog))
      .map(t=>pairs?[t.a,t.b]:t.a);
    const key=v=>JSON.stringify(v);
    const merged=[...new Map([...ranked,...base].map(x=>[key(x),x])).values()];
    return merged.slice(0,limit);
  }
  const next={...rule,matchups:rule.matchups.map(x=>({...x}))};
  for(const [k,n] of [['play',4],['spells',3],['protect',3],['pairs',3],['chains',3],['include',6]]){
    if(k!=='include'||level!=='easy')next[k]=prefer(k,n);
  }
  for(const [race,answers] of opponents){
    const list=[...answers.values()].filter(r=>r.losses>=3&&2*r.losses>=r.n)
      .sort((a,b)=>(b.sum+b.losses)/b.n-(a.sum+a.losses)/a.n||b.losses-a.losses).slice(0,3).map(r=>r.name);
    if(!list.length)continue;
    let matchup=next.matchups.find(m=>m.race===race);
    if(!matchup&&next.matchups.length<4){
      matchup={race,attack:next.attack,play:[],spells:[],protect:[]};
      next.matchups.push(matchup);
    }
    if(matchup)matchup.answers=list;
  }
  for(const [race,choices] of reserve){
    const best=[...choices.values()].filter(c=>c.losses>=3&&c.losses*2>=c.n)
      .sort((a,b)=>b.losses-a.losses||a.n-b.n)[0];
    if(!best)continue;
    let m=next.matchups.find(m=>m.race===race);
    if(!m&&next.matchups.length<4){
      m={race,attack:next.attack,play:[],spells:[],protect:[]};
      next.matchups.push(m);
    }
    if(m)m.reserve=best.name;
  }
  return next;
}
