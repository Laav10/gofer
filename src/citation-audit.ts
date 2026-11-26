import type { Source } from './types.ts';
import { officialSubjects } from './evidence.ts';
import { verifyRegion } from './decision.ts';

const common=new Set('about after also answer are based before been being can cite cited claim costs current details does each example facts from have includes into just latest line month more most offers only over price pricing release source sources support supported that their them there these this those today version were what when where which with would'.split(' '));
const months='January February March April May June July August September October November December';

function contentWords(text:string):string[]{
  return [...new Set((text.toLowerCase().match(/[a-z]{4,}/g)||[]).filter(word=>!common.has(word)))];
}
function numbers(text:string):string[]{
  return [...new Set((text.replace(/\[\d+\]/g,'').match(/\d+(?:[.,]\d+)*/g)||[]).map(value=>value.replace(/,/g,'')))];
}
function containsNumber(text:string,number:string):boolean{
  const normalized=text.replace(/,/g,'');
  return new RegExp(`(^|[^\d.])${number.replace(/\./g,'\\.')}(?!\\d|\\.\\d)`).test(normalized);
}
function dates(text:string):string[]{
  const found:string[]=[];
  for(const value of text.matchAll(/\b20\d{2}-\d{2}-\d{2}\b/g))found.push(value[0]);
  const named=new RegExp(`\\b(?:${months.replace(/ /g,'|')})\\s+\\d{1,2},?\\s+20\\d{2}\\b`,'gi');
  for(const value of text.matchAll(named)){
    const date=new Date(value[0]);if(!Number.isNaN(date.valueOf()))found.push(date.toISOString().slice(0,10));
  }
  return found;
}
function fixedPriceWithoutSupport(claim:string,source:Source):boolean{
  const price=claim.match(/(?:[$€£₹]\s*|\b(?:USD|EUR|GBP|INR|CAD|AUD|AED)\s*)\d[\d,.]*/i);
  const amount=price?.[0].match(/\d+(?:[.,]\d+)*/)?.[0].replace(/,/g,'');
  if(!price||!amount)return false;
  const near=claim.slice(Math.max(0,price.index!-35),price.index!+price[0].length+35);
  if(!/\b(per month|monthly|per year|annually|yearly)\b|\/(?:mo|month|yr|year)\b/i.test(near))return false;
  const impliesFixed=/\b(?:fixed\s+(?:fee|price|cost|monthly)|base\s+(?:fee|price|cost)|subscription\s+(?:fee|price)|monthly\s+minimum|starts\s+at)\b/i.test(claim)
    &&!/\b(?:no fixed|not a fixed|no monthly minimum|without a fixed)\b/i.test(claim);
  if(!impliesFixed&&/\b(example|sample|workload|estimate|illustrative|typical|usage-based|pay-as-you-go)\b/i.test(claim))return false;
  const brand=(claim.match(/\b[A-Z][a-zA-Z]+\b/g)||[]).find(word=>!['The','This','Current','Monthly','As','For','Both','With','Our','USD','EUR','GBP','INR','CAD','AUD','AED',...months.split(' ')].includes(word));
  const rows=source.snippet.split(/(?<=[.!?])\s+|\n+/);
  return !rows.some(row=>{
    if(!containsNumber(row,amount))return false;
    if(!/\b(month|monthly|year|annual|yearly)\b|\/(?:mo|month|yr|year)\b/i.test(row))return false;
    if(brand&&!`${source.title} ${row}`.toLowerCase().includes(brand.toLowerCase()))return false;
    return !/\b(example|sample|workload|estimate|illustrative|typical)\b/i.test(row);
  });
}
function staleFutureClaim(claim:string,now:string):boolean{
  if(!/\b(is scheduled|is expected|will (?:enter|become|launch|release|ship|start))\b/i.test(claim))return false;
  return dates(claim).some(date=>date<=now.slice(0,10));
}
function stalePatchClaim(claim:string,source:Source):boolean{
  if(!/\b(current|latest|newest)\b/i.test(claim))return false;
  const claimed=claim.match(/\bv?(\d+\.\d+\.\d+)\b/i)?.[1];
  if(!claimed)return false;
  const text=`${source.title} ${source.snippet}`;
  const latest=[...text.matchAll(/\bv?(\d+\.\d+\.\d+)\s+Latest\s+(?:LTS|Stable|Release)(?=\b|v\d)/gi),...text.matchAll(/\bLatest\s+(?:LTS|Stable|Release)\s*:?[\s\-]*v?(\d+\.\d+\.\d+)\b/gi)].map(match=>match[1]);
  return latest.some(version=>version.split('.')[0]===claimed.split('.')[0]&&version!==claimed);
}
function unsupportedAbsenceClaim(claim:string,source:Source):boolean{
  const absence=/\b(?:not provided|not explicitly provided|not detailed|no example|neither plan includes? (?:an? )?(?:example|sample|workload))\b/i;
  return absence.test(claim)&&!absence.test(source.snippet);
}
function unsupportedComplianceClaim(claim:string,source:Source,question:string):boolean{
  const status=/\b(?:compliance|compliant|certified|certification)\b/i;
  const uncertainty=/\b(?:cannot|could not|can't|unable|uncertain|unverified|unknown|not enough|not confirmed)\b/i;
  return /\bSOC\s*2\b/i.test(`${question} ${claim}`)&&status.test(claim)&&!status.test(source.snippet)&&!uncertainty.test(claim);
}
function unsupportedRegionClaim(claim:string,source:Source,question:string,subjectHint?:string):boolean{
  if(!/\b(?:region|host(?:ed|ing)?|deploy(?:ed|ment)?|location)\b/i.test(`${question} ${claim}`)||/\b(?:cannot|could not|unable to|unverified|unknown|not enough evidence)\s+(?:verify|confirm|determine)\b/i.test(claim))return false;
  const location=claim.match(/\b(India|Mumbai|Singapore|Europe|Germany|Frankfurt|London|Australia|Delhi)\b/i)?.[1]
    ||(/\b(?:this|that|the) region\b/i.test(claim)?question.match(/\b(India|Mumbai|Singapore|Europe|Germany|Frankfurt|London|Australia|Delhi)\b/i)?.[1]:undefined);
  if(!location)return false;
  const names=officialSubjects(question).filter(name=>new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\b`,'i').test(claim)||name===subjectHint);
  if(!names.length)return false;
  const negative=/\b(?:does not|do not|not|no|cannot|unavailable|lacks|omits)\b/i.test(claim);
  return names.some(name=>verifyRegion(name,location,[source]).status!==(negative?'not-met':'met'));
}
function unsupportedComparison(claim:string,source:Source,question:string):boolean{
  const subjects=officialSubjects(question);
  const all=/\b(?:both|neither|each|all)\s+(?:plans?|providers?|services?|products?|tools?|vendors?)\b/i.test(claim);
  const mentioned=all?subjects:subjects.filter(subject=>new RegExp(`\\b${subject}\\b`,'i').test(claim));
  if(mentioned.length<2)return false;
  const evidence=`${source.title} ${source.snippet}`;
  return !mentioned.every(subject=>new RegExp(`\\b${subject}\\b`,'i').test(evidence));
}
function anchoredPlanPrice(claim:string,source:Source,question:string):boolean{
  const amount=claim.match(/(?:[$€£₹]\s*|\b(?:USD|EUR|GBP|INR|CAD|AUD|AED)\s*)(\d+(?:\.\d+)?)/i)?.[1];
  if(!amount)return false;
  for(const subject of officialSubjects(question)){
    if(!new RegExp(`\\b${subject}\\b`,'i').test(claim))continue;
    const plan=question.match(new RegExp(`\\b${subject}\\s+(Launch|Pro|Starter|Team|Scale|Growth)\\b`,'i'))?.[1];
    if(!plan||!new RegExp(`\\b${subject}\\b`,'i').test(`${source.title} ${source.snippet}`))continue;
    const hits=[...source.snippet.matchAll(new RegExp(`\\b${plan}\\b`,'gi'))];
    if(hits.some(hit=>containsNumber(source.snippet.slice(hit.index,hit.index+55),amount)))return true;
  }
  return false;
}
function conflatedPlan(claim:string,question:string):boolean{
  for(const subject of officialSubjects(question)){
    const requested=question.match(new RegExp(`\\b${subject}\\s+(Launch|Pro|Starter|Team|Scale|Growth)\\b`,'i'))?.[1];
    if(!requested||!/\bfree plan\b/i.test(claim))continue;
    if(new RegExp(`\\b${subject}\\s+${requested}\\b`,'i').test(claim))return true;
  }
  return false;
}

export function auditSearchAnswer(draft:string,sources:Source[],now:string,question:string,firstAllowedCitation=1):{answer:string;removed:number;kept:number}{
  const output:string[]=[];let removed=0;let kept=0;
  for(const raw of draft.split('\n')){
    const line=raw.trim();if(!line){output.push('');continue;}
    if(/^[#*\s-]*[^.?!\d]{1,80}:$/.test(line)){output.push(line);continue;}
    const paragraphCitations=[...line.matchAll(/\[(\d+)\]/g)].map(match=>Number(match[1]));
    const accepted:string[]=[];
    for(const sentence of line.split(/(?<=[.!?])\s+(?=[A-Z0-9*])/)){
      // A comparison may cite each vendor next to its own clause. Check those clauses separately.
      const clauses=[...sentence.matchAll(/\[\d+\]/g)].length>1?sentence.split(/,\s+(?=(?:while|whereas|and)\b)/i):[sentence];
      const subjectHint=officialSubjects(question).find(name=>new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\b`,'i').test(sentence));
      const acceptedClauses:string[]=[];
      for(const clause of clauses){
      const own=[...clause.matchAll(/\[(\d+)\]/g)].map(match=>Number(match[1]));
      const citations=own.length?own:paragraphCitations;
      const claim=clause.replace(/\s*\[\d+\]/g,'').replace(/(?:\s*,\s*){2,}/g,', ').replace(/,\s*([.!?])/g,'$1').replace(/\s+([.!?])/g,'$1').trim();
      const figures=numbers(claim).filter(number=>!numbers(question).includes(number));
      const words=contentWords(claim);
      const fixedPriceClaim=/\bfixed\s+(?:fee|price|cost)\b/i.test(claim.replace(/\*/g,''))&&/(?:[$€£₹]\s*\d|\b(?:USD|EUR|GBP|INR|CAD|AUD|JPY|AED)\s*\d)/i.test(claim);
      const supporting=citations.find(n=>{
        if(n<firstAllowedCitation||n>sources.length||staleFutureClaim(claim,now)||conflatedPlan(claim,question))return false;
        const source=sources[n-1];const text=`${source.title} ${source.snippet}`;
        const overlaps=words.filter(word=>text.toLowerCase().includes(word)).length;
        const named=officialSubjects(question).filter(subject=>new RegExp(`\\b${subject}\\b`,'i').test(claim));
        const priceAnchor=anchoredPlanPrice(claim,source,question);
        return figures.every(number=>containsNumber(text,number))
          && named.every(subject=>new RegExp(`\\b${subject}\\b`,'i').test(text))
          && overlaps>=(fixedPriceClaim||priceAnchor?Math.min(1,words.length):Math.min(2,words.length))
          && !fixedPriceWithoutSupport(claim,source)
          && !unsupportedAbsenceClaim(claim,source)
          && !unsupportedComplianceClaim(claim,source,question)
          && !unsupportedRegionClaim(claim,source,question,subjectHint)
          && !unsupportedComparison(claim,source,question)
          && !stalePatchClaim(claim,source);
      });
      if(supporting){const end=claim.match(/[.!?]$/)?.[0]||'';acceptedClauses.push(`${end?claim.slice(0,-1):claim} [${supporting}]${end}`);kept++;}
      else removed++;
      }
      if(acceptedClauses.length)accepted.push(acceptedClauses.join(', '));
    }
    if(accepted.length)output.push(accepted.join(' '));
  }
  const clean=output.join('\n').replace(/\n{3,}/g,'\n\n').trim();
  if(!removed)return {answer:clean,removed:0,kept};
  return {answer:kept?`${clean}\n\nI could not verify every detail from these sources.`:'I found sources, but I could not verify the requested fact from them.',removed,kept};
}
