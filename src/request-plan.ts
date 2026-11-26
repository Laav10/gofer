import {asksHistory,asksRecheck,needsSearch,targetDate} from './dates.ts';
import {asksDecisionRecheck} from './decision.ts';
import {decisionConstraints} from './decision.ts';
import {projectKey} from './project.ts';

export type RequestPlan={intent:'constraint-update'|'history'|'decision-recheck'|'web-answer'|'direct-answer';referenceDate?:string;conversationOnly:boolean;requiredEvidence:'none'|'current-page'|'published-since'|'mixed';priceCheck:boolean;featureCheck:boolean;searchBudget:number;rewriteBudget:number};
export function planRequest(text:string,now:string,timezone:string,selectedExchangeId?:string):RequestPlan {
  const constraints=decisionConstraints(text);
  const update=!selectedExchangeId&&!/[?]/.test(text)&&!/\b(compare|recommend|search|check|verify)\b/i.test(text)
    &&!!(constraints.budget||constraints.region)&&!!projectKey(text);
  const personalAnchor=/\b(?:my|our|did I|did we)\b/i.test(text)||/\b[A-Z][A-Za-z0-9-]+[’']s\b/.test(text)||/\b(?:for|about)\s+QA-[A-Za-z0-9]+\b/i.test(text)||/^list\b.*\bfor\s+[A-Z]/i.test(text);
  const personalMemory=/^(?:what|which|where|when|did|list|remind|tell)\b/i.test(text)
    &&personalAnchor
    &&/\b(?:budget|cap|ceiling|limit|requirements?|country|region|choose|chose|settle|settled|original|corrected|codename|format|preference|preferred|assigned|payment processor)\b/i.test(text);
  const history=!!selectedExchangeId||asksHistory(text)||asksDecisionRecheck(text)||personalMemory;
  const decision=history&&asksDecisionRecheck(text);
  const recheck=history&&asksRecheck(text);
  const pricing=/\b(prices?|pricing|costs?|billing)\b/i.test(text);
  const releases=/\b(ship|shipped|release|released|launch|feature|update|news)\b/i.test(text);
  return {intent:update?'constraint-update':decision?'decision-recheck':history?'history':needsSearch(text)?'web-answer':'direct-answer',
    referenceDate:history?targetDate(text,now,timezone):undefined,
    conversationOnly:/\b(?:in|from) (?:this|our current) (?:chat|conversation)\b/i.test(text),
    requiredEvidence:recheck&&pricing&&releases?'mixed':releases?'published-since':pricing||needsSearch(text)?'current-page':'none',
    priceCheck:recheck&&pricing,featureCheck:recheck&&releases,
    searchBudget:decision?16:recheck?6:needsSearch(text)?4:0,rewriteBudget:needsSearch(text)||recheck?1:0};
}
