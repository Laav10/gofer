import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/db.ts';
import {decisionConstraints,assessOriginalDecision} from '../src/decision.ts';
import {effectiveConstraints} from '../src/temporal.ts';
import {EvidenceSearchSession} from '../src/evidence-search.ts';
import {TavilySearch,type Search} from '../src/providers.ts';
import {Agent} from '../src/agent.ts';
import type {Model} from '../src/providers.ts';
import type {Event} from '../src/types.ts';
import type {Source} from '../src/types.ts';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EnrichmentWorker} from '../src/enrichment.ts';
import {MemoryRetriever,OllamaEmbedder,type Embedder} from '../src/memory.ts';

test('exchange documents resolve short follow-ups and link original answer and evidence',()=>{
  const store=new Store(':memory:');const at='2026-11-17T09:00:00Z';const c=store.createConversation('Postgres choice',at);
  const q1=store.addMessage({conversationId:c.id,role:'user',content:'Compare Neon Launch and Supabase Pro for Postgres hosting.',createdAt:at,timezone:'Asia/Muscat',sources:[]});
  const source:Source={title:'Neon docs',url:'https://neon.com/docs',snippet:'Backup documentation.'};
  store.addMessage({conversationId:c.id,role:'assistant',content:'Neon Launch is our option.',createdAt:'2026-11-17T09:00:01Z',timezone:'Asia/Muscat',sources:[source],replyTo:q1.id});
  const q2=store.addMessage({conversationId:c.id,role:'user',content:'What about backups?',createdAt:'2026-11-17T09:05:00Z',timezone:'Asia/Muscat',sources:[]});
  const a2=store.addMessage({conversationId:c.id,role:'assistant',content:'Neon Launch snapshots are available.',createdAt:'2026-11-17T09:05:01Z',timezone:'Asia/Muscat',sources:[source],replyTo:q2.id});
  const document=store.ensureMemoryDocument(q2)!;assert.equal(document.contextQuestionId,q1.id);assert.equal(document.answerId,a2.id);assert.ok(document.text.includes('Postgres hosting'));assert.ok(document.text.includes('Neon Launch snapshots'));assert.deepEqual(document.evidenceUrls,[source.url]);
  assert.deepEqual(store.ftsRank(['backup'],[q2.id]).map(x=>x.id),[q2.id]);assert.deepEqual(store.ftsRank(['backup'],[q1.id]),[]);
  const again=store.ensureMemoryDocument(q2)!;assert.equal(again.contentHash,document.contentHash);store.close();
});
test('constraint events preserve source, effective time and supersession for existing decisions',()=>{
  const store=new Store(':memory:');const c=store.createConversation('Postgres','2026-11-17T09:00:00Z');
  const q=store.addMessage({conversationId:c.id,role:'user',content:'Recommend Postgres hosting under USD 10 per month with an India region.',createdAt:'2026-11-17T09:00:00Z',timezone:'Asia/Muscat',sources:[]});
  const source:Source={title:'Aster docs',url:'https://aster.com/regions',snippet:'Aster India region is available.'};
  const answer=store.addMessage({conversationId:c.id,role:'assistant',content:'I recommend Aster Pro.',createdAt:'2026-11-17T09:00:01Z',timezone:'Asia/Muscat',sources:[source],replyTo:q.id,decision:{constraints:decisionConstraints(q.content),options:['Aster Pro'],recommended:'Aster Pro',recordedAt:q.createdAt}});
  const correction=store.addMessage({conversationId:c.id,role:'user',content:'Actually increase the monthly budget to USD 30, but keep the India region.',createdAt:'2026-11-20T10:00:00Z',timezone:'Asia/Muscat',sources:[]});
  store.addMessage({conversationId:c.id,role:'assistant',content:'Noted.',createdAt:'2026-11-20T10:00:01Z',timezone:'Asia/Muscat',sources:[],replyTo:correction.id});
  const events=store.constraintTimeline(answer);const budgets=events.filter(event=>event.scope==='budget');assert.equal(budgets.length,2);assert.equal(budgets[0].sourceMessageId,q.id);assert.equal(budgets[1].sourceMessageId,correction.id);assert.equal(budgets[1].supersedesId,budgets[0].id);assert.equal(budgets[1].effectiveAt,correction.createdAt);
  assert.equal(effectiveConstraints(events,'2026-11-18T00:00:00Z').budget?.amount,10);assert.equal(effectiveConstraints(events,'2026-11-21T00:00:00Z').budget?.amount,30);
  assert.equal(assessOriginalDecision(answer).status,'unverified');assert.equal(store.backfillConstraintEvents(),events.length);assert.deepEqual(store.constraintTimeline(answer),events);store.close();
});
test('bounded evidence search deduplicates requests and limits concurrency',async()=>{
  let active=0,maxActive=0,calls=0;const provider:Search={async search(query){calls++;active++;maxActive=Math.max(active,maxActive);await new Promise(resolve=>setTimeout(resolve,10));active--;return {query,sources:[]};}};
  const session=new EvidenceSearchSession(provider,3,2);
  const a=session.search('same',{searchDepth:'advanced'});const duplicate=session.search('same',{searchDepth:'advanced'});
  const b=session.search('other');const c=session.search('third');
  await assert.rejects(session.search('fourth'),/budget exhausted/);await Promise.all([a,duplicate,b,c]);
  assert.equal(calls,3);assert.equal(maxActive,2);assert.equal(session.stats.remaining,0);
});
test('Tavily uses page freshness for prices and publication filtering for releases',async()=>{
  const previous=globalThis.fetch;const bodies:Record<string,unknown>[]=[];
  globalThis.fetch=async(_input,init)=>{bodies.push(JSON.parse(String(init?.body)));return new Response(JSON.stringify({results:[{title:'Official',url:'https://example.com/pricing',content:'Pro USD 20 per month',raw_content:'Pro USD 20 per month'}]}),{status:200});};
  try{
    const search=new TavilySearch('test-key');const price=await search.search('price',{freshness:'current-page',maxAgeHours:168,includeRawContent:true});await search.search('release',{freshness:'published-since',publishedAfter:'2026-11-17'});
    assert.equal(bodies[0].max_age_hours,168);assert.equal(bodies[0].time_range,undefined);assert.ok(price.sources[0].freshnessCheckedAt);
    assert.equal(bodies[1].start_date,'2026-11-17');assert.equal(bodies[1].filter_by_published_date,true);
  }finally{globalThis.fetch=previous;}
});
test('a single missing recommended price gets one targeted search and a supported decision',async()=>{
  const store=new Store(':memory:');const at='2026-11-17T09:00:00Z';const c=store.createConversation('Singapore hosting',at);
  const question='Recommend Postgres hosting under USD 20 per month with a Singapore region. Compare Aster Pro and Beryl Pro.';
  const q=store.addMessage({conversationId:c.id,role:'user',content:question,createdAt:at,timezone:'Asia/Muscat',sources:[]});
  store.addMessage({conversationId:c.id,role:'assistant',content:'I recommend Aster Pro. Beryl Pro was shortlisted.',createdAt:'2026-11-17T09:00:01Z',timezone:'Asia/Muscat',sources:[],replyTo:q.id,decision:{constraints:decisionConstraints(question),options:['Aster Pro','Beryl Pro'],recommended:'Aster Pro',recordedAt:at}});
  const calls:string[]=[];const search:Search={async search(query){calls.push(query);let snippet:string;
    if(query.startsWith('Aster')&&query.includes('official plan price'))snippet='Aster Pro costs USD 12 per month.';
    else if(query.startsWith('Aster')&&query.includes('pricing'))snippet='Aster Pro pricing details.';
    else if(query.startsWith('Aster'))snippet='Aster Singapore region is available.';
    else if(query.includes('pricing'))snippet='Beryl Pro costs USD 15 per month.';
    else snippet='Beryl Singapore region is available.';
    const brand=query.startsWith('Aster')?'aster':'beryl';return {query,sources:[{title:`${brand} official`,url:`https://${brand}.com/${query.includes('region')?'regions':'pricing'}`,snippet}]};}};
  const model:Model={async *stream(){yield 'unused';},async items(){return [];},async current(){return {claim:'',verified:false};},async feature(){return {claim:'',quote:'',releaseDate:'',verified:false};}};
  const events:Event[]=[];await new Agent(store,model,search,{now:()=>new Date('2026-11-24T12:00:00Z')}).run({text:'Does your recommendation still hold?',timezone:'Asia/Muscat',conversationId:c.id},event=>events.push(event));
  const done=events.find((event):event is Extract<Event,{type:'done'}>=>event.type==='done');assert.equal(done?.decisionRecheck?.verdict,'holds');assert.equal(done.decisionRecheck?.evidenceSearch?.calls,5);assert.equal(calls.filter(x=>x.includes('official plan price')).length,1);store.close();
});
test('answer and enrichment job survive restart; worker updates claims without changing answer',async()=>{
  const path=join(mkdtempSync(join(tmpdir(),'gofer-enrich-')),'chat.sqlite');
  let store=new Store(path);let itemCalls=0;
  const model:Model={async *stream(){yield 'Alpha CRM costs USD 12 per month [1].';},async items(){itemCalls++;return [{name:'Alpha CRM',oldClaim:'Alpha CRM costs USD 12 per month [1].'}];},async current(){return {claim:'',verified:false};},async feature(){return {claim:'',quote:'',releaseDate:'',verified:false};}};
  const search:Search={async search(query){return {query,sources:[{title:'Alpha pricing',url:'https://alpha.com/pricing',snippet:'Alpha CRM costs USD 12 per month.'}]};}};
  const agent=new Agent(store,model,search,{now:()=>new Date('2026-11-24T12:00:00Z')});const events:Event[]=[];
  await agent.run({text:'Which CRM should we shortlist?',timezone:'Asia/Muscat'},event=>events.push(event));
  const saved=events.find((event):event is Extract<Event,{type:'done'}>=>event.type==='done')!.message;
  assert.equal(itemCalls,0);assert.equal(store.enrichmentStats().pending,1);store.close();
  store=new Store(path);const restarted=new Agent(store,model,search,{now:()=>new Date('2026-11-24T12:01:00Z')});
  await new EnrichmentWorker(store,id=>restarted.enrich(id)).drain();
  const after=store.message(saved.id)!;assert.equal(itemCalls,1);assert.equal(store.enrichmentStats().pending,0);
  assert.equal(after.content,saved.content);assert.deepEqual(after.sources,saved.sources);assert.equal(after.claims?.length,1);store.close();
});
test('embedding backfill batches eligible documents and skips completed rows on replay',async()=>{
  const store=new Store(':memory:');const c=store.createConversation('Memory','2026-11-17T00:00:00Z');
  for(let i=0;i<3;i++){const q=store.addMessage({conversationId:c.id,role:'user',content:`Compare vendor ${i} for backups`,createdAt:`2026-11-17T0${i}:00:00Z`,timezone:'Asia/Muscat',sources:[]});store.addMessage({conversationId:c.id,role:'assistant',content:`Vendor ${i} supports backups.`,createdAt:`2026-11-17T0${i}:00:01Z`,timezone:'Asia/Muscat',sources:[],replyTo:q.id});}
  let batches=0;const embedder:Embedder={async identity(){return 'test:model@one';},async embed(){throw new Error('Expected batched indexing');},async embedMany(texts){batches++;return texts.map((_,i)=>[1,i+1,0]);}};
  const memory=new MemoryRetriever(store,embedder);await memory.backfill();assert.equal(batches,1);assert.equal(store.embeddingStats('test:model@one').ready,3);
  await memory.backfill();assert.equal(batches,1);store.close();
});
test('Ollama embeds a batch on CPU by default to preserve generator residency',async()=>{
  const previous=globalThis.fetch;let payload:Record<string,unknown>|undefined;
  globalThis.fetch=async(_input,init)=>{payload=JSON.parse(String(init?.body));return new Response(JSON.stringify({embeddings:[[1,0],[0,1]]}),{status:200});};
  try{const vectors=await new OllamaEmbedder('test-model','http://local.invalid',1000).embedMany(['one','two']);assert.equal(vectors.length,2);assert.deepEqual(payload?.options,{num_gpu:0});assert.deepEqual(payload?.input,['one','two']);}finally{globalThis.fetch=previous;}
});
