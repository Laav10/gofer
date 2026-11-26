import {Store} from './db.ts';
import type {ClaimRecord,DecisionRecord} from './types.ts';

export class EnrichmentWorker {
  private working?:Promise<void>;private timer?:NodeJS.Timeout;private scheduled?:NodeJS.Timeout;
  constructor(private store:Store,private enrich:(answerId:string)=>Promise<{claims:ClaimRecord[];decision?:DecisionRecord}>,private canRun:()=>boolean=()=>true) {}
  start(){this.kick();this.timer=setInterval(()=>this.kick(),30_000);this.timer.unref();}
  stop(){if(this.timer)clearInterval(this.timer);if(this.scheduled)clearTimeout(this.scheduled);}
  kick(){if(this.working||this.scheduled)return;this.scheduled=setTimeout(()=>{this.scheduled=undefined;void this.process();},1500);this.scheduled.unref();}
  async drain(){await this.process();}
  private async process(){if(this.working)return this.working;
    if(!this.canRun()){this.kick();return;}
    this.working=this.runDue().finally(()=>{this.working=undefined;});return this.working;
  }
  private async runDue(){for(const job of this.store.dueEnrichmentJobs(new Date().toISOString())){
    if(!this.canRun())break;
    try{const result=await this.enrich(job.answerId);this.store.completeEnrichment(job.answerId,result.claims,result.decision,new Date().toISOString());}
    catch(error){this.store.failEnrichment(job.answerId,job.attempts+1,error instanceof Error?error.message:String(error),new Date().toISOString());}
  }}
}
