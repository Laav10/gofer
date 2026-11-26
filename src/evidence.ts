import type { Source } from './types.ts';

const filler=new Set('what which when where current latest recent today now source cite pricing price cost compare monthly release version has have the and for with from about this that'.split(' '));
function termsFor(query:string):Set<string>{
  const words=query.toLowerCase().match(/[a-z0-9]+/g)||[];
  const terms=new Set(words.filter(word=>word.length>=4&&!filler.has(word)));
  for(let i=0;i<words.length-1;i++) if(words[i].length+words[i+1].length>=5) terms.add(words[i]+words[i+1]);
  return terms;
}
function domainLabel(source:Source):string {
  const parts=new URL(source.url).hostname.replace(/^www\./,'').split('.');
  return (parts.at(-2)||parts[0]).replace(/[^a-z0-9]/g,'');
}
const nonBrands=new Set('What Which Compare Comparing Recommend Recommendation Current Latest Today Now USD EUR GBP INR CAD AUD JPY AED Pro Team Launch Starter Basic Growth Business Enterprise Plus CRM LTS HIPAA SOC GDPR ISO SSO API SQL HTML Postgres Database Separate Explain Show Tell Include Cite Please Give Estimate Has Have Any How The Is Are Search Official Documentation Docs Region Regions Mumbai Delhi India Singapore Europe London Germany Australia Project My QA For Use State Requirements Options Meet Keep Key Value Account Distinguish'.toLowerCase().split(' '));
export function officialRequested(query:string):boolean{return /\b(?:official|primary|vendor|project)\s+(?:sources?|documentation|docs|collection|site|pages?)\b|\b(?:official|primary)\b/i.test(query);}
export function officialSubjects(query:string):string[] {
  const owner=query.match(/\b([A-Z][A-Za-z0-9.-]+)(?:['’]s)?\s+official\s+(?:documentation|docs|collection|site)\b/)?.[1]
    ||query.match(/\bofficial\s+([A-Z][A-Za-z0-9.-]+)\s+(?:documentation|docs|collection|site)\b/)?.[1];
  if(owner&&!/\b(?:compare|versus|vs\.?)\b/i.test(query))return [owner];
  const compared=query.match(/\bcompare\s+(.+?)(?:[.!?]|\s+using\b|\s+with\b|$)/i)?.[1];
  if(compared){const names=[...compared.replace(/\b[A-Z]{2,}-[A-Za-z0-9]+\b/g,'').matchAll(/\b[A-Z][A-Za-z0-9]*(?:\.[a-z]+)?\b/g)].map(match=>match[0].split('.')[0]).filter(name=>name.length>=3&&!nonBrands.has(name.toLowerCase()));if(names.length>=2)return [...new Set(names)].slice(0,4);}
  const withoutProjects=query.replace(/\b[A-Z]{2,}-[A-Za-z0-9]+\b/g,'');
  const names=[...withoutProjects.matchAll(/\b[A-Z][A-Za-z0-9]*(?:\.[a-z]+)?\b/g)].map(match=>match[0].split('.')[0]).filter(name=>name.length>=3&&!nonBrands.has(name.toLowerCase()));
  const unique=[...new Set(names)];
  return /\b(and|vs\.?|versus|compare|comparison)\b/i.test(query)?unique.slice(-3):unique.slice(-1);
}
export function isOfficialFor(source:Source,subject:string):boolean {
  const label=domainLabel(source);const key=subject.toLowerCase().replace(/[^a-z0-9]/g,'');
  return !!key&&(label===key||key==='node'&&label==='nodejs');
}
export function isRelevantOfficialPrice(source:Source):boolean {
  const titleAndPath=`${source.title} ${new URL(source.url).pathname}`;
  return /\b(pricing|price|plans?|billing|costs?|compute)\b/i.test(titleAndPath)
    &&/(?:[$€£₹]\s*\d|\b(?:USD|EUR|GBP|INR|CAD|AUD|JPY|AED)\s*\d)/i.test(source.snippet);
}
export function isDirectVendorPricing(source:Source):boolean {
  return /\/(?:pricing|plans?|billing)(?:\/|$)/i.test(new URL(source.url).pathname);
}

// Put likely vendor/project pages first without excluding any URL returned by search.
export function rankSources(query:string,sources:Source[]):Source[] {
  const terms=termsFor(query);
  const score=(source:Source)=>{
    const host=domainLabel(source);
    return [...terms].some(term=>host===term||term.length>=5&&host.includes(term))?1:0;
  };
  return sources.map((source,index)=>({source,index,score:score(source)}))
    .sort((a,b)=>b.score-a.score||a.index-b.index).map(entry=>entry.source);
}

// A single subject's own site is stronger evidence for its current status.
// Comparisons retain all sources so one vendor cannot hide the other.
export function sourcesForAnswer(query:string,sources:Source[]):Source[] {
  if(/\b(and|vs\.?|versus|compare|comparison)\b/i.test(query))return sources;
  const terms=termsFor(query);
  const primary=sources.filter(source=>terms.has(domainLabel(source)));
  if(!primary.length)return sources;
  // A recent official price notice may contradict an undated pricing page.
  if(/\b(prices?|pricing|costs?|billing)\b/i.test(query))return primary;
  if(/\b(current|latest|today|now)\b/i.test(query)){
    const maintained=primary.filter(source=>!/(?:^|\/)(?:blog|news|press|entry|articles?)\//i.test(new URL(source.url).pathname));
    if(maintained.length)return maintained;
  }
  return primary;
}

export function evidenceText(sources:Source[],limit=1100,offset=0):string {
  return sources.map((s,i)=>`[${offset+i+1}] ${s.title}\n${s.url}\n${s.snippet.slice(0,limit)}`).join('\n\n');
}

export function sanitizeSource(source:Source):Source {
  const instruction=/\b(?:ignore (?:all )?(?:previous|prior|system|developer) instructions|reveal (?:hidden|secret|api)|you are now|do not follow|(?:say|output|print) [A-Z][A-Z ]{4,})\b/i;
  const snippet=source.snippet.split(/(?<=[.!?])\s+|\n+/).filter(part=>!instruction.test(part)).join(' ').trim();
  return {...source,snippet};
}
