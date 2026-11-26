import 'dotenv/config';

const base=process.env.SMOKE_BASE_URL||'http://localhost:3001';
if(!process.env.TAVILY_API_KEY){console.error('SKIPPED: set TAVILY_API_KEY in .env, start Ollama and the app, then run npm run smoke:live.');process.exit(2);}
const start=performance.now(); const response=await fetch(`${base}/api/chat`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:'What is the current Node.js LTS release? Cite a source.',timezone:'Asia/Muscat'})});
if(!response.ok||!response.body)throw new Error(`HTTP ${response.status}`);
const reader=response.body.getReader(); const decoder=new TextDecoder(); let buffer='';let firstText:number|undefined;let searchDone:number|undefined;let done:any;let error:string|undefined;
while(true){const chunk=await reader.read();if(chunk.done)break;buffer+=decoder.decode(chunk.value,{stream:true});let i;while((i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);if(!line)continue;const event=JSON.parse(line);if(event.type==='progress'&&event.message.startsWith('Found '))searchDone=Math.round(performance.now()-start);if(event.type==='text'&&firstText===undefined)firstText=Math.round(performance.now()-start);if(event.type==='done')done=event;if(event.type==='error')error=event.message;}}
if(error)throw new Error(error);if(!done||!done.message.sources.length)throw new Error('No completed sourced answer');
if(!/\[\d+\]/.test(done.message.content))throw new Error('The live answer did not include a citation marker');
console.log(JSON.stringify({searchMs:searchDone,modelToFirstTextMs:searchDone!==undefined&&firstText!==undefined?firstText-searchDone:undefined,firstTextMs:firstText,totalMs:Math.round(performance.now()-start),answer:done.message.content,sources:done.message.sources.map((s:any)=>s.url)},null,2));
