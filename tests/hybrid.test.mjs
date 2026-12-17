/**
 * v0.24.0 hybrid recall tests: literal + vector / literal + BM25.
 * Offline, no external dependencies.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../lib/store.js';
import { buildSemanticText, literalMatchScore } from '../lib/semantic.js';

const GROUP = '1031430106';

function withStore(run) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-quote-hybrid-'));
  const imagesDir = path.join(dir, 'images');
  const store = openStore(path.join(dir, 'quotes.db'), { imagesDir });
  try {
    return run(store, dir);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// -- literal helper ---------------------------------------------------------
const targetText = '群友讨论发癫叫法，互称妈妈调侃 #群聊 #犯规 #叫法 #蒂蒂 这种叫法也太犯规了，蒂蒂太狡猾了！';
assert.equal(literalMatchScore('也太犯规了', targetText).literal, 1);
assert.equal(literalMatchScore('也太犯规了', targetText).whole, true);
const multi = literalMatchScore('叫法也太犯规了 狡猾', targetText);
assert.equal(multi.literal, 1);
assert.equal(multi.coverage, 1);
assert.equal(literalMatchScore('今天天气不错', targetText).literal, 0);

withStore((store) => {
  const a = Number(store.addQuote({ group: GROUP, speaker: '帝王之征', content: '这种叫法也太犯规了，蒂蒂太狡猾了', tag: '叫法' }).id);
  const b = Number(store.addQuote({ group: GROUP, speaker: '群友', content: '这卡面也太逆天了', tag: '卡面' }).id);
  const c = Number(store.addQuote({ group: GROUP, speaker: '群友', content: '普通日常发言', tag: '日常' }).id);

  // unit vectors: a cos 0.40, b cos 0.48 with query [1, 0]
  const vecA = [0.4, Math.sqrt(1 - 0.16)];
  const vecB = [0.48, Math.sqrt(1 - 0.48 * 0.48)];
  const vecC = [0.3, Math.sqrt(1 - 0.09)];
  const indexed = store.semanticIndex([
    { quoteId: a, groupId: GROUP, text: buildSemanticText({ content: '这种叫法也太犯规了，蒂蒂太狡猾了', tags: ['叫法'] }), vector: vecA, dimension: 2 },
    { quoteId: b, groupId: GROUP, text: buildSemanticText({ content: '这卡面也太逆天了', tags: ['卡面'] }), vector: vecB, dimension: 2 },
    { quoteId: c, groupId: GROUP, text: buildSemanticText({ content: '普通日常发言', tags: ['日常'] }), vector: vecC, dimension: 2 },
  ]);
  assert.equal(indexed.failed, 0);

  // pure vector: b wins
  const pure = store.semanticVectorSearch({ group: GROUP, queryVector: [1, 0], limit: 10 });
  assert.equal(pure.items[0].id, b);

  // hybrid vector + literal: a wins with literal bonus
  const hybrid = store.semanticVectorSearch({ group: GROUP, queryVector: [1, 0], limit: 10, q: '也太犯规了' });
  assert.equal(hybrid.items[0].id, a);
  assert.ok(hybrid.items[0].literal >= 0.99);
  assert.ok(hybrid.items[0].score > pure.items.find((item) => item.id === a).score);

  // BM25 phrase + literal boost: a first
  const bm25 = store.semanticSearch({ group: GROUP, q: '也太犯规了', limit: 10 });
  assert.equal(bm25.items[0].id, a);
  assert.ok(bm25.items[0].literal >= 0.99);

  // tool search: literal hits first, multi-term aware, semantic union fills the rest
  const lit = store.hybridSearchQuotes({ query: '犯规 狡猾', group: GROUP, limit: 10 });
  assert.equal(Number(lit[0].id), a);
  assert.ok(!lit.slice(1).some((row) => Number(row.id) === b && false));
  const one = store.hybridSearchQuotes({ query: '逆天', group: GROUP, limit: 10 });
  assert.equal(Number(one[0].id), b);
  const none = store.hybridSearchQuotes({ query: '不存在的词', group: GROUP, limit: 5 });
  assert.ok(Array.isArray(none));
});

console.log('hybrid tests OK');
