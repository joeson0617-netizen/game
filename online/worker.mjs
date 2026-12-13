import { changeRoom,viewRoom } from './room.mjs';
import {createFeedbackInbox,feedbackObject} from './feedback.mjs';

export function applyRoomRequest(room,token,body){
  const action=body.action;
  if(action==='create'){
    if(room&&room.players[0]?.token!==token)throw new Error('房間代碼已使用');
    room??={phase:'lobby',players:[]};
  }
  if(!room)throw new Error('找不到房間');
  const changed=changeRoom(room,action==='create'?'join':action,token,body);
  return {room,changed:changed??(action!=='state'),view:viewRoom(room,token)};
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
