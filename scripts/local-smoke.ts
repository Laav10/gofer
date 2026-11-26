export {};
const base=process.env.SMOKE_BASE_URL||'http://localhost:3001';
const start=performance.now();
const r=await fetch(`${base}/api/chat`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:'Explain a database index in one sentence.',timezone:'Asia/Muscat'})});
if(!r.ok||!r.body)throw new Error(`HTTP ${r.status}`);
const reader=r.body.getReader(); const decoder=new TextDecoder(); let buffer=''; let firstTextMs:number|undefined; let completed:any; let error:string|undefined;
while(true){const {done,value}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});let end;while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);if(!line)continue;const event=JSON.parse(line);if(event.type==='text'&&firstTextMs===undefined)firstTextMs=Math.round(performance.now()-start);if(event.type==='done')completed=event;if(event.type==='error')error=event.message;}}
if(error)throw new Error(error);if(!completed||!firstTextMs)throw new Error('No streamed local answer');
const saved=await fetch(`${base}/api/conversations/${completed.message.conversationId}`).then(r=>r.json()) as {messages:{id:string}[]};
if(!saved.messages.some(m=>m.id===completed.message.id))throw new Error('Answer did not reload from SQLite');
console.log(JSON.stringify({firstTextMs,totalMs:Math.round(performance.now()-start),answer:completed.message.content,persisted:true},null,2));
