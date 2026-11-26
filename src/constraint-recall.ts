import {localDate,targetDate} from './dates.ts';
import {effectiveConstraints} from './temporal.ts';
import {projectKey,projectName,sameProject} from './project.ts';
import {knownConstraintProjects,projectSnapshots} from './project-constraints.ts';
import type {Store} from './db.ts';
import type {DecisionConstraints,Message} from './types.ts';

export {projectKey} from './project.ts';
export function constraintRecall(store:Store,query:string,now:string,timezone:string,conversationId?:string):{kind:'found';question:Message;answer:Message;content:string}|{kind:'ambiguous';choices:Message[]}|undefined {
  if(!/\b(?:budgets?|spending limit|limit|cap|ceiling|requirements?|hosting country|country|region|location)\b/i.test(query)||!/^(?:what|which|where|when|list)\b/i.test(query))return undefined;
  const project=projectKey(query);const region=query.match(/\b(India|Singapore|Europe|EU|Germany|Australia|UK|Mumbai|Delhi)\b/i)?.[1];
  if(!project&&!region)return undefined;
  const date=targetDate(query,now,timezone);const localOnly=/\b(?:in|from) (?:this|our current) (?:chat|conversation)\b/i.test(query);
  const requested=knownConstraintProjects(store).filter(name=>new RegExp('\\b'+name+'\\b','i').test(query));
  if(requested.length>1&&!region){
    const matches=requested.map(name=>projectSnapshots(store,name,now,timezone,date,localOnly?conversationId:undefined));
    if(matches.some(group=>group.length!==1)){const choices=matches.flat().map(x=>x.question);return choices.length>1?{kind:'ambiguous',choices}:undefined;}
    const lines=matches.map(([{question,original,current}])=>{const fmt=(budget:typeof original.budget)=>budget?budget.currency+' '+budget.amount+' per '+(budget.period==='yearly'?'year':'month'):'not captured';return projectKey(question.content)+': current budget '+fmt(current.budget)+'; original budget '+fmt(original.budget)+(current.region?'; location '+current.region.name:'')+'.';});
    return {kind:'found',question:matches[0][0].question,answer:matches[0][0].answer,content:lines.join(' ')};
  }
  const candidates=store.decisionAnswers().flatMap(answer=>{
    const question=answer.replyTo?store.message(answer.replyTo):undefined;
    if(!question||!answer.decision||project&&!sameProject(project,projectKey(question.content))||region&&answer.decision.constraints.region?.name.toLowerCase()!==region.toLowerCase()||date&&localDate(question.createdAt,timezone)!==date||localOnly&&question.conversationId!==conversationId)return [];
    return [{question,answer}];
  });
  if(candidates.length>1)return {kind:'ambiguous',choices:candidates.map(x=>x.question)};
  const selected=candidates[0]||(project?projectSnapshots(store,project,now,timezone,date,localOnly?conversationId:undefined)[0]:undefined);if(!selected)return undefined;
  const {question,answer}=selected;const original=('original' in selected?selected.original:answer.decision!.constraints) as DecisionConstraints;const current=('current' in selected?selected.current:effectiveConstraints(store.constraintTimeline(answer),now)) as DecisionConstraints;
  const label=project||projectKey(question.content)||'the saved decision';
  const formatBudget=(budget:typeof original.budget)=>budget?`${budget.currency} ${budget.amount} per ${budget.period==='yearly'?'year':'month'}`:'not captured';
  const originalOnly=/\b(original|initial|before I (?:corrected|lowered|raised)|before.*(?:correct|lower|raise))\b/i.test(query)&&!/(?:current|corrected).*(?:chronological|order)|(?:original).*(?:corrected)/i.test(query);
  const lines=[`${label}: original budget ${formatBudget(original.budget)}.`];
  if(!originalOnly||current.budget?.amount!==original.budget?.amount)lines.push(`Current budget ${formatBudget(current.budget)}.`);
  lines.push(`Required hosting location: ${current.region?.name||original.region?.name||'not captured'}.`);
  if(/\b(?:original|corrected|chronological|order)\b/i.test(query))lines.push(`Original request: “${question.content}”`);
  return {kind:'found',question,answer,content:lines.join(' ')};
}
