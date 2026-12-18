import {createHash} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
// The browser and self-play harness load the same rule/AI scripts. Exclude
// only version metadata, release prose and non-executable page markup.
export function simulatorId(root=new URL('../',import.meta.url)){
  const read=name=>readFileSync(new URL(name,root),'utf8').replaceAll('\r\n','\n');
  const html=read(existsSync(new URL('index.html',root))?'index.html':'game/index.html');
  const scripts=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].slice(2)
    .map(([,script])=>script.replace(/\/\* LEARNING_BUILD \*\/\d+/,'/* LEARNING_BUILD */0')
      .replace(/const releases\s*=\s*\[\n[\s\S]*?\n  \];/,'const releases=[];'));
  if(!scripts.length)throw Error('找不到自我對戰所需的遊戲程式');
  const inputs=['rules.generated.mjs','rules-host.mjs','selfplay.mjs','strategy.mjs','screen.mjs','learn-runner.mjs','catalog.json'];
  return createHash('sha256').update(JSON.stringify([...inputs.map(file=>read('online/'+file)),...scripts])).digest('hex');
}
