import 'dotenv/config';
import { backup, DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const sourcePath=resolve(process.env.DB_PATH||'./data/chat.sqlite');
const backupDir=join(dirname(sourcePath),'backups');
mkdirSync(backupDir,{recursive:true,mode:0o700});
const stamp=new Date().toISOString().replace(/[:.]/g,'-');
const destination=join(backupDir,`chat-${stamp}-${randomUUID().slice(0,8)}.sqlite`);
process.umask(0o077);
const source=new DatabaseSync(sourcePath,{readOnly:true});
try {
  await backup(source,destination);
  chmodSync(destination,0o600);
  const copy=new DatabaseSync(destination,{readOnly:true});
  try {
    const check=copy.prepare('PRAGMA quick_check').get() as Record<string,string>;
    if(Object.values(check)[0]!=='ok')throw new Error('Backup integrity check failed.');
    console.log(`Backup verified: ${destination}`);
  } finally {copy.close();}
} finally {source.close();}
