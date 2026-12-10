import {readFile,writeFile} from 'node:fs/promises';
import {parse} from 'acorn';

// Rules also run synchronously on the server. The browser build retains the
// rule's call stack while a human is looking at a choice dialog.
const source=await readFile(new URL('../src/index.html',import.meta.url),'utf8');
const runtime=await readFile(new URL('./choice-runtime.inc',import.meta.url),'utf8');
const iterators=new Set(['forEach','map','flatMap','filter','some','every','find','findIndex','reduce']);
function compile(script){
  function render(n,inside=false,chain=false){
    const raw=()=>script.slice(n.start,n.end);
    if(/^(ArrowFunctionExpression|Function(Expression|Declaration))$/.test(n.type)){
      if(n.async||n.generator)return raw();
      const body=n.body,head=script.slice(n.start,body.start);
      const content=body.type==='BlockStatement'?render(body,true).slice(1,-1):'return ('+render(body,true)+');';
      const arrow=n.type==='ArrowFunctionExpression';
      const args=!arrow&&n.params.every(p=>p.type==='Identifier')?n.params.map(p=>p.name).join(','):'';
      const delegate='function*('+args+'){'+content+'}';
      const signature=arrow?head.slice(0,head.lastIndexOf('=>')+2):head;
      return signature+'{return battleRun(('+delegate+')'+(arrow?'.call(this)':'.apply(this,arguments)')+');}';
    }
    if(n.type==='CallExpression'&&inside&&!chain&&n.callee.type==='MemberExpression'&&!n.callee.computed&&iterators.has(n.callee.property.name)){
      return '(yield battleIter('+render(n.callee.object,true)+','+JSON.stringify(n.callee.property.name)+
        n.arguments.map(arg=>','+render(arg,true)).join('')+'))';
    }
    const children=Object.values(n).flatMap(value=>Array.isArray(value)?value:[value])
      .filter(child=>child&&typeof child.type==='string').sort((a,b)=>a.start-b.start);
    let pos=n.start,out='';
    for(const child of children){
      if(child.start<pos)continue;
      const spine=n.type==='ChainExpression'||chain&&(child===n.callee||child===n.object);
      out+=script.slice(pos,child.start)+render(child,inside,spine);
      pos=child.end;
    }
    out+=script.slice(pos,n.end);
    return inside&&!chain&&(n.type==='CallExpression'||n.type==='ChainExpression')?'(yield '+out+')':out;
  }
  return render(parse(script,{ecmaVersion:'latest'}));
}
let i=0;
const html=source.replace(/<script>([\s\S]*?)<\/script>/g,(tag,script)=>{
  if(i++>1)return tag;
  return '<script>\n'+(i===1?runtime+'\n':'')+compile(script)+'\n</script>';
});
await writeFile(new URL('../game/index.html',import.meta.url),html);
