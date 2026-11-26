import type { Input } from './agent.ts';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseChatInput(body:unknown):Input|undefined {
  if(!body||typeof body!=='object')return undefined;
  const value=body as Record<string,unknown>;
  if(typeof value.text!=='string'||!value.text.trim()||value.text.length>4000)return undefined;
  if(typeof value.timezone!=='string'||value.timezone.length>100)return undefined;
  try {new Intl.DateTimeFormat('en',{timeZone:value.timezone});}catch{return undefined;}
  if(value.conversationId!==undefined&&(typeof value.conversationId!=='string'||!uuid.test(value.conversationId)))return undefined;
  if(value.selectedExchangeId!==undefined&&(typeof value.selectedExchangeId!=='string'||!uuid.test(value.selectedExchangeId)))return undefined;
  return {text:value.text.trim(),timezone:value.timezone,conversationId:value.conversationId as string|undefined,selectedExchangeId:value.selectedExchangeId as string|undefined};
}
