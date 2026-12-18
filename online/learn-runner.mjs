import {BUILD,SIMULATOR} from './learning-version.mjs';
import {simulatorId} from './simulator-id.mjs';
import * as arena from './selfplay.mjs';
import {TRIAL_PAIRS} from './strategy.mjs';
import {chooseVariant,validResult,validScreen} from './screen.mjs';

const interrupted=errors=>({pairs:0,better:0,worse:0,same:0,baseWins:0,candidateWins:0,errors});
async function compare(job,play,playVariants){
  // The single-proposal v113 protocol carries no screening fields.
  if(!Object.hasOwn(job,'variants'))return {result:await play(job)};
  const {variants,screenPairs,screenSeed,base,level,build,race,seed,pairs}=job;
  if(!Array.isArray(variants)||!variants.length||variants.length>4||
      !Number.isInteger(screenPairs)||screenPairs<1||screenPairs>2000)throw Error('驗證工作格式錯誤');
  const common={base,level,build,race};
  let screen;
  try{
    if(!Number.isSafeInteger(seed)||!Number.isSafeInteger(screenSeed)||(seed>>>0)===(screenSeed>>>0)||
      !variants.every(v=>v?.candidate&&typeof v.candidate==='object'))throw Error();
    screen=await playVariants({...common,pairs:screenPairs,seed:screenSeed},variants.map(v=>v.candidate));
    if(!validScreen(screen,screenPairs,variants.length,{allowErrors:true}))throw Error();
  }catch{
    // Never leave an acquired job waiting after a timeout or a worker crash.
    screen=variants.map(()=>interrupted(screenPairs));
  }
  const variant=chooseVariant(screen,screenPairs);
  let result;
  if(variant>=0){
    try{
      result=await play({...common,pairs,seed,candidate:variants[variant].candidate});
    }catch{ /* Report a failed holdout so the Worker can release the job. */ }
  }
  if(!validResult(result,pairs))result=interrupted(pairs);
  return {screen,variant,result};
}

// No training samples leave the database. Workers receive only aggregate weights.
export async function train({origin,key,play=arena.simulate,playVariants=arena.simulateVariants,request=fetch}){
  const endpoint=new URL('/api/learning',origin);
  if(endpoint.protocol!=='https:'&&!['127.0.0.1','localhost'].includes(endpoint.hostname))throw Error('請使用 HTTPS');
  if(!key?.trim())throw Error('尚未設定 LEARNING_RUNNER_KEY');
  if(simulatorId()!==SIMULATOR)throw Error('自我對戰檔案與建置時不一致，未領取驗證工作');
  async function call(body){
    const r=await request(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({build:BUILD,simulator:SIMULATOR,...body})});
    if(!r.ok)throw Error('驗證服務回應 '+r.status);
    const data=await r.json();if(!data.ok)throw Error('驗證服務回應格式錯誤');
    return data;
  }
  const decisions=[];
  for(let n=0;n<3;n++){
    const {job,deferred,workerBuild}=await call({action:'trial'});
    if(deferred){console.log('房間服務 v'+workerBuild+' 使用不同的對戰程式，待更新排程後再驗證。');return decisions}
    if(!job)break;
    if(job.build!==BUILD||job.pairs!==TRIAL_PAIRS)throw Error('驗證版本不符');
    const output=await compare(job,play,playVariants);
    const decision=await call({action:'submit',id:job.id,revision:job.revision,...output});
    if(output.screen)console.log('初選',output.screen.map(r=>[r.baseWins,r.candidateWins,r.errors]),'入選索引',output.variant);
    console.log(job.level,job.race,output.result,decision.reason);
    decisions.push(decision);
    if(output.result.errors)throw Error('自我對戰中斷，未套用該策略');
  }
  if(!decisions.length)console.log('暫停中或目前無新候選策略。');
  return decisions;
}
if(import.meta.main)await train({origin:process.env.XTCG_ORIGIN||'https://xtcg.pages.dev',key:process.env.LEARNING_RUNNER_KEY});
