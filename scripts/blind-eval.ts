import { Agent } from '../src/agent.ts';
import { Store } from '../src/db.ts';
import { OllamaModel, type Model, type Search } from '../src/providers.ts';
import type { CurrentClaim, Event, FeatureClaim, PlanItem, SearchResult } from '../src/types.ts';
import { heldOut } from '../eval/held-out.ts';

const useLocal=process.env.EVAL_MODEL==='ollama';
const selected=heldOut.filter(test=>(!useLocal||test.local)&&(!process.env.EVAL_CASE||test.name===process.env.EVAL_CASE));
if(!selected.length){console.error('No matching evaluation case.');process.exit(2);}
const results:{name:string;passed:boolean;failures:string[];firstTextMs?:number;totalMs:number;answer?:string}[]=[];
for(const test of selected){
  const store=new Store(':memory:');let searches=0;
  const scripted:Model={
    async *stream(){yield test.draft||'A generic unsourced draft.';},
    async items(){return test.items||[];},
    async current():Promise<CurrentClaim>{return {claim:'',verified:false};},
    async feature():Promise<FeatureClaim>{return test.featureResult||{claim:'',quote:'',releaseDate:'',verified:false};}
  };
  const model:Model=useLocal?new OllamaModel():scripted;
  const search:Search={async search(query):Promise<SearchResult>{searches++;if(test.searchFails)throw new Error('Search unavailable');return {query,sources:test.sources||[]};}};
  for(const old of test.history||[]){
    const conversation=store.createConversation(old.question,old.at);
    const question=store.addMessage({conversationId:conversation.id,role:'user',content:old.question,createdAt:old.at,timezone:test.timezone||'Asia/Muscat',sources:[]});
    store.addMessage({conversationId:conversation.id,role:'assistant',content:old.answer,createdAt:old.at,timezone:test.timezone||'Asia/Muscat',sources:old.sources||[],replyTo:question.id});
  }
  const events:Event[]=[];const started=performance.now();let firstTextMs:number|undefined;
  const agent=new Agent(store,model,search,{now:()=>new Date(test.now||'2026-11-23T12:00:00.000Z')});
  await agent.run({text:test.prompt,timezone:test.timezone||'Asia/Muscat'},event=>{events.push(event);if(event.type==='text'&&firstTextMs===undefined)firstTextMs=Math.round(performance.now()-started);});
  const done=events.find((event):event is Extract<Event,{type:'done'}>=>event.type==='done');
  const answer=done?.message.content||'';const expected=test.expect;const failures:string[]=[];
  if(!done)failures.push('no completed event');
  if(expected.search!==undefined&&(searches>0)!==expected.search)failures.push(`search=${searches>0}, expected ${expected.search}`);
  if(expected.status&&done?.message.status!==expected.status)failures.push(`status=${done?.message.status}, expected ${expected.status}`);
  for(const text of expected.contains||[])if(!answer.toLowerCase().includes(text.toLowerCase()))failures.push(`missing ${JSON.stringify(text)}`);
  for(const text of expected.excludes||[])if(answer.toLowerCase().includes(text.toLowerCase()))failures.push(`included ${JSON.stringify(text)}`);
  if(expected.original&&done?.original?.question.content!==expected.original)failures.push('wrong original exchange');
  if(expected.citation&&!/\[\d+\]/.test(answer))failures.push('missing citation');
  if(expected.claims!==undefined&&done?.message.claims?.length!==expected.claims)failures.push(`claims=${done?.message.claims?.length}, expected ${expected.claims}`);
  for(const host of expected.sourceHosts||[])if(!done?.message.sources.some(source=>new URL(source.url).hostname===host))failures.push(`missing source ${host}`);
  for(const [name,status] of Object.entries(expected.recheck||{}))if(done?.recheck?.find(item=>item.name===name)?.status!==status)failures.push(`${name} did not recheck as ${status}`);
  for(const [name,status] of Object.entries(expected.features||{}))if(done?.recheck?.find(item=>item.name===name)?.feature?.status!==status)failures.push(`${name} feature was not ${status}`);
  results.push({name:test.name,passed:failures.length===0,failures,firstTextMs,totalMs:Math.round(performance.now()-started),...(failures.length||useLocal?{answer:answer.slice(0,450)}:{})});store.close();
}
console.log(JSON.stringify({passed:results.filter(result=>result.passed).length,total:results.length,results},null,2));
if(results.some(result=>!result.passed))process.exitCode=1;
