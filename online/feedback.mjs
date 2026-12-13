// This name cannot be supplied to the eight-character room route.
export const feedbackObject='feedback:v1';
export const feedbackLimit=16*1024;
const categories=['單卡效果','遊戲規則','AI 對戰','線上對戰','牌組構成','介面與音效','其他'];
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const reply=(data,status=200)=>Response.json(data,{status,headers:{'cache-control':'private, no-store'}});
const fail=(error,status)=>reply({error},status);
const tooLarge=()=>fail('回報資料過大，請縮短內容。',413);

async function keyMatches(header,key){
  if(!header?.startsWith('Bearer '))return false;
  const digest=value=>crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  const [a,b]=await Promise.all([digest(header.slice(7)),digest(key)]);
  const x=new Uint8Array(a),y=new Uint8Array(b);
  let diff=0;
  for(let i=0;i<x.length;i++)diff|=x[i]^y[i];
  return diff===0;
}

// Only the Pages function and the local HTTP adapter accept public requests.
// Never forward the administrator secret, cookies or a user's room credentials.
export async function feedbackRoute(request,key,dispatch){
  try{
    const url=new URL(request.url),origin=request.headers.get('origin');
    if(origin&&origin!==url.origin)return fail('請從遊戲網站操作。',403);
    const target=new URL('https://feedback.internal/api/feedback');
    if(request.method==='GET'){
      if(!key?.trim())return fail('尚未設定管理者讀取金鑰。',503);
      if(!await keyMatches(request.headers.get('authorization'),key))return fail('管理者驗證失敗。',401);
      const cursor=url.searchParams.get('cursor');
      if(cursor!==null){
        if(!/^[1-9]\d{0,15}$/.test(cursor)||!Number.isSafeInteger(Number(cursor)))return fail('無效的分頁位置。',400);
        target.searchParams.set('cursor',cursor);
      }
      return await dispatch(new Request(target));
    }
    if(request.method!=='POST')return fail('不支援此操作。',405);
    if(!origin)return fail('請從遊戲網站送出。',403);
    if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))return fail('請使用 JSON 格式送出。',415);
    if(Number(request.headers.get('content-length'))>feedbackLimit)return tooLarge();
    if(!request.body)return fail('缺少回報資料。',400);
    const reader=request.body.getReader(),bytes=new Uint8Array(feedbackLimit);
    let length=0;
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      if(length+value.length>feedbackLimit){reader.cancel().catch(()=>{});return tooLarge();}
      bytes.set(value,length);length+=value.length;
    }
    let body;
    try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,length)));}
    catch{return fail('無法讀取回報資料。',400);}
    if(!body||typeof body.id!=='string'||!uuid.test(body.id)||
       !['問題回報','改善建議'].includes(body.kind)||!categories.includes(body.category))return fail('請確認回報類型和分類。',400);
    const {kind,category,card='',description,expected=''}=body;
    if(typeof description!=='string'||!description.trim()||description.length>1500)return fail('請填寫 1 至 1500 字的說明。',400);
    if(typeof card!=='string'||card.length>120||category==='單卡效果'&&!card.trim())return fail('請確認卡名，最多 120 字。',400);
    if(typeof expected!=='string'||expected.length>600)return fail('預期結果最多 600 字。',400);
    const report={id:body.id.toLowerCase(),kind,category,card:card.trim(),description:description.trim(),expected:expected.trim()};
    return await dispatch(new Request(target,{method:'POST',body:JSON.stringify(report),
      headers:{'content-type':'application/json','x-feedback-source':request.headers.get('cf-connecting-ip')||'unknown'}}));
  }catch{return fail('回報服務暫時無法使用，請稍後再試。',503);}
}

// Both SQLite implementations perform the lookup and insert synchronously.
// The per-source throttle is transient. No network identifiers enter the database.
export function createFeedbackInbox(query){
  query('CREATE TABLE IF NOT EXISTS feedback (seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, created TEXT NOT NULL, report TEXT NOT NULL)');
  const limits=new Map();
  return async request=>{
    if(request.method==='GET'){
      const before=Number(new URL(request.url).searchParams.get('cursor')||Number.MAX_SAFE_INTEGER);
      const rows=query('SELECT seq, created, report FROM feedback WHERE seq < ? ORDER BY seq DESC LIMIT 51',before);
      const cursor=rows.length>50?String(rows[49].seq):null;
      return reply({reports:rows.slice(0,50).map(row=>({...JSON.parse(row.report),createdAt:row.created})),cursor});
    }
    if(request.method!=='POST')return fail('不支援此操作。',405);
    const report=await request.text(),{id}=JSON.parse(report);
    const prior=query('SELECT report FROM feedback WHERE id=?',id)[0];
    if(prior)return prior.report===report?reply({id}):fail('這個回報編號已使用，請重新送出。',409);
    const now=Date.now(),source=request.headers.get('x-feedback-source');
    for(const [key,entry] of limits){if(entry.until>now)break;limits.delete(key);}
    const quota=limits.get(source)||{until:now+60000,count:0};
    if(quota.count>=8||limits.size>=4096&&!limits.has(source))return fail('回報過於頻繁，請稍候一分鐘再試。',429);
    query('INSERT INTO feedback (id,created,report) VALUES (?,?,?)',id,new Date(now).toISOString(),report);
    quota.count++;limits.set(source,quota);
    return reply({id},201);
  };
}
