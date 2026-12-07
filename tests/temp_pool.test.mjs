/**
 * Hourly activity-weighted temporary quote pool tests for dsh-quote-archive.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../lib/store.js';
import { createManageRoutes, ROUTES } from '../lib/manage.js';
import { isCommandMessage } from '../lib/temp_pool.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-temp-pool-'));
const dbPath = path.join(root, 'quotes.db');
const imagesDir = path.join(root, 'images');
const gid = '888002';
mkdirSync(path.join(imagesDir, gid), { recursive: true });

const pngBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const store = openStore(dbPath, { imagesDir });
const nowSec = Math.floor(Date.now() / 1000);
const curHourStart = Math.floor(nowSec / 3600) * 3600;

function addImg(idx, content, subjects) {
  const fname = `q${idx}.png`;
  writeFileSync(path.join(imagesDir, gid, fname), pngBytes);
  store.addQuote({
    group: gid,
    speaker: '投稿人',
    content,
    imagePath: `${gid}/${fname}`,
    createdAt: curHourStart - 3600 + idx,
    tags: ['测试'],
  });
  store.setSubjects(gid, [fname], subjects, 'replace');
  return fname;
}

// 6 Alice (u1), 4 Bob (u2), 1 multi (u1+u2), 4 Charlie (u3)
for (let i = 1; i <= 6; i += 1) addImg(i, `小明测试语录${i}`, [{ user_id: '10001', name: '小明' }]);
for (let i = 7; i <= 10; i += 1) addImg(i, `小红测试语录${i}`, [{ user_id: '20001', name: '小红' }]);
addImg(11, '小明小红双人测试', [
  { user_id: '10001', name: '小明' },
  { user_id: '20001', name: '小红' },
]);
for (let i = 12; i <= 15; i += 1) addImg(i, `路人丙测试语录${i}`, [{ user_id: '30001', name: '路人丙' }]);

store.identityMerge(['10001', '10002']);

const routes = createManageRoutes({
  getStore: () => store,
  getChannel: () => null,
  getConfig: () => ({}),
  getLastSync: () => null,
});
const apiRoute = routes.find((r) => r.path === ROUTES.api);

async function api(route, method = 'GET', body = undefined) {
  const req = {
    method,
    url: `${ROUTES.api}/${route}`,
    headers: { host: '127.0.0.1:2759' },
    socket: { remoteAddress: '127.0.0.1' },
    _handlers: {},
    on(ev, fn) {
      this._handlers[ev] = fn;
      return this;
    },
    destroy() {},
  };
  if (method !== 'GET') {
    setImmediate(() => {
      if (body !== undefined && req._handlers.data) {
        req._handlers.data(Buffer.from(JSON.stringify(body)));
      }
      if (req._handlers.end) req._handlers.end();
    });
  }
  const res = {
    status: 200,
    headers: {},
    body: '',
    _resolve: null,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers || {};
    },
    end(chunk) {
      if (chunk) this.body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      if (this._resolve) this._resolve(this);
    },
  };
  const done = new Promise((resolve) => {
    res._resolve = resolve;
  });
  apiRoute.handler(req, res);
  await done;
  const parsed = JSON.parse(res.body || '{}');
  return parsed && parsed.status === 'ok' && parsed.data ? { ok: true, ...parsed.data } : parsed;
}

// 1. Save temp pool settings via admin API
const saved = await api('settings', 'POST', {
  group_id: gid,
  temp_pool_enabled: true,
  temp_pool_size: 10,
  temp_pool_active_ratio: 0.8,
});
assert.equal(saved.temp_pool_enabled, true);
assert.equal(saved.temp_pool_size, 10);
assert.equal(saved.temp_pool_active_ratio, 0.8);

// 2. Cold-start fallback
const cold = await api(`temp_pool?group_id=${gid}`);
assert.equal(cold.fallback, true);
assert.equal(cold.active_slots, 0);
assert.equal(cold.explore_slots, 10);
assert.equal(cold.items.length, 10);

// 3. Record hourly messages: Alice 30 (10001) + 10 (10002 merged) = 40, Bob 10 (20001)
store.recordActivity({ group: gid, userId: '10001', ts: curHourStart + 10, delta: 30 });
store.recordActivity({ group: gid, userId: '10002', ts: curHourStart + 20, delta: 10 });
store.recordActivity({ group: gid, userId: '20001', ts: curHourStart + 30, delta: 10 });

const fresh = await api('temp_pool/refresh', 'POST', { group_id: gid });
assert.equal(fresh.fallback, false);
assert.equal(fresh.using_prev_hour, false);
assert.equal(fresh.total_messages, 50);
assert.equal(fresh.active_slots, 8);
assert.equal(fresh.explore_slots, 2);
assert.equal(fresh.items.length, 10);
assert.equal(new Set(fresh.items.map((i) => i.name)).size, 10);

const wMap = new Map(fresh.weights.map((w) => [w.person_id, w]));
assert.equal(wMap.get('10001').msg_count, 40);
assert.equal(wMap.get('20001').msg_count, 10);
assert.ok(wMap.get('10001').weight > 0.72 && wMap.get('10001').weight < 0.76);
assert.equal(wMap.get('10001').quota, 6);
assert.equal(wMap.get('20001').quota, 2);

// 4. Pure carryover at top-of-hour with 0 messages, then smooth blend when 1..9 messages
const nextHourTs = curHourStart + 3600 + 120;
const pureCarry = store.getTempPool({ group: gid, now: nextHourTs });
assert.equal(pureCarry.using_prev_hour, true);
assert.equal(pureCarry.blended, false);
assert.equal(pureCarry.total_messages, 50);

// 2 messages in new hour -> smooth deficit-proportional blend (Charlie + previous hour Alice/Bob)
store.recordActivity({ group: gid, userId: '30001', ts: nextHourTs + 5, delta: 2 });
const blended = store.getTempPool({ group: gid, now: nextHourTs + 10 });
assert.equal(blended.using_prev_hour, true);
assert.equal(blended.blended, true);
assert.equal(blended.cur_hour_messages, 2);
assert.equal(blended.total_messages, 52);
assert.ok(blended.window_label.includes('融合上小时'));
const bwMap = new Map(blended.weights.map((w) => [w.person_id, w]));
assert.ok(bwMap.get('10001').quota > 0 && bwMap.get('30001').quota > 0);
assert.ok(bwMap.get('30001').weight < 0.35, `Charlie should not hijack blended pool: ${bwMap.get('30001').weight}`);

// 5. Switch to pure next hour once >= 10 messages arrive
store.recordActivity({ group: gid, userId: '30001', ts: nextHourTs + 20, delta: 8 });
const switched = store.getTempPool({ group: gid, now: nextHourTs + 30 });
assert.equal(switched.using_prev_hour, false);
assert.equal(switched.blended, false);
assert.equal(switched.total_messages, 10);
assert.equal(switched.active_slots, 4); // Charlie has 4 eligible quotes
assert.equal(switched.explore_slots, 6); // remaining 6 go to exploration

// 5b. Command message filtering
assert.equal(isCommandMessage('语录'), true);
assert.equal(isCommandMessage('/语录'), true);
assert.equal(isCommandMessage('抽语录3'), true);
assert.equal(isCommandMessage('/限制级 开'), true);
assert.equal(isCommandMessage('语录投稿'), true);
assert.equal(isCommandMessage('语录真搞笑'), false);
assert.equal(isCommandMessage(''), false);

// 6. recallQuote draws from temp pool cleanly
const recalled = store.recallQuote({ group: gid });
assert.ok(recalled && recalled.imagePath.startsWith(`${gid}/`));

// 7. Semantic search soft-boosts active speaker without hiding quiet speakers
const plan = store.semanticPlan({ group: gid, scope: 'all' });
store.semanticIndex(plan.targets);
const sem = store.semanticSearch({ group: gid, q: '测试', minScore: 0 });
assert.ok(sem.items.length >= 10);
assert.ok(sem.items.some((i) => i.imagePath.endsWith('q12.png'))); // quiet Charlie still present!

store.close();
console.log('temp_pool tests passed');
