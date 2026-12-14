// This name cannot be supplied to the eight-character room route.
export const feedbackObject='feedback:v1';
export const feedbackLimit=16*1024;
const categories=['單卡效果','遊戲規則','AI 對戰','線上對戰','牌組構成','介面與音效','其他'];
const kinds=['問題回報','改善建議'];
const statuses=['new','doing','fixed'];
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
    if(request.method==='GET'||request.method==='PATCH'){
      if(!key?.trim())return fail('尚未設定管理者讀取金鑰。',503);
      if(!await keyMatches(request.headers.get('authorization'),key))return fail('管理者驗證失敗。',401);
    }
    if(request.method==='GET'){
      const cursor=url.searchParams.get('cursor');
      if(cursor!==null){
        if(!/^[1-9]\d{0,15}$/.test(cursor)||!Number.isSafeInteger(Number(cursor)))return fail('無效的分頁位置。',400);
        target.searchParams.set('cursor',cursor);
      }
      for(const [name,allowed] of [['kind',kinds],['category',categories],['status',statuses]]){
        const value=url.searchParams.get(name);
        if(!value)continue;
        if(!allowed.includes(value))return fail('無效的篩選條件。',400);
        target.searchParams.set(name,value);
      }
      const q=url.searchParams.get('q')?.trim();
      if(q?.length>160||q?.includes('\0'))return fail('請輸入有效的搜尋文字，最多 160 字。',400);
      if(q)target.searchParams.set('q',q);
      return await dispatch(new Request(target));
    }
    if(request.method!=='POST'&&request.method!=='PATCH')return fail('不支援此操作。',405);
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
    if(!body||typeof body.id!=='string'||!uuid.test(body.id))return fail('無效的回報編號。',400);
    if(request.method==='PATCH'){
      const {id,status,revision}=body;
      if(Object.keys(body).length!==3||!statuses.includes(status)||!Number.isSafeInteger(revision)||
         revision<0||revision>=Number.MAX_SAFE_INTEGER)return fail('請確認處理狀態與回報版本。',400);
      return await dispatch(new Request(target,{method:'PATCH',headers:{'content-type':'application/json'},
        body:JSON.stringify({id:id.toLowerCase(),status,revision})}));
    }
    if(!kinds.includes(body.kind)||!categories.includes(body.category))return fail('請確認回報類型和分類。',400);
    const {kind,category,card='',description,expected=''}=body;
    if(typeof description!=='string'||!description.trim()||description.length>1500)return fail('請填寫 1 至 1500 字的說明。',400);
    if(typeof card!=='string'||card.length>120||category==='單卡效果'&&!card.trim())return fail('請確認卡名，最多 120 字。',400);
    if(typeof expected!=='string'||expected.length>600)return fail('預期結果最多 600 字。',400);
    const report={id:body.id.toLowerCase(),kind,category,card:card.trim(),description:description.trim(),expected:expected.trim()};
    return await dispatch(new Request(target,{method:'POST',body:JSON.stringify(report),
      headers:{'content-type':'application/json','x-feedback-source':request.headers.get('cf-connecting-ip')||'unknown'}}));
  }catch{return fail('回報服務暫時無法使用，請稍後再試。',503);}
}

// Keep submission JSON immutable for retries, including reports received before
// status tracking was introduced. A missing status row means unread/new.
const source=`FROM feedback f LEFT JOIN feedback_status s ON s.id=f.id`;
const currentStatus="COALESCE(s.status,'new')";
function listFeedback(query,params){
  const conditions=[],values=[];
  for(const field of ['kind','category']){
    if(params.has(field)){
      conditions.push(`json_extract(f.report,'$.${field}')=?`);
      values.push(params.get(field));
    }
  }
  if(params.has('q')){
    const fields=['f.id',"json_extract(f.report,'$.card')","json_extract(f.report,'$.description')","json_extract(f.report,'$.expected')"];
    conditions.push('('+fields.map(field=>`instr(lower(${field}),lower(?))>0`).join(' OR ')+')');
    for(const field of fields)values.push(params.get('q'));
  }
  const counts={all:0,new:0,doing:0,fixed:0};
  const where=()=>conditions.length?'WHERE '+conditions.join(' AND '):'';
  // The totals for the tabs cover the entire search, not just the active page.
  for(const row of query(`SELECT ${currentStatus} AS status, count(*) AS total ${source} ${where()} GROUP BY 1`,...values)){
    counts[row.status]=row.total;
    counts.all+=row.total;
  }
  if(params.has('status')){
    conditions.push(currentStatus+'=?');
    values.push(params.get('status'));
  }
  if(params.has('cursor')){
    conditions.push('f.seq<?');
    values.push(Number(params.get('cursor')));
  }
  const rows=query(`SELECT f.seq, f.created, f.report, ${currentStatus} AS status,
    s.updated, COALESCE(s.revision,0) AS revision ${source} ${where()} ORDER BY f.seq DESC LIMIT 51`,...values);
  const cursor=rows.length>50?String(rows[49].seq):null;
  const reports=rows.slice(0,50).map(row=>({...JSON.parse(row.report),createdAt:row.created,
    status:row.status,updatedAt:row.updated,revision:row.revision}));
  return reply({reports,cursor,counts});
}

function updateStatus(query,{id,status,revision}){
  // Check the revision and write in one statement, even for the first edit.
  const updatedAt=new Date().toISOString();
  const [row]=query(`INSERT INTO feedback_status (id,status,updated,revision)
    SELECT f.id, ?, ?, ? ${source} WHERE f.id=? AND COALESCE(s.revision,0)=?
    ON CONFLICT(id) DO UPDATE SET status=excluded.status,updated=excluded.updated,revision=excluded.revision
    RETURNING id,status,updated AS updatedAt,revision`,status,updatedAt,revision+1,id,revision);
  if(row)return reply(row);
  if(!query('SELECT id FROM feedback WHERE id=?',id).length)return fail('找不到這筆回報。',404);
  return fail('這筆回報已更新，請重新整理後再試。',409);
}

// Both SQLite implementations perform the lookup and insert synchronously.
// The per-source throttle is transient. No network identifiers enter the database.
export function createFeedbackInbox(query){
  query('CREATE TABLE IF NOT EXISTS feedback (seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, created TEXT NOT NULL, report TEXT NOT NULL)');
  query(`CREATE TABLE IF NOT EXISTS feedback_status (id TEXT PRIMARY KEY REFERENCES feedback(id),
    status TEXT NOT NULL CHECK(status IN ('new','doing','fixed')), updated TEXT NOT NULL, revision INTEGER NOT NULL)`);
  const limits=new Map();
  return async request=>{
    if(request.method==='GET')return listFeedback(query,new URL(request.url).searchParams);
    if(request.method==='PATCH')return updateStatus(query,await request.json());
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
