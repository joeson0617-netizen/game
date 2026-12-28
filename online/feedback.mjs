// This name cannot be supplied to the eight-character room route.
export const feedbackObject='feedback:v1';
// The HTTP adapter bounds the whole request before it knows the report type.
// Public board text has its own cap. Only AI battle attachments may exceed it.
export const feedbackLimit=512*1024;
const textLimit=16*1024;
const categories=['單卡效果','遊戲規則','AI 對戰','線上對戰','牌組構成','介面與音效','其他'];
const kinds=['問題回報','改善建議'];
const statuses=['new','doing','fixed'];
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const reply=(data,status=200)=>Response.json(data,{status,headers:{'cache-control':'private, no-store'}});
const fail=(error,status)=>reply({error},status);
const tooLarge=()=>fail('回報資料過大，請縮短內容。',413);

function exactFields(record,keys){
  return record!==null&&typeof record==='object'&&!Array.isArray(record)&&
    Object.keys(record).length===keys.length&&keys.every(key=>Object.hasOwn(record,key));
}
function line(text,max){
  return typeof text==='string'&&text.length<=max&&text.trim().length>0&&!/[\p{Cc}\p{Bidi_Control}]/u.test(text);
}
const seat=p=>p===1||p===2;
function deckZone(cards,main){
  if(!Array.isArray(cards)||cards.length>(main?20:512))return false;
  const names=new Set();
  let count=0;
  for(const card of cards){
    if(!exactFields(card,['name','count'])||!line(card.name,120)||names.has(card.name)||
       !Number.isSafeInteger(card.count)||card.count<1)return false;
    names.add(card.name);
    count+=card.count;
  }
  return main?count===20:count<=512;
}
function validBattle(battle){
  // A report contains the starting card counts and a timeline, never a
  // serialized DUEL or room object. Reject extra fields at every level.
  const styled=battle&&Object.hasOwn(battle,'aiLine');
  const personal=battle&&Object.hasOwn(battle,'aiPersona');
  const branch=personal&&Number.isInteger(battle.aiLine)&&battle.aiLine>=10&&battle.aiLine<100;
  if(personal&&(!styled||!branch&&![-1,0,1,2,3].includes(battle.aiLine)||!['assault','guard','balanced','control','combo','adaptive'].includes(battle.aiPersona)))return false;
  if(styled&&(battle.mode!=='單機'||!['普通','困難'].includes(battle.difficulty)||!branch&&![-1,0,1,2,3].includes(battle.aiLine)))return false;
  if(!exactFields(battle,['version','mode','difficulty',...(styled?['aiLine']:[]),...(personal?['aiPersona']:[]),'firstPlayer','winner','player','ai','turns'])||
      battle.version!==1||!['單機','冒險'].includes(battle.mode)||!['簡單','普通','困難'].includes(battle.difficulty)||
      !seat(battle.firstPlayer)||!seat(battle.winner))return false;
  for(const deck of [battle.player,battle.ai]){
    if(!exactFields(deck,['race','main','extra'])||!line(deck.race,80)||
        !deckZone(deck.main,true)||!deckZone(deck.extra,false))return false;
  }
  // The two active players share a turn number. A turn without any actions
  // still belongs in the report. Total size is bounded by the request limit.
  return Array.isArray(battle.turns)&&battle.turns.length>0&&battle.turns.every(t=>
    exactFields(t,['turn','active','actions'])&&Number.isSafeInteger(t.turn)&&t.turn>0&&seat(t.active)&&
    Array.isArray(t.actions)&&t.actions.every(a=>exactFields(a,['actor','phase','text'])&&
      seat(a.actor)&&line(a.phase,64)&&line(a.text,1024)));
}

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
    const limit=request.method==='POST'?feedbackLimit:textLimit;
    const declared=Number(request.headers.get('content-length'));
    if(declared>limit)return tooLarge();
    if(!request.body)return fail('缺少回報資料。',400);
    const reader=request.body.getReader();
    let bytes=new Uint8Array(textLimit),length=0;
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      if(length+value.length>limit){reader.cancel().catch(()=>{});return tooLarge();}
      if(length+value.length>bytes.length){
        const expanded=new Uint8Array(limit);
        expanded.set(bytes);bytes=expanded;
      }
      bytes.set(value,length);length+=value.length;
    }
    const large=length>textLimit||declared>textLimit;
    let body;
    try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,length)));}
    catch{return large?tooLarge():fail('無法讀取回報資料。',400);}
    const board=request.method==='POST'&&!body?.battle&&typeof body?.description==='string'&&
      /(?:^|\n)【公開盤面】\n/.test(body.description);
    if(large&&!body?.battle&&(!board||Math.max(length,declared)>32*1024))return tooLarge();
    if(!body||typeof body.id!=='string'||!uuid.test(body.id))return fail('無效的回報編號。',400);
    if(request.method==='PATCH'){
      const {id,status,revision}=body;
      if(body.action==='learn'&&exactFields(body,['id','action'])){
        return await dispatch(new Request(target,{method:'PATCH',headers:{'content-type':'application/json'},
          body:JSON.stringify({id:id.toLowerCase(),action:'learn'})}));
      }
      if(Object.keys(body).length!==3||!statuses.includes(status)||!Number.isSafeInteger(revision)||
         revision<0||revision>=Number.MAX_SAFE_INTEGER)return fail('請確認處理狀態與回報版本。',400);
      return await dispatch(new Request(target,{method:'PATCH',headers:{'content-type':'application/json'},
        body:JSON.stringify({id:id.toLowerCase(),status,revision})}));
    }
    if(!kinds.includes(body.kind)||!categories.includes(body.category))return fail('請確認回報類型和分類。',400);
    const {kind,category,card='',description,expected=''}=body;
    const maxDescription=board?8000:1500;
    if(typeof description!=='string'||!description.trim()||description.length>maxDescription)return fail('請填寫 1 至 '+maxDescription+' 字的說明。',400);
    if(typeof card!=='string'||card.length>120||category==='單卡效果'&&!card.trim())return fail('請確認卡名，最多 120 字。',400);
    if(typeof expected!=='string'||expected.length>600)return fail('預期結果最多 600 字。',400);
    const report={id:body.id.toLowerCase(),kind,category,card:card.trim(),description:description.trim(),expected:expected.trim()};
    if(Object.hasOwn(body,'learning')){
      const l=body.learning;
      if(!body.battle||!exactFields(l,['consent','report','review'])||l.consent!==true||
        typeof l.review!=='boolean'||!l.report)return fail('請附上完整戰況並確認本場的匿名分享授權。',400);
      if(new TextEncoder().encode(JSON.stringify({action:'share',consent:true,report:l.report})).length>192*1024)
        return fail('匿名戰況過大，請取消分享後單獨回報。',413);
      report.learning=l;
    }
    if(Object.hasOwn(body,'battle')){
      if(kind!=='改善建議'||category!=='AI 對戰'||!validBattle(body.battle)||
          Object.keys(body).some(k=>k!=='battle'&&!Object.hasOwn(report,k)))
        return fail('戰況格式有誤，請重新檢查雙方牌組和回合行動。',400);
      report.battle=body.battle;
    }
    return await dispatch(new Request(target,{method:'POST',body:JSON.stringify(report),
      headers:{'content-type':'application/json','x-feedback-source':request.headers.get('cf-connecting-ip')||'unknown'}}));
  }catch{return fail('回報服務暫時無法使用，請稍後再試。',503);}
}

// Keep submission JSON immutable for retries, including reports received before
// status tracking was introduced. A missing status row means unread/new.
const source=`FROM feedback f LEFT JOIN feedback_status s ON s.id=f.id`;
const currentStatus="COALESCE(s.status,'new')";
function listFeedback(query,params,build){
  const conditions=[],values=[];
  for(const field of ['kind','category']){
    if(params.has(field)){
      conditions.push(`json_extract(f.report,'$.${field}')=?`);
      values.push(params.get(field));
    }
  }
  if(params.has('q')){
    const fields=['f.id',"json_extract(f.report,'$.card')","json_extract(f.report,'$.description')","json_extract(f.report,'$.expected')"];
    const matches=fields.map(field=>`instr(lower(${field}),lower(?))>0`);
    matches.push(`EXISTS (SELECT 1 FROM json_tree(f.report,'$.battle') b
      WHERE b.key IN ('name','race','text','phase','mode','difficulty') AND instr(lower(b.value),lower(?))>0)`);
    conditions.push('('+matches.join(' OR ')+')');
    for(const match of matches)values.push(params.get('q'));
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
  // Bound the raw JSON before reading it into the Worker. Never split a
  // battle across responses, and keep the same 50-item pages for text reports.
  const candidates=query(`SELECT f.seq, length(CAST(f.report AS BLOB)) AS bytes
    ${source} ${where()} ORDER BY f.seq DESC LIMIT 51`,...values);
  const ids=[];
  let size=0;
  for(const row of candidates){
    if(ids.length===50||ids.length&&size+row.bytes>1024*1024)break;
    ids.push(row.seq);size+=row.bytes;
  }
  const cursor=ids.length<candidates.length?String(ids.at(-1)):null;
  const rows=ids.length?query(`SELECT f.created, f.report, ${currentStatus} AS status,
    (SELECT result FROM feedback_learning WHERE id=f.id) AS imported,
    s.updated, COALESCE(s.revision,0) AS revision ${source}
    WHERE f.seq IN (${ids.map(()=>'?').join(',')}) ORDER BY f.seq DESC`,...ids):[];
  const reports=rows.map(row=>{
    const {learning,...report}=JSON.parse(row.report);
    if(row.imported||learning?.consent===true)report.learningStatus=row.imported||'pending';
    return {...report,createdAt:row.created,status:row.status,updatedAt:row.updated,revision:row.revision};
  });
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
export function createFeedbackInbox(query,bridge){
  query('CREATE TABLE IF NOT EXISTS feedback (seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, created TEXT NOT NULL, report TEXT NOT NULL)');
  query(`CREATE TABLE IF NOT EXISTS feedback_status (id TEXT PRIMARY KEY REFERENCES feedback(id),
    status TEXT NOT NULL CHECK(status IN ('new','doing','fixed')), updated TEXT NOT NULL, revision INTEGER NOT NULL)`);
  // Keep the original authorized attachment immutable. A failed cross-object
  // delivery must not lose the letter, or require the player to send it again.
  query(`CREATE TABLE IF NOT EXISTS feedback_learning (id TEXT PRIMARY KEY REFERENCES feedback(id),
    result TEXT NOT NULL CHECK(result IN ('included','duplicate')))`);
  const imported=id=>query('SELECT result FROM feedback_learning WHERE id=?',id)[0]?.result;
  async function transfer(record,byAdmin){
    const {id,learning,battle}=record;
    if(!learning?.consent||!battle)return null;
    const prior=imported(id);
    if(prior)return prior;
    if(!bridge)return 'pending';
    if(learning.review&&!byAdmin)return 'pending';
    if(!bridge.validate(battle,learning.report,true))return null;
    try{
      const status=await bridge.deliver(learning.report);
      if(status==='included'||status==='duplicate')
        query('INSERT OR IGNORE INTO feedback_learning(id,result) VALUES (?,?)',id,status);
    }catch{ /* An authorized administrator can retry. The receiver deduplicates uncertain deliveries. */ }
    return imported(id)||'pending';
  }
  // These internal actions are only selected by the authenticated learning
  // route. Never take a replacement report, consent bit or timestamp from it.
  async function historyPage({action,before}){
    if(!bridge?.history)return fail('請更新房間服務',503);
    const rows=query(`SELECT f.seq,f.created,f.report FROM feedback f
      WHERE f.seq<? AND json_extract(f.report,'$.category')='AI 對戰'
      AND json_type(f.report,'$.battle')='object'
      AND json_type(f.report,'$.learning') IS NULL
      AND NOT EXISTS(SELECT 1 FROM feedback_learning i WHERE i.id=f.id)
      ORDER BY f.seq DESC LIMIT 9`,before??Number.MAX_SAFE_INTEGER);
    const next=rows.length>8?rows[7].seq:null;
    const reports=[];
    let eligible=0,included=0,duplicate=0,pending=0,skipped=0;
    for(const row of rows.slice(0,8)){
      const original=JSON.parse(row.report);
      const item=bridge.history(original,row.created);
      if(!item){skipped++;continue}
      if(item.eligible)eligible++;
      if(action==='manualHistory'){
        reports.push({...item.report,source:'review'});
        continue;
      }
      if(!item.eligible)continue;
      try{
        const result=await bridge.deliver(item.report,true);
        if(result==='included'||result==='duplicate'){
          query('INSERT OR IGNORE INTO feedback_learning(id,result) VALUES (?,?)',original.id,result);
          if(result==='included')included++;else duplicate++;
          continue;
        }
      }catch{ /* Leave it retryable. The learning object also checks the content hash. */ }
      pending++;
    }
    return reply({ok:true,next,reports,eligible,included,duplicate,pending,skipped});
  }
  const limits=new Map();
  return async request=>{
    if(request.method==='GET')return listFeedback(query,new URL(request.url).searchParams,bridge?.build);
    if(request.method==='PATCH'){
      const change=await request.json();
      if(change.action==='manualHistory'||change.action==='importHistory')return historyPage(change);
      if(change.action!=='learn')return updateStatus(query,change);
      const row=query('SELECT report FROM feedback WHERE id=?',change.id)[0];
      if(!row)return fail('找不到這筆回報。',404);
      const learningStatus=await transfer(JSON.parse(row.report),true);
      if(!learningStatus)return fail('這份回報沒有有效的匿名分享授權或完整戰況。',403);
      return reply({id:change.id,learningStatus});
    }
    if(request.method!=='POST')return fail('不支援此操作。',405);
    const report=await request.text(),record=JSON.parse(report),{id,battle,learning}=record;
    const receipt=battle?{id,battleVersion:battle.version}:{id};
    const prior=query('SELECT report FROM feedback WHERE id=?',id)[0];
    if(prior){
      if(prior.report!==report)return fail('這個回報編號已使用，請重新送出。',409);
      if(learning)receipt.learningStatus=imported(id)||'pending';
      return reply(receipt);
    }
    const now=Date.now(),source=request.headers.get('x-feedback-source');
    for(const [key,entry] of limits){if(entry.until>now)break;limits.delete(key);}
    const quota=limits.get(source)||{until:now+60000,count:0};
    if(quota.count>=8||limits.size>=4096&&!limits.has(source))return fail('回報過於頻繁，請稍候一分鐘再試。',429);
    if(learning&&(learning.consent!==true||!bridge?.validate(battle,learning.report)))
      return fail('匿名戰況版本或內容與本局不符。請更新遊戲，或取消匿名分享後單獨回報。',400);
    query('INSERT INTO feedback (id,created,report) VALUES (?,?,?)',id,new Date(now).toISOString(),report);
    quota.count++;limits.set(source,quota);
    if(learning)receipt.learningStatus=await transfer(record,false);
    return reply(receipt,201);
  };
}
