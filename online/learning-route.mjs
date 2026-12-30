export const learningObject='learning:v1';
const error=(message,status)=>Response.json({error:message},{status,headers:{'Cache-Control':'no-store'}});
async function authorized(req,key){
  if(!key?.trim())return false;
  const hash=async text=>new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)));
  const [a,b]=await Promise.all([hash(req.headers.get('authorization')||''),hash('Bearer '+key)]);
  return a.reduce((diff,v,i)=>diff|(v^b[i]),0)===0;
}
// Only this adapter can select an internal route. No cookies, bearer tokens, IPs or
// arbitrary URLs are forwarded to the learning store. PvP has no public write route.
export async function learningRoute(request,env,dispatch,archive){
  const origin=request.headers.get('origin');
  if(origin&&origin!==new URL(request.url).origin)return error('請從遊戲網站操作',403);
  const send=(path,data)=>dispatch(new Request('https://learning.internal/'+path,{
    method:'POST',body:JSON.stringify(data)}));
  try{
    if(request.method==='GET')return await send('policy',{});
    if(request.method!=='POST')return error('不支援此操作',405);
    if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||''))return error('請使用 JSON',415);
    const max=192*1024;
    if(!request.body||Number(request.headers.get('content-length'))>max)return error('戰況資料過大',413);
    const reader=request.body.getReader(),buf=new Uint8Array(max);
    let n=0;
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      if(n+value.length>max){reader.cancel().catch(()=>{});return error('戰況資料過大',413)}
      buf.set(value,n);n+=value.length;
    }
    let body;
    try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,n)))}catch{return error('資料格式錯誤',400)}
    const action=body?.action;
    if(action==='share'){
      if(!origin||body.consent!==true||Object.keys(body).length!==3)return error('尚未同意分享',403);
      return await send('solo',body.report);
    }
    if(['trial','selectedTrial','submit','heartbeat','runnerFinish'].includes(action)){
      if(!await authorized(request,env.LEARNING_RUNNER_KEY))return error('驗證程序未授權',401);
      return await send(action,body);
    }
    const historical=action==='manualHistory'||action==='importHistory';
    if(!historical&&!['dashboard','watch','setCores','filmList','filmImport','filmReview','lineBatch','researchBatch','researchHistory','selectTrial','cancelSelection','prioritize','pause','resume','rollback','disable'].includes(action))return error('無效的操作',400);
    if(!origin||!await authorized(request,env.FEEDBACK_ADMIN_KEY))return error('管理員驗證失敗',401);
    if(historical){
      if(!archive)return error('此服務尚未接上回報後台',503);
      if(Object.keys(body).some(k=>!['action','before'].includes(k))||
          (body.before!=null&&(!Number.isSafeInteger(body.before)||body.before<1)))return error('分頁位置或欄位無效',400);
      return await archive(new Request('https://feedback.internal/api/feedback',{
        method:'PATCH',body:JSON.stringify({action,before:body.before})}));
    }
    if(action==='watch')return await send(action,{stamp:body.stamp});
    if(action==='dashboard')return await send(action,{before:body.before,manualHistory:!!archive});
    return await send(action,body);
  }catch{return error('學習服務暫時無法使用',503)}
}
