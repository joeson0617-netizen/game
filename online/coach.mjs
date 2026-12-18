// Deterministic review of an authorized, validated anonymous report. The report
// does not contain hand identities, shuffle order or a complete combat log.
// Never serialize a whole report (or even one of its event objects) in a review.

// catalog.cost is zero for both units and zero-cost spells. The registry and
// these classifications are checked against the local game in verify-coach.
const freeSpells=new Set(['旅人法棍','飛來一顆石頭','挑釁獸人的面具','力場保護','公平之力',
  '事故物件','如月車票','最後的麵包與酒','駁回!!','託夢']);
const counters=new Set(['法術解析','怒吼','你不愛地球','魔法反制','法術保護','黑暗道具 黑球',
  '終極無效化','魔法炸彈客','亡靈法師','圈圈魔法師 小圓','酒醉的魔法蘑菇','宇宙山羊 火星羊']);
// Cards evaluated by the game's combat defense planner. The condition on each
// card still has to be met. A deck count is not a count of legal responses.
const defense=new Set(['盾牌人偶','地震術','以小博大','削弱藥水','睡眠反擊拳','大大術','野人工藝 木棒','裝備升級',
  '公平之力','熔岩巧克力護城河','星駭隧道','拐杖糖寶劍','糖果拳','碳盤查','旅人法棍','塗毒','替罪小魔','登出','骨中劍',
  '天下第一獸人作弊大會','血戰幫狼牙棒','價值拳','祕法氣功','背鍋遊戲','護甲藥水','針對性病毒',
  '獸人替身忍法','幻術調位','逗喵棒','復原魔法','山羊術']);
const placements=new Set(['play','summon']);
const entered=e=>placements.has(e.kind);
const action=e=>entered(e)||e.kind==='spell';
const distinct=(xs,n)=>[...new Set(xs.filter(Boolean))].slice(0,n);
const names=(xs,n)=>distinct(xs.map(e=>e.card),n);
const display=xs=>xs.map(n=>'「'+n+'」').join('、');
function pairs(rows,limit=3){
  const out=[];
  for(const [a,b] of rows){
    if(!a||!b||a==='小旅人'||b==='小旅人'||out.some(x=>x[0]===a&&x[1]===b))continue;
    out.push([a,b]);
    if(out.length===limit)break;
  }
  return out;
}
function composition(cards,registry){
  const deck={main:0,extra:0,mana:0,units:0,spells:0,counters:0,defense:0};
  for(const [name,n] of Object.entries(cards)){
    const c=registry[name];
    if(!c)continue;
    if(c.extra){deck.extra+=n;continue}
    deck.main+=n;
    deck.mana+=c.cost*n;
    deck[c.cost||freeSpells.has(name)?'spells':'units']+=n;
    if(counters.has(name))deck.counters+=n;
    if(defense.has(name))deck.defense+=n;
  }
  return deck;
}

// Establish only observable order. A summon, repeated cast or an intervening
// effect does not on its own prove which card paid for or caused the next play.
function sequences(own){
  const rows=[],last=new Map();
  let prior;
  for(let i=0;i<own.length;i++){
    const b=own[i];
    if(!action(b)||!b.card||b.card==='小旅人')continue;
    const a=prior;
    prior=b;
    if(a&&a.card!==b.card&&b.turn-a.turn<=1){
      const trigger=own[i-1]?.kind==='effect'&&own[i-1].turn===b.turn&&own[i-1].card===a.card;
      const repeated=last.has(b.card)&&a.kind==='spell'&&
        ((a.card==='法力回收壺'&&b.kind==='spell')||(a.card==='招魂'&&entered(b)));
      const next=b.turn>a.turn;
      rows.push({a,b,trigger,repeated,next,quality:repeated?4:trigger?3:next?1:2});
    }
    last.set(b.card,b);
  }
  return rows.sort((a,b)=>b.quality-a.quality||a.b.index-b.b.index);
}

function reviewReplay(r,own,offer){
  const actual=r.outcome,chosen=r.options[0];
  const battle=own.find(e=>e.turn===actual.turn&&e.kind===(actual.win?'attackWin':'attackLoss')&&
    e.card===actual.card&&e.target===actual.target);
  if(!battle||!chosen)return;
  const label=(k,name)=>k.toUpperCase()+'「'+name+'」';
  const line=(a,b)=>label(a[0],a[1])+' → '+label(b[0],b[1]);
  const best=r.options.slice(1).filter(o=>o.from&&o.to&&o.win&&o.score>0)
    .sort((a,b)=>b.score-a.score)[0];
  const unit=(p,k)=>r.board.find(x=>x[0]===p&&x[1]===k)?.[2];
  const moved=r.target!==actual.target||r.to!==actual.to;
  const diff=actual.def-chosen.def;
  const detail='第 '+r.turn+' 回合選擇 '+line([r.from,r.card],[r.to,r.target])+
    '，試算 '+chosen.atk+' 對 '+chosen.def+'。第 '+actual.turn+' 回合實戰 '+
    line([actual.from,actual.card],[actual.to,actual.target])+'，'+actual.atk+' 對 '+actual.def+
    (actual.win?'，進攻成功。':'，進攻戰敗。')+
    (moved?'結算時目標已變更。':diff>0?'防守值高出試算 '+diff+' 點。':'');
  const variant=best&&unit(2,best.from)&&unit(1,best.to)?'另試 '+
    label(best.from,unit(2,best.from))+(best.place!==best.from?' 滑行至 '+best.place.toUpperCase():'')+
    ' → '+label(best.to,unit(1,best.to))+'，首戰試算 '+best.atk+' 對 '+best.def+' 可勝。比較對方回應後的存活與分數。':
    actual.win?'比較保留直立與本次進攻後的分數，再決定是否維持出手。':
    '比較佈陣保留此單位與原進攻，重算對方防守開始後的戰力及合法轉移。';
  offer(battle,'attack',actual.win?'重演成功進攻':moved?'攻擊目標改變後戰敗':'重演進攻戰敗',
    detail,variant,actual.win?7:12);
}

// A decision row is a count for the entire turn. An event index serves only as
// a navigation anchor, not proof of a response opportunity to that exact card.
function decisions(rows,byTurn,seat,offer){
  const totals={};
  for(const key of ['defense','counter']){
    const sum=totals[key]={windows:0,empty:0,held:0,blocked:0,used:0};
    const magic=key==='counter';
    let best=null;
    for(const row of rows){
      const t=row[key];
      if(!t?.windows)continue;
      for(const k in sum)sum[k]+=t[k];
      const turn=byTurn.get(row.turn);
      if(!turn)continue;
      const event=turn.find(e=>e.actor!==seat&&(magic?e.kind==='spell':e.kind==='attackWin'||e.kind==='attackLoss'))||turn[0];
      const urgency=t.held*3+t.blocked+t.empty;
      if(!best||urgency>best.urgency)best={event,t,urgency};
    }
    if(!best)continue;
    const {event,t,urgency}=best;
    const what=magic?'反制':'防守';
    const detail='本回合彙總 '+t.windows+' 次'+what+'時點，有合法選項 '+t.ready+' 次，宣告 '+t.used+
      ' 次、保留 '+t.held+' 次，缺牌 '+t.empty+' 次、條件不足 '+t.blocked+' 次。'+
      (magic?'對方原魔法未被無效 '+t.resolved+' 次。':'')+'無法逐張對應。';
    const advice=t.held?magic?'用相同局面比較先反制第一張可回應的魔法、保留給後續關鍵魔法，記錄未被無效次數與終局總分。':
      '比較第一場可逆轉的戰鬥就用防守牌，與保留到下一場的存活單位及星數。':
      t.blocked?magic?'重查使用階段、反制條件與對方魔法，分開記錄可用及不可用的回應。':
      '依戰鬥順序重查目標抗性、攻擊差及使用時機，避免把無合法對象當作保留。':
      t.empty?'比較起手保留'+what+'牌與照常換牌，觀察相同回合的缺牌次數。':
      '比較提早使用與延後一次的結果，保留能改善總分的時機。';
    offer(event,key,what+'時機統計',detail,advice,urgency?11:5,'','');
  }
  return totals;
}

// Suggested cards are candidate replacements for a future legal deck test.
// They are not asserted to be in hand or usable during a recorded window.
function buildAdvice({seat,cards,deck,registry,fixed,attacks,magic,ward,stats,human,won,core}){
  const targets=[],builds=[];
  const recommend=(reason,ideas,test)=>{
    const eligible=ideas.filter(n=>registry[n]&&!registry[n].extra&&!registry[n].banned);
    const held=eligible.filter(n=>Object.hasOwn(cards,n));
    const add=fixed||held.length?[]:eligible.slice(0,2);
    const advice=held.length?'牌組已有'+display(held)+'。'+test:
      fixed?'保持預組，改測佈陣與留牌時機。':
      '分別試換入'+display(add)+'，維持主牌 20 張、魔法法力值不超過 15。'+test;
    targets.push(...(held.length?held:add));
    builds.push({seat,detail:reason,advice,add});
  };
  if(attacks.length||stats?.defense.empty){
    const reason='對方進攻成功 '+attacks.length+' 次，主牌含 '+deck.defense+' 張戰鬥防守牌。'+
      (stats?.defense.empty?'有 '+stats.defense.empty+' 次防守時點缺牌。':'')+
      (ward?'觀察到對方使用抗性相關魔法。':'');
    recommend(reason,ward?['睡眠反擊拳','和平巨人']:['盾牌人偶','削弱藥水','睡眠反擊拳'],
      ward?'比較強化己方防守單位與提前限制進攻，另查抗性是否改變可用目標。':'測試優先保護高星單位，對照防守後總分。');
  }
  if(magic.length||stats?.counter.empty){
    const reason='對方有 '+magic.length+' 次施法紀錄，主牌含 '+deck.counters+' 張可反制魔法的牌。'+
      (stats?.counter.empty?'有 '+stats.counter.empty+' 次反制時點缺牌。':'');
    recommend(reason,['魔法炸彈客','魔法反制','終極無效化','法術保護'],
      '比較回應首張威脅與保留反制的結果，另查階段限制及炸彈客的除外條件。');
  }
  if(!builds.length){
    const detail='主牌 '+deck.main+' 張、額外 '+deck.extra+' 張，魔法合計 '+deck.mana+' 點。'+
      (core.length?'可追蹤牌組內的'+display(core.slice(0,2))+'。':'本場行動不足以判定缺牌。');
    const advice=human&&won&&core.length?'保持原牌表，交換上述出牌與其他開局的優先順序，對照前兩回合場面。':
      '先保持牌表，對照不同起手與先後手，累積可比較的戰局。';
    builds.push({seat,detail,advice,add:[]});
  }
  return {builds,answer:distinct(targets,4)};
}

export function coach(report,catalog){
  const registry=catalog.cards,online=report.mode==='online';
  const events=report.events.map((e,index)=>({...e,index}));
  const byTurn=new Map();
  for(const e of events){
    if(!byTurn.has(e.turn))byTurn.set(e.turn,[]);
    byTurn.get(e.turn).push(e);
  }
  const profiles=[],lessons=[],builds=[],selected=[];
  for(const seat of [1,2]){
    const human=online||seat===1;
    const fixed=!human&&(report.mode==='adventure'||report.level==='easy');
    const won=report.winner===seat;
    const {race,cards}=report.decks[seat-1];
    const deck=composition(cards,registry);
    const own=events.filter(e=>e.actor===seat),opp=events.filter(e=>e.actor!==seat);
    const played=own.filter(action),foeMagic=opp.filter(e=>e.kind==='spell');
    const wins=own.filter(e=>e.kind==='attackWin'),losses=own.filter(e=>e.kind==='attackLoss');
    const hits=own.filter(e=>e.kind==='counterHit'),stopped=opp.filter(e=>e.kind==='counterHit');
    const threats=opp.filter(e=>e.kind==='attackWin');
    const casts=played.filter(e=>e.kind==='spell');
    const ward=foeMagic.some(e=>['魔抗鐵拳','法術保護','符咒獸人的符咒帽','妖精靈魂碎片'].includes(e.card));
    const inDeck=n=>Object.hasOwn(cards,n);
    const units=played.filter(entered);
    const seq=sequences(own);
    const chains=pairs(seq.map(({a,b})=>[a.card,b.card]),4);
    const opening=names(played.filter(e=>e.turn<=2),4);
    const core=distinct([...wins,...hits,...own.filter(e=>e.kind==='effect'),...played].map(e=>e.card).filter(inDeck),4);
    const style=(online?'玩家 '+seat:human?'玩家':'電腦')+(report.first===seat?'先手':'後手')+
      (won?'獲勝':'落敗')+'，'+(played.length?'前兩回合'+(opening.length?'用過'+display(opening.slice(0,2)):'未記到出牌')+
      '，本場進攻成功 '+wins.length+' 次、戰敗 '+losses.length+' 次，施法 '+casts.length+' 次。':
      '可用出牌資料有限，保留牌表供比較。');
    profiles.push({seat,race,deck,opening,core,style,chains});
    const candidates=[];
    const offer=(e,kind,title,detail,advice,weight,card=e.card,target=e.target)=>{
      candidates.push({weight,step:{seat,turn:e.turn,index:e.index,kind,title,detail,advice,card:card||'',target:target||''}});
    };
    const first=played[0];
    if(first)offer(first,'play',first.kind==='spell'?'首張施法':entered(first)&&first.kind==='summon'?'首個召喚':'首張打出',
      '最早記到'+(first.kind==='play'?'打出':first.kind==='summon'?'召喚':'使用')+'「'+first.card+'」。'+
      (inDeck(first.card)?'構築收錄 '+cards[first.card]+' 張。':'牌表未列此卡，不能據此推定起手。'),
      first.kind==='summon'?'核對召喚來源與後續可打出次數，比較先建立前排與先召喚的結果。':
      '在同樣起手及合法條件下測試先後順序，對照第二回合可進攻的單位數。',4);
    else if(own.length)offer(own[0],'play','出牌紀錄有限','本場有行動，但沒有打出、召喚或施法紀錄。',
      '保留本局供觀察，勿據此判定起手或換牌偏好。',2);
    for(const {a,b,trigger,repeated,next,quality} of seq.slice(0,2)){
      const detail='第 '+a.turn+' 回合「'+a.card+'」'+(trigger?'有發動效果紀錄，':'，')+
        (next?'第 '+b.turn+' 回合':'同回合')+'接著'+(b.kind==='play'?'打出':b.kind==='summon'?'召喚':'使用')+
        '「'+b.card+'」。'+(repeated?'後者本場先前已出現，回收目標未記錄。':'');
      const advice=repeated?'比較先回收再用與延後回收，確認墓地確有符合條件的牌。':
        trigger?'保留可配合的牌與入場空格，核對效果結算後實際增加的單位或獎勵。':
        '用相同牌表對照此順序與其他合法次序，分開比較總分和可用手牌。';
      offer(b,'chain',repeated?'回收後再度使用':trigger?'效果後接續出牌':next?'跨回合出牌':'同回合出牌',detail,advice,4+quality,a.card,b.card);
    }
    if(!human)for(const replay of report.replays||[])reviewReplay(replay,own,offer);
    const stats=!human&&report.decisions?.length?decisions(report.decisions,byTurn,seat,offer):null;
    if(losses.length){
      const e=losses.at(-1);
      offer(e,'attack','進攻戰敗','「'+e.card+'」對「'+e.target+'」進攻戰敗。戰敗不一定會離場。',
        e.target==='禁衛軍獸人'?'把禁衛軍獸人防守時的加攻與轉移機會納入比較，另試保留直立。':
        '對照防守開始後的戰力、可轉移位置及抗性，再測改選目標或佈陣。',8);
    }
    if(wins.length){
      const e=wins.at(-1);
      offer(e,'attack','進攻成功','「'+e.card+'」進攻「'+e.target+'」成功，本場有 '+wins.length+' 次進攻成功。',
        '保留此對位作為比較，測試對方有合法防守回應時能否維持優勢。',6);
    }
    if(threats.length){
      const e=threats.at(-1);
      offer(e,'defense','防守對位失利','「'+e.target+'」遭對方「'+e.card+'」進攻成功。'+
        (stats?'另參照本回合防守統計。':'本局沒有逐次合法選項資料。'),
        ward?'確認對手有無取得抗性，優先測試強化自己的防守單位。':
        '若佈陣合法，改測先由阻擋單位守前排，對照本次戰鬥後星數。',7,e.target,e.card);
    }
    if(stopped.length){
      const e=stopped.at(-1);
      offer(e,'spell','施法遭反制','「'+e.target+'」被對方「'+e.card+'」無效。',
        '若有兩張以上合法魔法，測試先用影響較小的一張，觀察關鍵魔法能否結算。',9,e.target,e.card);
    }
    if(hits.length){
      const e=hits.at(-1);
      offer(e,'counter','成功反制','「'+e.card+'」使「'+e.target+'」無效。',
        '在相同條件下比較立刻回應與留給下一張威脅，檢查回合結束時的分差。',8);
    }else{
      const e=own.find(e=>e.kind==='counter');
      if(e)offer(e,'counter','反制宣告','「'+e.card+'」回應「'+e.target+'」。'+
        (report.build<112?'此版本沒有反制成功事件。':'未記錄此反制成功。'),
        '檢查後續反制與條件是否完成，單憑宣告不計入成功次數。',6);
    }
    const used=casts.find(e=>defense.has(e.card))||casts[0];
    if(used&&!stopped.some(x=>x.target===used.card&&x.turn===used.turn))offer(used,'spell','施法時機',
      '第 '+used.turn+' 回合使用「'+used.card+'」。施法紀錄未提供最終指定目標。',
      defense.has(used.card)?'比較合法窗口內提早使用與保留給下一次威脅的戰果。':
      '檢查是否需先完成其他增益，另測保留此牌到下一個合法時機。',5);
    const build=buildAdvice({seat,cards,deck,registry,fixed,attacks:threats,magic:foeMagic,ward,stats,human,won,core});
    builds.push(...build.builds);
    // A CPU's own successful moves must never become positive training labels.
    // Human recommendations still need population-level evidence and self-play.
    const humanSeq=human?seq:[];
    const play=human?distinct([...wins.map(e=>e.card),...units.map(e=>e.card)].filter(n=>n!=='小旅人'&&
      units.some(e=>e.card===n)),4):[];
    const spells=human?distinct([...hits.filter(e=>e.card!=='魔法炸彈客'),...casts]
      .filter(e=>!stopped.some(x=>x.target===e.card&&x.turn===e.turn)).map(e=>e.card),3):[];
    lessons.push({seat,play,spells,
      include:human?distinct([...play,...spells,...hits.map(e=>e.card)].filter(n=>inDeck(n)&&!registry[n]?.extra),5):[],
      pairs:pairs(humanSeq.filter(x=>!x.next&&entered(x.a)&&entered(x.b)).map(x=>[x.a.card,x.b.card])),
      chains:pairs(humanSeq.filter(x=>x.next).map(x=>[x.a.card,x.b.card])),
      protect:human?names(own.filter(e=>e.kind==='rear'),3):[],
      avoid:pairs(losses.map(e=>[e.card,e.target]),4),caution:pairs(stopped.map(e=>[e.target,e.card])),
      answer:build.answer,threats:names([...threats,...foeMagic,...stopped],5)});
    // Diversify the first six slots per seat. Fill any unused space with the
    // strongest remaining examples from either side below.
    const kinds=new Set();
    for(const c of candidates.sort((a,b)=>b.weight-a.weight)){
      if(!kinds.has(c.step.kind)){kinds.add(c.step.kind);c.weight+=10}
      selected.push(c);
    }
  }
  const steps=selected.sort((a,b)=>b.weight-a.weight).slice(0,12)
    .map(x=>x.step).sort((a,b)=>a.index-b.index||a.seat-b.seat);
  return {profiles,steps,builds,lessons};
}
