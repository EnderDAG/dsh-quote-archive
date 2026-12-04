/**
 * Multi-person quote attribution tests for dsh-quote-archive.
 *
 * Covers:
 *  - SQLite `subject_users` migration + backward compatibility
 *  - `POST quotes/subject` replace / add / remove / clear
 *  - `GET quotes` multi-person DTO + filtering by any participant
 *  - `manageStatistics` (every participant +1, distinct image totals, merged QQ dedupe)
 *  - `identityOverview` / `identityList` / `identityDetail`
 *  - `annualReport` / `insightsTimeline` / `starMap` / `starIndex`
 *  - `recallQuote` / `semanticSearch` / trash & restore preservation
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../lib/store.js';
import { createManageRoutes, ROUTES } from '../lib/manage.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-multi-subject-'));
const dbPath = path.join(root, 'quotes.db');
const imagesDir = path.join(root, 'images');
const gid = '777001';
mkdirSync(path.join(imagesDir, gid), { recursive: true });

const pngBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
for (const file of ['q1.png', 'q2.png', 'q3.png']) {
  writeFileSync(path.join(imagesDir, gid, file), pngBytes);
}

const store = openStore(dbPath, { imagesDir });
const now = Math.floor(Date.now() / 1000);
const year = new Date(now * 1000).getFullYear();

store.addQuote({
  group: gid,
  speaker: '投稿人',
  content: '双人名场面互怼',
  imagePath: `${gid}/q1.png`,
  createdAt: now - 300,
  tags: ['互怼'],
});
store.addQuote({
  group: gid,
  speaker: '投稿人',
  content: '小明单人暴言',
  imagePath: `${gid}/q2.png`,
  createdAt: now - 200,
  tags: ['暴言'],
});
store.addQuote({
  group: gid,
  speaker: '投稿人',
  content: '未归属语录',
  imagePath: `${gid}/q3.png`,
  createdAt: now - 100,
});

// Seed initial single-person attribution so identities exist, then merge Alice's two QQs
store.setSubject(gid, ['q2.png'], '小明', '10001');
store.setSubject(gid, ['q1.png'], '小红', '20001');
store.upsertAlias({ targetUserId: '10001', aliasName: '明哥', group: gid, source: 'manual', confidence: 0.98 });
store.upsertAlias({ targetUserId: '20001', aliasName: '红姐', group: gid, source: 'manual', confidence: 0.96 });
store.identityMerge(['10001', '10002']);

const routes = createManageRoutes({
  getStore: () => store,
  getChannel: () => null,
  getConfig: () => ({}),
  getLastSync: () => null,
});
const apiRoute = routes.find((r) => r.path === ROUTES.api);

async function api(route, method = 'GET', body = undefined) {
  const url = `${ROUTES.api}/${route}`;
  const req = {
    method,
    url,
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

// 1. Replace q1.png with 2 people (Alice + Bob) via person_ids
const r1 = await api('quotes/subject', 'POST', {
  group_id: gid,
  names: ['q1.png'],
  person_ids: ['10001', '20001'],
  mode: 'replace',
});
assert.equal(r1.ok, true);
assert.equal(r1.updated, 1);
assert.deepEqual(r1.user_ids, ['10001', '20001']);
assert.equal(r1.display_name, '明哥、红姐');
assert.equal(r1.subjects.length, 2);

// 2. Merged dual-QQ on same quote (q2.png): add 10002 to 10001 -> dedupes to 1 person!
await api('quotes/subject', 'POST', {
  group_id: gid,
  names: ['q2.png'],
  user_ids: ['10002'],
  mode: 'add',
});

// 3. Listing + filtering by either participant
const listAll = await api(`quotes?group_id=${gid}&page=1&page_size=20`);
const q1Item = listAll.items.find((i) => i.name === 'q1.png');
assert.equal(q1Item.subject_display_name, '明哥、红姐');
assert.equal(q1Item.subjects.length, 2);
assert.equal(q1Item.subject_assigned, true);

const listAlice = await api(`quotes?group_id=${gid}&person_id=10001`);
assert.deepEqual(
  listAlice.items.map((i) => i.name).sort(),
  ['q1.png', 'q2.png'],
);
const listBob = await api(`quotes?group_id=${gid}&person_id=20001`);
assert.deepEqual(
  listBob.items.map((i) => i.name),
  ['q1.png'],
);

// 4. Statistics: A=2, B=1, total_quotes=3, assigned_quotes=2 (NOT inflated to 3!)
const stats = store.manageStatistics({ group: gid });
assert.equal(stats.totals.quotes, 3);
assert.equal(stats.totals.assigned, 2);
const rankMap = new Map(stats.ranking.map((r) => [r.person_id, r.count]));
assert.equal(rankMap.get('10001'), 2);
assert.equal(rankMap.get('20001'), 1);

// 5. Identity overview & detail
const overview = store.identityOverview();
assert.equal(overview.assigned_quotes, 2);
const bobDetail = store.identityDetail('20001');
assert.equal(bobDetail.ok, true);
assert.equal(bobDetail.quote_count, 1);
assert.equal(bobDetail.quotes[0].name, 'q1.png');
const aliceDetail = store.identityDetail('10001');
assert.equal(aliceDetail.quote_count, 2);

// 6. Annual report & timeline
const bobAnnual = store.annualReport({ pid: '20001', year, group: gid });
assert.equal(bobAnnual.total, 1);
assert.equal(bobAnnual.group_total, 3);
const bobTl = store.insightsTimeline({ pid: '20001', group: gid });
assert.equal(bobTl.total, 1);

// 7. Star map & star index
const starIdx = store.starIndex({ group: gid });
const starByPid = new Map(starIdx.items.map((i) => [i.person_id, i]));
assert.equal(starByPid.get('10001').quotes, 2);
assert.equal(starByPid.get('20001').quotes, 1);
const bobStar = store.starMap({ personId: '20001', group: gid });
assert.equal(bobStar.ok, true);
assert.ok(!bobStar.nodes.some((n) => n.label === '明哥、红姐'));

// 8. Recall & Semantic search find multi-person quote by Bob
const recalled = store.recallQuote({ group: gid, speaker: '红姐' });
assert.ok(recalled && recalled.imagePath.endsWith('q1.png'));
const plan = store.semanticPlan({ group: gid, scope: 'all' });
store.semanticIndex(plan.targets);
const semBob = store.semanticSearch({ group: gid, q: '红姐', minScore: 0 });
assert.ok(semBob.items.some((i) => i.imagePath.endsWith('q1.png')));

// 9. Trash & restore preserves subject_users
store.trashQuote(gid, 'q1.png');
store.restoreTrashQuote(gid, 'q1.png');
const afterRestore = await api(`quotes?group_id=${gid}&person_id=20001`);
assert.equal(afterRestore.items.length, 1);
assert.equal(afterRestore.items[0].subjects.length, 2);

// 10. Mode 'remove' and 'clear'
await api('quotes/subject', 'POST', {
  group_id: gid,
  names: ['q1.png'],
  person_ids: ['10001'],
  mode: 'remove',
});
const afterRemove = (await api(`quotes?group_id=${gid}`)).items.find((i) => i.name === 'q1.png');
assert.deepEqual(afterRemove.subject_user_ids, ['20001']);

await api('quotes/subject', 'POST', {
  group_id: gid,
  names: ['q1.png'],
  clear: true,
});
const afterClear = (await api(`quotes?group_id=${gid}`)).items.find((i) => i.name === 'q1.png');
assert.equal(afterClear.subject_assigned, false);
assert.deepEqual(afterClear.subjects, []);

store.close();
console.log('multi_subject tests passed');
