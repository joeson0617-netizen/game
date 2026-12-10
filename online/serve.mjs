import {createServer} from 'node:http';
import {mkdir,readFile} from 'node:fs/promises';
import {homedir,networkInterfaces} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {applyRoomRequest} from './worker.mjs';

const data=process.env.XTCG_ROOM_DATA||join(homedir(),'.xtcg','rooms');
await mkdir(data,{recursive:true});
const db=new DatabaseSync(join(data,'rooms.sqlite'));
db.exec('PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS rooms(code TEXT PRIMARY KEY,state TEXT NOT NULL)');
const load=db.prepare('SELECT state FROM rooms WHERE code=?');
const save=db.prepare('INSERT OR REPLACE INTO rooms(code,state) VALUES(?,?)');
const mime={html:'text/html; charset=utf-8',js:'text/javascript',webmanifest:'application/manifest+json',png:'image/png',jpg:'image/jpeg',wav:'audio/wav'};
const port=Number(process.env.XTCG_PORT||8790);
const lan=process.argv.includes('--lan');

const server=createServer(async(req,res)=>{
  const reply=(status,obj)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(obj));};
  try{
    const path=new URL(req.url,'http://localhost').pathname;
    const room=/^\/api\/room\/([A-Z2-9]{8})$/.exec(path);
    if(room){
      if(req.method!=='POST')return reply(405,{error:'房間操作需要 POST'});
      if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return reply(403,{error:'請從遊戲頁面操作'});
      const chunks=[];let length=0;
      for await(const chunk of req){
        length+=chunk.length;if(length>65536)return reply(413,{error:'房間操作資料過大'});
        chunks.push(chunk);
      }
      let payload;
      try{payload=JSON.parse(Buffer.concat(chunks).toString());}catch{return reply(400,{error:'房間操作格式錯誤'});}
      db.exec('BEGIN IMMEDIATE');
      let view;
      try{
        const row=load.get(room[1]);
        const update=applyRoomRequest(row&&JSON.parse(row.state),req.headers.authorization?.replace(/^Bearer /,''),payload);
        if(update.changed)save.run(room[1],JSON.stringify(update.room));
        view=update.view;
        db.exec('COMMIT');
      }catch(error){
        db.exec('ROLLBACK');return reply(400,{error:error.message});
      }
      return reply(200,view);
    }
    const file=path==='/'?'index.html':path.slice(1);
    if(req.method!=='GET'||!/^(?:index\.html|sw\.js|manifest\.webmanifest|icon-(?:180|192|512)\.png|battle-theme\.wav|images\/card_\d+\.jpg)$/.test(file))return reply(404,{error:'找不到頁面'});
    const bytes=await readFile(new URL('../game/'+file,import.meta.url));
    res.writeHead(200,{'content-type':mime[file.split('.').pop()]});res.end(bytes);
  }catch(error){reply(error.code==='ENOENT'?404:500,{error:'無法完成請求'});}
});
server.on('error',error=>{console.error(error.code==='EADDRINUSE'?'此連接埠已被使用。':error.message);process.exitCode=1;});
server.listen(port,lan?'0.0.0.0':'127.0.0.1',()=>{
  console.log('本機遊戲 http://127.0.0.1:'+server.address().port+'/');
  if(lan)for(const group of Object.values(networkInterfaces()))for(const addr of group||[])
    if(addr.family==='IPv4'&&!addr.internal)console.log('區網遊戲 http://'+addr.address+':'+server.address().port+'/');
});
