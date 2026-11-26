import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/db.ts';
import {Agent} from '../src/agent.ts';
import {planRequest} from '../src/request-plan.ts';
import {captureDecision,verifyRegion} from '../src/decision.ts';
import {auditSearchAnswer} from '../src/citation-audit.ts';
import type {Model,Search} from '../src/providers.ts';
import type {Event,Source} from '../src/types.ts';

const now='2026-11-25T08:00:00Z';const timezone='Asia/Muscat';
const original='For project QA-Aster, compare Supabase and Neon. My budget is $30/month, the database must be hosted in India, and free plans are acceptable. Use official sources and state which options meet both requirements.';
const correction='Correction—QA-Aster’s budget is now $15/month. Keep the India requirement. Free plans are still acceptable.';
const oldAnswer='Final Recommendation:\n- **Neon** is the only option that meets both requirements.';
const source=(url:string,snippet:string):Source=>({title:new URL(url).hostname,url,snippet});
const supabase=source('https://supabase.com/docs/guides/platform/regions','Each Supabase project is deployed to one primary region. Specific regions: South Asia (Mumbai) `ap-south-1`.');
const neon=source('https://neon.com/docs/introduction/regions','You can create a project in any region listed above. | `aws-us-east-1` | `aws-us-west-2` | `aws-eu-central-1` | `aws-ap-southeast-1` (Singapore) | `aws-ap-southeast-2` |');
function model(answer='Saved.'):Model{return {async *stream(){yield answer;},async items(){return [];},async current(){return {claim:'',verified:false};},async feature(){return {claim:'',quote:'',releaseDate:'',verified:false};}};}
async function run(agent:Agent,text:string,conversationId?:string){const events:Event[]=[];await agent.run({text,timezone,conversationId},event=>events.push(event));return events.find((event):event is Extract<Event,{type:'done'}>=>event.type==='done')!;}

test('QA comparison searches, correction stays internal, and personal recall routes to memory',()=>{
  assert.equal(planRequest(original,now,timezone).intent,'web-answer');
  assert.equal(planRequest(correction,now,timezone).intent,'constraint-update');
  assert.equal(planRequest('What was my original limit for QA-Aster before I corrected it?',now,timezone).intent,'history');
  assert.equal(planRequest('What spending limit did I settle on for that India-hosted relational database project?',now,timezone).intent,'history');
  assert.equal(planRequest('Search the Louvre’s official collection: who painted the Mona Lisa? Cite the source.',now,timezone).intent,'web-answer');
});
test('old QA decision backfills and original/current constraints survive a correction',async()=>{
  const store=new Store(':memory:');const c=store.createConversation('QA-Aster','2026-11-24T19:00:00Z');
  const q=store.addMessage({conversationId:c.id,role:'user',content:original,createdAt:'2026-11-24T19:00:00Z',timezone,sources:[]});
  const a=store.addMessage({conversationId:c.id,role:'assistant',content:oldAnswer,createdAt:'2026-11-24T19:00:01Z',timezone,sources:[],replyTo:q.id});
  assert.equal(store.backfillDecisionSnapshots(),1);assert.deepEqual(store.message(a.id)?.decision?.options,['Supabase','Neon']);assert.equal(store.message(a.id)?.decision?.recommended,'Neon');
  let searches=0;const search:Search={async search(query){searches++;return {query,sources:[]};}};
  const agent=new Agent(store,model(),search,{now:()=>new Date(now)});
  const updated=await run(agent,correction,c.id);assert.match(updated.message.content,/USD 15 per month/);assert.equal(searches,0);
  const originalLimit=await run(agent,'What was my original limit for QA-Aster before I corrected it?');assert.equal(originalLimit.original?.question.id,q.id);assert.match(originalLimit.message.content,/original budget USD 30 per month/);assert.match(originalLimit.message.content,/Current budget USD 15 per month/);
  const current=await run(agent,'What is QA-Aster’s current budget and required hosting country?');assert.equal(current.original?.question.id,q.id);assert.match(current.message.content,/Current budget USD 15 per month/);assert.match(current.message.content,/India/);
  const paraphrase=await run(agent,'What spending limit did I settle on for that India-hosted relational database project? Name the project and give its current requirements.');assert.equal(paraphrase.original?.question.id,q.id);assert.match(paraphrase.message.content,/QA-Aster/);assert.match(paraphrase.message.content,/USD 15 per month/);
  assert.equal(searches,0);store.close();
});
test('region evidence requires the right vendor and an explicit complete region list',()=>{
  assert.equal(verifyRegion('Supabase','India',[supabase]).status,'met');
  assert.equal(verifyRegion('Neon','India',[neon]).status,'not-met');
  assert.equal(verifyRegion('Neon','India',[source('https://example.org/blog','Neon India region is available.')]).status,'unverified');
  const question='Compare Supabase and Neon for India hosting using official sources.';
  assert.equal(auditSearchAnswer('Supabase offers Mumbai hosting [1]. Neon does not list an India region [2].',[supabase,neon],now,question).removed,0);
  assert.ok(auditSearchAnswer('Neon offers an India region [1].',[supabase],now,question).removed>0);
  const mixed=auditSearchAnswer('Neon Free is $0/month [1], and it explicitly supports hosting in India through aws-ap-south-1 [2].',[source('https://neon.com/docs/introduction/plans','Neon Free is $0/month.'),neon],now,question);
  assert.doesNotMatch(mixed.answer,/supports hosting in India/);
  assert.doesNotMatch(auditSearchAnswer('This region is explicitly listed as a supported region for Neon [1].',[neon],now,question).answer,/explicitly listed/);
});
test('live-style recheck accounts for both vendors under corrected constraints',async()=>{
  const store=new Store(':memory:');const c=store.createConversation('QA-Aster',now);
  const q=store.addMessage({conversationId:c.id,role:'user',content:original,createdAt:now,timezone,sources:[]});
  store.addAnswer({conversationId:c.id,role:'assistant',content:oldAnswer,createdAt:now,timezone,sources:[],replyTo:q.id,decision:captureDecision(original,oldAnswer,[],now)},false);
  const search:Search={async search(query){return {query,sources:query.includes('Supabase')?query.includes('region')?[supabase]:[source('https://supabase.com/pricing','Pricing plan comparison: Free $0/ month. Pro $25/ month.')]:query.includes('region')?[neon]:[source('https://neon.com/docs/introduction/plans','Neon plans are usage based.')]};}};
  const agent=new Agent(store,model(),search,{now:()=>new Date('2026-11-25T08:01:00Z')});
  await run(agent,correction,c.id);
  const result=await run(agent,'Recheck your QA-Aster recommendation against its latest budget and India hosting requirements. Use current official sources and account for Supabase and Neon.');
  assert.equal(result.original?.question.id,q.id);assert.equal(result.decisionRecheck?.items.length,2);
  assert.deepEqual(result.decisionRecheck?.items.map(item=>[item.name,item.fit]),[['Supabase','fits'],['Neon','does-not-fit']]);
  assert.equal(result.decisionRecheck?.verdict,'no-longer-fits');
  assert.match(result.message.content,/USD 15 per month budget/);store.close();
});
test('official-source request excludes third-party results and answers Louvre from the museum',async()=>{
  const store=new Store(':memory:');let searches=0;
  const search:Search={async search(query){searches++;
    if(query.includes('Louvre')&&query.includes('painter'))return {query,sources:[source('https://www.louvre.fr/en/what-s-on/exhibitions/leonardo-da-vinci','Leonardo da Vinci painted the Mona Lisa.')]};
    return {query,sources:[source('https://monalisa.org/opinion','A disputed commission history.')]};
  }};
  const agent=new Agent(store,model('Leonardo da Vinci painted the Mona Lisa [1].'),search,{now:()=>new Date(now)});
  const result=await run(agent,'Search the Louvre’s official collection: who painted the Mona Lisa? Cite the source.');
  assert.ok(searches>=2);assert.match(result.message.content,/Leonardo da Vinci/);assert.equal(result.message.sources.length,1);assert.match(result.message.sources[0].url,/louvre\.fr/);store.close();
});
test('an empty but valid claim extraction completes enrichment rather than becoming abandoned',async()=>{
  const store=new Store(':memory:');const c=store.createConversation('test',now);const q=store.addMessage({conversationId:c.id,role:'user',content:'Compare Alpha and Beta under USD 10 per month.',createdAt:now,timezone,sources:[]});
  const a=store.addAnswer({conversationId:c.id,role:'assistant',content:'The options could not be verified.',createdAt:now,timezone,sources:[],replyTo:q.id},true);
  const result=await new Agent(store,model(),{async search(query){return {query,sources:[]};}},{now:()=>new Date(now)}).enrich(a.id);
  store.completeEnrichment(a.id,result.claims,result.decision,now);assert.equal(store.enrichmentStats().abandoned,0);assert.equal(store.enrichmentStats().pending,0);store.close();
});
