import type {Search,SearchOptions} from './providers.ts';
import type {SearchResult} from './types.ts';

type Job={key:string;query:string;options:SearchOptions;resolve:(result:SearchResult)=>void;reject:(error:unknown)=>void};
export class EvidenceSearchSession {
  private active=0;private calls=0;private queue:Job[]=[];private cached=new Map<string,Promise<SearchResult>>();
  constructor(private provider:Search,private maxCalls:number,private concurrency=3) {}
  get stats(){return {calls:this.calls,queued:this.queue.length,remaining:Math.max(0,this.maxCalls-this.calls)};}
  search(query:string,options:SearchOptions={}):Promise<SearchResult> {
    const key=JSON.stringify([query.trim().toLowerCase(),options]);const prior=this.cached.get(key);if(prior)return prior;
    if(this.calls+this.queue.length>=this.maxCalls)return Promise.reject(new Error('Evidence search budget exhausted.'));
    const task=new Promise<SearchResult>((resolve,reject)=>{this.queue.push({key,query,options,resolve,reject});this.pump();});this.cached.set(key,task);return task;
  }
  private pump(){while(this.active<this.concurrency&&this.queue.length){
    const job=this.queue.shift()!;this.active++;this.calls++;
    void this.provider.search(job.query,job.options).then(job.resolve,job.reject).finally(()=>{this.active--;this.pump();});
  }}
}
