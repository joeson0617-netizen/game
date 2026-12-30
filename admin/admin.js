// Credentials and report text live only in this page. Never persist them in the game.
const $=id=>document.getElementById(id);
const statusLabels={new:'待處理',doing:'處理中',fixed:'已修復'};
const learningLabels={
  pending:'玩家已同意分享。只匯入匿名戰況，不含摘要與補充。',
  included:'已納入 AI 學習中心。',
  duplicate:'學習中心已有這場戰況，不會重複計算。',
  expired:'請更新房間 Worker 和回報後台，再重新整理以納入舊版戰況。'
};
const knownLearningStatus=value=>typeof value==='string'&&Object.hasOwn(learningLabels,value);
const filters=[...document.querySelectorAll('[data-filter]')];
const actions=[...document.querySelectorAll('#states button')];
const phone=matchMedia('(max-width:760px)');
const idleLimit=15*60*1000;
const clock=opts=>new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',hourCycle:'h23',...opts});
const hm={hour:'2-digit',minute:'2-digit'};
const short=clock({month:'2-digit',day:'2-digit',...hm});
const full=clock({year:'numeric',month:'2-digit',day:'2-digit',...hm});
const now=clock({...hm,second:'2-digit'});
const text=(id,value)=>{$(id).textContent=value||'';};
const timeoutMessage='已閒置 15 分鐘，請重新登入。';
let token='',idleTimer,expires=0,searchTimer,reading,saving,noticeTimer;
let status='all',selected='',cursor=null,rows=[],counts={};
const emptyCounts=()=>({all:0,new:0,doing:0,fixed:0});
function notify(message='',error=false){
  clearTimeout(noticeTimer);
  text('notice',message);
  $('notice').classList.toggle('error',error);
  $('notice').hidden=!message;
  if(message&&!error)noticeTimer=setTimeout(()=>notify(),4500);
}
function lock(message=''){
  closeStudy();
  token='';
  clearTimeout(idleTimer);
  clearTimeout(searchTimer);
  reading?.abort();
  saving?.abort();
  reading=saving=null;
  rows=[];selected='';cursor=null;counts=emptyCounts();
  resetFilters();
  notify();
  $('list').replaceChildren();
  renderBattle();
  for(const id of ['totals','lastSync','type','subject','card','date','description','expected','reference','updated','badge','empty'])text(id,'');
  $('date').removeAttribute('datetime');
  $('dashboard').classList.remove('reading');
  $('dashboard').hidden=$('tools').hidden=true;
  $('login').hidden=$('home').hidden=false;
  $('key').value='';
  $('loginError').hidden=!message;
  text('loginError',message);
  updateControls();
  $('key').disabled=$('signIn').disabled=false;
  text('signInLabel','登入後台');
}
function touch(){
  if(!token)return;
  if(Date.now()>=expires)return lock(timeoutMessage);
  expires=Date.now()+idleLimit;
  clearTimeout(idleTimer);
  idleTimer=setTimeout(()=>lock(timeoutMessage),idleLimit);
}
for(const event of ['pointerdown','keydown','wheel','touchmove'])document.addEventListener(event,touch,{passive:true});
document.addEventListener('visibilitychange',()=>{
  if(token&&Date.now()>=expires)lock(timeoutMessage);
});
window.addEventListener('pagehide',()=>lock());
window.addEventListener('pageshow',ev=>{if(ev.persisted)lock();});
$('signOut').onclick=()=>{lock();$('key').focus();};

// Some mobile browsers serialize Origin as "null" on non-GET requests
// with no-referrer. Allow only the site origin for these same-site API calls.
const adminTransport={
  mode:'same-origin',credentials:'omit',redirect:'error',cache:'no-store',
  referrer:location.origin+'/',referrerPolicy:'strict-origin'
};
async function request(params,controller,patch){
  const url=new URL('/api/feedback',location.origin);
  for(const [key,value] of Object.entries(params))if(value)url.searchParams.set(key,value);
  const headers={Authorization:'Bearer '+token};
  if(patch)headers['Content-Type']='application/json';
  const timer=setTimeout(()=>controller.abort('timeout'),20000);
  try{
    const response=await fetch(url,{method:patch?'PATCH':'GET',headers,
      body:patch?JSON.stringify(patch):undefined,signal:controller.signal,
      ...adminTransport});
    const result=await response.json().catch(()=>null);
    if(!response.ok){
      let message=result?.error||'回報服務暫時無法使用，請稍後重試。';
      if(response.status===401)message='管理金鑰不正確，請重新輸入。';
      if(response.status===503&&message.includes('金鑰'))message='尚未設定管理金鑰。請在 Pages 正式環境設定 FEEDBACK_ADMIN_KEY，並重新部署。';
      throw Object.assign(new Error(message),{status:response.status});
    }
    if(!result||(!patch&&(!Array.isArray(result.reports)||!result.counts))||
       (patch&&(result.id!==patch.id||(patch.action==='learn'
         ?!knownLearningStatus(result.learningStatus)
         :result.status!==patch.status||result.revision!==patch.revision+1)))){
      throw new Error('請確認網站與房間 Worker 已更新到支援後台的版本。');
    }
    return result;
  }catch(error){
    if(controller.signal.reason==='timeout')throw new Error('連線逾時，請重新整理確認最新狀態。');
    if(error instanceof TypeError)throw new Error('無法連線到回報服務，請確認網路後再試。');
    throw error;
  }finally{clearTimeout(timer);}
}

function resetFilters(){
  status='all';
  $('search').value=$('kind').value=$('category').value='';
}
function updateControls(){
  const updating=!!saving;
  const loading=!!reading||updating;
  $('inbox').setAttribute('aria-busy',String(loading));
  for(const button of filters){
    const value=button.dataset.filter;
    button.setAttribute('aria-pressed',String(value===status));
    button.querySelector('b').textContent=counts[value]??0;
    button.disabled=updating;
  }
  for(const id of ['kind','category','search','clearFilters'])$(id).disabled=updating;
  $('loadMore').disabled=loading;
  $('refresh').disabled=loading||importingHistory;
  $('learnBattle').disabled=loading;
  $('closeDetail').disabled=updating;
  $('learnTab').disabled=updating||importingHistory;
  $('loadMore').hidden=!cursor;
  for(const button of actions)button.disabled=loading;
}
function span(className,value){
  const node=document.createElement('span');
  node.className=className;node.textContent=value;
  return node;
}
function setBadge(element,value){
  element.className='status';
  element.dataset.status=value;
  element.textContent=statusLabels[value];
}
function rowButton(row){
  const button=document.createElement('button');
  button.dataset.id=row.id;
  const top=span('rowTop',''),badge=span('','');
  setBadge(badge,row.status);
  const date=document.createElement('time');
  date.dateTime=row.createdAt;
  date.textContent=short.format(new Date(row.createdAt));
  top.append(badge,span('category',row.category),date);
  const match=row.battle;
  const label=match?.version===1?match.player.race+' 對 '+match.ai.race+' · '+match.difficulty:row.card||row.kind;
  const name=span('rowName',label);
  if(canImport(row))name.prepend(span('pendingLearn','待納入 AI'));
  button.append(top,name,span('snippet',row.description));
  button.onclick=()=>{
    if(saving)return;
    selected=row.id;
    renderDetail(true);
    if(phone.matches)$('closeDetail').focus({preventScroll:true});
  };
  return button;
}
const participant=seat=>seat===1?'玩家':'AI';
const cardTotal=cards=>cards.reduce((sum,c)=>sum+c.count,0);
function disclosure(name,meta){
  const details=document.createElement('details'),title=document.createElement('summary');
  title.append(name,span('count',meta));
  details.append(title);
  return details;
}
function battleDeck(side,deck){
  const total=list=>cardTotal(list)+' 張';
  const box=disclosure(side+' · '+deck.race,'主牌 '+total(deck.main)+' / 額外 '+total(deck.extra));
  for(const [label,cards] of [['主牌組',deck.main],['額外區',deck.extra]]){
    const title=document.createElement('strong');
    title.textContent=label+' · '+total(cards);
    box.append(title);
    if(!cards.length)continue;
    const deckList=document.createElement('ul');
    for(const {name,count} of cards){
      const item=document.createElement('li');
      item.append(span('cardName',name),span('count','×'+count));
      deckList.append(item);
    }
    box.append(deckList);
  }
  return box;
}
function battleTurn(turn){
  const box=disclosure('第 '+turn.turn+' 回合 · '+participant(turn.active)+'行動',turn.actions.length+' 筆');
  const actions=document.createElement('ol');
  for(const action of turn.actions){
    const item=document.createElement('li');
    const actor=span('actor',participant(action.actor));
    actor.classList.toggle('ai',action.actor===2);
    item.append(actor,span('phase',action.phase),span('actionText',action.text));
    actions.append(item);
  }
  if(actions.childElementCount)box.append(actions);
  else box.append(span('quiet','本回合沒有行動紀錄'));
  return box;
}
function canImport(row){
  return row?.battle?.version===1&&row.category==='AI 對戰'&&row.learningStatus==='pending';
}
function renderImport(row){
  const state=row?.learningStatus;
  const known=knownLearningStatus(state);
  $('battleLearning').dataset.state=known?state:'';
  text('battleLearningStatus',row?.battle?(known?learningLabels[state]:'未附單場學習授權。符合條件的舊版戰況可在 AI 學習中心檢查。'):'');
  $('learnBattle').hidden=!canImport(row);
}
// Keep the same disclosure state while updating the status of an immutable report.
function renderBattle(row){
  const panel=$('battle'),battle=row?.battle;
  renderImport(row);
  panel.hidden=battle?.version!==1;
  if(panel.hidden){
    delete panel.dataset.report;
    text('battleInfo','');
    $('battleDecks').replaceChildren();
    $('battleTurns').replaceChildren();
    return;
  }
  if(panel.dataset.report===row.id)return;
  panel.dataset.report=row.id;
  text('battleInfo',[battle.mode,battle.difficulty,participant(battle.firstPlayer)+'先手',participant(battle.winner)+'獲勝'].join(' · '));
  $('battleDecks').replaceChildren(battleDeck('玩家',battle.player),battleDeck('AI',battle.ai));
  const turns=battle.turns.map(battleTurn);
  if(turns.length)turns[0].open=true;
  $('battleTurns').replaceChildren(...turns);
}
$('downloadBattle').onclick=()=>{
  const row=rows.find(r=>r.id===selected);
  if(!token||row?.battle?.version!==1)return;
  const {id,createdAt,kind,category,description,expected,battle}=row;
  const json=JSON.stringify({id,createdAt,kind,category,description,expected,battle},null,2);
  const href=URL.createObjectURL(new Blob([json],{type:'application/json'}));
  const link=document.createElement('a');
  link.href=href;
  link.download='xtcg-battle-'+id+'.json';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(href),1000);
};
function renderDetail(reset=false){
  const row=rows.find(item=>item.id===selected);
  for(const button of $('list').children)button.setAttribute('aria-current',String(button.dataset.id===selected));
  $('detail').hidden=!row;
  $('blank').hidden=!!row;
  $('dashboard').classList.toggle('reading',!!row);
  renderBattle(row);
  if(!row)return;
  const idea=row.kind==='改善建議';
  const battle=row.battle?.version===1;
  setBadge($('badge'),row.status);
  text('type',row.kind);
  $('type').classList.toggle('idea',idea);
  text('subject',row.category);
  text('card',row.card);
  $('card').hidden=!row.card;
  $('date').dateTime=row.createdAt;
  text('date',full.format(new Date(row.createdAt))+' 收到 · 台灣時間');
  text('descTitle',battle?'本局摘要':idea?'建議內容':'問題描述');
  text('description',row.description);
  text('expectedTitle',battle?'玩家補充':idea?'使用情境':'預期結果');
  text('expected',row.expected);
  $('expectedBlock').hidden=!row.expected;
  text('reference',row.id);
  text('updated',row.updatedAt?short.format(new Date(row.updatedAt))+' 更新':'');
  for(const button of actions)button.setAttribute('aria-pressed',String(row.status===button.dataset.status));
  if(reset)$('detail').querySelector('.content').scrollTop=0;
}
function renderList({append=false,reset=false}={}){
  const scroll=$('inbox').querySelector('.rows');
  const offset=scroll.scrollTop;
  $('list').replaceChildren(...rows.map(rowButton));
  scroll.scrollTop=reset?0:offset;
  text('totals',rows.length+' / '+counts[status]+' 筆');
  $('empty').hidden=rows.length!==0;
  text('empty',status!=='all'||$('search').value||$('kind').value||$('category').value?'沒有符合篩選條件的回報。':'目前沒有回報。');
  const previous=selected;
  if(reset||!rows.some(row=>row.id===selected))selected=phone.matches?'':rows[0]?.id||'';
  renderDetail(!append&&previous!==selected);
  text('lastSync',now.format(new Date())+' 更新');
  updateControls();
}
async function load({append=false,reset=false,login=false,conflict=false}={}){
  if(!token||saving)return;
  clearTimeout(searchTimer);
  reading?.abort();
  const controller=reading=new AbortController();
  updateControls();
  notify();
  try{
    const page=await request({cursor:append?cursor:null,status:status==='all'?null:status,
      kind:$('kind').value,category:$('category').value,q:$('search').value.trim()},controller);
    if(controller!==reading)return;
    rows=append?rows.concat(page.reports):page.reports;
    cursor=page.cursor;counts=page.counts;
    if(login){
      $('login').hidden=$('home').hidden=true;
      $('dashboard').hidden=$('tools').hidden=false;
    }
    renderList({append,reset});
    if(conflict)notify('其他視窗已更新這筆回報，已重新載入最新狀態。',true);
  }catch(error){
    if(controller!==reading)return;
    if(login||error.status===401||error.status===503)return lock(error.message);
    if(!append){
      rows=[];counts=emptyCounts();cursor=null;
      renderList({reset:true});
      text('empty','載入失敗，請重新整理。');text('lastSync','');
    }
    notify(error.message,true);
  }finally{
    if(controller===reading){reading=null;updateControls();}
  }
}

$('learnBattle').onclick=async()=>{
  const row=rows.find(r=>r.id===selected);
  if(!token||reading||saving||!canImport(row))return;
  const controller=saving=new AbortController();
  updateControls();
  notify();
  text('battleLearningStatus','正在匯入匿名戰況…');
  try{
    // The server reads the immutable consent and events. No free text is resubmitted.
    const result=await request({},controller,{id:row.id,action:'learn'});
    if(controller!==saving)return;
    row.learningStatus=result.learningStatus;
    renderList();
    if(canImport(row))notify('尚未完成匯入，請稍後再試。',true);
  }catch(error){
    if(controller!==saving)return;
    if(error.status===401)return lock(error.message);
    if([403,404,409].includes(error.status)){
      saving=null;
      return load({conflict:true});
    }
    notify(error.message,true);
  }finally{
    if(controller===saving){
      saving=null;
      renderImport(rows.find(r=>r.id===selected));
      updateControls();
    }
  }
};
async function changeStatus(next){
  const row=rows.find(r=>r.id===selected);
  if(!row||row.status===next||!token||reading||saving)return;
  const controller=saving=new AbortController();
  updateControls();
  notify();
  try{
    const result=await request({},controller,{id:row.id,status:next,revision:row.revision});
    if(saving!==controller)return;
    counts[row.status]--;counts[next]++;
    Object.assign(row,result);
    if(status!=='all'){
      // A changed item leaves this filtered page. Refill the list from the server.
      saving=null;
      selected='';
      await load({reset:true});
      if(!token||!$('notice').hidden)return;
    }else renderList();
    notify('已更新為「'+statusLabels[next]+'」。');
  }catch(error){
    if(saving!==controller)return;
    if(error.status===401||error.status===503)return lock(error.message);
    if(error.status===409||error.status===404){
      saving=null;
      return load({conflict:true});
    }
    notify(error.message,true);
  }finally{
    if(saving===controller){saving=null;updateControls();}
  }
}
$('loginForm').onsubmit=event=>{
  event.preventDefault();
  if(reading||saving)return;
  const secret=$('key').value.trim();
  $('key').value='';
  if(!secret)return lock('請輸入管理金鑰。');
  if(!window.isSecureContext)return lock('請使用 HTTPS 或本機網址開啟後台。');
  token=secret;expires=Date.now()+idleLimit;touch();
  $('loginError').hidden=true;
  $('key').disabled=$('signIn').disabled=true;
  text('signInLabel','登入中…');
  load({login:true,reset:true});
};
for(const btn of actions)btn.onclick=()=>changeStatus(btn.dataset.status);
for(const btn of filters)btn.onclick=()=>{
  status=btn.dataset.filter;load({reset:true});
};
$('kind').onchange=$('category').onchange=()=>load({reset:true});
$('clearFilters').onclick=()=>{resetFilters();load({reset:true});};
$('refresh').onclick=()=>$('learning').hidden?load():loadStudy();
$('loadMore').onclick=()=>load({append:true});
$('search').oninput=event=>{
  clearTimeout(searchTimer);
  if(!event.isComposing)searchTimer=setTimeout(()=>load({reset:true}),280);
};
$('search').onkeydown=event=>{if(event.key==='Enter'&&!event.isComposing)load({reset:true});};
$('closeDetail').onclick=()=>{
  const prior=[...$('list').children].find(el=>el.dataset.id===selected);
  selected='';renderDetail();prior?.focus({preventScroll:true});
};
phone.addEventListener('change',()=>{
  if(!phone.matches&&!selected&&rows.length){selected=rows[0].id;renderDetail(true);}
});
const difficulties={easy:'簡單',normal:'普通',hard:'困難',pvp:'連線'};
let studyRequest,studyData,importingHistory=false,historyChanged=false;
let filmSession;
async function openFilms(){
  if(!studyData||!token||filmSession)return;
  const session=filmSession=new AbortController(),signal=session.signal;
  const build=studyData.build;
  $('filmOpen').disabled=true;
  text('filmStatus','讀取影片索引…');
  const requestFilm=async body=>{
    signal.throwIfAborted();
    const res=await fetch('/api/learning',{...adminTransport,method:'POST',signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({...body,build})});
    signal.throwIfAborted();
    if(res.status===401){lock('請重新登入。');throw Error('請重新登入')}
    const result=await res.json();
    if(!res.ok||!result.ok)throw Error(result.error||'讀取失敗');
    return result;
  };
  try{
    const {mount}=await import('./film.js');
    signal.throwIfAborted();
    await mount(requestFilm,signal);
    signal.throwIfAborted();
    $('filmOpen').hidden=true;
  }catch(e){
    if(!signal.aborted){session.abort();filmSession=null;text('filmStatus','載入失敗 · '+e.message);$('filmOpen').disabled=false}
  }
}
if($('filmOpen'))$('filmOpen').onclick=openFilms;
function closeStudy(){
  filmSession?.abort();filmSession=null;
  if($('filmOpen')){$('filmOpen').hidden=$('filmOpen').disabled=false;$('filmPanel').hidden=true;text('filmStatus','')}
  stopReplay();
  stopWatch();studyRequest?.abort();studyRequest=studyData=null;
  importingHistory=historyChanged=false;
  $('learning').hidden=$('studyLoaded').hidden=true;
  $('studyImportBox').hidden=$('studyReceipt').hidden=true;
  $('coreEditor')?.replaceChildren();
  $('lineBatch')?.replaceChildren();
  $('decisionReview')?.replaceChildren();
  $('rosterReview')?.replaceChildren();
  for(const id of ['priorityPanel','researchBatch','studySelection','studyOverview','studyProgress','studyMatchups','studyVideos','studyReplay','studyStats','studyLines','studyTables','studyPolicy','studyHistory','studyState','studyMessage','studyRace','studyBuild','studyReceipt','studyEligible'])$(id).replaceChildren();
  for(const id of ['studySource','studyLevel','studySeat','studyStyle','studyPersona'])$(id).selectedIndex=0;
  $('learnTab').textContent='AI 學習中心';
}
$('learnTab').onclick=()=>{
  if(!$('learning').hidden){
    const reload=historyChanged;
    closeStudy();$('dashboard').hidden=false;
    if(reload)load();
    return;
  }
  $('dashboard').hidden=true;$('learning').hidden=false;
  $('learnTab').textContent='回報後台';
  loadStudy();
};
async function studyApi(body,controller){
  const timer=setTimeout(()=>controller.abort('timeout'),30000);
  try{
    const res=await fetch('/api/learning',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
      body:JSON.stringify(body),signal:controller.signal,...adminTransport});
    const result=await res.json().catch(()=>null);
    if((body.action==='watch'?watchRequest:studyRequest)!==controller)throw Error();
    if(res.status===401){lock('請重新登入。');throw Error()}
    if(res.status===403&&result?.error==='請從遊戲網站操作'){
      throw Error('瀏覽器未提供相符的網站來源。請用 Safari 或 Chrome 直接開啟 '+location.origin+'/admin/，重新登入');
    }
    if(!res.ok||!result?.ok)throw Error(result?.error||'無法讀取學習資料');
    return result;
  }catch(e){
    if(controller.signal.reason==='timeout')throw Error('連線逾時');
    throw e;
  }finally{clearTimeout(timer)}
}
async function studyPages(action,ctl,visit){
  let before;
  for(;;){
    const page=await studyApi(before?{action,before}:{action},ctl);
    if(studyRequest!==ctl)throw Error();
    visit(page);
    if(page.next==null)return;
    if(!Number.isSafeInteger(page.next)||page.next<1||page.next>=(before??Infinity))throw Error('分頁位置無效');
    before=page.next;
  }
}
// Older reports do not include every structured event. Compare only the shared
// sequence of plays, summons and spells. Never discard an authorized report.
function studyKey(r){
  return JSON.stringify([r.build,r.mode,r.level,r.first,r.winner,r.scores,
    r.decks.map(d=>[d.race,Object.entries(d.cards).sort()]),
    r.events.filter(e=>['play','summon','spell'].includes(e.kind)).map(e=>[e.turn,e.actor,e.kind,e.card])]);
}
async function loadManualHistory(data,ctl){
  const seen=new Set(data.reports.map(studyKey)),reports=[];
  let eligible=0,skipped=0;
  await studyPages('manualHistory',ctl,page=>{
    eligible+=page.eligible||0;
    skipped+=page.skipped||0;
    for(const row of page.reports){
      const key=studyKey(row);
      if(seen.has(key))continue;
      seen.add(key);
      reports.push(row);
    }
    text('studyMessage','正在核對手動回報，已找到 '+reports.length+' 場。');
  });
  data.manual=reports;
  data.eligible=eligible;data.skipped=skipped;
}
async function importHistory(ctl){
  let included=0,duplicate=0,pending=0;
  historyChanged=true;
  await studyPages('importHistory',ctl,page=>{
    included+=page.included;duplicate+=page.duplicate;pending+=page.pending;
    text('studyMessage','正在補入舊版戰況，已核對 '+(included+duplicate+pending)+' 場。');
  });
  if(ctl!==studyRequest)return;
  text('studyReceipt','舊版戰況新增 '+included+' 場，略過重複 '+duplicate+' 場，待重試 '+pending+' 場。');
  $('studyReceipt').hidden=false;
}
function studyOptions(id,label,values,format=x=>x){
  const select=$(id),old=select.value;
  select.replaceChildren(new Option(label,''),...values.map(x=>new Option(format(x),String(x))));
  if(values.some(v=>String(v)===old))select.value=old;
}
let watchTimer,watchRequest;
function stopWatch(){
  clearTimeout(watchTimer);
  watchRequest?.abort();watchRequest=null;
}
function startWatch(data){
  let lastPaint=Date.now();
  const alive=()=>studyData===data&&!$('learning').hidden&&!!token;
  const schedule=()=>{if(alive())watchTimer=setTimeout(tick,data.active?.length?12000:30000)};
  const updated=()=>{if($('watchTime'))text('watchTime','進度自動更新 · '+full.format(Date.now())+'（台灣時間）')};
  async function tick(){
    if(!alive())return;
    if(document.hidden){schedule();return}
    const ctl=watchRequest=new AbortController();
    try{
      const patch=await studyApi({action:'watch',stamp:data.stamp},ctl);
      if(!alive()||ctl!==watchRequest)return;
      if(patch.build&&patch.build!==data.build){
        text('watchTime',(patch.versionPause?'因版本更新暫停驗證。':'網站版本已變更。')+'請重新整理頁面。');return;
      }
      const fullUpdate=patch.stamp!==data.stamp;
      const now=Date.now();
      const changed=fullUpdate||patch.active.some((j,i)=>j.progress?.stage!==data.active[i]?.progress?.stage||
        submissionState(j,now)!==submissionState(data.active[i],lastPaint));
      lastPaint=now;
      const trial=data.history[$('trialSelect')?.selectedIndex]?.id;
      Object.assign(data,patch);
      if(fullUpdate){
        // A full refresh omits linePicks when the last preference disappears.
        // Heartbeats omit the field too, but must keep the current preferences.
        data.linePicks=patch.linePicks??[];
        data.cores=patch.cores;
        data.provisional=patch.provisional;
        data.pendingJobs=data.active;
        renderStudyStatus(data);renderStudyPolicy(data);renderSelection(data);renderResearch(data);renderPriorities(data);
        if(filmSession&&patch.videos)$('filmPanel').dispatchEvent(new CustomEvent('filmUpdate',{detail:patch.videos}));
        const index=data.history.findIndex(h=>h.id===trial);
        if(trial&&index>=0&&$('trialSelect')){
          $('trialSelect').selectedIndex=index;$('trialSelect').dispatchEvent(new Event('change'));
        }
      }
      if(!fullUpdate){
        releasePanel(data);
        for(const job of patch.active)if(job.linePosition!=null){
          const meter=$('lineLive-'+job.level);
          if(meter)paintLive(meter,job);
        }
        for(const job of patch.active)if(job.batchId){
          const meter=$('researchLive-'+job.level);
          if(meter)paintLive(meter,job);
        }
        for(const job of patch.active)if(job.selectionId){
          const node=[...$('studySelection').querySelectorAll('[data-selection]')].find(n=>n.dataset.selection===job.selectionId);
          if(node)paintLive(node,job);
        }
      }
      if(changed){
        const root=$('studyProgress');
        const opened=[...root.querySelectorAll('.studyCheck')].map(c=>[...c.querySelectorAll('details')].map(d=>d.open));
        const focused=document.activeElement?.id;
        renderProgress(data);
        root.querySelectorAll('.studyCheck').forEach((c,i)=>c.querySelectorAll('details').forEach((d,j)=>d.open=!!opened[i]?.[j]));
        if(focused==='progressRace')$('progressRace').focus({preventScroll:true});
      }else{
        for(const job of patch.active){
          if(job.race!==$('progressRace')?.value)continue;
          const node=$('studyProgress').querySelector('.studyCheck[data-level="'+job.level+'"] .liveTrial');
          if(node)paintLive(node,job);
        }
      }
      updated();
    }catch{
      if(alive()&&$('watchTime'))text('watchTime','進度更新失敗，暫時保留上次資料，稍後重試。');
    }finally{
      if(ctl===watchRequest){watchRequest=null;schedule()}
    }
  }
  updated();schedule();
}
async function lineBatchAction(data,op){
  if(data!==studyData||studyRequest||!token)return;
  const batch=data.lineBatch;
  if(op==='start'&&!confirm('將 '+batch.size/2+' 個內建流派的普通與困難共 '+batch.size+' 項加入一般驗證？\n分批交叉對戰，通過正式門檻會自動採用。原有研究與自動輪替會繼續。'))return;
  if(op==='cancel'&&!confirm('取消本批尚未領取的流派？執行中、待複驗、已採用與其他研究均保留。'))return;
  stopWatch();
  const ctl=studyRequest=new AbortController();
  const panel=$('lineBatch');
  panel.setAttribute('aria-busy','true');
  for(const btn of panel.querySelectorAll('button'))btn.disabled=true;
  text('lineNotice','正在更新流派批次…');
  let note='';
  try{
    const result=await studyApi({action:'lineBatch',build:data.build,revision:data.revision,version:batch.version,op},ctl);
    data.lineBatch=result.lineBatch;
    note={start:'已加入一般排程，關閉網頁後會繼續排隊。',pause:'已暫停領取新項目。',resume:'已恢復流派批次。',cancel:'已取消未領取項目。'}[op];
  }catch(e){note=e.message+'，請重新整理確認進度。'}
  finally{
    if(studyRequest===ctl){
      studyRequest=null;
      panel.removeAttribute('aria-busy');
      if(studyData===data){
        releasePanel(data);renderLineBatch(data);text('lineNotice',note);startWatch(data);
      }
    }
  }
}
const priorityNames={roster:'玩家配牌',decision:'戰術性格',repeat:'複驗',focus:'專屬對策'};
const priorityUI=new WeakMap();
function renderPriorities(data){
  const root=$('priorityPanel');
  if(!root)return;
  if(!data.priorities){root.textContent='手動排入需要 v242 以上的學習服務。';return}
  const ui=priorityUI.get(data)||{checked:new Set(),filters:{},message:''};
  priorityUI.set(data,ui);
  const {rows,version}=data.priorities;
  const oldList=$('priorityList'),scroll=oldList?.scrollTop||0;
  const focused=root.contains(document.activeElement)?document.activeElement:null;
  const oldFocus=focused?.value;
  const wrap=studyBox('studyPanel priorityWrap'),head=studyBox('priorityHead');
  const count=fn=>rows.filter(fn).length;
  head.append(elStudy('strong','可排入 '+count(r=>!r.rank)+' 項'),
    elStudy('span','優先等候 '+count(r=>r.rank&&!r.running)),elStudy('span','優先執行中 '+count(r=>r.running)));
  wrap.append(head,elStudy('p',data.paused?'驗證已暫停，排入後會等候恢復。':'一般排程及連續驗證會優先領取，依難度分工。已開始的驗證不受影響，達標才會採用。'));
  const filters=studyBox('priorityFilters');
  const field=(name,label,items)=>{
    const el=studySelect('priority'+name,label,items,filters);
    if(items.some(([v])=>v===ui.filters[name]))el.value=ui.filters[name];
    el.onchange=()=>{ui.filters[name]=el.value;ui.checked.clear();paint()};
    return el;
  };
  const kind=field('Kind','類別',[['','全部類別'],...Object.entries(priorityNames)]);
  const level=field('Level','難度',[['','全部難度'],...['easy','normal','hard'].map(k=>[k,difficulties[k]])]);
  const race=field('Race','種族',[['','全部種族'],...Object.keys(data.lineNames||{}).map(n=>[n,n])]);
  const state=field('State','進度',[['','全部進度'],['open','可排入'],['queued','優先等候'],['running','執行中']]);
  const actions=studyBox('priorityActions'),all=elStudy('button','全選可排入'),clear=elStudy('button','清除勾選');
  const add=elStudy('button'),remove=elStudy('button'),total=elStudy('small');
  add.id='priorityAdd';remove.id='priorityRemove';all.id='priorityAll';
  const list=studyBox('priorityList'),note=elStudy('p',ui.message);
  list.id='priorityList';note.id='priorityNotice';note.setAttribute('role','status');
  const link=elStudy('a','前往 GitHub Actions ↗');
  link.href='https://github.com/joeson0617-netizen/game/actions/workflows/learn-ai.yml';
  link.target='_blank';link.rel='noopener noreferrer';
  const hint=elStudy('p','排入後可等候排程，或到 GitHub 選 Run workflow，只勾「連續驗證」。移除優先只恢復原排程。');
  hint.append(' ',link);
  actions.append(all,clear,total,add,remove);
  wrap.append(filters,actions,note,list,hint);
  let visible=[],selected=[];
  function update(){
    selected=visible.filter(r=>!r.running&&ui.checked.has(r.id));
    const n=selected.filter(r=>!r.rank).length,q=selected.length-n;
    total.textContent='顯示 '+visible.length+' 項，已選 '+selected.length+' 項';
    all.disabled=!visible.some(r=>!r.rank);clear.disabled=!selected.length;
    add.textContent='優先排入 '+n+' 項';remove.textContent='移除優先 '+q+' 項';
    add.disabled=!n;remove.disabled=!q;
  }
  function paint(){
    list.replaceChildren();
    visible=rows.filter(r=>(!kind.value||r.kind===kind.value)&&(!level.value||r.level===level.value)&&
      (!race.value||r.race===race.value)&&(!state.value||state.value===(r.running?'running':r.rank?'queued':'open')));
    ui.checked=new Set(visible.filter(r=>!r.running&&ui.checked.has(r.id)&&ui.ranks?.get(r.id)===r.rank).map(r=>r.id));
    ui.ranks=new Map(visible.map(r=>[r.id,r.rank]));
    if(!visible.length)list.append(elStudy('p','目前沒有符合條件的待驗證項目。'));
    for(const r of visible){
      const label=elStudy('label'),box=elStudy('input');box.type='checkbox';box.value=r.id;
      box.checked=ui.checked.has(r.id);box.disabled=r.running;
      box.onchange=()=>{if(box.checked)ui.checked.add(r.id);else ui.checked.delete(r.id);update()};
      label.append(box,elStudy('span',priorityNames[r.kind]+' · '+difficulties[r.level]+' · '+r.race),
        elStudy('strong',r.title),elStudy('small',r.running?'執行中':r.rank?'優先 #'+r.rank:'可排入'));
      list.append(label);
    }
    update();
  }
  all.onclick=()=>{ui.checked=new Set(visible.filter(r=>!r.rank).map(r=>r.id));paint()};
  clear.onclick=()=>{ui.checked.clear();paint()};
  async function send(op){
    if(studyData!==data||studyRequest||!token)return;
    const ids=selected.filter(r=>!!r.rank===(op==='remove')).map(r=>r.id);
    const required=op==='add'?[...new Set(selected.filter(r=>!r.rank&&r.requires&&!ids.includes(r.requires)).map(r=>r.requires))]:[];
    ids.unshift(...required);
    const dependency=required.length?'（含 '+required.length+' 項必要複驗）':'';
    if(!ids.length||!confirm(op==='add'?'將 '+ids.length+' 項'+dependency+'優先排入？達標後會自動採用。':'將 '+ids.length+' 項恢復原排程？已完成的驗證保留。'))return;
    stopWatch();
    const ctl=studyRequest=new AbortController();
    updateControls();wrap.querySelectorAll('input,select,button').forEach(el=>el.disabled=true);
    note.textContent='正在更新優先順序…';
    try{
      const result=await studyApi({action:'prioritize',build:data.build,revision:data.revision,version,op,ids},ctl);
      data.priorities=result.priorities;
      ui.checked.clear();
      ui.message=op==='add'?'已優先排入 '+ids.length+' 項，等待驗證程式領取。':'已將 '+ids.length+' 項恢復原排程。';
    }catch(e){ui.message=e.message||'更新失敗，請重新整理'}
    finally{
      if(studyRequest===ctl){
        studyRequest=null;updateControls();
        if(data===studyData){renderPriorities(data);if(data.stamp)startWatch(data)}
      }
    }
  }
  add.onclick=()=>send('add');remove.onclick=()=>send('remove');
  paint();
  const results=data.history.filter(h=>h.priorityTitle).slice(0,10);
  if(results.length){
    const detail=elStudy('details');
    detail.open=!!root.querySelector('details[open]');
    detail.append(elStudy('summary','近期優先驗證結果 · '+results.length+' 筆'));
    for(const h of results)detail.append(elStudy('p','#'+h.id+' '+priorityNames[h.priorityKind]+' · '+difficulties[h.level]+' '+h.race+' · '+h.priorityTitle+' ｜ '+(h.queued?'待複驗':h.blocked?h.reason:h.errors?'待重試':h.passed?'已採用':h.reason)));
    wrap.append(detail);
  }
  root.replaceChildren(wrap);list.scrollTop=scroll;
  if(focused)(focused.id?$(focused.id):[...list.querySelectorAll('input')].find(n=>n.value===oldFocus))?.focus({preventScroll:true});
}
function renderRosterReview(data){
  const root=$('rosterReview'),rows=data.rosterReview;
  if(!root)return;
  if(!rows?.length){root.textContent='等待新版學習服務提供配牌驗證資料。';return}
  const box=studyBox('researchPanel'),filters=studyBox('studyActions'),body=studyBox('studyPanel');
  const labels={queued:'待初選',alert:'退步待複查',running:'驗證中',retry:'中斷待重試',repeat:'待複驗',adopted:'比較通過',skipped:'初選未入選',rejected:'未通過'};
  const done=rows.filter(r=>['adopted','skipped','rejected'].includes(r.state)).length;
  const bar=elStudy('progress');bar.max=rows.length;bar.value=done;
  bar.setAttribute('aria-label','玩家配牌已結案組數');
  box.append(elStudy('strong',done+' / '+rows.length+' 已結案 · 套用驗證方案 '+rows.filter(r=>r.chosen).length+' 組'+(data.paused?' · 驗證暫停':'')),bar,
    elStudy('p','勇者公會試點後輪流驗證各族。比較原配牌與混合配牌的流派連動，參考完整主牌、實戰順序與社團共通卡位。普通、困難和三種開局性格各自驗證，初選後另測 512 組。勝率需增加至少 2 個百分點並通過配對檢定。'),
    elStudy('p','同族每新增 12 場可學習戰況會重新取樣。退步訊號只會安排對照複查。還原原配牌也要通過同一門檻。下表的勝場是 AI 模擬成績。'));
  function select(id,label,options,initial=''){
    const old=$(id)?.value??initial;
    const item=studySelect(id,label,options,filters);
    if(options.some(([k])=>k===old))item.value=old;
    item.onchange=draw;return item;
  }
  const race=select('rosterRace','種族',[['','全部種族'],...[...new Set(rows.map(r=>r.race))].map(r=>[r,r])],
    rows.find(r=>r.state==='running')?.race||'勇者公會');
  const difficulty=select('rosterLevel','難度',[['','全部'],['normal','普通'],['hard','困難']]);
  const style=select('rosterStyle','性格',[['','全部'],['assault','進攻型'],['guard','防守型'],['adaptive','自適應型']]);
  const status=select('rosterStatus','進度',[['','全部'],['active','已套用'],...Object.entries(labels)]);
  function draw(){
    const subset=rows.filter(r=>(!race.value||r.race===race.value)&&(!difficulty.value||r.level===difficulty.value)&&
      (!style.value||style.value===r.persona)&&(!status.value||(status.value==='active'?r.chosen:r.state===status.value)));
    const cells=subset.map(r=>[r.race+' · '+r.title,difficulties[r.level],labels[r.state],r.chosen?r.layout==='keep'?'原配牌＋連動':r.layout==='mix'?'混合配牌＋連動':'混合配牌':'原配牌',
      r.check?'還原對照':r.games==null?'待取樣':r.games+' 場 · '+r.lists+' 副 · 社團 '+r.club+' 卡位',
      r.screens?.length?r.screens.map(x=>x.label+' '+(x.errors?'中斷':x.baseWins+' → '+x.candidateWins)).join(' ／ '):
        r.screen?r.screen.baseWins+' → '+r.screen.candidateWins:'—',
      r.pairs?r.baseWins+' → '+r.candidateWins+' 勝（'+r.pairs+' 組）':'—',[r.restored?'已核對並沿用舊版配牌':'',r.variant,r.reason].filter(Boolean).join(' · ')]);
    body.replaceChildren(elStudy('p','符合條件 '+subset.length+' 組'),
      studyTable(['種族、流派與性格','難度','進度','現行配牌','依據','初選勝場','正式驗證','最近結果'],cells,'沒有符合條件的配牌。'));
  }
  box.append(filters,body);root.replaceChildren(box);draw();
}
function renderDecisionReview(data){
  const root=$('decisionReview'),rows=data.decisionReview;
  if(!root)return;
  if(!rows?.length){root.textContent='等待新版學習服務提供戰術分組。';return}
  const box=studyBox('researchPanel'),filters=studyBox('studyActions'),body=studyBox('studyPanel');
  const labels={queued:'待初選',running:'驗證中',retry:'中斷待重試',repeat:'待複驗',adopted:'通過',skipped:'初選未入選',rejected:'未通過'};
  const closed=rows.filter(r=>['adopted','skipped','rejected'].includes(r.state)).length;
  const carried=rows.filter(r=>r.carried).length;
  const progress=elStudy('progress');progress.max=rows.length;progress.value=closed;
  progress.setAttribute('aria-label','戰術分組已結案數');
  box.append(elStudy('strong',closed+' / '+rows.length+' 已結案（含跨版保留 '+carried+'） · 目前套用 '+rows.filter(r=>r.chosen).length+' 組'+(data.paused?' · 驗證暫停':'')),progress,
    elStudy('p','一般排程與手動連續驗證共用進度，分批比較攻守節奏、防牌與反制、終盤得分及性格應變。每組固定流派、難度及開局性格，用相同牌組與對手輪換先後手。自適應型以開局性格歸組。各難度每族最近 24 場有效單機對戰中，累積至少 6 場且 AI 勝率低於一半時，可依新戰況追加性格應變測試，原有結案紀錄保留。'),
    elStudy('p','初選不計入正式結果。另測 512 組，勝率至少提升 2 個百分點且通過配對檢定才採用。提升達 1 個百分點但未通過時，再測一次並合併 1,024 組判定。'));
  function select(id,title,list){
    const last=$(id)?.value;
    const el=studySelect(id,title,list,filters);
    if(list.some(([k])=>k===last))el.value=last;
    el.onchange=draw;return el;
  }
  const races=[...new Set(rows.map(r=>r.race))];
  const race=select('decisionRace','種族',[['','全部種族'],...races.map(r=>[r,r])]);
  if(!$('decisionRace'))race.value=rows.find(r=>r.state==='running')?.race||races[0];
  const level=select('decisionLevel','難度',[['','全部'],['normal','普通'],['hard','困難']]);
  const persona=select('decisionPersona','性格',[['','全部'],['assault','進攻型'],['guard','防守型'],['adaptive','自適應型']]);
  const state=select('decisionState','進度',[['','全部'],['active','目前套用'],['open','驗證中或待複驗'],['waiting','待初選或重試'],['kept','未採用']]);
  function draw(){
    const subset=rows.filter(r=>(!race.value||r.race===race.value)&&(!level.value||r.level===level.value)&&
      (!persona.value||r.persona===persona.value)&&(!state.value||({
        active:r.chosen,open:['running','repeat'].includes(r.state),waiting:['queued','retry'].includes(r.state),
        kept:['rejected','skipped'].includes(r.state)
      })[state.value]));
    const texts=subset.map(r=>[r.race+' · '+r.title,difficulties[r.level],labels[r.state]+(r.carried?'（v'+r.build+' 保留）':''),r.chosen||'原打法',
      r.screens?.map(x=>x.label+' '+(x.better-x.worse)).join('／')||'',
      r.pairs?r.baseWins+' → '+r.candidateWins+' 勝（'+r.pairs+' 組）':'',
      [r.variant,r.reason,r.refinement&&('追加性格應變 · '+(r.refinement.pairs?r.refinement.baseWins+' → '+r.refinement.candidateWins+' 勝（'+r.refinement.pairs+' 組） · ':'')+r.refinement.reason)].filter(Boolean).join(' · ')]);
    body.replaceChildren(elStudy('p','符合條件 '+subset.length+' 組'),
      studyTable(['種族、流派與性格','難度','狀態','現行打法','首輪初選淨勝差','正式配對','最近結果'],texts,'沒有符合條件的分組。'));
  }
  box.append(filters,body);root.replaceChildren(box);draw();
}
function renderLineBatch(data){
  const root=$('lineBatch'),batch=data.lineBatch;
  if(!root)return;
  if(!batch){root.textContent='等待新版學習服務提供流派批次。';return}
  const rows=batch.rows,total=rows.length;
  const box=studyBox('researchPanel'),controls=studyBox('studyActions'),info=studyBox('researchInfo');
  const labels={queued:'排隊中',running:'驗證中',repeat:'待複驗',adopted:'已採用',rejected:'未採用',skipped:'已略過',cancelled:'已取消'};
  const counts=Object.fromEntries(Object.keys(labels).map(k=>[k,rows.filter(x=>x.state===k).length]));
  const left=counts.queued+counts.running+counts.repeat,closed=total-left-counts.cancelled;
  const status=elStudy('div');status.id='lineNotice';status.setAttribute('role','status');
  box.append(elStudy('p','每個內建流派各測普通與困難。系統會分批安排先後手交叉對戰，優先保留人工核心與禁配。這批另計，不占每 48 小時的 4 個自動優化名額。'));
  if(total){
    const summary=(left?'本批':'上批')+' · '+full.format(batch.at)+' · '+closed+' / '+total+' 已結案 · 尚餘 '+left+
      (counts.cancelled?' · 已取消 '+counts.cancelled:'')+(left&&(batch.paused||data.paused)?' · 暫停領取':'');
    const bar=elStudy('progress');bar.max=total;bar.value=closed;bar.setAttribute('aria-label','流派批次已結案數');
    info.append(elStudy('strong',summary),bar);
    const metrics=studyBox('researchMetrics');
    for(const [key,label] of Object.entries(labels)){
      const tile=studyBox('researchCount');tile.append(elStudy('b',String(counts[key])),elStudy('small',label));metrics.append(tile);
    }
    box.append(metrics);
    for(const job of data.active||[])if(job.linePosition!=null){
      const row=rows[job.linePosition],meter=studyBox('liveTrial');meter.id='lineLive-'+job.level;
      if(row){info.append(elStudy('b',difficulties[row.level]+' · '+row.race+' · '+row.name),meter);paintLive(meter,job)}
    }
  }else info.append(elStudy('strong',batch.size/2+' 個流派 · 普通與困難共 '+batch.size+' 項'));
  info.append(elStudy('small','由一般驗證排程分批領取。初選通過後另測 512 組，必要時再複驗 512 組，勝率提升至少 2 個百分點且通過統計檢定才採用。'));
  function action(op,label){
    const btn=elStudy('button',label);btn.type='button';btn.id='lineBatch-'+op;
    btn.disabled=op==='start'&&data.paused;
    if(op==='start')btn.className='primary';
    btn.onclick=()=>lineBatchAction(data,op);controls.append(btn);
  }
  if(!left)action('start','全部流派加入一般排程（'+batch.size+' 項）');
  else if(counts.queued){
    if(batch.paused)action('resume','繼續流派批次');else action('pause','暫停流派批次');
    action('cancel','取消未領取流派');
    info.append(elStudy('small','暫停或取消只影響本批未領取項目。已開始的驗證及複驗仍會完成。'));
  }
  box.append(info,controls,status);
  if(total){
    const list=elStudy('details'),old=root.querySelector('details'),scroll=old?.querySelector('.studyScroll')?.scrollTop||0;
    list.open=!!old?.open;
    const table=studyTable(['難度','種族','流派','狀態','方案與來源','對照／候選勝場','說明'],rows.map(r=>[
      difficulties[r.level],r.race,r.name,r.errors&&r.state==='queued'?'中斷待重試':labels[r.state],
      (r.title||'')+(r.support?' · '+(r.source==='club'?'社團':'真人')+' '+r.support+' 副':''),
      r.score?r.score[0]+'／'+r.score[1]+'（各 '+r.score[2]+' 場）':'',r.reason||''
    ]));
    list.append(elStudy('summary','查看 '+total+' 項流派進度與結果'),table);
    box.append(list);root.replaceChildren(box);table.scrollTop=scroll;
  }else root.replaceChildren(box);
}
function renderLineStats({lineStats:stats,paused,lineEvolution:lab}){
  const root=$('studyMatchups');
  if(!stats){root.textContent='等待流派統計資料。';return}
  const filters=elStudy('div'),table=elStudy('div'),note=elStudy('p');
  filters.className='lineFilters';table.className='lineTable';
  table.tabIndex=0;table.setAttribute('aria-label','各對手種族勝率');
  function select(id,title,options){
    const label=elStudy('label',title),input=elStudy('select');
    input.id=id;
    for(const [value,text] of options)input.add(new Option(text,value));
    const last=$(id)?.value;
    if(options.some(([k])=>k===last))input.value=last;
    input.onchange=draw;
    label.append(input);filters.append(label);
    return input;
  }
  const races=[...new Set(['機械軍團','歡樂島',...stats.races])];
  const race=select('lineRace','AI 種族',races.map(r=>[r,r]));
  const level=select('lineLevel','難度',[['normal','普通'],['hard','困難']]);
  const source=select('lineSource','戰況來源',[['arena','正式自我對戰'],['shared','玩家分享']]);
  const choice=select('lineOther','對手種族',[['','全部種族'],...races.map(r=>[r,r])]);
  function draw(){
    const arena=source.value==='arena';
    note.textContent=arena?(paused?'驗證暫停中。':'前兩派各滿 12 場後比較，新增流派各滿 12 場加入比較。領先至少 10 個百分點且超過抽樣波動才標示優勢。')+
      ' 僅計正式驗證中現行策略的對局。單機與試打等機率抽選流派，勝率不影響機率。':'只計現行流派的分享對局，勝率以 AI 為準，僅供參考。';
    const grid=elStudy('table'),head=grid.createTHead().insertRow(),body=grid.createTBody();
    const branches=(lab?.active||[]).filter(x=>!arena&&x.branch&&x.race===race.value&&x.level===level.value);
    for(const title of ['對手',...stats.names[race.value],...branches.map(x=>x.name)])head.append(elStudy('th',title));
    for(const other of choice.value?[choice.value]:races){
      const row=stats.rows.find(r=>r.level===level.value&&r.race===race.value&&r.other===other);
      const tr=body.insertRow(),name=elStudy('th',other);
      tr.append(name);
      if(arena&&row?.pick==null)name.append(elStudy('small','尚無優勢'));
      for(const i of stats.names[race.value].keys()){
        const x=row?.[source.value][i],cell=tr.insertCell();
        if(!x?.games){cell.textContent='尚無對局';continue}
        cell.textContent=(100*x.wins/x.games).toFixed(1)+'%';
        cell.append(elStudy('small',x.wins+' 勝 / '+x.games+' 場'));
        if(arena&&row.pick===i){
          cell.dataset.priority='';
          cell.append(elStudy('small','驗證優勢'));
        }
      }
      for(const branch of branches){
        const x=row?.branches?.[branch.branch],cell=tr.insertCell();
        cell.textContent=x?.games?(100*x.wins/x.games).toFixed(1)+'%':'尚無對局';
        if(x?.games)cell.append(elStudy('small',x.wins+' 勝 / '+x.games+' 場'));
      }
    }
    table.replaceChildren(grid);
  }
  const top=root.querySelector('.lineTable')?.scrollTop||0;
  draw();root.replaceChildren(filters,note,table);
  if(lab){
    const title=x=>(x.level==='normal'?'普通':'困難')+' · '+x.race;
    const fmt=ms=>new Date(ms).toLocaleString('zh-TW',{hour12:false});
    const status=paused?'已暫停':!lab.start?'待首次一般驗證':lab.done<lab.limit?'分批驗證中':
      Date.now()>=lab.next?'等待排程領取':'下輪最早 '+fmt(lab.next);
    const panel=elStudy('div');
    panel.append(elStudy('h3','流派自動優化 · '+lab.done+' / '+lab.limit+' · '+status),
      elStudy('p','每 48 小時普通、困難各兩項。從整場對戰找出同回合或相鄰回合的連動，按後一張牌出現的時點分成開局（第 1–4 回合）、第 5 回合起和倒數。倒數標記優先，舊版無標記時只按回合分類。每組至少要有 3 副不同的真人主牌組支持，額外區不計。既有流派也會輪流測試戰術社團搭配與內建方案。單卡驗證只比較符合人工核心及禁配的換牌，沒有實際換牌就不採用。社團副數只計主牌共現，不代表勝場或實際出牌順序。對戰各派並交換先後手，另以 512 組獨立配對驗證，提升至少 2 個百分點且通過統計檢定才採用。'),
      elStudy('p','生效調整 '+lab.active.length+' 項，含新增 '+lab.active.filter(x=>x.branch).length+' 派。新增流派沿用來源流派的人工核心及禁配。'),
      ...lab.active.map(x=>elStudy('small',title(x)+' · '+x.name+'（'+(x.branch?'衍生自 '+stats.names[x.race][x.parent]:'優化')+'） · '+(x.swap?'換牌 '+x.swap[0]+(x.alternate?'／'+x.alternate:'')+' → '+x.swap[1]:x.cards.join(' → ')+(x.pressure>1?'／進攻':'／守勢')+(x.stage?'／'+({opening:'開局',middle:'第 5 回合起',countdown:'倒數'})[x.stage]:'')))));
    if(lab.history.length)panel.append(studyTable(['時間','難度與種族','驗證方案','支持牌組','對照／候選勝場','結果'],
      lab.history.slice(0,12).map(x=>[fmt(x.at),title(x),x.title+(x.repeat?' · 複驗':x.retryOf?' · 重新初選':''),x.support?(x.source==='club'?'社團 ':'真人 ')+x.support+' 副':'內建調整',
        x.pairs?x.baseWins+'／'+x.candidateWins+'（各 '+x.pairs+' 場）':'—',x.passed?'已採用':x.reason])));
    root.prepend(panel);
  }
  table.scrollTop=top;
}
function renderHumanResults(root,data){
  const trend=data.overview?.human;
  if(!trend)return;
  const {versions,comparisons}=trend;
  const box=studyBox('trialPanel');
  box.id='studyHumanTrend';
  box.append(elStudy('h3','AI 對真人勝率'),elStudy('p','只計已授權、雙方有行動且達第 3 回合的單機對戰。排除舊版手動匯入、冒險、連線及自我對戰。'));
  const current=versions.filter(v=>v.build===data.build);
  const tiles=studyBox('studyMetrics');
  for(const level of ['easy','normal','hard']){
    const x=current.find(v=>v.level===level),tile=studyBox('studyMetric');
    tile.append(elStudy('span','v'+data.build+' · '+difficulties[level]),elStudy('strong',x?ratio(x.w,x.n):'尚無對局'),
      elStudy('small',x?x.w+' 勝 / '+x.n+' 場'+(x.n<12?' · 樣本少':''):'等待真人戰況'));
    tiles.append(tile);
  }
  const flags=comparisons.filter(r=>r.alert);
  const alert=studyBox('studyMetric');
  alert.append(elStudy('span','明顯退步組合'),elStudy('strong',flags.length+' 組'),elStudy('small','按難度與 AI 種族比較'));
  tiles.append(alert);box.append(tiles);
  const metrics=trend.quality||[];
  box.append(elStudy('h3','AI 決策成效 · v'+data.build),
    elStudy('p','只計本版普通與困難已授權的真人單機對戰。沒有樣本時顯示「—」。'),
    elStudy('p','無效發動率以已結算、可觀察的立即效果未改變資源或盤面為線索。召喚收益為標準打出或佈陣召喚前至下次決策的平均淨分差變化，含獻祭與連鎖。進攻誤判率比較宣告時預測和首次實戰勝負，含對方防牌。這些指標不直接決定採用。'));
  const fraction=(a,b)=>b?ratio(a,b)+'（'+a+'/'+b+'）':'—';
  if(metrics.length)box.append(studyTable(['難度與種族','場數','無效發動率','平均召喚收益','進攻誤判率'],
    metrics.map(x=>[difficulties[x.level]+' · '+x.race,x.games+' 場',fraction(x.empty,x.effects),
      x.deploys?(x.net/x.deploys).toFixed(2)+' 分（'+x.deploys+' 次）':'—',fraction(x.misses,x.attacks)])));
  else box.append(elStudy('small','等待本版有決策紀錄的對局，舊版場次仍保留在勝率統計。'));
  const detail=elStudy('details');detail.open=renderHumanResults.expanded??flags.length>0;
  detail.ontoggle=()=>{if(detail.isConnected)renderHumanResults.expanded=detail.open};
  detail.append(elStudy('summary','查看各版本、先後手與退步複查'),
    studyTable(['版本','難度','勝／場','AI 勝率','先攻勝率','後攻勝率'],versions.map(x=>['v'+x.build,difficulties[x.level],
      x.w+'／'+x.n,ratio(x.w,x.n),ratio(x.firstWins,x.first),ratio(x.w-x.firstWins,x.n-x.first)])),
    elStudy('h3','同條件勝率變化'),
    elStudy('p','同難度與 AI 種族，比較本版與上一個有樣本的版本。按對手種族及先後手加權。可比樣本至少 12 場、下降至少 10 個百分點且超過抽樣門檻才提醒。已有採用策略時排入 512 組複查，保留現行策略。'),
    studyTable(['AI 組合','對照版','可比樣本','變化','狀態'],comparisons.map(r=>{
      const [level,race]=r.key.split('|');
      const task=data.overview.queue.find(q=>q.key===r.key&&q.trendN);
      const audit=data.overview.audits[r.key];
      const status=!r.alert?(r.n<12?'樣本不足':'未達警示門檻'):task?(task.running?'複查中':data.paused?'已暫停':'等待複查'):
        audit?.trendBuild===data.build?'已複查':'尚無已採用策略';
      return [difficulties[level]+' · '+race,'v'+r.previous,r.n,(r.delta>0?'+':'')+(r.delta*100).toFixed(1)+' 個百分點',status];
    }),'尚無可比較的跨版對局。'));
  box.append(detail);root.append(box);
}
function renderLearningOverview(data){
  const root=$('studyOverview');
  if(!root)return;
  const {queue=[],audits={},intervalDays=30}=data.overview||{};
  const policy=Object.values(data.policy).reduce((n,map)=>n+Object.keys(map).length,0);
  const done=data.history.filter(h=>!h.errors&&!h.skipped&&h.track!=='audit'&&!h.queued&&h.pairs>0);
  const applied=done.filter(h=>h.passed).length;
  const metrics=studyBox('studyMetrics');
  for(const [name,value] of [
    ['生效策略',policy+' / '+(data.lineStats?.races?.length||19)*3],
    ['流派優勢',(data.linePicks||[]).length+' 組'],
    ['完成後採用',applied+' / '+done.length],
    ['待複驗',queue.filter(q=>q.track==='repeat').length+' 項']
  ]){
    const tile=studyBox('studyMetric');
    tile.append(elStudy('span',name),elStudy('strong',value));metrics.append(tile);
  }
  const observed=done.filter(h=>h.observe);
  const note=elStudy('p','近 '+data.history.length+' 筆紀錄中，僅計已結案的正式驗證。待複驗首輪不重複計算。'+
    '正式觀察 '+observed.length+' 項 · 初選觀察 '+data.history.filter(h=>h.skipped&&h.observe).length+' 項 · 其餘略過 '+data.history.filter(h=>h.skipped&&!h.observe).length+' 項 · 中斷 '+data.history.filter(h=>h.errors).length+' 項。');
  const label=x=>difficulties[x.level]+' · '+x.race+(x.focus?' 對 '+x.focus:'');
  const repeat=queue.filter(q=>q.track==='repeat');
  const rows=repeat.map(q=>[label(q),q.label,trialChange(q.first.better-q.first.worse,q.first.pairs),
    q.running?'複驗中':data.paused?'已暫停':'等候排程']);
  const rest=queue.filter(q=>q.track!=='repeat');
  const open=root.querySelector(':scope > details')?.open||false;
  const more=elStudy('details');
  more.open=open;
  more.append(elStudy('summary','種族專項與定期複查（'+rest.length+' 項待處理）'),
    elStudy('p','採用後每 '+intervalDays+' 天與內建打法比較。勝率變化以現行策略減去內建打法計算。退步只提醒，不自動停用。'),
    studyTable(['驗證項目','對戰組合','進度'],rest.map(q=>[pathLabel(q.track),label(q),q.running?submissionState(data.active?.find(j=>j.level===q.level&&j.race===q.race))||'執行中':data.paused?'已暫停':'等候排程']),'目前沒有待處理項目。'),
    studyTable(['生效策略','上次採用或複查','勝率變化','狀態'],Object.entries(audits).map(([key,a])=>{
      const [level,race]=key.split('|');
      return [label({level,race}),full.format(a.at),a.adopted?'—':trialChange(a.net,512),a.adopted?'已採用':a.alert?'需檢視':'保留'];
    }),'尚無複查紀錄。'));
  root.replaceChildren(metrics,note);
  renderHumanResults(root,data);
  const alerts=Object.entries(audits).filter(([,a])=>a.alert);
  if(alerts.length)root.append(elStudy('strong','複查提醒 · '+alerts.map(([k])=>{const [level,race]=k.split('|');return label({level,race})}).join('、')));
  root.append(elStudy('h3','待複驗清單'),studyTable(['對戰組合','入選方案','首輪提升','進度'],rows,'目前沒有待複驗的策略。'),more);
}

function submissionState(job,now=Date.now()){
  if(!job)return '';
  const p=job.progress;
  const done=p?.stage==='trial'&&p.done===job.pairs;
  const silent=now-(p?.at||job.issued||now)>12*60000;
  if(job.stalled||silent)return done?'模擬完成，未收到簽收，待重驗':'回報中斷，待接續';
  return done?'模擬完成，等待簽收':'';
}
function validationPanel(run,add){
  const continuous=run.mode==='continuous';
  const mode=continuous?'手動連續 · 第 '+run.batch+' / 5 批':'一般驗證';
  const reasons={
    running:'執行中',time:'達 '+(continuous?180:60)+' 分鐘領取時限',
    claims:'達 '+(continuous?60:24)+' 項工作上限',trials:'達 12 項正式驗證上限',
    empty:'可領取工作已處理完畢',waiting:'仍有暫停或尚不可領取的項目',
    retry:continuous?'重試達上限，保留未完成項目':'中斷項目留待下輪重試',failure:'驗證程式異常，請查看 GitHub 日誌',
    paused:'管理員暫停',upgrade:'升版保護，等待新版接續'
  };
  add('最近一次一般或連續驗證',mode+' · v'+run.build+' · '+full.format(run.started));
  add('本批狀態',(reasons[run.reason]||'等待回報')+
    (run.capped?' · 已達 5 批，剩餘項目留待下次':run.more?' · 已要求接續下一批':''));
  add('本批已回報／已領取',run.submitted+' / '+run.claimed+' · 正式驗證 '+run.formal+' 項');
  add('本批中斷與重試','中斷 '+run.errors+' 次 · 重試 '+run.retries+' 次'+
    (run.unresolved?' · 本輪尚有 '+run.unresolved+' 項中斷未解決':''));
  if(run.isolated)add('提交被拒，保留原策略',run.isolated+' 項 · HTTP 400 · 待重新驗證');
  if(run.lastError)add('本批最近中斷',difficulties[run.lastError.level]+' · '+run.lastError.race+' · '+full.format(run.lastError.at)+(run.lastError.reason?' · '+run.lastError.reason:''));
}
function releasePanel(data){
  const root=$('releaseHealth');
  if(!root)return;
  const last=data.history?.find(h=>h.at),runner=data.lastRunner;
  const next=new Date();
  next.setUTCMinutes(37,0,0);
  next.setUTCHours(3);
  while(next.getTime()<=Date.now())next.setUTCHours(next.getUTCHours()+12);
  const jobs=data.active??data.pendingJobs??[];
  const queued=data.research?.rows.filter(r=>r.state==='queued').length||0;
  const lineWaiting=data.lineBatch?.rows.filter(r=>r.state==='queued').length||0;
  const rosterWaiting=data.rosterReview?.filter(r=>['queued','retry','repeat','alert'].includes(r.state)).length||0;
  const decisionWaiting=data.decisionReview?.filter(r=>['queued','retry','repeat'].includes(r.state)).length||0;
  const notices=jobs.map(job=>submissionState(job));
  const live=jobs.filter((job,i)=>!notices[i]);
  const state=data.paused?'管理員已暫停':live.length?'正在驗證':notices.find(Boolean)||(
    data.validation?.isolated?'部分提交被拒，待重驗':data.versionPause?'上輪因版本更新暫停驗證，等待新版接續':data.deferred?'驗證延後，請核對版本':
    data.validation?.more?'等待下一批連續驗證':
    (rosterWaiting||decisionWaiting||lineWaiting&&!data.lineBatch.paused||queued&&!data.research?.batch?.paused)?'等待驗證':
    lineWaiting?'流派批次已暫停':queued?'研究批次已暫停':'目前沒有執行中的驗證');
  const cards=elStudy('div');cards.className='release-grid';
  const add=(name,value)=>{
    const box=elStudy('div');box.append(elStudy('small',name),elStudy('strong',value));cards.append(box);
  };
  add('房間 Worker','v'+data.build+' · 策略 '+data.revision);
  add('驗證狀態',state);
  add('最近驗證程式連線',runner?full.format(runner.at)+' · v'+runner.build:'尚無連線紀錄');
  const failed=last?.screen?.reduce((sum,row)=>sum+(row.errors||0),0);
  const outcome=failed?'初選中斷 · '+failed+' 組出錯，未進正式驗證':
    last?.errors?'驗證中斷，保留原策略':screenOnly(last||{})||'已完成';
  add('最近回報',last?[full.format(last.at),last.race,outcome].filter(Boolean).join(' · '):'尚無驗證紀錄');
  add('下次預定排程',full.format(next));
  add('執行中組合',String(live.length));
  jobs.forEach((job,i)=>{if(notices[i])add(difficulties[job.level]+' · '+job.race,notices[i])});
  add('研究批次排隊中',String(queued));
  if(data.lineBatch)add('流派批次排隊中',String(lineWaiting));
  if(data.rosterReview)add('玩家配牌待驗證或複查',String(rosterWaiting));
  if(data.decisionReview)add('戰術性格待初選、複驗或重試',String(decisionWaiting));
  if(data.validation)validationPanel(data.validation,add);
  const openGroups=[...(data.rosterReview||[]),...(data.decisionReview||[])]
    .filter(t=>['queued','alert','retry','repeat','running'].includes(t.state)).length;
  validationSpeed(data.validation,openGroups,add);
  root.replaceChildren(cards);
}
function validationSpeed(run,remaining,add,now=Date.now()){
  if(!run?.parallel)return;
  const elapsed=Math.max(0,(run.reason==='running'?now:run.at)-run.started);
  const completed=run.studyClosed||0,hours=elapsed/3600000;
  const speed=hours?completed/hours:0;
  const duration=ms=>Math.max(1,Math.ceil(ms/60000))+' 分鐘';
  add('驗證分工',run.workers+' / 2 執行中 · '+run.finished+' 已結束');
  add('配牌與戰術性格未結案',remaining+' 組（含執行中與複驗）');
  add('本批每小時結案',speed?speed.toFixed(1)+' 組 · 已結案 '+completed+' 組':'等待首筆結案');
  add('平均每結案一組所需時間',speed?duration(elapsed/completed):'等待首筆結案');
  add('預估剩餘運算時間',remaining===0?'已結案':completed>=3&&speed?
    (remaining/speed).toFixed(1)+' 小時（按本批速度，不含排隊及停機）':'累計 3 組結案後估算');
}
async function checkReleaseHealth(){
  const data=studyData,button=$('releaseCheck'),result=$('releaseResult');
  if(!data||!button)return;
  button.disabled=true;
  result.textContent='正在讀取首頁、快取版本及公開學習服務…';
  const get=async path=>{
    const res=await fetch(path,{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(20000)});
    if(!res.ok)throw Error(path+' 讀取失敗（'+res.status+'）');
    return path==='/'?res.text():path==='/sw.js'?res.text():res.json();
  };
  try{
    const [html,sw,policy]=await Promise.all([get('/'),get('/sw.js'),get('/api/learning')]);
    if(studyData!==data)return;
    const version=Number(html.match(/<meta name="xtcg-build" content="(\d+)"/)?.[1]);
    const cache=html.match(/<meta name="xtcg-cache" content="([\w-]+)"/)?.[1];
    const workerCache=sw.match(/const CACHE = '([\w-]+)'/)?.[1];
    const ok=version===data.build&&policy.build===version&&!!cache&&cache===workerCache;
    const runner=data.lastRunner;
    const detail=runner?.build===version?'最近連線的驗證程式版本一致。':'尚未確認這一版的驗證程式連線。';
    result.textContent=(ok?'網站版本一致。':'請核對發布檔。')+'首頁 '+(version?'v'+version:'版本不明')+' · 快取 '+(cache&&cache===workerCache?'一致':'待確認')+
      ' · 學習服務 v'+policy.build+' · Worker v'+data.build+'。'+detail;
    result.dataset.state=ok?'ok':'warn';
  }catch(error){
    if(studyData===data){result.dataset.state='warn';result.textContent='無法完成檢查。'+error.message}
  }finally{button.disabled=false}
}
if($('releaseCheck'))$('releaseCheck').onclick=checkReleaseHealth;
function renderStudyStatus(data){
    releasePanel(data);
    renderLearningOverview(data);
    renderLineBatch(data);
    renderDecisionReview(data);
  renderRosterReview(data);
    renderLineStats(data);
    const jobs=data.pendingJobs??(data.pending?[data.pending]:[]);
    const status=data.paused?'驗證已暫停':jobs.length?(data.active?'驗證工作 · ':'待驗證 · ')+jobs.map(job=>difficulties[job.level]+' '+job.race).join('、'):data.versionPause?'上輪因版本更新暫停驗證，等待新版接續':'開放驗證';
    text('studyState','v'+data.build+' · 策略版次 '+data.revision+' · '+status);
}
function renderStudyPolicy(data){
    text('studyPause',data.paused?'恢復驗證':'暫停驗證');
    $('studyRollback').disabled=!data.canRollback;
    const policies=Object.entries(data.policy).flatMap(([level,map])=>Object.entries(map).map(([race,r])=>[
      difficulties[level],race,r.attack+'%'+(r.tempo==='reserve'?' · 資源保留':r.tempo?' · 落後追分':''),r.keep.join('、'),[...r.play,...(r.catRelay?['雙線接力與復活順序']:[])].join('、'),[...r.pairs.map(p=>p.join(' → ')),...(r.chains||[]).map(p=>'跨回合 '+p.join(' → '))].join('、'),r.protect.join('、'),r.catBudget?'平價版主牌與備牌':[...r.include,...(r.research?[({single:'單換',double:'雙換',core:'連動'})[r.research.kind]+'候選 '+r.research.pool.join('、')]:[])].join('、'),
      (r.spells||[]).join('、'),(r.counters||[]).map(p=>p.join(' → ')).join('、')]));
    $('studyDisable').disabled=!policies.length&&!data.linePicks?.length;
    $('studyExport').disabled=!data.reports.length;
    $('studyPolicy').replaceChildren(studyTable(['難度','種族','進攻調整','留牌','優先出牌','順序','保護','組牌候選','施法','敵方魔法 → 反制'],policies,'尚未有通過驗證的策略，目前使用遊戲內建設定。'));
    renderPolicyDetails(data.policy);
    renderHistory(data.history,data.videos);
}
async function loadStudy(action){
  if(!token||$('learning').hidden||importingHistory)return;
  stopReplay();stopWatch();
  studyRequest?.abort();
  const ctl=studyRequest=new AbortController();
  $('studyLoaded').hidden=true;$('studyReplay').replaceChildren();
  text('studyState','');text('studyMessage','正在讀取戰況…');
  $('studyReceipt').hidden=true;
  try{
    if(action==='importHistory'){
      importingHistory=true;updateControls();
      await importHistory(ctl);
    }else if(action)await studyApi({action,build:studyData.build,revision:studyData.revision},ctl);
    if(ctl!==studyRequest)return;
    // The first page is merged with later pages before the UI sorts or filters.
    // Keep coaching separate from the original reports used for JSON export.
    let data;
    const byReport=new WeakMap();
    await studyPages('dashboard',ctl,page=>{
      if(Array.isArray(page.coaching)&&page.coaching.length===page.reports.length){
        for(const [i,r] of page.reports.entries())if(page.coaching[i]&&r.source!=='review')
          byReport.set(r,page.coaching[i]);
      }
      if(!data)data=page;
      else{
        if(page.revision!==data.revision||page.build!==data.build)throw Error('策略已更新');
        data.reports.push(...page.reports);
      }
      text('studyMessage','正在載入 '+data.reports.length+' / '+data.total);
    });
    if(ctl!==studyRequest)return;
    data.manual=[];data.eligible=0;
    let warning='';
    if(data.manualHistory===true){
      try{await loadManualHistory(data,ctl)}
      catch{warning='手動回報讀取失敗，目前只顯示學習資料。請重新整理。'}
    }else{
      warning='請更新房間 Worker 與回報後台以查看跨版本手動戰況。';
    }
    if(ctl!==studyRequest)return;
    data.coaching=byReport;
    studyData=data;
    if($('releaseResult'))text('releaseResult','');
    renderStudyStatus(data);
    const legacy=data.reports.filter(r=>r.source==='legacy').length;
    text('studyMessage','學習資料 '+data.reports.length+' 場（匿名 '+(data.reports.length-legacy)+'、舊版手動 '+legacy+'）。'+
      (warning||'另有 '+data.manual.length+' 場手動回報僅供分析。')+
      (data.skipped?'有 '+data.skipped+' 份附件無法核對，已略過。':''));
    $('studyImportBox').hidden=!data.eligible;
    text('studyEligible',data.eligible+' 份舊版回報可補入學習中心');
    renderStudyPolicy(data);
    const combined=data.reports.concat(data.manual);
    coreEditor(data);renderProgress(data);renderSelection(data);renderResearch(data);renderPriorities(data);
    studyOptions('studyRace','全部種族',[...new Set(combined.flatMap(r=>r.decks.map(d=>d.race)))].sort());
    studyOptions('studyBuild','全部版本',[...new Set([data.build,...combined.map(r=>r.build)])].sort((a,b)=>b-a),n=>'v'+n);
    renderStudy();$('studyLoaded').hidden=false;
    if(data.stamp)startWatch(data);
  }catch(e){
    if(studyRequest===ctl){
      text('studyMessage',e.message+'。');
      const retry=elStudy('button','重新讀取學習中心');
      retry.onclick=()=>loadStudy();
      $('studyMessage').append(' ',retry);
    }
  }finally{
    if(ctl===studyRequest){
      studyRequest=null;
      importingHistory=false;updateControls();
    }
  }
}
function ratio(n,d){return d&&Number.isFinite(n)?(100*n/d).toFixed(1)+'%':'—'}
function elStudy(tag,label=''){const node=document.createElement(tag);node.textContent=label;return node}
function studyTable(headers,rows,empty='此條件尚無戰況。'){
  if(!rows.length)return elStudy('p',empty);
  const wrap=document.createElement('div'),table=document.createElement('table');
  wrap.className='studyScroll';wrap.tabIndex=0;
  const head=table.createTHead().insertRow();
  for(const name of headers)head.append(elStudy('th',name));
  const body=table.createTBody();
  for(const row of rows){
    const tr=body.insertRow();
    for(const value of row)tr.insertCell().textContent=value===''?'—':String(value);
  }
  wrap.append(table);return wrap;
}
function studyBox(css){
  const div=elStudy('div');div.className=css;return div;
}
function studySelect(id,label,entries,container){
  const wrap=elStudy('label',label),select=elStudy('select');
  select.id=id;
  for(const [value,title] of entries)select.append(new Option(title,value));
  wrap.append(select);container.append(wrap);
  return select;
}
function renderPolicyDetails(policy){
  const rules=[],matchups=[];
  const pairs=list=>(list||[]).map(pair=>pair.join(' → ')).join('、');
  for(const [level,map] of Object.entries(policy))for(const [race,rule] of Object.entries(map)){
    const heading=[difficulties[level],race];
    if(rule.avoid?.length||rule.caution?.length||rule.chains?.length||rule.replayTargets?.length)
      rules.push([...heading,pairs(rule.avoid),pairs(rule.caution),pairs(rule.chains),pairs(rule.replayTargets)]);
    for(const m of rule.matchups||[])matchups.push([...heading,m.race,m.attack+'%',m.play.join('、'),m.spells.join('、'),m.protect.join('、'),(m.answers||[]).join('、'),m.reserve||'']);
  }
  const target=$('studyPolicy');
  if(rules.length)target.append(elStudy('h3','失敗經驗與跨回合搭配'),
    studyTable(['難度','種族','慎攻目標','我方魔法 → 敵方反制','跨回合連動','敗局重演優先目標'],rules));
  if(matchups.length)target.append(elStudy('h3','已採用的種族對策'),
    studyTable(['難度','種族','敵方種族','進攻調整','優先出牌','施法','保護','組牌推薦','優先保留'],matchups));
}
const studyLevels=['easy','normal','hard'];
const validationPaths={
    rescreen:['跨版重評','保留舊候選，使用新版本重新初選與配對，不合併跨版勝場。'],
  roster:['玩家配牌','依完整主牌與玩家連動分別驗證，通過後才套用。'],
    decision:['戰術分組','各族流派、難度及開局性格獨立比較。只採用通過正式配對檢定的組合。'],
  line:['流派自動優化','玩家主牌組與出牌連動產生候選，和各流派輪換先後手，通過獨立驗證才加入。'],
  league:['四組對練','最多四套候選牌組，對戰 19 族的第一派、第二派及搶攻、守勢對照組。初選 304 組，正式配對重新抽取開局。'],
  explore:['組牌探索','普通、困難可試驗冷門卡、費用配置、連動及局勢戰術。'],
  weak:['弱勢補強','最近一次完整的一般驗證中，現行打法勝率低於五成，優先嘗試新方案。'],
  audit:['定期複查','以現行策略對照內建打法，只提醒退步。'],
  focus:['種族專項','針對單一對手驗證，其他種族須維持相同行動與組牌。'],
  repeat:['第二輪複驗','固定原方案，另測 512 組，再合併首輪結果。'],
  human:['真人勝負對照','同族至少 12 場，最近的樣本中至少 3 份勝、3 份未勝。用來比較打法出現率。'],
  pilot:['小樣本試驗','全勝也能學習。至少 3 場，其中兩場不同勝局有此難度可用的相同打法。有未勝樣本時，該打法須在勝局更常出現。'],
  defense:['AI 失利檢討','同一種族及難度至少有 3 場 AI 對真人的紀錄，並找到可調整的防守或反制方式。'],
  video:['影片與攻略研究','依玩家攻略、對戰片段、公開標題和作者說明提出組牌與打法假設，以電腦配對對戰驗證。'],
  waiting:['繼續收集','目前缺少可比較的戰況或反覆出現的線索。']
};
function pathLabel(track){return validationPaths[track]?.[0]||''}
function screenState(option){
  if(option.errors)return 'error';
  // Pre-v115 reports have no observations. Equal win totals alone say
  // nothing about whether the two strategies took different actions.
  if(!Number.isInteger(option.changedDeck)||!Number.isInteger(option.changedActions))return 'legacy';
  return option.changedDeck||option.changedActions?'changed':'unchanged';
}
function screenOnly(h){
  if(h.skipped)return h.observe?'初選觀察':'略過';
  if(h.follow?.errors)return '加測中斷';
  if(h.screen?.some(o=>o.errors))return '初選中斷';
  return '';
}
function trialChange(net,pairs){
  return pairs?(net>0?'+':'')+(100*net/pairs).toFixed(2)+' 個百分點':'—';
}
function completeTrial(h){
  // Only the independent comparison contributes to the pooled win rates.
  // Earlier records may lack screening or pair counts. Never infer missing wins.
  return (h.track==='repeat'?h.pairs===1024:h.screen?.length&&h.pairs===512)&&!screenOnly(h)&&h.errors===0&&typeof h.passed==='boolean'&&
    [h.baseWins,h.candidateWins,h.better,h.worse,h.same].every(n=>Number.isInteger(n)&&n>=0&&n<=h.pairs)&&
    h.better+h.worse+h.same===h.pairs&&h.candidateWins-h.baseWins===h.better-h.worse&&
    h.baseWins>=h.worse&&h.baseWins<=h.worse+h.same;
}
function renderDifficultyComparison(root,history,build){
  root.replaceChildren();
  if(!Number.isInteger(build))return;
  const eligible=history.filter(h=>h.build===build&&!h.focus&&!h.queued&&completeTrial(h));
  const cards=studyBox('trialByLevel');
  for(const level of studyLevels){
    const group=eligible.filter(h=>h.level===level),box=studyBox('trialLevel');
    box.dataset.level=level;
    cards.append(box);
    const heading=elStudy('h4',difficulties[level]);
    box.append(heading);
    if(!group.length){
      box.append(elStudy('span','尚無完整的正式驗證'));
      continue;
    }
    const sum=key=>group.reduce((n,h)=>n+h[key],0);
    const pairs=sum('pairs'),net=sum('better')-sum('worse');
    const lift=elStudy('strong',trialChange(net,pairs));
    lift.dataset.trend=net>0?'up':net<0?'down':'flat';
    heading.append(lift);
    const rate=key=>(100*sum(key)/pairs).toFixed(2)+'%';
    const races=new Set(group.map(h=>h.race)).size;
    box.append(elStudy('b','原策略 '+rate('baseWins')+' → 候選 '+rate('candidateWins')),
      elStudy('span','轉勝 '+sum('better')+' 組 · 轉敗 '+sum('worse')+' 組'),
      elStudy('span',races+' 族 · '+pairs.toLocaleString('en-US')+' 組配對 · 通過 '+group.filter(h=>h.passed).length+' / '+group.length+' 項'));
  }
  root.append(elStudy('h3','v'+build+' 三種難度的自我對戰'),cards,
    elStudy('p','僅統計紀錄中同版本、完成一般驗證的策略（複驗合併兩輪，排除待複驗首輪、專項與定期複查），含未通過的方案。勝率用各難度的正式配對總數計算。對手與牌組不同，請比較同一難度的前後變化，實際對玩家的勝率另看戰況分析。'));
}
function renderScreen(h,detail){
  const screen=studyBox('trialOptions');
  for(const [index,option] of h.screen.entries()){
    const row=studyBox('trialOption'),state=screenState(option);
    row.dataset.state=state;
    const alias=Number.isInteger(option.aliasOf)&&option.aliasOf>=0&&option.aliasOf<index&&state!=='error'
      ?h.screen[option.aliasOf]:null;
    if(alias)row.dataset.aliasOf=String(option.aliasOf);
    const chosen=!h.skipped&&option.label===h.variant;
    if(chosen)row.dataset.chosen='true';
    const prefix=chosen?'入選 · ':state==='error'?'中斷 · ':state==='unchanged'?'略過 · ':alias?'重複 · ':'';
    row.append(elStudy('b',prefix+option.label));
    for(const note of option.notes||[])row.append(elStudy('span',note));
    if(state==='changed'&&!chosen&&!alias)row.append(elStudy('span',h.screen.some(o=>o.errors)?'同批試驗中斷':h.followLabel===option.label?'進入加測':h.skipped&&h.observe?'初選觀察':'初選綜合排名未入選'));
    if(state==='error'){
      row.append(elStudy('span','初選中斷 · '+option.errors+' 組出錯'));
    }else{
      row.append(elStudy('span',option.pairs+' 組 · '+option.baseWins+' 勝 → '+option.candidateWins+' 勝'));
      if(state!=='legacy'){
        const evidence=elStudy('span','組牌改變 '+option.changedDeck+' 組 · 操作改變 '+option.changedActions+' 組');
        evidence.className='trialEvidence';
        row.append(evidence);
      }
      if(Number.isInteger(option.better)&&Number.isInteger(option.worse)){
        const swings=elStudy('span','轉勝 '+option.better+' 組 · 轉敗 '+option.worse+' 組');
        swings.className='trialSwings';
        row.append(swings);
      }
      if([option.affectedRaces,option.improvedRaces,option.regressedRaces].every(Number.isInteger)){
        const breadth=elStudy('span','對 '+option.affectedRaces+' 族有變化 · 勝場增加 '+option.improvedRaces+' 族 · 減少 '+option.regressedRaces+' 族');
        breadth.className='trialCoverage';
        row.append(breadth);
      }
      if(alias){
        const same=elStudy('span','本批組牌與操作均同「'+alias.label+'」，不重複入選。');
        same.className='trialAlias';
        row.append(same);
      }
    }
    screen.append(row);
  }
  const note=h.screen.some(o=>o.errors)?'有方案未完成，這批初選不送交正式驗證。':
    h.screen.some(o=>screenState(o)==='legacy')?'這批初選未記錄組牌與操作的變化。':
    '每組比較同樣條件下的兩場對戰。組牌和操作都沒變的方案會略過，同一組可同時有兩種變化。';
  detail.append(elStudy('p','初選 · '+note+'初選勝場不計入正式驗證。'),screen);
}
function isVideoTrial(h,v){
  return h.videoKey===[v.id,v.revision,h.level,v.race].join('|');
}
function renderPairingCoverage(parent,h){
  const items=[['初選',h.screenCoverage],[h.firstId?'本輪複驗':'正式驗證',h.coverage]];
  for(const [phase,c] of items){
    if(!c?.total)continue;
    const card=studyBox('pairCoverage'),bar=elStudy('progress');
    bar.max=c.total;bar.value=c.covered;bar.setAttribute('aria-label',phase+'流派搭配涵蓋率');
    card.append(elStudy('b',phase+'涵蓋率 '+(100*c.covered/c.total).toFixed(1)+'%'),
      elStudy('span',c.covered+' / '+c.total+' 種搭配'),bar,
      elStudy('small',c.races+' 族對手 · '+c.pairs+' 組配對 · 每種皆測先後手'+
        (c.covered<c.total?' · 尚缺 '+(c.total-c.covered)+' 種':'')));
    parent.append(card);
  }
  if(h.follow){
    const f=h.follow;
    parent.append(elStudy('p',f.errors?'初選加測中斷，未送正式驗證。':
      (h.followLabel||'候選方案')+'另加測 '+f.pairs+' 組 · '+f.baseWins+' → '+f.candidateWins+' 勝。涵蓋率含加測，勝場不併入正式驗證。'));
  }
}
function renderHistory(history,videos=[]){
  const topic=h=>h.decisionGroup||(h.videoKey&&videos.find(v=>isVideoTrial(h,v))?.topic);
  const root=$('studyHistory');
  root.replaceChildren();
  if(history.length){
    const panel=studyBox('trialPanel'),detail=studyBox('trialDetail'),summary=studyBox('trialSummary');
    const select=studySelect('trialSelect','查看初選與驗證結果',history.map((h,i)=>[
      String(i),[h.race,h.focus&&'對 '+h.focus,h.track==='audit'&&'定期複查',h.track==='repeat'&&'複驗',h.selected&&'指定',h.batchId&&'批次',topic(h),difficulties[h.level],screenOnly(h),h.build&&'v'+h.build,full.format(h.at)].filter(Boolean).join(' · ')
    ]),panel);
    detail.setAttribute('aria-live','polite');
    summary.setAttribute('aria-live','polite');
    function show(){
      const h=history[select.selectedIndex];
      renderDifficultyComparison(summary,history,h.build);
      detail.replaceChildren();
      const title=[pathLabel(h.track),topic(h),h.variant].filter(Boolean).join(' · ');
      if(title)detail.append(elStudy('h3',title));
      if(h.trendN)detail.append(elStudy('p','真人勝率退步複查 · 可比樣本 '+h.trendN+' 場，保留現行策略。'));
      if(h.mix){
        detail.append(elStudy('h3','混合對戰驗證'),elStudy('p','以公開操作的彙總偏好模仿 '+h.mix.races+' 族玩家。歷史策略採用'+(h.mix.build?' v'+h.mix.build:'當前')+' 的設定，雙方均按當版規則對戰。缺少樣本時沿用現行對手。'));
        const counts=[['初選',h.mixedScreen],['正式',h.mixedTrial]].filter(([,v])=>v);
        if(counts.length)detail.append(studyTable(['配對','真人模仿','現行','歷史','進攻壓力'],counts.map(([t,v])=>[t,v.human,v.current,v.history,v.pressure])));
      }
      if(h.replay)detail.append(elStudy('p','模擬敗局重演 · 初選前 24 組中，從第 3 回合起改選第一次可攻擊的戰術。重演 '+h.replay.tested+' 場，轉勝 '+h.replay.rescued+' 場，中斷 '+h.replay.errors+' 場。只供檢討，不計驗證勝場。'));
      renderPairingCoverage(detail,h);
      if(Array.isArray(h.screen)&&h.screen.length)renderScreen(h,detail);
      if(screenOnly(h)){
        const notice=elStudy('strong',h.reason);
        notice.dataset[h.skipped?'skipped':'failed']='true';
        detail.append(notice);
        return;
      }
      const net=h.candidateWins-h.baseWins;
      const change=trialChange(net,h.pairs);
      const verdict=elStudy('strong','正式驗證 · '+(h.pairs??'—')+' 組 · '+h.reason);
      if(h.controlPairs)detail.append(elStudy('p','其他 18 族共 144 組，未觀察到組牌或操作改變。'));
      if(h.firstId)detail.append(elStudy('p','已合併首輪第 '+h.firstId+' 次紀錄與本輪 512 組。'));
      if(h.track==='audit'&&h.pairs){detail.append(verdict,elStudy('p','現行策略 '+h.baseWins+' 勝 · 內建打法 '+h.candidateWins+' 勝'));return}
      if(h.passed===false&&!h.queued)verdict.dataset.failed='true';
      detail.append(verdict);
      if(h.pairs){
        if(![h.baseWins,h.candidateWins,h.better,h.worse].every(Number.isInteger)){
          detail.append(elStudy('p','此筆紀錄缺少完整勝負資料，未納入同版本統計。'));
          return;
        }
        detail.append(elStudy('div','原策略 '+h.baseWins+' 勝 → 新策略 '+h.candidateWins+' 勝，勝率變化 '+change));
        const needed=Math.ceil(.02*h.pairs)-net;
        if(h.pairs===512&&!h.errors&&h.passed===false&&needed>0)
          detail.append(elStudy('div','還差 '+needed+' 勝才達到 2 個百分點的提升幅度。即使達到也須通過配對檢定。'));
        const same=h.pairs-h.better-h.worse;
        const bar=studyBox('trialBar');
        bar.setAttribute('aria-hidden','true');
        for(const n of [h.better,same,h.worse]){
          const part=elStudy('span');part.style.flexGrow=n;bar.append(part);
        }
        detail.append(bar,coachMetrics([['轉勝',h.better],['勝負相同',same],['轉敗',h.worse]]),
          elStudy('p','原本落敗、改用新策略後獲勝算一次轉勝，反過來算轉敗。勝負相同的兩局仍可能採取不同操作。'));
      }
    }
    select.onchange=show;show();
    panel.append(detail,summary);root.append(panel,elStudy('h3','歷次初選與正式驗證'));
  }
  root.append(studyTable(['台灣時間','遊戲版本','難度','種族','正式組數','原勝率','新勝率','轉勝／轉敗','錯誤','結果'],
    history.map(h=>[full.format(h.at),h.build?'v'+h.build:'—',difficulties[h.level],h.race,screenOnly(h)||h.pairs,
      ratio(h.baseWins,h.pairs),ratio(h.candidateWins,h.pairs),h.pairs&&[h.better,h.worse].every(Number.isInteger)?h.better+'／'+h.worse:'—',
      screenOnly(h)&&!h.skipped?'初選異常':h.errors,h.reason]),'尚無驗證紀錄。'));
}
// A race can qualify through different evidence at each difficulty. Always
// use the Worker's attribution, never aggregate the three AI sample counts.
function progressPaths(list,select){
  const wrap=studyBox('progressPaths'),header=studyBox('pathHeader'),tabs=studyBox('coachTabs');
  const boxes=studyBox('pathGroups');
  boxes.setAttribute('aria-live','polite');
  tabs.setAttribute('role','group');tabs.setAttribute('aria-label','查看各難度的驗證依據');
  header.append(elStudy('h3','依學習途徑找種族'),tabs);
  wrap.append(header,elStudy('p','切換難度查看分組，點選種族可比較三種難度。'),boxes);
  function highlight(){
    for(const b of boxes.querySelectorAll('button'))b.setAttribute('aria-pressed',String(select.value===b.value));
  }
  function display(level){
    select.dataset.level=level;
    for(const tab of tabs.children)tab.setAttribute('aria-pressed',String(tab.value===level));
    boxes.replaceChildren();
    for(const [key,[title,help]] of Object.entries(validationPaths)){
      const group=studyBox('pathGroup'),chips=studyBox('pathRaces');
      const matches=list.filter(r=>r.paths[level]===key);
      if(key==='video'&&!matches.length)continue;
      group.dataset.track=key;
      group.append(elStudy('strong',title+' · '+matches.length+' 族'),elStudy('small',help));
      for(const entry of matches){
        const chip=elStudy('button',entry.race);
        chip.type='button';chip.value=entry.race;
        chip.onclick=()=>{
          select.value=entry.race;select.dispatchEvent(new Event('change'));
          select.focus({preventScroll:true});select.scrollIntoView({block:'start'});
        };
        chips.append(chip);
      }
      group.append(chips);boxes.append(group);
    }
    highlight();
  }
  for(const level of studyLevels){
    const tab=elStudy('button',difficulties[level]);
    tab.type='button';tab.value=level;tab.onclick=()=>display(level);tabs.append(tab);
  }
  select.addEventListener('change',highlight);
  display(select.dataset.level||'easy');
  return wrap;
}
const progressLabels={insufficient:'收集線索',ready:'可排程',waiting:'等待新資料',pending:'驗證中',unchanged:'無新策略',paused:'已暫停'};
function learningRow(data,r,level){
  const info=r.levels[level],job=data.active?.find(j=>j.race===r.race&&j.level===level);
  const last=data.history.find(h=>h.race===r.race&&h.level===level)||info.previous;
  const stage=job?.progress?.stage;
  const status=submissionState(job)||(job?(stage==='screen'?'初選中':stage==='extend'?'初選加測中':stage==='trial'?'正式驗證中':'已領取'):progressLabels[info.state]||'待確認');
  return {job,info,last,status,route:pathLabel(job?.track||r.paths?.[level])};
}
function verdictLabel(h){
  if(!h)return '尚無紀錄';
  if(h.blocked)return '影響其他種族';
  if(h.queued)return '轉入複驗';
  if(h.track==='audit'&&!h.errors)return h.alert?'需檢視':'已複查';
  if(h.skipped)return h.observe?'觀察':'略過';
  if(h.errors||screenOnly(h))return '中斷';
  return h.passed===true?'通過':h.passed===false?'未採用':'未記錄';
}
function candidateList(title,options,selected){
  const list=elStudy('details');
  list.className='candidateList';
  list.append(elStudy('summary',title+' · '+options.length+' 案'));
  for(const [i,o] of options.entries()){
    const name=elStudy('b',(selected===i?'入選 · ':'')+o.label);
    list.append(name);
    if(Number.isInteger(o.pairs)){
      const alias=Number.isInteger(o.aliasOf)&&o.aliasOf>=0&&o.aliasOf<i;
      const cause=o.errors?'初選中斷':screenState(o)==='unchanged'?'組牌與操作未改變':
        alias?'與「'+options[o.aliasOf].label+'」重複':selected===i?'已進入正式驗證':
        options.some(row=>row.errors)?'同批初選中斷':selected>=0?'初選綜合排名未入選':'未入選';
      list.append(elStudy('div',cause+' · 初選 '+o.pairs+' 組'));
    }
    if(o.notes?.length)for(const note of o.notes)list.append(elStudy('div',note));
    else list.append(elStudy('div',o.notes?'未記錄具體差異':'舊紀錄沒有策略明細'));
  }
  return list;
}
function paintLive(node,job){
  node.replaceChildren();
  const p=job.progress,formal=p?.stage==='trial';
  if(!p){
    node.append(elStudy('div',job.direct?'已領取工作，等待正式驗證回報。':'已領取工作，等待初選回報。'));
  }else{
    const total=formal?job.pairs:job.screenPairs;
    const progress=elStudy('progress');
    progress.max=total;progress.value=p.done;
    const phase=submissionState(job)||(formal?'正式驗證':p.stage==='extend'?'初選加測':'初選');
    progress.setAttribute('aria-label',job.race+difficulties[job.level]+phase);
    node.append(elStudy('b',phase+' · '+p.done+' / '+total+' 組'),progress,
      elStudy('div',formal||p.stage==='extend'?'入選 · '+job.options[p.variant]?.label:job.selectionId?'只測指定方案':'各方案使用同一組對局比較'));
  }
  const time=p?.at||job.issued;
  if(time){
    const stale=Date.now()-time>180000;
    const note=elStudy('small',(stale?'進度待更新 · ':'上次回報 · ')+full.format(time));
    note.dataset.stale=String(stale);
    node.append(note);
  }
}
function addLearningCard(data,r,level,card){
  const {info,last,job,status,route}=learningRow(data,r,level);
  const badge=elStudy('span',status);
  badge.dataset.progress=info.state;
  card.dataset.level=level;
  card.tabIndex=-1;
  card.append(elStudy('strong',difficulties[level]),badge);
  if(route){
    const line=studyBox('routeLine');
    line.append(elStudy('b',route),document.createTextNode(' · AI 對真人 '+(r.aiGames?.[level]??'—')+' 場'));
    card.append(line);
  }
  const reason=info.reason.replace(/(?:上次(?:驗證|初選) · .*|尚無驗證紀錄)$/u,'');
  if(job){
    const live=studyBox('liveTrial');
    paintLive(live,job);card.append(live);
  }else if(reason)card.append(elStudy('p',reason));
  const options=job?.options||info.options;
  if(options?.length){
    const names=elStudy('div',options.map(o=>o.label).join('、'));names.className='candidateSummary';
    card.append(names,candidateList(job?'本輪候選策略':'候選策略預覽',options,job?.progress?.variant));
  }else if(!job)card.append(elStudy('div',info.state==='pending'?'舊版未記錄本輪候選':'目前沒有待驗證的候選'));
  card.append(elStudy('small',data.policy[level]?.[r.race]?'使用已驗證策略':'使用內建策略'));
  const prev=studyBox('lastTrial');
  card.append(prev);
  if(!last){prev.append(elStudy('div','尚無驗證紀錄'));return}
  const stage=screenOnly(last)?'上次初選':'上次驗證';
  const verdict=elStudy('b',verdictLabel(last));
  verdict.dataset.result=last.passed?'pass':'hold';
  const heading=elStudy('div',stage+(last.build?' · v'+last.build:'')+'　');
  heading.append(verdict);
  prev.append(heading);
  if(last.at)prev.append(elStudy('time',full.format(last.at)));
  const label=[pathLabel(last.track),last.variant].filter(Boolean).join(' · ');
  if(label)prev.append(elStudy('div',label));
  if(!screenOnly(last)&&last.pairs&&Number.isInteger(last.baseWins)&&Number.isInteger(last.candidateWins)){
    prev.append(elStudy('div',last.pairs+' 組 · '+ratio(last.baseWins,last.pairs)+' → '+ratio(last.candidateWins,last.pairs)));
    if(completeTrial(last))prev.append(elStudy('div','勝率變化 '+trialChange(last.candidateWins-last.baseWins,last.pairs)));
  }
  prev.append(elStudy('p',(last.passed?'通過依據':last.errors||screenOnly(last)?'原因':'未採用原因')+' · '+(last.reason||'舊紀錄未保存原因')));
  if(completeTrial(last)&&!last.queued&&!last.passed&&/勝率提升未達|改善證據不足/.test(last.reason)){
    const need=Math.ceil(.02*last.pairs)-(last.candidateWins-last.baseWins);
    prev.append(elStudy('div',need>0?'達到提升門檻還差 '+need+' 勝':'已達勝率門檻，配對結果仍未達統計要求。'));
  }
  if(last.screen?.length){
    prev.append(candidateList('上次候選策略',last.screen,last.screen.findIndex(o=>o.label===last.variant)));
  }
  if(!data.history.includes(last))return;
  const view=elStudy('button','查看'+stage);
  view.type='button';view.setAttribute('aria-label','查看'+r.race+difficulties[level]+stage);
  view.onclick=()=>{
    const select=$('trialSelect');
    select.selectedIndex=data.history.indexOf(last);
    select.dispatchEvent(new Event('change'));
    select.focus({preventScroll:true});select.scrollIntoView({block:'start'});
  };
  prev.append(view);
}
function raceGrid(data,list,select,detail){
  const matrix=elStudy('details'),table=elStudy('table');
  matrix.className='raceGrid';
  matrix.append(elStudy('summary','所有種族與難度 · '+list.length*studyLevels.length+' 組'),
    elStudy('p','每格依序顯示學習途徑、目前進度與上次結果。點選格子查看候選內容。'));
  const head=table.createTHead().insertRow(),body=table.createTBody();
  for(const name of ['種族',...studyLevels.map(l=>difficulties[l])])head.append(elStudy('th',name));
  for(const r of list){
    const row=body.insertRow(),th=elStudy('th',r.race);
    th.scope='row';row.append(th);
    for(const level of studyLevels){
      const {info,status,last,route}=learningRow(data,r,level),b=elStudy('button');
      b.type='button';b.dataset.progress=info.state;
      b.append(elStudy('span',route),elStudy('b',status),elStudy('small',verdictLabel(last)));
      b.setAttribute('aria-label',[r.race,difficulties[level],route,status,'上次'+verdictLabel(last)].join(' '));
      b.onclick=()=>{
        select.value=r.race;select.dispatchEvent(new Event('change'));
        const card=detail.querySelector('[data-level="'+level+'"]');
        card.focus({preventScroll:true});card.scrollIntoView({block:'center'});
      };
      row.insertCell().append(b);
    }
  }
  matrix.append(table);return matrix;
}
// The UI submits identifiers only. The learner resolves and validates the
// exact revision and legal arm against its current policy.
const researchModes={all:'全部未驗證主題',priority:'優先驗證高潛力主題',play:'只驗證打法',deck:'只驗證組牌',smart:'智慧重評舊版研究',review:'重新評估舊版研究（全部方案）'};
const researchStates={waiting:'待驗證',queued:'已排隊',selected:'指定驗證',running:'驗證中',repeat:'待複驗',passed:'已採用',rejected:'未通過',unchanged:'無變化',skipped:'無變化',cancelled:'已取消',retest:'待複驗'};
const researchSources={table:'實體對戰',guide:'玩家攻略',batch:'已核對片段',video:'影片'};
function researchResult(row){
  const c=row.comparison;
  return [row.build&&'v'+row.build,row.reassessed&&'智慧重評',row.variant,row.reason,c&&c.pairs+' 組 · '+c.baseWins+' → '+c.candidateWins+' 勝'].filter(Boolean).join(' · ');
}
async function researchAction(data,fields,history){
  if(studyData!==data||studyRequest||!token)return;
  stopWatch();
  const ctl=studyRequest=new AbortController();
  const panel=$('researchBatch');
  panel.setAttribute('aria-busy','true');
  const busy=panel.querySelectorAll('button:not(:disabled),select:not(:disabled)');
  for(const node of busy)node.disabled=true;
  text('researchNotice','正在讀取…');
  let note='';
  try{
    if(history){
      const {records}=await studyApi({action:'researchHistory',build:data.build,key:fields.key},ctl);
      history.replaceChildren();
      for(const r of records){
        history.append(elStudy('p',researchResult(r)));
        renderPairingCoverage(history,r);
        for(const row of r.screen||[]){
          const detail=row.aliasOf>=0?'與方案 '+(row.aliasOf+1)+' 重複':
            '組牌變化 '+row.changedDeck+' 組、操作變化 '+row.changedActions+' 組';
          history.append(elStudy('div','初選 · '+row.label+' · '+detail+(Number.isInteger(row.better)?' · 轉勝 '+row.better+'／轉敗 '+row.worse:'')));
        }
      }
      if(!records.length)history.append(elStudy('p','尚無封存紀錄，舊版最近結果見上方。'));
    }else{
      const result=await studyApi({action:'researchBatch',build:data.build,revision:data.revision,
        version:data.research.version,...fields},ctl);
      data.research=result.research;
      note={start:'批次已加入一般排程，可關閉網頁。',pause:'已暫停領取新項目。',resume:'已恢復領取。',cancel:'已取消尚未領取的批次項目。'}[fields.op];
      renderResearch(data);renderSelection(data);releasePanel(data);
    }
  }catch(e){note=e.message||'請重新整理確認批次狀態。'}
  finally{
    if(studyRequest===ctl){
      studyRequest=null;
      panel.removeAttribute('aria-busy');
      for(const node of busy)node.disabled=false;
      if(studyData===data){text('researchNotice',note);startWatch(data)}
    }
  }
}
function renderResearch(data){
  const root=$('researchBatch'),board=data.research;
  if(!board){root.replaceChildren(elStudy('p','等待學習服務更新。'));return}
  const {rows,batch}=board;
  const pending=rows.filter(x=>x.stage==='queued');
  const saved=id=>$(id)?.value;
  const old={mode:saved('researchMode'),level:saved('researchLevel'),filter:saved('researchFilter'),query:saved('researchQuery')};
  const focused=root.contains(document.activeElement)&&document.activeElement.id;
  const expanded=new Map([...root.querySelectorAll('details[open]')].map(node=>[node.dataset.key,node.querySelector('.researchPast')]));
  const oldScroll=root.querySelector('.researchList')?.scrollTop||0;
  const box=studyBox('studyPanel researchPanel'),metrics=studyBox('researchMetrics');
  const controls=studyBox('researchControls'),info=studyBox('researchInfo'),tools=studyBox('selectionActions');
  const note=elStudy('p'),bar=studyBox('researchControls'),list=studyBox('researchList');
  note.id='researchNotice';note.setAttribute('role','status');
  const counts=[['全部研究',rows.length],['待驗證',rows.filter(r=>r.state==='waiting').length],
    ['排隊中',rows.filter(r=>['queued','selected'].includes(r.state)).length],
    ['驗證中',rows.filter(r=>['running','repeat'].includes(r.state)).length],
    ...['passed','rejected','unchanged'].map(state=>[researchStates[state],rows.filter(r=>r.state===state).length])];
  for(const [label,count] of counts){
    const tile=studyBox('researchCount');
    tile.append(elStudy('b',String(count)),elStudy('small',label));metrics.append(tile);
  }
  box.append(metrics,elStudy('small','每個主題的普通、困難分開計數。狀態以最近一次結果為準，現行設定請看採用策略。'));
  const mode=studySelect('researchMode','批次範圍',Object.entries(researchModes),controls);
  const level=studySelect('researchLevel','難度',[['both','普通與困難'],['normal','普通'],['hard','困難']],controls);
  mode.value=pending.length?batch.mode:old.mode||'all';
  level.value=pending.length?batch.level:old.level||'both';
  mode.disabled=level.disabled=!!pending.length;
  function action(op,label,msg){
    const btn=elStudy('button',label);
    btn.id='research'+op[0].toUpperCase()+op.slice(1);
    btn.onclick=()=>{
      if(msg&&!confirm(msg()))return;
      researchAction(data,{op,...(op==='start'?{mode:mode.value,level:level.value}:{})});
    };
    tools.append(btn);return btn;
  }
  const preview=()=>{
    const selected=rows.filter(r=>r.modes[mode.value]&&(level.value==='both'||level.value===r.level));
    return mode.value==='smart'?selected.sort((a,b)=>a.reviewRound-b.reviewRound||a.reviewRank-b.reviewRank):selected;
  };
  let start;
  if(pending.length){
    const cancelled=rows.filter(x=>x.stage==='cancelled').length;
    const done=batch.total-pending.length-cancelled;
    const progress=elStudy('progress');progress.max=batch.total;progress.value=done;
    progress.setAttribute('aria-label','批次已結案數');
    info.append(elStudy('strong',(data.paused?'全站暫停':batch.paused?'批次暫停':'本批進度')+' · '+done+' / '+batch.total+' 已結案'+(cancelled?' · 取消 '+cancelled:'')+' · 尚餘 '+pending.length),progress,
      elStudy('small','暫停或取消只影響本批尚未領取的項目。已開始的驗證及複驗仍會完成，其他一般研究照常排程。'));
    for(const job of data.active||[])if(job.batchId===batch.id){
      const meter=studyBox('liveTrial');meter.id='researchLive-'+job.level;paintLive(meter,job);
      info.append(elStudy('b',difficulties[job.level]+' · '+job.race),meter);
    }
    if(batch.paused)action('resume','繼續批次');else action('pause','暫停批次');
    action('cancel','取消未領取項目',()=>'取消本批尚未領取的項目？已領取的工作、複驗和歷史結果會保留。');
  }else{
    start=action('start','加入一般排程',()=>researchModes[mode.value]+' · '+level.selectedOptions[0].textContent+
      '，共 '+preview().length+' 項。\n排程會分批處理，通過正式驗證將自動採用。確認加入？');
    start.className='primary';
    if(batch)box.append(elStudy('small','上一批 · '+researchModes[batch.mode]+'，共 '+batch.total+' 項，取消 '+rows.filter(x=>x.stage==='cancelled').length+' 項。'));
  }
  const filter=studySelect('researchFilter','查看清單',[['preview',pending.length?'本批項目':'符合批次範圍'],['','全部研究'],
    ['fix','待改善'],...Object.entries(researchStates).slice(0,8)],bar);
  filter.value=old.filter??'preview';
  const search=elStudy('input');search.id='researchQuery';search.placeholder='搜尋種族或主題';
  search.setAttribute('aria-label','搜尋種族或主題');search.value=old.query||'';bar.append(search);
  const label=elStudy('small');
  function show(){
    const planned=preview();
    if(start){
      const arms=planned.reduce((n,x)=>n+x.modes[mode.value].length,0);
      const hints={all:'納入所有仍有未測方案的主題，含管理員已核對的影片片段。',priority:'優先依據為過去有提升、完整攻略、具體連動或已核對片段。這些線索不保證勝率。',play:'保留原配牌，只測打法。',deck:'只測組牌，初選未換牌就略過。',smart:'排除已採用、待複驗及本版結案的項目。各族輪流，優先重驗接近門檻的方案。效果不明或無變化時拆開測試，明顯退步時避開原方案。',review:'重測舊版未採用或無變化的研究，每版限一次。使用現行策略與新種子，保留舊版結果。'};
      info.replaceChildren(elStudy('strong',data.paused?'全站驗證暫停':planned.length+' 項研究 · '+arms+' 個候選方案'),elStudy('small',hints[mode.value]));
      if(mode.value==='smart'){
        const counts=new Map();
        for(const x of planned)counts.set(x.reviewLabel,(counts.get(x.reviewLabel)||0)+1);
        for(const [label,n] of counts)info.append(elStudy('small',label+' · '+n+' 項'));
      }
      start.disabled=data.paused||!planned.length;
    }
    const subset=filter.value==='preview'?(pending.length?rows.filter(x=>x.position).sort((a,b)=>a.position-b.position):planned):
      rows.filter(x=>!filter.value||(filter.value==='fix'?['unchanged','rejected'].includes(x.state):filter.value===x.state));
    const hits=subset.filter(x=>(x.race+x.topic).includes(search.value.trim()));
    label.textContent='顯示 '+hits.length+' 項 · 清單搜尋與狀態篩選不改變排程範圍';
    const scroll=list.scrollTop;
    list.replaceChildren();
    for(const r of hits){
      const row=elStudy('details'),head=elStudy('summary');
      row.dataset.key=r.key;
      row.open=expanded.has(r.key);
      const state=filter.value==='preview'&&pending.length&&r.stage!=='queued'?r.stage:r.state;
      head.append(elStudy('span',difficulties[r.level]+' · '+r.race),elStudy('b',r.topic),elStudy('small',researchStates[state]||state));
      const arms=pending.length?r.arms:r.modes[mode.value];
      row.append(head,elStudy('p',[researchSources[r.source],r.priority,arms?.join('、')].filter(Boolean).join(' · ')));
      if(r.reviewLabel)row.append(elStudy('p','重評建議 · '+r.reviewLabel));
      if(r.reason)row.append(elStudy('p',researchResult(r)));
      if(r.build){
        const button=elStudy('button','查看最近 30 筆歷史'),history=expanded.get(r.key)||studyBox('researchPast');
        button.onclick=()=>researchAction(data,r,history);
        row.append(button,history);
      }
      list.append(row);
    }
    if(!hits.length)list.append(elStudy('p','目前沒有符合條件的研究。'));
    list.scrollTop=scroll;
  }
  mode.onchange=level.onchange=()=>{filter.value='preview';show()};
  filter.onchange=search.oninput=show;
  box.append(controls,info,tools,note,elStudy('small','每項先以 152 組配對排除無變化與重複方案。持平列入觀察，退步暫停。淨增 1～3 勝時加測 152 組，通過初選再獨立測試 512 組，必要時再測 512 組。達到提升幅度及統計門檻才自動採用。'),bar,label,list);
  root.replaceChildren(box);show();list.scrollTop=oldScroll;
  if(focused)$(focused)?.focus({preventScroll:true});
}
async function sendSelection(data,action,fields){
  if(!token||data!==studyData||studyRequest)return;
  stopWatch();
  const ctl=studyRequest=new AbortController();
  const panel=$('studySelection');
  for(const control of panel.querySelectorAll('select,button'))control.disabled=true;
  text('selectionNote','正在更新…');
  let note;
  try{
    const result=await studyApi({action,build:data.build,revision:data.revision,...fields},ctl);
    data.requests=result.requests;
    if(result.research){data.research=result.research;renderResearch(data)}
    note=action==='selectTrial'?'已加入指定驗證。關閉網頁後仍會由排程執行。':'已取消這筆指定工作。';
  }catch(e){note=e.message||'未收到回覆，請先確認佇列。'}
  finally{
    if(studyRequest===ctl){
      studyRequest=null;
      if(data===studyData){
        renderSelection(data);
        text('selectionNote',note);
        startWatch(data);
      }
    }
  }
}
function renderSelection(data,openLesson){
  const root=$('studySelection');
  const available=(data.videos||[]).filter(v=>v.choices);
  if(!available.length){
    root.replaceChildren(elStudy('p','尚無可指定的研究，請確認學習服務已更新。'));return;
  }
  const previous={race:$('selectRace')?.value,level:$('selectLevel')?.value,
    lesson:$('selectLesson')?.value,arm:$('selectArm')?.value};
  const focused=root.contains(document.activeElement)&&document.activeElement.id;
  const card=studyBox('studyPanel selectionCard'),filters=studyBox('selectionFilters');
  const preview=studyBox('selectionPreview'),actions=studyBox('selectionActions');
  const queue=studyBox('selectionQueue'),note=elStudy('p');
  note.id='selectionNote';note.setAttribute('role','status');
  const races=[...new Set(available.map(v=>v.race))].sort((a,b)=>a.localeCompare(b,'zh-Hant'));
  const race=studySelect('selectRace','種族',races.map(r=>[r,r]),filters);
  race.value=openLesson?.race||previous.race||(races.includes('植物園')?'植物園':races[0]);
  const level=studySelect('selectLevel','難度',[['normal','普通'],['hard','困難']],filters);
  level.value=previous.level||'normal';
  const lesson=studySelect('selectLesson','研究主題',[],filters);
  const arm=studySelect('selectArm','驗證方案',[],filters);
  const button=elStudy('button','加入指定驗證');
  button.id='selectTrial';button.className='primary';
  actions.append(button,elStudy('small','通過後自動採用。簡單難度維持原預組。'));
  card.append(filters,preview,actions,note);
  root.replaceChildren(card,queue);
  const queueItems=data.requests||[];
  const current=()=>available.find(v=>v.race===race.value&&v.id===lesson.value);
  const names={'打法':'只改打法','組牌':'只改組牌','組牌與打法':'組牌與打法'};
  const options=()=>current()?.choices[level.value]||[];
  function show(){
    const v=current(),entry=options().find(o=>o.label===arm.value);
    const waiting=queueItems.find(x=>x.race===race.value&&x.level===level.value);
    const busy=data.active?.some(x=>x.race===race.value&&x.level===level.value)||
      data.overview?.queue?.some(x=>x.track==='repeat'&&x.race===race.value&&x.level===level.value);
    preview.replaceChildren();
    if(v){
      preview.append(elStudy('strong',v.topic||v.race+' 對 '+v.opponent),elStudy('p',v.idea));
      if(entry?.notes.length){
        const rules=studyBox('selectionRules');
        for(const line of entry.notes)rules.append(elStudy('span',line));
        preview.append(rules);
      }
    }
    const receipt=entry?.result;
    let reason='';
    if(receipt){
      const c=receipt.comparison;
      const counts=c?'　'+c.pairs+' 組 · '+c.baseWins+' → '+c.candidateWins+' 勝':'';
      reason='第 '+receipt.id+' 次 · '+receipt.reason+counts+'。同一版研究的相同方案只驗證一次。';
    }else if(!entry)reason='目前沒有與現行策略不同的可用方案。';
    else if(data.paused)reason='驗證已暫停，請先恢復。';
    else if(data.research?.rows.some(x=>x.key===[v.id,v.revision,level.value,v.race].join('|')&&x.stage==='queued'))
      reason='此主題已在研究批次中。';
    else if(waiting)reason='此難度和種族已有指定工作，請查看指定佇列。';
    else if(busy)reason='此難度和種族正在驗證或等待複驗。';
    note.textContent=reason;
    button.disabled=!!reason;
    button.onclick=()=>{
      if(button.disabled||!v||!entry)return;
      const target=[difficulties[level.value],v.race,v.topic||v.idea,names[entry.label]].join(' · ');
      if(!confirm('加入指定驗證？\n'+target+'\n達到門檻將自動採用這個方案。'))return;
      sendSelection(data,'selectTrial',{race:v.race,level:level.value,variant:entry.label,
        videoKey:[v.id,v.revision,level.value,v.race].join('|')});
    };
  }
  function arms(preferred){
    const choices=options();
    arm.replaceChildren(...choices.map(x=>new Option(names[x.label]+(x.result?'（已驗證）':''),x.label)));
    arm.disabled=!choices.length;
    if(!choices.length)arm.append(new Option('沒有新方案',''));
    else arm.value=choices.find(x=>x.label===preferred)?.label||choices.find(x=>!x.result)?.label||choices[0].label;
    show();
  }
  function topics(preferred,preferredArm){
    const items=available.filter(v=>v.race===race.value);
    lesson.replaceChildren(...items.map(v=>new Option(v.topic||('對 '+v.opponent+' · '+v.idea),v.id)));
    if(items.some(v=>v.id===preferred))lesson.value=preferred;
    arms(preferredArm);
  }
  race.onchange=()=>topics();
  level.onchange=()=>arms(arm.value);
  lesson.onchange=()=>arms();
  arm.onchange=show;
  topics(openLesson?.id||previous.lesson,openLesson?null:previous.arm);
  if(focused)$(focused)?.focus({preventScroll:true});
  queue.append(elStudy('strong','指定佇列 · '+queueItems.length+' 筆'));
  for(const [i,item] of queueItems.entries()){
    const row=studyBox('selectionItem'),info=studyBox('selectionInfo');
    const state={queued:'等待領取',running:'驗證中',repeat:'等待複驗'}[item.state];
    info.append(elStudy('strong',(i+1)+'　'+difficulties[item.level]+' '+item.race+' · '+names[item.variant]),
      elStudy('span',item.topic),elStudy('small',state+' · '+full.format(item.at)));
    row.append(info);
    const running=data.active?.find(j=>j.selectionId===item.id);
    if(running){
      const meter=studyBox('liveTrial');
      meter.dataset.selection=item.id;paintLive(meter,running);info.append(meter);
    }
    if(item.state==='queued'){
      const cancel=elStudy('button','取消排隊');
      cancel.onclick=()=>sendSelection(data,'cancelSelection',{id:item.id});
      row.append(cancel);
    }
    queue.append(row);
  }
  const guide=elStudy('details'),link=elStudy('a','前往 GitHub Actions ↗');
  link.href='https://github.com/joeson0617-netizen/game/actions/workflows/learn-ai.yml';
  link.target='_blank';link.rel='noopener noreferrer';
  guide.append(elStudy('summary','如何驗證及手動啟動？'),
    elStudy('p','排程優先領取指定工作，不中斷進行中的對局。每案先對 19 族初選 152 組，有變化才另外驗證 512 組。勝率至少提升 2 個百分點且通過配對檢定才採用。必要時以同案再驗 512 組。'),
    elStudy('p','想提前執行第一筆時，在 GitHub Actions 選 Run workflow，勾選「只執行學習中心的第一筆指定驗證及必要複驗」，使用 main 執行。無須輸入金鑰。'),link);
  queue.append(elStudy('small','排程會優先驗證。已完成的結果請查看「驗證紀錄」。'),guide);
}
function renderVideoStudies(data){
  const root=$('studyVideos'),lessons=(data.videos||[]).filter(v=>v.kind!=='batch'),previous=$('studyVideoChoice')?.value;
  root.replaceChildren();
  if(!lessons.length){root.append(elStudy('p','目前沒有可檢視的研究。'));return}
  const header=studyBox('videoHeader'),panel=studyBox('videoStudy');
  const select=studySelect('studyVideoChoice','選擇研究主題',lessons.map((v,i)=>{
    const matchup=(v.kind==='table'?'實體對戰 · ':'')+(v.opponent?v.race+' 對 '+v.opponent:v.race+' 構築');
    return [String(i),[matchup,v.topic].filter(Boolean).join(' · ')];
  }),header);
  if(previous&&lessons[previous])select.value=previous;
  const matches=lessons.filter(v=>v.opponent).length;
  header.append(elStudy('p',matches+' 項對戰研究、'+(lessons.length-matches)+' 項構築解說。影片與攻略不計入真人勝率。'));
  root.append(header,panel);
  panel.setAttribute('aria-live','polite');
  function show(){
    const v=lessons[select.value],source=studyBox('coachEvidence'),plan=studyBox('coachEvidence');
    source.append(elStudy('strong',v.source||'片段觀察'),elStudy('p',v.observed));
    if(v.kind==='table'){
      source.append(elStudy('small','畫面僅供提出假設。配對試驗涵蓋全部種族，未推定片中勝負。'));
    }else if(v.kind!=='guide'){
      const time=v.at?Math.floor(v.at/60)+':'+String(v.at%60).padStart(2,'0'):'';
      const link=elStudy('a',time?'在 YouTube 查看 '+time+' ↗':'查看 YouTube 影片與說明 ↗');
      link.href='https://www.youtube.com/watch?v='+encodeURIComponent(v.id)+(time?'&t='+v.at+'s':'');
      link.target='_blank';link.rel='noopener noreferrer';
      source.append(link);
    }
    source.append(
      elStudy('small','測試流派 · '+(data.lineNames?.[v.race]||[]).join('、')));
    plan.append(elStudy('strong',v.race+' · 策略假設'),elStudy('p',v.idea));
    for(const [k,label] of Object.entries({include:v.kind==='guide'?'主牌':'組牌候選',reserve:'備牌',keep:'起手保留',play:'優先出牌',protect:'保護後排',pairs:'同回合順序',chains:'跨回合順序',spells:'優先施法'})){
      const cards=k==='include'?v.deck:k==='reserve'?v.reserve:v.tactics[k];
      if(!cards?.length)continue;
      const row=studyBox('coachCards');
      row.append(elStudy('span',label),...cards.map(c=>elStudy('b',Array.isArray(c)?c.join(' → '):c)));
      plan.append(row);
    }
    if(v.choices){
      const pick=elStudy('button','前往指定驗證');
      pick.onclick=()=>{renderSelection(data,v);$('selectionTitle').scrollIntoView();$('selectLevel').focus({preventScroll:true})};
      plan.append(pick);
    }
    const results=studyBox('videoResults');
    for(const [level,r] of Object.entries(v.status)){
      const state={waiting:data.paused?'驗證已暫停':'等待排程',pending:'驗證中',unchanged:'與現有策略相同',
        retest:'待複驗',skipped:'初選無變化',passed:'當次通過',rejected:'未採用'}[r.state];
      const line=studyBox('videoLevel');
      line.append(elStudy('strong',difficulties[level]+' · '+state));
      if(r.id)line.append(elStudy('small','v'+r.build+' 第 '+r.id+' 次 · '+r.variant+' · '+r.reason));
      const index=r.id?data.history?.findIndex(h=>h.id===r.id&&h.level===level&&isVideoTrial(h,v)):-1;
      if(index>=0){
        const detail=elStudy('a','查看初選與驗證結果');
        detail.href='#trialSelect';
        detail.onclick=()=>{
          const trial=$('trialSelect');
          trial.value=String(index);
          trial.dispatchEvent(new Event('change'));
        };
        line.append(detail);
      }
      results.append(line);
    }
    panel.replaceChildren(source,plan,results);
  }
  select.onchange=show;show();
  root.append(elStudy('p','普通與困難分開測試。指定驗證只測所選方案，一般排程比較打法、組牌和兩者搭配。每案初選 152 組，一般候選小幅提升時再加測 152 組。入選後另測 512 組，必要時再複驗一次。當次通過後仍可能被替換或還原，現況請看「採用策略」。'));
}
const coreComparisons=new Map();
function coreConfig(data,race,manual=data.coreRules?.[race]){
  const learned=data.cores?.[race]||data.provisional?.[race];
  // Editing manual locks changes the core version. Preview those drafts
  // without current approvals, just as the learning service will do on save.
  const formations=arguments.length===2&&!data.paused&&data.formations?.[race];
  if(formations)return {learned:learned||[],manual,formations};
  return manual?{manual,learned:learned||[]}:learned;
}
function coreEditor(data){
  const root=$('coreEditor');
  if(!root||!data.lineNames)return;
  const racePick=elStudy('select'),body=studyBox('studyPanel'),notice=elStudy('p');
  racePick.id='coreRace';racePick.setAttribute('aria-label','核心卡種族');
  notice.setAttribute('role','status');
  for(const name of Object.keys(data.lineNames))racePick.add(new Option(name,name));
  const open=elStudy('button','編輯與預覽');
  open.type='button';
  root.replaceChildren(elStudy('p','適用普通與困難的 AI 多流派自組牌。種族必備與通用卡全族共用，流派核心只套用在該派。手動指定優先，空位沿用學習與內建建議，其餘主牌依對手和戰術調整。自組牌以 13～15 點法力為目標。'),racePick,open,notice,body);
  body.hidden=true;
  let version,activeRace,dirty=false,api;
  racePick.onchange=()=>{
    if(dirty&&!confirm('放棄本族尚未儲存的修改？')){racePick.value=activeRace;return}
    dirty=false;if(!body.hidden)edit();
  };
  open.onclick=async()=>{
    open.disabled=true;
    try{
      api=await import('./core-decks.js?v='+data.build);
      if(api.build!==data.build)throw Error();
      if(data!==studyData)return;
      open.hidden=true;body.hidden=false;edit();
    }catch{notice.textContent='無法讀取同版本組牌程式，請重新整理。'}
    finally{open.disabled=false}
  };
  function edit(){
    activeRace=racePick.value;
    const race=activeRace,labels=data.lineNames[race];
    version=data.coreVersion||0;
    const blank=()=>({shared:[],lines:labels.map(()=>[]),common:[],bans:[]});
    let rule=structuredClone(data.coreRules?.[race]||blank());
    rule.lines=labels.map((_,i)=>rule.lines[i]||[]);
    const all=api.coreChoices(),names=Object.keys(all).filter(n=>!all[n][0]||all[n][0]===race)
      .sort((a,b)=>Number(!!all[b][0])-Number(!!all[a][0])||a.localeCompare(b,'zh-Hant'));
    notice.textContent='';
    const label=elStudy('p','本族核心適用版次 '+(data.coreSince?.[race]??version)+' 起。調整設定只會讓本族配牌及戰術性格重新驗證。只提供合法主牌，排除神族、小旅人本體、額外及禁用卡。禁止混搭在所有流派都生效，兩張卡最多保留其中一張。');
    const grid=studyBox('coreGrid'),tools=studyBox('coreTools'),preview=studyBox('corePreview'),msg=elStudy('p');
    msg.setAttribute('role','status');
    const button=(title,run)=>{const b=elStudy('button',title);b.type='button';b.onclick=run;return b};
    const field=(title,scope)=>{const s=elStudy('select');s.setAttribute('aria-label',title);
      s.add(new Option('選擇卡牌',''));
      for(const n of names.filter(scope))s.add(new Option(n+(all[n][2]?' · '+all[n][2]+' 法力':''),n));
      return s};
    const inspect=button('預覽配牌',()=>compare());
    const reset=button('恢復本族自動設定',()=>{rule=blank();change()});
    const undo=button('捨棄修改',()=>{dirty=false;edit()});
    const save=button('儲存本族設定',async()=>{
      if(studyRequest||data!==studyData||!token||!dirty||!compare())return;
      if(version!==(data.coreVersion||0)){msg.textContent='設定已更新，請捨棄修改後再編輯。';return}
      if(!confirm('儲存「'+race+'」的核心與禁配設定？變更後只重新驗證本族配牌與戰術性格。其他種族的進度保留。'))return;
      stopWatch();
      const ctl=studyRequest=new AbortController();
      body.inert=true;racePick.disabled=true;msg.textContent='儲存中…';
      try{
        const result=await studyApi({action:'setCores',build:data.build,version,race,rule},ctl);
        if(data!==studyData)return;
        data.coreVersion=version=result.coreVersion;data.coreRules=result.coreRules;data.coreSince=result.coreSince;
        label.textContent=label.textContent.replace(/適用版次 \d+ 起/,'適用版次 '+(result.coreSince?.[race]??version)+' 起');
        dirty=false;save.disabled=true;undo.disabled=true;
        coreComparisons.delete(race);
        renderProgress(data);msg.textContent='已儲存「'+race+'」。其他種族和研究排程維持原狀。';
      }catch(e){msg.textContent=e.message||'儲存失敗，請重新整理後確認。'}
      finally{
        body.inert=false;racePick.disabled=false;
        if(studyRequest===ctl){studyRequest=null;updateControls();if(studyData===data&&data.stamp)startWatch(data)}
      }
    });
    save.className='primary';
    tools.append(inspect,save,undo,reset);
    body.replaceChildren(label,grid,tools,msg,preview);
    function change(){
      dirty=true;preview.replaceChildren();msg.textContent='尚未儲存。';draw();
    }
    function draw(){
      save.disabled=undo.disabled=!dirty;
      grid.replaceChildren();
      for(const [title,list,max,scope] of [
        ['種族必備卡',rule.shared,4,n=>all[n][0]===race&&all[n][1]===(1<<labels.length)-1],
        ...labels.map((name,i)=>['流派核心卡 · '+name,rule.lines[i],5,n=>all[n][0]===race&&(all[n][1]&(1<<i))]),
        ['通用強力卡',rule.common,4,n=>!all[n][0]],
        ['禁止混搭',rule.bans,12,()=>true]
      ]){
        const box=elStudy('div'),pair=list===rule.bans;
        box.append(elStudy('h4',title+'　'+list.length+' / '+max));
        list.forEach((item,i)=>{
          const name=pair?item.join(' ＋ '):item;
          const chip=button(name+' ×',()=>{list.splice(i,1);change()});
          chip.setAttribute('aria-label','移除 '+name);box.append(chip);
        });
        const first=field(title+(pair?' 第一張':''),scope),second=pair?field(title+' 第二張',scope):null;
        const add=button(pair?'加入禁配':'加入',()=>{
          if(!first.value||pair&&!second.value){msg.textContent='請先選擇卡牌。';return}
          list.push(pair?[first.value,second.value]:first.value);
          const error=api.checkCoreRule(race,rule,all);
          if(error){list.pop();msg.textContent=error;return}
          change();
        });
        if(list.length<max){box.append(first);if(pair)box.append(second);box.append(add)}
        grid.append(box);
      }
    }
    function compare(){
      preview.replaceChildren();
      const error=api.checkCoreRule(race,rule,all);
      if(error){msg.textContent=error;return false}
      try{
        const config=coreConfig(data,race,rule);
        const results=api.compareDecks(race,data.policy,config);
        preview.append(elStudy('p','每個流派各測普通和困難 57 副，顯示該卡放入的副數。自動候選可能因法力、對策及禁配而調整。'));
        results.forEach(({total,normal,hard,mana,gaps,linked,names},i)=>{
          const groups=api.coreGroups(race,i,config);
          const rows=[],used=new Set();
          for(const [key,title] of [['shared','種族必備卡'],['line','流派核心卡'],['common','通用強力卡']]){
            for(const n of groups[key]){
              const pinned=rule.shared.includes(n)||rule.lines[i].includes(n)||rule.common.includes(n);
              if(pinned&&(normal[n]!==total||hard[n]!==total))throw Error();
              rows.push([title,n,pinned?'人工':'自動',normal[n]||0,hard[n]||0]);used.add(n);
            }
          }
          const rest=[...new Set([...Object.keys(normal),...Object.keys(hard)])].filter(n=>!used.has(n));
          rest.sort((a,b)=>(normal[b]||0)+(hard[b]||0)-(normal[a]||0)-(hard[a]||0));
          for(const n of rest)rows.push(['自適應卡',n,'自動',normal[n]||0,hard[n]||0]);
          const budget=[13,14,15].map(n=>n+' 點 '+(mana[n]||0)+' 副').join('、');
          const missing=Object.entries(gaps||{}).map(([n,k])=>n+' '+k+' 副').join('、');
          preview.append(elStudy('h4',labels[i]),elStudy('p','主牌法力合計（普通與困難）　'+budget),
            elStudy('p','主牌有至少三個搭檔的比例 '+ratio(linked,names)+'。每副同名只計一次，未計入所有額外區連動。'+
              (missing?'檢索或召喚目標不足　'+missing+'。保留原牌組，待換牌驗證。':'')),studyTable(['分類','主牌','來源','普通','困難'],rows));
        });
        msg.textContent=(dirty?'尚未儲存。':'')+'已檢查 '+results.reduce((n,x)=>n+x.total*2,0)+' 副牌組。';
        return true;
      }catch{msg.textContent='配牌未通過檢查，請減少指定卡或禁配組合。';return false}
    }
    draw();compare();
  }
}

function coreComparison(data,r){
  const race=r.race,groups=r.coreStats,all=groups[0];
  const lists=data.cores?.[race]||data.provisional?.[race];
  const key=JSON.stringify([data.build,data.revision,lists,data.paused,data.coreVersion,data.formations?.[race]]);
  const panel=studyBox('studyPanel'),button=elStudy('button','比較 AI 配牌'),result=studyBox('coreResults');
  button.type='button';
  result.setAttribute('aria-live','polite');
  panel.append(elStudy('h3','玩家與 AI 主牌採用率'),
    elStudy('p','每條流派、每個難度各組 57 副，涵蓋 19 族對手與 3 種戰術性格。普通只看種族，困難可看對手第一副預組。使用目前策略與已通過的流派方案重新配牌，數字表示模擬牌組的採用率。'+(data.paused?'學習暫停，未套用採用率清單。':'')),
    button,result);
  function render(lines){
    result.replaceChildren();
    lines.forEach(({normal,hard,total},i)=>{
      const group=groups[i+1].total>=5?groups[i+1]:all;
      const rate=(n,t)=>t?n+'／'+t+' ('+Math.round(n/t*100)+'%)':'尚無樣本';
      const selected=lists?.[i]||[];
      const cards=new Map();
      for(const c of [...(group.provisional||[]),...group.cards,...(group.total<5?group.base||[]:[])]){
        if(!cards.has(c.name))cards.set(c.name,c);
      }
      const rows=[...cards.values()].map(({name,count})=>[
        name,selected.includes(name)?(group.total<5?'暫定':'優先'):group.total<5?'內建參考':'候選',
        rate(count,group.total),rate(normal[name]||0,total),rate(hard[name]||0,total)]);
      result.append(elStudy('h4',groups[i+1].scope+' · 玩家樣本取自'+group.scope+' '+group.total+' 副'),
        studyTable(['主牌','分類','玩家','普通 AI','困難 AI'],rows,'目前沒有達標的主牌。'));
    });
    button.hidden=true;
  }
  const previous=coreComparisons.get(race);
  if(previous?.key===key)render(previous.lines);
  button.addEventListener('click',async()=>{
    button.disabled=true;
    result.textContent='正在組牌…';
    try{
      const {build,compareDecks}=await import('./core-decks.js?v='+data.build);
      if(build!==data.build)throw Error('版本不同');
      if(!panel.isConnected)return;
      const lines=compareDecks(race,data.policy,coreConfig(data,race));
      coreComparisons.set(race,{key,lines});
      render(lines);
    }catch{
      result.textContent='無法完成配牌比較，請重新整理後再試。';
      button.disabled=false;
    }
  });
  return panel;
}
function renderProgress(data){
  renderVideoStudies(data);
  const root=$('studyProgress'),previous=$('progressRace')?.value,previousLevel=$('progressRace')?.dataset.level;
  const openGrid=root.querySelector('.raceGrid')?.open;
  root.replaceChildren();
  if(data.training){
    const {games,signals,pending}=data.training;
    const overview=studyBox('coachOverview');
    overview.append(coachMetrics([['已分析對局',games],['訓練線索',signals],['待分析舊檔',pending]]),
      elStudy('p','每場授權戰況都會逐場分析，發現有效線索就更新模型。研究策略通過自我對戰驗證後才會採用。主牌核心候選另依採用率調整自組牌。'));
    root.append(overview);
  }
  if(data.versionPause&&!data.paused){
    const {at,runnerBuild,workerBuild,count}=data.versionPause;
    const notice=studyBox('studyDeferred');
    notice.setAttribute('role','status');
    notice.append(elStudy('strong','因版本更新暫停驗證 · '+full.format(at)+'（台灣時間）'),
      elStudy('div','驗證程式 v'+runnerBuild+' → 正式站 v'+workerBuild+(count?' · '+count+' 項未完成':'')),
      elStudy('div','已採用的策略和研究佇列已保留。新版排程接手後會重新驗證未完成的研究，無須重建批次。'));
    root.append(notice);
  }else if(data.deferred){
    const {at,runnerBuild,workerBuild}=data.deferred;
    const notice=studyBox('studyDeferred');
    notice.setAttribute('role','status');
    notice.append(elStudy('strong','驗證已延後 · '+full.format(at)+'（台灣時間）'),
      elStudy('div','遊戲 v'+data.build+' · 房間 Worker v'+workerBuild+' · GitHub 排程 '+(runnerBuild?'v'+runnerBuild:'版本不明')),
      elStudy('div','上次排程與正式站使用的對戰程式不同。請將同步後的檔案推送至 GitHub 預設分支，再執行 AI 驗證排程。'));
    root.append(notice);
  }
  if(!data.progress?.length){
    root.append(elStudy('p','目前沒有分族進度資料，可查看下方戰況與歷次驗證紀錄。'));
    return;
  }
  const eligible=r=>r.games>=12&&r.wins>=3&&r.losses>=3;
  const list=[...data.progress].sort((a,b)=>b.games-a.games);
  const top=studyBox('studyOverview'),detail=studyBox('studyBreakdown');
  const paths=list.every(r=>studyLevels.every(level=>pathLabel(r.paths?.[level])));
  const raceSelect=studySelect('progressRace','查看種族',list.map(r=>[r.race,r.race+' · 真人 '+r.games+' 場'+(paths?'':eligible(r)?' · 已達門檻':' · 收集中')]),top);
  if(list.some(r=>r.race===previous))raceSelect.value=previous;
  else if(data.active?.length&&list.some(r=>r.race===data.active[0].race))raceSelect.value=data.active[0].race;
  if(previousLevel)raceSelect.dataset.level=previousLevel;
  const message=studyBox('learnHint');
  message.append(elStudy('strong','全勝也能學習'),elStudy('div','全勝時，同族累計 3 場且至少兩場勝局有相同的可用打法，就有機會進入小樣本試驗。只有真人勝負對照要求未勝場數。'));
  const sync=elStudy('small');sync.id='watchTime';message.append(sync);
  root.append(message);
  if(paths){
    const grid=raceGrid(data,list,raceSelect,detail);
    grid.open=!!openGrid;root.append(grid);
  }
  const summary=elStudy('div');
  summary.append(elStudy('strong',list.filter(eligible).length+' / '+list.length+' 個種族已達真人勝負對照門檻'),
    elStudy('p','勝負統計採最近 240 份真人樣本。連線雙方各計一份，同族對局只算一場。'+(paths?'下方三項只衡量真人對照進度。':'')));
  const current=studyBox('selectedSummary');
  top.append(current);
  root.append(top,detail);
  if(paths)root.append(progressPaths(list,raceSelect));
  function show(){
    const r=list[raceSelect.selectedIndex];
    detail.replaceChildren();
    current.replaceChildren(elStudy('strong',r.race+' · 真人 '+r.games+' 場'),elStudy('div','最近 '+r.samples+' 份樣本 · '+r.wins+' 勝 · '+r.losses+' 未勝'));
    const metrics=studyBox('studyMeters');
    for(const [title,n,min,unit] of [['有效對局',r.games,12,'場'],['勝場',r.wins,3,'份'],['未勝',r.losses,3,'份']]){
      const group=elStudy('div'),bar=elStudy('progress');
      bar.max=min;bar.value=Math.min(n,min);bar.setAttribute('aria-label',title+'蒐集進度');
      group.append(elStudy('span',title),elStudy('strong',n+' '+unit),bar,elStudy('small',n>=min?'已達門檻':'還差 '+(min-n)+' '+unit));
      metrics.append(group);
    }
    const compare=studyBox('humanCompare');
    compare.append(elStudy('h3','真人勝負對照 · 僅適用此途徑'),summary,metrics,
      elStudy('p','這些門檻用來比較勝局與未勝局的打法。全勝仍可參加小樣本試驗。普通、困難也可在沒有新戰況時探索組牌。同族同難度完成探索後，至少隔三天再試。'));
    const checks=studyBox('studyCards');
    for(const level of studyLevels){
      const card=studyBox('studyCheck');
      addLearningCard(data,r,level,card);
      checks.append(card);
    }
    detail.append(checks,compare);
    const analysis=studyBox('studyCards');
    const section=(label,description,headers,rows)=>{
      const panel=studyBox('studyPanel');
      panel.append(elStudy('h3',label),elStudy('p',description),studyTable(headers,rows,'尚無符合條件的紀錄。'));analysis.append(panel);
    };
    if(r.coreStats){
      const groups=r.coreStats;
      const counts=groups.map(x=>x.scope+' '+x.total+' 副').join('、');
      const rows=groups.flatMap(x=>[...x.cards,...(x.provisional||[])].map(c=>[x.scope+(x.total<5?'（暫定）':''),c.name,c.count+'／'+x.total+'（'+Math.round(c.count/x.total*100)+'%）',
        [c.guide?'攻略':'',c.clips?'影像 '+c.clips+' 筆':''].filter(Boolean).join('、')||'—']));
      section('主牌核心候選',counts+'。完整攻略與已分享的真人主牌按組成去重，不計額外區。滿 5 副且採用率達 70% 為正式候選。流派不足 5 副時參考全族，排除另一流派專用牌後，分開評估種族必備、流派核心及通用強力卡。全族僅 2 至 4 副時，採用率達 75% 且有攻略、影像或內建連招佐證的本族主牌，每流派最多暫定 1 張。固定牌表不變。',
        ['範圍','卡牌','採用率','其他佐證'],rows);
      analysis.append(coreComparison(data,r));
    }
    const library={keep:'開局留牌',pairs:'同回合',chains:'跨回合',protect:'後排保護',spells:'施法',counters:'反制'};
    section('真人戰術庫','從已授權的同族真人紀錄找出至少 3 勝、勝率達六成且贏過兩個以上種族的打法。同場只算一次，表列最多八項。',['打法','卡牌順序','勝／場','勝過種族'],
      (r.book||[]).map(e=>[library[e.field],Array.isArray(e.card)?e.card.join(' → '):e.card,e.wins+'／'+e.games,e.opponents]));
    const studies=r.studies||[];
    const sample=x=>difficulties[x.level]+' · v'+x.build+' #'+x.revision;
    section('同盤戰術重演','重跑前 38 個開局，第一次能同時選擇進攻和佈陣時比較兩條路線直到終局。未遇到選擇或重演中斷的場次不計勝率。',['研究','配對','只進攻贏','只佈陣贏','勝負相同','無選擇／中斷'],
      studies.map(x=>[sample(x),x.forks.pairs,x.forks.worse,x.forks.better,x.forks.same,x.unavailable+'／'+x.forks.errors]));
    section('跨版策略對照','固定目前引擎與對手，比較升版時保留的上版策略和本次初選前的策略。未保存上版策略時沒有對照。',['研究','上版勝率','當時勝率','轉勝／轉敗','完成／中斷'],
      studies.filter(x=>x.version).map(x=>{
        const v=x.version;
        return [sample(x),'v'+x.from+' · '+ratio(v.baseWins,v.pairs),ratio(v.candidateWins,v.pairs),v.better+'／'+v.worse,v.pairs+'／'+v.errors];
      }));
    for(const x of studies){
      const box=studyBox('studyPanel');
      box.style.gridColumn='1 / -1';
      box.append(elStudy('h3','四組對練 · '+sample(x)),
        elStudy('p',full.format(x.at)+' · 各欄為對上該流派的勝場，每種 76 組。初選依配對改善、穩定性及種族覆蓋選出正式驗證候選。'),
        studyTable(['候選牌組','第一流派','第二流派','搶攻','守勢','合計勝率'],
          ['現行對照',...x.labels].map((label,i)=>{
            const wins=x.styles[Math.max(i-1,0)].map(c=>i?c.wins:c.base);
            return [label+(i&&i-1===x.selected?' · 入選':''),...wins,ratio(wins.reduce((a,b)=>a+b),304)];
          })));
      analysis.append(box);
    }
    section('AI 失敗原因','每個難度最近 240 份戰況，同場同種失利只計一次。單次落敗也可能是有利交換。',['我方 → 對手','情境','場數'],
      r.failures.map(f=>[f.card+' → '+(f.target||'未記錄'),difficulties[f.level]+' · '+(f.kind==='loss'?'進攻落敗':'遭反制'),f.count]));
    section('失利線索','進攻、反制與重播可來自任何對局。缺牌、受限、保留未用及分差只統計有紀錄的敗局。每場可有多項線索，無法據此判定敗因。',['難度','情境','場數'],
      (r.situations||[]).map(f=>[difficulties[f.level],f.label,f.count]));
    section('種族對策','真人對上各族的成績。單一對手至少要有 3 勝及 3 場未勝才分析對策。',['敵方種族','勝／未勝','勝率'],
      r.matchups.map(m=>[m.race,m.wins+'／'+m.losses,ratio(m.wins,m.wins+m.losses)]));
    section('跨回合連動','取真人上一回合最後兩張與下一回合前兩張的搭配，排除小旅人。',['先出牌 → 後出牌','次數'],
      r.chains.map(([a,b,n])=>[a+' → '+b,n]));
    detail.append(analysis);
  }
  raceSelect.onchange=show;
  show();
}
const replayKinds={play:'打出',summon:'召喚',spell:'使用魔法',counter:'宣告反制',counterHit:'反制成功',
  effect:'發動效果',attackWin:'進攻成功',attackLoss:'進攻失敗',arrange:'選擇佈陣',rear:'移至後排',front:'移至前排'};
const replayPower=n=>n===null?'盾':n;
const replaySlot=slot=>slot.toUpperCase();
function replayBoard(report,scene,choice){
  // 玩家 1 視角。戰線 1 位於先手玩家的右側。
  const field=studyBox('replayField'),lanes=report.first===1?[5,4,3,2,1]:[1,2,3,4,5];
  function row(side,rank){
    const grid=studyBox('replayLine');
    for(const lane of lanes){
      const slot=rank+lane,cell=studyBox('replayCell');
      const unit=scene.board.find(([p,key])=>p===side&&key===slot);
      if(unit){
        const [,,name,state,attack,stars]=unit;
        const mark=side===2&&slot===choice.from?'進攻':side===1&&slot===choice.to?'目標':'';
        cell.dataset.seat=side;
        if(mark)cell.dataset.mark=mark;
        cell.append(elStudy('small',replaySlot(slot)+' '+(mark||{up:'直立',atk:'斜放',rest:'橫放'}[state])),elStudy('strong',name),
          elStudy('span','攻'+replayPower(attack)+' ★'+stars));
        if(mark)cell.append(elStudy('small',{up:'直立',atk:'斜放',rest:'橫放'}[state]));
      }else if(side===2&&slot===choice.place&&choice.place!==choice.from){
        cell.dataset.mark='滑行';cell.append(elStudy('small',replaySlot(slot)),elStudy('strong','滑行至此'));
      }else cell.append(elStudy('small',replaySlot(slot)));
      grid.append(cell);
    }
    field.append(grid);
  }
  field.append(elStudy('b','P2 · '+report.decks[1].race+' · AI'));
  row(2,'b');row(2,'f');
  const stars=studyBox('replayLine replayStars');
  for(const n of lanes)stars.append(elStudy('span','★ '+n));
  field.append(stars);
  row(1,'f');row(1,'b');
  field.append(elStudy('b','P1 · '+report.decks[0].race+' · 玩家'));
  return field;
}
function renderDecision(target,report,scene){
  const {outcome:o,options}=scene;
  const layout=studyBox('replayDecision'),board=studyBox('replayBoard'),choices=studyBox('replayChoices');
  const heading=elStudy('h3','第 '+scene.turn+' 回合 · AI 宣告前的公開戰場');
  const actual=studyBox('replayOutcome');
  actual.dataset.result=o.win?'win':'loss';
  actual.append(elStudy('strong','實際結算 · 第 '+o.turn+' 回合 · '+(o.win?'進攻成功':'進攻落敗')),
    elStudy('div',replaySlot(o.from)+' '+o.card+'（攻'+replayPower(o.atk)+'） → '+replaySlot(o.to)+' '+o.target+'（防'+replayPower(o.def)+'）'));
  const changes=[];
  if(o.target!==scene.target||o.to!==scene.to)changes.push('防守目標改變');
  if(o.card!==scene.card)changes.push('進攻單位改變');
  if(o.atk!==options[0].atk||o.def!==options[0].def)changes.push('戰力與預估不同');
  if(o.win!==options[0].win)changes.push('實際勝負與預估相反');
  if(changes.length)actual.append(elStudy('small',changes.join('、')));
  choices.append(elStudy('h3','比較進攻選項'),elStudy('p','點選方案可標出攻防雙方。只依公開戰力、離場星數與固定獎勵估算首場戰鬥，未計入後續轉移或反制。'));
  const buttons=[];
  function select(index){
    buttons.forEach((b,i)=>b.setAttribute('aria-pressed',String(i===index)));
    board.replaceChildren(heading,replayBoard(report,scene,options[index]));
  }
  const lookup=(p,k)=>scene.board.find(([seat,slot])=>seat===p&&slot===k)?.[2]||'';
  for(const [i,opt] of options.entries()){
    const b=elStudy('button'),label=opt.from?replaySlot(opt.from)+' '+lookup(2,opt.from)+
      (opt.place!==opt.from?' 滑行至 '+replaySlot(opt.place):'')+' → '+replaySlot(opt.to)+' '+lookup(1,opt.to):'事前改選佈陣或停止追加進攻';
    b.append(elStudy('strong',(i===0?'實選':'方案 '+i)+' · '+label),elStudy('span',
      (opt.from?'攻'+replayPower(opt.atk)+' 對 防'+replayPower(opt.def)+' · 預估'+(opt.win?'成功':'落敗')+' · ':'')+
      '淨分 '+(opt.score>0?'+':'')+opt.score));
    b.onclick=()=>select(i);buttons.push(b);choices.append(b);
  }
  choices.append(actual);select(0);
  if(report.mode==='solo'&&report.winner===1&&!o.win&&o.card===scene.card&&o.target===scene.target&&o.to===scene.to){
    const best=options.slice(1).filter(x=>x.from&&x.win&&x.to!==scene.to&&x.score>0).sort((a,b)=>b.score-a.score)[0];
    if(best){
      const i=options.indexOf(best);
      const compare=elStudy('button','重看關鍵選擇 · 方案 '+i+' 預估淨分 +'+best.score);
      compare.type='button';compare.onclick=()=>select(i);
      choices.append(compare,elStudy('small','僅推估當次戰鬥，無法判定整場能否翻盤。同種族、同難度的重複線索須另經驗證。'));
    }
  }
  layout.append(board,choices);
  target.replaceChildren(layout);
}
let replayClock;
function stopReplay(){clearInterval(replayClock);replayClock=null}
function replayEvents(target,events,combined,initial=0){
  const area=studyBox('replayTimeline'),controls=studyBox('replayControls'),focus=elStudy('div'),list=elStudy('ol');
  const prior=elStudy('button','上一步'),play=elStudy('button','播放'),next=elStudy('button','下一步');
  const seek=elStudy('input'),step=elStudy('b');
  seek.type='range';seek.min=1;seek.max=events.length;seek.setAttribute('aria-label','選擇行動');
  focus.setAttribute('aria-live','polite');
  focus.className='replayCurrent';
  prior.id='replayPrevious';play.id='replayPlay';next.id='replayNext';
  controls.append(prior,play,next);
  const line=e=>(combined?'第 '+e.turn+' 回合 · ':'')+'P'+e.actor+' · '+(replayKinds[e.kind]||e.kind)+(e.card?' '+e.card:'')+(e.target?' → '+e.target:'');
  for(const [i,event] of events.entries()){
    const li=elStudy('li'),b=elStudy('button',(i+1)+'　'+line(event));
    b.dataset.seat=event.actor;b.onclick=()=>{pause();show(i)};
    li.append(b);list.append(li);
  }
  let index=0;
  function pause(){stopReplay();play.textContent='播放'}
  function show(i){
    list.children[index].removeAttribute('aria-current');index=i;
    const current=list.children[i];
    current.setAttribute('aria-current','step');
    list.scrollTop=current.offsetTop-(list.clientHeight-current.offsetHeight)/2;
    seek.value=i+1;focus.replaceChildren(step,elStudy('span',line(events[i])));
    step.textContent=(i+1)+' / '+events.length;
    prior.disabled=i===0;next.disabled=i===events.length-1;
    if(next.disabled)pause();
  }
  seek.oninput=()=>{pause();show(Number(seek.value)-1)};
  play.onclick=()=>{
    if(replayClock){pause();return}
    if(next.disabled)show(0);
    play.textContent='暫停';replayClock=setInterval(()=>show(index+1),1600);
  };
  prior.onclick=()=>{pause();show(index-1)};
  next.onclick=()=>{pause();show(index+1)};
  seek.disabled=play.disabled=events.length<2;
  area.append(elStudy('h3',combined?'宣告與結算兩回合的行動':'本回合行動'),focus,controls,seek,list);
  target.append(area);show(initial);
}
const stepLabels={play:'出牌',attack:'進攻',defense:'防守',spell:'施法',counter:'反制',chain:'連動'};
function coachSeat(r,seat){
  return 'P'+seat+' · '+(seat===2&&r.mode!=='online'?'AI':'玩家')+' · '+r.decks[seat-1].race;
}
function coachCards(name,cards){
  const row=studyBox('coachCards');
  row.append(elStudy('span',name));
  for(const card of cards)row.append(elStudy('b',card));
  return row;
}
function coachMetrics(entries){
  const list=elStudy('dl');
  list.className='coachMetrics';
  for(const [name,value] of entries){
    const pair=elStudy('div');
    pair.append(elStudy('dt',name),elStudy('dd',value));
    list.append(pair);
  }
  return list;
}
function renderCoach(root,report,analysis,jump){
  root.replaceChildren();
  const head=studyBox('coachHeading');
  head.append(elStudy('h3','逐場學習分析'));
  root.append(head);
  if(report.source==='review'||!analysis){
    root.append(elStudy('p',report.source==='review'?'本場僅供檢閱，未授權逐場學習分析。':'本場未附逐場分析，仍可檢閱下方行動。'));
    return;
  }
  const {profiles,steps,builds,learned,signals}=analysis;
  const human=report.mode==='online';
  head.append(elStudy('small',learned?'取得 '+signals+' 項學習線索':'本場未產生有效學習線索'));
  const tabs=studyBox('coachTabs'),views=studyBox('coachViews');
  tabs.setAttribute('role','group');tabs.setAttribute('aria-label','逐場分析項目');
  root.append(tabs,views);
  function panel(label,key,css){
    const button=elStudy('button',label),content=studyBox(css);
    content.id='coach'+key;content.hidden=true;
    button.setAttribute('aria-controls',content.id);button.setAttribute('aria-pressed','false');
    button.onclick=()=>{
      for(const b of tabs.children)b.setAttribute('aria-pressed',String(b===button));
      for(const block of views.children)block.hidden=block!==content;
    };
    tabs.append(button);views.append(content);
    return content;
  }
  const play=panel('雙方打法','Profiles','coachSides');
  const turns=panel('決策回顧','Steps','coachSteps');
  const decks=panel('構築檢視','Decks','coachSides');
  tabs.firstElementChild.click();
  for(const profile of profiles){
    const {seat,style,opening,core,chains,deck}=profile;
    const heading=coachSeat(report,seat);
    const box=studyBox('coachSide');
    box.dataset.seat=seat;
    box.append(elStudy('strong',heading),elStudy('small',report.scores[seat-1]+' 分 · '+(report.winner===seat?'勝':'敗')),
      elStudy('div',style));
    if(opening.length)box.append(coachCards('開局出牌',opening));
    if(core.length)box.append(coachCards('本場重點',core));
    if(chains.length)box.append(coachCards('跨回合',chains.map(pair=>pair.join(' → '))));
    play.append(box);
    const deckBox=studyBox('coachSide');
    deckBox.dataset.seat=seat;
    deckBox.append(elStudy('strong',heading),coachMetrics([['主牌',deck.main],['額外',deck.extra],['單位',deck.units],
      ['魔法',deck.spells],['法力',deck.mana],['防守',deck.defense],['反制',deck.counters]]));
    const checks=builds.filter(b=>b.seat===seat);
    if(!checks.length)deckBox.append(elStudy('p','本場沒有足夠線索建議換牌。'));
    for(const b of checks){
      deckBox.append(elStudy('div',b.detail),elStudy('p','可測試 · '+b.advice));
      if(b.add.length)deckBox.append(coachCards('候選牌',b.add));
    }
    decks.append(deckBox);
  }
  play.append(elStudy('p','打法依本場紀錄歸納。新策略須經自我對戰驗證才能套用。'));
  decks.append(elStudy('p','防守和反制可能包含同一張牌。建議僅供對照，簡單模式保留預組。'));
  if(!steps.length)turns.append(elStudy('p','沒有可對照的決策步驟。'));
  else turns.append(elStudy('p',human?'兩位真人的行動分別標示。可測試的改法仍待驗證。':'對照實際行動與可測試的改法。單次失利也可能是有利交換。'));
  for(const s of steps){
    const row=studyBox('coachStep'),action=studyBox('coachAction'),advice=studyBox('coachAdvice');
    row.dataset.seat=s.seat;
    const event=report.events[s.index],t=event?.turn??s.turn;
    const title=studyBox('coachStepTitle');
    title.append(elStudy('strong',coachSeat(report,s.seat)),elStudy('span',stepLabels[s.kind]||'決策'));
    if(report.events.some(e=>e.turn===t)||report.replays?.some(e=>e.turn===t)||report.decisions?.some(e=>e.turn===t)){
      const go=elStudy('button','重演第 '+t+' 回合 →');
      go.onclick=()=>jump(t,event);
      title.append(go);
    }
    action.append(elStudy('small','實際紀錄'),elStudy('strong',s.title));
    if(s.card)action.append(coachCards('',[s.card+(s.target?' → '+s.target:'')]));
    action.append(elStudy('div',s.detail));
    advice.append(elStudy('small','可測試的改法'),elStudy('div',s.advice));
    row.append(title,action,advice);turns.append(row);
  }
}
function renderEvidence(target,records){
  const rows=[];
  for(const entry of records){
    for(const [kind,label] of [['defense','防守魔法'],['counter','反制']]){
      const m=entry[kind];
      if(!m?.windows)continue;
      const unit=studyBox('coachEvidence');
      unit.append(elStudy('strong','第 '+entry.turn+' 回合 · '+label),coachMetrics([['時點',m.windows],['合法可用',m.ready],['已宣告',m.used],['有牌未用',m.held],['缺牌',m.empty],['條件不符',m.blocked]]));
      if(kind==='counter')unit.append(elStudy('small','玩家魔法有 '+m.resolved+' 次未被無效而進入結算，仍可能未達效果。'));
      rows.push(unit);
    }
  }
  if(!rows.length)return;
  const box=studyBox('replayEvidence');
  box.append(elStudy('h3','AI 可用的防守與反制'),elStudy('p','防守以首次戰鬥前及每次戰鬥間的決策時點計算，同一時點宣告多張也只計一次。反制以玩家施法次數計算。「有牌未用」指可合法宣告卻未使用。「條件不符」指有這類牌但時機或目標等條件不成立。'),...rows);
  target.append(box);
}
function renderReplays(matches){
  stopReplay();
  const root=$('studyReplay');
  root.replaceChildren();
  if(!matches.length){root.append(elStudy('p','此條件尚無可重演的戰況。'));return}
  const header=studyBox('replaySelect'),body=studyBox('replayBody'),brief=elStudy('p');
  // 先列能比較 AI 選項的對局。只改顯示順序，不更動已授權的匯出內容。
  const rows=matches.slice().sort((a,b)=>rank(b)-rank(a));
  function rank(r){
    return !r.replays?.length?0:r.mode==='solo'&&r.winner===1&&r.replays.some(t=>!t.outcome.win)?2:1;
  }
  const match=studySelect('replayMatch','選擇戰況',rows.map((r,i)=>[i,(i+1)+' · '+(rank(r)===2?'AI 敗局 · ':r.replays?.length?'有盤面 · ':'')+
    'v'+r.build+' · '+difficulties[r.level]+' · '+r.decks[0].race+' 對 '+r.decks[1].race+styleSuffix(r)]),header);
  const turn=studySelect('replayTurn','選擇回合',[],header);
  const coach=elStudy('section');
  coach.id='studyCoach';coach.tabIndex=-1;coach.setAttribute('aria-label','逐場學習分析');
  body.tabIndex=-1;
  root.append(header,brief,coach,body);
  function load(){
    const r=rows[match.selectedIndex],scenes=r.replays||[];
    const decisions=r.source==='review'||r.mode==='online'?[]:r.decisions||[];
    const turns=[...new Set([...r.events,...scenes,...decisions].map(e=>e.turn))].sort((a,b)=>a-b);
    const critical=new Set(r.events.filter(e=>['attackLoss','counterHit'].includes(e.kind)).map(e=>e.turn));
    turn.replaceChildren(...turns.map(t=>new Option('第 '+t+' 回合'+(scenes.some(s=>s.turn===t)?' · AI 進攻選項':critical.has(t)?' · 失利紀錄':''),t)));
    const loss=rank(r)===2?scenes.find(t=>!t.outcome.win):null;
    turn.value=loss?.turn??scenes[0]?.turn??[...critical].at(-1)??turns.at(-1);
    brief.textContent='P'+r.first+' 先手 · P'+r.winner+' 獲勝 · 總分 '+r.scores.join(' 比 ')+styleSuffix(r)+
      (r.source==='review'?' · 僅供檢閱':'')+(scenes.length?'':' · 本場僅有行動紀錄，無盤面與替代選項。');
    function draw(event){
      stopReplay();
      body.replaceChildren();
      const t=Number(turn.value),current=scenes.filter(s=>s.turn===t);
      if(current.length){
        const decision=studyBox('replayView');
        if(current.length>1){
          const pick=studySelect('replayPick','選擇關鍵進攻',current.map((s,i)=>[i,s.card+' → '+s.target]),body);
          pick.onchange=()=>renderDecision(decision,r,current[pick.selectedIndex]);
        }
        body.append(decision);
        renderDecision(decision,r,current[0]);
      }
      const combined=current.some(s=>s.outcome.turn===t+1);
      renderEvidence(body,decisions.filter(e=>e.turn===t||combined&&e.turn===t+1));
      const events=r.events.filter(e=>e.turn===t||combined&&e.turn===t+1);
      if(events.length)replayEvents(body,events,combined,Math.max(0,events.indexOf(event)));
      else body.append(elStudy('p','本回合沒有其他行動紀錄。'));
    }
    turn.onchange=()=>draw();draw();
    renderCoach(coach,r,studyData.coaching.get(r),(t,event)=>{
      turn.value=t;draw(event);
      const back=elStudy('button','↑ 回到逐場分析');
      back.className='coachBack';
      back.onclick=()=>{if(replayClock)$('replayPlay').click();coach.focus({preventScroll:true});coach.scrollIntoView({block:'start'})};
      body.prepend(back);
      body.focus({preventScroll:true});body.scrollIntoView({block:'start'});
    });
  }
  match.onchange=load;load();
}
// The AI always occupies P2 in solo reports, regardless of the selected perspective.
const personaNames={assault:'進攻型',guard:'防守型',balanced:'均衡型',control:'控制型',combo:'連動型',adaptive:'自適應型'};
function studyPersona(r){
  return studyStyle(r)?(Object.hasOwn(personaNames,r.aiPersona)?r.aiPersona:'unknown'):'';
}
function studyStyle(r){
  if(r.mode!=='solo'||!['normal','hard'].includes(r.level))return '';
  if(r.build>=201&&r.aiLine>=10&&r.aiPersona)return 'branch'+r.aiLine;
  if(r.build>=199&&r.aiLine>=2&&r.aiPersona)return r.aiLine===2?'third':'fourth';
  return [-1,0,1,2,3].includes(r.aiLine)?String(r.aiLine):'unknown';
}
function styleTitle(r){
  const key=studyStyle(r);
  if(!key)return '';
  if(key.startsWith('branch'))return '學習流派 · '+(studyData.lineEvolution?.active.find(x=>x.level===r.level&&x.race===r.decks[1].race&&x.branch===r.aiLine)?.name||r.aiLine);
  if(key==='unknown')return '未記錄流派';
  if(key==='-1')return '經典配牌';
  if(key==='2')return '第三流派 · 搶攻';
  if(key==='3')return '第四流派 · 守勢';
  const title=studyData.lineNames?.[r.decks[1].race]?.[r.aiLine];
  return (key==='0'?'第一流派':key==='third'?'第三流派':key==='fourth'?'第四流派':'第二流派')+(title?' · '+title:'');
}
function styleSuffix(r){
  const title=styleTitle(r);
  return title?' · '+title+(personaNames[r.aiPersona]?' · '+personaNames[r.aiPersona]:''):'';
}
function sampleTier(n){
  return n<30?'樣本不足':n<100?'初步觀察':n<300?'具參考價值':'樣本較充足';
}
function summarizeTactics(reports){
  const modes=new Map(['assault','guard','balanced','control','combo'].map(mode=>
    [mode,{games:0,turns:0,switches:0,observed:0,improved:0,delta:0}]));
  for(const {aiPersona,tactics} of reports){
    if(aiPersona!=='adaptive')continue;
    const seen=new Set();
    for(const [i,t] of tactics.entries()){
      const row=modes.get(t.mode),prev=tactics[i-1],next=tactics[i+1];
      row.turns++;
      if(!seen.has(t.mode)){row.games++;seen.add(t.mode)}
      if(!prev||prev.turn+1!==t.turn||prev.mode===t.mode)continue;
      row.switches++;
      if(next?.turn!==t.turn+1)continue;
      row.observed++;
      row.improved+=Number(next.gap>t.gap);
      row.delta+=next.gap-t.gap;
    }
  }
  return modes;
}
function renderTactics(root,matches){
  const logs=matches.filter(r=>studyStyle(r)&&r.tactics?.length);
  const adaptive=logs.filter(r=>r.aiPersona==='adaptive');
  root.append(elStudy('h2','自適應型 · 戰術切換'),
    elStudy('p','普通與困難各按種族共用學習資料。以下只統計 v193 起有回合紀錄的自適應對局，共 '+adaptive.length+' 場。每回合取 AI 第一次行動前的戰術，同場可用多種戰術。'));
  if(adaptive.length){
    root.append(studyTable(['戰術','使用場次','樣本','回合數','切入次數','可追蹤次數','分差改善率','平均分差變化'],
      [...summarizeTactics(adaptive)].map(([mode,s])=>[personaNames[mode],s.games,sampleTier(s.games),
        s.turns,s.switches,s.observed,ratio(s.improved,s.observed),s.observed?(s.delta/s.observed).toFixed(1):'—'])),
      elStudy('p','相鄰回合戰術改變算一次切入。比較切入當下與下回合的 AI 領先分數，缺下回合就不計改善率和平均變化。對手行動也會影響分差，不能據此判定戰術優劣。'));
  }
  if(!logs.length)return;
  const detail=elStudy('details'),panel=studyBox('tacticLog');
  detail.append(elStudy('summary','查看逐回合戰術（含固定性格，共 '+logs.length+' 場）'));
  const select=studySelect('tacticMatch','對局',logs.map((r,i)=>[String(i),
    (i+1)+' · v'+r.build+' '+difficulties[r.level]+' '+r.decks[1].race+' '+personaNames[r.aiPersona]+' 對 '+r.decks[0].race+' · AI '+(r.winner===2?'勝':'敗')]),detail);
  select.onchange=()=>{
    const {tactics}=logs[select.selectedIndex];
    panel.replaceChildren(studyTable(['回合','戰術','AI 分差','至下回合變化'],tactics.map(({turn,mode,gap},i)=>{
      const next=tactics[i+1];
      return ['T'+turn,personaNames[mode],gap,next?.turn===turn+1?next.gap-gap:'—'];
    })));
  };
  detail.append(panel);
  select.onchange();
  root.append(detail);
}
function renderLines(matches){
  const root=$('studyLines'),groups=new Map();
  let unknown=0;
  root.replaceChildren();
  for(const r of matches){
    const style=studyStyle(r);
    if(!style)continue;
    if(style==='unknown'){unknown++;continue}
    const race=r.decks[1].race,key=[race,r.level,style,studyPersona(r)].join('|');
    if(!groups.has(key))groups.set(key,{race,level:r.level,line:r.aiLine,title:styleTitle(r),persona:personaNames[r.aiPersona]||'未記錄',
      games:0,wins:0,margin:0,first:0,firstWins:0});
    const g=groups.get(key),win=Number(r.winner===2);
    g.games++;g.wins+=win;g.margin+=r.scores[1]-r.scores[0];
    if(r.first===2){g.first++;g.firstWins+=win}
  }
  const rows=[...groups.values()].sort((a,b)=>a.race.localeCompare(b.race,'zh-Hant')||
    studyLevels.indexOf(a.level)-studyLevels.indexOf(b.level)||a.line-b.line);
  const totals=new Map();
  for(const g of rows){
    const t=totals.get(g.persona)||{games:0,wins:0,margin:0};
    t.games+=g.games;t.wins+=g.wins;t.margin+=g.margin;totals.set(g.persona,t);
  }
  if(totals.size)root.append(elStudy('h2','戰術性格勝率'),
    elStudy('p','從 v189 開始，依開局選擇的性格統計。每場只計一次，均衡、控制與連動保留歷史選擇。樣本依篩選後場次分級，未滿 30 場不足，30 至 99 場初步觀察，100 至 299 場具參考價值，300 場以上較充足。'),
    studyTable(['戰術性格','場次','AI 勝場','AI 勝率','平均分差','樣本'],['進攻型','防守型','自適應型','均衡型','控制型','連動型','未記錄'].filter((name,i)=>i<3||totals.has(name)).map(name=>{
      const t=totals.get(name);
      return t?[name,t.games,t.wins,ratio(t.wins,t.games),(t.margin/t.games).toFixed(1),sampleTier(t.games)]:[name,0,0,'—','—',sampleTier(0)];
    })));
  renderTactics(root,matches);
  root.append(elStudy('h2','AI 組牌表現 · 流派與戰術性格'),
    elStudy('p','只計單機普通與困難，固定從 AI 角度統計。平均分差為 AI 得分減玩家得分。先、後手欄顯示勝場／場次。'),
    studyTable(['AI 種族','難度','配牌流派','場次','AI 勝場','AI 勝率','平均分差','AI 先手','AI 後手','戰術性格','樣本'],
      rows.map(g=>[g.race,difficulties[g.level],g.title,g.games,g.wins,ratio(g.wins,g.games),
        (g.margin/g.games).toFixed(1),g.first?g.firstWins+'／'+g.first:'—',
        g.games>g.first?(g.wins-g.firstWins)+'／'+(g.games-g.first):'—',g.persona,sampleTier(g.games)]),
      '目前篩選條件下沒有已記錄配牌的對局。'),
    elStudy('p','從 v144 開始記錄。'+(unknown?'本次有 '+unknown+' 場未記錄流派，未列入比較。':'')+
      '樣本量與對手組成會影響勝率。此表不代表自我對戰驗證結果。'));
}
function renderStudy(){
  const races=new Map(),cards=new Map(),combos=new Map(),decks=new Map(),loss=new Map(),matchups=new Map();
  const selectedMatches=[];
  const cpu=$('studySeat').value==='cpu',level=$('studyLevel').value,race=$('studyRace').value;
  let sides=0,victories=0,matches=0;
  const style=$('studyStyle').value,persona=$('studyPersona').value;
  const build=$('studyBuild').value,source=$('studySource').value;
  for(const r of studyData.reports.concat(studyData.manual)){
    if(build&&String(r.build)!==build)continue;
    if(source&&source!==(r.source==='legacy'||r.source==='review'?r.source:'anonymous'))continue;
    if(level&&r.level!==level)continue;
    if(persona&&studyPersona(r)!==persona)continue;
    if(style&&(style==='lines'?!['0','1','third','fourth'].includes(studyStyle(r)):studyStyle(r)!==style))continue;
    let counted=false;
    for(const i of [0,1]){
      const d=r.decks[i],enemy=r.decks[1-i];
      if((i===1&&r.mode!=='online')!==cpu||race&&d.race!==race)continue;
      if(!counted){matches++;counted=true;selectedMatches.push(r)}
      const won=Number(r.winner===i+1);sides++;victories+=won;
      function tally(map,name,used=false){
        const v=map.get(name)||{name,n:0,w:0,used:0};
        v.n++;v.w+=won;v.used+=Number(used);map.set(name,v);
      }
      tally(races,d.race);tally(matchups,d.race+' 對 '+enemy.race);
      const actions=r.events.filter(e=>e.actor===i+1);
      const used=new Set(actions.filter(e=>['play','summon','spell','counter','effect'].includes(e.kind)).map(e=>e.card));
      const list=Object.entries(d.cards).sort();
      tally(decks,d.race+' · '+list.map(([n,k])=>n+(k>1?' ×'+k:'')).join('、'));
      for(const [n] of list)tally(cards,n,used.has(n));
      let last;
      const pairs=new Set();
      for(const e of actions){
        if(e.kind==='attackLoss')tally(loss,e.card+' → '+(e.target||'對手'));
        if(!['play','summon','spell'].includes(e.kind))continue;
        if(last&&e.turn===last.turn&&e.card!==last.card)pairs.add(last.card+' → '+e.card);
        last=e;
      }
      for(const n of pairs)tally(combos,n);
    }
  }
  const top=m=>[...m.values()].sort((a,b)=>b.n-a.n||b.w-a.w);
  const stats=$('studyStats');stats.replaceChildren();
  for(const [title,val] of [['對戰場次',matches],['操作方樣本',sides],['勝率',ratio(victories,sides)],['不同牌組',decks.size]]){
    const box=elStudy('div',title);box.append(elStudy('b',val));stats.append(box);
  }
  const tables=$('studyTables');tables.replaceChildren();
  renderLines(selectedMatches);
  renderReplays(selectedMatches);
  function group(title,map,limit=20){
    tables.append(elStudy('h2',title),studyTable(['名稱','樣本','勝場','勝率'],top(map).slice(0,limit).map(x=>[x.name,x.n,x.w,ratio(x.w,x.n)])));
  }
  group('種族表現',races);
  tables.append(elStudy('p','連線每場有兩位真人，分別計算。切換操作方可單獨檢查電腦表現。'));
  group('常見對手',matchups);
  tables.append(elStudy('h2','熱門卡牌'),studyTable(['卡名','組入場次','組入率','使用或發動場次','組入勝率'],
    top(cards).slice(0,30).map(x=>[x.name,x.n,ratio(x.n,sides),x.used,ratio(x.w,x.n)])));
  group('同回合常見出牌順序',combos);
  tables.append(elStudy('h2','進攻失敗紀錄'),elStudy('p','可用來查找需檢討的攻防。單次戰鬥落敗仍可能是合理的交換。'),
    studyTable(['進攻方 → 防守方','落敗次數'],top(loss).slice(0,12).map(x=>[x.name,x.n])));
  group('常見牌組（含額外牌）',decks,8);
}
for(const id of ['studyLevel','studyRace','studySeat','studySource','studyBuild','studyStyle','studyPersona'])$(id).onchange=renderStudy;
$('studyImport').onclick=()=>{
  if(!studyData?.eligible||studyRequest)return;
  if(confirm('要補入 '+studyData.eligible+' 份 v99 以前供改善 AI 操作的戰況嗎？只會加入符合條件的匿名資料。重複戰況會自動略過。'))loadStudy('importHistory');
};
$('studyPause').onclick=()=>loadStudy(studyData.paused?'resume':'pause');
$('studyRollback').onclick=()=>{if(confirm('還原至上一版策略並暫停驗證？'))loadStudy('rollback')};
$('studyDisable').onclick=()=>{if(confirm('切回全部內建策略並暫停驗證？'))loadStudy('disable')};
$('studyExport').onclick=()=>{
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([JSON.stringify(studyData.reports)],{type:'application/json'}));
  a.download='xtcg-anonymous-v'+studyData.build+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
};
lock();
