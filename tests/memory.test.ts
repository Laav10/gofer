import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/db.ts';
import { MemoryRetriever, type Embedder } from '../src/memory.ts';
import { Agent } from '../src/agent.ts';
import type { Model, Search } from '../src/providers.ts';
import type { Event, Message } from '../src/types.ts';

class StubEmbedder implements Embedder {
  model='fixture:v1';calls=0;fail=false;delay=0;
  async identity(){if(this.fail)throw new Error('Embedding provider offline; using lexical fallback.');return this.model;}
  async embed(text:string){this.calls++;if(this.fail)throw new Error('Embedding provider offline; using lexical fallback.');if(this.delay)await new Promise(resolve=>setTimeout(resolve,this.delay));
    const t=text.toLowerCase();return t.includes('webhook')||t.includes('event queue')?[1,0,0]:t.includes('analytics')||t.includes('visitor tracking')?[0,1,0]:[0,0,1];}
}
function seed(store:Store,question:string,at='2026-11-17T10:00:00Z',conversationId?:string):Message {
  const c=conversationId?store.getConversation(conversationId)!:store.createConversation(question,at);
  const q=store.addMessage({conversationId:c.id,role:'user',content:question,createdAt:at,timezone:'Asia/Muscat',sources:[]});
  store.addMessage({conversationId:c.id,role:'assistant',content:'Saved answer.',createdAt:new Date(Date.parse(at)+1000).toISOString(),timezone:'Asia/Muscat',sources:[],replyTo:q.id});return q;
}
const now='2026-11-24T12:00:00Z';
test('backfill persists vector metadata and resumes failed work after restart',async()=>{
  const path=join(mkdtempSync(join(tmpdir(),'gofer-embedding-')),'chat.sqlite');let store=new Store(path);
  const first=seed(store,'Compare webhook event queues for US West');const second=seed(store,'Choose analytics for visitors');
  const embedding=new StubEmbedder();const retriever=new MemoryRetriever(store,embedding);
  await retriever.backfill();
  const row=store.embedding(first.id)!;assert.equal(row.modelId,'fixture:v1');assert.equal(row.dimensions,3);assert.equal(row.vector?.byteLength,12);assert.match(row.contentHash,/^[a-f0-9]{64}$/);
  store.db.prepare('DELETE FROM message_embeddings WHERE message_id=?').run(second.id);store.close();
  store=new Store(path);const resumed=new MemoryRetriever(store,new StubEmbedder());await resumed.backfill();
  assert.equal(store.embedding(second.id)?.dimensions,3);
  const result=await resumed.retrieve('What did I ask about visitor tracking?',now,'Asia/Muscat');
  assert.equal(result.matches[0]?.message.id,second.id);store.close();
});
test('stale content and model changes never reuse an incompatible vector',async()=>{
  const store=new Store(':memory:');const saved=seed(store,'Compare webhook event queues for US West');const e=new StubEmbedder();const memory=new MemoryRetriever(store,e);await memory.backfill();
  assert.equal((await memory.retrieve('Where did we land on the event queue?',now,'Asia/Muscat')).matches[0]?.message.id,saved.id);
  store.db.prepare('UPDATE messages SET content=? WHERE id=?').run('Choose analytics for visitors',saved.id);
  assert.equal((await memory.retrieve('Where did we land on the event queue?',now,'Asia/Muscat')).matches.length,0);
  await memory.backfill();assert.equal((await memory.retrieve('What did I ask about visitor tracking?',now,'Asia/Muscat')).matches[0]?.message.id,saved.id);
  e.model='fixture:v2';assert.equal((await memory.retrieve('What did I ask about visitor tracking?',now,'Asia/Muscat')).mode,'hybrid');
  assert.equal(store.embedding(saved.id)?.modelId,'fixture:v1');await memory.backfill();assert.equal(store.embedding(saved.id)?.modelId,'fixture:v2');store.close();
});
test('provider outage falls back to lexical retrieval and retries due failed rows',async()=>{
  const store=new Store(':memory:');const saved=seed(store,'Compare webhook event queues for US West');const e=new StubEmbedder();const memory=new MemoryRetriever(store,e);await memory.backfill();e.fail=true;
  const result=await memory.retrieve('What did I ask about webhook queues?',now,'Asia/Muscat');assert.equal(result.mode,'lexical');assert.equal(result.matches[0]?.message.id,saved.id);assert.match(result.warning||'',/offline/);
  e.fail=false;store.db.prepare('DELETE FROM message_embeddings WHERE message_id=?').run(saved.id);
  e.embed=async()=>{throw new Error('transient failure');};await memory.indexMessage(saved);assert.equal(store.embedding(saved.id)?.attempts,1);assert.ok(store.embedding(saved.id)?.retryAt);
  const recovered=new StubEmbedder();const retry=new MemoryRetriever(store,recovered);await retry.backfill();assert.equal(store.embedding(saved.id)?.attempts,1);
  store.db.prepare('UPDATE message_embeddings SET retry_at=? WHERE message_id=?').run('2020-01-01T00:00:00Z',saved.id);await retry.backfill();assert.equal(store.embedding(saved.id)?.attempts,0);store.close();
});
test('concurrent indexing deduplicates work and explicit constraints precede ranking',async()=>{
  const store=new Store(':memory:');const old=seed(store,'Compare webhook event queues for US West','2026-11-17T10:00:00Z');
  const newer=seed(store,'Compare webhook event queues for US West','2026-11-20T10:00:00Z');const e=new StubEmbedder();e.delay=10;const memory=new MemoryRetriever(store,e);
  await Promise.all([memory.indexMessage(old),memory.indexMessage(old),memory.indexMessage(old)]);assert.equal(e.calls,1);
  await memory.backfill();const dated=await memory.retrieve('What did I ask last Tuesday about webhook queues?',now,'Asia/Muscat');assert.equal(dated.matches[0]?.message.id,old.id);
  const none=await memory.retrieve('What did I ask on 3 November about webhook queues?',now,'Asia/Muscat');assert.equal(none.matches.length,0);
  const ambiguous=await memory.retrieve('What did I ask about webhook event queues?',now,'Asia/Muscat');assert.equal(ambiguous.ambiguous,true);
  assert.notEqual(old.id,newer.id);store.close();
});
test('normal chat flow indexes a completed answer and retrieves it',async()=>{
  const store=new Store(':memory:');const e=new StubEmbedder();const memory=new MemoryRetriever(store,e);
  const model:Model={async *stream(){yield 'Use a queue for webhooks.';},async items(){return [];},async current(){return {claim:'',verified:false};},async feature(){return {claim:'',quote:'',releaseDate:'',verified:false};}};
  const search:Search={async search(query){return {query,sources:[]};}};
  const agent=new Agent(store,model,search,{now:()=>new Date(now)},memory);const first:Event[]=[];
  await agent.run({text:'How do webhook event queues work?',timezone:'Asia/Muscat'},event=>first.push(event));
  const original=first.find((event):event is Extract<Event,{type:'started'}>=>event.type==='started')!.message;
  await memory.backfill();const second:Event[]=[];
  await agent.run({text:'What did I ask about event queues?',timezone:'Asia/Muscat'},event=>second.push(event));
  const done=second.find((event):event is Extract<Event,{type:'done'}>=>event.type==='done');assert.equal(done?.original?.question.id,original.id);store.close();
});
