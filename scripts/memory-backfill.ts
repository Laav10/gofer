import 'dotenv/config';
import { Store } from '../src/db.ts';
import { MemoryRetriever, OllamaEmbedder } from '../src/memory.ts';

const store=new Store();const memory=new MemoryRetriever(store,new OllamaEmbedder());
const started=performance.now();const decisionSnapshots=store.backfillDecisionSnapshots();const constraintEvents=store.backfillConstraintEvents();await memory.backfill();const status=memory.status();store.close();
console.log(JSON.stringify({elapsedMs:Math.round(performance.now()-started),decisionSnapshots,constraintEvents,...status},null,2));
if(status.warning||status.indexed.pending)process.exitCode=1;
