// SPDX-License-Identifier: MIT
// 진짜 SQLite(node:sqlite)를 D1 API(prepare/bind/run/all/first)로 감싼 어댑터.
//
// 용도: 메모리 D1이 schema.sql·src/sql.mjs를 '그럴듯하게' 흉내 내는 것과 별개로,
//       실제 SQLite가 같은 문장을 받아들이고 같은 결과를 내는지 대조한다(파리티 시험).
// node:sqlite가 없는 Node(<22.5)에서는 이 시험 파일이 통째로 skip된다.

import { readFileSync } from 'node:fs';

function plain(row) {
  if (!row) return row;
  const out = {};
  for (const [k, v] of Object.entries(row)) out[k] = v;
  return out;
}

export async function createSqliteD1(schemaFileUrl) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(schemaFileUrl, 'utf8'));

  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const bound = (args) => ({
        async run() {
          const info = stmt.run(...args);
          return { success: true, results: [], meta: { changes: Number(info.changes) } };
        },
        async all() {
          return { success: true, results: stmt.all(...args).map(plain), meta: { changes: 0 } };
        },
        async first(column) {
          const row = plain(stmt.get(...args));
          if (!row) return null;
          return column ? row[column] : row;
        },
      });
      return {
        bind: (...args) => bound(args),
        ...bound([]),
      };
    },
    _raw() {
      return db;
    },
  };
}
