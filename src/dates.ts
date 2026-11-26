import type { Message } from './types.ts';

const months = ['january','february','march','april','may','june','july','august','september','october','november','december'];
const weekdays = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
export function localDate(iso: string, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(iso));
  const p = Object.fromEntries(parts.map(x => [x.type,x.value])); return `${p.year}-${p.month}-${p.day}`;
}
export function targetDate(query: string, now: string, timezone: string): string | undefined {
  const today = localDate(now, timezone); const [y,m,d] = today.split('-').map(Number);
  if(/\byesterday\b/i.test(query))return new Date(Date.UTC(y,m-1,d-1)).toISOString().slice(0,10);
  const last = query.match(/\blast\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i);
  if (last) {
    const todayDay = new Date(Date.UTC(y,m-1,d)).getUTCDay(); const wanted = weekdays.indexOf(last[1].toLowerCase());
    const days = ((todayDay-wanted+7)%7)||7;
    return new Date(Date.UTC(y,m-1,d-days)).toISOString().slice(0,10);
  }
  const onWeekday=query.match(/\bon\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i);
  if(onWeekday){
    const todayDay=new Date(Date.UTC(y,m-1,d)).getUTCDay();const wanted=weekdays.indexOf(onWeekday[1].toLowerCase());
    return new Date(Date.UTC(y,m-1,d-(todayDay-wanted+7)%7)).toISOString().slice(0,10);
  }
  const explicit = query.match(/\b(?:on\s+)?(\d{1,2})\s+(january|february|march|april|may|june|july|august|september|october|november|december)(?:\s+(\d{4}))?\b/i);
  const monthFirst=query.match(/\b(?:on\s+)?(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})(?:,?\s+(\d{4}))?\b/i);
  if (explicit||monthFirst) {
    const month=explicit?.[2]||monthFirst![1]; const day=explicit?.[1]||monthFirst![2];const year=explicit?.[3]||monthFirst?.[3];
    const mm = months.indexOf(month.toLowerCase())+1; const dd=Number(day); let yy=year ? Number(year) : y;
    if (!year && `${yy}-${String(mm).padStart(2,'0')}-${String(dd).padStart(2,'0')}` > today) yy--;
    const date = new Date(Date.UTC(yy,mm-1,dd));
    if (date.getUTCMonth() !== mm-1 || date.getUTCDate() !== dd) return undefined;
    return date.toISOString().slice(0,10);
  }
  if(/\btoday\b/i.test(query))return today;
  return undefined;
}
const stops = new Set('what which when where did does i you me my ask asked tell about on last this that has have any since then it is are was were the a an and or for to of in from with changed change today now earlier previous conversation said answer your original again check recheck please still correct them shipped something big recommendation decision hold holds fit valid revisit land'.split(' '));
const aliases:Record<string,string>={database:'postgres',databases:'postgres',postgresql:'postgres',hosts:'hosting',host:'hosting',providers:'hosting',provider:'hosting',crms:'crm',indian:'india',european:'europe',western:'west',fifty:'50',twenty:'20',five:'5',ten:'10',webhooks:'webhook',spikes:'bursty',sudden:'bursty',incoming:'ingestion',processing:'ingestion',certification:'compliance',certify:'compliance',certified:'compliance',compliant:'compliance',prices:'pricing',price:'pricing',under:'budget',affordable:'budget',cheap:'budget',cheaper:'budget',trackers:'tracking',tracker:'tracking'};
function words(s: string) { const normalized=s.toLowerCase().replace(/\blow[ -]cost\b/g,'budget');return [...new Set(normalized.match(/[a-z0-9]+/g)?.filter(w => (w.length>2||/^\d{2,}$/.test(w)) && !stops.has(w) && !months.includes(w) && !weekdays.includes(w)).map(w=>aliases[w]||w) || [])]; }
export function memoryTerms(s:string):string[] {return words(s);}
export function historyMatches(messages: Message[], query: string, now: string, timezone: string, excludeId?: string, decisionQuestionIds:ReadonlySet<string>=new Set(), contentFor:(message:Message)=>string=message=>message.content) {
  const date = targetDate(query,now,timezone); const terms = words(query);
  const regionTerms=terms.filter(term=>new Set(['west','east','india','singapore','europe','germany','mumbai','frankfurt']).has(term));
  const decisionIntent=/\b(original|recommendation|decision|where did we land|what did we decide|which did we choose|our choice)\b/i.test(query);
  return messages.filter(m => m.id!==excludeId && (!date || localDate(m.createdAt,timezone)===date) && regionTerms.every(term=>words(contentFor(m)).includes(term))).map(m => {
    const hay = words(contentFor(m)); const overlap = terms.length ? terms.filter(t => hay.includes(t)).length / terms.length : 0;
    const score=overlap+(decisionIntent&&decisionQuestionIds.has(m.id)&&overlap>0?0.4:0);
    return { message:m, score };
  }).filter(x => terms.length?date?x.score>0:x.score >= (terms.length===1?1:0.6):!!date).sort((a,b) => b.score-a.score || b.message.createdAt.localeCompare(a.message.createdAt));
}
export function asksHistory(s: string) { return /\b(what did i (?:ask|revise|change|decide|choose)|what did (?:you|we) (?:say|tell|decide|conclude|choose)|where did we land|what was my original|earlier conversation|previous conversation|revisit (?:our|my)|recall (?:our|my)|remind me (?:about|what)|(?:our|my) .{0,60}\bdiscussion\b|(?:that|the|our|my)\s+(?:(?:earlier|previous|original|past|old)\s+)?(?:recommendation|decision|shortlist)\b|(last|on) (sunday|monday|tuesday|wednesday|thursday|friday|saturday)|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2})\b/i.test(s); }
export function isPersonalRecallQuestion(s:string):boolean {return asksHistory(s)||/^(?:what|which|where|when|list|remind|tell)\b/i.test(s)&&/\b(?:did I|I asked|my (?:original|current|previous|budget|limit|cap|requirements|codename|preference)|our (?:original|current|previous|budget|limit|cap|requirements|codename|preference)|(?:previous|current) codenames?|file format did I|report format is still)\b/i.test(s);}
export function asksRecheck(s: string) { return /\b(recheck|check again|changed|change since|shipped|ship|released|release|still (true|accurate|current|correct|hold|holds|fit|valid)|up to date)\b/i.test(s); }
export function needsSearch(s: string) { return /\b(today|yesterday|tomorrow|this week|last week|this month|current|currently|latest|recent|now|news|prices?|pricing|costs?|weather|stock|schedule|release|version|available|search|verify|sources?|official|documentation|cite|202[4-9]|who is|how much|SOC\s*2|compliant|certified|certification)\b/i.test(s)
  || /\b(recommend|shortlist|choose|pick)\b/i.test(s)&&/\b(under|below|at most|no more than|region)\b/i.test(s)
  || /\b(which|best|where|option|host|provider)\b/i.test(s)&&/\b(under|below|at most|no more than|region)\b/i.test(s)
  || [...s.matchAll(/\b(?:does|do|is|are|has|have|can|could|will)\s+([A-Za-z][A-Za-z0-9.]*)\b/gi)].some(match=>/^[A-Z]/.test(match[1])); }
