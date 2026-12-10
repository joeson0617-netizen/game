export function makeHost(seed){
  const node={style:{},value:'',innerHTML:'',addEventListener(){}};
  const document={readyState:'loading',body:node,addEventListener(){},getElementById:()=>node,querySelectorAll:()=>[]};
  const math=Object.create(Math);
  math.random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  const tasks=[];
  let pendingChoice=false,clock=0;
  function choose(){pendingChoice=true;throw Error('此操作需要玩家選擇');}
  return {document,window:{},localStorage:{getItem:()=>null},Math:math,alert:choose,prompt:choose,confirm:choose,
    setTimeout(fn,ms=0){const t={fn,time:clock+ms};tasks.push(t);return t;},
    clearTimeout(t){if(t)t.cancelled=true;},
    drain(){
      let steps=0;
      while(tasks.length){
        if(++steps>1000)throw Error('對戰事件數量超出限制');
        tasks.sort((a,b)=>a.time-b.time);
        const t=tasks.shift();clock=t.time;if(!t.cancelled)t.fn();
      }
      if(pendingChoice)throw Error('此操作需要玩家選擇');
    }
  };
}
