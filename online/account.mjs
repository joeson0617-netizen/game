import catalog from './account-catalog.cjs';

// This reserved name cannot be a public room code (8 upper-case letters/digits).
export const accountObject='xtcg-player-accounts-v1';
const address='https://account.internal/api/account';
const cookieName='__Host-xtcg-account';
const maxSave=100*1024, maxRequest=maxSave+2048;
// One review per request. Text in an existing v118 review can use three UTF-8 bytes per character.
const maxReview=220*1024, maxHistoryRequest=maxReview+2048, historyLimit=20;
const lifetime=30*24*60*60;
const encoder=new TextEncoder();
const send=(data,status=200,headers={})=>Response.json(data,{status,headers:{
  'cache-control':'private, no-store','x-content-type-options':'nosniff',...headers
}});
const fail=(error,status=400)=>send({error},status);
const unavailable=()=>fail('帳號服務暫時無法使用，請稍後再試。',503);
const expired=()=>fail('登入已失效，請重新登入。',401);
const cookie=(token,seconds)=>cookieName+'='+token+'; Path=/; Max-Age='+seconds+'; Secure; HttpOnly; SameSite=Strict';
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const random=n=>hex(crypto.getRandomValues(new Uint8Array(n)));
const digest=async value=>hex(await crypto.subtle.digest('SHA-256',encoder.encode(value)));
const tokenOK=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const isObject=o=>o!==null&&typeof o==='object'&&!Array.isArray(o);
const hasFields=(data,required,optional=[])=>isObject(data)&&required.every(k=>Object.hasOwn(data,k))&&
  Object.keys(data).every(k=>required.includes(k)||optional.includes(k));
const identifier=s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{1,96}$/.test(s)&&
  !Object.hasOwn(Object.prototype,s)&&s!=='prototype';
const isCard=name=>Object.hasOwn(catalog.cards,name)||Object.hasOwn(catalog.aliases,name);
const stages=new Set([...Array.from({length:20},(_,i)=>'official_seed_'+(i+1)),'trial_island','trial_goat']);
function validArt(data){
  // Presets can explicitly select the first print, which is not in alternateArt.
  return isObject(data)&&Object.entries(data).every(([name,id])=>isCard(name)&&typeof id==='string'&&/^\d{1,12}$/.test(id));
}
// Inlined into the browser build as well. Keep this function self-contained.
export function deckNameProblem(name){
  if(typeof name!=='string'||!name.trim())return '牌組名稱不能留白。';
  if(name.length>160)return '牌組名稱最多 160 個字元，部分表情符號會算 2 個。';
  if(/[<>\x00-\x1f\x7f]/.test(name))return '牌組名稱不能包含 <、>、換行或控制字元。';
  return '';
}
function validDeck(deck){
  // Players can save unfinished decks. Match-specific legality is checked when starting a duel.
  if(!hasFields(deck,['name','race','cards'],['artChoices'])||deckNameProblem(deck.name)||!catalog.races.includes(deck.race)||
      !isObject(deck.cards)||('artChoices' in deck&&!validArt(deck.artChoices)))return false;
  return Object.entries(deck.cards).every(([name,n])=>isCard(name)&&Number.isSafeInteger(n)&&n>0&&n<=99);
}
function validNickname(value){
  // Only an explicit empty string clears a nickname. Keep emoji sequences intact.
  return value===''||typeof value==='string'&&value.trim().length<=24&&
    !/[\p{Cc}\p{Bidi_Control}\p{Cs}\u2028\u2029]/u.test(value)&&
    /[^\p{White_Space}\p{Default_Ignorable_Code_Point}]/u.test(value);
}
function validSave(save){
  if(!hasFields(save,['decks','adventure','traveler'],['nickname']))return false;
  const {decks,adventure,traveler}=save;
  if(!hasFields(decks,['cur','list'],['guildPresetExtrasInstalled'])||!isObject(decks.list)||
     !identifier(decks.cur)||!Object.hasOwn(decks.list,decks.cur)||
     ('guildPresetExtrasInstalled' in decks&&typeof decks.guildPresetExtrasInstalled!=='boolean')||
     !Object.entries(decks.list).every(([id,deck])=>identifier(id)&&validDeck(deck)))return false;
  return hasFields(adventure,['deck','cleared','art'])&&(adventure.deck===''||stages.has(adventure.deck))&&
    Array.isArray(adventure.cleared)&&adventure.cleared.length<=stages.size&&
    adventure.cleared.every(id=>stages.has(id))&&new Set(adventure.cleared).size===adventure.cleared.length&&
    validArt(adventure.art)&&(traveler===''||catalog.travelerArtIds.includes(traveler));
}

const matchId=id=>typeof id==='string'&&/^[a-f0-9]{32}$/.test(id);
const publicText=(s,max)=>typeof s==='string'&&s.length>0&&s.length<=max&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\p{Bidi_Control}]/u.test(s);
function validReview(game){
  // Only what the match book can display. Do not accept full game saves, private
  // choices, custom deck names, player identities, room sessions or learning reports.
  const fields=['id','mode','at','won','reason','first','races','partial','rows'];
  if(game?.mode==='adventure'){fields.push('stage');if(Object.hasOwn(game,'level'))fields.push('level');}
  else if(game?.mode==='solo')fields.push('level');
  else if(game?.mode!=='online')return false;
  if(!hasFields(game,fields)||!matchId(game.id)||
     !Number.isSafeInteger(game.at)||game.at<1||game.at>8640000000000000||
     !publicText(game.reason,100)||typeof game.first!=='boolean'||
     typeof game.won!=='boolean'||typeof game.partial!=='boolean'||
     (fields.includes('level')&&!['easy','normal','hard'].includes(game.level))||
     (game.mode==='adventure'&&!stages.has(game.stage))||
     !Array.isArray(game.races)||game.races.length!==2||!game.races.every(r=>catalog.races.includes(r))||
     !Array.isArray(game.rows)||!game.rows.length||game.rows.length>80)return false;
  let lastTurn=0;
  for(const row of game.rows){
    if(!hasFields(row,['turn','score','events'])||!Number.isSafeInteger(row.turn)||row.turn<=lastTurn||
       (row.score!==null&&(!Array.isArray(row.score)||row.score.length!==2||!row.score.every(Number.isSafeInteger)))||
       !Array.isArray(row.events)||row.events.length>180||
       !row.events.every(e=>Array.isArray(e)&&e.length===2&&(e[0]===1||e[0]===2)&&publicText(e[1],260)))return false;
    lastTurn=row.turn;
  }
  // Reconnects can leave earlier turns incomplete. The result itself must have scores.
  return game.rows.at(-1).score!==null;
}

async function parse(request){
  if(!request.body)return fail('缺少帳號資料。');
  const sizeError=()=>fail('資料過大。存檔上限 100 KiB，單場戰績上限 220 KiB。',413);
  if(Number(request.headers.get('content-length'))>maxHistoryRequest)return sizeError();
  const reader=request.body.getReader(),bytes=new Uint8Array(maxHistoryRequest);
  let length=0;
  for(;;){
    const {done,value}=await reader.read();
    if(done)break;
    if(length+value.length>maxHistoryRequest){
      reader.cancel().catch(()=>{});
      return sizeError();
    }
    bytes.set(value,length);length+=value.length;
  }
  try{
    const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,length)));
    return length>maxRequest&&data?.action!=='history'?sizeError():data;
  }catch{return length>maxRequest?sizeError():fail('帳號資料格式錯誤。')}
}

// Pages only forwards whitelisted values. Room tokens, actual IPs and other cookies never reach this object.
export async function accountRoute(request,dispatch){
  try{
    const url=new URL(request.url);
    if(request.method!=='POST')return fail('不支援此操作。',405);
    if(request.headers.get('origin')!==url.origin||
       (url.protocol!=='https:'&&!['localhost','127.0.0.1','[::1]'].includes(url.hostname)))
      return fail('請從遊戲網站操作。',403);
    if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))return fail('請使用 JSON 格式。',415);
    const data=await parse(request);
    if(data instanceof Response)return data;
    const fields={register:['username','proof','save'],login:['username','proof'],load:[],
      save:['username','revision','save'],logout:['username'],history:['username'],puzzles:['username','cleared']};
    const action=data?.action;
    const optional=action==='load'?['username']:action==='history'?['revision','add','remove']:[];
    if(typeof action!=='string'||!Object.hasOwn(fields,action)||
       !hasFields(data,['action',...fields[action]],optional))return fail('帳號操作或欄位無效。');
    if('username' in data&&(typeof data.username!=='string'||!/^[a-z0-9_-]{3,24}$/.test(data.username)))
      return fail('帳號請輸入 3 至 24 位小寫英文字母或數字，也可使用底線（_）和短橫線（-）。');
    if(action==='save'&&(!Number.isSafeInteger(data.revision)||data.revision<1))return fail('請確認存檔版本。');
    if(action==='puzzles'&&(!Array.isArray(data.cleared)||data.cleared.length>30||
       !data.cleared.every(i=>Number.isInteger(i)&&i>=0&&i<30)))return fail('殘局通關資料有誤。');
    if(action==='history'){
      if('revision' in data&&(!Number.isSafeInteger(data.revision)||data.revision<0))return fail('請確認戰績版本。');
      if('add' in data){
        if('remove' in data||!validReview(data.add))return fail('戰績格式不符。');
        if(encoder.encode(JSON.stringify(data.add)).length>maxReview)return fail('單場戰績超過 220 KiB。',413);
      }
      if('remove' in data&&(!Array.isArray(data.remove)||!data.remove.length||data.remove.length>historyLimit||
         !data.remove.every(matchId)||new Set(data.remove).size!==data.remove.length))return fail('請確認要刪除的戰績。');
    }
    if('save' in data){
      if(!validSave(data.save)){
        const list=data.save?.decks?.list;
        if(isObject(list)){
          for(const [index,deck] of Object.values(list).entries()){
            const problem=deckNameProblem(deck?.name);
            if(problem)return fail('第 '+(index+1)+' 副牌組無法同步。'+problem+'請在玩家帳號修正名稱。');
          }
        }
        return fail('存檔格式不符，請檢查牌組、卡牌與冒險資料。');
      }
      if(Object.hasOwn(data.save,'nickname')){
        if(!validNickname(data.save.nickname))return fail('暱稱請輸入最多 24 個字元的單行文字，或留空清除。');
        data.save.nickname=data.save.nickname.trim();
      }
      data.save=JSON.stringify(data.save);
      if(encoder.encode(data.save).length>maxSave)return fail('存檔超過 100 KiB。',413);
    }
    const credentials=(request.headers.get('cookie')||'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(cookieName+'='));
    const token=credentials.length===1&&credentials[0].slice(cookieName.length+1);
    if(tokenOK(token))data.session=await digest(token);
    if(action==='register'||action==='login'){
      if(!tokenOK(data.proof))return fail('登入資料格式不符。');
      data.client=await digest('rate:'+Math.floor(Date.now()/86400000)+':'+(request.headers.get('cf-connecting-ip')||'local'));
    }else if(!data.session)return expired();
    return await dispatch(new Request(address,{method:'POST',body:JSON.stringify(data)}));
  }catch{return unavailable()}
}

// Client already stretches the password. The independently salted server verifier is never a login credential.
async function verifyKey(proof,salt){
  const key=await crypto.subtle.importKey('raw',encoder.encode(proof),'PBKDF2',false,['deriveBits']);
  return hex(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',iterations:100000,salt:encoder.encode(salt)},key,256));
}
function matches(a,b){
  const x=encoder.encode(a),y=encoder.encode(b);
  if(x.length!==y.length)return false;
  if(crypto.subtle.timingSafeEqual)return crypto.subtle.timingSafeEqual(x,y);
  let diff=0;
  for(let i=0;i<x.length;i++)diff|=x[i]^y[i];
  return diff===0;
}
const view=row=>({username:row.username,revision:row.revision,updatedAt:row.updated,save:JSON.parse(row.payload)});
export function createAccountInbox(sql,transaction){
  sql('CREATE TABLE IF NOT EXISTS players(username TEXT PRIMARY KEY, salt TEXT NOT NULL, verifier TEXT NOT NULL, payload TEXT NOT NULL, revision INTEGER NOT NULL, updated INTEGER NOT NULL)');
  // Separate revisions let an old client update decks without clobbering reviews,
  // and two offline clients append different matches without a save conflict.
  // Puzzle IDs are append-only. Older builds saving decks or history cannot erase clears.
  sql('CREATE TABLE IF NOT EXISTS puzzle_progress(username TEXT PRIMARY KEY, cleared TEXT NOT NULL)');
  sql('CREATE TABLE IF NOT EXISTS book_versions(username TEXT PRIMARY KEY, revision INTEGER NOT NULL)');
  sql('CREATE TABLE IF NOT EXISTS book_matches(username TEXT NOT NULL, id TEXT NOT NULL, played INTEGER, payload TEXT, PRIMARY KEY(username,id))');
  sql('CREATE INDEX IF NOT EXISTS book_recent ON book_matches(username,played DESC,id DESC) WHERE payload IS NOT NULL');
  sql('CREATE TABLE IF NOT EXISTS sessions(digest TEXT PRIMARY KEY, username TEXT NOT NULL, expires INTEGER NOT NULL)');
  sql('CREATE INDEX IF NOT EXISTS sessions_expire ON sessions(expires)');
  sql('CREATE INDEX IF NOT EXISTS sessions_player ON sessions(username,expires)');
  sql('CREATE TABLE IF NOT EXISTS limits(bucket TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires INTEGER NOT NULL)');
  sql('CREATE INDEX IF NOT EXISTS limits_expire ON limits(expires)');
  const current=name=>sql('SELECT username,payload,revision,updated FROM players WHERE username=?',name)[0];
  function attempt(bucket,max,until){
    const count=sql('SELECT attempts FROM limits WHERE bucket=?',bucket)[0]?.attempts||0;
    if(count>=max)return false;
    sql('INSERT INTO limits(bucket,attempts,expires) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1',bucket,until);
    return true;
  }
  async function authenticate({action,username,client,proof,session,save}){
    const register=action==='register',now=Date.now();
    // Charge before expensive hashing. Per-account limits also apply if the client IP changes.
    const allowed=transaction(()=>{
      sql('DELETE FROM limits WHERE expires<=?',now);
      sql('DELETE FROM sessions WHERE expires<=?',now);
      return attempt(action+':'+client,register?12:40,now+600000)&&
        (register||attempt('login-name:'+username,10,now+300000));
    });
    if(!allowed)return fail('嘗試次數過多，請稍後再試。',429);
    const account=sql('SELECT salt,verifier FROM players WHERE username=?',username)[0];
    if(register&&account)return fail('這個帳號已有人使用。',409);
    const salt=account?.salt||random(16);
    const verifier=await verifyKey(proof,salt);
    if(!register&&(!account||!matches(verifier,account.verifier)))return fail('帳號或密碼不正確。',401);
    const token=random(32),hash=await digest(token);
    return transaction(()=>{
      const time=Date.now();
      if(register){
        // A concurrent registration may have completed while deriving the key.
        if(sql('SELECT 1 FROM players WHERE username=?',username).length)return fail('這個帳號已有人使用。',409);
        sql('INSERT INTO players(username,salt,verifier,payload,revision,updated) VALUES(?,?,?,?,1,?)',username,salt,verifier,save,time);
      }
      if(session)sql('DELETE FROM sessions WHERE digest=?',session);
      sql('DELETE FROM limits WHERE bucket=?','login-name:'+username);
      sql('INSERT INTO sessions(digest,username,expires) VALUES(?,?,?)',hash,username,time+lifetime*1000);
      sql('DELETE FROM sessions WHERE username=? AND digest NOT IN (SELECT digest FROM sessions WHERE username=? ORDER BY expires DESC,rowid DESC LIMIT 16)',username,username);
      return send({ok:true,...view(current(username))},200,{'set-cookie':cookie(token,lifetime)});
    });
  }
  function history(username,{revision:known,add,remove}){
    let revision=sql('SELECT revision FROM book_versions WHERE username=?',username)[0]?.revision??0;
    if(!add&&!remove&&known===revision)return send({ok:true,username,revision});
    const recent='FROM book_matches WHERE username=? AND payload IS NOT NULL ORDER BY played DESC,id DESC';
    // Removed and evicted IDs remain as tombstones. A delayed retry from another
    // device cannot resurrect a deleted match. Keep no score, date or actions.
    function discard(ids){
      const params=ids.map(()=>'?').join(',');
      return sql('UPDATE book_matches SET played=NULL,payload=NULL WHERE username=? AND payload IS NOT NULL AND id IN ('+params+') RETURNING id',
        username,...ids).length>0;
    }
    let changed=false;
    if(add&&!sql('SELECT 1 FROM book_matches WHERE username=? AND id=?',username,add.id).length){
      sql('INSERT INTO book_matches(username,id,played,payload) VALUES(?,?,?,?)',username,add.id,add.at,JSON.stringify(add));
      const older=sql('SELECT id '+recent+' LIMIT 1 OFFSET ?',username,historyLimit);
      if(older.length)discard([older[0].id]);
      changed=older[0]?.id!==add.id;
    }else if(remove)changed=discard(remove);
    if(changed){
      revision++;
      sql('INSERT INTO book_versions(username,revision) VALUES(?,?) ON CONFLICT(username) DO UPDATE SET revision=excluded.revision',
        username,revision);
    }
    const history=sql('SELECT payload '+recent+' LIMIT ?',username,historyLimit).map(row=>JSON.parse(row.payload));
    return send({ok:true,username,revision,history});
  }
  function access(data){
    let {session,username,action,save,revision}=data;
    return transaction(()=>{
      const now=Date.now();
      const owner=sql('SELECT username FROM sessions WHERE digest=? AND expires>?',session,now)[0]?.username;
      if(!owner||(username!==undefined&&username!==owner))return expired();
      if(action==='puzzles'){
        const old=sql('SELECT cleared FROM puzzle_progress WHERE username=?',owner)[0]?.cleared;
        const cleared=[...new Set([...JSON.parse(old||'[]'),...data.cleared])].sort((a,b)=>a-b);
        const value=JSON.stringify(cleared);
        if(cleared.length&&value!==old)sql('INSERT INTO puzzle_progress(username,cleared) VALUES(?,?) ON CONFLICT(username) DO UPDATE SET cleared=excluded.cleared',owner,value);
        return send({ok:true,username:owner,cleared});
      }
      if(action==='history')return history(owner,data);
      if(action==='logout'){
        sql('DELETE FROM sessions WHERE digest=?',session);
        return send({ok:true},200,{'set-cookie':cookie('',0)});
      }
      const row=current(owner);
      if(action==='save'){
        if(row.revision!==revision)return send({error:'其他裝置已更新存檔。',...view(row)},409);
        // Older builds can drop newer fields while merging guest decks.
        const next=JSON.parse(save);
        if(!Object.hasOwn(next,'nickname')){
          const previous=JSON.parse(row.payload);
          if(Object.hasOwn(previous,'nickname')){
            next.nickname=previous.nickname;
            save=JSON.stringify(next);
            if(encoder.encode(save).length>maxSave)return fail('存檔超過 100 KiB。',413);
          }
        }
        row.revision++;
        row.updated=now;
        row.payload=save;
        sql('UPDATE players SET payload=?,revision=?,updated=? WHERE username=?',save,row.revision,now,owner);
      }
      return send({ok:true,...view(row)});
    });
  }
  return async request=>{
    if(request.url!==address||request.method!=='POST')return fail('找不到頁面。',404);
    try{
      const data=await request.json();
      if(data.action==='register'||data.action==='login')return await authenticate(data);
      return access(data);
    }catch{return unavailable()}
  };
}
