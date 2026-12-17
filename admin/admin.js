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
function closeStudy(){
  studyRequest?.abort();studyRequest=studyData=null;
  importingHistory=historyChanged=false;
  $('learning').hidden=$('studyLoaded').hidden=true;
  $('studyImportBox').hidden=$('studyReceipt').hidden=true;
  for(const id of ['studyStats','studyTables','studyPolicy','studyHistory','studyState','studyMessage','studyRace','studyBuild','studyReceipt','studyEligible'])$(id).replaceChildren();
  for(const id of ['studySource','studyLevel','studySeat'])$(id).selectedIndex=0;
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
      body:JSON.stringify(body),signal:controller.signal,cache:'no-store',mode:'same-origin',redirect:'error',credentials:'omit',referrerPolicy:'no-referrer'});
    const result=await res.json().catch(()=>null);
    if(studyRequest!==controller)throw Error();
    if(res.status===401){lock('請重新登入。');throw Error()}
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
async function loadStudy(action){
  if(!token||$('learning').hidden||importingHistory)return;
  studyRequest?.abort();
  const ctl=studyRequest=new AbortController();
  $('studyLoaded').hidden=true;text('studyState','');text('studyMessage','正在讀取戰況…');
  $('studyReceipt').hidden=true;
  try{
    if(action==='importHistory'){
      importingHistory=true;updateControls();
      await importHistory(ctl);
    }else if(action)await studyApi({action,build:studyData.build,revision:studyData.revision},ctl);
    if(ctl!==studyRequest)return;
    let data;
    await studyPages('dashboard',ctl,page=>{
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
    studyData=data;
    text('studyState','v'+data.build+' · 策略版次 '+data.revision+' · '+(data.paused?'驗證已暫停':data.pending?'待驗證 · '+difficulties[data.pending.level]+' '+data.pending.race:'開放驗證'));
    const legacy=data.reports.filter(r=>r.source==='legacy').length;
    text('studyMessage','學習資料 '+data.reports.length+' 場（匿名 '+(data.reports.length-legacy)+'、舊版手動 '+legacy+'）。'+
      (warning||'另有 '+data.manual.length+' 場手動回報僅供分析。')+
      (data.skipped?'有 '+data.skipped+' 份附件無法核對，已略過。':''));
    $('studyImportBox').hidden=!data.eligible;
    text('studyEligible',data.eligible+' 份舊版回報可補入學習中心');
    text('studyPause',data.paused?'恢復驗證':'暫停驗證');
    $('studyRollback').disabled=!data.canRollback;
    const policies=Object.entries(data.policy).flatMap(([level,map])=>Object.entries(map).map(([race,r])=>[
      difficulties[level],race,r.attack+'%',r.keep.join('、'),r.play.join('、'),r.pairs.map(p=>p.join(' → ')).join('、'),r.protect.join('、'),r.include.join('、'),
      (r.spells||[]).join('、'),(r.counters||[]).map(p=>p.join(' → ')).join('、')]));
    $('studyDisable').disabled=!policies.length;
    $('studyExport').disabled=!data.reports.length;
    const combined=data.reports.concat(data.manual);
    studyOptions('studyRace','全部種族',[...new Set(combined.flatMap(r=>r.decks.map(d=>d.race)))].sort());
    studyOptions('studyBuild','全部版本',[...new Set([data.build,...combined.map(r=>r.build)])].sort((a,b)=>b-a),n=>'v'+n);
    $('studyPolicy').replaceChildren(studyTable(['難度','種族','進攻調整','留牌','優先出牌','順序','保護','組牌候選','施法','敵方魔法 → 反制'],policies,'尚未有通過驗證的策略，目前使用遊戲內建設定。'));
    $('studyHistory').replaceChildren(studyTable(['台灣時間','遊戲版本','難度','種族','組數','原勝率','新勝率','轉勝／轉敗','錯誤','結果'],
      data.history.map(h=>[full.format(h.at),h.build?'v'+h.build:'—',difficulties[h.level],h.race,h.pairs,ratio(h.baseWins,h.pairs),ratio(h.candidateWins,h.pairs),h.better+'／'+h.worse,h.errors,h.reason]),'尚無驗證紀錄。'));
    renderStudy();$('studyLoaded').hidden=false;
  }catch(e){if(studyRequest===ctl)text('studyMessage',e.message+'，請重新整理。')}
  finally{
    if(ctl===studyRequest){
      studyRequest=null;
      importingHistory=false;updateControls();
    }
  }
}
function ratio(n,d){return d?(100*n/d).toFixed(1)+'%':'—'}
function elStudy(tag,label){const node=document.createElement(tag);node.textContent=label;return node}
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
function renderStudy(){
  const races=new Map(),cards=new Map(),combos=new Map(),decks=new Map(),loss=new Map(),matchups=new Map();
  const cpu=$('studySeat').value==='cpu',level=$('studyLevel').value,race=$('studyRace').value;
  let sides=0,victories=0,matches=0;
  const build=$('studyBuild').value,source=$('studySource').value;
  for(const r of studyData.reports.concat(studyData.manual)){
    if(build&&String(r.build)!==build)continue;
    if(source&&source!==(r.source==='legacy'||r.source==='review'?r.source:'anonymous'))continue;
    if(level&&r.level!==level)continue;
    let counted=false;
    for(const i of [0,1]){
      const d=r.decks[i],enemy=r.decks[1-i];
      if((i===1&&r.mode!=='online')!==cpu||race&&d.race!==race)continue;
      if(!counted){matches++;counted=true}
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
for(const id of ['studyLevel','studyRace','studySeat','studySource','studyBuild'])$(id).onchange=renderStudy;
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
