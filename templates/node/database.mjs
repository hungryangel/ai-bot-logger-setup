// SPDX-License-Identifier: MIT
// Two separate files, using exactly the schemas used on D1. No raw event table.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, openSync, closeSync, constants, fstatSync } from 'node:fs';

const schemas={
  bots:new URL('../cloudflare-receiver/schema.sql',import.meta.url),
  referrals:new URL('../referral/schema.sql',import.meta.url),
};
export function database(kind,path=':memory:') {
  if (!Object.hasOwn(schemas,kind)) throw Error('unknown_store');
  if (path!==':memory:') {
    const fd=openSync(path,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW,0o600);
    try {
      const stat=fstatSync(fd);
      if (!stat.isFile() || stat.nlink!==1 || (process.platform!=='win32' && (stat.mode&0o077))) throw Error('unsafe_database');
    } finally { closeSync(fd); }
  }
  const sql=new DatabaseSync(path);
  try {
    sql.exec('PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE;');
    sql.exec(readFileSync(schemas[kind],'utf8'));
    sql.exec('COMMIT');
  } catch (e) { sql.close(); throw e; }
  return {
    prepare(source) {
      const stmt=sql.prepare(source);
      const bind=(...args)=>({
        async run() {
          const {changes}=stmt.run(...args);
          return {success:true,meta:{changes:Number(changes)}};
        },
        async all() { return {success:true,results:stmt.all(...args).map(row=>({...row}))}; },
        async first(key) {
          const row=stmt.get(...args);
          return row ? (key===undefined?{...row}:row[key]) : null;
        },
      });
      return { bind,...bind() };
    },
    close(){ sql.close(); },
  };
}
