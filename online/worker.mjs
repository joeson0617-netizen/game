import { changeRoom,viewRoom,pairedStudy,roomRevision,closeUndoRequest } from './room.mjs';
import {learningObject} from './learning-route.mjs';
import {createLearningInbox,manualLearning} from './learning.mjs';
import {createFeedbackInbox,feedbackObject} from './feedback.mjs';
import {accountObject,createAccountInbox} from './account.mjs';

// Keep response options private. Explicit quick passes advance the room now.
// Manual mode keeps the server timer for empty windows and delayed passes.
const priorityMs=3000;
function openResponseWindow(room,now){
  delete room.magicWindow;
  const view=room.views?.[0];
  if(!view||view.result||view.waitingFor||room.concession)return;
  // A spell cast on entry or between battles takes priority over its parent.
  const type=view.spellResponse?'magicResponse':view.unitEntry?'entryResponse':'pierceResponse';
  const player=view.spellResponse?.player??view.unitEntry?.player??view.battleResponsePlayer;
  if(!player)return;
  const options=room.views[player-1][type+'s'];
  if(!options?.includes('放棄回應'))return;
  room.magicWindow={type,player,revision:roomRevision(room),until:now+priorityMs,
    mode:options.length===1?'auto':null};
}
function passWindow(room,now){
  const {player,type='magicResponse',revision}=room.magicWindow;
  changeRoom(room,'play',room.players[player-1].token,{revision,type,response:'放棄回應'},true);
  if(room.magicWindow.mode==='auto')room.undoSteps.at(-1).automatic=true;
  openResponseWindow(room,now);
}
function passEmptyWindows(room,now){
  // Each command replays the battle. Handle both seats, then resume longer
  // chains on the next poll so one transaction never has unbounded work.
  for(let i=0;i<2;i++){
    const gate=room.magicWindow;
    if(gate?.mode!=='auto'||gate.revision!==roomRevision(room)||!room.players[gate.player-1].autoPass)break;
    passWindow(room,now);
  }
}
export function applyRoomRequest(room,token,body,now=Date.now()){
  const action=body.action;
  if(action==='create'){
    if(room&&room.players[0]?.token!==token)throw new Error('房間代碼已使用');
    room??={phase:'lobby',players:[]};
  }
  if(!room)throw new Error('找不到房間');
  // Old clients can still finish their original game. Never accept a stale
  // confirmation, including non-battle actions, after a rematch.
  if(!['state','join','create'].includes(action)&&(body.round??1)!==(room.round||1))
    throw Error('本局已更新，請重新確認');
  const result=changed=>({room,changed,view:viewRoom(room,token,now)});
  if(action==='quick')return result(changeRoom(room,action,token,body,true,now));
  if(room.undoRequest){
    if(now>=room.undoRequest.expires&&action==='state'){
      closeUndoRequest(room,room.undoRequest.expires,'撤回申請已逾時');
      return result(true);
    }
    if(action==='state')return result(false);
    if(!['answerUndo','cancelUndo','endRoom','join','create'].includes(action))throw Error('請先處理撤回申請');
  }
  const gate=room.magicWindow;
  if(action==='holdMagic'||gate){
    const seat=room.players.findIndex(p=>p.token===token);
    if(seat<0||!(/^[a-f0-9]{64}$/).test(token))throw Error('玩家身分不符');
    const type=gate?.type||'magicResponse'; // v52 saved spell windows have no type
    const active=gate&&room.phase==='battle'&&!room.concession&&gate.revision===roomRevision(room);
    if(action==='holdMagic'){
      if(!active||gate.player!==seat+1||gate.mode!=='auto'||body.revision!==gate.revision||now>=gate.until)
        throw Error('目前無法保留回應時間');
      gate.mode='held';
      return result(true);
    }
    if(active&&action==='state'){
      if(gate.mode==='auto'&&room.players[gate.player-1].autoPass){
        passEmptyWindows(room,now);
        return result(true);
      }
      if(now>=gate.until&&['auto','passed'].includes(gate.mode)){
        passWindow(room,now);
        passEmptyWindows(room,now);
        return result(true);
      }
    }
    if(active&&action==='play'){
      // Also accept the hand shortcut on older clients, but only for cards
      // offered by this battle window. Use the same resolution as its button.
      if(type==='pierceResponse'&&body.type==='spell'&&seat+1===gate.player&&Number.isSafeInteger(body.index)){
        const view=room.views[seat],name=view.hand[body.index];
        if(view.handSpells.includes(body.index)&&view.pierceResponses.includes(name))
          body={...body,type,response:name};
      }
      const instant=body.instantPass===true&&body.response==='放棄回應'&&
        (type==='magicResponse'||type==='entryResponse');
      if(seat+1!==gate.player||body.type!==type||gate.mode==='passed'||(gate.mode==='auto'&&!instant))
        throw Error(type==='magicResponse'?'目前正在等待魔法回應':'目前正在等待對戰回應');
      if(body.revision!==gate.revision)throw Error('對戰已更新，請重新查看');
      if(!instant&&body.response==='放棄回應'&&now<gate.until){
        gate.mode='passed';
        return result(true);
      }
    }
  }
  const changed=changeRoom(room,action==='create'?'join':action,token,body,true,now);
  if((action==='undo'||action==='answerUndo'&&body.agree)&&!room.undoRequest)openResponseWindow(room,now);
  if(action==='play'||action==='mulligan'&&room.phase==='battle')openResponseWindow(room,now);
  if(room.concession||room.phase==='closed')delete room.magicWindow;
  else if(action==='play'||action==='mulligan'||action==='setAutoPass')passEmptyWindows(room,now);
  return result(changed??(action!=='state'));
}

export async function deliverStudy(report,dispatch){
  if(!report)return false;
  try{
    const response=await dispatch(new Request('https://learning.internal/paired',{method:'POST',body:JSON.stringify(report)}));
    return response.ok&&(await response.json()).ok===true;
  }catch{return false}
}
export class GameRoom{
  constructor(ctx,env){
    this.storage=ctx.storage;
    this.rooms=env?.ROOMS;
    if(ctx.id&&env?.ROOMS&&ctx.id.equals(env.ROOMS.idFromName(accountObject))){
      this.accounts=createAccountInbox((sql,...args)=>ctx.storage.sql.exec(sql,...args).toArray(),fn=>ctx.storage.transactionSync(fn));
    }else if(ctx.id&&env?.ROOMS&&ctx.id.equals(env.ROOMS.idFromName(feedbackObject))){
      this.inbox=createFeedbackInbox((sql,...args)=>ctx.storage.sql.exec(sql,...args).toArray(),
        manualLearning(request=>this.rooms.get(this.rooms.idFromName(learningObject)).fetch(request)));
    }else if(ctx.id&&env?.ROOMS&&ctx.id.equals(env.ROOMS.idFromName(learningObject))){
      this.learning=createLearningInbox((sql,...args)=>ctx.storage.sql.exec(sql,...args).toArray(),fn=>ctx.storage.transactionSync(fn));
    }
  }
  async fetch(request){
    const reply=(data,status=200)=>Response.json(data,{status,headers:{'cache-control':'private, no-store'}});
    if(this.accounts)return this.accounts(request);
    if(new URL(request.url).hostname==='account.internal')return reply({error:'找不到頁面'},404);
    const learning=new URL(request.url).hostname==='learning.internal';
    if(this.learning||learning)return this.learning&&learning?this.learning(request):reply({error:'找不到頁面'},404);
    const feedback=new URL(request.url).hostname==='feedback.internal';
    if(this.inbox||feedback){
      if(this.inbox&&feedback&&new URL(request.url).pathname==='/api/feedback')return this.inbox(request);
      return reply({error:'找不到頁面'},404);
    }
    if(request.method!=='POST')return reply({error:'請使用房間操作介面'},405);
    const token=request.headers.get('Authorization')?.replace(/^Bearer /,'');
    try{
      const body=await request.json();
      const {view,study}=await this.storage.transaction(async tx=>{
        const room=await tx.get('room');
        const update=applyRoomRequest(room,token,body);
        if(update.changed)await tx.put('room',update.room);
        return {view:update.view,study:body.action==='learningConsent'?pairedStudy(update.room):null};
      });
      // No external I/O in a retryable storage transaction. Identical retries deduplicate in SQLite.
      if(study&&await deliverStudy(study,r=>this.rooms.get(this.rooms.idFromName(learningObject)).fetch(r))){
        await this.storage.transaction(async tx=>{
          const saved=await tx.get('room');
          if((saved.round||1)!==view.round)return;
          saved.study={build:study.build,sent:true};
          await tx.put('room',saved);
        });
        view.learning='sent';
      }
      return reply(view);
    }catch(error){return reply({error:error.message},400);}
  }
}
export default {fetch(){return new Response('Not found',{status:404});}};
