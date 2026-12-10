CARDS=DEFAULT_CARDS;
window.XLW_ROOM_SERVER=true;
const cardIndex=new Map(CARDS.map(c=>[c.name,c]));
function materialize(list){return list.map(name=>({...cardIndex.get(name)}));}
function setupPlayer(st,i){
  return {name:'P'+(i+1),race:st.race,deck:materialize(st.deck),extra:materialize(st.extra),hand:materialize(st.hand),
    grave:[],exile:[],wheel:[],fieldCard:null,slots:{},reward:0,energy:0,mullDone:true};
}
AI_ENABLED={1:false,2:false};
renderDuelBoard=()=>{};
DUEL={turn:1,active:firstPlayer,firstPlayer,phIdx:0,tacticMode:null,_xlw66TurnSerial:0,stdSummonDone:false,tacticDeployDone:false,
  countdown:false,stars:Array(5).fill(false),p1:setupPlayer(players[0],0),p2:setupPlayer(players[1],1),logs:[],_effectOnce:{}};
let cursor=0,waiting=null;
const publicHistory=[];
window.roomPublicEvent=(player,text)=>{
  publicHistory.push({turn:DUEL.turn,player,text});
  if(publicHistory.length>100)publicHistory.shift();
};
const reveals=[];
window.xlwRoomReveal=(player,name)=>{
  reveals.push({player,name,turn:DUEL.turn});
  if(reveals.length>20)reveals.shift();
};
// Only zone endpoints leave the server. Never transmit a hidden card identifier or its pile index.
const transfers=[];
let transferCount=0;
function cardLocations(){
  const locations=new Map();
  function place(card,player,zone){
    const key=printedDuelCard(card.wheelOriginal||card);
    locations.set(key,locations.has(key)?null:{player,zone});
  }
  for(const p of [1,2]){
    const side=getP(p);
    for(const zone of ['deck','hand','grave','exile','wheel','extra'])
      for(const card of side[zone])place(card,p,zone);
    for(const [slot,u] of Object.entries(side.slots)){
      place(u.card.fusionBase||u.card,p,slot);
      for(const grant of u.xlw46Enchantments||[])if(grant.card)place(grant.card,p,slot);
    }
  }
  return locations;
}
let lastLocations=cardLocations();
function recordTransfers(){
  const next=cardLocations(),batch=[];
  for(const [card,to] of next){
    if(!to)continue;
    const from=lastLocations.get(card);
    const entry=!lastLocations.has(card)&&/^[fb][1-5]$/.test(to.zone);
    if(!entry&&(!from||from.zone===to.zone&&from.player===to.player))continue;
    batch.push({from:from||null,to,name:card.name});
  }
  // Several cards returning to a hidden pile must not disclose the order within that pile.
  const endpoints=m=>[m.from?.player,m.from?.zone,m.to.player,m.to.zone].join('/');
  batch.sort((a,b)=>endpoints(a).localeCompare(endpoints(b)));
  transfers.push(...batch);
  transferCount+=batch.length;
  if(transfers.length>32)transfers.splice(0,transfers.length-32);
  lastLocations=next;
}
function visibleTransfers(viewer){
  const face=end=>end&&(/^[fb][1-5]$/.test(end.zone)||end.zone==='grave'||end.zone==='hand'&&end.player===viewer);
  return transfers.map(({from,to,name})=>({from,to,...((!from||face(from))&&face(to)?{name}:{})}));
}
const pauseChoice=Symbol('room choice');
window.xlwRoomChoice=(player,message,options,names)=>{
  recordTransfers();
  const answer=commands[cursor];
  if(!answer){
    waiting={player,message,options,...(names?{names}: {})};
    throw pauseChoice;
  }
  if(answer.type!=='choice'||answer.player!==player||!Number.isInteger(answer.index)||answer.index<0||answer.index>=options.length)
    throw Error('此選擇必須由指定玩家從合法選項中回答');
  cursor++;
  return answer.index;
};
function standardWindow(){
  return DUEL.phIdx===2&&!DUEL.stdSummonDone||DUEL.phIdx===3&&DUEL.tacticMode==='arrange'&&!DUEL.tacticDeployDone;
}
function forestSlots(p){
  if(DUEL.gameResult||p!==DUEL.active||!standardWindow()||!canUseTraveler(p)||entryLimitReached(p)||
    DUEL._summonResponse||DUEL._magicResponse||EFFECT_ENGINE.waiting||EFFECT_TARGET_PICKER||PENDING)return [];
  PENDING={type:'token',p,isStd:true};
  try{return LANES_LR.flatMap(n=>['f'+n,'b'+n]).filter(k=>isLegalPendingCell(p,k));}
  finally{PENDING=null;}
}
function canAdvance(p){
  return DUEL.active===p&&!DUEL.gameResult&&!PENDING&&!EFFECT_TARGET_PICKER&&!DUEL._magicResponse&&!DUEL._summonResponse&&
    !EFFECT_ENGINE.waiting&&!EFFECT_ENGINE.current&&!DUEL._battleSequence&&!DUEL.fusionPhase&&
    (DUEL.phIdx===2?(DUEL.stdSummonDone||!canStandardSummon(p)):
      DUEL.phIdx===3?(DUEL.tacticMode==='arrange'&&(DUEL.tacticDeployDone||!canStandardSummon(p))||
        DUEL.tacticMode==='attack'&&declaredTacticAttack(p)):
      DUEL.phIdx===1||DUEL.phIdx===4);
}
function handPlays(p){
  if(DUEL.active!==p||!standardWindow()||DUEL.gameResult||entryLimitReached(p)||
    PENDING||EFFECT_TARGET_PICKER||DUEL._summonResponse||DUEL._magicResponse||EFFECT_ENGINE.waiting||EFFECT_ENGINE.current)return [];
  const alternatives=new Set(skeletonPlays(p).filter(o=>o.zone==='hand').map(o=>o.name));
  return getP(p).hand.flatMap((card,index)=>standardMaterials(p,card,true)!==null||alternatives.has(card.name)?[index]:[]);
}
function zoneSummons(p){
  return canSelectMainAction(p)?skeletonPlays(p).filter(o=>o.zone!=='hand'):[];
}
function pendingCells(p){
  if(PENDING?.p!==p||!['deploy','tribute','move'].includes(PENDING.type))return [];
  const cells=[];
  for(const side of [p,3-p])for(const lane of LANES_LR)for(const row of ['f','b']){
    const slot=row+lane;
    if(isLegalPendingCell(side,slot))cells.push({side,slot});
  }
  return cells;
}
function moveSources(p){
  if(!canSelectMainAction(p)||DUEL.phIdx!==3||DUEL.tacticMode!=='arrange'||getP(p).shoeAttackStarted||
     !DUEL.tacticDeployDone&&canStandardSummon(p))return [];
  return Object.keys(getP(p).slots).filter(from=>{
    const move={type:'move',p,from};
    return LANES_LR.some(n=>isLegalPendingCell(p,'f'+n,move)||isLegalPendingCell(p,'b'+n,move));
  });
}
function canCancelPlacement(p){
  return PENDING?.p===p&&(PENDING.type==='move'||PENDING.isStd&&['deploy','tribute'].includes(PENDING.type));
}
function entryResponses(p){
  const w=DUEL._summonResponse;
  if(!w||w.enemy!==p||DUEL._magicResponse)return [];
  const types={small:'小陷阱',interrupt:'打斷你一下',stone:'飛來一顆石頭',tax:'碳稅',beer:'神奇啤酒',sky:'星空'};
  return ['放棄回應',...Object.keys(types).filter(k=>w[k]).map(k=>types[k])];
}
function canArrange(p){
  return DUEL.active===p&&DUEL.phIdx===3&&!DUEL.tacticMode&&!PENDING&&canSelectMainAction(p);
}
function attackOptions(p){
  if(!canSelectMainAction(p)||PENDING||DUEL.enemyAim)return [];
  return Object.entries(getP(p).slots).flatMap(([from,unit])=>{
    if(!tacticAttackAllowed(p,from))return [];
    const positions=legalAttackPositions(p,from);
    return positions.length&&enemyAims(p,unit)?[{from,target:null}]:positions.map(target=>({from,target}));
  });
}
function slideOptions(p){
  if(!canSelectMainAction(p))return [];
  return Object.entries(getP(p).slots).flatMap(([from,unit])=>{
    if(!tacticAttackAllowed(p,from))return [];
    const routes=slideAttacks(p,from);
    if(!enemyAims(p,unit))return routes.map(o=>({from,...o}));
    return Array.from(new Map(routes.map(o=>[o.to,{from,to:o.to,target:null,opponentChooses:!!o.target}])).values());
  });
}
function handSpells(p){
  if(PENDING||DUEL.gameResult||DUEL.fusionPhase||DUEL.enemyAim)return [];
  return getP(p).hand.flatMap((_,i)=>canBeginHandMagic(p,i)?[i]:[]);
}
function pierceResponses(p){
  const w=DUEL._battleSequence?.pierceWindow;
  if(!w||w.casting||!xlwBattleEffectsSettled()||p!==w.priority)return [];
  return ['放棄回應',...xlw78PierceOptions(p,w)];
}
function specialMagicResponses(p,w){
  const actions=new Map();
  if(canUseMagicBomber(p,w))actions.set('魔法炸彈客',()=>useMagicBomber(p));
  if(canRespondWithClippers(p,w))actions.set('喵喵指甲刀',()=>respondWithClippers(p));
  for(const {slot} of circleMageOptions(p,w))
    actions.set(slot.toUpperCase()+' 小圓輪轉',()=>useCircleMage(p,slot));
  for(const {slot,amount} of spiritMageOptions(p,w))
    actions.set(slot.toUpperCase()+' 亡靈法師還魂 '+amount,()=>useSpiritMage(p,slot));
  return actions;
}
function magicResponses(p){
  const w=DUEL._magicResponse;
  if(!w||w.priority!==p||w.soulPending)return [];
  return ['放棄回應',...counterNames.filter(n=>xlw57CounterLegal(p,n,w)),...specialMagicResponses(p,w).keys()];
}
function effectChoices(p){
  const rule=EFFECT_TARGET_PICKER?.rule;
  if(!rule||(rule.chooser||rule.owner)!==p)return [];
  return listLegalEffectTargets(rule).map(t=>({side:t.player,slot:t.slot}));
}
function execute(command){
  if(DUEL.gameResult)throw Error('對局已結束');
  if(command.type==='ability'){
    const ability=mainUnitOptions(command.player)[command.index];
    if(!ability||!useMainUnitAbility(command.player,ability.slot,ability.part))throw Error('目前不能發動這個單位效果');
  }
  else if(command.type==='skeleton'&&zoneSummons(command.player)[command.index])
    startSkeletonPlay(command.player,zoneSummons(command.player)[command.index].name);
  else if(command.type==='fusion'&&canBeginMachineFusion(command.player))beginMachineFusion(command.player);
  else if(command.type==='machineUpgrade'&&machineUpgrades(command.player).some(o=>o.k===command.slot))
    upgradeMachine(command.player,command.slot);
  else if(command.type==='move'&&moveSources(command.player).includes(command.slot))
    PENDING={type:'move',p:command.player,from:command.slot};
  else if(command.type==='finishTargets'&&canFinishTargets(command.player))cancelEffectTargetSelection();
  else if(command.type==='pierceResponse'&&pierceResponses(command.player).includes(command.response)){
    if(command.response==='放棄回應')xlw49PassResponse(command.player);
    else castPierceSpell(command.player,command.response);
  }
  else if(command.type==='redirect'&&defenseRedirectOptions(command.player).includes(command.slot))useDefenseRedirect(command.player,command.slot);
  else if(command.type==='nextBattle'&&canContinueMultiBattle(command.player))continueMultiBattle();
  else if(command.type==='advance'&&canAdvance(command.player))advancePhase();
  else if(command.type==='arrange'&&canArrange(command.player))selectTactic('arrange');
  else if(command.type==='attackMode'&&canArrange(command.player)&&hasLegalAttack(command.player))selectTactic('attack');
  else if(command.type==='attack'&&attackOptions(command.player).some(a=>a.from===command.from&&a.target===command.target)){
    if(command.target===null)requestEnemyAim(command.player,command.from);
    else declareAttack(command.player,command.from,command.target);
  }
  else if(command.type==='slide'&&slideOptions(command.player).some(a=>a.from===command.from&&a.to===command.to&&a.target===command.target))
    slideAndAttack(command.player,command.from,command.to,command.target);
  else if(command.type==='hand'&&handPlays(command.player).includes(command.index))
    startStdSum(command.player,command.index,true);
  else if(command.type==='spell'&&handSpells(command.player).includes(command.index))
    xlw52BeginMagic(command.player,command.index);
  else if(command.type==='magicResponse'&&magicResponses(command.player).includes(command.response)){
    const special=specialMagicResponses(command.player,DUEL._magicResponse).get(command.response);
    if(special)special();
    else if(command.response==='放棄回應')xlw52Pass(command.player);
    else xlw52Counter(command.player,command.response);
  }
  else if(command.type==='effectTarget'&&effectChoices(command.player).some(t=>t.side===command.side&&t.slot===command.slot))
    clickEffectTarget(command.side,command.slot);
  else if(command.type==='cell'&&pendingCells(command.player).some(c=>c.side===command.side&&c.slot===command.slot))
    clickSlot(command.side,command.slot);
  else if(command.type==='cancelPlacement'&&canCancelPlacement(command.player))PENDING=null;
  else if(command.type==='entryResponse'&&entryResponses(command.player).includes(command.response)){
    if(command.response==='放棄回應')xlw53Pass(command.player);
    else xlw53Resolve(command.player,command.response);
  }
  else if(command.type==='forest'&&forestSlots(command.player).includes(command.slot)){
    summonTraveler(command.player);clickSlot(command.player,command.slot);
  }else throw Error('目前無法執行這個對戰操作');
  drain();
}
function canFinishTargets(p){
  const rule=EFFECT_TARGET_PICKER?.rule;
  return !!rule&&(rule.chooser||rule.owner)===p&&rule.allowCancel!==false;
}
try{
  let before=publicState();
  try{beginAfterMulligan();drain();}finally{recordStateChanges(before);recordTransfers();}
  while(cursor<commands.length){
    before=publicState();
    try{execute(commands[cursor++]);}finally{recordStateChanges(before);recordTransfers();}
  }
}catch(error){if(error!==pauseChoice)throw error;}
return [1,2].map(p=>({
  result:DUEL.gameResult?{...DUEL.gameResult,scores:[calcScore(1).total,calcScore(2).total]}:null,
  roomViewVersion:12,strikeCount:DUEL.strikeCount||0,strikes:DUEL.strikes||[],transferCount,transfers:visibleTransfers(p),publicHistory,cardActionCount:DUEL.publicCardActions?.length||0,cardActions:(DUEL.publicCardActions||[]).slice(-24),
  active:DUEL.active,turn:DUEL.turn,phase:PHASES[DUEL.phIdx],reveals,countdown:DUEL.countdown,stars:DUEL.stars.slice(),
  ...(waiting?{waitingFor:waiting.player,choice:waiting.player===p?{message:waiting.message,options:waiting.options,...(waiting.names?{names:waiting.names}:{})}:null,
    forestSlots:[],handPlays:[],handSpells:[],canAdvance:false}:{
  forestSlots:forestSlots(p),canAdvance:canAdvance(p),canContinueBattle:canContinueMultiBattle(p),redirectSlots:defenseRedirectOptions(p),
  abilities:mainUnitOptions(p).map(({slot,label})=>({slot,label})),canFinishTargets:canFinishTargets(p),
  skeletonPlays:zoneSummons(p).map(({name,zone})=>({name,zone})),
  canFuse:canBeginMachineFusion(p),machineUpgrades:machineUpgrades(p).map(o=>({slot:o.k,name:o.card.name})),
  handPlays:handPlays(p),moveSources:moveSources(p),canCancelPlacement:canCancelPlacement(p),pendingCells:pendingCells(p),placement:PENDING?.p===p?PENDING.type:null,
  ...(PENDING?.p===p&&PENDING.type==='tribute'?{tributeRemaining:PENDING.need}:{}),
  handSpells:handSpells(p),magicResponses:magicResponses(p),pierceResponses:pierceResponses(p),effectTargets:effectChoices(p),
  declaredSpell:DUEL._magicResponse?.card.name||null,
  ...(DUEL._battleSequence?.pierceWindow?.betweenBattles?{betweenBattles:true}:{}),
  entryResponses:entryResponses(p),canArrange:canArrange(p),canAttackMode:canArrange(p)&&hasLegalAttack(p),attacks:attackOptions(p),slides:slideOptions(p)}),
  hand:getP(p).hand.map(c=>c.name),extra:getP(p).extra.map(c=>c.name),
  sides:[1,2].map(q=>{
    const side=getP(q);
    return {handCount:side.hand.length,deckCount:side.deck.length,extraCount:side.extra.length,wheelCount:side.wheel.length,
      grave:side.grave.map(c=>({name:c.name,count:graveMultiplicity(side,c)})),exile:side.exile.map(c=>c.name),
      field:side.fieldCard?.name||null,score:calcScore(q).total,earlyCondition:side.earlyCondition||null,
      reward:side.reward,energy:side.energy,slots:Object.fromEntries(Object.entries(side.slots).map(([k,u])=>
        [k,{fieldId:u.fieldId,name:fieldUnitName(u),state:u.state,attack:xlwEffectiveAttack(u,q),star:xlwEffectiveStar(u,q),
          ...(u.card.taurusOriginal?{textSuppressed:true}:{}),
          ...(u.paMods?.some(m=>m.tileName)?{printedName:(u.card.taurusOriginal||u.card).name}:{}),
          ...(u.card.fusionMaterials?.length?{materials:u.card.fusionMaterials.map(m=>({name:(m.card.taurusOriginal||m.card).name,stat:m.stat}))}:{}),
          attachments:(u.xlw46Enchantments||[]).map(e=>e.name),
          ...(u.xlw46Enchantments?.some(e=>e.label)?{grantLabels:u.xlw46Enchantments.map(e=>e.label||'')}:{})}]))};
  })
}));
