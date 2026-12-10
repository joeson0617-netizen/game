class BattleChoiceWait{
  constructor(answer){this.answer=answer;}
}
function battleRun(iterator){
  function advance(method,value){
    while(true){
      const step=iterator[method](value);
      if(step.done)return step.value;
      if(step.value instanceof BattleChoiceWait)return new BattleChoiceWait(
        step.value.answer.then(v=>advance('next',v),e=>advance('throw',e)).then(v=>v instanceof BattleChoiceWait?v.answer:v));
      value=step.value;method='next';
    }
  }
  return advance('next');
}
function battleIter(list,method,callback,...rest){
  if(!Array.isArray(list)||list[method]!==Array.prototype[method])return list[method](callback,...rest);
  return battleRun((function*(){
    const out=[],length=list.length;
    let acc=rest[0],hasAcc=rest.length>0;
    for(let i=0;i<length;i++){
      if(!(i in list)&&method!=='find'&&method!=='findIndex'){if(method==='map')out.length++;continue;}
      const item=list[i];
      if(method==='reduce'){
        if(hasAcc)acc=yield callback(acc,item,i,list);else{acc=item;hasAcc=true;}
        continue;
      }
      const v=yield callback.call(rest[0],item,i,list);
      if(method==='map')out.push(v);
      if(method==='flatMap'){if(Array.isArray(v))out.push(...v);else out.push(v);}
      if(method==='filter'&&v)out.push(item);
      if(method==='some'&&v)return true;
      if(method==='every'&&!v)return false;
      if(method==='find'&&v)return item;
      if(method==='findIndex'&&v)return i;
    }
    if(method==='reduce'){if(!hasAcc)throw TypeError('Reduce of empty array');return acc;}
    if(['map','filter','flatMap'].includes(method))return out;
    if(method==='some')return false;
    if(method==='every')return true;
    if(method==='findIndex')return -1;
  })());
}
if(typeof HTMLDialogElement!=='undefined'){
  window.localBattleChoice=function(owner,message,labels,names){
    return new BattleChoiceWait(new Promise(resolve=>{
      const panel=document.createElement('dialog');let selected=false;
      panel.addEventListener('cancel',e=>e.preventDefault());
      choiceContents(panel,message,labels,names,i=>{
        if(selected)return;selected=true;panel.close();panel.remove();resolve(i);
      },DUEL?earlyBannerMarkup([DUEL.p1,DUEL.p2],1,DUEL.gameResult):'');
      document.body.appendChild(panel);panel.showModal();
    }));
  };
}
