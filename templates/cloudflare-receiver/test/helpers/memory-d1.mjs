// SPDX-License-Identifier: MIT
// 테스트용 메모리 D1 — D1 API(prepare/bind/run/all/first)를 흉내 낸다.
//
// 왜 진짜 SQLite가 아닌가: 이 템플릿은 "npm install 없이 node --test"로 검증되어야 하므로
// 외부·실험적 모듈에 기대지 않는다. 대신 src/sql.mjs의 이름 붙은 문장을 키로 삼아
// schema.sql과 같은 의미(유니크 키, 카운트 증가, 날짜 비교)를 구현한다.
// 모르는 SQL이 들어오면 조용히 넘어가지 않고 던진다 — 문장이 바뀌면 테스트가 먼저 깨지게.

import { SQL } from '../../src/sql.mjs';

const TABLES = ['rate_scoped', 'bot_daily_counts', 'reconcile_daily', 'ip_feeds', 'rate_actors', 'receiver_heartbeats', 'receiver_heartbeat_slots', 'signal_daily_counts'];
const SIGNAL_SQL = new Set([SQL.pingSignals, SQL.bumpSignal, SQL.sumSignals, SQL.deleteSignalsBefore]);

/**
 * @param {{ withoutSignalLedger?: boolean }} options
 *   withoutSignalLedger — v0.6에서 만든 DB(신호 장부 표가 없음)를 흉내 낸다. 신호 문장만 던진다.
 */
export function createMemoryD1({ withoutSignalLedger = false, legacyQuota = false } = {}) {
  const tables = Object.fromEntries(TABLES.map((t) => [t, new Map()]));
  const calls = [];
  // 문장 하나의 '다음 한 번' 실행 전/후에 끼어들 훅 — 두 조회 사이에 수집이 들어오는 경합을
  // 재현하는 데 쓴다(rc3 사례 E). 훅은 한 번 쓰고 사라진다.
  const hooks = new Map();

  function takeHook(sql) {
    const hook = hooks.get(sql);
    if (hook) hooks.delete(sql);
    return hook;
  }

  const key = (...parts) => parts.join('\u0000');

  function execute(sql, args) {
    if (withoutSignalLedger && SIGNAL_SQL.has(sql)) {
      throw new Error('D1_ERROR: no such table: signal_daily_counts: SQLITE_ERROR');
    }
    if (legacyQuota && [SQL.reserve, SQL.markLoss, SQL.ping, SQL.getReconcile, SQL.distinctSitesOnDate].includes(sql)) {
      throw Error('missing quota tables');
    }
    switch (sql) {
      case SQL.ping:
        return [{ ok: 1 }];

      case SQL.pingSignals:
        return tables.signal_daily_counts.size ? [{ ok: 1 }] : [];

      case SQL.bumpSignal: {
        const [date_ymd, site_slug, signal] = args;
        const k = key(date_ymd, site_slug, signal);
        const row = tables.signal_daily_counts.get(k);
        if (row) row.count += 1;
        else tables.signal_daily_counts.set(k, { date_ymd, site_slug, signal, count: 1 });
        return { changes: 1 };
      }

      case SQL.sumSignals: {
        const [site_slug, from, to] = args;
        const out = new Map();
        for (const r of tables.signal_daily_counts.values()) {
          if (r.site_slug !== site_slug || r.date_ymd < from || r.date_ymd > to) continue;
          out.set(r.signal, (out.get(r.signal) || 0) + r.count);
        }
        return [...out.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([signal, count]) => ({ signal, count }));
      }

      case SQL.deleteSignalsBefore: {
        let changes = 0;
        for (const [k, r] of tables.signal_daily_counts) if (r.date_ymd < args[0]) { tables.signal_daily_counts.delete(k); changes++; }
        return { changes };
      }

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
            rate_limited_lines: 0,
            updated_at,
          });
        }
        return { changes: 1 };
      }

      case SQL.upsertReconcile: {
        const [date_ymd, site_slug, status, stale_rejected_lines, rate_limited_lines, updated_at] = args;
        // guard_incomplete_insert + guard_incomplete_close: with or without an existing closing row.
        if (status === 'complete' &&
          [...tables.rate_scoped.values()].some(r => r.date_ymd===date_ymd && r.site_slug===site_slug &&
            r.denied && !r.kind.startsWith('signal'))) throw Error('scoped_loss_requires_new_receiver');
        const k = key(date_ymd, site_slug);
        const row = tables.reconcile_daily.get(k);
        if (row) {
          row.status = status;
          row.rate_limited_lines = Math.max(Number(row.rate_limited_lines) || 0, Number(rate_limited_lines) || 0);
          row.updated_at = updated_at;
          // 기존 stale 카운트는 마감이 덮어쓰지 않는다.
        } else {
          tables.reconcile_daily.set(k, {
            date_ymd,
            site_slug,
            status,
            stale_rejected_lines,
            rate_limited_lines: Number(rate_limited_lines) || 0,
            updated_at,
          });
        }
        return { changes: 1 };
      }

      case SQL.markLoss:
      case SQL.reserve: {
        const [d, e, s, lane, kind, actor, cap, siteCap, globalCap] = args;
        function bump(date_ymd, site_slug, kind, actor, loss) {
          const k = key(date_ymd, site_slug, kind, actor);
          const r = tables.rate_scoped.get(k) || { date_ymd, site_slug, kind, actor, hits: 0, denied: 0 };
          if (loss) r.denied++;
          else r.hits++;
          tables.rate_scoped.set(k, r);
          return { kind, denied: r.denied };
        }
        if (sql === SQL.markLoss) {
          bump(d, e, s, '', true);
          return { changes: 1 };
        }
        const buckets = [
          [s, kind, actor, cap, 'actor'],
          [s, 'site:'+lane, '', siteCap, 'site'],
          ['', lane, '', globalCap, 'account'],
        ];
        for (const [site, k, a, limit, cause] of buckets) {
          if (tables.rate_scoped.get(key(d, site, k, a))?.hits >= limit) {
            return [bump(e, s, kind+'/'+cause, '', true)];
          }
        }
        return buckets.map(([site,k,a]) => bump(d,site,k,a,false));
      }
      case SQL.getReconcile: {
        const match = r => r.site_slug === args[0] && r.date_ymd >= args[1] && r.date_ymd <= args[2];
        const groups = new Map();
        for (const r of tables.rate_scoped.values()) {
          if (!match(r)) continue;
          const k = key(r.date_ymd, r.kind);
          const g = groups.get(k) || { date_ymd: r.date_ymd, kind: r.kind, hits: 0, denied: 0 };
          g.hits += r.hits;
          g.denied += r.denied;
          groups.set(k, g);
        }
        return [...tables.reconcile_daily.values(), ...groups.values()]
          .filter(r => !r.site_slug || match(r)).map(r => ({ ...r,
            old_writer: [...tables.rate_actors.values()].some(a=>a.date_ymd===r.date_ymd) }))
          .sort((a,b) => a.date_ymd.localeCompare(b.date_ymd));
      }
      case SQL.deleteScopedBefore: {
        let changes = 0;
        for (const [k,r] of tables.rate_scoped) if (r.date_ymd < args[0]) {
          tables.rate_scoped.delete(k);
          changes++;
        }
        return { changes };
      }

      case SQL.bumpHeartbeat: {
        const [date_ymd, first_seen_at, last_seen_at] = args;
        const row = tables.receiver_heartbeats.get(date_ymd);
        if (row) {
          row.last_seen_at = last_seen_at;
          row.beats += 1;
        } else {
          tables.receiver_heartbeats.set(date_ymd, { date_ymd, first_seen_at, last_seen_at, beats: 1 });
        }
        return { changes: 1 };
      }

      case SQL.bumpHeartbeatSlot: {
        const [date_ymd, slot, seen_at] = args;
        tables.receiver_heartbeat_slots.set(key(date_ymd, slot), { date_ymd, slot, seen_at });
        return { changes: 1 };
      }

      case SQL.getHeartbeats:
        return [...tables.receiver_heartbeats.values()]
          .filter((r) => r.date_ymd >= args[0] && r.date_ymd <= args[1])
          .sort((a, b) => a.date_ymd.localeCompare(b.date_ymd))
          .map((r) => ({
            date_ymd: r.date_ymd,
            first_seen_at: r.first_seen_at,
            last_seen_at: r.last_seen_at,
            // 판정에 쓰는 값 = 그날 채워진 고유 칸 수
            beats: [...tables.receiver_heartbeat_slots.values()].filter((s) => s.date_ymd === r.date_ymd).length,
          }));

      case SQL.firstHeartbeat: {
        const dates = [...tables.receiver_heartbeats.keys()].sort();
        return dates.length ? [{ first_seen: dates[0] }] : [{ first_seen: null }];
      }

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

      case SQL.sumActorExcess: {
        const limit = Number(args[0]) || 0;
        const from = args[2];
        const to = args[3];
        const out = new Map();
        for (const r of tables.rate_actors.values()) {
          if (r.date_ymd < from || r.date_ymd > to) continue;
          const excess = r.hits > limit ? r.hits - limit : 0;
          if (excess > 0) out.set(r.date_ymd, (out.get(r.date_ymd) || 0) + excess);
        }
        return [...out.entries()].map(([date_ymd, excess]) => ({ date_ymd, excess }));
      }

      case SQL.sumCountsByDateAndGroup: {
        const [site_slug, from, to] = args;
        const groups = new Map();
        for (const r of tables.bot_daily_counts.values()) {
          if (r.site_slug !== site_slug || r.date_ymd < from || r.date_ymd > to) continue;
          const k = key(r.date_ymd, r.bot_id, r.purpose, r.verification_status);
          const g = groups.get(k);
          if (g) g.count += r.count;
          else groups.set(k, {
            date_ymd: r.date_ymd,
            bot_id: r.bot_id,
            purpose: r.purpose,
            verification_status: r.verification_status,
            count: r.count,
          });
        }
        // SQLite의 GROUP BY처럼 순서를 날짜·봇으로 고정한다(결과 비교를 결정적으로).
        return [...groups.values()].sort((a, b) =>
          a.date_ymd.localeCompare(b.date_ymd) || String(a.bot_id).localeCompare(String(b.bot_id)));
      }

      case SQL.sumCountsByDate: {
        const [site_slug, from, to] = args;
        const groups = new Map();
        for (const r of tables.bot_daily_counts.values()) {
          if (r.site_slug !== site_slug || r.date_ymd < from || r.date_ymd > to) continue;
          groups.set(r.date_ymd, (groups.get(r.date_ymd) || 0) + r.count);
        }
        return [...groups.entries()].map(([date_ymd, count]) => ({ date_ymd, count }));
      }

      case SQL.distinctSitesOnDate: {
        const date = args[0];
        const sites = new Set();
        for (const r of tables.bot_daily_counts.values()) if (r.date_ymd === date) sites.add(r.site_slug);
        for (const r of tables.reconcile_daily.values()) if (r.date_ymd === date) sites.add(r.site_slug);
        for (const r of tables.rate_scoped.values()) {
          if (r.date_ymd === date && r.site_slug && r.denied && !r.kind.startsWith('signal')) sites.add(r.site_slug);
        }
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

      case SQL.deleteHeartbeatsBefore: {
        let changes = 0;
        for (const [k, r] of tables.receiver_heartbeats) if (r.date_ymd < args[0]) { tables.receiver_heartbeats.delete(k); changes++; }
        return { changes };
      }

      case SQL.deleteHeartbeatSlotsBefore: {
        let changes = 0;
        for (const [k, r] of tables.receiver_heartbeat_slots) if (r.date_ymd < args[0]) { tables.receiver_heartbeat_slots.delete(k); changes++; }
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
        const hook = takeHook(sql);
        if (hook && hook.when === 'before') await hook.run();
        const out = execute(sql, bound);
        if (hook && hook.when === 'after') await hook.run();
        const changes = typeof out === 'object' && !Array.isArray(out) ? out.changes : 0;
        return { success: true, results: [], meta: { changes } };
      },
      async all() {
        const hook = takeHook(sql);
        if (hook && hook.when === 'before') await hook.run();
        const out = execute(sql, bound);
        const results = Array.isArray(out) ? out : [];
        // 'after'는 결과 스냅샷을 만든 뒤에 실행된다 — 조회와 다음 조회 사이에 커밋된 저장을 흉내 낸다.
        if (hook && hook.when === 'after') await hook.run();
        return { success: true, results, meta: { changes: 0 } };
      },
      async first(column) {
        const hook = takeHook(sql);
        if (hook && hook.when === 'before') await hook.run();
        const out = execute(sql, bound);
        if (hook && hook.when === 'after') await hook.run();
        const row = Array.isArray(out) ? out[0] : null;
        if (!row) return null;
        return column ? row[column] : row;
      },
    };
    return statement;
  }

  return {
    prepare,
    _migrateQuota() {
      if (!legacyQuota) return;
      for (const {date_ymd, site_slug, rate_limited_lines} of tables.reconcile_daily.values()) {
        if (!rate_limited_lines) continue;
        tables.rate_scoped.set(key(date_ymd,site_slug,'legacy',''), {
          date_ymd, site_slug, kind:'legacy', actor:'', hits:0, denied:rate_limited_lines,
        });
      }
      legacyQuota = false;
    },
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
    /**
     * 다음 한 번의 `sql` 실행 전(when='before') 또는 후(when='after')에 fn을 끼워 넣는다.
     * 경합 재현용 — 'after'는 그 조회의 결과를 이미 만든 뒤이므로, 두 번째 조회가 있었다면
     * 새 행을 보게 되는 순간을 흉내 낸다.
     */
    _hookOnce(sql, when, fn) {
      if (when !== 'before' && when !== 'after') throw new Error(`unknown hook timing: ${when}`);
      hooks.set(sql, { when, run: fn });
    },
  };
}
