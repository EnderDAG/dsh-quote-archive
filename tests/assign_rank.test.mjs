/**
 * Manual attribution candidate confidence/similarity pinning tests for dsh-quote-archive.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../lib/store.js';
import { createManageRoutes, ROUTES } from '../lib/manage.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-assign-rank-'));
const dbPath = path.join(root, 'quotes.db');
const imagesDir = path.join(root, 'images');
const gid = '999002';
mkdirSync(path.join(imagesDir, gid), { recursive: true });

const pngBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const store = openStore(dbPath, { imagesDir });

function addImg(fname, speaker, content, tags = [], subjects = null) {
  writeFileSync(path.join(imagesDir, gid, fname), pngBytes);
  store.addQuote({
    group: gid,
    speaker,
    content,
    imagePath: `${gid}/${fname}`,
    tags,
  });
  if (subjects) {
    store.setSubjects(gid, [fname], subjects, 'replace');
  }
}

// Seed people with different quote counts so default sort puts high-count "路人甲" #1
for (let i = 1; i <= 5; i += 1) {
  addImg(`seed_top_${i}.png`, '投稿人', `路人语录${i}`, [], [{ user_id: '10006', name: '高产路人' }]);
}
addImg('seed_1.png', '投稿人', '语录1', [], [{ user_id: '10001', name: '淋雨侠变成落汤老鼠了' }]);
addImg('seed_2.png', '投稿人', '语录2', [], [{ user_id: '10002', name: '你群第一璀璨璧' }]);
addImg('seed_3.png', '投稿人', '语录3', [], [{ user_id: '10003', name: '墓酒' }]);
addImg('seed_4.png', '投稿人', '语录4', [], [{ user_id: '10004', name: '小明' }]);
addImg('seed_5.png', '投稿人', '语录5', [], [{ user_id: '10005', name: '小明的朋友' }]);
addImg('seed_5b.png', '投稿人', '语录5b', [], [{ user_id: '10005', name: '小明的朋友' }]);

// Confirm alias "星坠" -> 10002
store.upsertAlias({ groupId: gid, aliasName: '星坠', targetUserId: '10002', source: 'manual', confidence: 1 });

// Unassigned quotes to manually attribute:
addImg('q_typo.png', 'LV100 王者 淋雨侠变成落汤老疯了', '难绷发言', ['群聊']);
addImg('q_alias.png', '星坠', '大车碾小马', ['象棋']);
addImg('q_multi.png', '小明、墓酒', '双人互怼', ['互怼']);
addImg('q_tag.png', '投稿人', '墓酒\n卧槽', ['墓酒', '整活']);

const routes = createManageRoutes({
  getStore: () => store,
  getChannel: () => null,
  getConfig: () => ({}),
  getLastSync: () => null,
});
const apiRoute = routes.find((r) => r.path === ROUTES.api);

async function apiGet(route) {
  const req = {
    method: 'GET',
    url: `${ROUTES.api}/${route}`,
    headers: { host: '127.0.0.1:2759' },
    socket: { remoteAddress: '127.0.0.1' },
    on() {
      return this;
    },
    destroy() {},
  };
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

// 0. Default order puts highest quote_count ("高产路人" 10006) first
const base = await apiGet(`identity/list?group_id=${gid}&page=1&page_size=60`);
assert.equal(base.items[0].person_id, '10006');

// 1. OCR typo pins 10001 to #1
const rTypo = await apiGet(`identity/list?group_id=${gid}&quote_names=q_typo.png`);
assert.equal(rTypo.items[0].person_id, '10001');
assert.equal(rTypo.items[0].recommended, true);
assert.ok(rTypo.items[0].match_score >= 0.7);

// 2. Confirmed alias pins 10002 to #1 with alias source
const rAlias = await apiGet(`identity/list?group_id=${gid}&quote_names=q_alias.png`);
assert.equal(rAlias.items[0].person_id, '10002');
assert.equal(rAlias.items[0].match_source, 'alias');
assert.ok(rAlias.items[0].match_score >= 0.95);

// 3. Multi-speaker pins BOTH 10003 and 10004 to top 2
const rMulti = await apiGet(`identity/list?group_id=${gid}&quote_names=q_multi.png`);
const top2 = new Set([rMulti.items[0].person_id, rMulti.items[1].person_id]);
assert.deepEqual(top2, new Set(['10003', '10004']));

// 4. Tag/text fallback pins 10003 to #1
const rTag = await apiGet(`identity/list?group_id=${gid}&quote_names=q_tag.png`);
assert.equal(rTag.items[0].person_id, '10003');
assert.equal(rTag.items[0].recommended, true);

// 5. Hint name pins fuzzy match 10001 to #1
const rHint = await apiGet(`identity/list?group_id=${gid}&hint_name=${encodeURIComponent('落汤老疯')}`);
assert.equal(rHint.items[0].person_id, '10001');
assert.equal(rHint.items[0].recommended, true);

// 6. Search query q="小明" ranks exact "小明" (10004, 1 quote) above "小明的朋友" (10005, 2 quotes)
const rQuery = await apiGet(`identity/list?group_id=${gid}&q=${encodeURIComponent('小明')}`);
assert.equal(rQuery.items[0].person_id, '10004');
assert.equal(rQuery.items[1].person_id, '10005');

// 7. Real-world unordered char-bag overlap ("药小枚" <-> "小补药") + historical manual attribution
addImg('seed_yao.png', '投稿人', '语录药', [], [{ user_id: '10007', name: '小补药' }]);
store.upsertAlias({ groupId: gid, aliasName: '药夫人', targetUserId: '10007', source: 'manual', confidence: 1 });
addImg('q_yao_new.png', '药小枚', '药里穴好舒服啊', ['药小枚']);
const rYao1 = await apiGet(`identity/list?group_id=${gid}&quote_names=q_yao_new.png`);
assert.equal(rYao1.items[0].person_id, '10007');
assert.equal(rYao1.items[0].recommended, true);
assert.ok(rYao1.items[0].match_reason.includes('字形重叠'));

addImg('q_yao_hist.png', '药小枚', '强力鸡', ['药小枚'], [{ user_id: '10007', name: '药夫人' }]);
const rYao2 = await apiGet(`identity/list?group_id=${gid}&quote_names=q_yao_new.png`);
assert.equal(rYao2.items[0].person_id, '10007');
assert.equal(rYao2.items[0].match_source, 'history');
assert.ok(rYao2.items[0].match_score >= 0.93);

store.close();
console.log('assign_rank tests passed');
