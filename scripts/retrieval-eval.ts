import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Store } from '../src/db.ts';
import { asksDecisionRecheck, captureDecision } from '../src/decision.ts';
import { historyMatches } from '../src/dates.ts';
import type { Message } from '../src/types.ts';

type History={id:string;conversation:string;at:string;question:string;answer:string;timezone?:string;decision?:boolean;options?:string[];originId?:string};
type Case={name:string;query:string;timezone?:string;activeConversation?:string;expect:{kind:'match'|'clarify'|'none';id?:string}};
type Fixture={now:string;history:History[];cases:Case[]};
const set=process.argv.find(x=>x.startsWith('--set='))?.slice(6)||'development';
const phase=process.argv.find(x=>x.startsWith('--phase='))?.slice(8)||'baseline';
if(!['development','fresh'].includes(set)||!['baseline','updated','first-run','replay'].includes(phase))throw new Error('Use --set=development|fresh --phase=baseline|updated|first-run|replay');
const fixturePath=`eval/retrieval-${set}.json`;const raw=readFileSync(fixturePath,'utf8');const fixtureSha256=createHash('sha256').update(raw).digest('hex');const fixture=JSON.parse(raw) as Fixture;
const reportDir='For_Laav/evaluations';mkdirSync(reportDir,{recursive:true});const reportPath=`${reportDir}/retrieval-${set}-${phase}.json`;
const baselinePath=`${reportDir}/retrieval-${set}-${set==='development'?'baseline':'first-run'}.json`;
if(existsSync(baselinePath)&&JSON.parse(readFileSync(baselinePath,'utf8')).fixtureSha256!==fixtureSha256)throw new Error('Frozen retrieval fixture changed after its first run.');
if(existsSync(reportPath)&&phase!=='replay')throw new Error(`Refusing to overwrite ${reportPath}`);
const store=new Store(':memory:');const conversations=new Map<string,string>();let nextConversation=1;
const messageId=(prefix:number,n:number)=>`${prefix}0000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const indexById=new Map(fixture.history.map((h,i)=>[h.id,i+1]));
for(const h of fixture.history){
  let conversationId=conversations.get(h.conversation);
  if(!conversationId){conversationId=messageId(2,nextConversation++);conversations.set(h.conversation,conversationId);store.db.prepare('INSERT INTO conversations(id,title,created_at) VALUES(?,?,?)').run(conversationId,h.conversation,h.at);}
  const n=indexById.get(h.id)!;const answerId=messageId(1,n);const timezone=h.timezone||'Asia/Muscat';
  store.db.prepare("INSERT INTO messages(id,conversation_id,role,content,created_at,timezone,sources) VALUES(?,?,?,?,?,?,'[]')").run(h.id,conversationId,'user',h.question,h.at,timezone);
  const decision=h.decision?captureDecision(h.question,h.answer,(h.options||['Neon Launch','Supabase Pro']).map((name,i)=>({id:`old-${i}`,name,quote:name,recordedAt:h.at,status:'unpriced' as const})),h.at):undefined;
  store.db.prepare("INSERT INTO messages(id,conversation_id,role,content,created_at,timezone,sources,reply_to,origin_id,decision) VALUES(?,?,?,?,?,?,'[]',?,?,?)").run(answerId,conversationId,'assistant',h.answer,new Date(Date.parse(h.at)+1000).toISOString(),timezone,h.id,h.originId||null,JSON.stringify(decision||null));
}
const results=[];const latencies:number[]=[];
for(const c of fixture.cases){
  const timezone=c.timezone||'Asia/Muscat';const start=performance.now();
  const users=store.userMessages();const fetched=performance.now();
  const matches=historyMatches(users,c.query,fixture.now,timezone,undefined,store.decisionQuestionIds());
  let selected:Message|undefined=matches[0]?.message;
  if(!selected&&asksDecisionRecheck(c.query)&&c.activeConversation){const activeId=conversations.get(c.activeConversation);const decision=store.decisionAnswers().find(answer=>answer.conversationId===activeId);if(decision?.replyTo)selected=store.message(decision.replyTo);}
  const clarify=matches.length>1&&matches[0].score-matches[1].score<0.16&&matches[0].message.conversationId!==matches[1].message.conversationId;
  const actual=clarify?{kind:'clarify' as const}:{kind:selected?'match' as const:'none' as const,id:selected?.id};
  const end=performance.now();const expected=c.expect;const passed=actual.kind===expected.kind&&(expected.kind!=='match'||actual.id===expected.id);
  const totalMs=Number((end-start).toFixed(3));latencies.push(totalMs);
  results.push({name:c.name,query:c.query,expected,actual,passed,fetchMs:Number((fetched-start).toFixed(3)),rankMs:Number((end-fetched).toFixed(3)),totalMs,top:matches.slice(0,5).map(x=>({id:x.message.id,score:Number(x.score.toFixed(3)),question:x.message.content}))});
}
store.close();latencies.sort((a,b)=>a-b);const percentile=(p:number)=>latencies[Math.min(latencies.length-1,Math.ceil(p*latencies.length)-1)];
const report={fixtureSha256,set,phase,historyCount:fixture.history.length,modelCalls:0,searchCalls:0,passed:results.filter(x=>x.passed).length,total:results.length,latency:{medianMs:percentile(.5),p95Ms:percentile(.95)},results};
writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({fixtureSha256,set,phase,passed:report.passed,total:report.total,latency:report.latency,reportPath,failures:results.filter(x=>!x.passed).map(x=>({name:x.name,expected:x.expected,actual:x.actual,top:x.top.slice(0,2)}))},null,2));
if(report.passed!==report.total)process.exitCode=1;
