import {coach} from './coach.mjs';
import {filmStore} from './film.mjs';
import {studyLessons} from './video-lessons.mjs';
import {plan,reviewResearch,videoPlan,researchPlan,leaguePlan,lineEvidence,lineProposal,tacticBook,rosterPlan,rosterVariants,screenPairs,targetedRule} from './plans.mjs';
import {validResult,decisionNames,decisionGroups,screenPlan,finishScreen,validScreen,validStudy,makeFixtures,pairingCoverage,opponentCounts} from './screen.mjs';
import {newModel,trainingRows,trainMatch} from './study-model.mjs';
import catalog from './catalog.json' with {type:'json'};
import {buildDeck} from './room.mjs';
import {BUILD,SIMULATOR,LINE_NAMES,OPENINGS,CORE_CHOICES,checkCoreRule} from './learning-version.mjs';
import {features,levels,gate,TRIAL_PAIRS,setbacks,failureSummary,replayPairs,humanTrends,imitatePlayers} from './strategy.mjs';

const send=(body,status=200)=>Response.json(body,{status,headers:{'cache-control':'private, no-store'}});
const fail=(error,status=400)=>send({error},status);
const ok=data=>send({ok:true,...data});
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const seat=n=>n===1||n===2;
const card=n=>typeof n==='string'&&Object.hasOwn(catalog.cards,n);
const kinds=['play','summon','spell','counter','effect','attackWin','attackLoss','arrange','rear','front','counterHit'];
// Last published runner without a simulator field. This is the digest
// measured against its exact Git checkout, not a minimum version number.
const runner102='29f679fd1fdf5bab10fd8718a25e9c91c0ecab484dd4a3f8cc05ba84c8d1d542';
function compatibleRunner(b){
  if(!Number.isSafeInteger(b.build)||b.build<98)return false;
  if(b.simulator!==undefined)return b.simulator===SIMULATOR;
  return b.build===BUILD||b.build===102&&SIMULATOR===runner102;
}

// Replay attachments are optional public evidence. Reject unknown fields, concealed
// zones and outcomes without a matching battle. Never deserialize a game save.
const slot=s=>typeof s==='string'&&/^[fb][1-5]$/.test(s);
const stat=n=>Number.isSafeInteger(n)&&Math.abs(n)<10000;
function validReplay(t,events){
  if(!exact(t,['turn','from','to','card','target','board','options','outcome'])||
     !Number.isInteger(t.turn)||t.turn<1||t.turn>200||!slot(t.from)||!slot(t.to)||
     !card(t.card)||!card(t.target)||!Array.isArray(t.board)||t.board.length<2||t.board.length>20||
     !Array.isArray(t.options)||t.options.length<2||t.options.length>4)return false;
  const grid=new Map(),seen=new Set();
  for(const u of t.board){
    if(!Array.isArray(u)||u.length!==6)return false;
    const [p,k,name,state,power,star]=u;
    if(!seat(p)||!slot(k)||!card(name)||!['up','atk','rest'].includes(state)||
       !(power===null||stat(power))||!stat(star)||grid.has(p+k))return false;
    grid.set(p+k,u);
  }
  if(grid.get(2+t.from)?.[2]!==t.card||grid.get(1+t.to)?.[2]!==t.target)return false;
  for(const [i,o] of t.options.entries()){
    if(!exact(o,['from','place','to','atk','def','win','score'])||typeof o.win!=='boolean'||
       ![o.atk,o.def,o.score].every(stat))return false;
    if(i===t.options.length-1){
      if(o.from!==''||o.place!==''||o.to!==''||o.win||o.atk||o.def||o.score)return false;
    }else{
      if(!slot(o.from)||!slot(o.place)||!slot(o.to)||grid.get(2+o.from)?.[3]!=='up'||
        !grid.has(1+o.to)||(o.place!==o.from&&grid.has(2+o.place))||
        (i===0&&(t.from!==o.from||t.to!==o.to))||seen.has(o.from+o.place+o.to))return false;
      seen.add(o.from+o.place+o.to);
    }
  }
  const r=t.outcome;
  return exact(r,['turn','from','to','card','target','atk','def','win'])&&
    (r.turn===t.turn||r.turn===t.turn+1)&&slot(r.from)&&slot(r.to)&&
    card(r.card)&&card(r.target)&&stat(r.atk)&&stat(r.def)&&typeof r.win==='boolean'&&
    events.some(e=>e.turn===r.turn&&e.actor===2&&e.card===r.card&&e.target===r.target&&
      e.kind===(r.win?'attackWin':'attackLoss'));
}
// Rebuild a canonical, bounded record. No personal labels, seat credentials, note
// text, opening hands, shuffle order, IP, user IDs, or per-match time in storage.
// Only aggregates from the current build. Missing fields are not zero samples.
export function decisionQuality(rows,build){
  const groups=new Map();
  for(const row of rows){
    if(row.build!==build||!row.quality||!['normal','hard'].includes(row.level))continue;
    const m=JSON.parse(row.quality),key=row.level+'|'+row.race;
    if(!groups.has(key))groups.set(key,{level:row.level,race:row.race,games:0,effects:0,empty:0,deploys:0,net:0,attacks:0,misses:0});
    const sum=groups.get(key);sum.games++;
    for(const name of ['effects','empty','deploys','net','attacks','misses'])sum[name]+=m[name];
  }
  return Array.from(groups.values());
}
// v240 只接受公開格位、卡名、行動階段及手牌支付數量，拒絕任何附帶的隱藏內容。
const phaseInfo=a=>seat(a?.active)&&Number.isInteger(a.phase)&&a.phase>=0&&a.phase<=4;
function validActionAudit(a,kind){
  if(!phaseInfo(a))return false;
  const keys=['phase','active'];
  if(kind==='play'||kind==='summon'){
    if(!slot(a.slot)||!seat(a.owner)||a.source!==''&&!card(a.source))return false;
    keys.push('route','slot','owner','source');
    if(['standard','grave','forest'].includes(a.route)){
      keys.push('handCost','tributes');
      if(![2,3].includes(a.phase)||!Number.isInteger(a.handCost)||a.handCost<0||a.handCost>20||
         !Array.isArray(a.tributes)||a.tributes.length>20||a.tributes.some(t=>!exact(t,['owner','slot','card'])||
         !seat(t.owner)||!slot(t.slot)||!card(t.card)))return false;
    }else if(!['extra','summon','release'].includes(a.route))return false;
  }else if(kind==='attackWin'||kind==='attackLoss'){
    keys.push('attacker','source');
    if(!card(a.attacker)||a.source!==''&&!card(a.source))return false;
  }
  return exact(a,keys);
}
function validDeclaration(a){
  return exact(a,['turn','actor','active','phase','route','source','attacker','slot'])&&phaseInfo(a)&&
    seat(a.actor)&&Number.isInteger(a.turn)&&a.turn>=1&&a.turn<=200&&slot(a.slot)&&card(a.attacker)&&
    (a.route==='attack'?a.source===''&&a.phase===3&&a.actor===a.active:
      ['arrangeAttack','extraAttack'].includes(a.route)&&card(a.source));
}
export function cleanReport(r,paired,archived=false){
  const declarations=r&&Object.hasOwn(r,'declarations');
  const extended=r&&Object.hasOwn(r,'replays'),choices=r&&Object.hasOwn(r,'decisions');
  const styled=r&&Object.hasOwn(r,'aiLine'),quality=r&&Object.hasOwn(r,'quality');
  const personal=r&&Object.hasOwn(r,'aiPersona'),sampled=r&&Object.hasOwn(r,'tactics');
  const branch=personal&&r.build>=201&&Number.isInteger(r.aiLine)&&r.aiLine>=10&&r.aiLine<100;
  if(personal&&(r.build<189||!styled||!branch&&!(r.build>=199?[-1,0,1,2,3]:[-1,0,1]).includes(r.aiLine)||!['assault','guard','balanced','control','combo','adaptive'].includes(r.aiPersona)))return null;
  if(styled&&(r.build<144||r.mode!=='solo'||!['normal','hard'].includes(r.level)||!branch&&!(r.build>=174?[-1,0,1,2,3]:[-1,0,1]).includes(r.aiLine)))return null;
  if(!exact(r,['build','mode','level',...(styled?['aiLine']:[]),...(personal?['aiPersona']:[]),...(sampled?['tactics']:[]),'scores','first','winner','decks','events',...(declarations?['declarations']:[]),...(extended?['replays']:[]),...(choices?['decisions']:[]),...(quality?['quality']:[])])||
    !(archived?Number.isSafeInteger(r.build)&&r.build>=81&&r.build<=BUILD:r.build===BUILD)||
    !seat(r.first)||!seat(r.winner)||!Array.isArray(r.scores)||r.scores.length!==2||
    !r.scores.every(s=>Number.isInteger(s)&&Math.abs(s)<10000)||
    !Array.isArray(r.events)||!r.events.length||r.events.length>1000||
    !Array.isArray(r.decks)||r.decks.length!==2)return null;
  if(paired?r.mode!=='online'||r.level!=='pvp':
    !levels.includes(r.level)||!['adventure','solo'].includes(r.mode))return null;
  if(personal&&!branch&&r.aiLine>=2&&!LINE_NAMES[r.decks[1]?.race]?.[r.aiLine])return null;
  const decks=[];
  for(const d of r.decks){
    if(!exact(d,['race','cards'])||!d.cards||typeof d.cards!=='object'||Array.isArray(d.cards)||
        Object.keys(d.cards).length>512||!Object.keys(d.cards).every(card))return null;
    try{buildDeck(d)}catch{return null}
    decks.push({race:d.race,cards:Object.fromEntries(Object.keys(d.cards).sort().map(n=>[n,d.cards[n]]))});
  }
  const events=[];
  let last=1;
  for(const e of r.events){
    const countdown=e?.countdown===true;
    if(countdown&&r.build<225||!countdown&&events.at(-1)?.countdown)return null;
    const audited=e&&Object.hasOwn(e,'audit');
    if(audited&&(r.build<240||!validActionAudit(e.audit,e.kind)))return null;
    if(!exact(e,['turn','actor','kind','card','target',...(audited?['audit']:[]),...(countdown?['countdown']:[])])||!seat(e.actor)||!Number.isInteger(e.turn)||e.turn<last||e.turn>200||
        !kinds.includes(e.kind)||(e.kind==='arrange'?e.card!=='':!card(e.card))||e.target!==''&&!card(e.target))return null;
    if(e.kind==='counterHit'&&(r.build<112||!e.target||!events.some(x=>x.kind==='counter'&&
       x.actor===e.actor&&x.turn===e.turn&&x.card===e.card&&x.target===e.target)))return null;
    last=e.turn;
    events.push({turn:last,actor:e.actor,kind:e.kind,card:e.card,target:e.target,...(audited&&{audit:e.audit}),...(countdown&&{countdown})});
  }
  const clean={build:r.build,mode:r.mode,level:r.level,first:r.first,winner:r.winner,scores:r.scores,decks,events};
  if(declarations){
    if(r.build<240||!Array.isArray(r.declarations)||r.declarations.length>200||!r.declarations.every(validDeclaration))return null;
    clean.declarations=r.declarations;
  }
  if(quality){
    const m=r.quality,keys=['effects','empty','deploys','net','attacks','misses'];
    if(paired||!personal||r.build<223||!exact(m,keys)||
       keys.some(k=>!Number.isSafeInteger(m[k])||k!=='net'&&(m[k]<0||m[k]>10000))||
       m.misses>m.attacks||m.empty>m.effects||Math.abs(m.net)>m.deploys*20000||
       !m.deploys&&!m.attacks&&!m.effects)return null;
    clean.quality=Object.fromEntries(keys.map(k=>[k,m[k]]));
  }
  if(styled)clean.aiLine=r.aiLine;
  if(personal)clean.aiPersona=r.aiPersona;
  if(sampled){
    if(!personal||r.build<193||!Array.isArray(r.tactics)||!r.tactics.length||r.tactics.length>200)return null;
    clean.tactics=[];
    let previous=0;
    for(const t of r.tactics){
      if(!exact(t,['turn','mode','gap'])||!Number.isInteger(t.turn)||t.turn<=previous||t.turn>200||
          !Number.isInteger(t.gap)||Math.abs(t.gap)>=20000||
          !['assault','guard','balanced','control','combo'].includes(t.mode)||
          (r.aiPersona!=='adaptive'&&r.aiPersona!==t.mode))return null;
      clean.tactics.push({turn:t.turn,mode:t.mode,gap:t.gap});
      previous=t.turn;
    }
  }
  if(extended){
    if(paired||r.build<112||!Array.isArray(r.replays)||r.replays.length<1||r.replays.length>3||
       !r.replays.every((t,i)=>validReplay(t,events)&&(!i||t.turn>r.replays[i-1].turn)))return null;
    clean.replays=r.replays;
  }
  if(choices){
    const valid=(v,spell=false)=>{
      const keys=['windows','ready','used','held','empty','blocked',...(spell?['resolved']:[])];
      return exact(v,keys)&&keys.every(k=>Number.isSafeInteger(v[k])&&v[k]>=0&&v[k]<=1000)&&
        v.windows===v.ready+v.empty+v.blocked&&v.ready===v.held+v.used&&(!spell||v.resolved<=v.windows);
    };
    if(paired||r.build<113||!Array.isArray(r.decisions)||!r.decisions.length||r.decisions.length>200||
       !r.decisions.every((d,i)=>exact(d,['turn','defense','counter'])&&Number.isInteger(d.turn)&&
         d.turn>(r.decisions[i-1]?.turn||0)&&d.turn<=200&&valid(d.defense)&&valid(d.counter,true)&&
         d.defense.windows+d.counter.windows>0))return null;
    clean.decisions=r.decisions;
  }
  return clean;
}
// The old AI report explicitly offered a game to the administrator to improve
// AI play. Read only the original attachment and standard heading. Never copy
// prose or derive a card from a partial name, a guessed action or a deck list.
export function historyReport(record,created){
  const b=record.battle;
  if(record.learning||record.kind!=='改善建議'||record.category!=='AI 對戰'||b?.version!==1)return null;
  const [head,result,player,ai]=record.description.split(/\r?\n/);
  const match=/^AI 戰況 v(\d+) · (單機|冒險) · (簡單|普通|困難) · 第 (\d+) 回合$/.exec(head);
  if(!match||match[2]!==b.mode||match[3]!==b.difficulty||Number(match[4])!==b.turns.at(-1)?.turn||
      !result?.startsWith((b.firstPlayer===1?'玩家':'AI')+'先手 · '+(b.winner===1?'玩家':'AI')+'獲勝 · '))return null;
  const scores=[player,ai].map((line,i)=>{
    const prefix=(i?'AI '+b.ai.race:'玩家 '+b.player.race)+' · 總分 ';
    return line?.startsWith(prefix)?Number(/^(-?\d+) · 獎勵 /.exec(line.slice(prefix.length))?.[1]):NaN;
  });
  const build=Number(match[1]),events=[];
  for(const {turn,actions} of b.turns){
    for(const {actor,text} of actions){
      const add=(kind,name='',target='')=>{
        if((kind==='arrange'||card(name))&&(!target||card(target)))events.push({actor,turn,kind,card:name,target});
      };
      let m;
      if(text==='選擇佈陣')add('arrange');
      else if((m=/^(打出單位|召喚單位|效果發動) (.+?)(?: [FB][1-5])?$/.exec(text)))
        add(m[1]==='打出單位'?'play':m[1]==='召喚單位'?'summon':'effect',m[2]);
      else if((m=/^使用魔法 (.+)$/.exec(text)))add('spell',m[1]);
      else if((m=/^以「([^」]+)」反制「([^」]+)」$/.exec(text)))add('counter',m[1],m[2]);
      else if((m=/^魔法炸彈客 · 除外自身與牌庫頂一張牌，使「([^」]+)」無效並除外。$/.exec(text)))add('counter','魔法炸彈客',m[1]);
      else if((m=/^[FB][1-5] (.+)（攻 -?\d+）進攻 [FB][1-5] (.+)（[攻星] -?\d+） · (進攻|防守)方勝$/.exec(text)))
        add(m[3]==='進攻'?'attackWin':'attackLoss',m[1],m[2]);
    }
  }
  const report=cleanReport({build,events,scores,...(Object.hasOwn(b,'aiLine')?{aiLine:b.aiLine}:{}),
    ...(Object.hasOwn(b,'aiPersona')?{aiPersona:b.aiPersona}:{}),level:({簡單:'easy',普通:'normal',困難:'hard'})[b.difficulty],
    first:b.firstPlayer,winner:b.winner,mode:b.mode==='冒險'?'adventure':'solo',
    decks:[b.player,b.ai].map(d=>({race:d.race,cards:Object.fromEntries([...d.main,...d.extra].map(c=>[c.name,c.count]))}))},false,true);
  if(!report||!matchesBattle(b,report)||!report.events.some(e=>e.actor===1&&e.kind==='play'))return null;
  // Freeze the historical set by server receipt time. An editable v95 heading
  // in a new, unshared report cannot make it eligible for learning.
  const eligible=build<99&&Number.isFinite(Date.parse(created))&&Date.parse(created)<Date.parse('2026-12-17T14:53:39Z');
  return {report,eligible};
}
function matchesBattle(battle,r){
  if(!r||!battle||r.mode!==(battle.mode==='冒險'?'adventure':'solo')||
    r.level!==({簡單:'easy',普通:'normal',困難:'hard'})[battle.difficulty]||
    r.aiLine!==battle.aiLine||r.aiPersona!==battle.aiPersona||r.first!==battle.firstPlayer||r.winner!==battle.winner)return false;
  return [battle.player,battle.ai].every((side,i)=>{
    const d=r.decks[i],all=side.main.concat(side.extra);
    return d.race===side.race&&all.length===Object.keys(d.cards).length&&
      new Set(all.map(c=>c.name)).size===all.length&&
      all.every(c=>d.cards[c.name]===c.count)&&
      side.main.every(c=>!catalog.cards[c.name].extra)&&side.extra.every(c=>catalog.cards[c.name].extra);
  });
}
const empty=()=>({easy:{},normal:{},hard:{}});
// Only the feedback Worker has this bridge. The Pages adapter never accepts
// a public import by id or forwards a player's letter to the learning object.
export function manualLearning(dispatch){
  return {
    build:BUILD,
    history:historyReport,
    validate(battle,raw,stored=false){
      return matchesBattle(battle,cleanReport(raw,false,stored));
    },
    async deliver(report,legacy=false){
      const res=await dispatch(new Request('https://learning.internal/'+(legacy?'legacy':'manual'),{
        method:'POST',body:JSON.stringify(report)
      }));
      if(!res.ok)return 'pending';
      const data=await res.json();
      if(data.ok!==true)return 'pending';
      return data.duplicate?'duplicate':'included';
    }
  };
}
const fingerprint=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),n=>n.toString(16).padStart(2,'0')).join('');
// Old logs lack placement events, but still have the ordered public plays.
// This relaxed comparison is used only when reconciling the frozen archive
// against a separately shared automatic report from the same release.
const matchKey=r=>JSON.stringify([r.build,r.mode,r.level,r.first,r.winner,r.scores,r.decks,
  r.events.filter(e=>['play','summon','spell'].includes(e.kind)).map(e=>[e.turn,e.actor,e.kind,e.card])]);
const lineTotals=race=>LINE_NAMES[race].map(()=>({wins:0,games:0}));
// Smoothing keeps an early 100% record from getting zero estimated variance.
// This is a conservative selection heuristic, not a claim of significance.
function preferredLine(pair){
  if(pair.slice(0,2).some(x=>x.games<12))return null;
  const [top,...others]=pair.map(({wins,games},i)=>({i,games,p:(wins+1)/(games+2)}))
    .filter(x=>x.games>=12).sort((a,b)=>b.p-a.p);
  const variance=x=>x.p*(1-x.p)/(x.games+2);
  return others.every(x=>top.p-x.p>=Math.max(.1,1.96*Math.sqrt(variance(top)+variance(x))))?top.i:null;
}
function trialLines(job,wins,outcome){
  if(job.level==='easy'||!outcome||outcome.errors||!exact(wins,catalog.races))return null;
  // The 304-pair league screen uses styles. The independent holdout
  // always rotates real lines, just like formal() and pairingCoverage().
  const grid=makeFixtures({...job,league:false},catalog.races,LINE_NAMES);
  const rows=Object.fromEntries(catalog.races.map(other=>[other,Array.from({length:grid.own},()=>({wins:0,games:0}))]));
  for(let i=0;i<job.pairs;i++){
    const {other,ownRound}=grid.at(i);
    rows[other][ownRound].games++;
  }
  let total=0;
  for(const [other,pair] of Object.entries(rows)){
    if(!exact(wins[other],pair.map((_,i)=>String(i))))return null;
    for(const [i,x] of pair.entries()){
      const n=wins[other][i];
      if(!Number.isSafeInteger(n)||n<0||n>x.games)return null;
      x.wins=n;total+=n;
    }
  }
  // Branches count in the outcome but must never be attributed to a built-in index.
  for(const pair of Object.values(rows))pair.length=LINE_NAMES[job.race].length;
  return total===outcome.baseWins?rows:null;
}

// Only explicit observations. A research pool, a sideboard or an inferred
// combo does not establish inclusion. Keep frame evidence out of the denominator.
const witnessed={
  jdRyLpM5WEo:'黑喵','9RSBJg-46OI':'獸人弓箭手|獸人弓箭手的弓箭',QhIji9GHBMI:'傳送門|藥水NPC',
  'wknc-bVy7BY':'番茄之子|調色盤',tukiAFZ9DoU:'飛天山羊|金山羊',RZxvZbFzJ8w:'碳交易所',
  uWiyxXWgREk:'紅中哥|發財哥|白板哥|大三元','8jfJNArmtlc':'鋼鐵哥|抗性機器人|X-200',
  ATrXF7Bvz90:'燈籠小鬼|牆壁妖怪',Wh4QRSvOPHI:'飄飄喵|醫療喵',
  'table-goat-recycle':'飛天山羊|阿姨山羊|魔法山羊','table-art-block':'拿波崙|大鵰 像|三腳鼎',
  'table-yokai-front':'雨傘妖怪|牆壁妖怪|長脖子的女人','table-bone-return':'除屍雞|迷你骷|骷髏頭',
  'table-mushroom':'金幣蘑菇|黑蘑法師 黑菇|加命蘑菇','table-cat-pressure':'虎老大|黑喵',
  'table-traveler':'機械旅人|勇氣旅人','table-orc':'躺平獸人|破甲獸人',
  'table-steam':'蒸汽機器人|蒸汽魔盜團 人偶師','table-carbon':'塑膠袋浪人|旅人噴碳車',
  'table-village':'逃離神殿的野神|超級賽野人|學會投資的野人','table-hero':'見習弓箭手|熱心勇者',
  'table-machine':'鋼鐵哥|暗黑巨大冷藏櫃|抗性機器人|恐怖的垃圾收藏家','table-candy':'小熊軟糖|黑暗甜點界 香菇軟糖',
  'table-island':'臭豆腐屍|龍虎派師姐|沒花鹿','table-power':'碳排放收集獸|開開關關旅人',
  'table-garden':'播種小童|小農夫|胖胖仙人掌','table-fairy':'妖精弓箭手|淨化老妖精',
  'table-yokai-pierce':'雨傘妖怪|土蜘蛛','table-bone-pierce':'迷你骷|大骷','table-hero-supply':'見習弓箭手|藥水NPC'
};
export function coreEvidence(decks,lessons){
  const byRace=new Map(catalog.races.map(r=>[r,{seen:new Set(),votes:[[],...LINE_NAMES[r].map(()=>[])],clips:new Map(),guides:new Set()}]));
  function eligible(r,n){
    const c=catalog.cards[n];
    return c&&!c.extra&&!c.banned&&c.limit>0&&n!=='小旅人'&&(c.race===r||catalog.neutral.includes(c.race));
  }
  function add(race,cards,guide=false){
    const data=byRace.get(race);
    if(!data||!cards)return;
    const main=Object.entries(cards).filter(([n])=>!catalog.cards[n]?.extra).sort(([a],[b])=>a<b?-1:a>b?1:0);
    if(main.some(([n,k])=>!eligible(race,n)||!Number.isInteger(k)||k<1||k>catalog.cards[n].limit)||
      main.reduce((a,[,k])=>a+k,0)!==20)return;
    const id=JSON.stringify(main),names=new Set(main.map(([n])=>n));
    if(data.seen.has(id)&&!guide)return;
    try{buildDeck({race,cards:Object.fromEntries(main)})}catch{return}
    if(guide)for(const n of names)data.guides.add(n);
    if(data.seen.has(id))return;
    data.seen.add(id);data.votes[0].push(names);
    const lines=OPENINGS[race];
    const score=lines.map(keys=>keys.filter(n=>names.has(n)&&!lines.some(other=>other!==keys&&other.includes(n))).length);
    const best=score.indexOf(Math.max(...score));
    if(score[best]>=2&&score.lastIndexOf(score[best])===best)data.votes[1+best].push(names);
  }
  for(const v of lessons){
    const data=byRace.get(v.race);
    if(!data)continue;
    if(v.kind==='guide'){
      const cards={};
      for(const n of v.deck)cards[n]=(cards[n]||0)+1;
      add(v.race,cards,true);
      continue;
    }
    const batch=v.kind==='batch',id=batch?v.id.replace(/-\d+$/,''):v.id;
    for(const n of batch?v.deck:(witnessed[id]?.split('|')||[])){
      if(!eligible(v.race,n)||!batch&&!v.observed.includes(n))continue;
      if(!data.clips.has(n))data.clips.set(n,new Set());
      data.clips.get(n).add(id);
    }
  }
  for(const {race,cards} of decks)add(race,cards);
  const detail={},cores={},provisional={};
  for(const [race,{votes,clips,guides}] of byRace){
    const groups=votes.map((sets,i)=>{
      const counts=new Map();
      for(const names of sets)for(const n of names)counts.set(n,(counts.get(n)||0)+1);
      const cards=[];
      if(sets.length>=5)for(const [name,count] of counts){
        if(count*10<sets.length*7)continue;
        cards.push({name,count,clips:clips.get(name)?.size||0,guide:guides.has(name)});
      }
      cards.sort((a,b)=>b.count-a.count||b.clips-a.clips||Number(b.guide)-Number(a.guide)||
        Number(catalog.cards[b.name].race===race)-Number(catalog.cards[a.name].race===race)||(a.name<b.name?-1:1));
      const group={scope:i?LINE_NAMES[race][i-1]:'全族',total:sets.length,cards};
      if(i)return group;
      // Only disclose counts for known starter pieces inside the dashboard.
      const base=[...new Set([...OPENINGS[race].flat(),...(race==='喵喵賊'?['醫療喵']:[])])];
      group.base=base.filter(n=>eligible(race,n)).map(name=>({name,count:counts.get(name)||0}));
      if(sets.length>=2&&sets.length<5){
        const supported=[...counts].filter(([n,k])=>catalog.cards[n].race===race&&k*4>=sets.length*3&&
          (guides.has(n)||clips.has(n)||base.includes(n)))
          .map(([name,count])=>({name,count,clips:clips.get(name)?.size||0,guide:guides.has(name)}))
          .sort((a,b)=>b.count-a.count||Number(b.guide)-Number(a.guide)||b.clips-a.clips||
            Number(base.includes(a.name))-Number(base.includes(b.name))||(a.name<b.name?-1:1));
        const tentative=OPENINGS[race].map((own,i)=>{
          const n=supported.find(c=>own.includes(c.name)||!OPENINGS[race].some(keys=>keys.includes(c.name)));
          return n?[n.name]:[];
        });
        if(tentative.some(x=>x.length)){
          provisional[race]=tentative;
          group.provisional=supported.filter(c=>tentative.flat().includes(c.name));
        }
      }
      return group;
    });
    detail[race]=groups;
    // Publish only short lists of qualified names, never a deck or its source.
    const lines=OPENINGS[race].map((own,i)=>{
      // Unanimous race-wide main-deck evidence can also support a newly
      // introduced opener in older lines. Compatibility masks still apply.
      const universal=new Set(groups[0].cards.filter(c=>c.count===groups[0].total&&catalog.cards[c.name].race===race).map(c=>c.name));
      const exclusive=OPENINGS[race].flat().filter(n=>!own.includes(n)&&!universal.has(n));
      const rated=groups[i+1].total>=5?groups[i+1]:groups[0];
      const eligible=rated.cards.map(c=>c.name).filter(n=>!exclusive.includes(n)&&
        Object.hasOwn(CORE_CHOICES,n)&&(CORE_CHOICES[n][1]&(1<<i)));
      // Neutral spells cannot consume the race and line budgets.
      return [...eligible.filter(n=>catalog.cards[n].race===race).slice(0,9),
        ...eligible.filter(n=>catalog.neutral.includes(catalog.cards[n].race)).slice(0,4)];
    });
    if(lines.some(x=>x.length))cores[race]=lines;
  }
  return {detail,cores,provisional};
}

export function createLearningInbox(sql,atomic){
  sql('CREATE TABLE IF NOT EXISTS studies(seq INTEGER PRIMARY KEY AUTOINCREMENT,hash TEXT UNIQUE,build INTEGER,body TEXT)');
  sql('CREATE TABLE IF NOT EXISTS observations(seq INTEGER, race TEXT, sample TEXT)');
  sql('CREATE INDEX IF NOT EXISTS observations_race ON observations(race,seq)');
  sql('CREATE INDEX IF NOT EXISTS observations_seq ON observations(seq)');
  sql('CREATE TABLE IF NOT EXISTS learner(id INTEGER PRIMARY KEY,body TEXT)');
  sql('CREATE TABLE IF NOT EXISTS ai_results(seq INTEGER PRIMARY KEY, race TEXT, level TEXT, sample TEXT)');
  sql('CREATE INDEX IF NOT EXISTS ai_results_race ON ai_results(race,level,seq)');
  // One marker per report, even for two human seats. All updates are in the
  // same transaction as the report or its one-time historical backfill.
  sql('CREATE TABLE IF NOT EXISTS reviewed(seq INTEGER PRIMARY KEY, signals INTEGER NOT NULL)');
  sql('CREATE TABLE IF NOT EXISTS lessons(seq INTEGER,seat INTEGER,race TEXT,level TEXT,body TEXT,PRIMARY KEY(seq,seat))');
  sql('CREATE INDEX IF NOT EXISTS lessons_lookup ON lessons(race,level,seq)');
  sql('CREATE TABLE IF NOT EXISTS network(id INTEGER PRIMARY KEY, model TEXT NOT NULL)');
  sql('CREATE TABLE IF NOT EXISTS arena_lines(level TEXT,race TEXT,other TEXT,stats TEXT,pick INTEGER,PRIMARY KEY(level,race,other))');
  function recordLines({level,race},rows){
    const prior=new Map(sql('SELECT other,stats FROM arena_lines WHERE level=? AND race=?',level,race).map(x=>[x.other,JSON.parse(x.stats)]));
    for(const [other,pair] of Object.entries(rows)){
      const old=prior.get(other)||[];
      for(const [i,x] of pair.entries()){
        x.games+=old[i]?.games||0;x.wins+=old[i]?.wins||0;
      }
      sql('INSERT OR REPLACE INTO arena_lines VALUES(?,?,?,?,?)',level,race,other,JSON.stringify(pair),preferredLine(pair));
    }
  }
  function lineStats(s){
    const rows=new Map();
    function get(level,race,other){
      const key=[level,race,other].join('|');
      if(!rows.has(key))rows.set(key,{level,race,other,arena:lineTotals(race),shared:lineTotals(race),pick:null});
      return rows.get(key);
    }
    for(const x of sql('SELECT * FROM arena_lines')){
      const row=get(x.level,x.race,x.other);
      Object.assign(row.arena,JSON.parse(x.stats));row.pick=s.paused?null:x.pick;
    }
    for(const x of sql(`SELECT json_extract(body,'$.level') level,json_extract(body,'$.decks[1].race') race,
        json_extract(body,'$.decks[0].race') other,json_extract(body,'$.aiLine') variant,
        count(*) games,sum(json_extract(body,'$.winner')=2) wins
      FROM studies WHERE build>=144 AND (json_extract(body,'$.aiLine') IN (0,1)
        OR (build>=199 AND json_extract(body,'$.aiLine') IN (2,3) AND json_extract(body,'$.aiPersona') IS NOT NULL)
        OR (build>=201 AND json_extract(body,'$.aiLine') BETWEEN 10 AND 99 AND json_extract(body,'$.aiPersona') IS NOT NULL))
      GROUP BY level,race,other,variant`)){
      const row=get(x.level,x.race,x.other);
      if(x.variant>=10)(row.branches??={})[x.variant]={games:x.games,wins:x.wins};
      else row.shared[x.variant]={games:x.games,wins:x.wins};
    }
    return {races:catalog.races,names:LINE_NAMES,rows:[...rows.values()]};
  }
  const model=()=>JSON.parse(sql('SELECT model FROM network WHERE id=1')[0]?.model||'null')||newModel();
  function teach(seq,report,network){
    const review=coach(report,catalog);
    const rows=trainingRows(report,review,catalog),signals=trainMatch(network,rows,catalog);
    sql('INSERT INTO reviewed(seq,signals) VALUES(?,?)',seq,signals);
    for(const [i,row] of rows.entries()){
      sql('INSERT INTO lessons VALUES(?,?,?,?,?)',seq,i+1,row.race,row.level,JSON.stringify(row));
    }
  }
  function saveModel(m){
    sql('INSERT OR REPLACE INTO network(id,model) VALUES(1,?)',JSON.stringify(m));
  }
  const summary=()=>{
    const row=sql('SELECT count(*) games,coalesce(sum(signals),0) signals FROM reviewed')[0];
    return {...row,pending:sql('SELECT count(*) total FROM studies')[0].total-row.games};
  };
  function backfill(s){
    const batch=sql('SELECT s.seq,s.body FROM studies s LEFT JOIN reviewed r ON s.seq=r.seq WHERE r.seq IS NULL ORDER BY s.seq LIMIT 65');
    if(batch.length){
      const m=model();
      for(const {seq,body} of batch.slice(0,64))teach(seq,JSON.parse(body),m);
      saveModel(m);
    }
    if(!s.analysis113){
      // Previously evaluated samples can now nominate a different proposal.
      for(const race of catalog.races)for(const level of levels)delete s.seen[level+'|'+race];
      s.analysis113=true;save(s);
    }
    return batch.length<=64;
  }
  function pageReviews(rows){
    const reports=[],coaching=[];
    for(const {seq,body} of rows){
      const report=JSON.parse(body),{profiles,steps,builds}=coach(report,catalog);
      const signals=sql('SELECT signals FROM reviewed WHERE seq=?',seq)[0]?.signals||0;
      reports.push(report);
      coaching.push({profiles,steps,builds,learned:signals>0,signals});
    }
    return {reports,coaching};
  }
  function recentLessons(race,level){
    return ['human',level].flatMap(group=>sql('SELECT body FROM lessons WHERE race=? AND level=? ORDER BY seq DESC,seat LIMIT 240',race,group)
      .map(r=>JSON.parse(r.body)));
  }
  function indexStudy(seq,report){
    if(report.events.at(-1)?.turn<3||![1,2].every(p=>report.events.some(e=>e.actor===p)))return;
    const paired=report.mode==='online';
    for(const p of paired?[1,2]:[1]){
      const sample=features(report,p);
      if(sample.play.length)sql('INSERT INTO observations VALUES(?,?,?)',seq,report.decks[p-1].race,JSON.stringify(sample));
    }
    // AI results are risk evidence, never a vote for which cards to play.
    if(!paired)sql('INSERT OR REPLACE INTO ai_results VALUES(?,?,?,?)',seq,report.decks[1].race,report.level,JSON.stringify(setbacks(report)));
  }
  // Recompute the derived summaries, never replace original reports or approved policies.
  // Bound the work for large archives, including those with gaps after retention.
  function reindex(s){
    if(s.analysis112===true)return true;
    if(s.analysis112==null){
      s.analysis112=sql('SELECT COALESCE(MAX(seq),0) n FROM studies')[0].n+1;
      s.seen={};s.review={};
    }
    const batch=sql('SELECT seq,body FROM studies WHERE seq<? ORDER BY seq DESC LIMIT 65',s.analysis112);
    for(const {seq,body} of batch.slice(0,64)){
      sql('DELETE FROM observations WHERE seq=?',seq);
      indexStudy(seq,JSON.parse(body));s.analysis112=seq;
    }
    if(batch.length<=64)s.analysis112=true;
    save(s);
    return s.analysis112===true;
  }
  function evidence(){
    const races=new Map(catalog.races.map(race=>[race,{race,games:0,latest:0,ai:{},aiGames:{easy:0,normal:0,hard:0}}]));
    for(const {race,n,latest} of sql('SELECT race,count(distinct seq) n,max(seq) latest FROM observations GROUP BY race')){
      if(races.has(race))Object.assign(races.get(race),{games:n,latest});
    }
    for(const {race,level,latest,n} of sql('SELECT race,level,count(*) n,max(seq) latest FROM ai_results GROUP BY race,level')){
      if(races.has(race)){races.get(race).ai[level]=latest;races.get(race).aiGames[level]=n;}
    }
    return [...races.values()];
  }
  const recent=race=>sql('SELECT seq,sample FROM observations WHERE race=? ORDER BY seq DESC,rowid DESC LIMIT 240',race)
    .map(r=>({...JSON.parse(r.sample),seq:r.seq}));
  const negative=(race,level)=>sql(`SELECT a.sample, json_extract(s.body,'$.replays') scenes,
      json_extract(s.body,'$.mode') mode,json_extract(s.body,'$.winner') winner
      FROM ai_results a JOIN studies s ON s.seq=a.seq WHERE a.race=? AND a.level=? ORDER BY a.seq DESC LIMIT 240`,race,level)
    .map(r=>({...JSON.parse(r.sample),replayPairs:replayPairs({...r,replays:JSON.parse(r.scenes||'[]')})}));
  const latestFor=(r,level)=>Math.max(r.latest,r.ai[level]||0);
  // A v114 holdout with no swings could have been a completely inactive
  // proposal. Give that combination one measured screen without re-opening
  // unrelated completed comparisons or assuming those wins were evidence.
  const unmeasured=h=>h?.build===114&&h.track&&!h.errors&&h.same===TRIAL_PAIRS&&!h.passed;
  const jobs=s=>[s.job,...Object.values(s.lanes||{})].filter(Boolean);
  function cancelTrials(s){
    for(const job of jobs(s))if(!job.lineTest&&!job.experiment&&!job.videoKey&&!job.direct&&!job.focus)delete s.seen[job.level+'|'+job.race];
    s.job=null;s.lanes={};
    if(s.validation?.owners)s.validation.owners={};
  }
  // Keep one record per combination after it leaves the rolling 60-item list.
  sql('CREATE TABLE IF NOT EXISTS latest_trials(slot TEXT PRIMARY KEY, body TEXT NOT NULL)');
  function preview(label,rule,prior={}){
    const notes=[];
    const pretty=v=>Array.isArray(v)?v.join(' → '):v?.race||v;
    for(const [key,name] of Object.entries({include:'組牌',keep:'留牌',play:'優先出牌',spells:'施法',counters:'反制',pairs:'搭配',chains:'跨回合',protect:'保護',avoid:'慎攻',replayTargets:'重演改選',caution:'反制風險',matchups:'種族對策'})){
      const values=rule[key]||[],old=prior[key]||[];
      if(JSON.stringify(values)===JSON.stringify(old))continue;
      notes.push(name+' · '+(values.length?values.slice(0,3).map(pretty).join('、')+(values.length>3?' 等 '+values.length+' 項':''):'移除原設定'));
    }
    if((rule.attack||0)!==(prior.attack||0))notes.push('進攻調整 · '+(rule.attack||0)+'%');
    if(!!rule.contextual!==!!prior.contextual)notes.push(rule.contextual?'依局勢調整時機':'取消時機限制');
    if(!!rule.opening!==!!prior.opening)notes.push(rule.opening?'優先調整開局':'取消開局優先');
    if(!!rule.catBudget!==!!prior.catBudget)notes.push(rule.catBudget?'平價版主牌與備牌':'取消平價版組牌');
    if(!!rule.catRelay!==!!prior.catRelay)notes.push(rule.catRelay?'雙線接力與復活順序':'取消雙線接力偏好');
    if(rule.tempo!==prior.tempo)notes.push('局勢戰術 · '+(rule.tempo==='reserve'?'資源保留':rule.tempo?'落後追分':'移除'));
    if(JSON.stringify(rule.research)!==JSON.stringify(prior.research))
      notes.push('試組候選 · '+(rule.research?.pool.join('、')||'移除'));
    return {label,notes};
  }
  // A revision is tested once per difficulty, independent of the rolling
  // player archive, build updates and human evidence watermarks.
  const films=filmStore(sql,ok,fail);
  const allLessons=()=>[...studyLessons,...films.lessons()];
  // Use eligible games with at least one observed human play.
  // Read just the deck fields of the retained observations, never replay data.
  let cache;
  function coreStats(){
    const stamp=[sql('SELECT max(seq) n FROM studies')[0].n,sql('SELECT count(*) n FROM observations')[0].n,films.stamp()].join('.');
    if(cache?.stamp===stamp)return cache.data;
    function* humanDecks(){
      let cursor=0;
      for(;;){
        const rows=sql(`SELECT seq,json_extract(body,'$.decks[0]') firstDeck,
          CASE WHEN json_extract(body,'$.mode')='online' THEN json_extract(body,'$.decks[1]') END secondDeck
          FROM studies s WHERE seq>? AND EXISTS(SELECT 1 FROM observations o WHERE o.seq=s.seq)
          ORDER BY seq LIMIT 64`,cursor);
        for(const row of rows){
          cursor=row.seq;
          if(row.firstDeck)yield JSON.parse(row.firstDeck);
          if(row.secondDeck)yield JSON.parse(row.secondDeck);
        }
        if(rows.length<64)break;
      }
    }
    const data=coreEvidence(humanDecks(),allLessons());
    cache={stamp,data};
    return data;
  }
  const coreSnapshot=(s,separate=false)=>{
    const {cores,provisional}=coreStats();
    const approved=Object.keys(s.decisions||{}).length?{decisions:s.decisions}:{};
    const formations=activeFormations(s);
    if(separate)return {...approved,...(Object.keys(formations).length?{formations}:{}),...(Object.keys(cores).length?{cores}:{}),...(Object.keys(provisional).length?{provisional}:{})};
    const merged={...provisional,...cores};
    for(const [race,manual] of Object.entries(s.coreRules||{}))merged[race]={learned:merged[race]||[],manual};
    for(const [race,list] of Object.entries(formations)){
      const current=merged[race];
      merged[race]={...(Array.isArray(current)?{learned:current}:current),formations:list};
    }
    return {...approved,...(Object.keys(merged).length?{cores:merged}:{})};
  };
  const videoKey=(lesson,level)=>[lesson.id,lesson.revision,level,lesson.race].join('|');
  const videoLevels=['normal','hard'];
  const selectionList=s=>(s.requests||[]).map(item=>{
    const running=jobs(s).find(j=>j.selectionId===item.id);
    const repeat=s.retests?.[item.level+'|'+item.race]?.selectionId===item.id;
    return {...item,state:running?'running':repeat?'repeat':'queued'};
  });
  // Keep one receipt per tested arm, including when a later arm is selected
  // for the same lesson. Older records only have the winning screen label.
  function receipts(result){
    const prior={...result?.tested};
    if(result?.variant&&result.state!=='retest'&&['打法','組牌','組牌與打法'].includes(result.variant)){
      const {tested,...last}=result;
      prior[result.variant]=last;
    }
    return prior;
  }
  function discardRepeat(s,item){
    const old=s.videoResults?.[item.videoKey]||films.results().get(item.videoKey);
    const tested=receipts(old);
    const last=Object.values(tested).sort((a,b)=>b.id-a.id)[0];
    films.saveResult(s,item.videoKey,last?{...last,tested}:null);
  }
  // Only the administrator picks a scope. Plans, ranks and seeds come from
  // the service. Queue rows stay outside the learner blob, including film jobs.
  sql('CREATE TABLE IF NOT EXISTS research_queue(slot TEXT PRIMARY KEY,position INTEGER,arms TEXT,stage TEXT)');
  sql('CREATE TABLE IF NOT EXISTS research_archive(slot TEXT,trial INTEGER,body TEXT,PRIMARY KEY(slot,trial))');
  sql('CREATE TABLE IF NOT EXISTS research_screens(build INTEGER,signature TEXT,PRIMARY KEY(build,signature))');
  const researchSignature=(level,race,prior,rule)=>JSON.stringify([level,race,prior||null,rule]);
  const screenedRules=()=>new Set(sql('SELECT signature FROM research_screens WHERE build=?',BUILD).map(x=>x.signature));
  const batchModes=['all','priority','play','deck','review','smart'];
  const batchVersion=s=>[s.requestVersion||0,films.stamp(),s.scans||0].join('.');
  const pendingResearch=()=>new Set(sql("SELECT slot FROM research_queue WHERE stage='queued'").map(r=>r.slot));
  function archiveResearch(slot,result){
    if(result)sql('INSERT OR IGNORE INTO research_archive VALUES(?,?,?)',slot,result.id||0,JSON.stringify(result));
  }
  function researchBoard(s){
    const stored=films.results(),rows=[],active=jobs(s);
    const queued=new Map(sql('SELECT * FROM research_queue ORDER BY position').map(x=>[x.slot,x]));
    const seen=new Map(),screened=screenedRules();
    for(const v of allLessons())for(const level of videoLevels){
      const key=videoKey(v,level),race=v.race,old=s.videoResults?.[key]||stored.get(key);
      const result=receipts(old),q=queued.get(key);
      const waiting=q?.stage==='queued',running=active.some(j=>j.videoKey===key);
      const retry=s.retests?.[level+'|'+race]?.videoKey===key;
      const manual=s.requests?.some(x=>x.videoKey===key);
      const prior=s.policy[level][race];
      const plan=videoPlan(v,level,catalog,prior).filter(o=>!screened.has(researchSignature(level,race,prior,o.rule)));
      // A pre-v194 automatic result covers the whole screen. Individual
      // selections cover only their named arms. Leave untested siblings eligible.
      const closed=old&&!old.selected&&!old.screened;
      const covered=new Set([...(old?.screened||[]),...Object.keys(result)]);
      const fresh=plan.filter(o=>!closed&&!covered.has(o.key));
      const review=old&&old.build<BUILD&&old.state!=='passed'&&old.state!=='retest';
      const assessment=review?reviewResearch(old,plan):null;
      const c=old?.comparison,signal=c&&c.candidateWins>c.baseWins;
      const priority=signal?'過去有提升':v.kind==='guide'?'完整攻略':
        v.tactics.chains?.length?'跨回合連動':v.tactics.pairs?.length?'同回合連動':
        v.kind==='batch'?'已核對片段':'';
      const state=running?'running':retry?'repeat':manual?'selected':waiting?'queued':
        old?.state==='passed'?'passed':old?.state==='skipped'||old?.state==='unchanged'?'unchanged':
        old?'rejected':!plan.length?'unchanged':'waiting';
      const modes={};
      if(!running&&!retry&&!manual&&!waiting)for(const mode of batchModes){
        const choices=mode==='smart'?(assessment?.arms||[]):mode==='review'?(review?plan:[]):mode==='priority'&&!priority?[]:
          fresh.filter(x=>mode==='play'?x.key==='打法':mode==='deck'?x.key==='組牌':true);
        for(const o of choices){
          const sig=JSON.stringify([level,race,o.rule]);
          if(!seen.has(mode))seen.set(mode,new Set());
          if(seen.get(mode).has(sig))continue;
          seen.get(mode).add(sig);
          (modes[mode]??=[]).push(o.key);
        }
      }
      rows.push({key,level,race,topic:v.topic||v.idea,source:v.kind||'video',priority,state,modes,
        ...(assessment&&{reviewRank:assessment.rank,reviewLabel:assessment.label}),
        position:q?.position,stage:q?.stage,arms:q&&JSON.parse(q.arms),build:old?.build,reason:old?.reason,
        variant:old?.variant,comparison:c});
    }
    // Preview and execution use the same ordering. One turn per difficulty
    // and race before the next topic from that group.
    const rounds=new Map();
    for(const x of rows.filter(x=>x.modes.smart).sort((a,b)=>a.reviewRank-b.reviewRank)){
      const k=x.level+'|'+x.race;
      x.reviewRound=rounds.get(k)||0;rounds.set(k,x.reviewRound+1);
    }
    return {version:batchVersion(s),batch:s.batch,rows};
  }
  function manageResearch(s,b){
    const {op,mode,level}=b;
    const fields=['action','build','revision','version','op'];
    if(!exact(b,op==='start'?[...fields,'mode','level']:fields)||
       !['start','pause','resume','cancel'].includes(op))return fail('批次操作欄位無效');
    if(b.revision!==s.revision||b.build!==BUILD||b.version!==batchVersion(s))return conflict();
    const pending=pendingResearch();
    if(op==='start'){
      if(!batchModes.includes(mode)||!['both',...videoLevels].includes(level))return fail('批次範圍無效');
      if(s.paused||pending.size)return fail('請先恢復驗證或完成目前批次。',409);
      const candidates=researchBoard(s).rows.filter(x=>x.modes[mode]&&(level==='both'||level===x.level));
      if(!candidates.length)return fail('目前沒有符合條件的研究。',409);
      // Interleave races, so multiple lessons on the same race cannot monopolize the first round.
      const counts=new Map();
      for(const row of candidates){
        const k=row.level+'|'+row.race;
        row.round=counts.get(k)||0;counts.set(k,row.round+1);
      }
      candidates.sort(mode==='smart'?(a,b)=>a.reviewRound-b.reviewRound||a.reviewRank-b.reviewRank:
        (a,b)=>a.round-b.round||Number(!!b.priority)-Number(!!a.priority));
      sql('DELETE FROM research_queue');
      for(const [i,row] of candidates.entries())
        sql("INSERT INTO research_queue VALUES(?,?,?,'queued')",row.key,i+1,JSON.stringify(row.modes[mode]));
      s.batch={id:crypto.randomUUID(),mode,level,total:candidates.length,at:Date.now(),paused:false};
    }else{
      if(!s.batch||!pending.size)return conflict();
      if(op==='cancel'){
        const held=new Set([...jobs(s),...Object.values(s.retests||{})].filter(x=>x.batchId).map(x=>x.videoKey));
        for(const key of pending)if(!held.has(key))sql("UPDATE research_queue SET stage='cancelled' WHERE slot=?",key);
        s.batch.paused=false;
      }else s.batch.paused=op==='pause';
    }
    s.requestVersion=(s.requestVersion||0)+1;
    save(s);
    return ok({research:researchBoard(s)});
  }
  function claimResearch(s,lane,excluded,skip=null){
    if(!s.batch||s.batch.paused)return null;
    const pending=sql("SELECT slot,arms FROM research_queue WHERE stage='queued' ORDER BY position");
    if(!pending.length)return null;
    const lessons=new Map(),screened=screenedRules();
    for(const v of allLessons())for(const level of videoLevels)lessons.set(videoKey(v,level),{lesson:v,level});
    for(const {slot:key,arms} of pending){
      if(skip?.(key))continue;
      const {lesson,level}=lessons.get(key)||{};
      const race=lesson?.race;
      if(lesson&&((lane&&level!==lane)||excluded(level,race)||s.retests?.[level+'|'+race]||
         s.requests?.some(x=>x.level===level&&x.race===race)))continue;
      const labels=JSON.parse(arms);
      const prior=lesson&&s.policy[level][race];
      const variants=lesson&&videoPlan(lesson,level,catalog,prior).filter(v=>labels.includes(v.key)&&
        !screened.has(researchSignature(level,race,prior,v.rule)));
      if(!variants?.length){
        sql("UPDATE research_queue SET stage='unchanged' WHERE slot=?",key);
        s.requestVersion=(s.requestVersion||0)+1;save(s);
        continue;
      }
      s.scans=(s.scans||0)+1;
      return issueTrial(s,lane,{level,race,track:'video',key,lesson,variants,batchId:s.batch.id});
    }
    return null;
  }
  function changeSelection(s,b,action){
    if(b.build!==BUILD||b.revision!==s.revision)return conflict();
    if(action==='cancelSelection'){
      if(!exact(b,['action','build','revision','id']))return fail('取消欄位無效');
      const item=selectionList(s).find(x=>x.id===b.id);
      if(item?.state!=='queued')return fail('這筆工作已領取或已結束，請重新整理。',409);
      s.requests=s.requests.filter(x=>x.id!==b.id);
    }else{
      if(!exact(b,['action','build','revision','level','race','videoKey','variant'])||
         !videoLevels.includes(b.level)||!catalog.races.includes(b.race))return fail('請選擇普通或困難及有效的種族。');
      if(s.paused)return fail('驗證已暫停，請先恢復。',409);
      const {level,race,variant}=b;
      const lesson=allLessons().find(v=>v.race===race&&videoKey(v,level)===b.videoKey);
      if(!lesson)return fail('找不到這個研究版本。');
      if(pendingResearch().has(b.videoKey))return fail('此主題已在研究批次中。',409);
      const busy=t=>t.level===level&&t.race===race;
      if(jobs(s).some(busy)||s.requests?.some(busy)||s.retests?.[level+'|'+race])
        return fail('同一種族與難度已有工作，請等候結案或取消尚未領取的指定工作。',409);
      const result=s.videoResults?.[b.videoKey]||films.results().get(b.videoKey);
      const options=videoPlan(lesson,level,catalog,s.policy[level][race]);
      if(!options.some(v=>v.key===variant)||receipts(result)[variant])return fail('方案已驗證或與現行策略相同。',409);
      (s.requests??=[]).push({id:crypto.randomUUID(),level,race,variant,videoKey:b.videoKey,
        topic:lesson.topic||lesson.idea,at:Date.now()});
    }
    s.requestVersion=(s.requestVersion||0)+1;
    save(s);
    return ok({requests:selectionList(s),research:researchBoard(s)});
  }
  function videoStudies(s){
    const results=films.results();
    return allLessons().map(lesson=>{
      const status={},choices={};
      for(const level of videoLevels){
        const key=videoKey(lesson,level);
        const trial=jobs(s).find(j=>j.videoKey===key);
        const result=s.videoResults?.[key]||results.get(key);
        const current=s.policy[level][lesson.race];
        const tested=receipts(result);
        choices[level]=videoPlan(lesson,level,catalog,current).map(v=>({...preview(v.key,v.rule,current),result:tested[v.key]}));
        for(const [label,receipt] of Object.entries(tested))if(!choices[level].some(c=>c.label===label))
          choices[level].push({label,notes:[],result:receipt});
        status[level]=trial?{state:'pending'}:result||{state:'waiting'};
      }
      return {...lesson,status,choices};
    });
  }
  const jobOptions=j=>j.lineTest?.persona||j.lineTest?.roster?j.variants.map(v=>({label:v.key,notes:[j.lineTest.title]})):j.track==='audit'?[{label:j.trendN?'真人勝率退步複查':'現行策略對照內建打法',notes:['只標記退步，不自動停用']}]:j.variants.map(v=>preview(v.key,v.candidate[j.level][j.race],j.base[j.level][j.race]));
  const active=s=>jobs(s).map(j=>({...(s.validation?.reason==='failure'&&s.validation.at>=j.issued&&{stalled:true}),...(j.lineTest?.manualId&&{linePosition:j.lineTest.position}),batchId:j.batchId,selectionId:j.selectionId,level:j.level,race:j.race,track:j.track,options:jobOptions(j),
    focus:j.focus,direct:j.direct,...(j.mix&&{mixed:true}),screenPairs:j.screenPairs,pairs:j.pairs,issued:j.issued,progress:j.progress}));
  // Exclude heartbeat ticks from the stamp so a live refresh reads only counters.
  const stamp=s=>[BUILD,s.revision,s.runVersion||0,s.coreVersion||0,s.lineBatchVersion||0,s.requestVersion||0,films.stamp(),Math.floor(Date.now()/86400000),s.scans||0,s.deferred?.at||0,s.versionPause?.at||0,s.lastRunner?.at||0,sql('SELECT max(seq) n FROM studies')[0].n||0].join('.');
  function progress(s){
    const available=allLessons(),videoOutcomes=films.results(),stats=coreStats().detail;
    const network=model();
    const archive=new Map(sql('SELECT slot,body FROM latest_trials').map(row=>[row.slot,JSON.parse(row.body)]));
    return evidence().map(r=>{
      const {race,games}=r,rows=recent(race),samples=rows.length,wins=rows.filter(t=>t.won).length,losses=samples-wins;
      const byRace=new Map(),pairs=new Map(),problems=new Map(),situations=[],status={},paths={};
      for(const row of rows){
        if(row.opponent){
          const vs=byRace.get(row.opponent)||{race:row.opponent,wins:0,losses:0};
          vs[row.won?'wins':'losses']++;
          byRace.set(vs.race,vs);
        }
        for(const k of row.chains||[])pairs.set(k,(pairs.get(k)||0)+1);
      }
      for(const level of levels){
        const key=level+'|'+race,last=s.history.find(h=>h.level===level&&h.race===race);
        const held=jobs(s).find(j=>j.level===level&&j.race===race);
        const end=last?(last.skipped?'上次初選 · ':'上次驗證 · ')+last.reason:'尚無驗證紀錄';
        const neg=r.ai[level]?negative(race,level):[];
        const newData=latestFor(r,level)>(s.seen[key]||0);
        const full=games>=12&&Math.min(wins,losses)>=3;
        const proposal=held||games<3&&neg.length<3||full&&!newData?null:
          plan({race,level,games,samples:rows,negative:neg,rows:recentLessons(race,level),
            model:network,catalog,current:s.policy[level][race]});
        const lesson=!held&&videoLevels.includes(level)&&(!newData||!proposal?.variants.length)&&
          available.find(v=>v.race===race&&!s.videoResults?.[videoKey(v,level)]&&!videoOutcomes.has(videoKey(v,level)));
        const track=paths[level]=held?.track||(lesson?'video':proposal?.track)||(full?'human':'waiting');
        let state='waiting',reason='等待新戰況。'+end;
        if(s.analysis112!==true){state='waiting';reason='正在整理歷史戰況，請重新整理。'}
        else if(s.paused){state='paused';reason='管理員已暫停驗證。'+end}
        else if(held){state='pending';reason='等待配對自我對戰結果。'+end}
        else if(lesson){state='ready';reason='影片研究等待排程，未計入真人對局。'+end}
        else if(track==='waiting'){state='insufficient';reason=games<3?'再收集 '+(3-games)+' 場真人對局可檢查重複打法。':'尚無適用此難度的重複打法或防守調整。'}
        else if(newData){state='ready';reason='等待排程。候選內容可能隨新戰況調整。'+end}
        else if(s.review?.[key]){state='unchanged';reason=s.review[key]+'。'+end}
        if(!newData&&state==='waiting'&&track!=='waiting')reason='本輪已結束，收到新戰況後再評估。'+end;
        const variants=lesson?videoPlan(lesson,level,catalog,s.policy[level][race]):newData&&proposal?proposal.variants:[];
        const options=variants.map(v=>preview(v.key,v.rule,s.policy[level][race]));
        if(state==='ready'&&!options.length){state='unchanged';reason='目前沒有與現行策略不同的可用方案。'}
        status[level]={state,reason,options,...(!last&&archive.has(key)?{previous:archive.get(key)}:{})};
        if(!r.ai[level])continue;
        for(const [label,count] of Object.entries(failureSummary(neg)))situations.push({level,label,count});
        for(const t of neg){
          for(const [kind,keys] of [['loss',t.losses],['counter',t.countered]]){
            for(const k of keys){
              const id=level+kind+k;
              if(!problems.has(id)){
                const [card,target]=JSON.parse(k);
                problems.set(id,{level,kind,card,target,count:0});
              }
              problems.get(id).count++;
            }
          }
        }
      }
      const matchups=[...byRace.values()].sort((a,b)=>b.wins+b.losses-a.wins-a.losses);
      const chains=[...pairs].sort((a,b)=>b[1]-a[1]).slice(0,12).map(([k,n])=>[...JSON.parse(k),n]);
      const failures=[...problems.values()].sort((a,b)=>b.count-a.count).slice(0,24);
      const studies=levels.map(level=>s.studies?.[level+'|'+race]).filter(Boolean);
      return {race,coreStats:stats[race],studies,book:tacticBook(race,rows,catalog),games,samples,wins,losses,paths,aiGames:r.aiGames,levels:status,failures,situations,matchups,chains};
    });
  }
  // The global number remains the optimistic edit lock. Validation receipts use
  // the interval since the last actual change to their own race, including jobs in flight.
  function coreRanges(s){
    const version=s.coreVersion||0;
    if(s.coreRanges?.version===version)return s.coreRanges;
    const since=Object.fromEntries(Object.keys(LINE_NAMES).map(r=>[r,version]));
    return {version,since};
  }
  function sameRaceCore(s,race,stamp){
    const v=s.coreVersion||0;
    if(stamp===v)return true;
    if(!Number.isSafeInteger(stamp)||stamp<0||stamp>v||s.coreRanges?.version!==v)return false;
    return stamp>=s.coreRanges.since[race];
  }
  function migrateCoreRanges(s){
    if(s.coreRanges||![236,237].includes(s.build)||s.coreVersion!==28)return;
    // Public v234 (revision 20) -> v237 (28). Each successful edit affected exactly
    // one race. These eight distinct removals account for all eight increments.
    // Without complete evidence keep the old, conservative version check.
    const removed={藝術品:'牆壁上的香蕉',植物園:'花園阿姨',歡樂島:'龍虎派師姐',碳碳族:'大樹',
      發電獸:'-2度C 冷氣旅人',機械軍團:'禁忌改裝師',甜點王國:'糖果人',特殊旅人:'學會當忍者的小旅人'};
    const rules=s.coreRules,guild=rules?.勇者公會;
    if(!guild||guild.shared?.join('|')!=='藥水NPC|光榮回歸'||guild.common.length||guild.bans.length||
       guild.lines.some(line=>line.length)||Object.entries(removed).some(([race,n])=>rules[race]?.shared.includes(n)))return;
    const ranges=coreRanges(s);
    for(const race of Object.keys(ranges.since))if(!Object.hasOwn(removed,race))ranges.since[race]=20;
    // Freeze the original receipt check once. A later unsuccessful challenger must not
    // disable an incumbent. Never reconstruct a missing plan from a win count.
    ranges.restored={};
    for(const t of groups){
      const chosen=s.formations?.[t.scope],rec=s.rosterResults?.[t.scope],p=chosen?.plan;
      if(!chosen||chosen.coreVersion>=28||ranges.since[t.race]!==20||chosen.coreVersion<20||
          chosen.title!==t.title||rec?.title!==t.title||rec.coreVersion!==chosen.coreVersion||
          rec.state!=='adopted'||rec.check||!Number.isInteger(rec.build)||rec.build<233||
          rec.build>s.build||!(rec.pairs>=TRIAL_PAIRS)||!(rec.candidateWins>rec.baseWins)||
          !Array.isArray(p?.cards)||p.cards.length>8||!Array.isArray(p.steps)||p.steps.length>3||
          ![...p.cards,...p.steps].every(card))continue;
      ranges.restored[t.scope]=chosen.coreVersion;
    }
    s.coreRanges=ranges;
  }
  const state=()=>{
    const s=JSON.parse(sql('SELECT body FROM learner WHERE id=1')[0]?.body||'null');
    if(!s)return {build:BUILD,revision:0,policy:empty(),previous:null,paused:false,seen:{},history:[],job:null,analysis112:true,analysis113:true,variants114:true};
    if(!s.variants114){
      s.seen={};s.review={};s.job=null;s.variants114=true;save(s);
    }
    if(s.build!==BUILD){
      migrateCoreRanges(s);
      if(s.validation&&(s.validation.reason==='running'||s.validation.more)){
        s.validation.reason='upgrade';s.validation.more=false;delete s.validation.held;
      }
      // Preserve the last installed policy independently of the rollback point.
      if(Number.isInteger(s.build)&&s.build<BUILD)s.reference={build:s.build,policy:s.policy};
      // Retire only the exact work that was in flight. Never use an old
      // build number alone to acknowledge an unknown submission. Keep the
      // tokens private even after the new runner has picked up the queue.
      if(Number.isSafeInteger(s.build)&&s.build<BUILD){
        const retired=jobs(s).filter(j=>j.id&&Number.isSafeInteger(j.revision)).map(j=>({
          id:j.id,revision:j.revision,build:s.build,simulator:s.simulator
        }));
        // Re-screen failed league nominations with this build. A heartbeat
        // is not a receipt and contains no recoverable win counts.
        for(const j of jobs(s))if(j.league&&j.experiment)
          (s.retryStudies??={})[j.level+'|'+j.race]=j.experiment.round;
        // An in-flight screen has no result to reuse. Preserve the nomination
        // for a fresh screen, without counting a slot or carrying over scores.
        for(const job of jobs(s))if(job.track==='line'&&job.lineTest&&!job.lineTest.manualId&&s.lineCycle){
          const {level,race}=job;
          s.lineCycle.history.unshift({...job.lineTest,level,race,key:level+'|'+race,at:Date.now(),
            build:s.build,interrupted:true,passed:false,reason:'版本更新，等待重新初選'});
          s.lineCycle.history.length=Math.min(s.lineCycle.history.length,60);
        }
        if(retired.length){
          s.retiredTrials=[...retired,...(s.retiredTrials||[])].slice(0,12);
          s.versionPause={at:Date.now(),runnerBuild:s.build,workerBuild:BUILD,count:retired.length};
          delete s.deferred;
        }else if(s.versionPause)s.versionPause.workerBuild=BUILD;
      }
      // A trial is tied to its exact simulator. Keep the last approved policy,
      // rollback point, counters, validation history and moderation settings.
      cancelTrials(s);
      for(const item of s.history)item.build??=s.build;
      if(s.build===114){
        const latest=new Set();
        for(const item of s.history){
          const key=item.level+'|'+item.race;
          if(!latest.has(key)&&unmeasured(item))delete s.seen[key];
          latest.add(key);
        }
      }
      // Reuse accepted data, never pool holdouts from different simulators.
      if(s.build<173)s.scopeScan=Object.keys(s.seen);
      for(const [key,item] of Object.entries(s.retests||{})){
        if(item.simulator===SIMULATOR)continue;
        if(item.videoKey)discardRepeat(s,item);
        else if(item.lineTest&&!item.lineTest.persona&&!item.lineTest.roster&&!item.lineTest.manualId&&s.lineCycle){
          // Restart with fresh seed and simulator. Never pool the old holdout
          // or erase a race's ordinary human-learning watermark.
          const c=s.lineCycle;
          if(c.start===item.lineTest.start)c.done=c.done.filter(k=>k!==key);
          for(const h of c.history)if(h.retest&&h.key===key&&h.start===item.lineTest.start){
            h.retest=false;h.reason='版本更新，保留歷史結果，待重新驗證';
          }
        }else if(!item.lineTest&&!item.focus&&item.rule&&item.simulator!==SIMULATOR&&s.build>=240){
          // A pending general rematch nominates the old rule for a fresh
          // screen only. Never add pairs across simulator versions.
          (s.rescreen??={})[key]={rule:item.rule,label:item.label,at:item.at};
        }else if(!item.experiment&&!item.lineTest)delete s.seen[key];
        delete s.retests[key];
      }
      // A queued request names a particular lesson revision. Retain compatible
      // requests across releases, never silently substitute a newer lesson.
      if(s.requests?.length){
        const lessons=allLessons();
        s.requests=s.requests.filter(x=>{
          if(s.retests?.[x.level+'|'+x.race]?.selectionId===x.id)return true;
          const lesson=lessons.find(v=>videoKey(v,x.level)===x.videoKey);
          return lesson&&videoPlan(lesson,x.level,catalog,s.policy[x.level][x.race]).some(v=>v.key===x.variant);
        });
      }
      // Public learned IDs stay at 10+. Rotate existing dense slots after the new fourth line.
      for(const [build,race] of [[203,'勇者公會'],[206,'進化野人']]){
        if(s.build>=build||!s.lineCycle?.last)continue;
        const last=s.lineCycle.last;
        for(const level of ['normal','hard']){
          const prefix=level+'|'+race+'|';
          const indices=Object.keys(last).filter(k=>k.startsWith(prefix))
            .map(k=>Number(k.slice(prefix.length))).filter(i=>Number.isInteger(i)&&i>=3);
          for(const i of indices.sort((a,b)=>b-a)){
            last[prefix+(i+1)]=last[prefix+i];
            delete last[prefix+i];
          }
        }
      }
      s.job=null;s.lanes={};s.build=BUILD;
      save(s);
    }
    return s;
  };
  const save=s=>sql('INSERT OR REPLACE INTO learner(id,body) VALUES(1,?)',JSON.stringify({...s,simulator:SIMULATOR}));
  const current=s=>{
    const picks=s.paused?[]:sql('SELECT level,race,other,pick FROM arena_lines WHERE pick IS NOT NULL');
    return {build:BUILD,revision:s.revision,policy:s.policy,...(s.paused?{}:coreSnapshot(s,true)),...(s.coreVersion?{coreVersion:s.coreVersion,coreRules:s.coreRules}:{}),...(picks.length?{linePicks:picks}:{})};
  };
  const conflict=()=>fail('版本或驗證工作已變更，請重新整理',409);
  async function ingest(raw,paired,manual=false,legacy=false){
    const report=cleanReport(raw,paired,manual);
    if(!report)return fail('請檢查遊戲版本、牌組與戰況格式');
    if(legacy&&report.build>=99)return fail('不適用舊版補入');
    // Optional analysis labels must not create a second copy of the same match.
    const {replays,decisions,aiLine,aiPersona,tactics,quality,declarations,...identity}=report;
    // Countdown is public context for an action, not another match identity.
    identity.events=report.events.map(({countdown,audit,...action})=>action);
    const body=JSON.stringify(report),hash=await fingerprint(JSON.stringify(identity));
    return atomic(()=>{
      if(sql('SELECT 1 FROM studies WHERE hash=?',hash).length)return ok(manual?{duplicate:true}:undefined);
      if(legacy&&report.build===98){
        const key=matchKey(report);
        const candidates=sql("SELECT body FROM studies WHERE build=98 AND json_extract(body,'$.scores')=? AND json_extract(body,'$.decks')=?",JSON.stringify(report.scores),JSON.stringify(report.decks));
        if(candidates.some(row=>matchKey(JSON.parse(row.body))===key))return ok({duplicate:true});
      }
      const s=state(),minute=Math.floor(Date.now()/60000);
      if(s.minute!==minute){s.minute=minute;s.count=0}
      if(!paired&&s.count>=120)return fail('請稍後再試',429);
      if(!paired)s.count++;
      save(s);
      const {seq}=sql('INSERT INTO studies(hash,build,body) VALUES(?,?,?) RETURNING seq',hash,report.build,
        legacy?JSON.stringify({...report,source:'legacy'}):body)[0];
      indexStudy(seq,report);
      const network=model();
      teach(seq,report,network);
      saveModel(network);
      if(seq>2000){
        sql('DELETE FROM reviewed WHERE seq<=?',seq-2000);
        sql('DELETE FROM lessons WHERE seq<=?',seq-2000);
        sql('DELETE FROM observations WHERE seq<=?',seq-2000);
        sql('DELETE FROM studies WHERE seq<=?',seq-2000);
        sql('DELETE FROM ai_results WHERE seq<=?',seq-2000);
      }
      return ok();
    });
  }
  // Checks share the existing authenticated job, heartbeat and revision protocol.
  // Only the server holds first-stage counts. A runner cannot nominate its own retry.
  // Read only indexed, consented solo matches. Cache by the local study
  // watermark, never mix the manual review archive into human win rates.
  let trendCache,mixCache;
  function trends(){
    const mark=sql('SELECT count(*) n,max(seq) latest FROM ai_results')[0];
    const id=mark.n+'|'+mark.latest;
    if(trendCache?.id!==id){
      const rows=sql(`SELECT s.build,a.level,a.race,json_extract(s.body,'$.decks[0].race') enemy,
        json_extract(s.body,'$.first') AS first, json_extract(s.body,'$.winner')=2 AS win,
        json_extract(s.body,'$.quality') AS quality
        FROM ai_results a JOIN studies s ON a.seq=s.seq
        WHERE json_extract(s.body,'$.mode')='solo' AND json_extract(s.body,'$.source') IS NULL`);
      trendCache={id,data:{...humanTrends(rows,BUILD),quality:decisionQuality(rows,BUILD)}};
    }
    return trendCache.data;
  }
  function mixedPool(s,level){
    if(level==='easy')return;
    const mark=sql('SELECT count(*) n,max(seq) latest FROM observations')[0];
    const id=mark.n+'|'+mark.latest;
    if(mixCache?.id!==id){
      const players={};
      for(const race of catalog.races){
        const profile=imitatePlayers(recent(race).slice(0,60));
        if(profile)players[race]=profile;
      }
      mixCache={id,players};
    }
    if(!Object.keys(mixCache.players).length&&!s.reference)return;
    return {players:mixCache.players,history:s.reference?.policy[level]||{},build:s.reference?.build};
  }
  function regressionChecks(s){
    return trends().comparisons.filter(row=>{
      const [level,race]=row.key.split('|'),done=s.audits?.[row.key];
      return row.alert&&s.policy[level]?.[race]&&
        !(done?.trendBuild===BUILD&&row.n<done.trendN+12);
    });
  }
  const auditInterval=30*86400000;
  function checks(s){
    const rows=[];
    for(const [key,x] of Object.entries(s.retests||{})){
      const [level,race]=key.split('|');
      if(x.simulator===SIMULATOR&&JSON.stringify(x.baseline[race])===JSON.stringify(s.policy[level][race]))
        rows.push({key,level,race,track:'repeat',focus:x.focus,first:x.first,at:x.at,label:x.label});
    }
    const alerts=new Map(regressionChecks(s).map(row=>[row.key,row]));
    for(const level of levels)for(const race of Object.keys(s.policy[level])){
      const key=level+'|'+race,prior=s.audits?.[key];
      if(alerts.has(key))rows.push({key,level,race,track:'audit',at:-1,trendN:alerts.get(key).n,label:'真人勝率退步複查'});
      else if(!prior||Date.now()-prior.at>=auditInterval)
        rows.push({key,level,race,track:'audit',at:prior?.at||0,label:'現行策略對照內建打法'});
    }
    for(const [slot,entry] of Object.entries(s.targets||{})){
      const [level,race,focus]=slot.split('|');
      rows.push({slot,key:level+'|'+race,level,race,focus,track:'focus',label:'專屬對策 · '+focus,at:entry.at});
    }
    return rows;
  }
  function overview(s){
    const active=new Set(jobs(s).map(j=>[j.track,j.level,j.race,j.focus].join('|')));
    const queue=checks(s).map(row=>({...row,running:active.has([row.track,row.level,row.race,row.focus].join('|'))}));
    for(const [key,entry] of Object.entries(s.rescreen||{})){
      const [level,race]=key.split('|');
      queue.push({key,level,race,track:'rescreen',label:entry.label,at:entry.at,running:active.has(['rescreen',level,race,''].join('|'))});
    }
    return {queue,human:trends(),audits:s.audits||{},intervalDays:auditInterval/86400000};
  }
  function scheduleCheck(s,task,lane){
    const {level,race,track,key,focus,label}=task;
    const prior=s.policy[level][race],retry=s.retests?.[key];
    // Another race in the same difficulty may have changed during a manual round.
    const base=track==='repeat'?{[level]:retry.baseline}:lane?{[level]:s.policy[level]}:s.policy;
    const rule=track==='audit'?null:track==='repeat'?retry.rule:targetedRule(prior,s.targets[task.slot].entry);
    const candidate={...base,[level]:{...base[level],[race]:rule}};
    let [seed,screenSeed]=crypto.getRandomValues(new Uint32Array(2));
    while(seed===screenSeed||track==='repeat'&&[retry.seed,retry.screenSeed].includes(seed))seed=(seed+1)>>>0;
    const job={id:crypto.randomUUID(),reportProgress:true,issued:Date.now(),build:BUILD,revision:s.revision,
      level,race,base,track,...(track==='repeat'?(retry.cores?{cores:retry.cores}:{}):coreSnapshot(s)),focus,direct:track!=='focus',variants:[{key:label,candidate}],candidate,
      screenPairs:track==='focus'?screenPairs:0,screenSeed,pairs:TRIAL_PAIRS,seed};
    if(task.trendN)job.trendN=task.trendN;
    if(track==='repeat'&&retry.lineTest?.roster)candidate.formation=retry.formation;
    if(track==='repeat'&&retry.decisions)job.decisions=retry.decisions;
    if(track==='repeat'&&retry.lineTest?.persona)candidate.decisionCode=retry.decisionCode;
    if(track==='repeat'&&retry.mix)job.mix=retry.mix;
    if(track==='audit'&&level!=='easy')job.mix=mixedPool(s,level);
    if(track==='repeat'&&retry.lineTest)job.lineTest=retry.lineTest;
    if(track==='repeat'&&retry.videoKey)job.videoKey=retry.videoKey;
    if(track==='repeat'&&retry.batchId)job.batchId=retry.batchId;
    if(track==='repeat'&&retry.selectionId)job.selectionId=retry.selectionId;
    if(s.priorityIds?.includes(checkId(task)))job.priorityId=checkId(task);
    if(lane)(s.lanes??={})[lane]=job;
    else s.job=job;
    s.scans=(s.scans||0)+1;
    save(s);
    return job;
  }
  function enqueueTargets(s,key,targets,latest){
    // Retrying an interrupted general trial must not re-nominate completed
    // specialist checks based on exactly the same reports.
    if(!targets?.length||s.targetSeen?.[key]>=latest)return;
    (s.targetSeen??={})[key]=latest;
    for(const entry of targets||[]){
      if(!catalog.races.includes(entry.race))continue;
      const slot=key+'|'+entry.race;
      (s.targets??={})[slot]={entry,at:s.targets[slot]?.at??Date.now()};
    }
  }
  // Reserve three of ten slots for exploration and two for weak races.
  // A quiet lane may borrow unused slots. Only completed research rotates
  // the card pool, independently of the human-data watermark.

  // Only anonymized solo outcomes count here. Partition by opponent AI race
  // and difficulty, and use receipt order rather than the client clock.
  function recentWeakness(){
    const rows=sql(`SELECT race,level,count(*) games,sum(win) wins,max(seq) latest FROM (
      SELECT a.race,a.level,a.seq,json_extract(t.body,'$.winner')=2 win,
      row_number() OVER(PARTITION BY a.race,a.level ORDER BY a.seq DESC) pos
      FROM ai_results a JOIN studies t ON a.seq=t.seq
      WHERE a.level IN ('normal','hard') AND json_extract(t.body,'$.mode')='solo'
        AND json_extract(t.body,'$.source') IS NULL AND json_extract(t.body,'$.winner') IN (1,2)
    ) WHERE pos<=24 GROUP BY race,level HAVING count(*)>=6 AND 2*sum(win)<count(*)`);
    return rows.sort((a,b)=>a.wins/a.games-b.wins/b.games||b.games-a.games);
  }
  function revisitDecision(s,excluded,rows){
    for(const {level,race,latest} of rows){
      const key=level+'|'+race;
      if(excluded(level,race)||s.retests?.[key]||s.pivotSince?.[key]>=latest)continue;
      const list=groups.filter(t=>t.level===level&&t.race===race&&
        !openDecision(s,t)&&s.decisions?.[t.scope]!=='pivot');
      const prior=t=>s.decisionResults[t.scope];
      // Prefer a missed holdout with a low baseline, rotate equal choices.
      list.sort((a,b)=>(s.pivotResults?.[a.scope]?.at||0)-(s.pivotResults?.[b.scope]?.at||0)||
        (prior(a).pairs?prior(a).baseWins/prior(a).pairs:1)-(prior(b).pairs?prior(b).baseWins/prior(b).pairs:1));
      const t=list[0];
      if(t)return issueTrial(s,null,{level,race,track:'decision',
        lineTest:{...t,coreVersion:s.coreVersion||0,refresh:latest},
        variants:[{code:'pivot',key:decisionNames.pivot}]});
    }
  }
  function studies(s,lane,excluded,slot,human=[]){
    const weak=[3,7].includes(slot);
    const candidates=[];
    for(const level of ['normal','hard']){
      if(lane&&lane!==level)continue;
      for(const race of catalog.races){
        const key=level+'|'+race,last=s.experiments?.[key];
        if(excluded(level,race)||s.retests?.[key]||last&&Date.now()-last.at<3*86400000)continue;
        const prior=s.history.find(h=>h.level===level&&h.race===race&&h.pairs>=TRIAL_PAIRS&&
          !h.errors&&!h.focus&&Number.isFinite(h.baseWins));
        const rate=prior?(prior.passed?prior.candidateWins:prior.baseWins)/prior.pairs:null;
        const live=human.find(t=>t.level===level&&t.race===race);
        const struggling=weak&&(live||rate!=null&&rate<.5);
        candidates.push({level,race,key,at:last?.at||0,round:last?.round||0,
          experiment:struggling?'weak':'explore',rank:live?live.wins/live.games-1:struggling?rate:1});
      }
    }
    return candidates.sort((a,b)=>a.rank-b.rank||a.at-b.at);
  }
  // Resolve the server-owned choice only. Neither the administrator nor the
  // runner supplies a rule, opponent, seed, threshold or policy.
  function claimSelection(s,lane,excluded,onlyId){
    const item=s.requests?.find(x=>(!lane||x.level===lane)&&!excluded(x.level,x.race)&&(!onlyId||onlyId===x.id));
    if(!item)return null;
    const {id,level,race,variant,videoKey:key}=item;
    const retry=s.retests?.[level+'|'+race];
    if(retry){
      const task=checks(s).find(t=>t.track==='repeat'&&t.level===level&&t.race===race);
      return task&&retry.selectionId===id?scheduleCheck(s,task,lane):null;
    }
    const lesson=allLessons().find(v=>videoKey(v,level)===key);
    const option=lesson&&videoPlan(lesson,level,catalog,s.policy[level][race]).find(v=>v.key===variant);
    if(!option)return null;
    s.scans=(s.scans||0)+1;
    return issueTrial(s,lane,{level,race,track:'video',key,lesson,variants:[option],selectionId:id});
  }
  // The roster is frozen by name at enrollment. Candidate cards, evidence and
  // manual constraints are resolved at claim time against the latest policy.
  function lineRoster(){
    const rows=[];
    const count=Math.max(...Object.values(LINE_NAMES).map(names=>names.length));
    for(let i=0;i<count;i++)for(const race of catalog.races){
      const name=LINE_NAMES[race][i];
      if(name)for(const level of videoLevels)rows.push({race,level,name});
    }
    return rows;
  }
  function lineBatchView(s){
    const batch=s.lineBatch;
    const slots=new Map();
    for(const [list,state] of [[Object.values(s.retests||{}),'repeat'],[jobs(s),'running']]){
      for(const j of list){
        const t=j.lineTest;
        if(batch&&t?.manualId===batch.id)slots.set(t.position,{state,title:t.title});
      }
    }
    const rows=(batch?.rows||[]).map((r,i)=>({state:'queued',...r,...slots.get(i)}));
    return {version:s.lineBatchVersion||0,size:lineRoster().length,at:batch?.at||0,paused:!!batch?.paused,rows};
  }
  function manageLineBatch(s,b){
    if(!exact(b,['action','build','revision','version','op'])||b.action!=='lineBatch'||
       !['start','pause','resume','cancel'].includes(b.op))return fail('流派批次操作無效');
    const view=lineBatchView(s);
    if(b.build!==BUILD||b.revision!==s.revision||b.version!==view.version)return conflict();
    const waiting=view.rows.filter(r=>r.state==='queued');
    if(b.op==='start'){
      if(s.paused||waiting.length||view.rows.some(r=>['running','repeat'].includes(r.state)))
        return fail('請先恢復驗證或完成現有流派批次。',409);
      s.lineBatch={id:crypto.randomUUID(),at:Date.now(),paused:false,rows:lineRoster()};
    }else{
      if(!waiting.length)return conflict();
      if(b.op==='cancel'){
        view.rows.forEach((r,i)=>{if(r.state==='queued')s.lineBatch.rows[i].state='cancelled'});
        s.lineBatch.paused=false;
      }else{
        if(view.paused===(b.op==='pause'))return conflict();
        s.lineBatch.paused=b.op==='pause';
      }
    }
    // Do not advance the live policy revision or invalidate a research request.
    s.lineBatchVersion=view.version+1;
    save(s);
    return ok({lineBatch:lineBatchView(s)});
  }
  function claimLineBatch(s,excluded,skip=null){
    const batch=s.lineBatch;
    if(!batch||batch.paused)return null;
    let reports,changed=false;
    for(const [position,row] of batch.rows.entries()){
      const {level,race,name}=row,key=level+'|'+race;
      if(row.state||skip?.(position)||excluded(level,race)||s.retests?.[key])continue;
      const index=LINE_NAMES[race]?.indexOf(name)??-1;
      const id=JSON.stringify([level,race,name]);
      if(index<0){
        row.state='skipped';row.reason='流派名稱已變更，保留原策略';changed=true;continue;
      }
      reports??=lineReports();
      const round=s.lineRounds?.[id]||0;
      const proposal=lineProposal({race,index,round,catalog,review:true,current:s.policy[level][race],
        manual:s.coreRules?.[race],evidence:lineEvidence(race,reports,catalog),discover:false});
      if(!proposal){
        row.state='skipped';row.reason='無符合目前核心與禁配的方案';changed=true;continue;
      }
      const lineTest={...proposal.test,manualId:batch.id,position,coreVersion:s.coreVersion||0};
      return issueTrial(s,null,{level,race,key,track:'line',variants:[proposal.variant],lineTest});
    }
    if(changed){s.lineBatchVersion=(s.lineBatchVersion||0)+1;save(s)}
    return null;
  }
  function finishLineBatch(s,job,outcome,decision,extra){
    const t=job.lineTest,batch=s.lineBatch,row=batch?.rows[t.position];
    if(!row||t.manualId!==batch.id||row.state||row.level!==job.level||row.race!==job.race)throw Error('流派批次不符');
    // Open rows stay queued across upgrades, interrupted screens and holdouts.
    // Running / repeat are derived, never independent leases.
    row.title=t.title;row.source=t.source|| (t.support?'live':'builtin');row.support=t.support;
    row.reason=decision.reason;row.at=Date.now();
    if(outcome.errors){row.errors=(row.errors||0)+1;return}
    if(extra.queued)return;
    row.state=decision.passed?'adopted':decision.skipped?'skipped':'rejected';
    if(outcome.pairs)row.score=[outcome.baseWins,outcome.candidateWins,outcome.pairs];
    const id=JSON.stringify([row.level,row.race,row.name]);
    const rounds=s.lineRounds??={};
    rounds[id]=(rounds[id]||0)+1;
  }
  function lineReports(){
    return sql(`SELECT body FROM studies s WHERE EXISTS
      (SELECT 1 FROM observations o WHERE o.seq=s.seq) ORDER BY seq DESC LIMIT 240`).map(row=>JSON.parse(row.body));
  }
  // Four reserved slots per 48 hours inside the regular runner. Completing
  // or skipping a screen advances the rotation. Interrupted work stays due.
  const interval=48*3600000;
  function lineCycle(s,now){
    const cycle=s.lineCycle;
    if(cycle&&cycle.done.length<4)return cycle;
    if(cycle&&now<cycle.start+interval)return null;
    return {start:now,done:[],last:cycle?.last||{},history:cycle?.history||[]};
  }
  function nextLine(s,excluded){
    const cycle=lineCycle(s,Date.now());
    if(!cycle)return null;
    const normal=cycle.done.filter(key=>key.startsWith('normal|')).length;
    const level=normal>cycle.done.length-normal?'hard':'normal';
    const discover=cycle.done.length<2;
    const options=[];
    for(const race of catalog.races){
      const key=level+'|'+race;
      if(excluded(level,race)||s.retests?.[key]||cycle.done.includes(key))continue;
      const current=s.policy[level][race],manual=s.coreRules?.[race];
      const n=LINE_NAMES[race].length+(current?.lineLab?.extra?.length||0);
      const age=i=>cycle.last[key+'|'+i]||{at:0,round:0};
      const index=Array.from({length:n},(_,i)=>i).sort((a,b)=>age(a).at-age(b).at)[0];
      options.push({level,race,key,index,manual,current,...age(index),used:cycle.last[key]?.at||0});
    }
    function issue({race,key},{test,variant}){
      s.lineCycle=cycle;
      const lineTest={...test,start:cycle.start,coreVersion:s.coreVersion||0};
      return issueTrial(s,null,{level,race,key,track:'line',variants:[variant],lineTest});
    }
    // Newest outcome wins. Re-screen an interrupted proposal even when the
    // discovery slots are past or its evidence has left the recent window.
    // Respect the runner's defer list, the two slots per level and live bans.
    const seen=new Set();
    for(const h of cycle.history){
      if(h.level!==level)continue;
      // Preserve the historical record. Resolve pre-v203 branch positions
      // only for scheduling and deduplication, never as a built-in edit.
      const shifted=h.build<203&&h.race==='勇者公會'||h.build<206&&h.race==='進化野人';
      const index=shifted&&h.index>=3?h.index+1:h.index;
      const id=JSON.stringify([h.key,h.discover?h.title:index]);
      if(seen.has(id))continue;
      seen.add(id);
      if(!h.errors&&!h.interrupted)continue;
      if(h.retryOf&&h.start===cycle.start&&h.build===BUILD)continue;
      const option=options.find(o=>o.key===h.key);
      if(!option)continue;
      const proposal=lineProposal({...option,catalog,discover:h.discover,retry:{...h,index}});
      if(proposal)return issue(option,proposal);
    }
    // Process the recent reports once. No deck, raw event or identifier goes
    // to the public policy, history or the validation runner.
    const reports=lineReports();
    options.sort((a,b)=>a.at-b.at||a.used-b.used);
    const samples=new Map(),lastStage=new Map();
    // Within a race give windows not yet screened a turn before revisiting a frequent opening.
    for(const h of cycle.history)if(h.level===level&&h.discover&&h.profile?.stage){
      const key=h.key+'|'+h.profile.stage;
      if(!lastStage.has(key))lastStage.set(key,h.at);
    }
    for(const fresh of discover?[true,false]:[false])for(const o of options){
      const {race,key}=o;
      if(!samples.has(race))samples.set(race,lineEvidence(race,reports,catalog));
      const evidence=samples.get(race).filter(row=>!fresh||!cycle.history.some(h=>h.key===key&&h.discover&&
        h.profile?.stage===row.stage&&h.title.includes(row.cards.join('＋'))&&h.support>=row.count&&h.build===BUILD&&Date.now()-h.at<14*86400000));
      if(fresh)evidence.sort((a,b)=>(lastStage.get(key+'|'+a.stage)||0)-(lastStage.get(key+'|'+b.stage)||0));
      const proposal=lineProposal({...o,catalog,evidence,discover:fresh,review:true});
      if(proposal)return issue(o,proposal);
    }
    return null;
  }
  function finishLine(s,job,outcome,decision,extra){
    if(job.lineTest.manualId)return finishLineBatch(s,job,outcome,decision,extra);
    const cycle=s.lineCycle,t=job.lineTest,key=job.level+'|'+job.race,at=Date.now();
    if(!cycle)return;
    if(job.track!=='repeat'&&!outcome.errors&&cycle.start===t.start){
      cycle.done.push(key);
      cycle.last[key]={at};
      if(!t.discover){
        const id=key+'|'+t.index;
        cycle.last[id]={at,round:(cycle.last[id]?.round||0)+1};
      }
    }
    cycle.history.unshift({...t,at,key,build:BUILD,level:job.level,race:job.race,...outcome,
      passed:decision.passed,reason:decision.reason,retest:!!extra.queued,repeat:job.track==='repeat'});
    cycle.history.length=Math.min(cycle.history.length,60);
  }
  function lineOverview(s){
    const c=s.lineCycle;
    const active=[];
    for(const level of ['normal','hard'])for(const race of catalog.races){
      const lab=s.policy[level][race]?.lineLab;
      if(!lab)continue;
      for(const [i,x] of Object.entries(lab.edits))active.push({level,race,name:LINE_NAMES[race][i],...x});
      for(const [i,x] of lab.extra.entries())active.push({level,race,name:x.cards.join('＋'),branch:10+i,...x});
    }
    return {start:c?.start||null,next:c?c.start+interval:null,done:c?.done.length||0,limit:4,active,history:c?.history||[]};
  }
  // Keep this ledger separate from line swaps, video lessons and the race policy.
  const groups=decisionGroups(LINE_NAMES);
  // Carry conclusions, never samples. v224–231 used this same 52-line
  // scope order without a title field. A changed core or renamed line needs
  // a fresh screen. An outstanding repeat still requires its own simulator.
  const decisionId=scope=>'d:'+scope;
  function compatibleDecision(s,t,record){
    return sameRaceCore(s,t.race,record?.coreVersion)&&Number.isInteger(record.build)&&
      record.build>=224&&record.build<=BUILD&&
      (record.title===t.title||record.title==null&&record.build<=231);
  }
  function closedDecision(record){
    return ['adopted','skipped','rejected'].includes(record?.state);
  }
  function decisionReview(s){
    const states=new Map();
    for(const j of Object.values(s.retests||{}))if(j.lineTest?.persona&&!j.lineTest.refresh)states.set(j.lineTest.scope,'repeat');
    for(const j of jobs(s))if(j.lineTest?.persona&&!j.lineTest.refresh)states.set(j.lineTest.scope,'running');
    return groups.map(({scope,level,race,index,persona,title})=>{
      const record=s.decisionResults?.[scope];
      const fresh=compatibleDecision(s,{title,race},record)&&(record.build===BUILD||closedDecision(record));
      const chosen=decisionNames[s.decisions?.[scope]];
      const state=states.get(scope)||(fresh&&record.state!=='repeat'?record.state:'queued');
      return {level,race,index,persona,title,chosen,...(fresh?record:{}),...(s.pivotResults?.[scope]&&{refinement:s.pivotResults[scope]}),state,carried:!!(fresh&&record.build<BUILD&&closedDecision(record))};
    });
  }
  function openDecision(s,t){
    const old=s.decisionResults?.[t.scope];
    return !s.retests?.[t.level+'|'+t.race]&&!(closedDecision(old)&&compatibleDecision(s,t,old));
  }
  function claimDecision(s,excluded,skip=()=>false){
    const pending=groups.filter(t=>!excluded(t.level,t.race)&&!skip(decisionId(t.scope))&&openDecision(s,t));
    // Across releases, start with missed work. Do not repeatedly restart at
    // the first race. Revisit interruptions after the ordinary runner's hour.
    const prior=t=>s.decisionResults?.[t.scope];
    const now=Date.now();
    const test=pending.find(t=>prior(t)?.state==='repeat'&&compatibleDecision(s,t,prior(t)))||
      pending.find(t=>prior(t)?.state==='retry'&&compatibleDecision(s,t,prior(t))&&now-prior(t).at>=3600000)||
      pending.find(t=>!prior(t))||
      pending.sort((a,b)=>prior(a).at-prior(b).at)[0];
    if(!test)return null;
    return issueDecision(s,test);
  }
  function issueDecision(s,test){
    const {level,race,scope}=test;
    const variants=Object.entries(decisionNames).filter(([code])=>code!==s.decisions?.[scope])
      .map(([code,key])=>({code,key}));
    return issueTrial(s,null,{level,race,track:'decision',variants,lineTest:{...test,coreVersion:s.coreVersion||0}});
  }
  function finishDecision(s,job,outcome,decision,extra,metadata){
    const t=job.lineTest;
    metadata.decisionGroup=t.title;
    const state=outcome?.errors?'retry':extra.queued?'repeat':decision.passed?'adopted':decision.skipped?'skipped':'rejected';
    const ledger=t.refresh?(s.pivotResults??={}):(s.decisionResults??={});
    if(t.refresh){
      metadata.refinement=true;
      if(closedDecision({state}))(s.pivotSince??={})[job.level+'|'+job.race]=t.refresh;
    }
    const first=job.track==='repeat'?ledger[t.scope]?.screens||[]:metadata.screen;
    const screens=first.map(({label,better,worse,changedActions})=>({label,better,worse,changedActions}));
    ledger[t.scope]={at:Date.now(),build:BUILD,coreVersion:t.coreVersion,title:t.title,state,
      reason:decision.reason,variant:metadata.variant,screens,
      ...(outcome?.pairs&&!outcome.errors&&{pairs:outcome.pairs,baseWins:outcome.baseWins,candidateWins:outcome.candidateWins})};
  }
  // Separate ledger. Old persona-only tests keep their original scope and results.
  const rosterId=scope=>'p:'+scope;
  // Keep the pilot first. decisionGroups already interleaves the other races.
  const priority=t=>t.race==='勇者公會'&&t.index===2?0:1;
  const rosterGroups=groups.slice().sort((a,b)=>priority(a)-priority(b));
  function validFormation(s,t,chosen){
    if(!chosen||chosen.title!==t.title||!sameRaceCore(s,t.race,chosen.coreVersion))return false;
    return !s.coreRanges?.restored||chosen.coreVersion>=28||s.coreRanges.restored[t.scope]===chosen.coreVersion;
  }
  function activeFormations(s){
    const out={};
    for(const t of groups){
      const chosen=s.formations?.[t.scope];
      if(validFormation(s,t,chosen))
        (out[t.race]??={})[t.scope]=chosen.plan;
    }
    return out;
  }
  function rosterReview(s){
    const alerts=new Map(trends().comparisons.filter(x=>x.alert).map(x=>[x.key,x.n]));
    // Count actual new human games, even with two seats or an aging 2,000-game window.
    const marks=new Map(sql(`SELECT race,max(seq) latest,max(CASE WHEN position=12 THEN seq END) cutoff FROM
      (SELECT race,seq,dense_rank() OVER (PARTITION BY race ORDER BY seq DESC) position FROM observations)
      GROUP BY race`).map(r=>[r.race,r]));
    const active=new Map();
    for(const [list,state] of [[Object.values(s.retests||{}),'repeat'],[jobs(s),'running']])
      for(const j of list)if(j.lineTest?.roster)active.set(j.lineTest.scope,{state,test:j.lineTest});
    return rosterGroups.map(t=>{
      const old=s.rosterResults?.[t.scope],selected=s.formations?.[t.scope];
      const chosen=validFormation(s,t,selected);
      const fresh=!!old&&old.title===t.title&&sameRaceCore(s,t.race,old.coreVersion)&&
        !(old.state==='adopted'&&!old.check&&!chosen);
      // Race-level decline only triggers an isolated comparison. It never turns
      // off a winning build by itself, nor claims the decline was caused by it.
      const n=alerts.get(t.level+'|'+t.race)||0;
      const alarm=chosen&&n>0&&(!fresh||old.build!==BUILD||n>=(old.trendN||0)+12);
      const mark=marks.get(t.race);
      const upgrade=priority(t)===1&&(old?.build||0)<234;
      const refresh=fresh&&closedDecision(old)&&(upgrade||mark?.cutoff>(old.through||0));
      const running=active.get(t.scope);
      const state=running?.state||(alarm?'alert':refresh?'queued':fresh&&closedDecision(old)?old.state:
        fresh&&old.state==='retry'?'retry':'queued');
      const info=running?.test||(fresh?old:null);
      const check=running?info.check:alarm||!!(info?.check&&state!=='queued');
      return {...t,...(fresh?old:{}),state,chosen,
        ...(chosen&&s.coreRanges?.restored?.[t.scope]===selected.coreVersion&&{restored:true}),
        layout:chosen?(selected.plan.layout||'legacy'):null,trendN:n,through:mark?.latest||0,check,
        games:info?.games,lists:info?.lists,club:info?.club};
    });
  }
  function pendingRosters(s,excluded,skip){
    const rows=rosterReview(s).filter(t=>['alert','queued','retry'].includes(t.state)&&
      !excluded(t.level,t.race)&&!skip(rosterId(t.scope))&&!s.retests?.[t.level+'|'+t.race]);
    return rows.find(t=>t.check)||rows.find(t=>!t.build)||rows.find(t=>t.state==='queued')||rows[0];
  }
  function claimRoster(s,excluded,skip=()=>false){
    const t=pendingRosters(s,excluded,skip);
    if(!t)return null;
    return issueRoster(s,t);
  }
  function issueRoster(s,t){
    const {scope,level,race,index,title,persona,check,trendN}=t;
    const reports=check?[]:sql(`SELECT json_remove(body,'$.replays','$.decisions','$.tactics') body
      FROM studies WHERE seq IN (SELECT DISTINCT seq FROM observations WHERE race=? ORDER BY seq DESC LIMIT 240)
      ORDER BY seq DESC`,race).map(row=>JSON.parse(row.body));
    const proposal=check?{formation:null}:rosterPlan(t,reports,catalog);
    const {formation,games,lists,club}=proposal;
    const variants=check?[{key:'退步複查 · 還原配牌',formation}]:
      rosterVariants(t,proposal,t.chosen?s.formations[scope].plan:null);
    return issueTrial(s,null,{level,race,track:'roster',variants,lineTest:{
      roster:true,scope,level,race,index,baseIndex:index,formStyle:persona,title,check:!!check,trendN,through:t.through,
      games,lists,club,coreVersion:s.coreVersion||0}});
  }
  // Priorities point at existing work. Never accept a rule, result or candidate from the browser.
  const checkId=t=>t.track==='focus'?'f:'+t.slot+'|'+t.at:'r:'+t.key+'|'+t.at;
  function priorityList(s,rosters,decisions,queue){
    const ids=s.priorityIds||[],rank=new Map(ids.map((id,i)=>[id,i+1]));
    const rows=[];
    const add=(id,kind,t,title,running)=>{
      if(!running||rank.has(id))rows.push({id,kind,title,level:t.level,race:t.race,rank:rank.get(id)||0,running});
    };
    for(const t of queue){
      if(t.track==='repeat'||t.track==='focus')add(checkId(t),t.track,t,t.label,t.running);
      if(t.track==='rescreen')add(checkId(t),'repeat',t,'跨版重評 · '+t.label,t.running);
    }
    for(const [list,kind,token] of [[rosters,'roster',rosterId],[decisions,'decision',decisionId]]){
      for(const t of list)if(['queued','retry','alert','running'].includes(t.state))
        add(token(t.scope||[t.level,t.race,t.index,t.persona].join('|')),kind,t,t.title,t.state==='running');
    }
    const repeats=new Map(queue.filter(t=>t.track==='repeat'&&!t.running&&!rank.has(checkId(t))).map(t=>[t.key,checkId(t)]));
    for(const row of rows){
      const prerequisite=repeats.get(row.level+'|'+row.race);
      if(prerequisite&&row.kind!=='repeat')row.requires=prerequisite;
    }
    rows.sort((a,b)=>(a.rank||Infinity)-(b.rank||Infinity));
    return {version:s.priorityVersion||0,rows};
  }
  function reviewPanels(s){
    const rosterReviewRows=rosterReview(s),decisionReviewRows=decisionReview(s),info=overview(s);
    return {rosterReview:rosterReviewRows,decisionReview:decisionReviewRows,overview:info,
      priorities:priorityList(s,rosterReviewRows,decisionReviewRows,info.queue)};
  }
  function changePriority(s,b){
    if(!exact(b,['action','op','build','revision','version','ids'])||!['add','remove'].includes(b.op)||
      !Array.isArray(b.ids)||!b.ids.length||b.ids.length>2048||new Set(b.ids).size!==b.ids.length||
      b.ids.some(id=>typeof id!=='string'||id.length>128))return fail('請選擇有效的驗證項目');
    if(b.build!==BUILD||b.revision!==s.revision||b.version!==(s.priorityVersion||0))return conflict();
    const {rows}=reviewPanels(s).priorities;
    const allowed=new Set(rows.filter(r=>!r.running&&!!r.rank===(b.op==='remove')).map(r=>r.id));
    if(b.ids.some(id=>!allowed.has(id)))return fail('項目已變更或正在驗證，請重新整理',409);
    const selected=new Set(b.ids);
    if(b.op==='add'&&rows.some(r=>selected.has(r.id)&&r.requires&&!selected.has(r.requires)))
      return fail('同難度與種族有尚未完成的複驗，請一併勾選',409);
    const ids=new Set(rows.filter(r=>r.rank).map(r=>r.id));
    for(const id of b.ids)b.op==='add'?ids.add(id):ids.delete(id);
    s.priorityIds=[...ids];
    s.priorityVersion=(s.priorityVersion||0)+1;
    s.runVersion=(s.runVersion||0)+1;
    save(s);
    return ok({priorities:reviewPanels(s).priorities});
  }
  // Respect seat boundaries, independent seeds, per-scope retries and the original batch limits.
  function prioritized(s,excluded,skip,allowRoster,allowDecision,groupsOnly=false,probe=false){
    if(!s.priorityIds?.length)return null;
    let tasks,rosters;
    const active=new Set(jobs(s).map(j=>j.priorityId));
    for(const id of s.priorityIds){
      if(skip(id)||active.has(id))continue;
      if(id.startsWith('p:')||id.startsWith('d:')){
        const roster=id.startsWith('p:'),scope=id.slice(2);
        if(roster?!allowRoster:!allowDecision)continue;
        const t=roster?(rosters??=rosterReview(s)).find(r=>r.scope===scope):groups.find(r=>r.scope===scope);
        if(!t||excluded(t.level,t.race)||s.retests?.[t.level+'|'+t.race])continue;
        if(roster?!['queued','retry','alert'].includes(t.state):!openDecision(s,t))continue;
        if(probe)return true;
        return roster?issueRoster(s,t):issueDecision(s,t);
      }
      if(groupsOnly)continue;
      const t=(tasks??=overview(s).queue).find(r=>['focus','repeat','rescreen'].includes(r.track)&&checkId(r)===id);
      if(!t||t.running||excluded(t.level,t.race)||t.track!=='repeat'&&s.retests?.[t.key])continue;
      if(probe)return true;
      if(t.track==='rescreen'){
        const {key,level,race}=t,entry=s.rescreen[key];
        return issueTrial(s,null,{level,race,key,track:t.track,variants:[{key:entry.label,rule:entry.rule}]});
      }
      return scheduleCheck(s,t,null);
    }
    return null;
  }
  function priorityReceipt(s,job,extra,outcome,key){
    if(!job.priorityId)return;
    extra.priorityTitle=job.lineTest?.title||job.variants[0].key;
    extra.priorityKind=job.track==='rescreen'?'repeat':job.track;
    if(outcome?.errors&&!(job.track==='focus'&&!s.targets?.[key+'|'+job.focus]))return;
    const i=s.priorityIds?.indexOf(job.priorityId)??-1;
    if(i<0)return;
    // A required second round replaces its own entry instead of duplicating it.
    if(extra.queued)s.priorityIds[i]=checkId({key,at:s.retests[key].at});
    else s.priorityIds.splice(i,1);
    s.priorityVersion=(s.priorityVersion||0)+1;
  }
  function finishRoster(s,job,outcome,decision,extra,metadata){
    const t=job.lineTest;
    metadata.decisionGroup='玩家配牌 · '+t.title;
    const state=outcome?.errors?'retry':extra.queued?'repeat':decision.passed?'adopted':decision.skipped?'skipped':'rejected';
    if(t.check&&decision.passed)decision.reason='原配牌通過獨立比較，已移除這一組的混合配牌';
    (s.rosterResults??={})[t.scope]={build:BUILD,at:Date.now(),title:t.title,coreVersion:t.coreVersion,
      games:t.games,lists:t.lists,club:t.club,state,reason:decision.reason,check:t.check,trendN:t.trendN,through:t.through,
      variant:metadata.variant,
      // Keep the full winning receipt for old clients, plus compact comparisons for both arms.
      screens:metadata.screen.length?metadata.screen.map(({label,pairs,baseWins,candidateWins,errors})=>
        ({label,pairs,baseWins,candidateWins,errors})):s.rosterResults[t.scope]?.screens,
      screen:metadata.screen.find(r=>r.label===metadata.variant)||metadata.screen[0]||s.rosterResults[t.scope]?.screen,
      ...(outcome?.pairs&&!outcome.errors&&{pairs:outcome.pairs,baseWins:outcome.baseWins,candidateWins:outcome.candidateWins})};
  }
  function nextJob(s,lane,exclude=[],videos=false,slot=null,league=false,defer=[],evolve=false,decisionStudy=false,playerStudy=false,parallel=null){
    const excluded=parallel||((level,race)=>exclude.includes(race)||defer.includes(level+'|'+race));
    if(s.paused)return null;
    // Only distinct difficulties may run in parallel. A regular runner can
    // resume an unfinished lane after a cancelled workflow.
    const held=!parallel&&jobs(s).find(j=>!lane||lane===j.level);
    if(held)return held;
    if(videos&&s.requests?.length){
      const selected=claimSelection(s,lane,excluded);
      if(selected)return selected;
    }
    if(!reindex(s)||!backfill(s))return null;
    if(!lane&&decisionStudy&&evolve&&slot!==null){
      const first=prioritized(s,excluded,()=>false,playerStudy,true);
      if(first)return first;
    }
    if(league&&slot!==null){
      for(const [key,round] of Object.entries(s.retryStudies||{})){
        const [level,race]=key.split('|');
        if((lane&&level!==lane)||excluded(level,race)||s.retests?.[key])continue;
        const variants=leaguePlan({level,race,catalog,current:s.policy[level][race],round,samples:recent(race),negative:negative(race,level)});
        if(variants.length)return issueTrial(s,lane,{level,race,key,track:'league',variants,experiment:true,round,compete:true});
      }
    }
    if(slot!==null)for(const [key,entry] of Object.entries(s.rescreen||{})){
      const [level,race]=key.split('|');
      if((lane&&level!==lane)||excluded(level,race)||s.retests?.[key])continue;
      return issueTrial(s,lane,{level,race,key,track:'rescreen',variants:[{key:entry.label,rule:entry.rule}]});
    }
    const cohorts=evidence();
    // Upgrade covered races in small batches without replaying their model updates.
    if(s.scopeScan?.length){
      const network=model();
      for(const key of s.scopeScan.splice(0,3)){
        const [level,race]=key.split('|'),cohort=cohorts.find(r=>r.race===race);
        if(!cohort||!levels.includes(level)||latestFor(cohort,level)>s.seen[key])continue;
        const {targets}=plan({race,level,games:cohort.games,samples:recent(race),negative:negative(race,level),
          rows:recentLessons(race,level),model:network,catalog,current:s.policy[level][race]});
        enqueueTargets(s,key,targets,latestFor(cohort,level));
      }
      s.scans=(s.scans||0)+1;
    }
    const tasks=cohorts.flatMap(r=>{
      const done=levels.filter(l=>s.seen[l+'|'+r.race]).length;
      return levels.map((level,i)=>({race:r.race,level,key:level+'|'+r.race,latest:latestFor(r,level),
        n:r.games,ai:r.aiGames[level],done,i}));
    }).filter(t=>(!lane||t.level===lane)&&!excluded(t.level,t.race)&&
      (t.n>=3||t.ai>=3)&&t.latest>(s.seen[t.key]||0));
    // Rotate races and difficulties, including fully inactive cohorts.
    // A newly active race must not be starved by high traffic on a popular one.
    const prior=s.history.filter(h=>h.build===BUILD&&h.track!=='video'&&h.track);
    const last=t=>prior.find(x=>x.race===t.race)?.id||0;
    const byLevel=t=>prior.find(x=>x.race===t.race&&x.level===t.level)?.id||0;
    // History is capped at 60 rows. Its length stops increasing, but the
    // most recent completed difficulty continues to move the rotation.
    const pick=prior.length?(levels.indexOf(prior[0].level)+1)%levels.length:0;
    const retry=t=>!s.seen[t.key]&&unmeasured(s.history.find(x=>x.race===t.race&&x.level===t.level));
    // Prioritize the two weak cohorts once per build, then resume rotation.
    const priority=t=>t.level!=='easy'&&['機械軍團','歡樂島'].includes(t.race)&&!byLevel(t);
    tasks.sort((a,b)=>Number(priority(b))-Number(priority(a))||Number(!!retry(b))-Number(!!retry(a))||Number(!!s.seen[a.key])-Number(!!s.seen[b.key])||
      last(a)-last(b)||a.done-b.done||b.n-a.n||byLevel(a)-byLevel(b)||
      (a.i+levels.length-pick)%levels.length-(b.i+levels.length-pick)%levels.length||b.ai-a.ai);
    if(videos){
      const queue=[],outcomes=films.results(),reserved=pendingResearch();
      for(const lesson of allLessons())for(const level of videoLevels){
        const race=lesson.race,key=videoKey(lesson,level);
        if(!reserved.has(key)&&(!lane||lane===level)&&!excluded(level,race)&&!s.videoResults?.[key]&&!outcomes.has(key))
          queue.push({race,level,key,lesson});
      }
      // Alternate when both sources have work. Never displace an acquired job.
      if(s.history.length&&s.history[0].track!=='video')tasks.unshift(...queue);
      else tasks.push(...queue);
    }
    const waiting=checks(s).filter(t=>(!lane||lane===t.level)&&!excluded(t.level,t.race));
    const repeat=waiting.find(t=>t.track==='repeat');
    if(repeat)return scheduleCheck(s,repeat,lane);
    const weak=decisionStudy&&evolve&&!lane&&[3,7].includes(slot)?recentWeakness():[];
    if(slot===7&&weak.length){
      const candidate=revisitDecision(s,excluded,weak);
      if(candidate)return candidate;
    }
    if(evolve&&!lane&&slot!==null&&([0,3,6,9].includes(slot)||(!tasks.length&&!waiting.length&&!pendingResearch().size))){
      const scheduled=nextLine(s,excluded);
      if(scheduled)return scheduled;
    }
    // Reserve alternating claims for ordinary lessons and audits. A batch
    // can fill otherwise idle slots but cannot consume the selected-only lane.
    // Keep the automatic 48-hour cycle and research slots independent.
    // A manual sweep uses odd slots and otherwise idle regular capacity only.
    const sweep=evolve&&!lane&&slot!==null&&s.lineBatch&&!s.lineBatch.paused;
    if(sweep&&[1,5,7].includes(slot)){
      const manual=claimLineBatch(s,excluded);
      if(manual)return manual;
    }
    const study=decisionStudy&&evolve&&!lane&&slot!==null;
    const reserved=study&&[1,2,5,8].includes(slot);
    if(study&&playerStudy&&[2,8].includes(slot)){
      const proposal=claimRoster(s,excluded);
      if(proposal)return proposal;
    }
    if(reserved){
      const group=claimDecision(s,excluded);
      if(group)return group;
    }
    if(videos&&(slot===null||slot%2===0||(!tasks.length&&!waiting.length))){
      const scheduled=claimResearch(s,lane,excluded);
      if(scheduled)return scheduled;
    }
    // Alternate new studies and checks; rotate targeted trials oldest first.
    waiting.sort((a,b)=>a.at-b.at);
    if(waiting.length&&(!tasks.length||!['audit','repeat','focus'].includes(s.history[0]?.track)))
      return scheduleCheck(s,waiting[0],lane);
    const network=model(),screened=videos?screenedRules():null;
    if(slot!==null){
      const next=studies(s,lane,excluded,slot,weak)[0];
      if(next)tasks[[1,3,4,7,8].includes(slot)?'unshift':'push'](next);
    }
    for(const {race,level,key,latest,n,lesson,experiment,round} of tasks){
      const current=s.policy[level][race];
      const compete=league&&experiment&&experiment!=='weak'&&round%2===0&&!current?.catBudget;
      const previous=s.studies?.[key];
      const {track,variants,targets}=experiment?{track:compete?'league':experiment,
        variants:(compete?leaguePlan:researchPlan)({race,level,weak:experiment==='weak',
          samples:recent(race).slice(0,experiment==='weak'?60:240),negative:negative(race,level).slice(0,experiment==='weak'?24:240),catalog,current,round,
          forks:previous?.build===BUILD?previous.forks:null})}:
        lesson?{track:'video',variants:videoPlan(lesson,level,catalog,current).filter(v=>
          !screened.has(researchSignature(level,race,current,v.rule)))}:
        plan({race,level,games:n,samples:recent(race),negative:negative(race,level),
          rows:recentLessons(race,level),model:network,catalog,current});
      s.scans=(s.scans||0)+1;
      if(experiment){
        if(!variants.length)continue;
      }else if(lesson){
        if(!variants.length){
          films.saveResult(s,key,{state:'unchanged',build:BUILD});
          continue;
        }
      }else{
        enqueueTargets(s,key,targets,latest);
        s.seen[key]=latest;s.review??={};
        if(!variants.length){
          s.review[key]='未找到可重複且適用於此難度的新打法';
          continue;
        }
        delete s.review[key];
      }
      return issueTrial(s,lane,{level,race,track,key,lesson,variants,experiment,round,compete});
    }
    const next=checks(s).find(t=>(!lane||lane===t.level)&&!excluded(t.level,t.race));
    if(next)return scheduleCheck(s,next,lane);
    if(sweep){
      const manual=claimLineBatch(s,excluded);
      if(manual)return manual;
    }
    // The runner stops at the first empty claim, even on slot zero.
    if(study&&!reserved){
      const group=claimDecision(s,excluded);
      if(group)return group;
    }
    if(study&&playerStudy){
      const proposal=claimRoster(s,excluded);
      if(proposal)return proposal;
    }
    save(s);
    return null;
  }
  function issueTrial(s,lane,{level,race,track,key,lesson,variants,experiment,round,compete,selectionId,batchId,lineTest}){
    const base=lane?{[level]:s.policy[level]}:s.policy;
    const lab=base[level][race]?.lineLab;
    const choices=lineTest?.roster?variants.map(({key,formation})=>({key,candidate:{...base,formation}})):
      lineTest?.persona?variants.map(({key,code})=>({key,candidate:{...base,decisionCode:code}})):
      variants.map(({key,rule})=>({key,candidate:{...base,[level]:{...base[level],[race]:lab&&!lineTest?{...rule,lineLab:lab}:rule}}}));
    let [seed,screenSeed]=crypto.getRandomValues(new Uint32Array(2));
    if(screenSeed===seed)screenSeed=(seed+1)>>>0;
    const trial={id:crypto.randomUUID(),reportProgress:true,issued:Date.now(),build:BUILD,revision:s.revision,level,race,base,track,...coreSnapshot(s),
      smart:!selectionId&&(!lineTest||!!lineTest.persona||!!lineTest.roster),variants:choices,candidate:choices[0].candidate,screenPairs,screenSeed,pairs:TRIAL_PAIRS,seed};
    if(lineTest){
      s.scans=(s.scans||0)+1;
      trial.lineTest=lineTest;
      const id=lineTest.roster?rosterId(lineTest.scope):lineTest.persona&&!lineTest.refresh?decisionId(lineTest.scope):null;
      if(id&&s.priorityIds?.includes(id))trial.priorityId=id;
      trial.screenPairs=Math.max(screenPairs,2*catalog.races.reduce((sum,r)=>sum+LINE_NAMES[r].length+(base[level][r]?.lineLab?.extra?.length||0),0));
    }
    if(!lesson&&!lineTest&&!compete&&level!=='easy')trial.mix=mixedPool(s,level);
    if(lesson)trial.videoKey=key;
    if(experiment)trial.experiment={round};
    if(compete){
      trial.league=true;
      trial.screenPairs=2*screenPairs;
      if(s.reference)trial.reference={build:s.reference.build,rule:s.reference.policy[level][race]??null};
    }
    if(track==='rescreen'){
      const id=checkId({key,at:s.rescreen[key].at});
      if(s.priorityIds?.includes(id))trial.priorityId=id;
    }
    if(batchId)trial.batchId=batchId;
    if(selectionId)trial.selectionId=selectionId;
    if(lane)(s.lanes??={})[lane]=trial;
    else s.job=trial;
    save(s);
    return trial;
  }
  function versionStop(b){
    // v196 understands deferred claims and blocked/skipped submissions. The
    // explicit signal also lets v197+ stop self-play at the next heartbeat.
    return ok({versionChanged:true,runnerBuild:b.build,workerBuild:BUILD,
      job:null,deferred:true,blocked:true,skipped:b.result===null,passed:false,
      reason:'因版本更新暫停驗證，未採用舊版結果，留待新版重新驗證。'});
  }
  // The chain belongs to a single authenticated Actions invocation. Counters
  // and retry identities never enter the public policy or affect its revision.
  function validRun(run){
    return (exact(run,['id','mode','batch'])||exact(run,['id','mode','batch','seat'])&&['normal','hard'].includes(run.seat))&&typeof run.id==='string'&&/^[0-9a-zA-Z_-]{1,80}$/.test(run.id)&&
      ['regular','continuous'].includes(run.mode)&&Number.isInteger(run.batch)&&run.batch>=1&&run.batch<=(run.mode==='continuous'?5:1);
  }
  const researchId=(s,key)=>'r:'+s.batch?.id+':'+key;
  const lineId=(s,i)=>'l:'+s.lineBatch?.id+':'+i;
  function itemId(s,job){
    if(job.priorityId)return job.priorityId;
    if(job.lineTest?.roster)return rosterId(job.lineTest.scope);
    if(job.lineTest?.persona)return decisionId(job.lineTest.scope);
    return job.lineTest?.manualId?lineId(s,job.lineTest.position):
      job.batchId&&job.videoKey?researchId(s,job.videoKey):null;
  }
  function runView(s){
    if(!s.validation)return null;
    const {id,failures,held,lastFailed,owners,blocked,ends,...summary}=s.validation;
    return {...summary,unresolved:Object.keys(failures).length,...(owners&&{parallel:true,
      workers:Object.keys(owners).length,finished:Object.keys(ends).length})};
  }
  function startRun(s,run){
    const last=s.validation,same=last?.id===run.id;
    if(same&&last.batch===run.batch)return last;
    // A new runner (including a GitHub re-run) can take over an unfinished
    // job. Within a chain retain the attempt budget across batch boundaries.
    const {seat,...identity}=run;
    return s.validation={...identity,...(seat&&{owners:{},ends:{},blocked:[]}),build:BUILD,at:Date.now(),started:Date.now(),reason:'running',
      claimed:0,submitted:0,formal:0,errors:0,retries:0,failures:same?last.failures:{}};
  }
  function trackClaim(s,v,job,fresh=false){
    if(job&&(v.owners?fresh:v.held!==job.id)){
      v.claimed++;
      if(!v.owners)v.held=job.id;
      if(v.failures[itemId(s,job)])v.retries++;
    }
    v.at=Date.now();
    s.runVersion=(s.runVersion||0)+1;
    save(s);
  }
  function trackResult(s,job,body){
    const v=s.validation;
    if(!v||v.reason!=='running')return;
    if(v.owners){
      const seat=Object.keys(v.owners).find(k=>v.owners[k]===job.id);
      if(!seat)return;
      delete v.owners[seat];
      if(body.result?.errors&&v.mode==='regular')v.blocked.push(job.level+'|'+job.race);
    }else if(v.held!==job.id)return;
    const token=itemId(s,job);
    delete v.held;delete v.lastFailed;
    v.at=Date.now();v.submitted++;
    if(body.result&&!body.screen.some(x=>x.errors)&&!body.follow?.errors)v.formal++;
    if(token&&!body.result?.errors&&!s.history[0]?.queued){
      if(job.lineTest?.roster||job.lineTest?.persona&&!job.lineTest.refresh)v.studyClosed=(v.studyClosed||0)+1;
    }
    if(body.result?.errors){
      v.errors++;
      v.lastError={level:job.level,race:job.race,at:v.at};
      if(token){
        v.failures[token]=(v.failures[token]||0)+1;
        v.lastFailed=token;
      }
    }else if(token)delete v.failures[token];
  }
  function nextContinuous(s,v,parallel=null){
    if(s.paused)return null;
    if(!parallel&&jobs(s).length)return jobs(s)[0];
    const excluded=parallel||((level,race)=>v.blocked?.includes(level+'|'+race));
    // Defer a failed item behind another job when possible. A second error
    // leaves just that item in the durable queue for a later invocation.
    const skip=id=>(v.failures[id]||0)>=2||id===v.lastFailed;
    const pick=()=>{
      const first=prioritized(s,excluded,skip,v.playerStudy,v.decisionStudy);
      if(first)return first;
      const repeat=checks(s).find(t=>{
        if(t.track!=='repeat'||excluded(t.level,t.race))return false;
        const id=itemId(s,s.retests[t.key]);
        return id&&(v.decisionStudy||!id.startsWith('d:'))&&(v.playerStudy||!id.startsWith('p:'))&&!skip(id);
      });
      if(repeat)return scheduleCheck(s,repeat,null);
      const research=()=>claimResearch(s,null,excluded,key=>skip(researchId(s,key)));
      const lines=()=>claimLineBatch(s,excluded,i=>skip(lineId(s,i)));
      const batch=v.claimed%2?lines()||research():research()||lines();
      const roster=()=>v.playerStudy&&claimRoster(s,excluded,skip);
      const decision=()=>v.decisionStudy&&claimDecision(s,excluded,skip);
      return batch||(v.claimed%2?decision()||roster():roster()||decision())||null;
    };
    let job=pick();
    if(!job&&v.lastFailed){delete v.lastFailed;job=pick()}
    return job;
  }
  // One authenticated Actions run owns two claim slots. Keep policy-changing
  // jobs on distinct difficulties. Independent group studies can fill a spare
  // slot for another race because they write only their own scope.
  function parallelJob(s,v,b,slot){
    const seat=b.run.seat;
    const active=jobs(s),owned=active.find(j=>v.owners[seat]===j.id);
    if(owned)return {job:owned};
    // Both matrix jobs share a clock and the existing per-batch quotas.
    if(Date.now()-v.started>=(v.mode==='continuous'?180:60)*60000)return {limit:'time'};
    const limit=v.mode==='continuous'?60:24;
    if(v.claimed>=limit)return {limit:'claims'};
    if(v.mode==='regular'&&v.formal+active.length>=12)return {limit:'trials'};
    if(s.paused)return {};
    // Reclaim an unfinished immutable job after cancellation. Never hand a
    // sibling's job to a caller which happens to poll first.
    const abandoned=active.filter(j=>!Object.values(v.owners).includes(j.id));
    const claim=job=>{
      if(job){
        if(s.job===job){
          const lanes=s.lanes??={};
          lanes[job.id]=job;
          s.job=null;
        }
        v.owners[seat]=job.id;
      }
      return {job};
    };
    if(abandoned.length)return claim(abandoned.find(j=>j.level===seat)||abandoned[0]);
    const busy=level=>active.some(j=>j.level===level);
    const blocked=(level,race)=>busy(level)||v.blocked.includes(level+'|'+race);
    const preferred=(level,race)=>blocked(level,race)||level!=='easy'&&level!==seat;
    const continuous=v.mode==='continuous';
    const pick=exclude=>continuous?nextContinuous(s,v,exclude):
      nextJob(s,null,[],b.videos,slot===null?null:v.claimed%10,b.league,[],b.evolve,v.decisionStudy,v.playerStudy,exclude);
    let job=pick(preferred);
    if(!job&&!busy(seat==='normal'?'hard':'normal'))job=pick(blocked);
    if(!job&&active.length===1&&v.decisionStudy){
      const peer=active[0];
      if(peer.lineTest?.roster||peer.lineTest?.persona){
        const exclude=(level,race)=>level!==peer.level||race===peer.race||v.blocked.includes(level+'|'+race);
        const skip=id=>(v.failures[id]||0)>=2||id===v.lastFailed;
        const roster=()=>v.playerStudy&&claimRoster(s,exclude,skip);
        const decision=()=>claimDecision(s,exclude,skip);
        job=prioritized(s,exclude,skip,v.playerStudy,v.decisionStudy,true)||(v.claimed%2?decision()||roster():roster()||decision());
      }
    }
    return claim(job);
  }
  function batchWork(s,v){
    const ready=id=>(v.failures[id]||0)<2;
    if(prioritized(s,()=>false,id=>!ready(id),v.playerStudy,v.decisionStudy,false,true))return true;
    if(!s.batch?.paused&&[...pendingResearch()].some(key=>ready(researchId(s,key))))return true;
    if(!s.lineBatch?.paused&&s.lineBatch?.rows.some((row,i)=>!row.state&&ready(lineId(s,i))))return true;
    if(v.playerStudy&&pendingRosters(s,()=>false,id=>!ready(id)))return true;
    if(v.decisionStudy&&groups.some(t=>ready(decisionId(t.scope))&&openDecision(s,t)))return true;
    return checks(s).some(t=>{
      if(t.track!=='repeat')return false;
      const id=itemId(s,s.retests[t.key]);
      return id&&(v.decisionStudy||!id.startsWith('d:'))&&(v.playerStudy||!id.startsWith('p:'))&&ready(id);
    });
  }
  function finishRun(s,b){
    if(!compatibleRunner(b)||b.build!==BUILD)return conflict();
    const v=s.validation;
    if(!validRun(b.run)||!['time','claims','trials','empty','failure'].includes(b.reason))return fail('結束狀態無效');
    if(!v||v.id!==b.run.id||v.batch!==b.run.batch||v.mode!==b.run.mode||v.reason!=='running')return conflict();
    if(!!v.owners!==!!b.run.seat)return conflict();
    if(v.owners){
      const seat=b.run.seat;
      if(v.ends[seat]||v.owners[seat]&&b.reason!=='failure')return conflict();
      v.ends[seat]=b.reason;
      if(Object.keys(v.ends).length<2){
        s.runVersion=(s.runVersion||0)+1;save(s);
        return ok({reason:b.reason,more:false,waitingForPeer:true});
      }
      const reasons=Object.values(v.ends);
      b.reason=['failure','time','claims','trials','empty'].find(reason=>reasons.includes(reason));
    }
    const pending=batchWork(s,v);
    const limited=['time','claims','trials'].includes(b.reason);
    const more=v.mode==='continuous'&&limited&&pending&&!s.paused&&v.batch<5&&!v.held&&!jobs(s).length;
    v.reason=s.paused?'paused':b.reason;
    if(v.reason==='empty'){
      if(v.isolated||Object.keys(v.failures).length)v.reason='retry';
      else if(pending||s.batch?.paused&&pendingResearch().size||s.lineBatch?.paused&&s.lineBatch.rows.some(r=>!r.state))
        v.reason='waiting';
    }
    v.more=more;v.at=Date.now();
    if(v.mode==='continuous'&&limited&&pending&&v.batch===5)v.capped=true;
    s.runVersion=(s.runVersion||0)+1;save(s);
    return ok({more,reason:v.reason});
  }
  function runnerConnected(s,b){
    if(b.build===BUILD)delete s.versionPause;
    delete s.deferred;
    s.lastRunner={at:Date.now(),build:b.build};
    save(s);
  }

  // Private diagnostic receipts. No reports, candidate decks or runner keys.
  // Keep the latest aggregate per cohort, never use it as a holdout.
  sql('CREATE TABLE IF NOT EXISTS rejected_submits(slot TEXT PRIMARY KEY, body TEXT NOT NULL)');
  function isolateSubmission(b,reason){
    const s=state(),v=s.validation,j=jobs(s).find(x=>x.id===b.id);
    if(!j||s.paused||!compatibleRunner(b)||b.build!==BUILD||j.revision!==b.revision||
       !validRun(b.run)||!v||v.reason!=='running'||v.id!==b.run.id||v.batch!==b.run.batch||
       v.mode!==b.run.mode||!!v.owners!==!!b.run.seat||
       (v.owners?v.owners[b.run.seat]:v.held)!==j.id)return;
    const key=j.level+'|'+j.race,token=itemId(s,j),now=Date.now();
    const safe=validResult(b.result,j.pairs);
    const receipt={at:now,reason,build:BUILD,level:j.level,race:j.race,track:j.track,
      variant:Number.isInteger(b.variant)?b.variant:null,done:j.progress?.done||0,
      ...(safe&&{result:b.result})};
    sql('INSERT OR REPLACE INTO rejected_submits VALUES(?,?)',key,JSON.stringify(receipt));
    if(j.experiment&&j.league)(s.retryStudies??={})[key]=j.experiment.round;
    if(!j.experiment&&!j.videoKey&&!j.lineTest&&!j.direct&&!j.focus)delete s.seen[key];
    if(j===s.job)s.job=null;
    else delete s.lanes[s.lanes[j.id]?j.id:j.level];
    if(v.owners)delete v.owners[b.run.seat];
    else delete v.held;
    (v.blocked??=[]).push(key);
    v.isolated=(v.isolated||0)+1;
    v.errors++;v.at=now;
    if(token)v.failures[token]=2;
    v.lastError={at:now,level:j.level,race:j.race,status:400,reason,done:receipt.done,pairs:j.pairs};
    s.runVersion=(s.runVersion||0)+1;
    save(s);
    return send({error:'提交未通過檢查，未採用，留待下輪重驗',reason,isolated:true,passed:false},400);
  }
  function control(path,b){
    const s=state();
    // A missing or malformed fingerprint is still an ordinary mismatch.
    const older=Number.isSafeInteger(b.build)&&b.build>=98&&b.build<BUILD&&
      typeof b.simulator==='string'&&/^[a-f0-9]{64}$/.test(b.simulator);
    // A deployment can land between the final signed submission and its
    // status report. Do not turn a completed comparison into a failed run.
    if(older&&path==='runnerFinish'&&validRun(b.run)&&s.validation?.build===b.build&&
       s.validation.id===b.run.id&&s.validation.batch===b.run.batch)return versionStop(b);
    if(older&&(path==='heartbeat'||path==='submit')&&s.retiredTrials?.some(t=>
      t.build===b.build&&t.id===b.id&&t.revision===b.revision&&
      (!t.simulator||t.simulator===b.simulator)))return versionStop(b);
    if(older&&(path==='selectedTrial'||path==='trial'&&(!compatibleRunner(b)||s.retiredTrials?.some(t=>t.build===b.build)))){
      // An old runner arriving late must not replace a live runner's status.
      if(!s.versionPause&&s.lastRunner?.build!==BUILD){
        s.versionPause={at:Date.now(),runnerBuild:b.build,workerBuild:BUILD,count:0};
        delete s.deferred;
        save(s);
      }
      return versionStop(b);
    }
    if(path==='policy')return ok(current(s));
    if(path==='setCores'){
      if(!exact(b,['action','build','version','race','rule'])||b.action!==path||!Object.hasOwn(LINE_NAMES,b.race))return fail('核心設定欄位無效');
      if(b.build!==BUILD||b.version!==(s.coreVersion||0))return fail('核心設定已變更，請重新整理後再編輯',409);
      const error=checkCoreRule(b.race,b.rule,CORE_CHOICES);
      if(error)return fail(error);
      const {shared,lines,common,bans}=b.rule;
      const ranges=coreRanges(s);
      const rules=s.coreRules??={};
      const previous=JSON.stringify(rules[b.race]);
      if(shared.length+lines.flat().length+common.length+bans.length)
        rules[b.race]={shared,lines,common,bans};
      else delete rules[b.race];
      s.coreVersion=b.version+1;
      if(previous!==JSON.stringify(rules[b.race]))ranges.since[b.race]=s.coreVersion;
      ranges.version=s.coreVersion;
      s.coreRanges=ranges;
      save(s);
      return ok({coreVersion:s.coreVersion,coreRules:rules,coreSince:ranges.since});
    }
    if(path==='lineBatch')return manageLineBatch(s,b);
    if(path==='researchBatch')return manageResearch(s,b);
    if(path==='researchHistory'){
      if(!exact(b,['action','build','key'])||b.build!==BUILD||typeof b.key!=='string'||b.key.length>250)return fail('研究編號無效');
      const records=sql('SELECT body FROM research_archive WHERE slot=? ORDER BY trial DESC LIMIT 30',b.key).map(x=>JSON.parse(x.body));
      const current=s.videoResults?.[b.key]||films.results().get(b.key);
      if(current&&Object.hasOwn(current,'state')){
        for(const item of [current,...Object.values(receipts(current))])
          if(!records.some(x=>x.id===item.id))records.push(item);
      }
      return ok({records:records.sort((a,b)=>(b.id||0)-(a.id||0)).slice(0,30)});
    }
    if(path==='prioritize')return changePriority(s,b);
    if(path==='selectTrial'||path==='cancelSelection')return changeSelection(s,b,path);
    if(['filmList','filmImport','filmReview'].includes(path)){
      return films.control(path,b,BUILD,()=>videoStudies(s).filter(v=>v.kind==='batch'));
    }
    if(path==='watch'){
      const tick={stamp:stamp(s),active:active(s)};
      if(b.stamp===tick.stamp)return ok(tick);
      return ok({...tick,...current(s),coreSince:coreRanges(s).since,...reviewPanels(s),validation:runView(s),lineBatch:lineBatchView(s),lineEvolution:lineOverview(s),research:researchBoard(s),requests:selectionList(s),lineStats:lineStats(s),progress:progress(s),videos:videoStudies(s),history:s.history,paused:s.paused,
        canRollback:!!s.previous,training:summary(),lastRunner:s.lastRunner||null,deferred:s.deferred||null,versionPause:s.versionPause||null});
    }
    if(path==='dashboard'){
      const before=b.before??Number.MAX_SAFE_INTEGER;
      if(!Number.isSafeInteger(before)||before<1)return fail('分頁位置無效');
      const rows=sql('SELECT seq,body FROM studies WHERE seq<? ORDER BY seq DESC LIMIT 31',before);
      const next=rows.length>30?rows[29].seq:null;
      const total=sql('SELECT count(*) n FROM studies')[0].n;
      reindex(s);backfill(s);
      const pendingJobs=jobs(s).map(({race,level})=>({race,level}));
      return ok({...current(s),...(b.before==null?{coreSince:coreRanges(s).since,lineNames:LINE_NAMES,...reviewPanels(s),lineEvolution:lineOverview(s),validation:runView(s),lineBatch:lineBatchView(s),research:researchBoard(s),requests:selectionList(s),lineStats:lineStats(s),progress:progress(s),videos:videoStudies(s),lastRunner:s.lastRunner||null,deferred:s.deferred||null,versionPause:s.versionPause||null,training:summary(),stamp:stamp(s),active:active(s)}:{}),manualHistory:b.manualHistory===true,total,paused:s.paused,canRollback:!!s.previous,history:s.history,pendingJobs,pending:pendingJobs[0]||null,next,
        ...pageReviews(rows.slice(0,30))});
    }
    if(path==='selectedTrial'){
      if(!compatibleRunner(b)||b.build!==BUILD)return conflict();
      if(s.paused)return ok({job:null,notice:'驗證已暫停'});
      const id=b.selectionId;
      if(id!==undefined&&(typeof id!=='string'||!id))return fail('指定編號無效');
      const held=jobs(s);
      if(held.length){
        const job=held.find(j=>j.selectionId&&(!id||j.selectionId===id));
        return job?ok({job}):ok({job:null,notice:'其他工作已領取，請等候完成。'});
      }
      runnerConnected(s,b);
      const job=claimSelection(s,null,()=>false,id);
      return ok({job,notice:job?undefined:'目前沒有可領取的指定工作。'});
    }
    if(path==='runnerFinish')return finishRun(s,b);
    if(path==='trial'){
      if(b.run!==undefined&&(!validRun(b.run)||b.build!==BUILD||b.level!==undefined||
         b.run.mode==='continuous'&&(!b.evolve||!b.videos||!b.research||b.defer!==undefined)))return fail('驗證模式無效');
      const last=s.validation;
      if(b.run&&last?.id===b.run.id&&(b.run.mode!==last.mode||b.run.batch<last.batch||
        b.run.batch===last.batch&&(last.reason!=='running'||!!last.owners!==!!b.run.seat||last.ends?.[b.run.seat])||
        b.run.batch>last.batch&&(!last.more||b.run.batch!==last.batch+1)))return conflict();
      if(b.defer!==undefined&&(b.level!==undefined||!Array.isArray(b.defer)||b.defer.length>24||
         new Set(b.defer).size!==b.defer.length||b.defer.some(key=>typeof key!=='string'||
           !levels.some(level=>key.startsWith(level+'|')&&catalog.races.includes(key.slice(level.length+1))))))
        return fail('本輪略過項目無效');
      if(b.level!==undefined&&!levels.includes(b.level)||b.exclude!==undefined&&
        (!b.level||!Array.isArray(b.exclude)||b.exclude.length>catalog.races.length||
          b.exclude.some(r=>!catalog.races.includes(r))||new Set(b.exclude).size!==b.exclude.length))return fail('輪次或難度無效');
      if(!compatibleRunner(b)){
        s.deferred={at:Date.now(),runnerBuild:Number.isSafeInteger(b.build)?b.build:null,workerBuild:BUILD};
        save(s);return ok({job:null,deferred:true,workerBuild:BUILD});
      }
      runnerConnected(s,b);
      const slot=b.research===true?(b.slot??0):null;
      if(slot!==null&&(!Number.isInteger(slot)||slot<0||slot>=10))return fail('研究輪次無效');
      const v=b.run&&startRun(s,b.run);
      if(v){
        v.decisionStudy=b.decisionStudy===true&&b.evolve===true&&slot!==null;
        v.playerStudy=v.decisionStudy&&b.playerStudy===true;
      }
      if(v?.owners){
        const fresh=!v.owners[b.run.seat];
        const {job,limit}=parallelJob(s,v,b,slot);
        trackClaim(s,v,job,fresh);
        return ok({job:job?{...job,build:b.build}:null,limit,workerBuild:BUILD});
      }
      const job=v?.mode==='continuous'?nextContinuous(s,v):
        nextJob(s,b.level,b.exclude,b.videos===true,slot,b.league===true,b.defer,b.evolve===true,b.decisionStudy===true,!!v?.playerStudy);
      if(v)trackClaim(s,v,job);
      // The requester checks its local build. Bind the stored job to the
      // actual Worker revision and validate its token again on submission.
      return ok({job:job&&{...job,build:b.build},workerBuild:BUILD});
    }
    if(path==='heartbeat'){
      const job=jobs(s).find(j=>j.id===b.id);
      if(!job||!compatibleRunner(b)||s.paused||job.revision!==b.revision)return conflict();
      const {stage,done,variant}=b,formal=stage==='trial',old=job.progress;
      if(job.direct&&!formal||!['screen','trial',...(job.smart&&!job.league?['extend']:[])].includes(stage)||!Number.isSafeInteger(done)||done<0||done>(formal?job.pairs:job.screenPairs)||
        (stage!=='screen'?(!Number.isSafeInteger(variant)||variant<0||variant>=job.variants.length):variant!==undefined))
        return fail('進度範圍無效');
      if(old&&(old.stage==='extend'&&(stage==='screen'||variant!==old.variant)||old.stage==='trial'&&(!formal||variant!==old.variant)||old.stage===stage&&done<old.done))return conflict();
      if(b.checkpoint!==undefined){
        const cp=b.checkpoint;
        if(!formal||!(job.lineTest?.roster||job.lineTest?.persona)||!sameRaceCore(s,job.race,job.lineTest.coreVersion)||
           !exact(cp,['seed','bits'])||cp.seed!==job.seed||typeof cp.bits!=='string'||cp.bits.length!==job.pairs||
           /[^0123-]/.test(cp.bits)||cp.bits.replaceAll('-','').length!==done||
           job.checkpoint&&[...job.checkpoint.bits].some((c,i)=>c!=='-'&&cp.bits[i]!==c))
          return fail('配對進度不相容');
        if(!job.direct){
          // Only an initial screen and its required extension which select
          // this exact arm may be reused on resuming the same trial.
          const {screen,follow}=b;
          if(!validScreen(screen,job.screenPairs,job.variants.length,{requireCoverage:true})||
             finishScreen(job,screen,follow)?.index!==variant||
             job.screening&&JSON.stringify(job.screening)!==JSON.stringify({screen,follow}))
            return fail('初選結果與配對進度不符');
          job.screening={screen,follow};
        }
        job.checkpoint={...cp,variant,simulator:SIMULATOR};
      }
      job.progress={stage,done,variant,at:Date.now()};
      save(s);return ok();
    }
    if(path==='submit'){
      const job=jobs(s).find(j=>j.id===b.id);
      if(!job||!compatibleRunner(b)||s.paused||job.revision!==b.revision||
         (job.track==='repeat'
           ?JSON.stringify(s.policy[job.level][job.race])!==JSON.stringify(job.base[job.level][job.race])
           :JSON.stringify(s.policy[job.level])!==JSON.stringify(job.base[job.level])))return conflict();
      // Only an authenticated submit rejected by this validator can release
      // its own seat. Do not absorb stale versions, auth or storage failures.
      const invalid=(reason='初選資料或入選方案不符')=>
        (b.isolate===true&&isolateSubmission(b,reason))||fail(reason);
      const key=job.level+'|'+job.race,repeat=job.track==='repeat',audit=job.track==='audit';
      if(job.direct){
        if(!Array.isArray(b.screen)||b.screen.length||b.variant!==0)return invalid();
      }else if(!validScreen(b.screen,job.screenPairs,job.variants?.length,{allowErrors:true,requireCoverage:true}))return invalid();
      const measured=job.league&&!b.screen.some(r=>r.errors);
      if(measured?!validStudy(b.study,b.screen,job.reference):b.study!==undefined)return invalid('聯賽對手風格或參照資料不符');
      const plan=job.direct?(b.follow===undefined?{index:0}:null):finishScreen(job,b.screen,b.follow);
      if(!plan)return invalid();
      const index=plan.index;
      const skipped=index<0&&!plan.interrupted&&b.screen.every(r=>!r.errors);
      const skipReason=plan.reason||(job.lineTest?.persona?'初選未提升或沒有操作變化，維持原打法':job.lineTest?'初選未提升勝場或欠缺流派變化，保留原策略':job.batchId?'初選沒有符合指定變化且不重複的方案，略過正式驗證':'初選未觀察到組牌或操作變化，略過正式驗證');
      if(index!==b.variant||(skipped&&b.result!==null))return invalid();
      // Pre-specified two-look test: spend .020 now and .005 on the
      // cumulative 1024 pairs. No third look and no reuse of screening games.
      let decision=skipped?{passed:false,skipped:true,reason:skipReason}:
        gate(b.result,TRIAL_PAIRS,audit ? .025 : .020);
      if(!decision||(!skipped&&index<0&&b.result.errors!==TRIAL_PAIRS))return invalid('正式驗證配對總數或勝場不符');
      if((job.lineTest||job.direct||job.focus||job.selectionId||job.batchId)&&b.lineWins!==undefined)return invalid();
      const complete=!skipped&&!b.result.errors;
      const spill=job.track==='focus'&&b.control&&validScreen([b.control],144,1,{requireCoverage:true})&&
        (b.control.changedDeck>0||b.control.changedActions>0);
      if(spill&&b.result?.errors===TRIAL_PAIRS)decision={passed:false,reason:'影響其他種族的組牌或操作，停止專項驗證',blocked:true};
      if(job.screening&&JSON.stringify(job.screening)!==JSON.stringify({screen:b.screen,follow:b.follow}))return invalid();
      if(job.checkpoint&&complete){
        const cp=job.checkpoint;
        if(cp.variant!==index||cp.seed!==job.seed||cp.simulator!==SIMULATOR)return invalid();
        // An acknowledgment cannot lose or reverse an already saved pair.
        const n=[0,0,0,0];
        for(const c of cp.bits)if(c!=='-')n[Number(c)]++;
        const r=b.result;
        if(n[1]>r.better||n[2]>r.worse||n[3]>r.baseWins-r.worse||n[0]>r.same-r.baseWins+r.worse)return invalid();
      }
      if(job.track==='focus'&&complete){
        if(!validScreen([b.control],144,1,{requireCoverage:true})||b.control.changedDeck||b.control.changedActions)return invalid();
      }
      let outcome=skipped?{pairs:0,errors:0}:b.result;
      const extra=job.focus?{focus:job.focus}:{};
      if(b.replay){
        const {tested,rescued,errors}=b.replay;
        if(!job.mix||job.direct||!exact(b.replay,['tested','rescued','errors'])||
           ![tested,rescued,errors].every(x=>Number.isSafeInteger(x)&&x>=0)||
           tested+errors>24||rescued>tested)return invalid();
        extra.replay=b.replay;
      }
      if(job.mix){
        if(!job.direct&&b.screen.every(r=>!r.errors))
          extra.mixedScreen=opponentCounts({...job,seed:job.screenSeed},catalog.races,LINE_NAMES,job.screenPairs*(b.follow&&!b.follow.errors?2:1));
        if(complete)extra.mixedTrial=opponentCounts(job,catalog.races,LINE_NAMES,job.pairs);
      }
      if(plan.observe)extra.observe=true;
      if(b.follow){
        extra.follow=b.follow;
        extra.followLabel=job.variants[screenPlan(job,b.screen).index].key;
      }
      if(plan.interrupted)decision.reason='初選加測中斷，保留原策略';
      const grid=(seed,n)=>pairingCoverage({...job,league:false,seed},catalog.races,LINE_NAMES,0,n);
      // Only describe actual completed stages. Repeat trials show this round separately.
      if(!job.direct&&!job.league&&b.screen.every(r=>!r.errors))
        extra.screenCoverage=grid(job.screenSeed,job.screenPairs*(b.follow&&!b.follow.errors?2:1));
      if(complete)extra.coverage=grid(job.seed,job.pairs);
      if(!skipped&&job.lineTest&&!sameRaceCore(s,job.race,job.lineTest.coreVersion)){
        decision={passed:false,reason:'人工核心設定已變更，保留原流派'};
        if(repeat)delete s.retests[key];
      }else if(complete&&repeat){
        const first=s.retests?.[key];
        if(!first||first.simulator!==SIMULATOR||JSON.stringify(first.baseline)!==JSON.stringify(job.base[job.level]))return conflict();
        outcome=Object.fromEntries(Object.keys(first.first).map(k=>[k,first.first[k]+b.result[k]]));
        decision=gate(outcome,2*TRIAL_PAIRS,.005);
        if(!decision)return invalid();
        extra.firstId=first.id;
        extra.second=b.result;
        delete s.retests[key];
      }else if(complete&&audit){
        // The challenger is the built-in AI. Regressions are warnings only.
        extra.alert=decision.passed;
        decision={passed:false,reason:extra.alert?'內建打法顯著較佳，建議檢視，保留現行策略':'未發現顯著退步，保留現行策略'};
        (s.audits??={})[key]={at:Date.now(),build:BUILD,alert:extra.alert,net:b.result.baseWins-b.result.candidateWins,...(job.trendN&&{trendN:job.trendN,trendBuild:BUILD})};
      }else if(complete&&!decision.passed){
        const gain=(b.result.better-b.result.worse)/TRIAL_PAIRS;
        if(gain>=.02||(job.lineTest?.persona||job.lineTest?.roster)&&gain>=.01){
          extra.queued=true;
          decision.reason='改善證據不足，待新一批 512 組複驗';
          (s.retests??={})[key]={first:b.result,id:s.revision+1,seed:job.seed,screenSeed:job.screenSeed,
            baseline:job.base[job.level],...(job.decisions&&{decisions:job.decisions}),
            ...(job.lineTest?.roster&&{formation:job.variants[index].candidate.formation}),
            ...(job.lineTest?.persona&&{decisionCode:job.variants[index].candidate.decisionCode}),...(job.cores&&{cores:job.cores}),simulator:SIMULATOR,at:Date.now(),
            ...(job.mix&&{mix:job.mix}),label:job.variants[index].key,rule:job.variants[index].candidate[job.level][job.race],
            focus:job.focus,videoKey:job.videoKey,selectionId:job.selectionId,batchId:job.batchId,lineTest:job.lineTest,experiment:job.experiment};
        }else if(gain>=.01){
          extra.observe=true;
          decision.reason='勝率提升未達 2 個百分點，列入觀察';
        }
      }
      if(job.track==='focus'&&(skipped||complete||decision.blocked))delete s.targets[key+'|'+job.focus];
      if(job.track==='focus'&&complete)extra.controlPairs=144;
      if(b.lineWins!==undefined){
        const rows=trialLines(job,b.lineWins,b.result);
        if(!rows)return invalid('流派勝場與正式配對不符');
        recordLines(job,rows);
      }
      const options=jobOptions(job);
      if(measured){
        const {forks,unavailable,styles,version}=b.study;
        (s.studies??={})[key]={build:BUILD,level:job.level,at:Date.now(),revision:job.revision,
          labels:options.map(o=>o.label),selected:index,styles,forks,unavailable,
          ...(version&&{version,from:job.reference.build})};
      }
      const metadata={track:job.track,...(job.trendN&&{trendN:job.trendN}),
        ...(job.mix&&{mix:{races:Object.keys(job.mix.players).length,build:job.mix.build}}),variant:skipped?'全數略過':job.variants[index]?.key||'初選中斷',
        screen:b.screen.map(({pairs,baseWins,candidateWins,errors,changedDeck,changedActions,aliasOf,improvedRaces,regressedRaces,affectedRaces,better,worse},i)=>
          ({...options[i],pairs,baseWins,candidateWins,errors,changedDeck,changedActions,aliasOf,improvedRaces,regressedRaces,affectedRaces,better,worse}))};
      if(decision.passed){
        s.previous=s.policy;
        s.previousDecisions=s.decisions||{};
        s.previousFormations=s.formations||{};
        if(job.lineTest?.roster){
          const t=job.lineTest,plan=job.variants[index].candidate.formation;
          s.formations={...s.formations};
          if(t.check)delete s.formations[t.scope];
          else s.formations[t.scope]={plan,title:t.title,coreVersion:t.coreVersion};
        }else if(job.lineTest?.persona){
          const code=job.variants[index].candidate.decisionCode;
          if(!Object.hasOwn(decisionNames,code))return invalid();
          s.decisions={...s.decisions,[job.lineTest.scope]:code};
        }else{
          (s.audits??={})[key]={at:Date.now(),build:BUILD,adopted:true};
          s.policy={...s.policy,[job.level]:{...s.policy[job.level],[job.race]:job.variants[index].candidate[job.level][job.race]}};
        }
      }
      if(job.videoKey){
        metadata.videoKey=job.videoKey;
        if(job.batchId)metadata.batchId=job.batchId;
        // On an interruption, let the next scheduled run retry just this lesson.
        if(job.selectionId){
          metadata.selected=true;
          if(skipped)metadata.variant=job.variants[0].key;
          if(!b.result?.errors&&!extra.queued)s.requests=s.requests.filter(x=>x.id!==job.selectionId);
        }
        if(!b.result?.errors){
          const old=s.videoResults?.[job.videoKey]||films.results().get(job.videoKey);
          const tested=receipts(old);
          const result={
            state:extra.queued?'retest':skipped&&!plan.reason?'skipped':decision.passed?'passed':'rejected',
            build:BUILD,variant:metadata.variant,reason:decision.reason,id:s.revision+1
          };
          if(skipped&&!plan.reason)result.inactive=true;
          if(job.batchId&&s.batch?.mode==='smart')result.reassessed=true;
          if(Object.keys(tested).length)result.tested=tested;
          if(job.selectionId)result.selected=true;
          if(complete)
            result.comparison={pairs:outcome.pairs,baseWins:outcome.baseWins,candidateWins:outcome.candidateWins};
          // Keep prior conclusions during simulator upgrades and later arm tests.
          archiveResearch(job.videoKey,old);
          if(!job.direct)for(const v of job.variants){
            const sig=researchSignature(job.level,job.race,job.base[job.level][job.race],v.candidate[job.level][job.race]);
            sql('INSERT OR IGNORE INTO research_screens VALUES(?,?)',BUILD,sig);
          }
          result.screened=[...new Set([...(old?.screened||[]),...job.variants.map(v=>v.key)])];
          if(job.batchId){
            result.batchId=job.batchId;
            if(!extra.queued)sql('UPDATE research_queue SET stage=? WHERE slot=?',result.state,job.videoKey);
          }
          archiveResearch(job.videoKey,{...result,coverage:extra.coverage,screenCoverage:extra.screenCoverage,follow:b.follow,followLabel:extra.followLabel,
            screen:metadata.screen.map(({label,changedDeck,changedActions,aliasOf,better,worse})=>({label,changedDeck,changedActions,aliasOf,better,worse}))});
          films.saveResult(s,job.videoKey,result);
        }
      }else if(job.lineTest?.roster){
        finishRoster(s,job,outcome,decision,extra,metadata);
      }else if(job.lineTest?.persona){
        finishDecision(s,job,outcome,decision,extra,metadata);
      }else if(job.lineTest){
        if(job.lineTest.manualId)metadata.manualLine=s.lineBatch.rows[job.lineTest.position].name;
        finishLine(s,job,outcome,decision,extra);
      }else if(job.track==='rescreen'){
        if((skipped||complete)&&s.rescreen)delete s.rescreen[key];
      }else if(job.experiment){
        if((skipped||complete)&&job.league&&s.retryStudies)delete s.retryStudies[key];
        if(skipped||complete)(s.experiments??={})[key]={at:Date.now(),round:job.experiment.round+1};
      }else if(!job.direct&&!job.focus){
        if(skipped)s.review[key]='等待新戰況';
        else if(b.result.errors)delete s.seen[key];
      }
      priorityReceipt(s,job,extra,outcome,key);
      s.history.unshift({at:Date.now(),id:s.revision+1,build:BUILD,runnerBuild:b.build,level:job.level,race:job.race,...metadata,...extra,...outcome,...decision});
      if(s.history.length>60){
        const old=s.history[60];
        sql('INSERT OR REPLACE INTO latest_trials VALUES(?,?)',old.level+'|'+old.race,JSON.stringify(old));
        s.history.length=60;
      }
      trackResult(s,job,b);
      if(s.job===job)s.job=null;
      else delete s.lanes[s.lanes[job.id]?job.id:job.level];
      s.revision++;save(s);return ok(decision);
    }
    if(b.revision!==s.revision||b.build!==BUILD)return conflict();
    if(path==='pause'||path==='resume')s.paused=path==='pause';
    else if(path==='rollback'&&s.previous){
      s.policy=s.previous;s.previous=null;s.paused=true;
      s.decisions=s.previousDecisions||{};delete s.previousDecisions;
      s.formations=s.previousFormations||{};delete s.previousFormations;
    }else if(path==='disable'){
      s.previous=s.policy;s.policy=empty();s.paused=true;
      s.previousDecisions=s.decisions||{};s.decisions={};
      s.previousFormations=s.formations||{};s.formations={};
    }else return conflict();
    if(path==='rollback'||path==='disable'){
      // Do not reapply a previously queued challenger after an explicit reset.
      for(const item of Object.values(s.retests||{}))if(item.videoKey&&(item.selectionId||item.batchId)){
        const result=s.videoResults?.[item.videoKey]||films.results().get(item.videoKey);
        if(result?.state==='retest')films.saveResult(s,item.videoKey,{...result,state:'rejected',reason:'管理員已取消複驗'});
      }
      sql("UPDATE research_queue SET stage='cancelled' WHERE stage='queued'");
      if(s.lineBatch)for(const row of s.lineBatch.rows)if(!row.state)row.state='cancelled';
      s.priorityIds=[];
      s.rescreen={};s.retryStudies={};s.requests=[];s.retests={};s.targets={};s.audits={};s.scopeScan=[];
    }
    cancelTrials(s);s.revision++;save(s);
    return ok();
  }
  return async request=>{
    const url=new URL(request.url),path=url.pathname.slice(1);
    if(url.hostname!=='learning.internal'||request.method!=='POST')return fail('操作無效',403);
    const b=await request.json();
    if(['solo','paired','manual','legacy'].includes(path))return ingest(b,path==='paired',path==='manual'||path==='legacy',path==='legacy');
    return atomic(()=>control(path,b));
  };
}
