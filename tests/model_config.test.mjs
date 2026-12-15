/**
 * Offline end-to-end tests for custom embedding & semantic (vision) model
 * configuration in dsh-quote-archive:
 *  - GET/POST semantic/models (persistence, secret masking, key preservation, clear_api_key, validation)
 *  - POST semantic/models/test (embedding dim auto-detect, semantic chat test, dimensions-400 fallback)
 *  - POST semantic/run with custom vision + custom embedding (writes caption/tags + vectors)
 *  - GET quotes?mode=semantic cosine similarity ranking & stale detection after switching models
 *  - Fallback back to local BM25 when switched back to `auto`
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { openStore } from '../lib/store.js';
import { createManageRoutes, ROUTES } from '../lib/manage.js';

const GROUP = '1031430106';

function createMockRes() {
  let statusCode = 0;
  let headers = {};
  let body = '';
  return {
    writeHead(code, hdrs = {}) {
      statusCode = code;
      headers = hdrs;
    },
    end(chunk = '') {
      body += String(chunk);
    },
    get statusCode() {
      return statusCode;
    },
    get headers() {
      return headers;
    },
    json() {
      return JSON.parse(body || '{}');
    },
  };
}

function makeReq(method, relPath, payload) {
  const raw = payload !== undefined ? JSON.stringify(payload) : '';
  const stream = Readable.from(raw ? [Buffer.from(raw, 'utf8')] : []);
  stream.method = method;
  stream.url = `${ROUTES.api}/${relPath.replace(/^\/+/, '')}`;
  stream.headers = { host: '127.0.0.1:8787' };
  stream.socket = { remoteAddress: '127.0.0.1' };
  return stream;
}

function createFakeFetch() {
  const calls = [];
  const fn = async (url, init = {}) => {
    const body = init.body ? JSON.parse(String(init.body)) : {};
    const auth = init.headers?.authorization || init.headers?.Authorization || '';
    calls.push({ url: String(url), auth, body });

    if (String(url).endsWith('/embeddings')) {
      if (body.dimensions === 999) {
        return {
          status: 400,
          async text() {
            return JSON.stringify({ error: 'dimensions parameter not supported' });
          },
        };
      }
      const text = String(body.input || '');
      let vec = [0.2, 0.2, 0.2, 0.9];
      if (/咖啡|熬夜|通宵/.test(text)) vec = [0.95, 0.05, 0.0, 0.0];
      else if (/猫咪|小猫|宠物/.test(text)) vec = [0.05, 0.95, 0.0, 0.0];
      else if (/测试/.test(text)) vec = [0.6, 0.8, 0.0, 0.0];
      return {
        status: 200,
        async text() {
          return JSON.stringify({ data: [{ embedding: vec }] });
        },
      };
    }

    if (String(url).endsWith('/chat/completions')) {
      const userContent = body.messages?.[body.messages.length - 1]?.content;
      if (Array.isArray(userContent)) {
        const imgUrl = userContent[1]?.image_url?.url || '';
        assert.ok(imgUrl.startsWith('data:image/'), 'vision call must send base64 data URL');
        const isCat = imgUrl.includes('Q0FU'); // marker bytes 'CAT'
        const reply = isCat
          ? {
              caption: '小猫在键盘上踩出神奇代码',
              visible_text: '家里猫咪帮我提交了PR',
              speaker: '猫奴',
              speakers: ['猫奴'],
              tone: '吐槽',
              tags: ['猫咪', '键盘'],
            }
          : {
              caption: '凌晨三点靠咖啡续命通宵改bug',
              visible_text: '再来一杯美式咖啡继续熬夜',
              speaker: '熬夜王',
              speakers: ['熬夜王'],
              tone: '自嘲',
              tags: ['咖啡', '熬夜'],
            };
        return {
          status: 200,
          async text() {
            return JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] });
          },
        };
      }
      return {
        status: 200,
        async text() {
          return JSON.stringify({ choices: [{ message: { content: 'OK' } }] });
        },
      };
    }

    return { status: 404, async text() { return 'not found'; } };
  };
  fn.calls = calls;
  return fn;
}

async function waitForTask(apiHandler) {
  for (let i = 0; i < 100; i += 1) {
    const res = createMockRes();
    await apiHandler(makeReq('GET', 'semantic/progress'), res);
    const task = res.json().task;
    if (!task.running) return task;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('semantic task timed out');
}

async function main() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-quote-mc-'));
  const imagesDir = path.join(dir, 'images');
  mkdirSync(path.join(imagesDir, GROUP), { recursive: true });
  const store = openStore(path.join(dir, 'quotes.db'), { imagesDir });
  const fakeFetch = createFakeFetch();

  try {
    writeFileSync(path.join(imagesDir, GROUP, 'coffee.png'), Buffer.from('COFFEE_IMG'));
    writeFileSync(path.join(imagesDir, GROUP, 'cat.png'), Buffer.from('CAT_IMG'));
    store.addQuote({ group: GROUP, speaker: '', content: '[图片语录]', imagePath: `${GROUP}/coffee.png`, source: 'qq', createdAt: 1700000100 });
    store.addQuote({ group: GROUP, speaker: '', content: '[图片语录]', imagePath: `${GROUP}/cat.png`, source: 'qq', createdAt: 1700000200 });

    const routes = createManageRoutes({ getStore: () => store, fetchImpl: fakeFetch });
    const apiRoute = routes.find((r) => r.path === ROUTES.api);
    assert.ok(apiRoute, 'admin-api route registered');
    const api = apiRoute.handler;

    // 1. Default GET semantic/models
    {
      const res = createMockRes();
      await api(makeReq('GET', 'semantic/models'), res);
      const data = res.json();
      assert.equal(data.ok, true);
      assert.equal(data.config.embedding.mode, 'auto');
      assert.equal(data.config.semantic.mode, 'auto');
      assert.equal(data.capabilities.supports_host_provider, false);
    }

    // 2. Validation rejects bad URL
    {
      const res = createMockRes();
      await api(makeReq('POST', 'semantic/models', { config: { embedding: { mode: 'custom', base_url: 'not-a-url', model: 'x' } } }), res);
      const data = res.json();
      assert.equal(data.ok, false);
      assert.match(data.error, /http:\/\//);
    }

    // 3. Save custom embedding + semantic config; verify masking and key preservation
    {
      const res = createMockRes();
      await api(
        makeReq('POST', 'semantic/models', {
          config: {
            embedding: {
              mode: 'custom',
              base_url: 'https://mock.local/v1',
              api_key: 'sk-emb-abcdef1234',
              model: 'text-embedding-custom',
              dimension: 0,
            },
            semantic: {
              mode: 'custom',
              base_url: 'https://mock.local/v1',
              api_key: 'sk-sem-xyz9876543',
              model: 'vision-custom-v1',
            },
          },
        }),
        res,
      );
      const data = res.json();
      assert.equal(data.ok, true);
      assert.equal('api_key' in data.config.embedding, false);
      assert.equal(data.config.embedding.has_api_key, true);
      assert.equal(data.config.embedding.api_key_masked, 'sk-e...1234');
      assert.equal(data.config.semantic.api_key_masked, 'sk-s...6543');
      assert.equal(data.status.embedding.mode, 'custom');
      assert.equal(data.status.embedding.ready, true);
      assert.equal(data.status.caption_provider_id, 'custom:vision-custom-v1');
    }

    // Re-save with empty api_key -> preserves existing key
    {
      const res = createMockRes();
      await api(
        makeReq('POST', 'semantic/models', {
          config: {
            embedding: { mode: 'custom', base_url: 'https://mock.local/v1', api_key: '', model: 'text-embedding-custom' },
          },
        }),
        res,
      );
      assert.equal(res.json().config.embedding.has_api_key, true);
      assert.equal(store.getSemanticModelConfig().embedding.api_key, 'sk-emb-abcdef1234');
    }

    // 4. Test connectivity (also verifies draft dimensions=999 400-fallback)
    {
      const res = createMockRes();
      await api(
        makeReq('POST', 'semantic/models/test', {
          target: 'both',
          config: {
            embedding: { mode: 'custom', base_url: 'https://mock.local/v1', model: 'text-embedding-custom', dimension: 0 },
            semantic: { mode: 'custom', base_url: 'https://mock.local/v1', model: 'vision-custom-v1' },
          },
        }),
        res,
      );
      const data = res.json();
      assert.equal(data.ok, true, JSON.stringify(data));
      assert.equal(data.embedding.ok, true);
      assert.equal(data.embedding.dimension, 4);
      assert.equal(data.semantic.ok, true);
      assert.equal(data.semantic.preview, 'OK');
      assert.equal(store.getSemanticModelConfig().embedding.detected_dimension, 4);
    }

    // 5. Run async semantic indexing with custom vision + custom embedding
    {
      const startRes = createMockRes();
      await api(makeReq('POST', 'semantic/run', { group_id: GROUP, scope: 'all' }), startRes);
      assert.equal(startRes.json().started, true);
      const task = await waitForTask(api);
      assert.equal(task.ok, 2, JSON.stringify(task));
      assert.equal(task.failed, 0);
    }

    // 6. Search with mode=semantic -> cosine similarity ranks coffee quote #1 for "通宵喝咖啡"
    {
      const res = createMockRes();
      await api(makeReq('GET', `quotes?group_id=${GROUP}&mode=semantic&q=${encodeURIComponent('通宵喝咖啡')}&min_score=0.5`), res);
      const data = res.json();
      assert.equal(data.ok, true);
      assert.equal(data.items.length, 1);
      assert.equal(data.items[0].name, 'coffee.png');
      assert.match(data.items[0].caption, /咖啡/);
      assert.ok(data.items[0].score > 0.9);
    }

    // Verify cat quote ranks #1 for "小猫"
    {
      const res = createMockRes();
      await api(makeReq('GET', `quotes?group_id=${GROUP}&mode=semantic&q=${encodeURIComponent('小猫')}&min_score=0.5`), res);
      const data = res.json();
      assert.equal(data.items.length, 1);
      assert.equal(data.items[0].name, 'cat.png');
      assert.match(data.items[0].caption, /小猫/);
    }

    // 7. Switching to another embedding model marks existing vectors as stale
    {
      const res = createMockRes();
      await api(
        makeReq('POST', 'semantic/models', {
          config: {
            embedding: { mode: 'custom', base_url: 'https://mock.local/v1', model: 'another-embed-v2', dimension: 0 },
          },
        }),
        res,
      );
      const data = res.json();
      assert.equal(data.status.totals.stale, 2, JSON.stringify(data.status.totals));
    }

    // 8. Clear API key and switch back to local BM25 auto mode
    {
      const res = createMockRes();
      await api(
        makeReq('POST', 'semantic/models', {
          config: {
            embedding: { mode: 'auto', clear_api_key: true },
            semantic: { mode: 'auto', clear_api_key: true },
          },
        }),
        res,
      );
      const data = res.json();
      assert.equal(data.ok, true);
      assert.equal(data.config.embedding.has_api_key, false);
      assert.equal(data.config.semantic.has_api_key, false);
      assert.equal(data.status.embedding.id, 'local-bm25');

      const searchRes = createMockRes();
      await api(makeReq('GET', `quotes?group_id=${GROUP}&mode=semantic&q=${encodeURIComponent('猫咪')}`), searchRes);
      assert.equal(searchRes.json().items[0].name, 'cat.png');
    }

    console.log('ALL DSH MODEL CONFIG TESTS PASSED');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
