import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Store } from '../src/db.ts';
import { historyMatches } from '../src/dates.ts';
import { MemoryRetriever, OllamaEmbedder } from '../src/memory.ts';
import { asksDecisionRecheck, captureDecision } from '../src/decision.ts';

type History={id:string;conversation:string;at:string;question:string;answer:string;timezone?:string;decision?:boolean;options?:string[];originId?:string};
type Case={name:string;query:string;timezone?:string;activeConversation?:string;expect:{kind:'match'|'clarify'|'none';id?:string}};
type Fixture={now:string;history:History[];cases:Case[]};
const set=process.argv.find(x=>x.startsWith('--set='))?.slice(6)||'development';
const strategy=process.argv.find(x=>x.startsWith('--strategy='))?.slice(11)==='rrf'?'rrf':'weighted';
if(!['development','fresh','semantic-fresh','architecture-fresh','architecture-validation'].includes(set))throw new Error('Unknown retrieval fixture');
const raw=readFileSync(`eval/retrieval-${set}.json`,'utf8');const fixture=JSON.parse(raw) as Fixture;
const fixtureSha256=createHash('sha256').update(raw).digest('hex');
const store=new Store(':memory:');const conversations=new Map<string,string>();let next=1;
for(const [i,h] of fixture.history.entries()){
  let conversation=conversations.get(h.conversation);
  if(!conversation){conversation=`20000000-0000-4000-8000-${String(next++).padStart(12,'0')}`;conversations.set(h.conversation,conversation);store.db.prepare('INSERT INTO conversations VALUES(?,?,?)').run(conversation,h.conversation,h.at);}
  const answerId=`10000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`;const timezone=h.timezone||'Asia/Muscat';
  store.db.prepare("INSERT INTO messages(id,conversation_id,role,content,created_at,timezone,sources) VALUES(?,?,?,?,?,?,'[]')").run(h.id,conversation,'user',h.question,h.at,timezone);
  const decision=h.decision?captureDecision(h.question,h.answer,(h.options||['Neon Launch','Supabase Pro']).map((name,j)=>({id:`old-${j}`,name,quote:name,recordedAt:h.at,status:'unpriced' as const})),h.at):undefined;
  store.db.prepare("INSERT INTO messages(id,conversation_id,role,content,created_at,timezone,sources,reply_to,origin_id,decision) VALUES(?,?,?,?,?,?,'[]',?,?,?)").run(answerId,conversation,'assistant',h.answer,new Date(Date.parse(h.at)+1000).toISOString(),timezone,h.id,h.originId||null,JSON.stringify(decision||null));
}
const embedder=new OllamaEmbedder();let embedCalls=0;
const originalBatch=embedder.embedMany.bind(embedder);embedder.embedMany=async texts=>{embedCalls++;return originalBatch(texts);};
const memory=new MemoryRetriever(store,embedder);const indexStart=performance.now();await memory.backfill();const indexMs=Math.round(performance.now()-indexStart);
const rows:Array<{name:string;expected:Case['expect'];lexical:{kind:string;id?:string};lexicalCorrect:boolean;hybrid:{kind:string;id?:string};hybridCorrect:boolean;mode:string;warning?:string;lexicalMs:number;semanticMs:number;top:{id:string;score:number;lexical:number;semantic?:number}[]}>=[];const lexicalTimes:number[]=[];const semanticTimes:number[]=[];
for(const c of fixture.cases){
  const timezone=c.timezone||'Asia/Muscat';const t0=performance.now();const old=historyMatches(store.userMessages(),c.query,fixture.now,timezone,undefined,store.decisionQuestionIds());const t1=performance.now();
  const oldAmbiguous=old.length>1&&old[0].score-old[1].score<0.16&&old[0].message.conversationId!==old[1].message.conversationId;
  let oldId:string|undefined=old[0]?.message.id;
  if(!oldId&&asksDecisionRecheck(c.query)&&c.activeConversation){const activeId=conversations.get(c.activeConversation);const answer=store.decisionAnswers().find(a=>a.conversationId===activeId);oldId=answer?.replyTo;}
  const prior=oldAmbiguous?{kind:'clarify',id:undefined}:{kind:oldId?'match':'none',id:oldId};
  const result=await memory.retrieve(c.query,fixture.now,timezone,undefined,conversations.get(c.activeConversation||''),strategy);const t2=performance.now();
  const current=result.ambiguous?{kind:'clarify',id:undefined}:{kind:result.matches.length?'match':'none',id:result.matches[0]?.message.id};
  const correct=(actual:{kind:string;id?:string})=>actual.kind===c.expect.kind&&(c.expect.kind!=='match'||actual.id===c.expect.id);
  const lexicalMs=Number((t1-t0).toFixed(2));const semanticMs=Number((t2-t1).toFixed(2));lexicalTimes.push(lexicalMs);semanticTimes.push(semanticMs);
  rows.push({name:c.name,expected:c.expect,lexical:prior,lexicalCorrect:correct(prior),hybrid:current,hybridCorrect:correct(current),mode:result.mode,warning:result.warning,lexicalMs,semanticMs,top:result.matches.slice(0,3).map(x=>({id:x.message.id,score:Number(x.score.toFixed(3)),lexical:Number(x.lexical.toFixed(3)),semantic:x.semantic&&Number(x.semantic.toFixed(3))}))});
}
const percentile=(values:number[],p:number)=>{values.sort((a,b)=>a-b);return values[Math.min(values.length-1,Math.ceil(p*values.length)-1)];};
const outcome=(key:'lexical'|'hybrid')=>({falseMatches:rows.filter(x=>x.expected.kind==='none'&&x[key].kind==='match').length,wrongMatches:rows.filter(x=>x.expected.kind==='match'&&x[key].kind==='match'&&x[key].id!==x.expected.id).length,clarificationCorrect:rows.filter(x=>x.expected.kind==='clarify'&&x[key].kind==='clarify').length,clarificationFalse:rows.filter(x=>x.expected.kind!=='clarify'&&x[key].kind==='clarify').length});
const report={set,strategy,fixtureSha256,historyCount:fixture.history.length,caseCount:fixture.cases.length,model:await embedder.identity(),embedCalls,answerGenerationCalls:0,searchCalls:0,indexMs,lexical:{correct:rows.filter(x=>x.lexicalCorrect).length,medianMs:percentile(lexicalTimes,.5),p95Ms:percentile(lexicalTimes,.95),...outcome('lexical')},hybrid:{correct:rows.filter(x=>x.hybridCorrect).length,medianMs:percentile(semanticTimes,.5),p95Ms:percentile(semanticTimes,.95),...outcome('hybrid')},rows};
mkdirSync('For_Laav/evaluations',{recursive:true});const path=`For_Laav/evaluations/semantic-${set}-${strategy}-${new Date().toISOString().replace(/[:.]/g,'-')}.json`;writeFileSync(path,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({path,model:report.model,indexMs,embedCalls,lexical:report.lexical,hybrid:report.hybrid,failures:rows.filter(x=>!x.hybridCorrect).map(x=>({name:x.name,expected:x.expected,actual:x.hybrid,top:x.top}))},null,2));store.close();
if(report.hybrid.correct!==report.caseCount)process.exitCode=1;
