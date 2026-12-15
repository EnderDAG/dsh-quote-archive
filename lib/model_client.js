/**
 * OpenAI-compatible embedding & vision (semantic) model client for dsh-quote-archive.
 *
 * Uses built-in Node fetch with zero external dependencies. When both embedding
 * and semantic modes stay on `auto`, the plugin keeps its offline local BM25
 * behaviour. When a user configures a custom OpenAI-compatible endpoint for
 * either (or both), the runner and semantic search route through this module.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const VALID_MODEL_MODES = new Set(['auto', 'custom']);

export const DEFAULT_MODEL_CONFIG = Object.freeze({
  embedding: Object.freeze({
    mode: 'auto',
    provider_id: '',
    base_url: '',
    api_key: '',
    model: '',
    dimension: 0,
    detected_dimension: 0,
    timeout: 45,
  }),
  semantic: Object.freeze({
    mode: 'auto',
    provider_id: '',
    base_url: '',
    api_key: '',
    model: '',
    timeout: 60,
  }),
});

export const SEMANTIC_SYSTEM_PROMPT =
  '你是群友语录整理助手。请根据聊天截图输出严格的 JSON 对象，不要附加 markdown 代码块或额外解释。';

export const SEMANTIC_USER_PROMPT =
  '请仔细阅读这张群聊语录截图，输出严格 JSON 对象，字段如下：\n' +
  '{\n' +
  '  "caption": "一句简洁中文概括这条语录的梗或核心意思（不超过80字）",\n' +
  '  "visible_text": "图中可读出的主要聊天正文（保留原话，忽略时间/电量/状态栏）",\n' +
  '  "speaker": "主要发言人的群昵称或名片（忽略 LV 等级、群头衔、管理徽章；无法辨认填空字符串）",\n' +
  '  "speakers": ["图中所有参与发言的昵称数组，按主要程度排序，最多6个"],\n' +
  '  "tone": "语气词，如 吐槽/发癫/阴阳/自嘲/炫耀/破防/科普/闲聊",\n' +
  '  "tags": ["3到6个简短中文标签，不带#号"]\n' +
  '}';

export function maskSecret(secret) {
  const raw = String(secret ?? '').trim();
  if (!raw) return '';
  if (raw.length <= 8) return '*'.repeat(raw.length);
  return `${raw.slice(0, 4)}...${raw.slice(-4)}`;
}

function clampInt(value, fallback, low, high) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(low, Math.min(high, Math.trunc(num)));
}

export function normalizeBaseUrl(url) {
  return String(url ?? '').trim().replace(/\/+$/, '');
}

export function validateHttpUrl(url, label) {
  const clean = normalizeBaseUrl(url);
  if (!clean) throw new Error(`${label}的接口地址（Base URL）不能为空`);
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error(`${label}的接口地址格式无效，需以 http:// 或 https:// 开头`);
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.host) {
    throw new Error(`${label}的接口地址格式无效，需以 http:// 或 https:// 开头`);
  }
  return clean;
}

export function openaiEndpoint(baseUrl, suffix) {
  const clean = normalizeBaseUrl(baseUrl);
  const target = '/' + String(suffix ?? '').replace(/^\/+/, '');
  if (clean.toLowerCase().endsWith(target.toLowerCase())) return clean;
  return clean + target;
}

export function hostTag(baseUrl) {
  try {
    return new URL(normalizeBaseUrl(baseUrl)).host || 'custom';
  } catch {
    return 'custom';
  }
}

export function normalizeModelConfig(raw, existing = DEFAULT_MODEL_CONFIG, { validate = false } = {}) {
  const base = existing && typeof existing === 'object' ? existing : DEFAULT_MODEL_CONFIG;
  const input = raw && typeof raw === 'object' ? raw : {};

  function normSection(key, defaults, isEmbed) {
    const prev = base[key] && typeof base[key] === 'object' ? base[key] : {};
    const inc = input[key] && typeof input[key] === 'object' ? input[key] : {};
    let mode = String(inc.mode ?? prev.mode ?? defaults.mode ?? 'auto').trim().toLowerCase();
    if (!VALID_MODEL_MODES.has(mode)) {
      if (validate) throw new Error(`无效的 ${key} 模式：${mode}`);
      mode = 'auto';
    }
    const baseUrl = normalizeBaseUrl(inc.base_url ?? prev.base_url ?? '').slice(0, 400);
    const model = String(inc.model ?? prev.model ?? '').trim().slice(0, 200);
    const clearKey = Boolean(inc.clear_api_key);
    let apiKey;
    if (clearKey) {
      apiKey = '';
    } else if (Object.prototype.hasOwnProperty.call(inc, 'api_key')) {
      const nextKey = String(inc.api_key ?? '').trim().slice(0, 400);
      apiKey = nextKey || String(prev.api_key ?? '').trim().slice(0, 400);
    } else {
      apiKey = String(prev.api_key ?? '').trim().slice(0, 400);
    }
    const timeout = clampInt(
      inc.timeout ?? prev.timeout ?? defaults.timeout,
      defaults.timeout,
      isEmbed ? 5 : 10,
      isEmbed ? 180 : 300,
    );

    const section = {
      mode,
      provider_id: '',
      base_url: baseUrl,
      api_key: apiKey,
      model,
      timeout,
    };

    if (isEmbed) {
      const dim = clampInt(inc.dimension ?? prev.dimension ?? 0, 0, 0, 16384);
      const prevDet = clampInt(prev.detected_dimension ?? 0, 0, 0, 16384);
      let det;
      if (Object.prototype.hasOwnProperty.call(inc, 'detected_dimension')) {
        det = clampInt(inc.detected_dimension ?? 0, 0, 0, 16384);
      } else if (
        baseUrl !== normalizeBaseUrl(prev.base_url ?? '') ||
        model !== String(prev.model ?? '').trim() ||
        dim !== clampInt(prev.dimension ?? 0, 0, 0, 16384)
      ) {
        det = 0;
      } else {
        det = prevDet;
      }
      section.dimension = dim;
      section.detected_dimension = det;
    }

    if (validate && mode === 'custom') {
      const label = isEmbed ? '向量模型' : '语义模型';
      section.base_url = validateHttpUrl(baseUrl, label);
      if (!model) throw new Error(`自定义${label}的模型名称（Model）不能为空`);
    }
    return section;
  }

  return {
    embedding: normSection('embedding', DEFAULT_MODEL_CONFIG.embedding, true),
    semantic: normSection('semantic', DEFAULT_MODEL_CONFIG.semantic, false),
  };
}

export function sanitizeModelConfig(cfg) {
  const out = {};
  for (const key of ['embedding', 'semantic']) {
    const sec = { ...(cfg?.[key] || DEFAULT_MODEL_CONFIG[key]) };
    const rawKey = String(sec.api_key ?? '').trim();
    delete sec.api_key;
    sec.has_api_key = Boolean(rawKey);
    sec.api_key_masked = maskSecret(rawKey);
    out[key] = sec;
  }
  return out;
}

export function dshModelCapabilities() {
  return {
    supports_host_provider: false,
    host_name: 'DSH',
    embedding_providers: [],
    semantic_providers: [],
    default_embedding: { id: 'local-bm25', model: 'char-ngram', dimension: 0 },
    default_semantic_provider_id: 'local-bm25',
  };
}

export function isCustomEmbeddingReady(embCfg) {
  if (!embCfg || embCfg.mode !== 'custom') return false;
  try {
    validateHttpUrl(embCfg.base_url, '向量模型');
  } catch {
    return false;
  }
  return Boolean(String(embCfg.model ?? '').trim());
}

export function isCustomSemanticReady(semCfg) {
  if (!semCfg || semCfg.mode !== 'custom') return false;
  try {
    validateHttpUrl(semCfg.base_url, '语义模型');
  } catch {
    return false;
  }
  return Boolean(String(semCfg.model ?? '').trim());
}

export function customEmbeddingSignature(embCfg) {
  if (!isCustomEmbeddingReady(embCfg)) return '';
  const dim = clampInt(embCfg.dimension || embCfg.detected_dimension || 0, 0, 0, 16384);
  return `custom:${hostTag(embCfg.base_url)}:${String(embCfg.model).trim()}:${dim}`;
}

export function normalizeVector(raw) {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('向量模型返回了空数组');
  }
  const values = raw.map((item) => Number(item));
  if (values.some((v) => !Number.isFinite(v))) {
    throw new Error('向量包含非法数值');
  }
  let sq = 0;
  for (const v of values) sq += v * v;
  const norm = Math.sqrt(sq);
  if (norm <= 0) throw new Error('向量为全零');
  return values.map((v) => v / norm);
}

export function cosineSimilarity(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || !left.length || left.length !== right.length) {
    return 0;
  }
  let sum = 0;
  for (let i = 0; i < left.length; i += 1) sum += Number(left[i]) * Number(right[i]);
  return Number.isFinite(sum) ? sum : 0;
}

export async function callOpenAICompatEmbedding(embCfg, inputText, { fetchImpl = globalThis.fetch } = {}) {
  const baseUrl = validateHttpUrl(embCfg?.base_url, '向量模型');
  const model = String(embCfg?.model ?? '').trim();
  if (!model) throw new Error('自定义向量模型的模型名称不能为空');
  const apiKey = String(embCfg?.api_key ?? '').trim();
  const timeoutMs = clampInt(embCfg?.timeout ?? 45, 45, 5, 180) * 1000;
  const configuredDim = clampInt(embCfg?.dimension ?? 0, 0, 0, 16384);

  const endpoint = openaiEndpoint(baseUrl, '/embeddings');
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;

  const body = { model, input: String(inputText ?? '') };
  if (configuredDim > 0) body.dimensions = configuredDim;

  const post = async (payload) => {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    return { status: response.status, text };
  };

  let res = await post(body);
  if (res.status === 400 && Object.prototype.hasOwnProperty.call(body, 'dimensions') && /dimension/i.test(res.text)) {
    const retryBody = { model, input: String(inputText ?? '') };
    res = await post(retryBody);
  }
  if (res.status >= 400) {
    throw new Error(`自定义向量接口返回 HTTP ${res.status}：${res.text.slice(0, 240)}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(res.text);
  } catch {
    throw new Error(`自定义向量接口返回的不是有效 JSON：${res.text.slice(0, 180)}`);
  }
  const rawVec = parsed?.data?.[0]?.embedding;
  const vector = normalizeVector(rawVec);
  if (configuredDim > 0 && vector.length !== configuredDim) {
    throw new Error(`向量维度与模型声明不一致：${vector.length} != ${configuredDim}`);
  }
  return { vector, dimension: vector.length };
}

function imageToDataUrl(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  const mime =
    ext === '.png'
      ? 'image/png'
      : ext === '.webp'
        ? 'image/webp'
        : ext === '.gif'
          ? 'image/gif'
          : ext === '.bmp'
            ? 'image/bmp'
            : 'image/jpeg';
  const buf = readFileSync(filePath);
  return `data:${mime};base64,${buf.toString('base64')}`;
}

function extractChatContent(parsed) {
  const choice = parsed?.choices?.[0];
  if (!choice) throw new Error(`自定义语义接口响应缺少 choices：${JSON.stringify(parsed).slice(0, 200)}`);
  const content = choice.message?.content ?? choice.text ?? '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((block) => (typeof block === 'string' ? block : String(block?.text ?? '')))
      .filter(Boolean)
      .join('\n');
  }
  return String(content ?? '');
}

export function parseJsonObject(text) {
  let raw = String(text ?? '').trim();
  if (raw.startsWith('```')) {
    raw = raw.replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '').trim();
  }
  try {
    const direct = JSON.parse(raw);
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) return direct;
  } catch {
    /* try regex fallback */
  }
  const match = raw.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      const extracted = JSON.parse(match[0]);
      if (extracted && typeof extracted === 'object' && !Array.isArray(extracted)) return extracted;
    } catch {
      /* fall through */
    }
  }
  throw new Error(`视觉模型未返回可解析的 JSON：${raw.slice(0, 180)}`);
}

export async function callOpenAICompatChat(
  semCfg,
  { systemPrompt = '', userPrompt = '', imagePath = '', maxTokens = 900, fetchImpl = globalThis.fetch } = {},
) {
  const baseUrl = validateHttpUrl(semCfg?.base_url, '语义模型');
  const model = String(semCfg?.model ?? '').trim();
  if (!model) throw new Error('自定义语义模型的模型名称不能为空');
  const apiKey = String(semCfg?.api_key ?? '').trim();
  const timeoutMs = clampInt(semCfg?.timeout ?? 60, 60, 10, 300) * 1000;
  const endpoint = openaiEndpoint(baseUrl, '/chat/completions');
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;

  const messages = [];
  if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
  if (imagePath) {
    const dataUrl = imageToDataUrl(imagePath);
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: userPrompt },
        { type: 'image_url', image_url: { url: dataUrl } },
      ],
    });
  } else {
    messages.push({ role: 'user', content: userPrompt });
  }

  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      messages,
      temperature: 0,
      max_tokens: maxTokens,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  if (response.status >= 400) {
    throw new Error(`自定义语义接口返回 HTTP ${response.status}：${text.slice(0, 240)}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`自定义语义接口返回的不是有效 JSON：${text.slice(0, 180)}`);
  }
  return extractChatContent(parsed);
}

export async function callOpenAICompatVision(semCfg, imagePath, { hint = '', fetchImpl = globalThis.fetch } = {}) {
  const cleanHint = String(hint ?? '').trim().slice(0, 300);
  const prompt = cleanHint
    ? `${SEMANTIC_USER_PROMPT}\n\n【维护员参考意见】\n${cleanHint}`
    : SEMANTIC_USER_PROMPT;
  const rawReply = await callOpenAICompatChat(semCfg, {
    systemPrompt: SEMANTIC_SYSTEM_PROMPT,
    userPrompt: prompt,
    imagePath,
    maxTokens: 900,
    fetchImpl,
  });
  const payload = parseJsonObject(rawReply);
  const tags = Array.isArray(payload.tags)
    ? payload.tags.map((t) => String(t ?? '').trim().replace(/^#+/, '').slice(0, 40)).filter(Boolean).slice(0, 10)
    : [];
  const speakers = Array.isArray(payload.speakers)
    ? [...new Set(payload.speakers.map((s) => String(s ?? '').trim().slice(0, 64)).filter(Boolean))].slice(0, 6)
    : [];
  let speaker = String(payload.speaker ?? '').trim().slice(0, 80);
  if (speaker && !speakers.length) speakers.push(speaker);
  else if (!speaker && speakers.length) speaker = speakers.join(' / ').slice(0, 80);
  return {
    caption: String(payload.caption ?? '').trim().slice(0, 160),
    visible_text: String(payload.visible_text ?? '').trim().slice(0, 4000),
    speaker,
    speakers,
    tone: String(payload.tone ?? '').trim().slice(0, 24),
    tags,
  };
}

export async function testModelConfig(currentCfg, { target = 'both', draft = null, fetchImpl = globalThis.fetch } = {}) {
  const effective = draft
    ? normalizeModelConfig(draft, currentCfg, { validate: true })
    : normalizeModelConfig(currentCfg, currentCfg, { validate: false });
  const want = ['embedding', 'semantic', 'both'].includes(String(target || '').trim().toLowerCase())
    ? String(target).trim().toLowerCase()
    : 'both';
  const result = { ok: true };

  if (want === 'embedding' || want === 'both') {
    const t0 = Date.now();
    const emb = effective.embedding;
    if (emb.mode === 'auto') {
      result.embedding = {
        ok: true,
        mode: 'auto',
        id: 'local-bm25',
        model: 'char-ngram',
        dimension: 0,
        latency_ms: Date.now() - t0,
        note: '当前为本地 BM25 词法索引模式（免外部模型）',
      };
    } else {
      try {
        const res = await callOpenAICompatEmbedding(emb, '语录向量模型连通性测试', { fetchImpl });
        result.embedding = {
          ok: true,
          mode: 'custom',
          id: `custom:${emb.model}`,
          model: emb.model,
          dimension: res.dimension,
          latency_ms: Date.now() - t0,
        };
      } catch (error) {
        result.ok = false;
        result.embedding = {
          ok: false,
          mode: 'custom',
          error: (error instanceof Error ? error.message : String(error)).slice(0, 300),
          latency_ms: Date.now() - t0,
        };
      }
    }
  }

  if (want === 'semantic' || want === 'both') {
    const t0 = Date.now();
    const sem = effective.semantic;
    if (sem.mode === 'auto') {
      result.semantic = {
        ok: true,
        mode: 'auto',
        id: 'local-bm25',
        model: 'local-bm25',
        preview: '本地免模型模式就绪',
        latency_ms: Date.now() - t0,
      };
    } else {
      try {
        const reply = await callOpenAICompatChat(sem, {
          userPrompt: '请仅回复 OK',
          maxTokens: 16,
          fetchImpl,
        });
        result.semantic = {
          ok: true,
          mode: 'custom',
          id: `custom:${sem.model}`,
          model: sem.model,
          preview: String(reply ?? '').trim().slice(0, 80),
          latency_ms: Date.now() - t0,
        };
      } catch (error) {
        result.ok = false;
        result.semantic = {
          ok: false,
          mode: 'custom',
          error: (error instanceof Error ? error.message : String(error)).slice(0, 300),
          latency_ms: Date.now() - t0,
        };
      }
    }
  }

  return result;
}
