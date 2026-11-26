import {createHash} from 'node:crypto';
import {decisionConstraints} from './decision.ts';
import {projectKey,scopedProjectText} from './project.ts';
import type {ConstraintEvent,DecisionConstraints,Message} from './types.ts';

const eventId=(answerId:string,messageId:string,scope:string)=>createHash('sha256').update(`${answerId}|${messageId}|${scope}`).digest('hex');
function effectiveTime(message:Message):string|undefined {
  const dated=message.content.match(/\b(?:starting|effective|from)\s+(\d{4}-\d{2}-\d{2})\b/i);
  if(dated)return dated[1];
  if(/\b(?:starting|effective)\b/i.test(message.content))return undefined;
  return message.createdAt;
}
export function deriveConstraintEvents(answer:Message,messages:Message[]):ConstraintEvent[] {
  if(!answer.decision||!answer.replyTo)return [];
  const original=messages.find(m=>m.id===answer.replyTo);if(!original)return [];
  const project=projectKey(original.content);
  const nextDecision=messages.filter(m=>m.role==='assistant'&&m.conversationId===original.conversationId&&m.decision&&m.createdAt>answer.createdAt).sort((a,b)=>a.createdAt.localeCompare(b.createdAt))[0];
  const events:ConstraintEvent[]=[];const latest:Partial<Record<'budget'|'region',string>>={};
  const push=(source:Message,values:DecisionConstraints,urls:string[])=>{
    for(const scope of ['budget','region'] as const){const value=values[scope];if(!value)continue;
      const id=eventId(answer.id,source.id,scope);events.push({id,decisionAnswerId:answer.id,sourceMessageId:source.id,scope,value,recordedAt:source.createdAt,effectiveAt:effectiveTime(source),supersedesId:latest[scope],sourceUrls:urls});latest[scope]=id;
    }
  };
  push(original,answer.decision.constraints,answer.sources.map(s=>s.url));
  for(const message of messages.filter(m=>m.role==='user'&&m.createdAt>answer.createdAt)){
    const text=project?scopedProjectText(message.content,project,message.conversationId===original.conversationId&&(!nextDecision||message.createdAt<nextDecision.createdAt)):message.conversationId===original.conversationId&&(!nextDecision||message.createdAt<nextDecision.createdAt)?message.content:undefined;
    if(!text||!/\b(?:actually|instead|change|changed|lower|lowered|raise|raised|make it|new budget|new region|correction|update|rather|require|now|latest)\b/i.test(text))continue;
    push(message,decisionConstraints(text),[]);
  }
  return events;
}
export function effectiveConstraints(events:ConstraintEvent[],at:string):DecisionConstraints {
  const result:DecisionConstraints={};
  for(const event of events){if(event.effectiveAt&&event.effectiveAt>at)continue;
    if(event.scope==='budget')result.budget=event.value as DecisionConstraints['budget'];
    else result.region=event.value as DecisionConstraints['region'];
  }
  return result;
}
