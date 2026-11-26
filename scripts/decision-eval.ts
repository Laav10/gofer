import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Agent } from '../src/agent.ts';
import { Store } from '../src/db.ts';
import { captureDecision } from '../src/decision.ts';
import type { Model, Search } from '../src/providers.ts';
import type { ClaimRecord, Event, Source } from '../src/types.ts';

type Case={name:string;prompt:string;expected:{original?:string;clarify?:boolean;search:boolean;verdict?:string;corrections?:number;asterFit?:string;berylFit?:string}};
const raw=readFileSync('eval/decision-holdout.json','utf8');const fixtureSha256=createHash('sha256').update(raw).digest('hex');const cases=JSON.parse(raw) as Case[];
const firstPath='For_Laav/evaluations/decision-first-run.json';mkdirSync('For_Laav/evaluations',{recursive:true});
if(existsSync(firstPath)&&JSON.parse(readFileSync(firstPath,'utf8')).fixtureSha256!==fixtureSha256)throw new Error('Frozen evaluation fixture changed after first run.');
const model:Model={async *stream(){yield 'I cannot verify the current certification from this evidence.';},async items(){return [];},async current(){return {claim:'',verified:false};},async feature(){return {claim:'',quote:'',releaseDate:'',verified:false};}};
const at='2026-11-17T10:00:00Z';const now='2026-11-23T12:00:00Z';
function add(store:Store,label:string,question:string,answer:string,atTime=at,timezone='Asia/Muscat',conversationId?:string){
  const c=conversationId?store.getConversation(conversationId)!:store.createConversation(question,atTime);
  const q=store.addMessage({conversationId:c.id,role:'user',content:question,createdAt:atTime,timezone,sources:[]});
  const a=store.addMessage({conversationId:c.id,role:'assistant',content:answer,createdAt:atTime,timezone,sources:[],replyTo:q.id});return {label,c,q,a};
}
function addDecision(store:Store){
  const question='Recommend Postgres hosting under USD 10/month with an India region. Compare Aster Pro and Beryl Pro.';
  const answer='I recommend Aster Pro at USD 8 monthly with an India region. Beryl Pro costs USD 9 monthly and has an India region.';
  const c=store.createConversation(question,at);const q=store.addMessage({conversationId:c.id,role:'user',content:question,createdAt:at,timezone:'Asia/Muscat',sources:[]});
  const claims:ClaimRecord[]=['Aster','Beryl'].map((name,i)=>({id:`${name}-old`,name:`${name} Pro`,quote:`${name} Pro costs USD ${i===0?8:9} monthly`,recordedAt:at,status:'source-backed',plan:'Pro',currency:'USD',period:'monthly',amount:i===0?8:9,source:{title:`${name} pricing`,url:`https://${name.toLowerCase()}.com/pricing`,snippet:`${name} Pro costs USD ${i===0?8:9} per month.`}}));
  const a=store.addMessage({conversationId:c.id,role:'assistant',content:answer,createdAt:at,timezone:'Asia/Muscat',sources:claims.map(x=>x.source!),claims,decision:captureDecision(question,answer,claims,at),replyTo:q.id});
  return {label:'decision',c,q,a};
}
const reports=[];
for(const entry of cases){
  const store=new Store(':memory:');let timezone='Asia/Muscat';const seeded:ReturnType<typeof add>[]=[];let conversationId:string|undefined;let searches=0;
  if(entry.name==='paraphrased-memory')seeded.push(add(store,'postgres','Which Postgres hosting option should I use?','Use Aster Pro.'));
  if(entry.name==='ambiguous-date'){
    seeded.push(add(store,'crm-a','Which CRM tools should I shortlist for sales?','Try Alpha CRM.'));
    seeded.push(add(store,'crm-b','Which CRM tools should I shortlist for support?','Try Beta CRM.'));
  }
  if(entry.name==='non-pricing-recheck')seeded.push(add(store,'compliance','Is Acme SOC 2 certified?','I could not verify certification.'));
  if(entry.name==='timezone-boundary'){timezone='America/Los_Angeles';seeded.push(add(store,'timezone','Which database host should I use?','Try Aster.', '2026-11-18T02:30:00Z',timezone));}
  if(['corrected-preference','unavailable-evidence','search-failure'].includes(entry.name)){
    const saved=addDecision(store);seeded.push(saved);conversationId=saved.c.id;
    if(entry.name==='corrected-preference')store.addMessage({conversationId:saved.c.id,role:'user',content:'Actually change my budget to under USD 12/month.',createdAt:'2026-11-20T10:00:00Z',timezone,sources:[]});
  }
  const search:Search={async search(query){searches++;if(entry.name==='search-failure')throw new Error('Fixture search outage');
    if(entry.name==='non-pricing-recheck')return {query,sources:[{title:'Acme trust',url:'https://acme.com/trust',snippet:'Acme completed a SOC 2 audit.'}]};
    const name=query.startsWith('Aster')?'Aster':'Beryl';if(entry.name==='unavailable-evidence'&&name==='Beryl')return {query,sources:[]};
    const region=query.includes('region available');const snippet=region?`${name} India region is available.`:`${name} Pro costs USD ${name==='Aster'?entry.name==='corrected-preference'?11:9:9} per month.`;
    const source:Source={title:`${name} official`,url:`https://${name.toLowerCase()}.com/${region?'regions':'pricing'}`,snippet};return {query,sources:[source]};
  }};
  const events:Event[]=[];const agent=new Agent(store,model,search,{now:()=>new Date(now)});await agent.run({text:entry.prompt,timezone,conversationId},event=>events.push(event));
  const completed=events.find((x):x is Extract<Event,{type:'done'}>=>x.type==='done');const clarified=events.some(x=>x.type==='clarify');const originalId=completed?.original?.question.id;const originalLabel=seeded.find(x=>x.q.id===originalId)?.label;
  const expected=entry.expected;const failures:string[]=[];
  if(!completed)failures.push('no completion');
  if(expected.original&&originalLabel!==expected.original)failures.push(`retrieved ${originalLabel||'none'} instead of ${expected.original}`);
  if(expected.clarify!==undefined&&clarified!==expected.clarify)failures.push(`clarification ${clarified}`);
  if(Boolean(searches)!==expected.search)failures.push(`search ${Boolean(searches)}`);
  if(expected.verdict&&completed?.decisionRecheck?.verdict!==expected.verdict)failures.push(`verdict ${completed?.decisionRecheck?.verdict}`);
  if(expected.corrections!==undefined&&completed?.decisionRecheck?.corrections.length!==expected.corrections)failures.push(`corrections ${completed?.decisionRecheck?.corrections.length}`);
  for(const [name,want] of [['Aster Pro',expected.asterFit],['Beryl Pro',expected.berylFit]] as const)if(want&&completed?.decisionRecheck?.items.find(x=>x.name===name)?.fit!==want)failures.push(`${name} fit ${completed?.decisionRecheck?.items.find(x=>x.name===name)?.fit}`);
  reports.push({name:entry.name,prompt:entry.prompt,expected,passed:failures.length===0,failures,retrievedExchangeId:originalId||null,retrievedLabel:originalLabel||null,candidateExchangeIds:seeded.map(x=>({label:x.label,id:x.q.id})),answer:completed?.message.content||'',searches});
  store.close();
}
const report={fixtureSha256,passed:reports.filter(x=>x.passed).length,total:reports.length,reports};const path=existsSync(firstPath)?'For_Laav/evaluations/decision-replay-latest.json':firstPath;
writeFileSync(path,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({fixtureSha256,passed:report.passed,total:report.total,path,failures:reports.filter(x=>!x.passed).map(x=>({name:x.name,failures:x.failures,retrievedExchangeId:x.retrievedExchangeId}))},null,2));
if(report.passed!==report.total)process.exitCode=1;
