// Private, administrator-reviewed observations. Media and filenames never enter storage.
import catalog from './catalog.json' with {type:'json'};
const kinds={play:'優先出牌',keep:'起手保留',protect:'保護後排',spells:'施放魔法',pairs:'同回合連動',chains:'跨回合連動',include:'組牌候選'};
const int=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const hash=h=>typeof h==='string'&&/^[a-f0-9]{64}$/.test(h);
const shape=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
function validFilm(f){
  return shape(f,['hash','first','fps','frames','parts','points'])&&hash(f.hash)&&int(f.first,0,864000000)&&
    [1,2,4].includes(f.fps)&&int(f.frames,1,1000000)&&int(f.parts,1,Math.min(f.frames,4096))&&
    Array.isArray(f.points)&&int(f.points.length,1,12)&&f.points.every((v,i)=>
      shape(v,['frame','motion'])&&int(v.frame,0,f.frames-1)&&(!i||v.frame>f.points[i-1].frame)&&
      (v.motion===null||Number.isFinite(v.motion)&&v.motion>=0&&v.motion<=100));
}
function validAction({race,opponent,kind,cards}){
  if(!catalog.races.includes(race)||!(opponent===null||catalog.races.includes(opponent))||
    typeof kind!=='string'||!Object.hasOwn(kinds,kind)||!Array.isArray(cards)||
    cards.length!==(['pairs','chains'].includes(kind)?2:1))return false;
  return cards.every(name=>{
    if(typeof name!=='string'||name==='小旅人'||!Object.hasOwn(catalog.cards,name))return false;
    const c=catalog.cards[name];
    if(c.extra||c.banned||!c.limit||!(c.race===race||catalog.neutral.includes(c.race)))return false;
    if(kind==='keep')return !!c.free;
    if(kind==='spells')return !c.unit;
    return ['include','chains'].includes(kind)||!!c.unit;
  });
}
export function filmStore(sql,ok,fail){
  sql('CREATE TABLE IF NOT EXISTS film_index(hash TEXT PRIMARY KEY, body TEXT NOT NULL)');
  sql('CREATE TABLE IF NOT EXISTS film_moves(hash TEXT, point INTEGER, lesson TEXT, PRIMARY KEY(hash,point))');
  // Keep potentially many validation receipts outside the single learner JSON row.
  sql('CREATE TABLE IF NOT EXISTS film_results(slot TEXT PRIMARY KEY, outcome TEXT NOT NULL)');
  const results=()=>new Map(sql('SELECT slot,outcome FROM film_results').map(r=>[r.slot,JSON.parse(r.outcome)]));
  function saveResult(s,key,result){
    if(!key.startsWith('batch-')){
      if(result)(s.videoResults??={})[key]=result;
      else if(s.videoResults)delete s.videoResults[key];
    }else if(result)sql('INSERT OR REPLACE INTO film_results VALUES(?,?)',key,JSON.stringify(result));
    else sql('DELETE FROM film_results WHERE slot=?',key);
  }
  const lessons=()=>sql('SELECT lesson FROM film_moves WHERE lesson IS NOT NULL ORDER BY rowid').map(r=>JSON.parse(r.lesson));
  const stamp=()=>sql('SELECT count(*) n FROM film_moves')[0].n;
  function control(path,b,build,getLessons){
    if(b.build!==build)return fail('請重新整理至目前版本',409);
    if(path==='filmList'){
      const films=sql('SELECT body FROM film_index ORDER BY rowid DESC').map(x=>JSON.parse(x.body));
      const index=new Map(films.map(f=>[f.hash,f]));
      for(const row of sql('SELECT hash,point,lesson FROM film_moves')){
        index.get(row.hash).points[row.point].decision=row.lesson?JSON.parse(row.lesson).id:'ignored';
      }
      return ok({films,lessons:getLessons()});
    }
    if(path==='filmImport'){
      if(!shape(b,['action','build','films'])||!Array.isArray(b.films)||!int(b.films.length,1,50)||!b.films.every(validFilm))
        return fail('影片索引格式不正確');
      let added=0;
      for(const f of b.films){
        if(sql('SELECT 1 FROM film_index WHERE hash=?',f.hash).length)continue;
        sql('INSERT INTO film_index VALUES(?,?)',f.hash,JSON.stringify(f));added++;
      }
      return ok({added,duplicates:b.films.length-added});
    }
    const skip=b.kind==='ignore';
    const keys=['action','build','hash','point','kind'];
    if(!shape(b,skip?keys:[...keys,'race','opponent','cards','frame'])||!hash(b.hash)||!int(b.point,0,11)||!skip&&!validAction(b))
      return fail('請核對種族、戰術與卡牌資格');
    const film=JSON.parse(sql('SELECT body FROM film_index WHERE hash=?',b.hash)[0]?.body||'null');
    if(!film?.points[b.point]||!skip&&!int(b.frame,0,film.frames-1))return fail('找不到對應畫面');
    if(sql('SELECT 1 FROM film_moves WHERE hash=? AND point=?',b.hash,b.point).length)return fail('這個片段已處理，請重新整理',409);
    let lesson=null;
    if(!skip){
      const {race,opponent,kind,cards}=b;
      const ms=film.first+b.frame*1000/film.fps;
      const topic=kinds[kind]+' · '+cards.join(' → ');
      lesson={id:'batch-'+b.hash+'-'+b.point,kind:'batch',revision:1,race,opponent,topic,at:ms/1000,
        source:'本機影片 '+b.hash.slice(0,10)+' · '+(ms/1000)+' 秒',
        observed:'管理員核對畫面 · '+topic,
        idea:'對照現行策略，獨立驗證'+kinds[kind]+'與組牌候選。',
        deck:[...new Set(cards)],tactics:kind==='include'?{}:{[kind]:cards.length===2?[cards]:cards}};
    }
    sql('INSERT INTO film_moves VALUES(?,?,?)',b.hash,b.point,lesson?JSON.stringify(lesson):null);
    return ok({confirmed:!!lesson});
  }
  return {control,lessons,stamp,results,saveResult};
}
