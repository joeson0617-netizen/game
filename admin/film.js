import {scan,picture} from './film-reader.js';
const $=key=>document.getElementById('film'+key);
const node=(tag,s)=>{const n=document.createElement(tag);n.textContent=s;return n};
const labels={play:'優先出牌',keep:'起手保留',protect:'保護後排',spells:'施放魔法',pairs:'同回合連動',chains:'跨回合連動',include:'組牌候選'};
const states={waiting:'待排程',pending:'驗證中',retest:'待複驗',unchanged:'策略相同',skipped:'未觀察到變化',passed:'當次通過',rejected:'未採用'};
function clock(ms){
  const pad=n=>String(n).padStart(2,'0');
  return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(pad).join(':')+'.'+String(ms%1000).padStart(3,'0');
}
function options(key,rows,previous){
  const s=$(key);
  s.replaceChildren(...rows.map(([v,label])=>new Option(label,v)));
  if(rows.some(([v])=>String(v)===previous))s.value=previous;
}
function canvas(w,h){
  const c=document.createElement('canvas');c.width=w;c.height=h;return c;
}
// Locate the main area of change. Hands, lighting and camera cuts can produce the same signal as a move.
function changed(a,b){
  const c=canvas(96,54),ctx=c.getContext('2d',{willReadFrequently:true});
  const pixels=image=>{ctx.drawImage(image,0,0,96,54);return ctx.getImageData(0,0,96,54).data};
  const x=pixels(a),y=pixels(b);
  let left=96,top=54,right=0,bottom=0,n=0;
  for(let i=0;i<x.length;i+=4){
    if(Math.abs(x[i]-y[i])+Math.abs(x[i+1]-y[i+1])+Math.abs(x[i+2]-y[i+2])<100)continue;
    const u=(i/4)%96,v=Math.floor(i/384);n++;
    left=Math.min(left,u);right=Math.max(right,u+1);top=Math.min(top,v);bottom=Math.max(bottom,v+1);
  }
  return n<6?[0,0,b.width,b.height]:[left*b.width/96,top*b.height/54,(right-left)*b.width/96,(bottom-top)*b.height/54];
}
// Compare the RGB cells in four orientations against all printed artworks, then rank distinct card names.
export function rank(source,box,prints){
  const sample=canvas(120,160),ctx=sample.getContext('2d',{willReadFrequently:true});
  ctx.imageSmoothingQuality='high';
  const scores=new Map();
  for(let rotation=0;rotation<4;rotation++){
    ctx.save();ctx.translate(60,80);ctx.rotate(rotation*Math.PI/2);
    const w=rotation%2?160:120,h=rotation%2?120:160;
    ctx.drawImage(source,...box,-w/2,-h/2,w,h);ctx.restore();
    const pixels=ctx.getImageData(0,0,120,160).data,cells=new Float32Array(144);
    for(let y=0;y<160;y++)for(let x=0;x<120;x++){
      const i=(Math.floor(y/20)*6+Math.floor(x/20))*3,offset=(y*120+x)*4;
      for(let k=0;k<3;k++)cells[i+k]+=pixels[offset+k];
    }
    for(let i=0;i<144;i++)cells[i]/=400;
    for(const {name,data} of prints){
      let d=0;
      for(let i=0;i<144;i++)d+=(cells[i]-data[i])**2;
      if(!scores.has(name)||scores.get(name)>d)scores.set(name,d);
    }
  }
  return [...scores].sort((a,b)=>a[1]-b[1]).slice(0,3).map(([name,s])=>({name,error:Math.sqrt(s/144)}));
}
export async function mount(request,signal){
  const [catalog,initial]=await Promise.all([
    fetch('/admin/film-cards.json',{signal,cache:'no-store'}).then(r=>r.json()),request({action:'filmList'})]);
  signal.throwIfAborted();
  const {cards,races,neutral}=catalog,prints=[];
  for(const c of cards)for(const s of c.prints){
    const data=new Uint8Array(144);
    for(const [i,ch] of Array.from(atob(s)).entries()){
      const v=ch.charCodeAt(0);data[2*i]=(v>>4)*17;data[2*i+1]=(v&15)*17;
    }
    prints.push({name:c.name,data});
  }
  const on=(key,event,fn)=>$(key).addEventListener(event,fn,{signal});
  const local=new Map();
  let library=initial,busy=false,version=0,ready=false,current=null,drag=null,timer,focus='Card';
  const report=s=>{if(!signal.aborted)$('Status').textContent=s};
  const selected=()=>library.films.find(f=>f.hash===$('List').value);
  const at=(f,n)=>clock(f.first+n*1000/f.fps);
  const pending=f=>f.points.filter(p=>!p.decision).length;
  const raceOptions=races.map(r=>[r,r]);
  options('Race',[['','選擇種族'],...raceOptions]);options('Opponent',[['','未確認'],...raceOptions]);
  options('Filter',[['','所有種族'],...raceOptions]);options('Kind',Object.entries(labels));
  function validNames(){
    const race=$('Race').value,k=$('Kind').value;
    return cards.filter(c=>c.eligible&&(!race||c.race===race||neutral.includes(c.race))&&
      (k==='keep'?c.free:k==='spells'?!c.unit:['chains','include'].includes(k)||c.unit)).map(c=>c.name);
  }
  function fields(){
    $('Follow').hidden=!['pairs','chains'].includes($('Kind').value);focus='Card';
    $('Names').replaceChildren(...validNames().map(n=>new Option(n,n)));
  }
  on('Race','change',fields);on('Kind','change',fields);
  for(const id of ['Card','Second'])on(id,'focus',()=>focus=id);
  function controls(){
    for(const k of ['Refresh','Choose','Folder','Files','Dir','List','Point','Prev','Next','Seek','Kind','Race','Opponent','Card','Second','Ignore'])$(k).disabled=busy;
    $('Approve').disabled=busy||!ready;
  }
  async function run(fn){
    if(busy||signal.aborted)return;
    busy=true;controls();
    try{await fn()}
    catch(e){if(!signal.aborted)report(e.message||'處理失敗，請重新整理')}
    finally{busy=false;if(!signal.aborted){$('Progress').hidden=true;controls()}}
  }
  function results(){
    const root=$('Results'),all=library.lessons,filter=$('Filter').value;
    const list=all.filter(v=>!filter||v.race===filter);
    const tests=list.flatMap(v=>Object.values(v.status));
    root.replaceChildren(node('p',list.length+' 項已確認戰術 · '+tests.filter(s=>s.state==='passed').length+' 項難度驗證曾通過 · '+
      tests.filter(s=>['waiting','pending','retest'].includes(s.state)).length+' 項待驗證'));
    for(const v of list.slice().reverse()){
      const row=node('article','');
      row.append(node('strong',v.race+(v.opponent?' 對 '+v.opponent:'')+' · '+v.topic),node('small',v.source));
      for(const [level,result] of Object.entries(v.status)){
        const c=result.comparison,rate=n=>(100*n/c.pairs).toFixed(1)+'%';
        let s=(level==='hard'?'困難':'普通')+' · '+states[result.state];
        if(c)s+=' · 原策略 '+rate(c.baseWins)+' → 候選 '+rate(c.candidateWins)+'（'+c.pairs+' 組）';
        row.append(node('p',s));
        if(result.reason)row.append(node('small',result.reason));
      }
      root.append(row);
    }
  }
  on('Filter','change',results);
  on('Panel','filmUpdate',event=>{
    const updated=new Map(event.detail.filter(v=>v.kind==='batch').map(v=>[v.id,v]));
    library.lessons=library.lessons.map(v=>updated.get(v.id)||v);
    results();
  });
  function match(box){
    if(!current)return;
    const c=$('Now'),ctx=c.getContext('2d');
    ctx.drawImage(current,0,0);ctx.lineWidth=Math.max(2,c.width/360);ctx.strokeStyle='#80ffe1';ctx.strokeRect(...box);
    const best=rank(current,box,prints);
    const good=best[0].error<19&&best[0].error<best[1].error*.86;
    $('Match').textContent=(good?'卡圖相近，請核對':'低可信度，請框選單張卡面或手動輸入')+' · 點選候選可填入卡名';
    $('Suggestions').replaceChildren(...best.map(({name})=>{
      const btn=node('button',name);
      btn.onclick=()=>{
        if(busy)return;
        $(focus).value=name;
        const race=cards.find(c=>c.name===name)?.race;
        if(!$('Race').value&&races.includes(race)){$('Race').value=race;fields()}
      };
      return btn;
    }));
  }
  const position=e=>{
    const c=$('Now'),b=c.getBoundingClientRect();
    return [Math.max(0,Math.min(c.width,(e.clientX-b.left)*c.width/b.width)),Math.max(0,Math.min(c.height,(e.clientY-b.top)*c.height/b.height))];
  };
  on('Now','pointerdown',e=>{if(ready&&!busy){drag=position(e);$('Now').setPointerCapture(e.pointerId)}});
  on('Now','pointercancel',()=>drag=null);
  function box(e){
    const [x,y]=position(e),[a,b]=drag;
    return [Math.min(a,x),Math.min(b,y),Math.abs(a-x),Math.abs(b-y)];
  }
  on('Now','pointermove',e=>{
    if(!drag||!current)return;
    const ctx=$('Now').getContext('2d');ctx.drawImage(current,0,0);ctx.strokeRect(...box(e));
  });
  on('Now','pointerup',e=>{
    if(!drag||!current)return;
    const b=box(e);drag=null;
    if(b[2]>=6&&b[3]>=6)match(b);
  });
  function clearFrame(){
    version++;clearTimeout(timer);current=drag=null;ready=false;controls();
    $('Suggestions').replaceChildren();$('Match').textContent='';$('Time').textContent='';
    for(const k of ['Before','Now'])$(k).width=300;
  }
  function seek(){
    clearFrame();
    const f=selected(),n=Number($('Seek').value),video=local.get(f.hash),key=version;
    $('Time').textContent=at(f,n);$('Match').textContent=video?'正在比對畫面…':'請重新加入相同分析包以查看畫面。';
    if(!video)return;
    timer=setTimeout(async()=>{
      try{
        const w=video.parts[0].m.width,h=video.parts[0].m.height;
        for(const [target,i] of [['Before',Math.max(0,n-1)],['Now',n]]){
          const img=await picture(video,i);
          try{
            if(key!==version||signal.aborted)return;
            const c=$(target);c.width=w;c.height=h;c.getContext('2d').drawImage(img,0,0,w,h);
          }finally{img.close()}
        }
        current=canvas(w,h);current.getContext('2d').drawImage($('Now'),0,0);
        match(changed($('Before'),current));ready=true;controls();
      }catch(e){if(key===version&&!signal.aborted)$('Match').textContent='無法比對 · '+e.message}
    },90);
  }
  on('Seek','input',seek);
  on('Prev','click',()=>{$('Seek').stepDown();seek()});
  on('Next','click',()=>{$('Seek').stepUp();seek()});
  function point(){
    $('Card').value=$('Second').value='';focus='Card';
    $('Seek').value=selected().points[Number($('Point').value)].frame;seek();
  }
  on('Point','change',point);
  function choose(){
    clearFrame();
    const f=selected();$('Detail').textContent='';$('Check').hidden=true;
    if(!f)return;
    $('Race').value=$('Opponent').value='';fields();
    const labels=f.points.map((p,i)=>[i,at(f,p.frame)+' · '+(p.motion===null?'起始畫面':'變化 '+p.motion+'%')]).filter(([i])=>!f.points[i].decision);
    const metadata=local.get(f.hash)?.parts[0].m,hint=metadata?.firstPlayerHint;
    $('Detail').textContent=(metadata?'分析包 '+metadata.batch+' · ':'')+f.parts+' 包 · '+f.frames+' 張 · 每秒 '+f.fps+' 張 · '+pending(f)+' 段待確認'+
      (typeof hint==='string'&&hint?' · 先手提示 '+hint.slice(0,16):'')+
      (!local.has(f.hash)&&labels.length?' · 重新選取原分析包即可繼續核對':'');
    if(!labels.length||!local.has(f.hash))return;
    const last=local.get(f.hash).selection;
    if(last){$('Race').value=last.race;$('Opponent').value=last.opponent;fields()}
    $('Check').hidden=false;
    options('Point',labels);$('Seek').max=f.frames-1;point();
  }
  on('List','change',choose);
  function draw(hash){
    const {films,lessons}=library;
    $('Counts').textContent=films.length+' 部影片　'+films.reduce((n,f)=>n+pending(f),0)+' 段待確認　'+lessons.length+' 項已確認';
    options('List',films.length?films.map(f=>[f.hash,(local.has(f.hash)?'已載入 · ':'')+f.hash.slice(0,10)+' · '+
      (pending(f)?pending(f)+' 段待確認':'已核對')+' · '+f.points.filter(p=>p.decision&&p.decision!=='ignored').length+' 項戰術']):[['','尚未匯入影片']],hash);
    choose();results();
  }
  async function reload(hash){
    library=await request({action:'filmList'});signal.throwIfAborted();draw(hash);
  }
  on('Refresh','click',()=>run(async()=>{await reload($('List').value);report('已更新影片與驗證狀態。')}));
  for(const [button,input] of [['Choose','Files'],['Folder','Dir']]){
    on(button,'click',()=>$(input).click());
    on(input,'change',()=>{
      const files=Array.from($(input).files).filter(f=>/\.zip$/i.test(f.name));$(input).value='';
      if(!files.length){report('請選擇 ZIP 分析包。');return}
      run(async()=>{
        const progress=$('Progress');progress.hidden=false;progress.removeAttribute('value');
        $('Problems').hidden=true;
        report('正在核對分包與時間碼…');
        const {videos,errors,repeated}=await scan(files,(n,label)=>report('已讀取 '+n+' 包 · '+label),signal);
        signal.throwIfAborted();
        const list=Array.from(videos.values(),v=>v.summary);
        let added=0;
        progress.max=Math.max(1,list.length);progress.value=0;
        for(let i=0;i<list.length;i+=50){
          report('正在登記影片 '+i+' / '+list.length);
          const response=await request({action:'filmImport',films:list.slice(i,i+50)});
          signal.throwIfAborted();added+=response.added;progress.value=Math.min(i+50,list.length);
        }
        for(const [hash,video] of videos)local.set(hash,video);
        await reload(list[0]?.hash);
        $('Problems').hidden=!errors.length;
        $('Problems').querySelector('summary').textContent=errors.length+' 項異常 · 查看缺包或格式問題';
        $('Problems').querySelector('ul').replaceChildren(...errors.map(s=>node('li',s)));
        report('新增 '+added+' 部 · 已登記 '+(list.length-added)+' 部 · 重複略過 '+repeated+' 項 · 異常 '+errors.length+' 項');
      });
    });
  }
  function decide(skip){
    if(!skip&&!ready)return;
    const f=selected(),point=Number($('Point').value);
    if(!f||!f.points[point]||f.points[point].decision)return;
    const b={action:'filmReview',hash:f.hash,point,kind:skip?'ignore':$('Kind').value};
    if(!skip){
      b.frame=Number($('Seek').value);b.race=$('Race').value;b.opponent=$('Opponent').value||null;
      b.cards=[$('Card').value.trim()];if(!$('Follow').hidden)b.cards.push($('Second').value.trim());
      const valid=validNames();
      if(!b.race||!b.cards.every(c=>valid.includes(c))){report('請選擇種族，並核對牌名、所屬種族及戰術類型。');return}
    }else if(!confirm('略過此片段後將不再列入待確認，確定略過？'))return;
    run(async()=>{
      await request(b);
      signal.throwIfAborted();
      if(!skip)local.get(f.hash).selection={race:b.race,opponent:b.opponent||''};
      await reload(f.hash);
      report(skip?'已略過，未加入驗證。':'已加入影片戰術庫。普通與困難將分別驗證。');
    });
  }
  on('Approve','click',()=>decide(false));on('Ignore','click',()=>decide(true));
  signal.addEventListener('abort',()=>{
    version++;clearTimeout(timer);local.clear();current=null;library=null;
    for(const k of ['Results','Suggestions','List','Names','Point','Counts','Detail','Match','Time'])$(k).replaceChildren();
    for(const k of ['Before','Now']){$(k).width=300;$(k).height=150}
    for(const k of ['Files','Dir','Card','Second'])$(k).value='';
    $('Problems').querySelector('summary').textContent='';
    $('Problems').querySelector('ul').replaceChildren();$('Problems').hidden=$('Progress').hidden=$('Check').hidden=true;
  },{once:true});
  $('Panel').hidden=false;draw();controls();report('選取分析包後自動檢查，僅送出已確認的戰術供驗證。');
}
