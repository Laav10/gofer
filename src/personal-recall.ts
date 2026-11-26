import {isPersonalRecallQuestion,localDate,targetDate} from './dates.ts';
import {projectKey,sameProject,scopedProjectText} from './project.ts';
import type {Store} from './db.ts';
import type {Message} from './types.ts';

type Fact={value:string;message:Message};
const code=/\bcodename\s*(?:is\s+|to\s+)?([A-Za-z]+(?:\s+(?!(?:and|but|for|in|to|the)\b)[A-Za-z]+){0,2})/i;
const format=/\b(?:report\s+(?:in|as)|report\s+format\s*(?:is|to)?|file\s+format\s*(?:is|to)?|format\s+(?:is|to))\s+(Markdown|PDF|HTML|DOCX|plain text|JSON|CSV)\b/i;
export function personalRecall(store:Store,query:string,now:string,timezone:string):{question:Message;answer:Message;content:string}|undefined {
  if(!/^(?:what|which|where|when|list|remind|tell)\b/i.test(query)||!/\b(?:codename|report format|file format|format|preference)\b/i.test(query))return undefined;
  const project=projectKey(query);if(!project)return undefined;
  const date=targetDate(query,now,timezone);
  const facts:{codename:Fact[];format:Fact[]}={codename:[],format:[]};
  for(const message of store.allMessages()){
    if(message.role!=='user'||message.createdAt>=now||isPersonalRecallQuestion(message.content)||date&&localDate(message.createdAt,timezone)>date)continue;
    const primary=projectKey(message.content);
    const scoped=scopedProjectText(message.content,project,false);
    if(!sameProject(project,primary)&&!scoped)continue;
    const text=scoped||message.content;
    const name=text.match(code)?.[1]?.trim();if(name)facts.codename.push({value:name,message});
    const file=text.match(format)?.[1]?.trim();if(file)facts.format.push({value:file,message});
  }
  const first=facts.codename[0]||facts.format[0];if(!first)return undefined;
  const answer=store.answerFor(first.message.id);if(!answer)return undefined;
  const lines=[`${project}:`];
  if(facts.codename.length){const prior=facts.codename[0].value;const current=facts.codename.at(-1)!.value;lines.push(prior.toLowerCase()===current.toLowerCase()?`Codename: ${current}.`:`Original codename: ${prior}. Current codename: ${current}.`);}
  if(facts.format.length)lines.push(`Report format: ${facts.format.at(-1)!.value}.`);
  return {question:first.message,answer,content:lines.join(' ')};
}
