export async function onRequestPost({request,env,params}){
  if(!/^[A-Z2-9]{8}$/.test(params.code))return new Response('房間代碼格式錯誤',{status:400});
  if(!env.ROOMS)return Response.json({error:'線上房間服務尚未設定'},{status:503});
  const roomRequest=new Request(request);
  roomRequest.headers.delete('cookie');
  return env.ROOMS.get(env.ROOMS.idFromName(params.code)).fetch(roomRequest);
}
