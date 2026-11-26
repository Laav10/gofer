import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/db.ts';
import {Agent} from '../src/agent.ts';
import {captureDecision} from '../src/decision.ts';
import {constraintRecall} from '../src/constraint-recall.ts';
import {planRequest} from '../src/request-plan.ts';
import {officialSubjects} from '../src/evidence.ts';
import {hostingPricingAnswer} from '../src/fast-facts.ts';
import {scopeHistoryCandidates} from '../src/project.ts';
import {TavilySearch,type Model,type Search} from '../src/providers.ts';
import type {Event,Source} from '../src/types.ts';

const timezone='Asia/Muscat',now='2026-11-25T08:00:00Z';
const search:Search={async search(query){return {query,sources:[]};}};
class EchoModel implements Model {
  calls:{role:string;content:string}[][]=[];
  async *stream(messages:{role:'system'|'user'|'assistant';content:string}[]){this.calls.push(messages);await new Promise(resolve=>setTimeout(resolve,15));yield messages.at(-1)!.content.match(/\b(?:ALPHA|BETA|GAMMA|DELTA)\b/)?.[0]||'acknowledged';}
  async items(){return [];}async current(){return {claim:'',verified:false};}async feature(){return {claim:'',quote:'',releaseDate:'',verified:false};}
}
async function turn(agent:Agent,text:string,conversationId?:string){const events:Event[]=[];await agent.run({text,timezone,conversationId},event=>events.push(event));return events.find((event):event is Extract<Event,{type:'done'}>=>event.type==='done')!;}
function message(store:Store,conversationId:string,role:'user'|'assistant',content:string,at:string,replyTo?:string){return store.addMessage({conversationId,role,content,createdAt:at,timezone,sources:[],replyTo});}

test('overlapping turns use their own input and only completed earlier context',async()=>{
  const store=new Store(':memory:');const c=store.createConversation('parallel',now);const model=new EchoModel();const agent=new Agent(store,model,search,{now:()=>new Date(now)});
  const [alpha,beta]=await Promise.all([turn(agent,'Answer with token ALPHA only',c.id),turn(agent,'Answer with token BETA only',c.id)]);
  assert.equal(alpha.message.content,'ALPHA');assert.equal(beta.message.content,'BETA');
  assert.equal(alpha.message.replyTo&&store.message(alpha.message.replyTo)?.content,'Answer with token ALPHA only');
  assert.equal(beta.message.replyTo&&store.message(beta.message.replyTo)?.content,'Answer with token BETA only');
  assert.ok(!model.calls[0].some(entry=>entry.content.includes('BETA')));
  assert.equal(model.calls[1].at(-1)?.content,'Answer with token BETA only');store.close();
});
test('Cedar corrections remain scoped after a Maple decision and across conversations',async()=>{
  const store=new Store(':memory:');const c=store.createConversation('Cedar',now);
  const old='For project QA-Cedar, compare Render and Railway for an always-on paid web service. My total ceiling is $12/month.';
  const q=message(store,c.id,'user',old,'2026-11-24T18:00:00Z');
  const a=store.addAnswer({conversationId:c.id,role:'assistant',content:'Render and Railway were compared.',createdAt:'2026-11-24T18:00:01Z',timezone,sources:[],replyTo:q.id,decision:captureDecision(old,'Render and Railway were compared.',[],'2026-11-24T18:00:00Z')},false);
  const correction=message(store,c.id,'user','Cedar’s ceiling is now $7/month. This is still my total monthly limit.','2026-11-24T18:01:00Z');message(store,c.id,'assistant','Saved.','2026-11-24T18:01:01Z',correction.id);
  const maple='For project QA-Maple, compare Render and Railway. My budget is €45/month. Frankfurt is preferred.';
  const mq=message(store,c.id,'user',maple,'2026-11-24T18:02:00Z');
  store.addAnswer({conversationId:c.id,role:'assistant',content:'Maple decision.',createdAt:'2026-11-24T18:02:01Z',timezone,sources:[],replyTo:mq.id,decision:captureDecision(maple,'Maple decision.',[],'2026-11-24T18:02:00Z')},false);
  const other=store.createConversation('later correction','2026-11-24T18:03:00Z');
  const later=message(store,other.id,'user','Cedar’s monthly cap is now $11 USD. Maple’s €45 limit is unchanged.','2026-11-24T18:03:00Z');message(store,other.id,'assistant','Saved.','2026-11-24T18:03:01Z',later.id);
  assert.deepEqual(store.constraintTimeline(a).filter(event=>event.scope==='budget').map(event=>(event.value as {amount:number}).amount),[12,7,11]);
  assert.equal(constraintRecall(store,'What was Cedar’s limit before I lowered it?',now,timezone)?.kind,'found');
  const cedar=constraintRecall(store,'What are Cedar’s current budget and requirements?',now,timezone);
  assert.equal(cedar?.kind,'found');if(cedar?.kind==='found')assert.match(cedar.content,/USD 11 per month/);
  const both=constraintRecall(store,'List current budgets for Cedar and Maple, and give Cedar’s previous cap.',now,timezone);
  assert.equal(both?.kind,'found');if(both?.kind==='found')assert.match(both.content,/QA-Cedar: current budget USD 11.*original budget USD 12.*QA-Maple: current budget EUR 45/);
  assert.equal(planRequest('Cedar’s ceiling is now $7/month.',now,timezone).intent,'constraint-update');
  store.close();
});
test('Larch codename and format recall uses saved statements across conversations',async()=>{
  const store=new Store(':memory:');const c=store.createConversation('Larch',now);
  const first=message(store,c.id,'user','For notebook project QA-Larch, use the codename silver otter and submit the report in Markdown.','2026-11-24T18:00:00Z');
  message(store,c.id,'assistant','Saved silver otter and Markdown.','2026-11-24T18:00:01Z',first.id);
  const change=message(store,c.id,'user','Change Larch’s codename to copper finch. Keep the report format.','2026-11-24T18:01:00Z');
  message(store,c.id,'assistant','Saved copper finch.','2026-11-24T18:01:01Z',change.id);
  const model=new EchoModel();let calls=0;const noWeb:Search={async search(query){calls++;return {query,sources:[]};}};
  const result=await turn(new Agent(store,model,noWeb,{now:()=>new Date(now)}),'What were Larch’s previous and current codenames, and what report format is still requested?');
  assert.equal(result.original?.question.id,first.id);assert.match(result.message.content,/silver otter.*copper finch.*Markdown/);assert.equal(calls,0);assert.equal(model.calls.length,0);store.close();
});
test('short factual follow-up cites the previous saved answer without unrelated search',async()=>{
  const store=new Store(':memory:');const c=store.createConversation('Python',now);
  const q=message(store,c.id,'user','Is Python 3.9 still receiving security fixes? Give its end-of-life date.','2026-11-24T18:00:00Z');
  const source:Source={title:'Python status',url:'https://devguide.python.org/versions/',snippet:'Python 3.9 reached end of life on 2025-10-31.'};
  store.addAnswer({conversationId:c.id,role:'assistant',content:'Python 3.9 reached end of life on 2025-10-31 [1].',createdAt:'2026-11-24T18:00:01Z',timezone,sources:[source],replyTo:q.id},false);
  const model=new EchoModel();let calls=0;const noWeb:Search={async search(query){calls++;return {query,sources:[]};}};
  const result=await turn(new Agent(store,model,noWeb,{now:()=>new Date(now)}),'When did it stop receiving security fixes? Give just the date and supporting source.',c.id);
  assert.equal(result.original?.question.id,q.id);assert.match(result.message.content,/2025-10-31 \[1\]/);assert.equal(result.message.sources[0].url,source.url);assert.equal(calls,0);assert.equal(model.calls.length,0);store.close();
});
test('product-specific pricing snippets exclude datastore and sandbox tables',async()=>{
  assert.deepEqual(officialSubjects('Compare paid web hosting prices for Render and Railway using official sources. Keep Key Value and sandboxes separate.'),['Render','Railway']);
  const original=globalThis.fetch;
  try{
    globalThis.fetch=(async()=>new Response(JSON.stringify({results:[
      {title:'Render pricing',url:'https://render.com/pricing',content:'Postgres Standard CPU $10/month.',raw_content:'## Compute\n[Services & Workers](#services)\n* Web services\n| Less than 1 CPU | $7/month | 512 MB RAM | 0.5c-512mb |\n[Postgres](#postgresql)\n| Standard CPU | $10/month | datastore |'},
      {title:'Railway pricing',url:'https://railway.com/pricing',content:'Sandbox $0.0001/sec.',raw_content:'### Hobby\n$5 minimum usage\nIncludes $5 of monthly usage credits\n### Pro\n$20 minimum usage\n### Sandboxes\n$0.0001/sec'}]}),{status:200})) as typeof fetch;
    const provider=new TavilySearch('fixture');
    const render=await provider.search('Render web service pricing',{includeRawContent:true});
    assert.match(render.sources[0].snippet,/\$7\/month/);assert.doesNotMatch(render.sources[0].snippet,/datastore|\$10\/month/);
    const railway=await provider.search('Railway app hosting pricing',{includeRawContent:true});
    assert.match(railway.sources[1].snippet,/\$5 minimum usage/);assert.doesNotMatch(railway.sources[1].snippet,/Sandbox|0\.0001/);
  }finally{globalThis.fetch=original;}
});
test('source-checked hosting summary separates base compute, included usage, and extras',()=>{
  const sources:Source[]=[
    {title:'Render pricing',url:'https://render.com/pricing',snippet:'## Compute Web services * SSDs for $0.25/GB per month | Less than 1 CPU | $7/month | 512 MB RAM | 0.5c-512mb |'},
    {title:'Railway plans',url:'https://docs.railway.com/pricing/plans',snippet:'Subscription pricing. The subscription fee goes towards your usage-costs. | **Hobby** | $5 / month | The Hobby plan includes $5 of resource usage per month. If your total resource usage exceeds $5, you will be charged the delta.'}
  ];
  const answer=hostingPricingAnswer('Compare current paid web service app hosting prices for Render and Railway using official sources.',sources)||'';
  assert.match(answer,/0\.5c-512mb.*\$7\/month \[1\]/);
  assert.match(answer,/Hobby at \$5\/month \[2\].*includ\w*.*credit \[2\]/);
  assert.doesNotMatch(answer,/guaranteed total bill[^.]*\$/);
});
test('a base compute charge does not prove fit under a total monthly cap',async()=>{
  const store=new Store(':memory:');const c=store.createConversation('Cedar',now);
  const original='For project QA-Cedar, compare Render and Railway for an always-on paid web service. My total ceiling is $12/month.';
  const q=message(store,c.id,'user',original,'2026-11-24T18:00:00Z');
  store.addAnswer({conversationId:c.id,role:'assistant',content:'Render is my tentative recommendation.',createdAt:'2026-11-24T18:00:01Z',timezone,sources:[],replyTo:q.id,decision:captureDecision(original,'Render is my tentative recommendation.',[],'2026-11-24T18:00:00Z')},false);
  const official:Source={title:'Render pricing',url:'https://render.com/pricing',snippet:'Render Starter costs USD 7 per month. Optional disks and usage charges can increase the bill.'};
  const current:Search={async search(query){return {query,sources:query.includes('Render')?[official]:[]};}};
  const result=await turn(new Agent(store,new EchoModel(),current,{now:()=>new Date(now)}),'Does the earlier hosting recommendation still fit Cedar’s latest requirements? Check current official evidence and account for Render and Railway.');
  assert.equal(result.original?.question.id,q.id);
  assert.notEqual(result.decisionRecheck?.items.find(item=>item.name==='Render')?.fit,'fits');
  assert.notEqual(result.decisionRecheck?.verdict,'holds');
  assert.match(result.message.content,/guaranteed total monthly bill/);
  store.close();
});
test('ordinary named projects scope retrieval, while a CRM topic does not become a project',()=>{
  const store=new Store(':memory:');const c=store.createConversation('projects',now);
  const cedar=message(store,c.id,'user','For project Cedar, compare Render and Railway under USD 12 per month.','2026-11-20T10:00:00Z');
  const maple=message(store,c.id,'user','For project Maple, compare Render and Railway under EUR 45 per month.','2026-11-20T10:01:00Z');
  const crm=message(store,c.id,'user','Which CRM should our team shortlist?','2026-11-20T10:02:00Z');
  const candidates=[cedar,maple,crm];
  assert.deepEqual(scopeHistoryCandidates(candidates,'What were Cedar’s earlier requirements?').map(message=>message.id),[cedar.id]);
  assert.deepEqual(scopeHistoryCandidates(candidates,'What did I ask on November 3 about CRM?').map(message=>message.id),candidates.map(message=>message.id));
  store.close();
});
