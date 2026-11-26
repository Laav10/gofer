import 'dotenv/config';
import express from 'express';
import {randomUUID} from 'node:crypto';
import { resolve } from 'node:path';
import { Agent } from './agent.ts';
import { Store } from './db.ts';
import { systemClock } from './clock.ts';
import { OllamaModel, OpenAIModel, TavilySearch } from './providers.ts';
import type { Event } from './types.ts';
import { parseChatInput } from './validation.ts';
import { MemoryRetriever, OllamaEmbedder } from './memory.ts';
import { EnrichmentWorker } from './enrichment.ts';

const app=express(); app.disable('x-powered-by'); app.use(express.json({limit:'32kb'}));
app.use('/api',(_req,res,next)=>{res.setHeader('Cache-Control','no-store');next();});
const provider=process.env.MODEL_PROVIDER||'ollama';
if(provider!=='ollama'&&provider!=='openai')throw new Error('MODEL_PROVIDER must be ollama or openai');
const store=new Store(); const model=provider==='openai'?new OpenAIModel():new OllamaModel();
store.backfillDecisionSnapshots();
store.backfillConstraintEvents();
let activeChats=0;let worker:EnrichmentWorker;
const memory=process.env.EMBEDDING_ENABLED==='false'?undefined:new MemoryRetriever(store,new OllamaEmbedder(),()=>activeChats===0);memory?.start();
const agent=new Agent(store,model,new TavilySearch(),systemClock,memory,()=>worker?.kick());
worker=new EnrichmentWorker(store,id=>agent.enrich(id),()=>activeChats===0);worker.start();
app.get('/api/health',async(_req,res)=>res.json({ok:true,modelProvider:provider,modelConfigured:model instanceof OpenAIModel?model.configured():await model.available(),modelName:model.name,searchConfigured:!!process.env.TAVILY_API_KEY,memory:memory?.status()||{mode:'lexical',warning:'Embeddings disabled; set EMBEDDING_ENABLED=true to enable semantic memory search.'},enrichment:store.enrichmentStats()}));
app.get('/api/conversations',(_req,res)=>res.json(store.conversations()));
app.get('/api/conversations/:id',(req,res)=>{ const c=store.getConversation(req.params.id); if(!c) return res.status(404).json({error:'Not found'}); res.json({conversation:c,messages:store.messages(c.id)}); });
app.get('/api/exchanges/:id',(req,res)=>{ const question=store.message(req.params.id); if(!question||question.role!=='user')return res.status(404).json({error:'Not found'}); res.json({question,answer:store.answerFor(question.id)}); });
app.post('/api/chat',async(req,res)=>{
  const input=parseChatInput(req.body);
  if(!input)return res.status(400).json({error:'A valid message and IANA timezone are required (max 4,000 characters).'});
  const requestId=randomUUID();const started=performance.now();let completed=false;
  res.setHeader('Content-Type','application/x-ndjson; charset=utf-8'); res.setHeader('Cache-Control','no-store, no-transform'); res.setHeader('X-Accel-Buffering','no');res.setHeader('X-Request-ID',requestId); res.flushHeaders();
  res.on('error',error=>console.error(JSON.stringify({event:'chat-response-error',requestId,error:error.message})));
  res.on('close',()=>{if(!completed)console.warn(JSON.stringify({event:'chat-client-closed',requestId,elapsedMs:Math.round(performance.now()-started)}));});
  const emit=(event:Event)=>{if(!res.destroyed&&!res.writableEnded)res.write(JSON.stringify(event)+'\n');};
  const heartbeat=setInterval(()=>{if(!res.destroyed&&!res.writableEnded)res.write('\n');},5000);heartbeat.unref();
  activeChats++;
  try {await agent.run(input,emit);}
  catch(error) {console.error(JSON.stringify({event:'chat-handler-error',requestId,error:error instanceof Error?error.message:String(error)}));emit({type:'error',message:'The request could not be completed. Please retry.'});}
  finally {activeChats--;clearInterval(heartbeat);completed=true;if(!res.destroyed&&!res.writableEnded)res.end();console.log(JSON.stringify({event:'chat-finished',requestId,elapsedMs:Math.round(performance.now()-started),clientClosed:res.destroyed}));worker.kick();}
});
app.use('/api',(_req,res)=>res.status(404).json({error:'Not found'}));
if(process.env.NODE_ENV==='production'){
  const dist=resolve('dist');
  app.use(express.static(dist));
  app.get('*',(_req,res)=>res.sendFile(resolve(dist,'index.html')));
}
app.use((error:Error,_req:express.Request,res:express.Response,_next:express.NextFunction)=>{
  const status=Number((error as Error&{status?:number}).status)||500;
  res.status(status).json({error:status===400?'Invalid JSON request.':status===413?'Request too large.':'Internal server error.'});
});
const port=Number(process.env.PORT||3001); app.listen(port,'127.0.0.1',()=>console.log(`API listening on http://127.0.0.1:${port}`));
