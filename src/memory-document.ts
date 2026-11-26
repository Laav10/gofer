import { createHash } from 'node:crypto';
import type { Message } from './types.ts';

export const MEMORY_DOCUMENT_VERSION=1;
export type MemoryDocument={questionId:string;answerId:string;contextQuestionId?:string;text:string;contentHash:string;evidenceUrls:string[];version:number};
function shortFollowUp(text:string):boolean {
  const words=text.trim().split(/\s+/);
  return words.length<=5||/^(?:and|what about|how about|would it|can it|does it|is it|what if|actually)\b/i.test(text);
}
function summary(answer:string):string {
  // Extractive only: every word is copied from the saved answer, so rebuilding is deterministic.
  return answer.split(/\n\n/).find(part=>part.trim())?.trim().slice(0,360)||'';
}
export function buildMemoryDocument(question:Message,answer:Message,previous?:{question:Message;answer:Message}):MemoryDocument {
  const context=previous&&shortFollowUp(question.content)?previous:undefined;
  const decision=answer.decision;
  const constraints=[decision?.constraints.budget?.text,decision?.constraints.region?.text].filter(Boolean).join('; ');
  const parts=[`Question: ${question.content}`];
  if(context)parts.push(`Resolved context: ${context.question.content}`,`Prior answer: ${summary(context.answer.content)}`);
  if(constraints)parts.push(`Explicit constraints: ${constraints}`);
  if(decision?.options.length)parts.push(`Options: ${decision.options.join(', ')}`);
  if(decision?.recommended)parts.push(`Resulting decision: ${decision.recommended}`);
  parts.push(`Answer summary: ${summary(answer.content)}`);
  const text=parts.join('\n');
  const evidenceUrls=[...new Set(answer.sources.map(source=>source.url))];
  const fingerprint=JSON.stringify({version:MEMORY_DOCUMENT_VERSION,questionId:question.id,question:question.content,answerId:answer.id,answer:answer.content,decision:answer.decision||null,contextId:context?.question.id,contextQuestion:context?.question.content,contextAnswer:context?.answer.content,evidenceUrls});
  return {questionId:question.id,answerId:answer.id,contextQuestionId:context?.question.id,text,contentHash:createHash('sha256').update(fingerprint).digest('hex'),evidenceUrls,version:MEMORY_DOCUMENT_VERSION};
}
