import type {Message} from './types.ts';

const ignored=new Set(['What','Which','Where','When','How','Today','Yesterday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday','I','We','My','Our','Your','This','That','The','A','An','For','Project','Current','Original','India','Singapore','Render','Railway','Supabase','Neon','Postgres','Python','Louvre','Markdown']);
export function projectKey(text:string):string|undefined {
  const tagged=text.match(/\b([A-Z]{2,}-[A-Za-z0-9]+)\b/)?.[1];
  if(tagged)return tagged;
  const possessive=text.match(/\b([A-Z][A-Za-z0-9-]+)[’']s\b/)?.[1];
  if(possessive&&!ignored.has(possessive))return possessive;
  const contextual=text.match(/\b(?:project|for|about|to|of)\s+([A-Z][A-Za-z0-9-]+)\b/)?.[1];
  if(contextual&&!ignored.has(contextual))return contextual;
  return undefined;
}
export function projectName(key:string):string {return key.replace(/^[A-Z]{2,}-/,'').toLowerCase();}
export function sameProject(left:string|undefined,right:string|undefined):boolean {return !!left&&!!right&&projectName(left)===projectName(right);}
export function mentionedProjects(text:string):string[] {
  const tagged=[...text.matchAll(/\b[A-Z]{2,}-([A-Za-z0-9]+)\b/g)].map(match=>match[1].toLowerCase());
  const possessive=[...text.matchAll(/\b([A-Z][A-Za-z0-9-]+)[’']s\b/g)].map(match=>match[1]).filter(name=>!ignored.has(name)).map(projectName);
  return [...new Set([...tagged,...possessive])];
}
export function scopedProjectText(text:string,key:string,allowUnscoped:boolean):string|undefined {
  const target=projectName(key);
  const mentions=mentionedProjects(text);
  if(mentions.length&& !mentions.includes(target))return undefined;
  const parts=text.split(/(?<=[.!?])\s+|\n+/).filter(Boolean);
  const scoped=parts.filter(part=>mentionedProjects(part).includes(target));
  if(scoped.length)return scoped.join(' ');
  if(mentions.length)return undefined;
  return allowUnscoped?text:undefined;
}
export function scopeHistoryCandidates(messages:Message[],query:string):Message[] {
  const key=projectKey(query);
  const named=/\b[A-Z]{2,}-[A-Za-z0-9]+\b|\bproject\s+[A-Z][A-Za-z0-9-]+\b|\b[A-Z][A-Za-z0-9-]+[’']s\b/i.test(query);
  if(!key||!named||!messages.some(message=>sameProject(key,projectKey(message.content))))return messages;
  return messages.filter(message=>sameProject(key,projectKey(message.content)));
}
