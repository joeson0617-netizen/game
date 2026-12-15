import { changeRoom,viewRoom } from './room.mjs';
import {createFeedbackInbox,feedbackObject} from './feedback.mjs';

// The responder's options and pass time stay private. All three kinds of
// priority are serialized by the room transaction and use the server clock.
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
  room.magicWindow={type,player,revision:room.commands.length,until:now+priorityMs,
    mode:options.length===1?'auto':null};
}
export function applyRoomRequest(room,token,body,now=Date.now()){
  const action=body.action;
  if(action==='create'){
    if(room&&room.players[0]?.token!==token)throw new Error('房間代碼已使用');
    room??={phase:'lobby',players:[]};
  }
  if(!room)throw new Error('找不到房間');
  const result=changed=>({room,changed,view:viewRoom(room,token)});
  const gate=room.magicWindow;
  if(action==='holdMagic'||gate){
    const seat=room.players.findIndex(p=>p.token===token);
    if(seat<0||!(/^[a-f0-9]{64}$/).test(token))throw Error('玩家身分不符');
    const type=gate?.type||'magicResponse'; // v52 saved spell windows have no type
    const active=gate&&room.phase==='battle'&&!room.concession&&gate.revision===room.commands.length;
    if(action==='holdMagic'){
      if(!active||gate.player!==seat+1||gate.mode!=='auto'||body.revision!==gate.revision||now>=gate.until)
        throw Error('目前無法保留回應時間');
      gate.mode='held';
      return result(true);
    }
    if(active&&action==='state'&&now>=gate.until&&['auto','passed'].includes(gate.mode)){
      // Normal polling by either seat also handles a disconnected responder.
      changeRoom(room,'play',room.players[gate.player-1].token,
        {revision:gate.revision,type,response:'放棄回應'},true);
      openResponseWindow(room,now);
      return result(true);
    }
    if(active&&action==='play'){
      // Also accept the hand shortcut on older clients, but only for cards
      // offered by this battle window. Use the same resolution as its button.
      if(type==='pierceResponse'&&body.type==='spell'&&seat+1===gate.player&&Number.isSafeInteger(body.index)){
        const view=room.views[seat],name=view.hand[body.index];
        if(view.handSpells.includes(body.index)&&view.pierceResponses.includes(name))
          body={...body,type,response:name};
      }
      if(seat+1!==gate.player||body.type!==type||gate.mode==='passed'||gate.mode==='auto')
        throw Error(type==='magicResponse'?'目前正在等待魔法回應':'目前正在等待對戰回應');
      if(body.revision!==gate.revision)throw Error('對戰已更新，請重新查看');
      if(body.response==='放棄回應'&&now<gate.until){
        gate.mode='passed';
        return result(true);
      }
    }
  }
  const changed=changeRoom(room,action==='create'?'join':action,token,body,true);
  if(action==='play'||action==='mulligan'&&room.phase==='battle')openResponseWindow(room,now);
  if(room.concession||room.phase==='closed')delete room.magicWindow;
  return result(changed??(action!=='state'));
}

export class GameRoom{
  constructor(ctx,env){
    this.storage=ctx.storage;
    if(ctx.id&&env?.ROOMS&&ctx.id.equals(env.ROOMS.idFromName(feedbackObject))){
      this.inbox=createFeedbackInbox((sql,...args)=>ctx.storage.sql.exec(sql,...args).toArray());
    }
  }
  async fetch(request){
    const reply=(data,status=200)=>Response.json(data,{status,headers:{'cache-control':'private, no-store'}});
    const feedback=new URL(request.url).hostname==='feedback.internal';
    if(this.inbox||feedback){
      if(this.inbox&&feedback&&new URL(request.url).pathname==='/api/feedback')return this.inbox(request);
      return reply({error:'找不到頁面'},404);
    }
    if(request.method!=='POST')return reply({error:'請使用房間操作介面'},405);
    const token=request.headers.get('Authorization')?.replace(/^Bearer /,'');
    try{
      const body=await request.json();
      const view=await this.storage.transaction(async tx=>{
        const room=await tx.get('room');
        const update=applyRoomRequest(room,token,body);
        if(update.changed)await tx.put('room',update.room);
        return update.view;
      });
      return reply(view);
    }catch(error){return reply({error:error.message},400);}
  }
}
export default {fetch(){return new Response('Not found',{status:404});}};
