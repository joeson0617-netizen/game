import { changeRoom,viewRoom } from './room.mjs';

export function applyRoomRequest(room,token,body){
  const action=body.action;
  if(action==='create'){
    if(room&&room.players[0]?.token!==token)throw new Error('房間代碼已使用');
    room??={phase:'lobby',players:[]};
  }
  if(!room)throw new Error('找不到房間');
  const refreshed=changeRoom(room,action==='create'?'join':action,token,body);
  return {room,changed:action!=='state'||refreshed,view:viewRoom(room,token)};
}

export class GameRoom{
  constructor(ctx){this.storage=ctx.storage;}
  async fetch(request){
    const reply=(data,status=200)=>Response.json(data,{status,headers:{'cache-control':'private, no-store'}});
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
