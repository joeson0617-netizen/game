import {appendFileSync} from 'node:fs';
import {BUILD,SIMULATOR} from './learning-version.mjs';
import {simulatorId} from './simulator-id.mjs';
import * as arena from './selfplay.mjs';
import {TRIAL_PAIRS} from './strategy.mjs';
import {changed,screenPlan,finishScreen,validResult,validScreen,validStudy} from './screen.mjs';

const interrupted=errors=>({pairs:0,better:0,worse:0,same:0,baseWins:0,candidateWins:0,errors});
// A progress outage must never turn a finished comparison into a failed one.
// Coalesce updates while a request is in flight. No deck or match data is sent.
function reporter(job,call){
  const controller=new AbortController();
  let queued,writing,upgrade;
  async function flush(){
    while(queued){
      const next=queued;
      queued=null;
      try{
        const reply=await call(next,5000);
        if(reply.versionChanged){
          upgrade=reply;
          queued=null;
          controller.abort();
        }
      }catch{console.warn('暫時無法回報驗證進度，繼續對戰')}
    }
    writing=null;
  }
  return {
    signal:controller.signal,
    mark(stage,done,variant,checkpoint,screening){
      if(job.checkpoint&&(stage!=='trial'||done<job.progress?.done))return;
      if(upgrade||!job.reportProgress||!checkpoint&&done%(stage==='screen'?16:64)!==0)return;
      queued={action:'heartbeat',id:job.id,revision:job.revision,stage,done,variant,...(checkpoint&&{checkpoint,...screening})};
      writing??=flush();
    },
    async finish(){await writing;return upgrade}
  };
}
async function compare(job,play,playVariants,progress){
  const {variants,screenPairs,screenSeed,base,level,build,race,seed,pairs}=job;
  if(!Array.isArray(variants)||!variants.length||variants.length>4||
      !Number.isInteger(screenPairs)||(job.direct?screenPairs!==0:screenPairs<1||screenPairs>2000))throw Error('驗證工作格式錯誤');
  const common={base,level,build,race,...(job.decisions&&{decisions:job.decisions}),...(job.mix&&{mix:job.mix}),signal:progress.signal,focus:job.focus,...(job.lineTest&&{lineTest:job.lineTest}),...(job.cores&&{cores:job.cores})};
  // An audit or the pre-registered second stage has exactly one fixed arm.
  // Store only anonymous paired win bits, never traces or card identities.
  // A simulator interruption gets one isolated retry of the missing indices.
  async function formal(index,options={},screening){
    const candidate=variants[index].candidate;
    if(!(job.lineTest?.persona||job.lineTest?.roster))
      return play({...common,pairs,seed,candidate,...options},done=>progress.mark('trial',done,index));
    const saved=job.checkpoint;
    const bits=(saved?.variant===index&&saved.seed===seed&&saved.simulator===SIMULATOR&&
      saved.bits?.length===pairs?saved.bits:'-'.repeat(pairs)).split('');
    let count=bits.filter(c=>c!=='-').length;
    const report=()=>progress.mark('trial',count,index,{seed,bits:bits.join('')},screening);
    let result;
    for(let pass=0;pass<2&&!progress.signal.aborted;pass++){
      const start=count;
      let active=true;
      try{
        result=await play({...common,pairs,seed,candidate,resume:bits.join('')},(done,i,code)=>{
          if(active&&Number.isInteger(code)&&code>=0&&code<=3&&bits[i]==='-'){
            bits[i]=String(code);count++;
            if(count%64===0)report();
          }
        });
      }catch{result=undefined}finally{active=false}
      if(result&&!result.errors||count===start||count===pairs)break;
      report();
      if(!pass)console.warn('保留已完成的',count,'組，使用原種子重跑剩餘',pairs-count,'組');
    }
    return result;
  }
  if(job.direct){
    if(variants.length!==1)throw Error('複查方案不符');
    progress.mark('trial',0,0);
    let result;
    try{result=await formal(0)}
    catch{}
    return {screen:[],variant:0,result:validResult(result,pairs)?result:interrupted(pairs)};
  }
  let screen,study;
  try{
    if(!Number.isSafeInteger(seed)||!Number.isSafeInteger(screenSeed)||(seed>>>0)===(screenSeed>>>0)||
      !variants.every(v=>v?.candidate&&typeof v.candidate==='object'))throw Error();
    progress.mark('screen',0);
    screen=job.screening?.screen??await playVariants({...common,pairs:screenPairs,seed:screenSeed,measureChanges:true,measureCoverage:true,...(job.league&&{league:true,reference:job.reference})},variants.map(v=>v.candidate),done=>progress.mark('screen',done));
    if(!validScreen(screen,screenPairs,variants.length,{allowErrors:true,requireCoverage:true}))throw Error();
    if(job.league&&!screen.some(row=>row.errors)){
      if(!validStudy(screen.study,screen,job.reference))throw Error();
      study=screen.study;
    }
  }catch{
    // Never leave an acquired job waiting after a timeout or a worker crash.
    screen=variants.map(()=>({...interrupted(screenPairs),changedDeck:0,changedActions:0,aliasOf:-1,improvedRaces:0,regressedRaces:0,affectedRaces:0}));
  }
  if(progress.signal.aborted)return;
  const plan=screenPlan(job,screen);
  let follow;
  if(plan.extend){
    const more={...common,pairs:screenPairs,seed:screenSeed,offset:screenPairs,measureChanges:true,measureCoverage:true};
    progress.mark('extend',0,plan.index);
    try{
      const rows=job.screening?.follow?[job.screening.follow]:await playVariants(more,[variants[plan.index].candidate],done=>progress.mark('extend',done,plan.index));
      if(validScreen(rows,screenPairs,1,{allowErrors:true,requireCoverage:true}))follow=rows[0];
    }catch{}
    if(progress.signal.aborted)return;
    follow??={...interrupted(screenPairs),changedDeck:0,changedActions:0,aliasOf:-1,improvedRaces:0,regressedRaces:0,affectedRaces:0};
    console.log(level,race,'初選加測',follow.pairs,follow.baseWins,'→',follow.candidateWins,'錯誤',follow.errors);
  }
  const {index:variant,interrupted:failed}=finishScreen(job,screen,follow);
  const receipt={screen,variant,...(screen.replay&&{replay:screen.replay}),...(follow&&{follow}),...(study&&{study})};
  if(variant<0&&!failed&&screen.every(row=>!row.errors))return {...receipt,result:null};
  let result,lineWins,control;
  if(job.focus&&variant>=0){
    // Every other race must behave identically, including card selection.
    const check={...common,control:true,pairs:144,seed:screenSeed,measureChanges:true,measureCoverage:true};
    try{
      const rows=await playVariants(check,[variants[variant].candidate],()=>{});
      if(validScreen(rows,144,1,{requireCoverage:true}))control=rows[0];
    }catch{}
    if(!control||changed(control))return {screen,variant,result:interrupted(pairs),control};
  }
  if(progress.signal.aborted)return;
  if(variant>=0){
    try{
      progress.mark('trial',0,variant);
      result=await formal(variant,{measureLines:!job.lineTest&&!job.focus&&!job.selectionId&&!job.batchId&&level!=='easy'},{screen,follow});
      if(result?.lineWins){
        ({lineWins,...result}=result);
      }
    }catch{ /* Report a failed holdout so the Worker can release the job. */ }
  }
  if(!validResult(result,pairs))result=interrupted(pairs);
  return {...receipt,result,control,...(!result.errors&&lineWins?{lineWins}:{})};
}

// No training samples leave the database. Workers receive only aggregate weights.
export async function train({origin,key,level,selectedOnly=false,continuous=false,batch=1,
  seat,playerStudy=false,reportRun=continuous,runId=crypto.randomUUID(),onFinish=()=>{},videos=false,research=false,league=false,evolve=false,play=arena.simulate,playVariants=arena.simulateVariants,request=fetch}){
  if(level!==undefined&&!['easy','normal','hard'].includes(level))throw Error('驗證難度不符');
  if(selectedOnly&&level)throw Error('指定驗證不能與整輪驗證並用');
  if(continuous&&(level||selectedOnly||!videos||!research||!evolve||!reportRun||
     !Number.isInteger(batch)||batch<1||batch>5))throw Error('連續驗證設定不符');
  if(seat&&!['normal','hard'].includes(seat))throw Error('分工設定不符');
  const run=reportRun&&!selectedOnly&&!level?{id:runId,mode:continuous?'continuous':'regular',batch,...(seat&&{seat})}:null;
  const endpoint=new URL('/api/learning',origin);
  if(endpoint.protocol!=='https:'&&!['127.0.0.1','localhost'].includes(endpoint.hostname))throw Error('請使用 HTTPS');
  if(!key?.trim())throw Error('尚未設定 LEARNING_RUNNER_KEY');
  if(simulatorId()!==SIMULATOR)throw Error('自我對戰檔案與建置時不一致，未領取驗證工作');
  async function call(body,timeout=30000){
    const r=await request(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(timeout),
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({build:BUILD,simulator:SIMULATOR,...body})});
    if(!r.ok){
      if(r.status===400&&body.action==='submit'&&body.isolate){
        const rejected=await r.json().catch(()=>null);
        if(rejected?.isolated===true&&rejected.passed===false)return rejected;
      }
      throw Error('驗證服務回應 '+r.status+' ('+body.action+')');
    }
    const data=await r.json();if(!data.ok)throw Error('驗證服務回應格式錯誤');
    if(data.versionChanged!==undefined&&(data.versionChanged!==true||data.runnerBuild!==BUILD||
        !Number.isSafeInteger(data.workerBuild)||data.workerBuild<=BUILD||data.passed!==false||
        data.blocked!==true||data.deferred!==true||data.job!==null))throw Error('升版通知格式錯誤');
    return data;
  }
  function stopForUpgrade(data){
    console.log('因版本更新暫停驗證，v'+BUILD+' → v'+data.workerBuild+'。已提交的結果保留，未完成項目留待新版驗證。');
    return decisions;
  }
  // Only defer the affected difficulty/race for this invocation. The server
  // retains queued work and decides what to issue next, including retries.
  const decisions=[],deferredKeys=new Set();
  // 初選略過不占正式驗證名額。手動全輪仍按難度各驗證 19 族。
  const maxScreens=continuous?60:level?19:24,maxTrials=continuous?60:level?19:12;
  // 一般排程限時 85 分鐘。只在領新工作前檢查，留時間完成已開始的配對。
  const minutes=continuous?180:60;
  const claimUntil=level?Infinity:Date.now()+minutes*60*1000;
  if(continuous)console.log('連續驗證第 '+batch+' / 5 批，最多 60 項，180 分鐘後停止領取。');
  let reason='empty';
  const finish=async reason=>{
    if(!run)return;
    const result=await call({action:'runnerFinish',run,reason});
    if(result.versionChanged)return stopForUpgrade(result);
    if(typeof result.more!=='boolean')throw Error('驗證結束狀態不符');
    console.log('本批已回報',decisions.length,'項，正式驗證',validated,'項。',
      ({claims:'已達工作項目上限',trials:'已達正式驗證上限',time:'已達領取時限',empty:'沒有可領取工作',
        paused:'管理員暫停',waiting:'等待可領取工作',failure:'執行異常',retry:'中斷項目留待下次驗證'})[result.reason]||'本批結束',
      result.more?'將接續下一批。':'');
    onFinish(result);
  };
  let validated=0,selectionId,isolated=0;
  const visited=[];
  try{
    for(let n=0;n<maxScreens&&validated<maxTrials;n++){
      if(Date.now()>=claimUntil){
        reason='time';
        console.log('本次排程已執行 '+minutes+' 分鐘，剩餘工作留待下次。');
        break;
      }
      const claim=await call(selectedOnly?{action:'selectedTrial',selectionId}:{action:'trial',...(run&&{run}),...(evolve&&!level&&{evolve:true,...(run&&{decisionStudy:true,...(playerStudy&&{playerStudy:true})})}),...(research&&{research:true,slot:n%10,...(league&&{league:true})}),...(videos&&{videos:true}),...(level?{level,exclude:visited}:!continuous&&deferredKeys.size?{defer:[...deferredKeys]}:{})});
      if(claim.versionChanged)return stopForUpgrade(claim);
      const {job,deferred,workerBuild,notice}=claim;
      if(deferred){console.log('房間服務 v'+workerBuild+' 使用不同的對戰程式，待更新排程後再驗證。');return decisions}
      if(!job){if(claim.limit)reason=claim.limit;if(notice)console.log(notice);break}
      if(selectedOnly){
        if(!job.selectionId||(selectionId&&job.selectionId!==selectionId))throw Error('指定工作不符');
        selectionId=job.selectionId;
      }
      if(job.lineTest?.roster)console.log('玩家配牌分組',job.level,job.race,job.lineTest.title);
      if(job.lineTest?.persona)console.log('戰術分組',job.level,job.race,job.lineTest.title);
      if(job.lineTest?.manualId)console.log('流派批次',job.lineTest.position+1,job.level,job.race,job.lineTest.title);
      if(job.batchId)console.log('研究批次',job.level,job.race,job.variants.map(v=>v.key).join('、'));
      if(job.selectionId){
        if(!['normal','hard'].includes(job.level)||!job.videoKey||!['video','repeat'].includes(job.track)||
           job.variants?.length!==1)throw Error('指定驗證格式錯誤');
        console.log('指定驗證',job.level,job.race,job.variants[0].key);
      }
      if(job.build!==BUILD||job.pairs!==TRIAL_PAIRS)throw Error('驗證版本不符');
      if(level&&(job.level!==level||visited.includes(job.race)))throw Error('驗證工作重複或難度不符');
      const cohort=job.level+'|'+job.race;
      if(!continuous&&deferredKeys.has(cohort))throw Error('重複領取本輪已中斷的驗證');
      visited.push(job.race);
      const progress=reporter(job,call);
      const output=await compare(job,play,playVariants,progress);
      const upgrade=await progress.finish();
      if(upgrade)return stopForUpgrade(upgrade);
      const decision=await call({action:'submit',id:job.id,revision:job.revision,...output,...(run&&{isolate:true,run})});
      if(decision.isolated===true&&decision.passed===false){
        isolated++;deferredKeys.add(cohort);
        console.warn('::warning::'+job.level+' '+job.race+' 提交 HTTP 400，服務已隔離，未採用，接續其餘工作');
        continue;
      }
      if(decision.versionChanged)return stopForUpgrade(decision);
      for(const [i,row] of output.screen.entries()){
        const state=row.errors?'中斷':row.aliasOf>=0?'與方案 '+(row.aliasOf+1)+' 相同':!changed(row)?'無變化略過':i===output.variant?'入選':'未入選';
        console.log(job.level,job.race,'初選',job.variants[i].key,'組牌',row.changedDeck,'操作',row.changedActions,
          '改善／退步種族',row.improvedRaces,row.regressedRaces,'配對',row.pairs,'勝場',row.baseWins,'→',row.candidateWins,'錯誤',row.errors,state);
      }
      decisions.push(decision);
      if(output.result===null){
        if(!decision.skipped||decision.passed)throw Error('初選略過狀態不符');
        console.log(job.level,job.race,decision.reason);
        if(selectedOnly)break;
        continue;
      }
      if(decision.blocked){console.log(job.level,job.race,decision.reason);continue}
      if(output.result.errors){
        // Never continue after a failed submission, a mismatched receipt or an
        // unexpected adoption. Only a recorded simulation failure is recoverable.
        if(decision.passed!==false)throw Error('中斷回報狀態不符');
        const screenErrors=output.screen.reduce((n,row)=>n+row.errors,output.follow?.errors||0);
        const stage=screenErrors?'初選中斷，未進入正式驗證':job.focus&&output.variant>=0&&!output.control?'對照中斷':'正式驗證中斷';
        if(!screenErrors)validated++;
        deferredKeys.add(cohort);
        console.warn('::warning::'+job.level+' '+job.race+' '+stage+'，保留原策略'+(continuous?'，依單項重試上限接續':'，本輪不重試'));
        if(selectedOnly)break;
        continue;
      }
      validated++;
      if(job.direct||job.focus)console.log(job.track,job.focus||'',decision.reason);
      console.log(job.level,job.race,output.result,decision.reason);
      if(selectedOnly){
        // The service alone decides whether this exact choice needs a second look.
        if(n||decision.passed||output.result.better-output.result.worse<Math.ceil(.02*job.pairs))break;
      }
    }
  }catch(error){
    if(run)await finish('failure').catch(()=>console.warn('無法回報結束狀態，未簽收工作由下輪接手。'));
    throw error;
  }
  if(decisions.length>=maxScreens)reason='claims';
  else if(validated>=maxTrials)reason='trials';
  await finish(reason);
  if(deferredKeys.size){
    console.warn('本輪中斷',deferredKeys.size,'項',Array.from(deferredKeys).join('、'));
    if(isolated&&!decisions.length||!continuous&&deferredKeys.size===decisions.length+isolated)throw Error('本輪驗證全部中斷，未套用策略');
  }
  if(!decisions.length)console.log('暫停中或目前無新候選策略。');
  return decisions;
}
if(import.meta.main){
  const env=process.env,continuous=env.XTCG_CONTINUOUS==='true';
  await train({playerStudy:true,selectedOnly:env.XTCG_SELECTED_ONLY==='true',videos:true,research:true,league:true,evolve:true,
    origin:env.XTCG_ORIGIN||'https://xtcg.pages.dev',level:env.XTCG_LEVEL||undefined,key:env.LEARNING_RUNNER_KEY,
    continuous,seat:env.XTCG_SEAT||undefined,batch:Number(env.XTCG_BATCH||1),reportRun:true,
    runId:env.GITHUB_RUN_ID?env.GITHUB_RUN_ID+'-'+env.GITHUB_RUN_ATTEMPT:crypto.randomUUID(),
    onFinish:result=>{
      if(continuous&&result.more&&env.GITHUB_OUTPUT)appendFileSync(env.GITHUB_OUTPUT,(env.XTCG_SEAT?'more_'+env.XTCG_SEAT:'more')+'=yes\n');
    }});
}
