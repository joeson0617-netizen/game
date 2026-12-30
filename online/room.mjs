import catalog from './catalog.json' with {type:'json'};
import {BUILD} from './learning-version.mjs';
import {runBattle,rollOpeningRps} from './rules.generated.mjs';

function requireRule(condition,message){
  if(!condition)throw new Error(message);
}

// Only an opaque delivery id and the existing rate-limit timestamp go into room storage.
// The text has the same short lifetime as the quick notification. A restart can drop it.
const recentQuickTexts=new Map();
function quickText(id,now){
  for(const [key,item] of recentQuickTexts)if(now>=item.until)recentQuickTexts.delete(key);
  return recentQuickTexts.get(id)?.text;
}
function sendQuick(room,player,payload,now){
  requireRule(room.players.length===2&&room.phase!=='closed'&&!room.left,'對手不在房間');
  const preset=Object.hasOwn(payload,'index');
  if(preset)requireRule(Number.isInteger(payload.index)&&payload.index>=0&&payload.index<11,'無效的快捷訊息');
  else{
    const text=payload.text;
    requireRule(typeof text==='string'&&text.length<=120&&Array.from(text.trim()).length<=60&&
      !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(text)&&/[^\s\p{Default_Ignorable_Code_Point}\p{M}]/u.test(text),
      '請輸入 1 至 60 字的單行訊息');
  }
  requireRule(player.lastQuickAt==null||now-player.lastQuickAt>=4000,'每 4 秒可傳送一次訊息');
  player.lastQuickAt=now;
  delete player.quickTextId;
  delete player.quickIndex;
  if(preset)player.quickIndex=payload.index;
  else{
    quickText(null,now);
    if(recentQuickTexts.size>=512)recentQuickTexts.delete(recentQuickTexts.keys().next().value);
    player.quickTextId=crypto.randomUUID();
    recentQuickTexts.set(player.quickTextId,{text:payload.text.trim(),until:now+8000});
  }
  return true;
}

const cardName=label=>Object.hasOwn(catalog.aliases,label)?catalog.aliases[label]:label;
export function buildDeck(deck){
  requireRule(deck&&catalog.races.includes(deck.race)&&deck.cards&&typeof deck.cards==='object'&&!Array.isArray(deck.cards),'牌組格式或宣告種族錯誤');
  const main=[],extra=[],seen=new Set();
  let cost=0,gods=0,own=0;
  for(const [label,n] of Object.entries(deck.cards)){
    const name=cardName(label);
    requireRule(!seen.has(name),'牌組不可用新舊卡名重複加入同一張卡');
    seen.add(name);
    const c=Object.hasOwn(catalog.cards,name)&&catalog.cards[name];
    requireRule(c&&!c.banned&&Number.isSafeInteger(n)&&n>0&&n<=c.limit,'卡牌或張數不合法');
    requireRule(deck.race===c.race||catalog.neutral.includes(c.race),'卡牌種族不符');
    if(!c.extra&&c.god)gods+=n;
    if(!c.extra){cost+=c.cost*n;if(c.race===deck.race)own+=n;}
    const dest=c.extra?extra:main;
    for(let i=0;i<n;i++)dest.push(name);
  }
  requireRule(main.length===20&&own>0&&cost<=15&&gods<=1,'主牌組張數、宣告種族、法力值總和或神族限制不符');
  const artChoices={};
  for(const label of Object.keys(deck.cards)){
    const name=cardName(label);
    const id=String(deck.artChoices?.[name]??deck.artChoices?.[label]??'');
    if(catalog.cards[name].alternateArt?.includes(id))artChoices[name]=id;
  }
  const travelerArt=deck.travelerArt;
  return {deck:main,extra,hand:[],artChoices,
    ...(catalog.travelerArtIds.includes(travelerArt)?{travelerArt}:{})};
}

function needsBattleViewRefresh(views){
  return !Array.isArray(views)||views.length!==2||views.some(view=>
    view?.roomViewVersion!==52||!Array.isArray(view.attackArrows)||!Array.isArray(view.attackRestrictions)||!Array.isArray(view.handDrops)||!Array.isArray(view.moveDrops)||
    (!view.waitingFor&&!view.effectsReady)||(view.canAdvance&&view.finishTacticLabel)||
    (view.choice&&typeof view.choice.message!=='string')||
    (view.effectSourceName==='八岐大蛇'&&view.choice?.message==='選擇要棄掉的手牌'&&!view.choice.handBatch&&
      !view.publicHistory?.some(e=>e.text.startsWith('八岐大蛇 · 需補抽 ')))||
    (view.choice?.boardDecision?.handIndexes&&['旅途的經驗','傳奇靴喵','次元突擊喵'].includes(view.choice.names?.[0]))||
    (view.choice&&!view.choice.boardDecision&&['選一條敵方星星戰線','選擇要破壞敵方單位的星星戰線','宣言禁止敵方下回合入場的戰線','放置紅星獎盃','選擇一條星星戰線','幻術調位','選擇推擠方向'].includes(view.choice.message))||
    (view.effectSourceName==='地震術'&&view.choice&&view.choice.quakePairs===undefined)||
    (view.choice&&!view.choice.quakePairs&&!view.choice.boardDecision&&
      /選擇進攻單位及新的進攻目標|改為進攻金幣小魔|選擇上靶單位|選擇進攻的喵喵賊|選擇進攻中的合體單位分開|選擇.*進攻位置/.test(view.choice.message))||
    !Array.isArray(view.sides)||view.sides.length!==2||
    view.sides.some(side=>Object.values(side?.slots||{}).some(u=>u&&!Array.isArray(u.numbers))||!Number.isSafeInteger(side?.publicMana)||side.publicMana<0||
      !Number.isSafeInteger(side.wheelCount)||side.wheelCount<0||
      !Array.isArray(side.wheel)||side.wheel.length!==side.wheelCount||
      side.wheel.some(card=>!card||typeof card.name!=='string'||!card.name)));
}

function shuffle(cards){
  const random=new Uint32Array(1);
  for(let n=cards.length;n>1;n--){
    const limit=2**32-(2**32%n);
    do{crypto.getRandomValues(random);}while(random[0]>=limit);
    const i=random[0]%n;
    [cards[n-1],cards[i]]=[cards[i],cards[n-1]];
  }
}

function replayRoom(room,commands){
  return runBattle(room.players,room.seed,commands,room.firstPlayer,room.legacyEndCommands,room.legacyEnvyCommands,room.legacyGraveCommands,room.legacyDeclarationCommands,room.legacyRulingCommands,room.legacyExtraChoiceCommands,room.legacyAttackResetCommands,room.legacySixDeclarationCommands,room.legacySixRulingCommands,room.legacyPrivateSearchCommands,room.legacyShowCommands,room.legacyRevealRulingCommands,room.legacyNorthSearchCommands,room.legacyWheelAttackCommands,room.legacyTributePlacementCommands,room.legacyAuditCommands,room.legacyDecisionCommands,room.legacyFlightCommands,room.legacyExileCommands??room.commands.length,room.legacySneakCommands??room.commands.length,room.legacyResolutionCommands??room.commands.length,room.legacyTreasureCommands??room.commands.length,room.legacySoulCommands??room.commands.length,room.legacyFriendCommands??room.commands.length,room.legacyWildCommands??room.commands.length,room.legacyZoneReturnCommands??room.commands.length,room.legacyCableCommands??room.commands.length,room.legacyMoveCommands??room.commands.length,room.legacyAxeCommands??room.commands.length,room.legacyV76Commands??room.commands.length,room.legacyDragonCommands??room.commands.length,room.legacySniperCommands??room.commands.length,room.legacyCatCommands??room.commands.length,room.legacyDismantleCommands??room.commands.length,room.legacyCircusCommands??room.commands.length,room.legacyFairyScoreCommands??room.commands.length,room.legacyEndOrderCommands??room.commands.length,room.legacyBootSearchCommands??room.commands.length,room.legacyMainStartCommands??room.commands.length,room.legacyFusionOrderCommands??room.commands.length,room.legacyFusionPositionCommands??room.commands.length,room.legacySpiritCommands??room.commands.length,room.legacyDestructionCommands??room.commands.length,room.legacyWheelEntryCommands??room.commands.length,room.legacyPushCommands??room.commands.length,room.legacyStayCommands??room.commands.length,room.legacyWheelBoostCommands??room.commands.length,room.legacyMechaCommands??room.commands.length,room.legacyPlantPoisonCommands??room.commands.length,room.legacyReturnOrderCommands??room.commands.length,room.legacyGoatAttackCommands??room.commands.length,room.legacyParasiteCommands??room.commands.length,room.legacyOrder188Commands??room.commands.length,room.legacyCatExpiryCommands??room.commands.length,room.legacyExpiry191Commands??room.commands.length,room.legacyRulings203Commands??room.commands.length,room.legacyDrumCommands??room.commands.length,room.legacyRelayCommands??room.commands.length,room.legacyTrapCommands??room.commands.length,room.legacySpinOrderCommands??room.commands.length,room.legacyBeerCommands??room.commands.length,room.legacyHeroCommands??room.commands.length,room.legacySneakMenuCommands??room.commands.length);
}

// Public revisions never repeat, even when the command list is shortened.
export const roomRevision=room=>room.commands.length+(room.revisionOffset||0);
const undoModes=['competitive','standard','casual','teaching'];
const undoMode=room=>room.undoMode||'casual';
function bumpRevision(room,amount=1){
  room.revisionOffset=(room.revisionOffset||0)+amount;
  if(room.magicWindow)room.magicWindow.revision=roomRevision(room);
}
function undoLabel(command,step){
  if(step?.handBatch==='orochi')return '八岐大蛇棄牌';
  if(step?.handBatch)return step.handBatch==='limit'?'結束階段除外手牌':'雪妮調度手牌';
  const labels={arrange:'選擇佈陣',attackMode:'選擇進攻',advance:'下一階段',move:'選擇移動單位',
    moveTo:'佈陣移動',attack:'宣告進攻',slide:'滑行進攻',cell:'選擇位置',hand:'選擇手牌',
    dropHand:'打出手牌',spell:'施放魔法',choice:'選擇效果選項',effectTarget:'指定效果目標',
    forest:'召喚小旅人',fusion:'選擇合體',entryResponse:'回應入場',magicResponse:'回應魔法',
    pierceResponse:'回應戰鬥',ability:'發動單位效果',cancelPlacement:'取消選位',finishTactic:'結束戰術操作'};
  // Never include a private hand index, search result, or raw client text.
  return step?.publicPlay?'打出「'+step.publicPlay+'」':labels[command.type]||'對戰操作';
}
function undoOption(room,player){
  if(room.phase!=='battle'||room.concession||room.views[0].result||room.undoRequest||undoMode(room)==='competitive')return null;
  if(room.magicWindow?.mode==='passed'&&room.magicWindow.player===player)return null;
  const index=room.commands.findLastIndex((c,i)=>c.player===player&&!room.undoSteps?.[i]?.automatic);
  if(index<0)return null;
  const command=room.commands[index],count=room.commands.length-index;
  const step=room.undoSteps?.[index];
  const safe=count===1&&step?.safe===true&&!room.magicWindow;
  if(!safe&&undoMode(room)==='standard')return null;
  return {player,count,label:undoLabel(command,step),consent:!safe||undoMode(room)==='teaching'};
}
function restoreBefore(room,option){
  const commands=room.commands.slice(0,-option.count);
  // Old replay boundaries are command offsets. A new branch must never
  // inherit legacy rules for newly submitted commands.
  const draft={...room,commands,undoSteps:room.undoSteps?.slice(0,commands.length)||[]};
  for(const key of Object.keys(draft)){
    if(/^legacy\w+Commands$/.test(key)&&draft[key]>commands.length)draft[key]=commands.length;
  }
  const views=replayRoom(draft,commands);
  const at=views[0].publicEventCount,turn=views[0].turn;
  const history=(room.undoLog||[]).slice(-99).map(e=>({...e,at:Math.min(e.at,at),turn:Math.min(e.turn,turn)}));
  const text='撤回「'+option.label+'」'+(option.count>1?'（含後續共 '+option.count+' 步）':'')+(option.consent?' · 雙方同意':'');
  history.push({player:option.player,text,turn,at});
  Object.assign(room,draft,{views,undoLog:history,undoCount:(room.undoCount||0)+1});
  delete room.study;
  delete room.magicWindow;
  delete room.undoRequest;
  bumpRevision(room,option.count+1);
}
export function closeUndoRequest(room,now,reason){
  const pending=room.undoRequest;
  if(room.magicWindow)room.magicWindow.until+=Math.max(0,now-pending.started);
  delete room.undoRequest;
  bumpRevision(room);
  room.undoNotice={revision:roomRevision(room),text:reason};
}
function handleUndo(room,player,action,payload,now){
  requireRule(room.phase==='battle'&&payload.revision===roomRevision(room),'對戰已更新，請重新查看');
  if(action==='undo'){
    const option=undoOption(room,player);
    requireRule(option,'目前無法撤回');
    if(!option.consent)restoreBefore(room,option);
    else{
      room.undoRequest={...option,started:now,expires:now+30000};
      bumpRevision(room);
    }
  }else{
    const request=room.undoRequest;
    requireRule(request&&now<request.expires,'申請已失效');
    if(action==='cancelUndo'){
      requireRule(player===request.player,'僅申請人可取消');
      closeUndoRequest(room,now,'已取消撤回申請');
    }else{
      requireRule(player!==request.player&&typeof payload.agree==='boolean','僅對手可決定是否同意');
      if(payload.agree)restoreBefore(room,request);
      else closeUndoRequest(room,now,'撤回申請已拒絕');
    }
  }
  return true;
}
function withUndoHistory(room,view){
  if(!room.undoCount)return view;
  const publicHistory=view.publicHistory.slice(),start=view.publicEventCount-publicHistory.length;
  for(const {at,...event} of room.undoLog.slice().reverse()){
    if(at>=start)publicHistory.splice(at-start,0,{...event,undo:true});
  }
  const recent=publicHistory.slice(-100);
  const older=room.undoLog.length-recent.filter(e=>e.undo).length;
  return {...view,...(older?{olderUndos:room.undoLog.slice(0,older).map(({player,turn,text})=>({player,turn,text}))}:{}),
    undoCount:room.undoCount,undoTurns:room.undoLog.map(e=>e.turn),publicEventCount:view.publicEventCount+room.undoCount,
    publicHistory:recent};
}

// Bank completed games only when both seats start the next one. A result
// still on screen contributes exactly once, including after a reconnect.
function roomWins(room){
  const wins=[...(room.wins||[0,0])];
  const result=room.concession||room.views?.[0]?.result;
  if(result)wins[result.winner-1]++;
  return wins;
}

function seriesWinner(room,wins){
  if(!room.bestOf)return 0;
  return wins.findIndex(n=>n>room.bestOf/2)+1;
}
function prepareRematch(room,player,action,payload){
  const seat=room.players.indexOf(player);
  requireRule(room.phase==='battle'&&(room.concession||room.views?.[0]?.result)&&
    payload.revision===roomRevision(room),'本局已更新，請重新確認');
  if(action==='leaveResult'){
    room.left=true;
    delete room.rematch;
    return true;
  }
  requireRule(!room.left,'對手已離開房間');
  requireRule(!seriesWinner(room,roomWins(room)),'本系列賽已結束');
  if(action==='cancelRematch'){
    requireRule(room.rematch?.[seat],'尚未提出再戰');
    room.rematch[seat]=null;
    return true;
  }
  requireRule(!room.rematch?.[seat],'已準備再戰');
  // The engine replays from immutable opening hands and draw piles.
  // Revalidate both old and replacement lists, preserving chosen artwork.
  let deck=payload.deck;
  requireRule(deck===undefined||room.lockDecks!==true,'本房局間不可更換牌組');
  if(deck===undefined){
    const cards={};
    for(const n of [...player.deck,...player.hand,...player.extra].map(cardName))cards[n]=(cards[n]||0)+1;
    deck={cards,race:player.race,artChoices:player.artChoices,travelerArt:player.travelerArt};
  }
  const ready={...buildDeck(deck),race:deck.race};
  room.rematch??=[null,null];
  room.rematch[seat]=ready;
  if(room.rematch.every(Boolean)){
    const next={
      bestOf:room.bestOf||0,lockDecks:!!room.lockDecks,
      round:(room.round||1)+1,wins:roomWins(room),undoMode:undoMode(room),
      revisionOffset:roomRevision(room)+1,phase:'chooseOrder',
      opening:rollOpeningRps(()=>crypto.getRandomValues(new Uint32Array(1))[0]/2**32),
      players:room.players.map(({token,displayName,autoPass,lastQuickAt},i)=>({
        token,displayName,autoPass,lastQuickAt,ready:true,mullDone:false,...room.rematch[i]
      }))
    };
    // Carry only room preferences, never prior commands, timers or consents.
    for(const key of Object.keys(room))delete room[key];
    Object.assign(room,next);
  }
  return true;
}

export function changeRoom(room,action,token,payload,protectResponses=false,now=Date.now()){
  const player=room.players.find(p=>p.token===token);
  requireRule(typeof token==='string'&&/^[a-f0-9]{64}$/.test(token),'缺少玩家身分');
  if(action==='join'){
    if(player)return;
    requireRule(room.phase==='lobby'&&room.players.length<2,'房間已滿或對戰已開始');
    if(!room.players.length){
      const mode=payload.undoMode??'casual';
      requireRule(undoModes.includes(mode),'撤回規則無效');
      const bestOf=payload.bestOf??0;
      requireRule([0,1,3,5].includes(bestOf),'對戰場數無效');
      requireRule(payload.lockDecks===undefined||typeof payload.lockDecks==='boolean','換牌設定無效');
      room.bestOf=bestOf;
      room.lockDecks=bestOf!==1&&!!payload.lockDecks;
      room.undoMode=mode;
    }
    const name=payload.displayName??'';
    requireRule(typeof name==='string'&&name.length<=24&&!/[\p{Cc}\p{Bidi_Control}]/u.test(name),'房間暱稱最多 24 個字元，請使用單行文字');
    const displayName=name.trim();
    room.players.push({token,ready:false,mullDone:false,...(displayName?{displayName}:{})});
    return;
  }
  requireRule(player,'玩家身分不符');
  if(action==='quick')return sendQuick(room,player,payload,now);
  if(['rematch','cancelRematch','leaveResult'].includes(action))
    return prepareRematch(room,player,action,payload);
  if(room.phase==='battle'&&(room.views?.[0]?.roomViewVersion??0)<21)room.legacyEndCommands??=room.commands.length;
  if(room.phase==='battle'&&(room.views?.[0]?.roomViewVersion??0)<32)room.legacyEnvyCommands??=room.commands.length;
  if(room.phase==='battle'&&(room.views?.[0]?.roomViewVersion??0)<35)room.legacyGraveCommands??=room.commands.length;
  if(room.phase==='battle'&&(room.views?.[0]?.roomViewVersion??0)<36)room.legacyDeclarationCommands??=room.commands.length;
  if(room.phase==='battle'&&(room.views?.[0]?.roomViewVersion??0)<37)room.legacyRulingCommands??=room.commands.length;
  if(room.phase==='battle'&&(room.views?.[0]?.roomViewVersion??0)<38)room.legacyExtraChoiceCommands??=room.commands.length;
  if(room.phase==='battle'&&(room.views?.[0]?.roomViewVersion??0)<39)room.legacyAttackResetCommands??=room.commands.length;
  if(room.phase==='battle'&&(room.views?.[0]?.roomViewVersion??0)<40)room.legacySixDeclarationCommands??=room.commands.length;
  if(room.phase==='battle'&&(room.views?.[0]?.roomViewVersion??0)<41)room.legacySixRulingCommands??=room.commands.length;
  if(room.phase==='battle'&&(room.views?.[0]?.roomViewVersion??0)<42)room.legacyPrivateSearchCommands??=room.commands.length;
  if(room.phase==='battle'&&(room.views?.[0]?.roomViewVersion??0)<45)room.legacyShowCommands??=room.commands.length;
  if(room.phase==='battle'&&(room.views?.[0]?.roomViewVersion??0)<46)room.legacyRevealRulingCommands??=room.commands.length;
  if(room.phase==='battle'&&(room.views?.[0]?.roomViewVersion??0)<47)room.legacyNorthSearchCommands??=room.commands.length;
  if(room.phase==='battle'&&(room.views?.[0]?.roomViewVersion??0)<48)room.legacyWheelAttackCommands??=room.commands.length;
  if(room.phase==='battle'&&(room.views?.[0]?.roomViewVersion??0)<49)room.legacyTributePlacementCommands??=room.commands.length;
  if(room.phase==='battle'&&(room.views?.[0]?.roomViewVersion??0)<50)room.legacyAuditCommands??=room.commands.length;
  if(room.phase==='battle'&&(room.views?.[0]?.roomViewVersion??0)<51)room.legacyDecisionCommands??=room.commands.length;
  if(room.phase==='battle'&&(room.views?.[0]?.roomViewVersion??0)<52)room.legacyFlightCommands??=room.commands.length;
  const oldSneakMenu=room.phase==='battle'&&room.legacySneakMenuCommands==null;
  if(oldSneakMenu)room.legacySneakMenuCommands=room.commands.length;
  if(action==='state'){
    if(room.phase==='battle'&&(needsBattleViewRefresh(room.views)||
      (oldSneakMenu&&room.views.some(v=>['偷襲成功時','額外打出時機'].includes(v.choice?.boardDecision?.stage)||
        v.choice?.message==='偷襲成功，選擇下一張要處理的手牌'))||
      (room.legacySniperCommands==null&&room.players.some(s=>[...s.hand||[],...s.deck||[]].some(n=>cardName(n)==='星兔狙擊號-R')))||
      (room.legacyV76Commands==null&&room.views.some(v=>v.choice||v.sides.some(s=>Object.values(s.slots||{}).some(u=>['無頭騎士 諾黑德','北小妹'].includes(u?.name)))))||
      (room.legacyMoveCommands==null&&room.views.some(v=>v.choice||v.effectTargets?.length||v.placement))||
      (room.legacyAxeCommands==null&&room.views.some(v=>v.hand?.includes('雙斧野人')||v.choice?.message?.includes('雙斧野人')))||
      (room.legacyCableCommands==null&&room.views.some(v=>v.hand?.includes('喵空纜車'))))){
      room.legacyCableCommands??=room.commands.length;
      room.legacyMoveCommands??=room.commands.length;
      room.legacyAxeCommands??=room.commands.length;
      room.legacyV76Commands??=room.commands.length;
      room.legacySniperCommands??=room.commands.length;
      room.legacyCatCommands??=room.commands.length;
      room.legacyDismantleCommands??=room.commands.length;
      room.legacyCircusCommands??=room.commands.length;
      room.legacyFairyScoreCommands??=room.commands.length;
      room.legacyEndOrderCommands??=room.commands.length;
      room.legacyBootSearchCommands??=room.commands.length;
      room.legacyMainStartCommands??=room.commands.length;
      room.legacyFusionOrderCommands??=room.commands.length;
      room.legacyFusionPositionCommands??=room.commands.length;
      room.legacySpiritCommands??=room.commands.length;
      room.legacyDestructionCommands??=room.commands.length;
      room.legacyWheelEntryCommands??=room.commands.length;
      room.legacyWheelBoostCommands??=room.commands.length;room.legacyMechaCommands??=room.commands.length;room.legacyPlantPoisonCommands??=room.commands.length;room.legacyReturnOrderCommands??=room.commands.length;room.legacyGoatAttackCommands??=room.commands.length;room.legacyParasiteCommands??=room.commands.length;room.legacyOrder188Commands??=room.commands.length;room.legacyCatExpiryCommands??=room.commands.length;room.legacyExpiry191Commands??=room.commands.length;room.legacyRulings203Commands??=room.commands.length;room.legacyDrumCommands??=room.commands.length;room.legacyRelayCommands??=room.commands.length;room.legacyTrapCommands??=room.commands.length;room.legacySpinOrderCommands??=room.commands.length;room.legacyBeerCommands??=room.commands.length;
      room.legacyHeroCommands??=room.commands.length;
      room.legacyPushCommands??=room.commands.length;room.legacyStayCommands??=room.commands.length;
      room.views=runBattle(room.players,room.seed,room.commands,room.firstPlayer,room.legacyEndCommands,room.legacyEnvyCommands,room.legacyGraveCommands,room.legacyDeclarationCommands,room.legacyRulingCommands,room.legacyExtraChoiceCommands,room.legacyAttackResetCommands,room.legacySixDeclarationCommands,room.legacySixRulingCommands,room.legacyPrivateSearchCommands,room.legacyShowCommands,room.legacyRevealRulingCommands,room.legacyNorthSearchCommands,room.legacyWheelAttackCommands,room.legacyTributePlacementCommands,room.legacyAuditCommands,room.legacyDecisionCommands,room.legacyFlightCommands,room.legacyExileCommands??room.commands.length,room.legacySneakCommands??room.commands.length,room.legacyResolutionCommands??room.commands.length,room.legacyTreasureCommands??room.commands.length,room.legacySoulCommands??room.commands.length,room.legacyFriendCommands??room.commands.length,room.legacyWildCommands??room.commands.length,room.legacyZoneReturnCommands??room.commands.length,room.legacyCableCommands??room.commands.length,room.legacyMoveCommands??room.commands.length,room.legacyAxeCommands??room.commands.length,room.legacyV76Commands??room.commands.length,room.legacyDragonCommands??room.commands.length,room.legacySniperCommands??room.commands.length,room.legacyCatCommands??room.commands.length,room.legacyDismantleCommands??room.commands.length,room.legacyCircusCommands??room.commands.length,room.legacyFairyScoreCommands??room.commands.length,room.legacyEndOrderCommands??room.commands.length,room.legacyBootSearchCommands??room.commands.length,room.legacyMainStartCommands??room.commands.length,room.legacyFusionOrderCommands??room.commands.length,room.legacyFusionPositionCommands??room.commands.length,room.legacySpiritCommands??room.commands.length,room.legacyDestructionCommands??room.commands.length,room.legacyWheelEntryCommands??room.commands.length,room.legacyPushCommands??room.commands.length,room.legacyStayCommands??room.commands.length,room.legacyWheelBoostCommands??room.commands.length,room.legacyMechaCommands??room.commands.length,room.legacyPlantPoisonCommands??room.commands.length,room.legacyReturnOrderCommands??room.commands.length,room.legacyGoatAttackCommands??room.commands.length,room.legacyParasiteCommands??room.commands.length,room.legacyOrder188Commands??room.commands.length,room.legacyCatExpiryCommands??room.commands.length,room.legacyExpiry191Commands??room.commands.length,room.legacyRulings203Commands??room.commands.length,room.legacyDrumCommands??room.commands.length,room.legacyRelayCommands??room.commands.length,room.legacyTrapCommands??room.commands.length,room.legacySpinOrderCommands??room.commands.length,room.legacyBeerCommands??room.commands.length,room.legacyHeroCommands??room.commands.length,room.legacySneakMenuCommands??room.commands.length);
      return true;
    }
    return;
  }
  if(action==='learningConsent'){
    const s=room.study;
    requireRule(room.phase==='battle'&&!room.concession&&room.views?.[0]?.result&&s&&
      !s.sent&&s.build===BUILD&&payload.revision===roomRevision(room)&&typeof payload.agree==='boolean','本場無法變更分享設定');
    requireRule(!s.committed||payload.agree,'雙方已同意，正在分享');
    s.votes[room.players.indexOf(player)]=payload.agree;
    s.committed=s.votes.every(Boolean);
    return true;
  }
  if(action==='endRoom'&&payload.intent!==undefined){
    const battle=room.phase==='battle';
    requireRule(payload.intent===(battle?'concede':'close'),'房間狀態已變更，請重新確認操作');
    // A second confirmation can arrive after the first result was committed.
    if(room.phase==='closed'||room.concession||room.views?.[0]?.result)return false;
  }
  requireRule(!room.concession&&room.phase!=='closed'&&!room.views?.[0]?.result,'房間或對戰已結束');
  if(['undo','answerUndo','cancelUndo'].includes(action))
    return handleUndo(room,room.players.indexOf(player)+1,action,payload,now);
  requireRule(!room.undoRequest||action==='endRoom','請先處理撤回申請');
  if(action==='setAutoPass'){
    requireRule(typeof payload.enabled==='boolean','回應設定無效');
    player.autoPass=payload.enabled;
    return true;
  }
  if(action==='endRoom'){
    delete room.undoRequest;
    if(room.phase==='battle'){
      const seat=room.players.indexOf(player);
      room.concession={winner:2-seat,reason:'P'+(seat+1)+' 認輸',scores:room.views[seat].sides.map(side=>side.score)};
    }else room.phase='closed';
    return;
  }
  if(action==='ready'){
    requireRule(room.phase==='lobby'&&!player.ready,'已準備或對戰已開始');
    const cards=buildDeck(payload.deck);
    Object.assign(player,cards,{ready:true,race:payload.deck.race});
    if(room.players.length===2&&room.players.every(p=>p.ready)){
      room.opening=rollOpeningRps(()=>crypto.getRandomValues(new Uint32Array(1))[0]/2**32);
      room.phase='chooseOrder';
    }
    return;
  }
  if(action==='chooseOrder'){
    requireRule(room.phase==='chooseOrder'&&room.players[room.opening.winner-1]===player,'只有猜拳勝者能選擇先後手');
    requireRule(payload.order==='first'||payload.order==='second','請選擇先手或後手');
    room.firstPlayer=payload.order==='first'?room.opening.winner:3-room.opening.winner;
    for(const p of room.players){shuffle(p.deck);p.hand=p.deck.splice(0,4);}
    room.phase='mulligan';return;
  }
  if(action==='play'){
    requireRule(room.phase==='battle'&&payload.revision===roomRevision(room),'對戰已更新，請重新查看');
    const command={type:payload.type,player:room.players.indexOf(player)+1};
    requireRule(['forest','advance','hand','dropHand','cell','cancelPlacement','entryResponse','arrange','move','moveTo','attackMode','nextBattle','redirect','pierceResponse','attack','slide','spell','magicResponse','effectTarget','choice','ability','finishTargets','skeleton','fusion','machineUpgrade','finishTactic','fieldAction','showBreakfast','boardAction'].includes(command.type),'無效的對戰操作');
    // Old saved commands closed automatically when no pair remained.
    if(command.type==='fusion')command.explicitEnd=true;
    // Check new requests here so pre-update histories can still replay their original advances.
    if(command.type==='advance'){
      const finish=room.views?.[command.player-1]?.finishTacticLabel;
      requireRule(!finish,'請先按「'+finish+'」');
    }
    if(command.type==='dropHand'||command.type==='moveTo')
      requireRule(payload.side===undefined||payload.side===command.player,'只能拖曳至己方戰場');
    if(command.type==='moveTo'){
      requireRule(typeof payload.from==='string'&&/^[fb][1-5]$/.test(payload.from),'無效的移動起點');
      command.from=payload.from;
    }
    if(command.type==='attack'||command.type==='slide'){
      requireRule(typeof payload.from==='string'&&/^[fb][1-5]$/.test(payload.from)&&
        (typeof payload.target==='string'&&payload.target.length<=40||payload.target===null),'無效的進攻位置');
      command.from=payload.from;command.target=payload.target;
      if(command.type==='attack'&&payload.second!==undefined){
        requireRule(typeof payload.second==='string'&&/^[fb][1-5]$/.test(payload.second),'無效的第二個進攻位置');
        command.second=payload.second;
      }
      if(command.type==='slide'){
        requireRule(typeof payload.to==='string'&&/^[fb][1-5]$/.test(payload.to),'無效的滑行位置');
        command.to=payload.to;
      }
    }
    if(['forest','move','moveTo','dropHand','cell','effectTarget','machineUpgrade','redirect'].includes(command.type)){
      requireRule(typeof payload.slot==='string'&&/^[fb][1-5]$/.test(payload.slot),'無效的位置');
      command.slot=payload.slot;
    }
    if(command.type==='cell'||command.type==='effectTarget'){
      requireRule(payload.side===1||payload.side===2,'無效的戰場');command.side=payload.side;
    }
    const batch=room.views[command.player-1]?.choice?.handBatch;
    if(command.type==='choice'&&Object.hasOwn(payload,'picks')){
      requireRule(batch&&Array.isArray(payload.picks)&&payload.picks.length<=batch.max&&
        payload.picks.every(Number.isSafeInteger)&&payload.index===undefined,'無效的整批選牌');
      command.picks=payload.picks.slice();
    }else if(['hand','dropHand','spell','choice','ability','skeleton','boardAction'].includes(command.type)){
      requireRule(Number.isSafeInteger(payload.index)&&payload.index>=0,'無效的手牌');command.index=payload.index;
    }
    if(['entryResponse','magicResponse','pierceResponse'].includes(command.type)){
      requireRule(typeof payload.response==='string'&&payload.response.length<=20,'無效的回應');command.response=payload.response;
    }
    if(protectResponses){
      command.protectMagic=true;
      command.protectPriority=true;
    }
    const commands=[...room.commands,command];
    const previous=room.views[0];
    room.views=replayRoom(room,commands);
    // Keep undo bookkeeping separate from the canonical replay commands.
    const step=command.picks?{handBatch:batch.kind}:{};
    (room.undoSteps??=[])[commands.length-1]=step;
    if(room.views.safeUndo&&!room.magicWindow)step.safe=true;
    const latest=room.views[0];
    if(['hand','cell','dropHand','spell'].includes(command.type)){
      const added=latest.cardActionCount-previous.cardActionCount;
      const played=added>0&&latest.cardActions.slice(-added).find(e=>e.actor===command.player&&e.label==='打出單位');
      if(played)step.publicPlay=played.name;
    }
    // Preserve v52 spell replays separately. A unit may enter before a
    // synchronous choice in the same card effect pauses the replay.
    const view=room.views[0];
    if(view.result&&room.views.study?.length){
      room.study={build:BUILD,votes:[false,false],events:room.views.study,declarations:room.views.declarations||[]};
    }
    if(!view.spellResponse)delete command.protectMagic;
    if(!view.unitEntry&&!view.battleResponsePlayer&&!view.waitingFor)delete command.protectPriority;
    // 只凍結更新前已結算的指令。新指令與之後的重播採同一個鈾238入場判定。
    room.legacyExileCommands??=room.commands.length;
    room.legacySneakCommands??=room.commands.length;
    room.legacyResolutionCommands??=room.commands.length;
    room.legacyTreasureCommands??=room.commands.length;
    room.legacySoulCommands??=room.commands.length;
    room.legacyFriendCommands??=room.commands.length;
    room.legacyWildCommands??=room.commands.length;
    room.legacyZoneReturnCommands??=room.commands.length;
    room.legacyCableCommands??=room.commands.length;
    room.legacyMoveCommands??=room.commands.length;
    room.legacyAxeCommands??=room.commands.length;
    room.legacyV76Commands??=room.commands.length;
    room.legacyDragonCommands??=room.commands.length;
    room.legacySniperCommands??=room.commands.length;
    room.legacyCatCommands??=room.commands.length;
    room.legacyDismantleCommands??=room.commands.length;
    room.legacyCircusCommands??=room.commands.length;
    room.legacyFairyScoreCommands??=room.commands.length;
    room.legacyEndOrderCommands??=room.commands.length;
    room.legacyBootSearchCommands??=room.commands.length;
    room.legacyMainStartCommands??=room.commands.length;
    room.legacyFusionOrderCommands??=room.commands.length;
    room.legacyFusionPositionCommands??=room.commands.length;
    room.legacySpiritCommands??=room.commands.length;
    room.legacyDestructionCommands??=room.commands.length;
    room.legacyWheelEntryCommands??=room.commands.length;
    room.legacyWheelBoostCommands??=room.commands.length;room.legacyMechaCommands??=room.commands.length;room.legacyPlantPoisonCommands??=room.commands.length;room.legacyReturnOrderCommands??=room.commands.length;room.legacyGoatAttackCommands??=room.commands.length;room.legacyParasiteCommands??=room.commands.length;room.legacyOrder188Commands??=room.commands.length;room.legacyCatExpiryCommands??=room.commands.length;room.legacyExpiry191Commands??=room.commands.length;room.legacyRulings203Commands??=room.commands.length;room.legacyDrumCommands??=room.commands.length;room.legacyRelayCommands??=room.commands.length;room.legacyTrapCommands??=room.commands.length;room.legacySpinOrderCommands??=room.commands.length;room.legacyBeerCommands??=room.commands.length;
    room.legacyHeroCommands??=room.commands.length;
    room.legacyPushCommands??=room.commands.length;room.legacyStayCommands??=room.commands.length;
    room.commands=commands;
    return;
  }
  requireRule(action==='mulligan'&&room.phase==='mulligan'&&!player.mullDone,'目前無法執行此操作');
  const first=room.players[(room.firstPlayer||1)-1];
  requireRule(player===first||first.mullDone,'等待先手完成手牌調度');
  const picks=payload.indices;
  requireRule(Array.isArray(picks)&&picks.length<=4&&new Set(picks).size===picks.length&&
    picks.every(i=>Number.isInteger(i)&&i>=0&&i<player.hand.length),'調度選擇無效');
  const back=picks.map(i=>player.hand[i]);
  for(const i of picks)player.hand[i]=player.deck.shift();
  player.deck.push(...back);shuffle(player.deck);
  player.mullDone=true;
  if(room.players.every(p=>p.mullDone)){
    room.seed=crypto.getRandomValues(new Uint32Array(1))[0];room.commands=[];room.legacyCableCommands=0;room.legacyMoveCommands=0;room.legacyAxeCommands=0;room.legacyV76Commands=0;room.legacyDragonCommands=0;room.legacySniperCommands=0;room.legacyCatCommands=0;room.legacyDismantleCommands=0;room.legacyCircusCommands=0;room.legacyFairyScoreCommands=0;room.legacyEndOrderCommands=0;room.legacyBootSearchCommands=0;room.legacyMainStartCommands=0;room.legacyFusionOrderCommands=0;room.legacyFusionPositionCommands=0;room.legacySpiritCommands=0;room.legacyDestructionCommands=0;room.legacyWheelEntryCommands=0;room.legacyPushCommands=0;room.legacyStayCommands=0;room.legacyWheelBoostCommands=0;room.legacyMechaCommands=0;room.legacyPlantPoisonCommands=0;room.legacyReturnOrderCommands=0;room.legacyGoatAttackCommands=0;room.legacyParasiteCommands=0;room.legacyOrder188Commands=0;room.legacyCatExpiryCommands=0;room.legacyExpiry191Commands=0;room.legacyRulings203Commands=0;room.legacyDrumCommands=0;room.legacyRelayCommands=0;room.legacyTrapCommands=0;room.legacySpinOrderCommands=0;room.legacyBeerCommands=0;room.legacyHeroCommands=0;room.legacySneakMenuCommands=0;
    room.views=runBattle(room.players,room.seed,room.commands,room.firstPlayer,room.legacyEndCommands);room.phase='battle';
  }
}

export function viewRoom(room,token,now=Date.now()){
  const seat=room.players.findIndex(p=>p.token===token);
  requireRule(seat>=0,'玩家身分不符');
  let current=room.views?.[seat];
  if(current)current=withUndoHistory(room,current);
  const gate=room.magicWindow;
  if(!room.concession&&gate&&gate.player===seat+1&&gate.revision===roomRevision(room)&&gate.mode){
    const options=(gate.type||'magicResponse')+'s';
    current={...current,magicPause:gate.mode,handSpells:[],[options]:gate.mode==='held'?['放棄回應']:[]};
  }
  const battle=room.concession?{...current,result:room.concession,attackArrows:[],attackRestrictions:[],handDrops:[],moveDrops:[],
    ...(Number.isInteger(current.publicEventCount)?{publicEventCount:current.publicEventCount+1}:{}),publicHistory:[
    ...(current.publicHistory||[]).slice(-99),{turn:current.turn,player:3-room.concession.winner,text:'認輸並結束對戰'}
  ]}:current;
  // Both decks are locked before either seat can see the opponent's declared race.
  const showRace=room.phase==='chooseOrder'||room.phase==='mulligan';
  const s=room.study;
  const learning=s&&s.build===BUILD&&battle?.result&&!room.concession?
    s.sent?'sent':s.committed?'retry':s.votes[seat]?'waiting':'ask':null;
  const undo=undoOption(room,seat+1);
  const notice=battle&&room.undoNotice?.revision===roomRevision(room)?room.undoNotice.text:null;
  const other=room.players[1-seat];
  const text=other?.quickTextId&&quickText(other.quickTextId,now);
  const quick=other&&now-other.lastQuickAt<8000&&(text||other.quickIndex!=null)?
    {at:other.lastQuickAt,...(text?{text}:{index:other.quickIndex})}:null;
  const wins=roomWins(room);
  return {seat,round:room.round||1,wins,bestOf:room.bestOf||0,lockDecks:!!room.lockDecks,seriesWinner:seriesWinner(room,wins),...(quick?{quick}:{}),
    ...(battle?.result?{rematch:(room.rematch||[null,null]).map(Boolean),left:!!room.left}:{}),
    phase:room.phase,undoMode:undoMode(room),...(undo?{undo}:{}),
    ...(room.undoRequest?{undoRequest:room.undoRequest}:{}),...(notice?{undoNotice:notice}:{}),...(learning?{learning}:{}),...(room.opening?{opening:room.opening}:{}),firstPlayer:room.firstPlayer||1,...(battle?{battle,revision:roomRevision(room)}:{}),players:room.players.map((p,i)=>({
    ready:p.ready,mullDone:p.mullDone,...(p.displayName?{displayName:p.displayName}:{}),handCount:battle?battle.sides[i].handCount:p.hand?.length||0,
    ...(i===seat&&p.autoPass?{autoPass:true}:{}),
    ...(showRace&&i!==seat?{race:p.race}:{}),
    ...(i===seat?{hand:battle?battle.hand:p.hand?.map(cardName)||[]}:{}),
    ...(i===seat&&!battle&&p.hand?.some(name=>p.artChoices?.[name])?{handArt:p.hand.map(name=>p.artChoices[name]||null)}:{}),
  }))};
}

export function pairedStudy(room){
  const s=room?.study,result=room?.views?.[0]?.result;
  if(!s?.committed||s.sent||s.build!==BUILD||!result||room.concession||room.phase!=='battle'||
      room.players.length!==2||s.votes.length!==2||!s.votes.every(v=>v===true))return null;
  const decks=room.players.map(p=>{
    const cards={};
    for(const n of [...p.hand,...p.deck,...p.extra].map(cardName).sort())cards[n]=(cards[n]||0)+1;
    return {race:p.race,cards};
  });
  const safe=name=>Object.hasOwn(catalog.cards,name)?name:'';
  const events=s.events.map(({turn,actor,kind,card,target,countdown,audit})=>({turn,actor,kind,card:safe(card),target:safe(target),...(audit&&{audit}),
    ...(countdown&&{countdown:true})}))
    .filter(e=>e.card||e.kind==='arrange');
  return {build:s.build,mode:'online',level:'pvp',first:room.firstPlayer,winner:result.winner,scores:result.scores,decks,events,...(s.declarations?.length&&{declarations:s.declarations})};
}
