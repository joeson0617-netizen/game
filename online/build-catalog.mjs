import { readFile,writeFile } from 'node:fs/promises';

// Build the server's deck registry from the same cards and restrictions as the offline game.
const html=await readFile(new URL('../src/index.html',import.meta.url),'utf8');
const cards=JSON.parse(html.match(/^var DEFAULT_CARDS=(.*);$/m)[1]);
const races=name=>html.match(new RegExp("var "+name+"='([^']+)'"))[1].split(',');
const neutral=races('NEUTRAL_RACES'),unplayable=races('NON_PLAYABLE');
const entries=cards.map(c=>[c.name,{
  race:c.race,extra:c.is_extra_card,limit:c.is_extra_card?Number(c.deck_limit)||1:
    c.effect?.includes('超載')?3:Number(c.deck_limit)||1,
  banned:c.is_banned||c.deck_zone==='配件區(不入牌組)'||c.race==='官方裁判',
  god:c.is_god_card,cost:Number(c.mana_cost)||0
}]);
await writeFile(new URL('./catalog.json',import.meta.url),JSON.stringify({
  neutral,races:[...new Set(cards.map(c=>c.race))].filter(r=>![...neutral,...unplayable].includes(r)),
  cards:Object.fromEntries(entries)
}));
