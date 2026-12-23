// Read the offline tool's ZIP32 bundles in this tab. No filenames, pictures or paths leave it.
const MiB=1048576,decode=new TextDecoder('utf-8',{fatal:true});
const view=a=>new DataView(a.buffer,a.byteOffset,a.byteLength);
const check=(condition,message='分析包損壞或格式不符')=>{if(!condition)throw Error(message)};
const table=Uint32Array.from({length:256},(_,i)=>{for(let j=0;j<8;j++)i=(i>>>1)^(i&1?0xedb88320:0);return i>>>0});
function crc(data){let n=0xffffffff;for(const i of data)n=table[(n^i)&255]^(n>>>8);return (n^0xffffffff)>>>0}
async function digest(bytes){
  const sum=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(sum),v=>v.toString(16).padStart(2,'0')).join('');
}
const uint=(n,max)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
async function read(blob,offset,len){
  check(offset>=0&&offset+len<=blob.size);
  return new Uint8Array(await blob.slice(offset,offset+len).arrayBuffer());
}
async function index(blob){
  check(blob.size>=22&&blob.size<=1024*MiB,'單一 ZIP 過大或不完整');
  const tail=await read(blob,blob.size-22,22),end=view(tail);
  check(end.getUint32(0,true)===0x06054b50,'請選擇工具產生的 ZIP');
  const count=end.getUint16(10,true),size=end.getUint32(12,true),at=end.getUint32(16,true);
  check(count>0&&count<=6000&&size<=2*MiB&&at+size===blob.size-22);
  const buf=await read(blob,at,size),d=view(buf),entries=new Map();
  let offset=0,total=0;
  for(let i=0;i<count;i++){
    const u16=k=>d.getUint16(offset+k,true),u32=k=>d.getUint32(offset+k,true);
    check(u32(0)===0x02014b50&&!(u16(8)&1));
    const method=u16(10),checksum=u32(16),compressed=u32(20),length=u32(24),start=u32(42);
    const name=decode.decode(buf.subarray(offset+46,offset+46+u16(28)));
    check(!entries.has(name)&&!name.includes('..')&&!name.includes('\\')&&!name.startsWith('/'));
    check([0,8].includes(method)&&compressed<=31*MiB&&length<=30*MiB&&(total+=length)<=1024*MiB);
    offset+=46+u16(28)+u16(30)+u16(32);
    entries.set(name,{length,async bytes(){
      const h=view(await read(blob,start,30));
      check(h.getUint32(0,true)===0x04034b50&&h.getUint16(8,true)===method);
      const begin=start+30+h.getUint16(26,true)+h.getUint16(28,true);
      check(begin+compressed<=at);
      let data;
      if(method===0)data=await read(blob,begin,compressed);
      else{
        const reader=blob.slice(begin,begin+compressed).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
        data=new Uint8Array(length);
        let n=0;
        try{for(;;){
          const {done,value}=await reader.read();if(done)break;
          check(n+value.length<=length);data.set(value,n);n+=value.length;
        }}finally{await reader.cancel()}
        check(n===length);
      }
      check(data.length===length&&crc(data)===checksum,'分包校驗失敗，請重新輸出');
      return data;
    }});
  }
  check(offset===size);
  return {entries,total};
}
function readIVF(bytes,m){
  const d=view(bytes),chunks=[];
  check(decode.decode(bytes.subarray(0,4))==='DKIF'&&decode.decode(bytes.subarray(8,12))==='VP80'&&
    d.getUint16(12,true)===m.width&&d.getUint16(14,true)===m.height&&d.getUint32(16,true)===m.sampleFps&&
    d.getUint32(24,true)===m.frames.length,'影片分包的畫面數或尺寸不符');
  let k=32;
  while(k<bytes.length){
    const size=d.getUint32(k,true);check(size>0&&k+12+size<=bytes.length&&chunks.length<m.frames.length);
    chunks.push(bytes.subarray(k+12,k+12+size));k+=12+size;
  }
  check(chunks.length===m.frames.length&&!(chunks[0][0]&1),'分析包缺少影格');
  return chunks;
}
async function part(zip){
  const {entries,total}=zip;
  check(total<30*MiB&&entries.get('manifest.json')?.length<=MiB);
  const m=JSON.parse(decode.decode(await entries.get('manifest.json').bytes()));
  const fps=m.sampleFps;
  check(m.format==='xtcg-action-1'&&typeof m.batch==='string'&&/^\d{10,32}$/.test(m.batch)&&
    uint(m.part,4096)&&m.part&&[1,2,4].includes(fps)&&typeof m.continued==='boolean'&&
    Number.isFinite(m.sourceSeconds)&&m.sourceSeconds>0&&m.sourceSeconds<=864000&&
    Array.isArray(m.sourceSize)&&m.sourceSize.length===2&&m.sourceSize.every(x=>uint(x,32768)&&x)&&
    uint(m.width,1920)&&m.width&&uint(m.height,1920)&&m.height&&Array.isArray(m.frames)&&
    m.frames.length>0&&m.frames.length<=3000&&[null,'play.ivf'].includes(m.clip),'不支援或不完整的影片索引');
  const media=[],paths=new Set(['manifest.json']);
  if(m.clip){
    const clip=await entries.get(m.clip)?.bytes();check(clip,'缺少 play.ivf');
    readIVF(clip,m);media.push(clip);paths.add(m.clip);
  }
  for(const [i,f] of m.frames.entries()){
    check(uint(f.ms,864000000)&&f.ms<=m.sourceSeconds*1000+1&&Math.abs(f.ms-m.frames[0].ms-i*1000/fps)<=1&&
      (f.change===null||Number.isFinite(f.change)&&f.change>=0&&f.change<=100),'時間碼或變化量不正確');
    if(!m.clip){
      check(/^frames\/\d+\.(webp|png)$/.test(f.path)&&entries.has(f.path)&&!paths.has(f.path),'缺少逐張畫面');
      paths.add(f.path);media.push(await entries.get(f.path).bytes());
    }
    if(f.photo){
      check(/^reference\/\d+\.jpg$/.test(f.photo)&&entries.has(f.photo));paths.add(f.photo);
      await entries.get(f.photo).bytes();
    }
  }
  check(paths.size===entries.size,'分析包含有未列出的資料');
  const id=await digest(await new Blob(media).arrayBuffer());
  return {m,id,entries};
}
function points(changes,fps){
  const ranked=[];
  changes.forEach((n,i)=>{if(n>0&&n>=(changes[i-1]||0)&&n>=(changes[i+1]||0))ranked.push(i)});
  ranked.sort((a,b)=>changes[b]-changes[a]||a-b);
  const picks=[];
  for(const i of ranked){
    if(picks.every(j=>Math.abs(i-j)>=fps*3))picks.push(i);
    if(picks.length===12)break;
  }
  if(!picks.length)picks.push(0);
  return picks.sort((a,b)=>a-b).map(frame=>({frame,motion:changes[frame]}));
}
async function merge(parts){
  parts.sort((a,b)=>a.m.part-b.m.part);
  const base=parts[0].m,first=base.frames[0].ms,fps=base.sampleFps,changes=[];
  for(const [i,p] of parts.entries()){
    const m=p.m;
    check(m.part===i+1,'缺少第 '+(i+1)+' 包');
    check(m.continued===(i+1<parts.length),m.continued?'缺少第 '+(i+2)+' 包':'分包結束標記衝突');
    check(m.sourceSeconds===base.sourceSeconds&&fps===m.sampleFps&&base.width===m.width&&base.height===m.height&&
      String(m.sourceSize)===String(base.sourceSize)&&base.firstPlayerHint===m.firstPlayerHint&&
      Math.abs(m.frames[0].ms-first-changes.length*1000/fps)<=1,'分包資料不一致或時間碼不連續');
    p.start=changes.length;
    for(const f of m.frames)changes.push(f.change);
    check(changes.length<=1000000,'片段過長，請分段輸出');
  }
  const hash=await digest(new TextEncoder().encode(JSON.stringify([first,fps,changes.length,...parts.map(p=>p.id)])));
  return {parts,summary:{hash,first,fps,frames:changes.length,parts:parts.length,points:points(changes,fps)}};
}
export async function scan(files,progress,signal){
  const groups=new Map(),errors=[],invalid=new Set(),videos=new Map();
  let repeated=0,count=0;
  async function ingest(z,label){
    const p=await part(z);
    const key=p.m.batch,list=groups.get(key)||[],old=list.find(v=>v.m.part===p.m.part);
    if(old){
      if(old.id===p.id&&JSON.stringify(old.m)===JSON.stringify(p.m))repeated++;
      else{invalid.add(key);errors.push(label+' · 同編號分包衝突')}
    }else{list.push(p);groups.set(key,list)}
    progress(++count,label);
  }
  for(const file of files){
    signal.throwIfAborted();
    try{
      const z=await index(file);
      if(z.entries.has('manifest.json'))await ingest(z,file.name);
      else{
        check([...z.entries.keys()].every(n=>n.endsWith('.zip')),'請選擇分析包或整批下載的外層 ZIP');
        for(const [name,item] of z.entries){
          signal.throwIfAborted();
          try{await ingest(await index(new Blob([await item.bytes()])),name)}
          catch(e){errors.push(name+' · '+e.message)}
        }
      }
    }catch(e){errors.push(file.name+' · '+e.message)}
  }
  for(const [key,list] of groups){
    signal.throwIfAborted();if(invalid.has(key))continue;
    try{
      const v=await merge(list);
      if(videos.has(v.summary.hash))repeated++;else videos.set(v.summary.hash,v);
    }catch(e){errors.push('影片 '+key+' · '+e.message)}
  }
  return {videos,errors,repeated};
}
export async function picture(video,frame){
  const p=video.parts.findLast(x=>x.start<=frame),i=frame-p.start,m=p.m;
  const f=m.frames[i];
  if(!m.clip||f.photo){
    const bytes=await p.entries.get(f.photo||f.path).bytes();
    return createImageBitmap(new Blob([bytes]));
  }
  check(typeof VideoDecoder!=='undefined','此瀏覽器無法解碼，請使用新版 Edge 或 Chrome');
  const chunks=readIVF(await p.entries.get(m.clip).bytes(),m);
  let first=i,result,err;
  while(first>0&&(chunks[first][0]&1))first--;
  const decoder=new VideoDecoder({output:v=>{if(v.timestamp===i)result=v;else v.close()},error:e=>err=e});
  try{
    decoder.configure({codec:'vp8',codedWidth:m.width,codedHeight:m.height});
    for(let k=first;k<=i;k++)decoder.decode(new EncodedVideoChunk({data:chunks[k],timestamp:k,type:chunks[k][0]&1?'delta':'key'}));
    await decoder.flush();check(result&&!err,'無法解碼該畫面');
    return result;
  }catch(e){result?.close();throw e}
  finally{if(decoder.state!=='closed')decoder.close()}
}
