import 'dotenv/config';
import { existsSync } from 'node:fs';
import { Agent } from '../src/agent.ts';
import { Store } from '../src/db.ts';
import { captureDecision } from '../src/decision.ts';
import { targetDate } from '../src/dates.ts';
import type { Model, Search } from '../src/providers.ts';
import type { ClaimRecord, Event, Source } from '../src/types.ts';

const path=process.env.DEMO_DB_PATH||'data/demo-decision-final.sqlite';
if(existsSync(path)){console.log(`Fixture database already exists: ${path}. Use it with DB_PATH=./${path} npm run dev.`);process.exit(0);}
const timezone='Asia/Muscat';const now=new Date('2026-11-23T12:00:00.000Z');const date=targetDate('last Tuesday',now.toISOString(),timezone)!;
const at=`${date}T08:00:00.000Z`;
const question='Recommend Postgres hosting under USD 10/month with an India region. Compare Aster Pro and Beryl Pro.';
const answer='I recommend Aster Pro: USD 8 monthly, with an India region [1]. Beryl Pro is USD 9 monthly and also offers an India region [2].';
const oldSources:Source[]=[
  {title:'[Fixture] Aster pricing and regions',url:'https://aster.example/pricing',snippet:'Aster Pro costs USD 8 per month. Aster India region is available.'},
  {title:'[Fixture] Beryl pricing and regions',url:'https://beryl.example/pricing',snippet:'Beryl Pro costs USD 9 per month. Beryl India region is available.'}
];
const claims:ClaimRecord[]=['Aster','Beryl'].map((name,i)=>({id:`fixture-${name.toLowerCase()}`,name:`${name} Pro`,quote:i===0?'Aster Pro: USD 8 monthly, with an India region [1]':'Beryl Pro is USD 9 monthly and also offers an India region [2]',recordedAt:at,status:'source-backed',plan:'Pro',currency:'USD',period:'monthly',amount:i===0?8:9,source:oldSources[i],evidenceExcerpt:oldSources[i].snippet}));
let store=new Store(path);const c=store.createConversation('[Fixture] Budget and region decision',at);
const original=store.addMessage({conversationId:c.id,role:'user',content:question,createdAt:at,timezone,sources:[]});
const prior=store.addMessage({conversationId:c.id,role:'assistant',content:answer,createdAt:new Date(Date.parse(at)+1000).toISOString(),timezone,sources:oldSources,claims,decision:captureDecision(question,answer,claims,at),replyTo:original.id});
store.close();
store=new Store(path);if(store.answerFor(original.id)?.id!==prior.id)throw new Error('Restart reload failed');
const model:Model={async *stream(){yield 'Fixture model answer.';},async items(){return [];},async current(){return {claim:'',verified:false};},async feature(){return {claim:'',quote:'',releaseDate:'',verified:false};}};
const search:Search={async search(query){
  const name=query.startsWith('Aster')?'Aster':'Beryl';const region=query.includes('region available');
  const snippet=region?name==='Aster'?'Aster India region is no longer available.':'Beryl India region is available.':`${name} Pro costs USD 9 per month.`;
  return {query,sources:[{title:`[Fixture] ${name} ${region?'regions':'pricing'}`,url:`https://${name.toLowerCase()}.example/${region?'regions':'pricing'}`,snippet}]};
}};
const agent=new Agent(store,model,search,{now:()=>now});
async function turn(text:string){const events:Event[]=[];await agent.run({text,timezone,conversationId:c.id},e=>events.push(e));const done=events.find((e):e is Extract<Event,{type:'done'}>=>e.type==='done');if(!done)throw new Error('Demo turn failed');return done;}
const recalled=await turn('What did I ask last Tuesday about database providers?');
if(recalled.original?.question.id!==original.id)throw new Error('Paraphrased recall retrieved the wrong exchange');
const rechecked=await turn('Does your recommendation still hold?');
if(rechecked.decisionRecheck?.verdict!=='no-longer-fits')throw new Error('Fixture change did not invalidate the original recommendation');
store.close();
console.log(JSON.stringify({database:path,conversationId:c.id,originalExchangeId:original.id,recallExchangeId:recalled.original?.question.id,recheckVerdict:rechecked.decisionRecheck.verdict,alternative:'Beryl Pro',note:'All evidence URLs use reserved .example domains. Excerpts in the app are fixed fixtures; use a separate live Tavily turn for real citations.'},null,2));
