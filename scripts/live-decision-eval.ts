import 'dotenv/config';
import { mkdirSync, writeFileSync } from 'node:fs';
import { Agent } from '../src/agent.ts';
import { Store } from '../src/db.ts';
import { decisionConstraints } from '../src/decision.ts';
import { OllamaModel, TavilySearch, type Search } from '../src/providers.ts';
import { MemoryRetriever, OllamaEmbedder } from '../src/memory.ts';
import type { ClaimRecord, Event, SearchResult } from '../src/types.ts';

if(!process.env.TAVILY_API_KEY){console.error('SKIPPED: TAVILY_API_KEY is missing.');process.exit(2);}
const stamp=new Date().toISOString().replace(/[:.]/g,'-');const directory='For_Laav/evaluations';mkdirSync(directory,{recursive:true});
const databasePath=`${directory}/live-decision-${stamp}.sqlite`;const reportPath=`${directory}/live-decision-${stamp}.json`;
const store=new Store(databasePath);const model=new OllamaModel();const tavily=new TavilySearch();let searchCalls=0;
const embedder=new OllamaEmbedder();let embeddingCalls=0;const originalEmbed=embedder.embed.bind(embedder);embedder.embed=async text=>{embeddingCalls++;return originalEmbed(text);};
const memory=new MemoryRetriever(store,embedder);
const searches:{query:string;elapsedMs:number;urls:string[];error?:string}[]=[];
const search:Search={async search(query,options):Promise<SearchResult>{const start=performance.now();searchCalls++;try{const result=await tavily.search(query,options);searches.push({query,elapsedMs:Math.round(performance.now()-start),urls:result.sources.map(x=>x.url)});return result;}catch(error){searches.push({query,elapsedMs:Math.round(performance.now()-start),urls:[],error:error instanceof Error?error.message:String(error)});throw error;}}};
const now=new Date();const at='2026-11-17T08:00:00.000Z';const timezone='Asia/Muscat';
const scenarios=[
  {name:'budget-20-india',budget:20,region:'India'},
  {name:'budget-30-india',budget:30,region:'India'},
  {name:'singapore-region-only',region:'Singapore'}
];
const results=[];
for(const scenario of scenarios){
  const question=`[Synthetic original decision] Recommend Postgres hosting ${'budget' in scenario?`under USD ${scenario.budget}/month `:''}with a ${scenario.region} region. Compare Supabase Pro and Neon Launch.`;
  const originalAnswer='I recommend Supabase Pro for this synthetic decision. Neon Launch was also shortlisted. No old price amount was captured.';
  const conversation=store.createConversation(`[Live recheck] ${scenario.name}`,at);
  const user=store.addMessage({conversationId:conversation.id,role:'user',content:question,createdAt:at,timezone,sources:[]});
  const claims:ClaimRecord[]=['Supabase Pro','Neon Launch'].map((name,i)=>({id:`${scenario.name}-${i}`,name,quote:name,recordedAt:at,status:'unpriced'}));
  const original=store.addMessage({conversationId:conversation.id,role:'assistant',content:originalAnswer,createdAt:new Date(Date.parse(at)+1000).toISOString(),timezone,sources:[],claims,decision:{constraints:decisionConstraints(question),options:['Supabase Pro','Neon Launch'],recommended:'Supabase Pro',recordedAt:at},replyTo:user.id});
  await memory.indexMessage(user);
  const start=performance.now();let firstTextMs:number|undefined;let firstSubstantiveMs:number|undefined;let firstProgressMs:number|undefined;let textEvents=0;const progress:{atMs:number;message:string}[]=[];const events:Event[]=[];const before=searchCalls;const beforeEmbeddings=embeddingCalls;
  const agent=new Agent(store,model,search,{now:()=>now},memory);const prompt=scenario.name==='budget-30-india'?`Does the India Postgres recommendation under USD ${scenario.budget} still hold?`:'Does your recommendation still hold?';
  await agent.run({text:prompt,timezone,...(scenario.name==='budget-30-india'?{}:{conversationId:conversation.id})},event=>{
    events.push(event);const elapsed=Math.round(performance.now()-start);
    if(event.type==='progress'){if(firstProgressMs===undefined)firstProgressMs=elapsed;progress.push({atMs:elapsed,message:event.message});}
    if(event.type==='text'){textEvents++;if(firstTextMs===undefined)firstTextMs=elapsed;if(textEvents>=2&&firstSubstantiveMs===undefined&&event.text.trim())firstSubstantiveMs=elapsed;}
  });
  const done=events.find((event):event is Extract<Event,{type:'done'}>=>event.type==='done');const record=done?.decisionRecheck;
  const originalRecovered=done?.original?.question.id===user.id&&record?.original.constraints.budget?.amount===('budget' in scenario?scenario.budget:undefined)&&record?.original.constraints.region?.name===scenario.region;
  const allOptionsAccounted=record?.items.length===2&&['Supabase Pro','Neon Launch'].every(name=>record.items.some(item=>item.name===name));
  const recommended=record?.items.find(item=>item.name==='Supabase Pro');
  const supportedVerdict=record?.verdict==='holds'?recommended?.fit==='fits'&&(!record.effective.budget||recommended.budget?.status==='met'&&!!recommended.budget.source)&&(!record.effective.region||recommended.region?.status==='met'&&!!recommended.region.source):
    record?.verdict==='no-longer-fits'?recommended?.fit==='does-not-fit'&&[recommended.budget,recommended.region].some(check=>check?.status==='not-met'&&!!check.source&&!!check.excerpt):
    record?.verdict==='unverified'&&recommended?.fit==='unverified';
  results.push({name:scenario.name,syntheticOriginal:true,prompt,originalQuestionId:user.id,originalAnswerId:original.id,recheckAnswerId:done?.message.id,originalRecovered:!!originalRecovered,allOptionsAccounted:!!allOptionsAccounted,supportedVerdict:!!supportedVerdict,verifiedCompletion:!!supportedVerdict&&record?.verdict!=='unverified',verdict:record?.verdict,items:record?.items,firstProgressMs,firstTextMs,firstSubstantiveMs,completedMs:done?Math.round(performance.now()-start):undefined,totalMs:Math.round(performance.now()-start),searchCalls:searchCalls-before,embeddingCalls:embeddingCalls-beforeEmbeddings,progress,sources:done?.message.sources,answer:done?.message.content});
  console.log(`${scenario.name}: ${record?.verdict||'failed'}; ${searchCalls-before} Tavily calls; ${Math.round(performance.now()-start)} ms`);
}
store.close();const report={ranAt:now.toISOString(),model:`ollama:${model.name}`,embeddingModel:embedder.model,modelCalls:0,embeddingCalls,searchProvider:'Tavily',searchCalls,searches,databasePath,results};
writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({reportPath,databasePath,model:report.model,modelCalls:0,embeddingCalls,searchCalls,results:results.map(x=>({name:x.name,verdict:x.verdict,originalRecovered:x.originalRecovered,allOptionsAccounted:x.allOptionsAccounted,supportedVerdict:x.supportedVerdict,verifiedCompletion:x.verifiedCompletion,firstProgressMs:x.firstProgressMs,firstTextMs:x.firstTextMs,firstSubstantiveMs:x.firstSubstantiveMs,completedMs:x.completedMs,totalMs:x.totalMs,searchCalls:x.searchCalls,embeddingCalls:x.embeddingCalls,items:x.items?.map(i=>({name:i.name,fit:i.fit,budget:i.budget?.status,region:i.region?.status,priceChange:i.priceChange}))}))},null,2));
if(results.some(x=>!x.originalRecovered||!x.allOptionsAccounted||!x.supportedVerdict))process.exitCode=1;
