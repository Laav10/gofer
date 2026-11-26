import {decisionConstraints} from './decision.ts';
import {localDate} from './dates.ts';
import {projectKey,projectName,sameProject,scopedProjectText} from './project.ts';
import {effectiveConstraints} from './temporal.ts';
import type {Store} from './db.ts';
import type {DecisionConstraints,Message} from './types.ts';

export type ProjectSnapshot={question:Message;answer:Message;original:DecisionConstraints;current:DecisionConstraints};
export function knownConstraintProjects(store:Store):string[] {
  return [...new Set(store.allMessages().flatMap(message=>{
    if(message.role!=='user')return [];
    const key=projectKey(message.content);
    const values=decisionConstraints(message.content);
    return key&&(values.budget||values.region)?[projectName(key)]:[];
  }))];
}
export function projectSnapshots(store:Store,key:string,now:string,timezone:string,date?:string,conversationId?:string):ProjectSnapshot[] {
  const decisions=store.decisionAnswers().flatMap(answer=>{
    const question=answer.replyTo?store.message(answer.replyTo):undefined;
    if(!question||!sameProject(key,projectKey(question.content))||question.createdAt>=now||date&&localDate(question.createdAt,timezone)!==date||conversationId&&question.conversationId!==conversationId)return [];
    return [{question,answer,original:answer.decision!.constraints,current:effectiveConstraints(store.constraintTimeline(answer),now)}];
  });
  if(decisions.length)return decisions;
  const updates=store.allMessages().flatMap(message=>{
    if(message.role!=='user'||message.createdAt>=now||conversationId&&message.conversationId!==conversationId)return [];
    const scoped=scopedProjectText(message.content,key,false);
    if(!scoped)return [];
    const values=decisionConstraints(scoped);
    return values.budget||values.region?[{message,values}]:[];
  });
  const first=updates[0];if(!first||date&&localDate(first.message.createdAt,timezone)!==date)return [];
  const answer=store.answerFor(first.message.id);if(!answer)return [];
  const current:DecisionConstraints={...first.values};
  for(const update of updates.slice(1))Object.assign(current,update.values);
  return [{question:first.message,answer,original:first.values,current}];
}
