import type { ClaimRecord, DecisionConstraints, DecisionRecord, Message, Source, ConstraintVerdict } from './types.ts';

export function decisionConstraints(text:string):DecisionConstraints {
  const budget=text.match(/\b(under|below|less than|at most|no more than|up to|(?:my\s+)?(?:budget|spending limit|ceiling|cap)(?:\s+(?:is|of|now|to|at)){0,2})\s*(?:(USD|EUR|GBP|INR|CAD|AUD|JPY|AED)\s*)?([$€£₹])?\s*(\d+(?:\.\d+)?)\s*(?:\/\s*|per\s*)?(month|monthly|mo|year|yearly|yr)\b/i);
  const region=text.match(/\b(?:in|with|need(?:s)?|want|require(?:s)?)\s+(?:an?\s+)?(India|Singapore|US|USA|Europe|EU|Germany|Australia|UK|London|Mumbai|Delhi)\s+(?:cloud\s+)?region\b|\b(India|Singapore|US|USA|Europe|EU|Germany|Australia|UK|London|Mumbai|Delhi)\s+(?:cloud\s+)?region\b|\bregion\s+(?:in\s+)?(India|Singapore|US|USA|Europe|EU|Germany|Australia|UK|London|Mumbai|Delhi)\b|\b(?:hosted|deployed|located)\s+in\s+(India|Singapore|US|USA|Europe|EU|Germany|Australia|UK|London|Mumbai|Delhi)\b|\b(India|Singapore|US|USA|Europe|EU|Germany|Australia|UK|London|Mumbai|Delhi)\s+(?:hosting\s+)?requirement\b|\b(India|Singapore|US|USA|Europe|EU|Germany|Australia|UK|London|Mumbai|Delhi)\s+is\s+acceptable\b/i);
  const revisedBudget=!budget?text.match(/\b(?:budget|spending limit)\b.{0,35}\bto\s*(USD|EUR|GBP|INR|CAD|AUD|JPY|AED)\s*(\d+(?:\.\d+)?)(?:\s*(?:\/|per)\s*(month|monthly|mo|year|yearly|yr))?/i):undefined;
  const monthlyCap=!budget&&!revisedBudget&&/\b(?:monthly|per month)\b/i.test(text)?text.match(/\b(?:budget|cap|ceiling|limit)\b.{0,25}?([$€£₹])\s*(\d+(?:\.\d+)?)\s*(USD|EUR|GBP|INR|CAD|AUD|JPY|AED)?/i):undefined;
  const residency=!region?text.match(/\b(India|Singapore|US|USA|Europe|EU|Germany|Australia|UK|London|Mumbai|Delhi)\s+(?:data\s+)?(?:residency|location)\b/i):undefined;
  const preferred=!region&&!residency?text.match(/\b(India|Singapore|US|USA|Europe|EU|Germany|Australia|UK|London|Mumbai|Delhi|Frankfurt)\s+is\s+preferred\b|\bpreferred\s+(?:location|region)\s+is\s+(India|Singapore|US|USA|Europe|EU|Germany|Australia|UK|London|Mumbai|Delhi|Frankfurt)\b/i):undefined;
  const result:DecisionConstraints={};
  if(budget){const symbols:Record<string,string>={'$':'USD','€':'EUR','£':'GBP','₹':'INR'};const currency=budget[2]?.toUpperCase()||symbols[budget[3]||''];if(currency)result.budget={amount:Number(budget[4]),currency,period:/year|yr/i.test(budget[5])?'yearly':'monthly',operator:/^(under|below|less than)$/i.test(budget[1])?'<':'<=',text:budget[0]};}
  if(region){const name=region.slice(1).find(Boolean)!;result.region={name,text:region[0]};}
  if(revisedBudget){const period=revisedBudget[3]||(/\b(monthly|per month)\b/i.test(text)?'month':/\b(yearly|per year)\b/i.test(text)?'year':undefined);if(period)result.budget={amount:Number(revisedBudget[2]),currency:revisedBudget[1].toUpperCase(),period:/year|yr/i.test(period)?'yearly':'monthly',operator:'<=',text:revisedBudget[0]};}
  if(monthlyCap){const symbols:Record<string,string>={'$':'USD','€':'EUR','£':'GBP','₹':'INR'};result.budget={amount:Number(monthlyCap[2]),currency:monthlyCap[3]?.toUpperCase()||symbols[monthlyCap[1]],period:'monthly',operator:'<=',text:monthlyCap[0]};}
  if(residency)result.region={name:residency[1],text:residency[0]};
  if(preferred)result.region={name:preferred[1]||preferred[2],text:preferred[0]};
  return result;
}
export function captureDecision(question:string,answer:string,claims:ClaimRecord[],now:string):DecisionRecord|undefined {
  if(!/\b(recommend|shortlist|choose|pick|compare|comparison|which .{0,50}(host|provider|tool|service))\b/i.test(question))return undefined;
  const constraints=decisionConstraints(question);
  if(!constraints.budget&&!constraints.region)return undefined;
  const compared=question.match(/\bcompare\s+(.+?)(?:[.!?]|,\s*(?:my|budget|with|under|for)\b|$)/i)?.[1]||'';
  const comparedNames=[...compared.matchAll(/\b([A-Z][A-Za-z0-9.-]+(?:\s+(?:Free|Starter|Launch|Basic|Pro|Team|Scale|Growth|Business|Enterprise|Plus))?)\b/g)].map(x=>x[1]).filter(x=>!['India','Singapore','USD','EUR','GBP','INR','CAD','AUD'].includes(x));
  const options=[...new Set([...comparedNames,...claims.map(x=>x.name.trim()).filter(Boolean)])];
  if(!options.length){
    for(const match of answer.matchAll(/\b([A-Z][A-Za-z0-9.-]+(?:\s+(?:Free|Starter|Launch|Basic|Pro|Team|Scale|Growth|Business|Enterprise|Plus))?)\b/g)){
      const name=match[1];if(!/^(I|The|For|USD|EUR|GBP|INR|CAD|AUD|JPY|AED|India|Singapore|US|Europe|No|We|It)$/.test(name)&&!options.includes(name))options.push(name);
    }
  }
  if(!options.length)return undefined;
  const recommendSentence=answer.match(/(?:I recommend|I would choose|I would pick|my recommendation is|go with)\s+([^.!?\n]+)/i)?.[1]||answer.match(/Final Recommendation:?([\s\S]{0,120})/i)?.[1]||'';
  const recommended=options.map(name=>({name,index:recommendSentence.toLowerCase().indexOf(name.toLowerCase())})).filter(x=>x.index>=0).sort((a,b)=>a.index-b.index)[0]?.name;
  return {constraints,options:options.slice(0,10),recommended,recordedAt:now};
}
export function asksDecisionRecheck(text:string):boolean {return /\b(recommendation|decision|choice|pick|shortlist|options?)\b.{0,70}\b(still|hold|fit|valid|recheck|revisit|changed|update|verified)\b|\b(?:update|recheck)\b.{0,70}\b(?:recommendation|decision)\b|\b(still|would you)\s+.{0,30}\b(recommend|choose|pick)\b|\bdoes (?:it|that|your recommendation) still (?:hold|fit|work)\b/i.test(text);}
export function correctedConstraints(messages:Message[],original:Message):{effective:DecisionConstraints;corrections:{messageId:string;text:string}[]} {
  const effective:DecisionConstraints={...original.decision!.constraints};const corrections:{messageId:string;text:string}[]=[];
  for(const message of messages){if(message.role!=='user'||message.createdAt<=original.createdAt)continue;
    if(!/\b(actually|instead|change|changed|make it|new budget|new region|correction|update my|rather)\b/i.test(message.content))continue;
    const next=decisionConstraints(message.content);if(!next.budget&&!next.region)continue;
    Object.assign(effective,next);corrections.push({messageId:message.id,text:message.content});
  }
  return {effective,corrections};
}
export function assessOriginalDecision(answer:Message):{status:'fits'|'does-not-fit'|'unverified';reason:string} {
  const decision=answer.decision;if(!decision)return {status:'unverified',reason:'No saved decision snapshot.'};
  const name=decision.recommended||decision.options[0];if(!name)return {status:'unverified',reason:'No saved recommendation.'};
  const checks:('met'|'not-met'|'unverified')[]=[];
  if(decision.constraints.budget){
    const old=answer.claims?.find(claim=>claim.name.toLowerCase()===name.toLowerCase());const budget=decision.constraints.budget;
    if(old?.status==='source-backed'&&old.amount!==undefined&&old.currency===budget.currency&&old.period===budget.period)
      checks.push((budget.operator==='<'?old.amount<budget.amount:old.amount<=budget.amount)?'met':'not-met');
    else checks.push('unverified');
  }
  if(decision.constraints.region)checks.push(verifyRegion(name,decision.constraints.region.name,answer.sources).status);
  return checks.includes('not-met')?{status:'does-not-fit',reason:'Saved evidence showed the recommendation failed an original constraint.'}:checks.length&&checks.every(x=>x==='met')?{status:'fits',reason:'Saved evidence supported every original constraint at the time.'}:{status:'unverified',reason:'The saved answer did not verify every original constraint.'};
}
export function verifyRegion(name:string,region:string,sources:Source[]):ConstraintVerdict {
  const brand=name.split(/\s+/)[0].toLowerCase();const target=region.toLowerCase();
  const locationTerms=target==='india'?['india','mumbai','ap-south-1']:target==='mumbai'?['mumbai','ap-south-1']:target==='europe'?['europe','frankfurt','london']: [target];
  const hits:{negative:boolean;source:Source;excerpt:string}[]=[];
  for(const source of sources){let host='';try{host=new URL(source.url).hostname.toLowerCase();}catch{continue;}
    if(!host.includes(brand))continue;
    for(const excerpt of source.snippet.split(/(?<=[.!?])\s+|\n+/)){
      if(!locationTerms.some(term=>excerpt.toLowerCase().includes(term)))continue;
      // An official region list with a machine-readable region code is direct availability evidence.
      if(/\/regions(?:\/|$)/i.test(new URL(source.url).pathname)&&/`[a-z]{2}(?:-[a-z]+)+-\d+`/i.test(excerpt)&&!/\b(no longer|removed|discontinued|unavailable|not available|closed|retired|not supported)\b/i.test(excerpt)){
        hits.push({negative:false,source,excerpt});continue;
      }
      if(!/\bregion|data center|datacenter|location\b/i.test(excerpt))continue;
      if(/\b(no longer|removed|discontinued|unavailable|not available|closed|retired|does not offer|not supported)\b/i.test(excerpt)||new RegExp(`\\bno\\s+${target.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\s+(?:cloud\\s+)?region\\b`,'i').test(excerpt))hits.push({negative:true,source,excerpt});
      else if(/\b(available|supported|offers|located|operates|active|launched)\b/i.test(excerpt))hits.push({negative:false,source,excerpt});
    }
    if(!hits.length&&/\/regions(?:\/|$)/i.test(new URL(source.url).pathname)&&/You can create a project in any region listed above/i.test(source.snippet)
      &&(source.snippet.match(/`(?:aws-|ap-|eu-|us-)[a-z0-9-]+`/g)||[]).length>=4
      &&!locationTerms.some(term=>source.snippet.toLowerCase().includes(term)))
      hits.push({negative:true,source,excerpt:'The vendor says projects can be created in the regions listed on this page; the listed regions do not include '+region+'.'});
  }
  if(!hits.length)return {status:'unverified',reason:`No current vendor evidence confirms the ${region} region.`};
  if(hits.some(x=>x.negative)&&hits.some(x=>!x.negative))return {status:'unverified',reason:`Vendor sources conflict about the ${region} region.`};
  const hit=hits[0];return {status:hit.negative?'not-met':'met',reason:hit.negative?`${region} is not among the vendor's currently listed deployment regions.`:`${region} region is available.`,current:hit.excerpt,excerpt:hit.excerpt,source:hit.source};
}
