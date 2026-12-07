/**
 * dsh-quote-archive — hourly activity-weighted temporary quote pool.
 *
 * Mirrors AstrBot's `quote_temp_pool.py` algorithm and JSON contract:
 *   - Tracks per-group, per-hour speech counts in SQLite (`hourly_activity`).
 *   - Aggregates by merged person_id and smooths with freq ** 0.75 (anti-spam).
 *   - Allocates `round(size * active_ratio)` active slots (default 80%) via
 *     largest-remainder apportionment + remaining exploration slots (20%),
 *     seamlessly carrying over the previous hour right after top-of-hour and
 *     falling back to the full library during cold-start.
 *   - Provides bounded soft boost (+0..+0.06) for semantic search/recall.
 */
import { parseSubjectEntries } from './subjects.js';

export const SMOOTH_EXPONENT = 0.75;
export const MIN_CURRENT_HOUR_MSGS = 10;
export const BLENDED_REFRESH_DELTA = 3;
export const STALE_REFRESH_SECONDS = 300;
export const STALE_MSG_DELTA = 8;
export const AI_SOFT_BOOST_MAX = 0.06;

const CMD_EXACT = new Set([
  '语录',
  '维护',
  '合集',
  '周报',
  '今日语录',
  '语录帮助',
  '语录指令',
  '语录周报',
  '随机语录',
  '来点语录',
  '上传语录',
]);

const CMD_PREFIXES = [
  '抽语录',
  '语录投稿',
  '语录查',
  '语录人物',
  '语录排行',
  '语录统计',
  '年度报告',
  '限制级',
  '投稿权限',
  '戳戳冷却',
  '维护 ',
  '合集 ',
  '周报 ',
];

export function isCommandMessage(text) {
  const s = String(text ?? '').trim();
  if (!s) return false;
  if (s.startsWith('/') || s.startsWith('／')) return true;
  if (CMD_EXACT.has(s)) return true;
  return CMD_PREFIXES.some((prefix) => s.startsWith(prefix));
}

function nowSec(now) {
  const n = Number(now);
  return Number.isFinite(n) && n > 0 ? n : Date.now() / 1000;
}

export function hourBucketFor(ts) {
  return Math.floor(nowSec(ts) / 3600);
}

export function windowLabelFor(bucket, usingPrev = false, blended = false) {
  const start = new Date(Number(bucket) * 3600 * 1000);
  const end = new Date((Number(bucket) + 1) * 3600 * 1000);
  const h1 = String(start.getHours()).padStart(2, '0');
  const h2 = String(end.getHours()).padStart(2, '0');
  if (blended) return `${h1}:00–${h2}:00（融合上小时）`;
  return `${h1}:00–${h2}:00${usingPrev ? '（承接上小时）' : ''}`;
}

function sampleWithoutReplacement(items, count, rand = Math.random) {
  const arr = [...items];
  const need = Math.min(arr.length, Math.max(0, Math.trunc(count)));
  for (let i = 0; i < need; i += 1) {
    const j = i + Math.floor(rand() * (arr.length - i));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr.slice(0, need);
}

const lastPrunedBucket = new Map();

export function recordHourlyActivity(db, { groupId, userId, ts, delta = 1, keepHours = 48 } = {}) {
  const gid = String(groupId ?? '').trim();
  const uid = String(userId ?? '').trim();
  if (!gid || !uid) return 0;
  const step = Math.max(1, Math.trunc(Number(delta) || 1));
  const at = nowSec(ts);
  const bucket = hourBucketFor(at);
  db.prepare(
    'INSERT INTO hourly_activity(group_id, hour_bucket, user_id, msg_count, last_ts) ' +
      'VALUES (?, ?, ?, ?, ?) ' +
      'ON CONFLICT(group_id, hour_bucket, user_id) DO UPDATE SET ' +
      'msg_count = msg_count + excluded.msg_count, ' +
      'last_ts = MAX(last_ts, excluded.last_ts)',
  ).run(gid, bucket, uid, step, at);
  if (lastPrunedBucket.get(gid) !== bucket) {
    const cutoff = bucket - Math.max(2, Math.trunc(Number(keepHours) || 48));
    db.prepare('DELETE FROM hourly_activity WHERE group_id = ? AND hour_bucket < ?').run(gid, cutoff);
    lastPrunedBucket.set(gid, bucket);
  }
  return bucket;
}

export function loadHourlyActivity(db, groupId, hourBucket) {
  const gid = String(groupId ?? '').trim();
  if (!gid) return [];
  return db
    .prepare(
      'SELECT user_id, msg_count, last_ts FROM hourly_activity ' +
        'WHERE group_id = ? AND hour_bucket = ? AND msg_count > 0 ' +
        'ORDER BY msg_count DESC, last_ts DESC',
    )
    .all(gid, Math.trunc(Number(hourBucket) || 0))
    .map((row) => ({
      user_id: String(row.user_id ?? ''),
      msg_count: Number(row.msg_count ?? 0),
      last_ts: Number(row.last_ts ?? 0),
    }))
    .filter((row) => row.user_id);
}

function selectActivityRows(db, groupId, at) {
  const curBucket = hourBucketFor(at);
  const curRows = loadHourlyActivity(db, groupId, curBucket);
  const curTotal = curRows.reduce((sum, r) => sum + r.msg_count, 0);
  if (curTotal >= MIN_CURRENT_HOUR_MSGS) {
    return {
      sourceBucket: curBucket,
      usingPrev: false,
      blended: false,
      curTotal,
      rows: curRows.map((r) => ({ ...r, eff_count: r.msg_count })),
    };
  }
  const prevBucket = curBucket - 1;
  const prevRows = loadHourlyActivity(db, groupId, prevBucket);
  const prevTotal = prevRows.reduce((sum, r) => sum + r.msg_count, 0);
  if (curTotal === 0 && prevTotal > 0) {
    return {
      sourceBucket: prevBucket,
      usingPrev: true,
      blended: false,
      curTotal: 0,
      rows: prevRows.map((r) => ({ ...r, eff_count: r.msg_count })),
    };
  }
  if (curTotal > 0 && prevTotal > 0) {
    const carryBudget = Math.min(prevTotal, MIN_CURRENT_HOUR_MSGS - curTotal);
    const prevScale = carryBudget / prevTotal;
    const merged = new Map();
    for (const r of curRows) {
      if (!r.user_id || r.msg_count <= 0) continue;
      merged.set(r.user_id, {
        user_id: r.user_id,
        msg_count: r.msg_count,
        eff_count: r.msg_count,
        last_ts: r.last_ts,
      });
    }
    for (const r of prevRows) {
      if (!r.user_id || r.msg_count <= 0) continue;
      const existing = merged.get(r.user_id);
      if (!existing) {
        merged.set(r.user_id, {
          user_id: r.user_id,
          msg_count: r.msg_count,
          eff_count: r.msg_count * prevScale,
          last_ts: r.last_ts,
        });
      } else {
        existing.msg_count += r.msg_count;
        existing.eff_count += r.msg_count * prevScale;
        existing.last_ts = Math.max(existing.last_ts, r.last_ts);
      }
    }
    const rows = Array.from(merged.values()).sort(
      (a, b) => b.eff_count - a.eff_count || b.msg_count - a.msg_count || b.last_ts - a.last_ts,
    );
    return {
      sourceBucket: curBucket,
      usingPrev: true,
      blended: true,
      curTotal,
      rows,
    };
  }
  return {
    sourceBucket: curBucket,
    usingPrev: false,
    blended: false,
    curTotal,
    rows: curRows.map((r) => ({ ...r, eff_count: r.msg_count })),
  };
}

function allocateQuotas(weights, targetSlots) {
  const quotas = new Map(weights.map((w) => [w.person_id, 0]));
  let remaining = Math.max(0, Math.trunc(Number(targetSlots) || 0));
  if (remaining <= 0 || weights.length === 0) return quotas;
  const caps = new Map(weights.map((w) => [w.person_id, Number(w.eligible_quotes) || 0]));
  let active = weights.filter((w) => (caps.get(w.person_id) || 0) > 0);
  while (remaining > 0 && active.length > 0) {
    const wSum = active.reduce((sum, w) => sum + Number(w.raw_weight || 0), 0);
    if (wSum <= 0) break;
    const roundBudget = remaining;
    const remainders = [];
    for (const w of active) {
      const pid = w.person_id;
      const share = roundBudget * (Number(w.raw_weight) / wSum);
      const capLeft = (caps.get(pid) || 0) - (quotas.get(pid) || 0);
      const base = Math.min(capLeft, Math.floor(share));
      quotas.set(pid, (quotas.get(pid) || 0) + base);
      remaining -= base;
      if ((quotas.get(pid) || 0) < (caps.get(pid) || 0)) {
        remainders.push({ rem: share - base, rw: Number(w.raw_weight), pid });
      }
    }
    if (remaining > 0 && remainders.length > 0) {
      remainders.sort((a, b) => b.rem - a.rem || b.rw - a.rw || String(a.pid).localeCompare(String(b.pid)));
      let progress = 0;
      for (const item of remainders) {
        if (remaining <= 0) break;
        if ((quotas.get(item.pid) || 0) < (caps.get(item.pid) || 0)) {
          quotas.set(item.pid, (quotas.get(item.pid) || 0) + 1);
          remaining -= 1;
          progress += 1;
        }
      }
      if (progress === 0) break;
    } else if (remaining > 0) {
      break;
    }
    active = active.filter((w) => (quotas.get(w.person_id) || 0) < (caps.get(w.person_id) || 0));
  }
  return quotas;
}

function normalizePoolSettings(raw = {}) {
  const enabled = raw.temp_pool_enabled === undefined ? true : Boolean(raw.temp_pool_enabled);
  const sizeNum = Number(raw.temp_pool_size);
  const poolSize = Number.isFinite(sizeNum) ? Math.min(200, Math.max(5, Math.trunc(sizeNum))) : 30;
  let ratioNum = Number(raw.temp_pool_active_ratio);
  if (!Number.isFinite(ratioNum)) ratioNum = 0.8;
  if (ratioNum > 1) ratioNum /= 100;
  const activeRatio = Math.round(Math.min(1, Math.max(0, ratioNum)) * 100) / 100;
  const allowRestricted = Boolean(raw.allow_restricted);
  return { enabled, poolSize, activeRatio, allowRestricted };
}

export function loadSavedTempPool(db, groupId) {
  const gid = String(groupId ?? '').trim();
  if (!gid) return null;
  const row = db
    .prepare('SELECT hour_bucket, built_at, data FROM temp_quote_pool WHERE group_id = ?')
    .get(gid);
  if (!row) return null;
  try {
    const parsed = JSON.parse(String(row.data ?? '{}'));
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.hour_bucket === undefined) parsed.hour_bucket = Number(row.hour_bucket ?? 0);
    if (parsed.built_at === undefined) parsed.built_at = Number(row.built_at ?? 0);
    return parsed;
  } catch {
    return null;
  }
}

export function saveTempPool(db, groupId, hourBucket, builtAt, payload) {
  const gid = String(groupId ?? '').trim();
  if (!gid) return;
  db.prepare(
    'INSERT INTO temp_quote_pool(group_id, hour_bucket, built_at, data) VALUES (?, ?, ?, ?) ' +
      'ON CONFLICT(group_id) DO UPDATE SET hour_bucket = excluded.hour_bucket, built_at = excluded.built_at, data = excluded.data',
  ).run(gid, Math.trunc(hourBucket), Number(builtAt), JSON.stringify(payload || {}));
}

export function buildTempPool(db, helpers, groupId, { now, persist = true, rand = Math.random } = {}) {
  const gid = String(groupId ?? '').trim();
  const at = nowSec(now);
  const curBucket = hourBucketFor(at);
  const rawSettings = helpers.getGroupSettings(gid) || {};
  const { enabled, poolSize, activeRatio, allowRestricted } = normalizePoolSettings(rawSettings);

  const whereRestricted = allowRestricted ? '' : ' AND restricted = 0';
  const rows = db
    .prepare(
      `SELECT id, group_id, speaker, content, image_path, subject_user, subject_name, subject_users
         FROM quotes
        WHERE group_id = ? AND image_path <> ''${whereRestricted}`,
    )
    .all(gid);

  const merge = helpers.personMergeMap();
  const preferred = helpers.preferredNames({ group: gid });
  const preferredByPerson = helpers.preferredPersonNames({ group: gid });

  const eligible = [];
  const byName = new Map();
  const quotesByPerson = new Map();
  const personDisplay = new Map();

  for (const row of rows) {
    const name = String(row.image_path ?? '').split('/').pop() || '';
    if (!name) continue;
    const caption = String(row.content ?? '') === '[图片语录]' ? '' : String(row.content ?? '').slice(0, 60);
    const entries = parseSubjectEntries(row);
    const quoteObj = { id: Number(row.id), name, caption, entries, row };
    eligible.push(quoteObj);
    byName.set(name, quoteObj);
    const seenPids = new Set();
    for (const entry of entries) {
      if (!entry.user_id) continue;
      const pid = merge.get(entry.user_id) || entry.user_id;
      if (!pid || seenPids.has(pid)) continue;
      seenPids.add(pid);
      const list = quotesByPerson.get(pid) || [];
      list.push(quoteObj);
      quotesByPerson.set(pid, list);
      if (!personDisplay.has(pid)) {
        const label = preferredByPerson.get(pid) || preferred.get(entry.user_id) || entry.name || pid;
        personDisplay.set(pid, label);
      }
    }
  }

  const effectiveSize = Math.min(poolSize, eligible.length);
  const { sourceBucket, usingPrev, blended, curTotal, rows: activityRows } = selectActivityRows(db, gid, at);
  const totalMessages = activityRows.reduce((sum, r) => sum + r.msg_count, 0);

  const personMsgs = new Map();
  const personEff = new Map();
  for (const row of activityRows) {
    const pid = merge.get(row.user_id) || row.user_id;
    const eff = Number.isFinite(Number(row.eff_count)) ? Number(row.eff_count) : row.msg_count;
    personMsgs.set(pid, (personMsgs.get(pid) || 0) + row.msg_count);
    personEff.set(pid, (personEff.get(pid) || 0) + eff);
    if (!personDisplay.has(pid)) {
      const label = preferredByPerson.get(pid) || preferred.get(row.user_id) || pid;
      personDisplay.set(pid, label);
    }
  }

  let effTotal = 0;
  for (const v of personEff.values()) effTotal += v;

  const weightedPeople = [];
  for (const [pid, msgCount] of personMsgs.entries()) {
    const pQuotes = quotesByPerson.get(pid) || [];
    const effCount = personEff.get(pid) ?? msgCount;
    const rawWeight = pQuotes.length > 0 && effCount > 0 ? effCount ** SMOOTH_EXPONENT : 0;
    weightedPeople.push({
      person_id: pid,
      pid,
      display_name: personDisplay.get(pid) || pid,
      avatar_sha: '',
      msg_count: msgCount,
      eff_count: effCount,
      raw_share: effTotal > 0 ? Math.round((effCount / effTotal) * 10000) / 10000 : 0,
      raw_weight: rawWeight,
      weight: 0,
      eligible_quotes: pQuotes.length,
      quota: 0,
    });
  }
  weightedPeople.sort(
    (a, b) =>
      b.eff_count - a.eff_count ||
      b.msg_count - a.msg_count ||
      b.eligible_quotes - a.eligible_quotes ||
      String(a.person_id).localeCompare(String(b.person_id)),
  );

  const eligibleActive = weightedPeople.filter((w) => w.eligible_quotes > 0);
  const weightSum = eligibleActive.reduce((sum, w) => sum + w.raw_weight, 0);
  for (const w of eligibleActive) {
    w.weight = weightSum > 0 ? Math.round((w.raw_weight / weightSum) * 10000) / 10000 : 0;
  }

  const fallback = eligibleActive.length === 0 || totalMessages <= 0 || effectiveSize <= 0;
  const pickedItems = [];
  const pickedNames = new Set();

  if (!fallback && activeRatio > 0) {
    let activeTarget = Math.round(effectiveSize * activeRatio);
    if (activeTarget <= 0 && effectiveSize > 0) activeTarget = 1;
    const quotas = allocateQuotas(eligibleActive, activeTarget);
    for (const w of eligibleActive) {
      const need = quotas.get(w.person_id) || 0;
      w.quota = need;
      if (need <= 0) continue;
      const candidates = (quotesByPerson.get(w.person_id) || []).filter((q) => !pickedNames.has(q.name));
      const chosen = sampleWithoutReplacement(candidates, need, rand);
      w.quota = chosen.length;
      for (const q of chosen) {
        pickedNames.add(q.name);
        pickedItems.push({
          id: q.id,
          name: q.name,
          source: 'active',
          person_id: w.person_id,
          display_name: w.display_name,
          caption: q.caption,
        });
      }
    }
  }

  const activeSlots = pickedItems.length;
  const exploreNeed = Math.max(0, effectiveSize - activeSlots);
  if (exploreNeed > 0) {
    const leftover = eligible.filter((q) => !pickedNames.has(q.name));
    const chosenExplore = sampleWithoutReplacement(leftover, exploreNeed, rand);
    for (const q of chosenExplore) {
      pickedNames.add(q.name);
      const first = q.entries[0];
      const firstPid = first?.user_id ? merge.get(first.user_id) || first.user_id : '';
      const firstName =
        (firstPid && personDisplay.get(firstPid)) || first?.name || String(q.row.subject_name ?? '');
      pickedItems.push({
        id: q.id,
        name: q.name,
        source: 'explore',
        person_id: firstPid,
        display_name: firstName,
        caption: q.caption,
      });
    }
  }

  const weightsOut = weightedPeople.slice(0, 16).map(({ raw_weight: _rw, eff_count: _ec, ...rest }) => rest);
  const payload = {
    group_id: gid,
    enabled,
    pool_size: poolSize,
    active_ratio: activeRatio,
    allow_restricted: allowRestricted,
    hour_bucket: curBucket,
    source_hour_bucket: sourceBucket,
    window_label: windowLabelFor(sourceBucket, usingPrev, blended),
    using_prev_hour: usingPrev,
    blended,
    cur_hour_messages: curTotal,
    fallback,
    built_at: at,
    total_messages: totalMessages,
    eligible_total: eligible.length,
    active_slots: activeSlots,
    explore_slots: pickedItems.length - activeSlots,
    weights: weightsOut,
    items: pickedItems,
  };
  if (persist) saveTempPool(db, gid, curBucket, at, payload);
  return payload;
}

function isSnapshotFresh(db, helpers, groupId, snap, at) {
  if (!snap || typeof snap !== 'object') return false;
  const curBucket = hourBucketFor(at);
  if (Number(snap.hour_bucket || 0) !== curBucket) return false;
  const { enabled, poolSize, activeRatio, allowRestricted } = normalizePoolSettings(
    helpers.getGroupSettings(groupId) || {},
  );
  if (Boolean(snap.enabled) !== enabled) return false;
  if (Number(snap.pool_size || 0) !== poolSize) return false;
  if (Math.abs(Number(snap.active_ratio || 0) - activeRatio) > 0.005) return false;
  if (Boolean(snap.allow_restricted) !== allowRestricted) return false;
  const age = at - Number(snap.built_at || 0);
  if (age < 0) return false;
  const { sourceBucket, usingPrev, blended, curTotal, rows } = selectActivityRows(db, groupId, at);
  const liveTotal = rows.reduce((sum, r) => sum + r.msg_count, 0);
  if (Number(snap.source_hour_bucket || 0) !== sourceBucket) return false;
  if (Boolean(snap.using_prev_hour) !== usingPrev) return false;
  if (Boolean(snap.blended) !== blended) return false;
  if (blended) {
    const prevCur = Number(snap.cur_hour_messages || 0);
    if (Math.abs(curTotal - prevCur) >= BLENDED_REFRESH_DELTA) return false;
    if (age >= STALE_REFRESH_SECONDS && curTotal !== prevCur) return false;
    return true;
  }
  if (age >= STALE_REFRESH_SECONDS && liveTotal - Number(snap.total_messages || 0) >= STALE_MSG_DELTA) {
    return false;
  }
  return true;
}

export function getTempPool(db, helpers, groupId, { now, force = false } = {}) {
  const gid = String(groupId ?? '').trim();
  const at = nowSec(now);
  if (!force) {
    const snap = loadSavedTempPool(db, gid);
    if (isSnapshotFresh(db, helpers, gid, snap, at)) return snap;
  }
  return buildTempPool(db, helpers, gid, { now: at, persist: true });
}

export function activePersonWeights(db, helpers, groupId, { now } = {}) {
  const gid = String(groupId ?? '').trim();
  if (!gid) return new Map();
  const { enabled } = normalizePoolSettings(helpers.getGroupSettings(gid) || {});
  if (!enabled) return new Map();
  const snap = getTempPool(db, helpers, gid, { now });
  if (snap.fallback) return new Map();
  const map = new Map();
  for (const row of snap.weights || []) {
    if (row && row.person_id && Number(row.weight) > 0) {
      map.set(String(row.person_id), Number(row.weight));
    }
  }
  return map;
}
