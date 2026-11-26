import { isOfficialFor } from './evidence.ts';
import type { Source } from './types.ts';

// Exact, source-backed release facts do not need a generative step.
export function currentLtsAnswer(question:string,sources:Source[]):string|undefined {
  if(!/\bLTS\b/i.test(question)||!/\b(current|latest|today|now)\b/i.test(question))return undefined;
  const subject=question.match(/\bNode(?:\.js|JS)?\b/i)?'Node':undefined;
  if(!subject)return undefined;
  for(const [index,source] of sources.entries()){
    if(!isOfficialFor(source,subject))continue;
    const text=`${source.title} ${source.snippet}`;
    const patch=text.match(/\bv?(\d+\.\d+\.\d+)\s+Latest\s+LTS(?=\b|v\d)/i)?.[1]
      ||text.match(/\bLatest\s+LTS\s*:?\s*v?(\d+\.\d+\.\d+)\b/i)?.[1];
    if(patch)return `The current Node.js LTS release is v${patch} [${index+1}].`;
    const lines=[...text.matchAll(/\bv?(\d+)\s*\|[^\n]{0,120}\|\s*LTS\b/gi)].map(match=>Number(match[1]));
    if(lines.length)return `The current Node.js LTS line is v${Math.max(...lines)} [${index+1}].`;
  }
  return undefined;
}

export function completedAuditAnswer(question:string,sources:Source[]):string|undefined {
  if(!/\bSOC\s*2\b/i.test(question)||!/\b(compliant|certified|certification)\b/i.test(question))return undefined;
  const subject=[...question.matchAll(/\b[A-Z][A-Za-z0-9]+\b/g)].map(match=>match[0]).find(name=>sources.some(source=>isOfficialFor(source,name)));
  if(!subject)return undefined;
  for(const [index,source] of sources.entries()){
    if(!isOfficialFor(source,subject))continue;
    const audit=source.snippet.match(/\bcompleted\s+(?:a|an|the)?\s*SOC\s*2(?:\s+Type\s*(?:II|2))?\s+audit\b/i);
    if(!audit||/\b(?:is|are|was|were)\s+(?:SOC\s*2\s+Type\s*(?:II|2)\s+)?(?:compliant|certified)\b/i.test(source.snippet))continue;
    return `${subject} says it completed a ${audit[0].replace(/^completed\s+(?:a|an|the)?\s*/i,'')} [${index+1}]. That excerpt does not establish a separate SOC 2 compliance or certification claim.`;
  }
  return undefined;
}

// A narrow source-checked path prevents mixed product tables from becoming hosting prices.
export function hostingPricingAnswer(question:string,sources:Source[]):string|undefined {
  if(!/\b(?:web services?|app hosting|always-on (?:paid )?(?:web service|app))\b/i.test(question)||!/\b(?:prices?|pricing|costs?|billing|subscriptions?)\b/i.test(question)||!/\bRender\b/i.test(question)||!/\bRailway\b/i.test(question))return undefined;
  const render=sources.map((source,index)=>({source,index})).find(({source})=>isOfficialFor(source,'Render')&&/\/pricing(?:[?#]|$)/i.test(source.url)&&/\bWeb services\b/i.test(source.snippet));
  const railway=sources.map((source,index)=>({source,index})).find(({source})=>isOfficialFor(source,'Railway')&&/\bHobby\b/i.test(source.snippet)&&/\b(?:usage credits?|included usage|usage-costs)\b/i.test(source.snippet));
  if(!render||!railway)return undefined;
  const compute=render.source.snippet.match(/\bLess than 1 CPU\b[\s\S]{0,50}?\$\s*(\d+(?:\.\d+)?)\s*\/\s*(?:mo|month)\b[\s\S]{0,80}?(0\.5c-512mb)\b/i);
  const hobby=railway.source.snippet.match(/\bHobby(?: Plan)?\b.{0,110}?\$\s*(\d+(?:\.\d+)?)\s*(?:\/\s*(?:mo|month)|(?:a|per)\s+month|minimum usage)\b/i);
  if(!compute||!hobby)return undefined;
  const disk=render.source.snippet.match(/\bSSDs?\b.{0,85}?\$\s*(\d+(?:\.\d+)?)\s*\/\s*GB\s+per\s+month\b/i);
  const credit=/\b(?:includes?|included)\b.{0,45}?\$\s*5\b|\$\s*5\b.{0,45}?\b(?:usage credits?|included usage)\b/i.test(railway.source.snippet);
  const overage=/\b(?:after credits are used|exceeds? (?:the )?(?:included|usage)|charged (?:the )?(?:delta|difference|extra)|beyond (?:the )?(?:included|plan))\b/i.test(railway.source.snippet);
  const renderIndex=' ['+(render.index+1)+']';
  const railwayIndex=' ['+(railway.index+1)+']';
  const renderLine='Render lists its '+compute[2]+' web-service compute tier at $'+compute[1]+'/month'+renderIndex+(disk?'; optional persistent disks are $'+disk[1]+'/GB per month'+renderIndex:'')+'.';
  const railwayLine='Railway lists Hobby at $'+hobby[1]+'/month'+railwayIndex+(credit?', including $5 of resource usage credit'+railwayIndex:'')+(overage?'; usage above the credit increases the bill'+railwayIndex:'')+'.';
  return renderLine+' '+railwayLine+' These listed charges do not establish a guaranteed total bill for an unspecified always-on workload.';
}
