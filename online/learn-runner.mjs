import {BUILD} from './learning-version.mjs';
import {simulate} from './selfplay.mjs';
import {TRIAL_PAIRS} from './strategy.mjs';
// No training samples leave the database. Workers receive only aggregate weights.
export async function train({origin,key,play=simulate,request=fetch}){
  const endpoint=new URL('/api/learning',origin);
  if(endpoint.protocol!=='https:'&&!['127.0.0.1','localhost'].includes(endpoint.hostname))throw Error('請使用 HTTPS');
  if(!key?.trim())throw Error('尚未設定 LEARNING_RUNNER_KEY');
  async function call(body){
    const r=await request(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({build:BUILD,...body})});
    if(!r.ok)throw Error('驗證服務回應 '+r.status);
    const data=await r.json();if(!data.ok)throw Error('驗證服務回應格式錯誤');
    return data;
  }
  const decisions=[];
  for(let n=0;n<3;n++){
    const {job}=await call({action:'trial'});
    if(!job)break;
    if(job.build!==BUILD||job.pairs!==TRIAL_PAIRS)throw Error('驗證版本不符');
    const result=await play(job);
    const decision=await call({action:'submit',id:job.id,revision:job.revision,result});
    console.log(job.level,job.race,result,decision.reason);
    decisions.push(decision);
    if(result.errors)throw Error('自我對戰中斷，未套用該策略');
  }
  if(!decisions.length)console.log('暫停中或目前無新候選策略。');
  return decisions;
}
if(import.meta.main)await train({origin:process.env.XTCG_ORIGIN||'https://xtcg.pages.dev',key:process.env.LEARNING_RUNNER_KEY});
