// Credentials and report text live only in this page. Never persist them in the game.
const $=id=>document.getElementById(id);
const statusLabels={new:'待處理',doing:'處理中',fixed:'已修復'};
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

async function request(params,controller,patch){
  const url=new URL('/api/feedback',location.origin);
  for(const [key,value] of Object.entries(params))if(value)url.searchParams.set(key,value);
  const headers={Authorization:'Bearer '+token};
  if(patch)headers['Content-Type']='application/json';
  const timer=setTimeout(()=>controller.abort('timeout'),20000);
  try{
    const response=await fetch(url,{method:patch?'PATCH':'GET',headers,
      body:patch?JSON.stringify(patch):undefined,signal:controller.signal,
      credentials:'omit',redirect:'error',cache:'no-store',mode:'same-origin',referrerPolicy:'no-referrer'});
    const result=await response.json().catch(()=>null);
    if(!response.ok){
      let message=result?.error||'回報服務暫時無法使用，請稍後重試。';
      if(response.status===401)message='管理金鑰不正確，請重新輸入。';
      if(response.status===503&&message.includes('金鑰'))message='尚未設定管理金鑰。請在 Pages 正式環境設定 FEEDBACK_ADMIN_KEY，並重新部署。';
      throw Object.assign(new Error(message),{status:response.status});
    }
    if(!result||(!patch&&(!Array.isArray(result.reports)||!result.counts))||
       (patch&&(result.id!==patch.id||result.status!==patch.status||result.revision!==patch.revision+1))){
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
  $('loadMore').disabled=$('refresh').disabled=loading;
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
  button.append(top,span('rowName',label),span('snippet',row.description));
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
// Keep the same disclosure state while updating the status of an immutable report.
function renderBattle(row){
  const panel=$('battle'),battle=row?.battle;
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
$('refresh').onclick=()=>load();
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
lock();
