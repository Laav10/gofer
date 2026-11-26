import { createHash } from 'node:crypto';
import { Store } from './db.ts';
import { historyMatches, localDate, memoryTerms, targetDate } from './dates.ts';
import { asksDecisionRecheck } from './decision.ts';
import {scopeHistoryCandidates} from './project.ts';
import type { Message } from './types.ts';

export interface Embedder { identity():Promise<string>; embed(text:string):Promise<number[]>; embedMany?(texts:string[]):Promise<number[][]> }
export class OllamaEmbedder implements Embedder {
  private cached?:{id:string;until:number};
  constructor(public model=process.env.EMBEDDING_MODEL||'nomic-embed-text',private base=process.env.OLLAMA_BASE_URL||'http://127.0.0.1:11434',private timeout=Number(process.env.EMBEDDING_TIMEOUT_MS||3500),private numGpu=Number(process.env.EMBEDDING_NUM_GPU??'0')) {}
  async identity():Promise<string> {
    if(this.cached && this.cached.until>Date.now())return this.cached.id;
    let response:Response;
    try { response=await fetch(`${this.base}/api/tags`,{signal:AbortSignal.timeout(this.timeout)}); }
    catch { throw new Error('Embeddings unavailable: start Ollama. Memory search is using lexical fallback.'); }
    if(!response.ok)throw new Error(`Embeddings unavailable: Ollama returned HTTP ${response.status}. Memory search is using lexical fallback.`);
    const data=await response.json() as {models?:{name:string;digest:string}[]};
    const found=data.models?.find(x=>x.name===this.model||x.name===`${this.model}:latest`);
    if(!found)throw new Error(`Embedding model missing: run ollama pull ${this.model}. Memory search is using lexical fallback.`);
    this.cached={id:`ollama:${found.name}@${found.digest}`,until:Date.now()+60_000};return this.cached.id;
  }
  async embed(text:string):Promise<number[]> {
    return (await this.embedMany([text]))[0];
  }
  async embedMany(texts:string[]):Promise<number[][]> {
    let response:Response;
    try { response=await fetch(`${this.base}/api/embed`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:this.model,input:texts,keep_alive:'15m',options:{num_gpu:this.numGpu}}),signal:AbortSignal.timeout(this.timeout)}); }
    catch { throw new Error('Ollama embedding request failed or timed out. Memory search is using lexical fallback.'); }
    if(!response.ok)throw new Error(`Ollama embedding request failed (HTTP ${response.status}). Memory search is using lexical fallback.`);
    const data=await response.json() as {embeddings?:number[][];error?:string};
    const vectors=data.embeddings;
    if(!Array.isArray(vectors)||vectors.length!==texts.length||vectors.some(vector=>!Array.isArray(vector)||!vector.length||!vector.every(Number.isFinite)))throw new Error('Ollama returned invalid embeddings. Memory search is using lexical fallback.');
    return vectors;
  }
}
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
function normalized(numbers:number[]):Float32Array {
  const norm=Math.hypot(...numbers);if(!Number.isFinite(norm)||norm===0)throw new Error('Embedding has zero or invalid norm.');
  return Float32Array.from(numbers,x=>x/norm);
}
function encode(v:Float32Array):Uint8Array { return new Uint8Array(v.buffer.slice(0)); }
function decode(bytes:Uint8Array,dimensions:number):Float32Array|undefined {
  if(bytes.byteLength!==dimensions*4||dimensions<=0||dimensions>4096)return undefined;
  const copy=new Uint8Array(bytes);return new Float32Array(copy.buffer);
}
function cosine(a:Float32Array,b:Float32Array):number {if(a.length!==b.length)return -1;let sum=0;for(let i=0;i<a.length;i++)sum+=a[i]*b[i];return sum;}
function explicitNames(query:string):string[] {
  const common=new Set(['what','which','where','when','how','does','did','has','have','can','could','recall','remind','tell','please','actually','original','last','on','my','our','your','i','the','this','that','november','december','october','january','february','march','april','may','june','july','august','september','monday','tuesday','wednesday','thursday','friday','saturday','sunday','usd','inr','eur','india','indian','singapore','mumbai','germany','frankfurt','europe','european','london','australia']);
  return [...new Set((query.match(/\b[A-Z][A-Za-z0-9.]*\b/g)||[]).map(x=>x.toLowerCase()==='indian'?'india':x.toLowerCase()==='europe'?'eu':x.toLowerCase()).filter(x=>x.length>2&&!common.has(x)))];
}
function regions(query:string):string[] {return [...new Set((query.match(/\b(?:India|Indian|Singapore|Mumbai|Germany|Frankfurt|Europe|European|London|Australia)\b/gi)||[]).map(x=>x.toLowerCase()==='indian'?'india':x.toLowerCase()==='european'?'europe':x.toLowerCase()))];}
function explicitConversation(query:string):boolean {return /\b(?:in|from) (?:this|our current) (?:chat|conversation)\b/i.test(query);}
function questionIntent(text:string):string {return /^(?:should|recommend|choose|compare|shortlist|which .{0,80}(?:choose|pick))\b/i.test(text)?'decision':/^(?:how|where)\b/i.test(text)?'method':/^(?:is|does|can|are)\b/i.test(text)?'fact':'other';}
export type MemoryMatch={message:Message;score:number;lexical:number;semantic?:number};
export type MemoryResult={matches:MemoryMatch[];warning?:string;mode:'hybrid'|'lexical';ambiguous:boolean};
export class MemoryRetriever {
  private pending=new Map<string,Promise<void>>(); private working?:Promise<void>;private timer?:NodeJS.Timeout;
  private lastWarning?:string;
  constructor(private store:Store,private embedder:Embedder,private canBackfill:()=>boolean=()=>true) {}
  start() { void this.backfill();this.timer=setInterval(()=>{void this.backfill();},30_000);this.timer.unref(); }
  stop() {if(this.timer)clearInterval(this.timer);}
  async idle(){if(this.working)await this.working;await Promise.all([...this.pending.values()]);}
  status(){return {warning:this.lastWarning||this.store.embeddingFailure(this.currentModel||''),model:('model' in this.embedder?String(this.embedder.model):'configured'),indexed:this.store.embeddingStats(this.currentModel||'')};}
  private currentModel?:string;
  private async modelId(){const id=await this.embedder.identity();this.currentModel=id;this.lastWarning=undefined;return id;}
  async indexMessage(message:Message,force=false):Promise<void> {
    const key=message.id;
    if(this.pending.has(key))return this.pending.get(key)!;
    const task=this.indexOne(message,force).finally(()=>this.pending.delete(key));this.pending.set(key,task);return task;
  }
  private async indexOne(message:Message,force:boolean) {
    let id:string;try{id=await this.modelId();}catch(error){this.lastWarning=String(error instanceof Error?error.message:error);return;}
    const document=this.store.ensureMemoryDocument(message);if(!document)return;
    const digest=document.contentHash;const prior=this.store.embedding(message.id);
    if(prior?.contentHash===digest&&prior.modelId===id){
      if(prior.vector)return;
      if(!force&&prior.retryAt&&prior.retryAt>new Date().toISOString())return;
    }
    try {
      const vector=normalized(await this.embedder.embed(document.text));
      this.store.saveEmbedding(message.id,digest,id,encode(vector),vector.length,new Date().toISOString());
    } catch(error) {
      const attempts=(prior?.contentHash===digest&&prior.modelId===id?prior.attempts:0)+1;
      const delay=Math.min(300_000,Math.pow(2,Math.min(attempts,6))*5000);
      this.store.failEmbedding(message.id,digest,id,attempts,new Date(Date.now()+delay).toISOString(),String(error instanceof Error?error.message:error),new Date().toISOString());
      this.lastWarning=String(error instanceof Error?error.message:error);
    }
  }
  async backfill():Promise<void> {
    if(this.working)return this.working;
    this.working=this.doBackfill().finally(()=>{this.working=undefined;});return this.working;
  }
  private async doBackfill() {
    if(!this.canBackfill())return;
    let id:string;try{id=await this.modelId();}catch(error){this.lastWarning=String(error instanceof Error?error.message:error);return;}
    const all=this.store.indexableMessages();
    for(let start=0;start<all.length;start+=6){
      if(!this.canBackfill())break;
      const group=all.slice(start,start+6).filter(message=>!this.pending.has(message.id)).map(message=>({message,document:this.store.ensureMemoryDocument(message)})).filter((item):item is {message:Message;document:NonNullable<typeof item.document>}=>!!item.document).filter(({message,document})=>{const old=this.store.embedding(message.id);return !(old?.modelId===id&&old.contentHash===document.contentHash&&(old.vector||old.retryAt&&old.retryAt>new Date().toISOString()));});
      if(!group.length)continue;
      if(!this.embedder.embedMany){for(const item of group)await this.indexMessage(item.message);continue;}
      const task=(async()=>{try{const vectors=await this.embedder.embedMany!(group.map(x=>x.document.text));
        if(vectors.length!==group.length)throw new Error('Embedding batch returned the wrong number of vectors.');
        group.forEach(({message,document},i)=>{const vector=normalized(vectors[i]);this.store.saveEmbedding(message.id,document.contentHash,id,encode(vector),vector.length,new Date().toISOString());});
      }catch(error){this.lastWarning=String(error instanceof Error?error.message:error);for(const {message,document} of group){const prior=this.store.embedding(message.id);const attempts=(prior?.modelId===id&&prior.contentHash===document.contentHash?prior.attempts:0)+1;const delay=Math.min(300_000,Math.pow(2,Math.min(attempts,6))*5000);this.store.failEmbedding(message.id,document.contentHash,id,attempts,new Date(Date.now()+delay).toISOString(),this.lastWarning!,new Date().toISOString());}}})();
      for(const {message} of group)this.pending.set(message.id,task);
      try{await task;}finally{for(const {message} of group)this.pending.delete(message.id);}
      if(this.lastWarning)break;
    }
  }
  async retrieve(query:string,now:string,timezone:string,excludeId?:string,conversationId?:string,strategy:'weighted'|'rrf'='weighted'):Promise<MemoryResult> {
    const rankingQuery=query.replace(/\bwithout (?:a|the) date\b/gi,'').replace(/\baudit certification\b/gi,'SOC 2 compliance');
    const date=targetDate(query,now,timezone);const users=scopeHistoryCandidates(this.store.userMessages(),query).filter(m=>m.id!==excludeId&&(!date||localDate(m.createdAt,timezone)===date)&&(!conversationId||!explicitConversation(query)||m.conversationId===conversationId));
    const documents=new Map(users.map(m=>[m.id,this.store.ensureMemoryDocument(m)]));
    const content=(m:Message)=>documents.get(m.id)?.text||m.content;
    const names=explicitNames(query);
    const numbers=date?[]:[...new Set(memoryTerms(query).filter(term=>/^\d{2,}$/.test(term)))];
    const constrained=users.filter(m=>names.every(name=>content(m).toLowerCase().includes(name))&&regions(query).every(region=>region==='europe'?/\b(?:eu|europe)\b/i.test(content(m)):content(m).toLowerCase().includes(region))&&numbers.every(number=>new RegExp(`\\b${number}\\b`).test(content(m))));
    const lexical=historyMatches(constrained,rankingQuery,now,timezone,excludeId,this.store.decisionQuestionIds(),content);
    const lexicalMap=new Map(lexical.map(x=>[x.message.id,x.score]));
    const fallback=():MemoryResult=>({matches:lexical.map(x=>({message:x.message,score:x.score,lexical:x.score})),warning:this.lastWarning,mode:'lexical',ambiguous:lexical.length>1&&lexical[0].score-lexical[1].score<0.16&&lexical[0].message.conversationId!==lexical[1].message.conversationId});
    if(!date&&conversationId&&asksDecisionRecheck(query)&&!/(?:\babout\b|\bfor\b|\bon\b)/i.test(query)){
      const local=this.store.decisionAnswers().find(a=>a.conversationId===conversationId&&a.replyTo!==excludeId);
      const original=local?.replyTo?this.store.message(local.replyTo):undefined;
      if(original&&constrained.some(m=>m.id===original.id))return {matches:[{message:original,score:1,lexical:0}],mode:'lexical',ambiguous:false};
    }
    if(!constrained.length)return {matches:[],mode:'lexical',ambiguous:false};
    // Date-only references should preserve their explicit ambiguity instead of inventing topical similarity.
    if(date&&!/\b(about|on|for|regarding)\s+[A-Z][A-Za-z0-9]/.test(query)&&!query.match(/\b(?:pricing|hosting|crm|database|postgres|mysql|backup|audit|release|egress|region)\b/i))return fallback();
    let id:string;let queryVector:Float32Array;
    try {id=await this.modelId();queryVector=normalized(await this.embedder.embed(rankingQuery));}
    catch(error){this.lastWarning=String(error instanceof Error?error.message:error);return fallback();}
    const decisions=this.store.decisionQuestionIds();const intent=/\b(original|recommendation|decision|where did we land|what did we decide|what did we conclude|which did we choose|our choice)\b/i.test(query);
    const ranked:MemoryMatch[]=[];
    for(const message of constrained){
      const row=this.store.embedding(message.id);let similarity:number|undefined;
      if(row?.modelId===id&&row.contentHash===documents.get(message.id)?.contentHash&&row.vector&&row.dimensions){const vector=decode(row.vector,row.dimensions);if(vector)similarity=cosine(queryVector,vector);}
      const lex=lexicalMap.get(message.id)||0;
      if(similarity===undefined){if(lex>0)ranked.push({message,score:lex,lexical:lex});continue;}
      const decisionBoost=intent&&(decisions.has(message.id)||questionIntent(message.content)==='decision')?0.09:0;
      // Exact lexical evidence still dominates; semantics recovers paraphrases with few shared words.
      const score=0.52*Math.min(lex,1)+0.48*similarity+decisionBoost;
      if((lex>0&&score>=0.42)||(similarity>=0.58&&score>=0.27))ranked.push({message,score,lexical:lex,semantic:similarity});
    }
    if(strategy==='rrf'){
      const fts=this.store.ftsRank(memoryTerms(rankingQuery),constrained.map(m=>m.id));
      const ftsRanks=new Map(fts.map((x,i)=>[x.id,i+1]));
      const semanticRanks=new Map([...ranked].filter(x=>x.semantic!==undefined).sort((a,b)=>b.semantic!-a.semantic!).map((x,i)=>[x.message.id,i+1]));
      for(const item of ranked){
        const first=ftsRanks.get(item.message.id),second=semanticRanks.get(item.message.id);
        item.score=(first?1/(60+first):0)+(second?1/(60+second):0)+(intent&&questionIntent(item.message.content)==='decision'?0.0008:0);
      }
    }
    ranked.sort((a,b)=>b.score-a.score||b.message.createdAt.localeCompare(a.message.createdAt));
    const repeatedNamedTopic=names.length===1&&!date&&!numbers.length&&ranked.length>1&&ranked[0].semantic!==undefined&&ranked[1].semantic!==undefined&&ranked[0].semantic>=0.6&&ranked[1].semantic>=0.6&&questionIntent(ranked[0].message.content)==='decision'&&questionIntent(ranked[1].message.content)==='decision';
    const close=ranked.length>1&&ranked[0].score-ranked[1].score<(strategy==='rrf'?0.001:0.07)&&(!ranked[0].semantic||!ranked[1].semantic||Math.abs(ranked[0].semantic-ranked[1].semantic)<0.09);
    const ambiguous=ranked.length>1&&ranked[0].message.conversationId!==ranked[1].message.conversationId&&(close||repeatedNamedTopic);
    return {matches:ranked,mode:'hybrid',ambiguous};
  }
}
