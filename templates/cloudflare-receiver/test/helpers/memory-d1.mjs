// SPDX-License-Identifier: MIT
// 테스트용 메모리 D1 — D1 API(prepare/bind/run/all/first)를 흉내 낸다.
//
// 왜 진짜 SQLite가 아닌가: 이 템플릿은 "npm install 없이 node --test"로 검증되어야 하므로
// 외부·실험적 모듈에 기대지 않는다. 대신 src/sql.mjs의 이름 붙은 문장을 키로 삼아
// schema.sql과 같은 의미(유니크 키, 카운트 증가, 날짜 비교)를 구현한다.
// 모르는 SQL이 들어오면 조용히 넘어가지 않고 던진다 — 문장이 바뀌면 테스트가 먼저 깨지게.

import { SQL } from '../../src/sql.mjs';

const TABLES = ['bot_daily_counts', 'reconcile_daily', 'ip_feeds', 'rate_actors'];

export function createMemoryD1() {
  const tables = Object.fromEntries(TABLES.map((t) => [t, new Map()]));
  const calls = [];

  const key = (...parts) => parts.join('\u0000');

  function execute(sql, args) {
    switch (sql) {
      case SQL.ping:
        return [{ ok: 1 }];

      case SQL.upsertCount: {
        const [date_ymd, site_slug, bot_id, purpose, verification_status] = args;
        const k = key(date_ymd, site_slug, bot_id, purpose, verification_status);
        const row = tables.bot_daily_counts.get(k);
        if (row) row.count += 1;
        else tables.bot_daily_counts.set(k, { date_ymd, site_slug, bot_id, purpose, verification_status, count: 1 });
        return { changes: 1 };
      }

      case SQL.bumpStale: {
        const [date_ymd, site_slug, updated_at] = args;
        const k = key(date_ymd, site_slug);
        const row = tables.reconcile_daily.get(k);
        if (row) {
          row.stale_rejected_lines += 1;
          row.status = 'partial_missing';
          row.updated_at = updated_at;
        } else {
          tables.reconcile_daily.set(k, {
            date_ymd,
            site_slug,
            status: 'partial_missing',
            stale_rejected_lines: 1,
            updated_at,
          });
        }
        return { changes: 1 };
      }

      case SQL.upsertReconcile: {
        const [date_ymd, site_slug, status, stale_rejected_lines, updated_at] = args;
        const k = key(date_ymd, site_slug);
        const row = tables.reconcile_daily.get(k);
        if (row) {
          row.status = status;
          row.updated_at = updated_at;
          // 기존 stale 카운트는 마감이 덮어쓰지 않는다.
        } else {
          tables.reconcile_daily.set(k, { date_ymd, site_slug, status, stale_rejected_lines, updated_at });
        }
        return { changes: 1 };
      }

      case SQL.getReconcile:
        return [...tables.reconcile_daily.values()]
          .filter((r) => r.site_slug === args[0] && r.date_ymd >= args[1] && r.date_ymd <= args[2])
          .sort((a, b) => a.date_ymd.localeCompare(b.date_ymd))
          .map((r) => ({
            date_ymd: r.date_ymd,
            status: r.status,
            stale_rejected_lines: r.stale_rejected_lines,
            updated_at: r.updated_at,
          }));

      case SQL.getFeeds:
        return [...tables.ip_feeds.values()].map((r) => ({ ...r }));

      case SQL.putFeed: {
        const [provider, cidrs_json, fetched_at, expires_at, source] = args;
        tables.ip_feeds.set(provider, { provider, cidrs_json, fetched_at, expires_at, source });
        return { changes: 1 };
      }

      case SQL.bumpActor: {
        const [date_ymd, actor_hmac] = args;
        const k = key(date_ymd, actor_hmac);
        const row = tables.rate_actors.get(k);
        if (row) row.hits += 1;
        else tables.rate_actors.set(k, { date_ymd, actor_hmac, hits: 1 });
        return { changes: 1 };
      }

      case SQL.getActor: {
        const row = tables.rate_actors.get(key(args[0], args[1]));
        return row ? [{ hits: row.hits }] : [];
      }

      case SQL.sumCounts: {
        const [site_slug, from, to] = args;
        const groups = new Map();
        for (const r of tables.bot_daily_counts.values()) {
          if (r.site_slug !== site_slug || r.date_ymd < from || r.date_ymd > to) continue;
          const k = key(r.bot_id, r.purpose, r.verification_status);
          const g = groups.get(k);
          if (g) g.count += r.count;
          else groups.set(k, { bot_id: r.bot_id, purpose: r.purpose, verification_status: r.verification_status, count: r.count });
        }
        return [...groups.values()];
      }

      case SQL.distinctSitesOnDate: {
        const date = args[0];
        const sites = new Set();
        for (const r of tables.bot_daily_counts.values()) if (r.date_ymd === date) sites.add(r.site_slug);
        for (const r of tables.reconcile_daily.values()) if (r.date_ymd === date) sites.add(r.site_slug);
        return [...sites].map((site_slug) => ({ site_slug }));
      }

      case SQL.deleteCountsBefore: {
        let changes = 0;
        for (const [k, r] of tables.bot_daily_counts) if (r.date_ymd < args[0]) { tables.bot_daily_counts.delete(k); changes++; }
        return { changes };
      }

      case SQL.deleteReconcileBefore: {
        let changes = 0;
        for (const [k, r] of tables.reconcile_daily) if (r.date_ymd < args[0]) { tables.reconcile_daily.delete(k); changes++; }
        return { changes };
      }

      case SQL.deleteActorsBefore: {
        let changes = 0;
        for (const [k, r] of tables.rate_actors) if (r.date_ymd < args[0]) { tables.rate_actors.delete(k); changes++; }
        return { changes };
      }

      case SQL.deleteExpiredFeedsBefore: {
        let changes = 0;
        for (const [k, r] of tables.ip_feeds) {
          if (r.expires_at !== null && r.expires_at < args[0]) { tables.ip_feeds.delete(k); changes++; }
        }
        return { changes };
      }

      default:
        throw new Error(`memory-d1: 처리하지 못한 SQL입니다 — src/sql.mjs와 이 파일을 함께 고치세요.\n${sql}`);
    }
  }

  function prepare(sql) {
    calls.push(sql);
    let bound = [];
    const statement = {
      bind(...args) {
        bound = args;
        return statement;
      },
      async run() {
        const out = execute(sql, bound);
        const changes = typeof out === 'object' && !Array.isArray(out) ? out.changes : 0;
        return { success: true, results: [], meta: { changes } };
      },
      async all() {
        const out = execute(sql, bound);
        const results = Array.isArray(out) ? out : [];
        return { success: true, results, meta: { changes: 0 } };
      },
      async first(column) {
        const out = execute(sql, bound);
        const row = Array.isArray(out) ? out[0] : null;
        if (!row) return null;
        return column ? row[column] : row;
      },
    };
    return statement;
  }

  return {
    prepare,
    _rows(table) {
      if (!tables[table]) throw new Error(`unknown table ${table}`);
      return [...tables[table].values()].map((r) => ({ ...r }));
    },
    _count(table) {
      return tables[table] ? tables[table].size : 0;
    },
    _stringDump() {
      const parts = [];
      for (const t of TABLES) for (const r of tables[t].values()) for (const v of Object.values(r)) parts.push(String(v));
      return parts.join('\n');
    },
    _calls() {
      return [...calls];
    },
  };
}
