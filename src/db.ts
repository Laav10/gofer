import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { ConstraintEvent, Conversation, Message, Source } from './types.ts';
import { buildMemoryDocument, type MemoryDocument } from './memory-document.ts';
import { deriveConstraintEvents } from './temporal.ts';
import { captureDecision } from './decision.ts';
import {isPersonalRecallQuestion} from './dates.ts';

type Row = Record<string, unknown>;
export class Store {
  db: DatabaseSync;
  constructor(path = process.env.DB_PATH || './data/chat.sqlite') {
    if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY,title TEXT NOT NULL,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,role TEXT NOT NULL,content TEXT NOT NULL,created_at TEXT NOT NULL,timezone TEXT NOT NULL,sources TEXT NOT NULL DEFAULT '[]',reply_to TEXT,origin_id TEXT,status TEXT NOT NULL DEFAULT 'completed',claims TEXT NOT NULL DEFAULT '[]',recheck TEXT NOT NULL DEFAULT '[]',decision TEXT NOT NULL DEFAULT 'null',decision_recheck TEXT NOT NULL DEFAULT 'null',FOREIGN KEY(conversation_id) REFERENCES conversations(id));
      CREATE INDEX IF NOT EXISTS idx_messages_date ON messages(created_at,role);
      CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id,created_at);
      CREATE INDEX IF NOT EXISTS idx_messages_reply_to ON messages(reply_to);`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS message_embeddings(
      message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      content_hash TEXT NOT NULL, model_id TEXT NOT NULL, dimensions INTEGER,
      vector BLOB, attempts INTEGER NOT NULL DEFAULT 0, retry_at TEXT,
      last_error TEXT, updated_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_embeddings_retry ON message_embeddings(model_id,retry_at);`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS memory_documents(
      question_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      answer_id TEXT NOT NULL REFERENCES messages(id), context_question_id TEXT REFERENCES messages(id),
      text TEXT NOT NULL, content_hash TEXT NOT NULL, version INTEGER NOT NULL,
      evidence_urls TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(question_id UNINDEXED,text,tokenize='unicode61');`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS constraint_events(
      id TEXT PRIMARY KEY, decision_answer_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      source_message_id TEXT NOT NULL REFERENCES messages(id), scope TEXT NOT NULL,
      value_json TEXT NOT NULL, recorded_at TEXT NOT NULL, effective_at TEXT,
      supersedes_id TEXT, source_urls TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_constraint_decision ON constraint_events(decision_answer_id,recorded_at);
      CREATE TABLE IF NOT EXISTS constraint_event_state(decision_answer_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,fingerprint TEXT NOT NULL);`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS enrichment_jobs(
      answer_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
      retry_at TEXT, last_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_enrichment_due ON enrichment_jobs(status,retry_at);`);
    this.db.prepare("UPDATE enrichment_jobs SET status='skipped',last_error='No extractable claims in saved answer.' WHERE status='abandoned' AND last_error LIKE 'Claim extraction returned no usable items%'").run();
    if (!this.db.prepare('PRAGMA table_info(messages)').all().some(r=>r.name==='origin_id')) this.db.exec('ALTER TABLE messages ADD COLUMN origin_id TEXT');
    if (!this.db.prepare('PRAGMA table_info(messages)').all().some(r=>r.name==='status')) {
      this.db.exec("ALTER TABLE messages ADD COLUMN status TEXT NOT NULL DEFAULT 'completed'");
      this.db.prepare("UPDATE messages SET status='failed' WHERE role='assistant' AND content LIKE 'I could not complete this request.%'").run();
      this.db.prepare("UPDATE messages SET status='clarification' WHERE role='assistant' AND content='I found two possible earlier conversations. Which one did you mean?'").run();
    }
    this.db.prepare("UPDATE messages SET status='no-match' WHERE role='assistant' AND status='completed' AND content='I could not find a matching earlier question in your saved conversations.'").run();
    if (!this.db.prepare('PRAGMA table_info(messages)').all().some(r=>r.name==='claims')) this.db.exec("ALTER TABLE messages ADD COLUMN claims TEXT NOT NULL DEFAULT '[]'");
    if (!this.db.prepare('PRAGMA table_info(messages)').all().some(r=>r.name==='recheck')) this.db.exec("ALTER TABLE messages ADD COLUMN recheck TEXT NOT NULL DEFAULT '[]'");
    if (!this.db.prepare('PRAGMA table_info(messages)').all().some(r=>r.name==='decision')) this.db.exec("ALTER TABLE messages ADD COLUMN decision TEXT NOT NULL DEFAULT 'null'");
    if (!this.db.prepare('PRAGMA table_info(messages)').all().some(r=>r.name==='decision_recheck')) this.db.exec("ALTER TABLE messages ADD COLUMN decision_recheck TEXT NOT NULL DEFAULT 'null'");
  }
  close() { this.db.close(); }
  createConversation(title: string, now: string): Conversation {
    const c = { id: randomUUID(), title: title.slice(0, 64), createdAt: now };
    this.db.prepare('INSERT INTO conversations VALUES(?,?,?)').run(c.id,c.title,c.createdAt); return c;
  }
  startTurn(text:string,timezone:string,now:string,conversationId?:string):{conversation:Conversation;user:Message}|undefined {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const conversation=conversationId?this.getConversation(conversationId):this.createConversation(text,now);
      if(!conversation){this.db.exec('ROLLBACK');return undefined;}
      const user=this.addMessage({conversationId:conversation.id,role:'user',content:text,createdAt:now,timezone,sources:[]});
      this.db.exec('COMMIT');return {conversation,user};
    } catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  conversations(): Conversation[] { return this.db.prepare('SELECT id,title,created_at FROM conversations ORDER BY created_at DESC').all().map(r => ({id:r.id as string,title:r.title as string,createdAt:r.created_at as string})); }
  getConversation(id: string): Conversation | undefined { const r = this.db.prepare('SELECT * FROM conversations WHERE id=?').get(id) as Row | undefined; return r ? {id:r.id as string,title:r.title as string,createdAt:r.created_at as string} : undefined; }
  addMessage(data: Omit<Message,'id'>): Message {
    const m = { ...data, id: randomUUID() };
    this.db.prepare('INSERT INTO messages(id,conversation_id,role,content,created_at,timezone,sources,reply_to,origin_id,status,claims,recheck,decision,decision_recheck) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(m.id,m.conversationId,m.role,m.content,m.createdAt,m.timezone,JSON.stringify(m.sources),m.replyTo || null,m.originId || null,m.status||'completed',JSON.stringify(m.claims||[]),JSON.stringify(m.recheck||[]),JSON.stringify(m.decision||null),JSON.stringify(m.decisionRecheck||null));
    return m;
  }
  addAnswer(data:Omit<Message,'id'>,enrich:boolean):Message {
    this.db.exec('BEGIN IMMEDIATE');
    try{const answer=this.addMessage(data);
      if(enrich)this.db.prepare('INSERT INTO enrichment_jobs(answer_id,created_at,updated_at) VALUES(?,?,?)').run(answer.id,answer.createdAt,answer.createdAt);
      this.db.exec('COMMIT');return answer;
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  dueEnrichmentJobs(now:string,limit=5):{answerId:string;attempts:number}[]{return (this.db.prepare("SELECT answer_id,attempts FROM enrichment_jobs WHERE status IN ('pending','failed') AND attempts<5 AND (retry_at IS NULL OR retry_at<=?) ORDER BY created_at LIMIT ?").all(now,limit) as {answer_id:string;attempts:number}[]).map(r=>({answerId:r.answer_id,attempts:r.attempts}));}
  completeEnrichment(answerId:string,claims:Message['claims'],decision:Message['decision'],now:string){
    this.db.exec('BEGIN IMMEDIATE');try{
      this.db.prepare('UPDATE messages SET claims=?,decision=COALESCE(NULLIF(decision,\'null\'),?) WHERE id=? AND role=\'assistant\'').run(JSON.stringify(claims||[]),JSON.stringify(decision||null),answerId);
      this.db.prepare("UPDATE enrichment_jobs SET status='done',last_error=NULL,retry_at=NULL,updated_at=? WHERE answer_id=?").run(now,answerId);
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  failEnrichment(answerId:string,attempts:number,error:string,now:string){const delay=Math.min(300_000,Math.pow(2,Math.min(attempts,6))*5000);this.db.prepare("UPDATE enrichment_jobs SET status=?,attempts=?,retry_at=?,last_error=?,updated_at=? WHERE answer_id=?").run(attempts>=5?'abandoned':'failed',attempts,new Date(Date.parse(now)+delay).toISOString(),error.slice(0,300),now,answerId);}
  enrichmentStats(){const r=this.db.prepare("SELECT SUM(CASE WHEN status IN ('pending','failed') THEN 1 ELSE 0 END) AS pending,SUM(CASE WHEN status='abandoned' THEN 1 ELSE 0 END) AS abandoned,SUM(CASE WHEN status='skipped' THEN 1 ELSE 0 END) AS skipped FROM enrichment_jobs").get() as {pending:number|null;abandoned:number|null;skipped:number|null};return {pending:r.pending||0,abandoned:r.abandoned||0,skipped:r.skipped||0};}
  private map(r: Row): Message { return { id:r.id as string,conversationId:r.conversation_id as string,role:r.role as Message['role'],content:r.content as string,createdAt:r.created_at as string,timezone:r.timezone as string,sources:JSON.parse(r.sources as string) as Source[],claims:JSON.parse(r.claims as string),recheck:JSON.parse(r.recheck as string),decision:JSON.parse(r.decision as string)||undefined,decisionRecheck:JSON.parse(r.decision_recheck as string)||undefined,replyTo:r.reply_to as string | undefined,originId:r.origin_id as string | undefined,status:r.status as Message['status'] }; }
  messages(conversationId: string): Message[] { return this.db.prepare('SELECT * FROM messages WHERE conversation_id=? ORDER BY created_at,rowid').all(conversationId).map(r => this.map(r)); }
  allMessages():Message[] { return this.db.prepare('SELECT * FROM messages ORDER BY created_at,rowid').all().map(r=>this.map(r)); }
  userMessages(): Message[] { return this.db.prepare("SELECT m.* FROM messages m WHERE m.role='user' AND NOT EXISTS (SELECT 1 FROM messages a WHERE a.role='assistant' AND a.reply_to=m.id AND (a.origin_id IS NOT NULL OR a.status IN ('clarification','no-match'))) ORDER BY m.created_at DESC").all().map(r => this.map(r)).filter(message=>!isPersonalRecallQuestion(message.content)); }
  decisionQuestionIds(): Set<string> { return new Set(this.db.prepare("SELECT reply_to FROM messages WHERE role='assistant' AND status='completed' AND decision!='null' AND reply_to IS NOT NULL").all().map(r=>r.reply_to as string)); }
  message(id: string): Message | undefined { const r=this.db.prepare('SELECT * FROM messages WHERE id=?').get(id) as Row | undefined; return r ? this.map(r) : undefined; }
  answerFor(userId: string): Message | undefined { const r=this.db.prepare("SELECT * FROM messages WHERE role='assistant' AND status='completed' AND reply_to=? ORDER BY created_at LIMIT 1").get(userId) as Row | undefined; return r ? this.map(r) : undefined; }
  decisionAnswers(): Message[] { return this.db.prepare("SELECT * FROM messages WHERE role='assistant' AND status='completed' AND decision!='null' ORDER BY created_at DESC,rowid DESC").all().map(r=>this.map(r)); }
  backfillDecisionSnapshots():number {
    const rows=this.db.prepare("SELECT a.* FROM messages a WHERE a.role='assistant' AND a.status='completed' AND a.origin_id IS NULL AND a.decision='null' AND a.reply_to IS NOT NULL").all() as Row[];
    let count=0;this.db.exec('BEGIN IMMEDIATE');
    try{const update=this.db.prepare("UPDATE messages SET decision=? WHERE id=? AND decision='null'");
      for(const row of rows){const answer=this.map(row);const question=answer.replyTo?this.message(answer.replyTo):undefined;if(!question)continue;
        const decision=captureDecision(question.content,answer.content,answer.claims||[],question.createdAt);
        if(decision){update.run(JSON.stringify(decision),answer.id);count++;}
      }
      this.db.exec('COMMIT');return count;
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  constraintTimeline(answer:Message):ConstraintEvent[] {
    if(!answer.decision)return [];
    const events=deriveConstraintEvents(answer,this.allMessages());
    const fingerprint=createHash('sha256').update(JSON.stringify(events)).digest('hex');
    const state=this.db.prepare('SELECT fingerprint FROM constraint_event_state WHERE decision_answer_id=?').get(answer.id) as {fingerprint?:string}|undefined;
    if(state?.fingerprint!==fingerprint){
      this.db.exec('BEGIN IMMEDIATE');
      try{
        this.db.prepare('DELETE FROM constraint_events WHERE decision_answer_id=?').run(answer.id);
        const insert=this.db.prepare('INSERT INTO constraint_events(id,decision_answer_id,source_message_id,scope,value_json,recorded_at,effective_at,supersedes_id,source_urls) VALUES(?,?,?,?,?,?,?,?,?)');
        for(const event of events)insert.run(event.id,event.decisionAnswerId,event.sourceMessageId,event.scope,JSON.stringify(event.value),event.recordedAt,event.effectiveAt||null,event.supersedesId||null,JSON.stringify(event.sourceUrls));
        this.db.prepare('INSERT INTO constraint_event_state(decision_answer_id,fingerprint) VALUES(?,?) ON CONFLICT(decision_answer_id) DO UPDATE SET fingerprint=excluded.fingerprint').run(answer.id,fingerprint);
        this.db.exec('COMMIT');
      }catch(error){this.db.exec('ROLLBACK');throw error;}
    }
    return events;
  }
  backfillConstraintEvents():number {let count=0;for(const answer of this.decisionAnswers())count+=this.constraintTimeline(answer).length;return count;}
  ensureMemoryDocument(question:Message):MemoryDocument|undefined {
    const answer=this.answerFor(question.id);if(!answer)return undefined;
    const correction=/\b(actually|instead|change|changed|new budget|new region|update my)\b/i.test(question.content);
    const previousRow=this.db.prepare(`SELECT q.* FROM messages q JOIN messages a ON a.reply_to=q.id AND a.role='assistant' AND a.status='completed' AND a.origin_id IS NULL
      WHERE q.role='user' AND q.conversation_id=? AND q.created_at<? ${correction?"AND a.decision!='null'":''} ORDER BY q.created_at DESC,q.rowid DESC LIMIT 1`).get(question.conversationId,question.createdAt) as Row|undefined;
    const previous=previousRow?this.map(previousRow):undefined;
    const priorAnswer=previous?this.answerFor(previous.id):undefined;
    const document=buildMemoryDocument(question,answer,previous&&priorAnswer?{question:previous,answer:priorAnswer}:undefined);
    const existing=this.db.prepare('SELECT content_hash FROM memory_documents WHERE question_id=?').get(question.id) as {content_hash?:string}|undefined;
    const indexed=this.db.prepare('SELECT 1 FROM memory_fts WHERE question_id=?').get(question.id);
    if(existing?.content_hash===document.contentHash&&indexed)return document;
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare(`INSERT INTO memory_documents(question_id,answer_id,context_question_id,text,content_hash,version,evidence_urls,updated_at)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(question_id) DO UPDATE SET answer_id=excluded.answer_id,context_question_id=excluded.context_question_id,
        text=excluded.text,content_hash=excluded.content_hash,version=excluded.version,evidence_urls=excluded.evidence_urls,updated_at=excluded.updated_at`).run(document.questionId,document.answerId,document.contextQuestionId||null,document.text,document.contentHash,document.version,JSON.stringify(document.evidenceUrls),new Date().toISOString());
      this.db.prepare('DELETE FROM memory_fts WHERE question_id=?').run(question.id);
      this.db.prepare('INSERT INTO memory_fts(question_id,text) VALUES(?,?)').run(question.id,document.text);
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
    return document;
  }
  memoryDocument(id:string):MemoryDocument|undefined {
    const r=this.db.prepare('SELECT * FROM memory_documents WHERE question_id=?').get(id) as Row|undefined;
    return r?{questionId:r.question_id as string,answerId:r.answer_id as string,contextQuestionId:r.context_question_id as string|undefined,text:r.text as string,contentHash:r.content_hash as string,version:r.version as number,evidenceUrls:JSON.parse(r.evidence_urls as string)}:undefined;
  }
  ftsRank(terms:string[],allowedIds:string[]):{id:string;bm25:number}[] {
    if(!terms.length||!allowedIds.length)return [];
    const expression=terms.slice(0,12).map(term=>`"${term.replace(/[^a-z0-9]/gi,'')}"*`).filter(term=>term!=='""*').join(' OR ');
    if(!expression)return [];
    const placeholders=allowedIds.map(()=>'?').join(',');
    const rows=this.db.prepare(`SELECT question_id,bm25(memory_fts) AS relevance FROM memory_fts WHERE memory_fts MATCH ? AND question_id IN (${placeholders}) ORDER BY relevance LIMIT 100`).all(expression,...allowedIds) as {question_id:string;relevance:number}[];
    return rows.map(row=>({id:row.question_id,bm25:row.relevance}));
  }
  embedding(id:string): {contentHash:string;modelId:string;dimensions:number|null;vector:Uint8Array|null;attempts:number;retryAt:string|null;lastError:string|null}|undefined {
    const r=this.db.prepare('SELECT * FROM message_embeddings WHERE message_id=?').get(id) as Row|undefined;
    return r?{contentHash:r.content_hash as string,modelId:r.model_id as string,dimensions:r.dimensions as number|null,vector:r.vector as Uint8Array|null,attempts:r.attempts as number,retryAt:r.retry_at as string|null,lastError:r.last_error as string|null}:undefined;
  }
  saveEmbedding(id:string,hash:string,modelId:string,vector:Uint8Array,dimensions:number,now:string) {
    this.db.prepare(`INSERT INTO message_embeddings(message_id,content_hash,model_id,dimensions,vector,attempts,retry_at,last_error,updated_at)
      VALUES(?,?,?,?,?,0,NULL,NULL,?) ON CONFLICT(message_id) DO UPDATE SET content_hash=excluded.content_hash,model_id=excluded.model_id,
      dimensions=excluded.dimensions,vector=excluded.vector,attempts=0,retry_at=NULL,last_error=NULL,updated_at=excluded.updated_at`).run(id,hash,modelId,dimensions,vector,now);
  }
  failEmbedding(id:string,hash:string,modelId:string,attempts:number,retryAt:string,error:string,now:string) {
    this.db.prepare(`INSERT INTO message_embeddings(message_id,content_hash,model_id,dimensions,vector,attempts,retry_at,last_error,updated_at)
      VALUES(?,?,?,NULL,NULL,?,?,?,?) ON CONFLICT(message_id) DO UPDATE SET content_hash=excluded.content_hash,model_id=excluded.model_id,
      dimensions=NULL,vector=NULL,attempts=excluded.attempts,retry_at=excluded.retry_at,last_error=excluded.last_error,updated_at=excluded.updated_at`).run(id,hash,modelId,attempts,retryAt,error.slice(0,300),now);
  }
  indexableMessages():Message[] { return this.db.prepare("SELECT m.* FROM messages m JOIN messages a ON a.reply_to=m.id AND a.role='assistant' AND a.status='completed' AND a.origin_id IS NULL WHERE m.role='user' ORDER BY m.created_at,m.rowid").all().map(r=>this.map(r)); }
  embeddingStats(modelId:string) { const all=this.indexableMessages(); const ready=all.filter(m=>{const e=this.embedding(m.id);return e?.modelId===modelId&&e.contentHash===this.ensureMemoryDocument(m)?.contentHash&&!!e.vector;}).length;return {eligible:all.length,ready,pending:all.length-ready}; }
  embeddingFailure(modelId:string):string|undefined {return (this.db.prepare('SELECT last_error FROM message_embeddings WHERE model_id=? AND vector IS NULL AND last_error IS NOT NULL ORDER BY updated_at DESC LIMIT 1').get(modelId) as {last_error?:string}|undefined)?.last_error;}
}
