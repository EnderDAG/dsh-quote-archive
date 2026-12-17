/**
 * dsh-quote-archive storage layer.
 *
 * A tiny quote library on top of the built-in `node:sqlite` module. No native
 * dependencies and no external packages: the plugin can be loaded from a plain
 * directory install.
 */
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  handleEmojiNotice as applyEmojiNotice,
  lookupSent as lookupSentRow,
  reactionStatistics,
  recordComment as insertComment,
  recordReaction as applyReaction,
  recordSent as insertSentQuote,
} from './reactions.js';
import {
  addCandidate as insertAliasCandidate,
  aliasesForUser as readAliasesForUser,
  cleanupSubjects as runCleanupSubjects,
  confirmCandidate as confirmAliasCandidateRow,
  countCandidates as countAliasCandidates,
  deleteAlias as removeAliasRow,
  getAlias as readAliasRow,
  learnAliasCandidates,
  listAliases as readAliasRows,
  listCandidates as readAliasCandidateRows,
  lookupAlias as resolveAlias,
  nameRatio,
  normalizeAliasKey,
  pickPreferredAlias,
  preferredName as buildPreferredName,
  preferredNameMap as buildPreferredNameMap,
  rejectCandidate as rejectAliasCandidateRow,
  upsertAlias as writeAliasRow,
} from './alias.js';
import { buildStarIndex, buildStarMap } from './star.js';
import {
  formatSubjectsForRow,
  parseSubjectEntries,
  rowMatchesSubject,
  serializeSubjectEntries,
} from './subjects.js';
import {
  AI_SOFT_BOOST_MAX,
  activePersonWeights as readActivePersonWeights,
  buildTempPool,
  getTempPool as readTempPool,
  recordHourlyActivity,
} from './temp_pool.js';
import {
  SEMANTIC_CAPTION_PROVIDER,
  SEMANTIC_PROVIDER,
  SEMANTIC_VERSION,
  buildSemanticText,
  indexDocuments as writeSemanticDocuments,
  indexStats as readSemanticStats,
  resetIndex as dropSemanticIndex,
  semanticSearch as querySemanticIndex,
  semanticVectorSearch as querySemanticVectorIndex,
  semanticSignature,
} from './semantic.js';
import {
  customEmbeddingSignature,
  isCustomEmbeddingReady,
  isCustomSemanticReady,
  normalizeBaseUrl,
  normalizeModelConfig,
  sanitizeModelConfig,
} from './model_client.js';

export const SCHEMA_VERSION = 10;

const MAX_CONTENT_LENGTH = 4000;
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 40;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS groups (
  group_id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id TEXT NOT NULL,
  message_id TEXT UNIQUE,
  speaker TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  image_path TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'local',
  restricted INTEGER NOT NULL DEFAULT 0,
  rating REAL NOT NULL DEFAULT 0,
  subject_user TEXT NOT NULL DEFAULT '',
  subject_name TEXT NOT NULL DEFAULT '',
  subject_users TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  added_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS group_settings (
  group_id TEXT PRIMARY KEY,
  data TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS trash (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id TEXT NOT NULL,
  name TEXT NOT NULL,
  image_path TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL,
  deleted_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_trash_group ON trash(group_id);

CREATE TABLE IF NOT EXISTS person_merge (
  user_id TEXT PRIMARY KEY,
  person_key TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS collections (
  collection_id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  ids TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_collections_group ON collections(group_id);

CREATE TABLE IF NOT EXISTS collab_members (
  group_id TEXT NOT NULL,
  qq TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'maintainer',
  added_by TEXT NOT NULL DEFAULT '',
  added_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, qq)
);

CREATE TABLE IF NOT EXISTS collab_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id TEXT NOT NULL,
  qq TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'maintainer',
  token TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL DEFAULT 0,
  revoked INTEGER NOT NULL DEFAULT 0,
  last_used INTEGER NOT NULL DEFAULT 0,
  use_count INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_collab_tokens_group ON collab_tokens(group_id);

CREATE TABLE IF NOT EXISTS collab_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id TEXT NOT NULL,
  actor_qq TEXT NOT NULL DEFAULT '',
  actor_name TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  ts INTEGER NOT NULL,
  undone INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_collab_audit_group ON collab_audit(group_id, id);

CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS quote_tags (
  quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (quote_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_quotes_group ON quotes(group_id);
CREATE INDEX IF NOT EXISTS idx_quotes_created ON quotes(created_at);

CREATE TABLE IF NOT EXISTS sent_quote (
  message_id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL DEFAULT '',
  filename TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sent_quote_created ON sent_quote(created_at);

CREATE TABLE IF NOT EXISTS quote_reaction (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  user_id TEXT NOT NULL DEFAULT '',
  emoji TEXT NOT NULL,
  emotion TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE(group_id, filename, user_id, emoji)
);

CREATE INDEX IF NOT EXISTS idx_quote_reaction_quote ON quote_reaction(group_id, filename);
CREATE INDEX IF NOT EXISTS idx_quote_reaction_created ON quote_reaction(created_at);

CREATE TABLE IF NOT EXISTS quote_comment (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  user_id TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'reply',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_quote_comment_quote ON quote_comment(group_id, filename);
CREATE INDEX IF NOT EXISTS idx_quote_comment_created ON quote_comment(created_at);

CREATE TABLE IF NOT EXISTS person_alias (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id TEXT NOT NULL DEFAULT '',
  alias_key TEXT NOT NULL,
  alias_name TEXT NOT NULL,
  target_user_id TEXT NOT NULL,
  person_id TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual',
  confidence REAL NOT NULL DEFAULT 0.8,
  count INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(group_id, alias_key, target_user_id)
);

CREATE INDEX IF NOT EXISTS idx_person_alias_user ON person_alias(target_user_id);
CREATE INDEX IF NOT EXISTS idx_person_alias_group ON person_alias(group_id);

CREATE TABLE IF NOT EXISTS alias_candidate (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id TEXT NOT NULL DEFAULT '',
  alias_key TEXT NOT NULL,
  alias_name TEXT NOT NULL,
  target_user_id TEXT NOT NULL,
  person_id TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  evidence TEXT NOT NULL DEFAULT '',
  confidence REAL NOT NULL DEFAULT 0.5,
  occurrences INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(group_id, alias_key, target_user_id, status)
);

CREATE INDEX IF NOT EXISTS idx_alias_candidate_status ON alias_candidate(status, created_at);
CREATE INDEX IF NOT EXISTS idx_alias_candidate_group ON alias_candidate(group_id);

CREATE TABLE IF NOT EXISTS semantic_doc (
  quote_id INTEGER PRIMARY KEY,
  group_id TEXT NOT NULL DEFAULT '',
  length INTEGER NOT NULL DEFAULT 0,
  signature TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0,
  vector TEXT NOT NULL DEFAULT '',
  dimension INTEGER NOT NULL DEFAULT 0,
  model_signature TEXT NOT NULL DEFAULT '',
  caption TEXT NOT NULL DEFAULT '',
  visible_text TEXT NOT NULL DEFAULT '',
  tone TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_semantic_doc_group ON semantic_doc(group_id);

CREATE TABLE IF NOT EXISTS semantic_term (
  term TEXT NOT NULL,
  quote_id INTEGER NOT NULL,
  tf INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY(term, quote_id)
);

CREATE INDEX IF NOT EXISTS idx_semantic_term_quote ON semantic_term(quote_id);

CREATE TABLE IF NOT EXISTS semantic_meta (
  group_id TEXT NOT NULL DEFAULT '',
  key TEXT NOT NULL,
  value TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(group_id, key)
);

CREATE TABLE IF NOT EXISTS hourly_activity (
  group_id TEXT NOT NULL,
  hour_bucket INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  msg_count INTEGER NOT NULL DEFAULT 0,
  last_ts REAL NOT NULL DEFAULT 0,
  PRIMARY KEY(group_id, hour_bucket, user_id)
);

CREATE INDEX IF NOT EXISTS idx_hourly_activity_bucket ON hourly_activity(group_id, hour_bucket);

CREATE TABLE IF NOT EXISTS temp_quote_pool (
  group_id TEXT PRIMARY KEY,
  hour_bucket INTEGER NOT NULL DEFAULT 0,
  built_at REAL NOT NULL DEFAULT 0,
  data TEXT NOT NULL DEFAULT '{}'
);

INSERT INTO meta(key, value) VALUES ('schema_version', '${SCHEMA_VERSION}')
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
`;

/** Add columns introduced after schema v1 without touching existing rows. */
const QUOTE_COLUMNS = [
  ['image_path', "ALTER TABLE quotes ADD COLUMN image_path TEXT NOT NULL DEFAULT ''"],
  ['source', "ALTER TABLE quotes ADD COLUMN source TEXT NOT NULL DEFAULT 'local'"],
  ['restricted', 'ALTER TABLE quotes ADD COLUMN restricted INTEGER NOT NULL DEFAULT 0'],
  ['rating', 'ALTER TABLE quotes ADD COLUMN rating REAL NOT NULL DEFAULT 0'],
  ['subject_user', "ALTER TABLE quotes ADD COLUMN subject_user TEXT NOT NULL DEFAULT ''"],
  ['subject_name', "ALTER TABLE quotes ADD COLUMN subject_name TEXT NOT NULL DEFAULT ''"],
  ['subject_users', "ALTER TABLE quotes ADD COLUMN subject_users TEXT NOT NULL DEFAULT ''"],
];

const SEMANTIC_DOC_COLUMNS = [
  ['vector', "ALTER TABLE semantic_doc ADD COLUMN vector TEXT NOT NULL DEFAULT ''"],
  ['dimension', 'ALTER TABLE semantic_doc ADD COLUMN dimension INTEGER NOT NULL DEFAULT 0'],
  ['model_signature', "ALTER TABLE semantic_doc ADD COLUMN model_signature TEXT NOT NULL DEFAULT ''"],
  ['caption', "ALTER TABLE semantic_doc ADD COLUMN caption TEXT NOT NULL DEFAULT ''"],
  ['visible_text', "ALTER TABLE semantic_doc ADD COLUMN visible_text TEXT NOT NULL DEFAULT ''"],
  ['tone', "ALTER TABLE semantic_doc ADD COLUMN tone TEXT NOT NULL DEFAULT ''"],
];

/**
 * Resolve the archive directory (the folder that holds the database and the
 * downloaded images). An explicit `dbPath` wins; otherwise the folder lives
 * under the DSH home directory so it survives plugin reinstalls.
 * @param {Record<string, unknown>} [config]
 * @returns {string}
 */
export function resolveArchiveDir(config = {}) {
  const custom = typeof config.dbPath === 'string' ? config.dbPath.trim() : '';
  if (custom === ':memory:') return path.join(os.tmpdir(), 'dsh-quote-archive');
  if (custom) return path.dirname(path.resolve(custom));
  const home = (process.env.DSH_HOME || '').trim() || path.join(os.homedir(), '.dsh');
  return path.join(home, 'storages', 'quote-archive');
}

/**
 * Resolve the SQLite file to use.
 * @param {Record<string, unknown>} [config]
 * @returns {string}
 */
export function resolveDbPath(config = {}) {
  const custom = typeof config.dbPath === 'string' ? config.dbPath.trim() : '';
  if (custom === ':memory:') return ':memory:';
  if (custom) return path.resolve(custom);
  return path.join(resolveArchiveDir(config), 'quotes.db');
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

function toSeconds(value) {
  const number = Number(value);
  if (Number.isFinite(number) && number > 0) return Math.floor(number);
  return nowSeconds();
}

function clamp(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** Local calendar date key (YYYY-MM-DD) for an epoch-seconds timestamp. */
function localDateKey(value) {
  const date = new Date(Number(value) * 1000);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function invalid(message) {
  const error = new Error(message);
  error.code = 'INVALID_ARGUMENT';
  throw error;
}

function normalizeTags(value) {
  const items = Array.isArray(value) ? value : String(value ?? '').split(/[,，;；\s]+/);
  const seen = new Set();
  const tags = [];
  for (const item of items) {
    const name = String(item ?? '').trim().replace(/^#+/, '').slice(0, MAX_TAG_LENGTH);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(name);
    if (tags.length >= MAX_TAGS) break;
  }
  return tags;
}

function toQuote(row, tags) {
  return {
    id: Number(row.id),
    group: String(row.group_id ?? ''),
    speaker: String(row.speaker ?? ''),
    content: String(row.content ?? ''),
    imagePath: String(row.image_path ?? ''),
    source: String(row.source ?? 'local'),
    restricted: Number(row.restricted ?? 0) !== 0,
    rating: Number(row.rating ?? 0),
    subjectUser: String(row.subject_user ?? ''),
    subjectName: String(row.subject_name ?? ''),
    subjectUsers: parseSubjectEntries(row),
    createdAt: Number(row.created_at ?? 0),
    tags,
  };
}

/**
 * Open (and migrate) a quote archive.
 * @param {string} [dbPath]
 * @param {{imagesDir?: string}} [options]
 * @returns {object}
 */
export function openStore(dbPath, options = {}) {
  const file = dbPath || resolveDbPath();
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const imagesDir = path.resolve(
    options.imagesDir || (file === ':memory:' ? path.join(os.tmpdir(), 'dsh-quote-archive-images') : path.join(path.dirname(file), 'images')),
  );
  mkdirSync(imagesDir, { recursive: true });

  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);

  const existingColumns = new Set(db.prepare('PRAGMA table_info(quotes)').all().map((row) => String(row.name)));
  for (const [column, statement] of QUOTE_COLUMNS) {
    if (!existingColumns.has(column)) db.exec(statement);
  }
  const existingSemCols = new Set(db.prepare('PRAGMA table_info(semantic_doc)').all().map((row) => String(row.name)));
  for (const [column, statement] of SEMANTIC_DOC_COLUMNS) {
    if (!existingSemCols.has(column)) db.exec(statement);
  }
  const aliasColumns = new Set(db.prepare('PRAGMA table_info(person_alias)').all().map((row) => String(row.name)));
  if (!aliasColumns.has('count')) {
    db.exec('ALTER TABLE person_alias ADD COLUMN count INTEGER NOT NULL DEFAULT 1');
  }

  const insertGroup = db.prepare(
    'INSERT INTO groups(group_id, name, created_at) VALUES (?, ?, ?) ON CONFLICT(group_id) DO NOTHING',
  );
  const insertQuote = db.prepare(
    'INSERT INTO quotes(group_id, message_id, speaker, content, image_path, source, created_at, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const quoteByMessageId = db.prepare(
    'SELECT id, group_id, speaker, content, image_path, source, created_at FROM quotes WHERE message_id = ?',
  );
  const renameGroup = db.prepare(
    'INSERT INTO groups(group_id, name, created_at) VALUES (?, ?, ?) ON CONFLICT(group_id) DO UPDATE SET name = excluded.name WHERE excluded.name <> \'\'',
  );
  const insertTag = db.prepare('INSERT INTO tags(name) VALUES (?) ON CONFLICT(name) DO NOTHING');
  const tagByName = db.prepare('SELECT id FROM tags WHERE name = ?');
  const linkTag = db.prepare('INSERT OR IGNORE INTO quote_tags(quote_id, tag_id) VALUES (?, ?)');
  const tagsOfQuote = db.prepare(
    'SELECT t.name FROM quote_tags qt JOIN tags t ON t.id = qt.tag_id WHERE qt.quote_id = ? ORDER BY t.name ASC',
  );
  const quotesCount = db.prepare('SELECT COUNT(*) AS n FROM quotes');
  const quotedGroupsCount = db.prepare('SELECT COUNT(DISTINCT group_id) AS n FROM quotes');
  const quoteById = db.prepare(
    'SELECT id, group_id, speaker, content, image_path, source, created_at FROM quotes WHERE id = ?',
  );
  const speakersCount = db.prepare("SELECT COUNT(DISTINCT speaker) AS n FROM quotes WHERE speaker <> ''");
  const tagsCount = db.prepare('SELECT COUNT(*) AS n FROM tags');
  const perGroup = db.prepare(
    'SELECT group_id, COUNT(*) AS n FROM quotes GROUP BY group_id ORDER BY n DESC, group_id ASC LIMIT 50',
  );
  const topSpeakers = db.prepare(
    "SELECT speaker, COUNT(*) AS n FROM quotes WHERE speaker <> '' GROUP BY speaker ORDER BY n DESC, speaker ASC LIMIT 10",
  );
  const groupRows = db.prepare(
    'SELECT g.group_id, g.name, (SELECT COUNT(*) FROM quotes q WHERE q.group_id = g.group_id) AS n FROM groups g ORDER BY n DESC, g.group_id ASC LIMIT 50',
  );

  function tagsFor(quoteId) {
    return tagsOfQuote.all(quoteId).map((row) => String(row.name));
  }

  function attachTags(quoteId, tag) {
    for (const name of normalizeTags(tag)) {
      insertTag.run(name);
      const row = tagByName.get(name);
      if (row) linkTag.run(quoteId, Number(row.id));
    }
  }

  /**
   * Add one quote. `messageId` deduplicates the same IM message.
   * @returns {{id: number, deduped: boolean}}
   */
  function addQuote({ group, speaker, content, messageId, tag, imagePath, source, createdAt } = {}) {
    const groupId = String(group ?? '').trim() || 'default';
    const text = String(content ?? '').trim();
    if (!text) invalid('content is required');
    if (text.length > MAX_CONTENT_LENGTH) invalid(`content is longer than ${MAX_CONTENT_LENGTH} characters`);
    const msgId = String(messageId ?? '').trim();

    insertGroup.run(groupId, '', nowSeconds());

    if (msgId) {
      const existing = quoteByMessageId.get(msgId);
      if (existing) {
        attachTags(Number(existing.id), tag);
        return { id: Number(existing.id), deduped: true };
      }
    }

    const image = String(imagePath ?? '').trim();
    const origin = String(source ?? '').trim() || 'local';
    const created = toSeconds(createdAt);

    let result;
    try {
      result = insertQuote.run(groupId, msgId || null, String(speaker ?? '').trim(), text, image, origin, created, nowSeconds());
    } catch (error) {
      // Lost a race against another writer with the same message_id.
      if (msgId && String(error?.message ?? '').includes('UNIQUE')) {
        const existing = quoteByMessageId.get(msgId);
        if (existing) {
          attachTags(Number(existing.id), tag);
          return { id: Number(existing.id), deduped: true };
        }
      }
      throw error;
    }

    const id = Number(result.lastInsertRowid);
    attachTags(id, tag);
    return { id, deduped: false };
  }

  /** @returns {object|null} the stored quote for one IM message id */
  function findQuoteByMessageId(messageId) {
    const msgId = String(messageId ?? '').trim();
    if (!msgId) return null;
    const row = quoteByMessageId.get(msgId);
    return row ? toQuote(row, tagsFor(Number(row.id))) : null;
  }

  /** @returns {object|null} the stored quote with one numeric id */
  function getQuote(id) {
    const number = Number(id);
    if (!Number.isInteger(number) || number <= 0) return null;
    const row = quoteById.get(number);
    return row ? toQuote(row, tagsFor(Number(row.id))) : null;
  }

  /** Remember the display name of a group. */
  function setGroupName(groupId, name) {
    const id = String(groupId ?? '').trim();
    const label = String(name ?? '').trim();
    if (!id || !label) return;
    renameGroup.run(id, label, nowSeconds());
  }

  /** @returns {object|null} a random quote matching the filters */
  function recallQuote({ group, speaker, tag } = {}) {
    const groupId = String(group ?? '').trim();
    const name = String(speaker ?? '').trim();
    const tags = normalizeTags(tag);

    // When drawing a pure random quote for a group (no speaker/tag filter),
    // prefer the hourly activity-weighted temporary quote pool when enabled.
    if (groupId && !name && tags.length === 0) {
      const settings = getGroupSettings(groupId) || {};
      if (settings.temp_pool_enabled !== false) {
        const snap = getTempPool({ group: groupId });
        const poolItems = Array.isArray(snap?.items) ? snap.items : [];
        if (poolItems.length > 0) {
          const picked = poolItems[Math.floor(Math.random() * poolItems.length)];
          if (picked && picked.id) {
            const found = getQuote(picked.id);
            if (found) return found;
          }
        }
      }
    }

    const from = ['FROM quotes q'];
    const where = [];
    const params = [];

    if (tags.length > 0) {
      from.push('JOIN quote_tags qt ON qt.quote_id = q.id');
      from.push('JOIN tags t ON t.id = qt.tag_id');
      where.push(`t.name IN (${tags.map(() => '?').join(', ')})`);
      params.push(...tags);
    }
    if (groupId) {
      where.push('q.group_id = ?');
      params.push(groupId);
    }
    if (name) {
      const like = `%${escapeLike(name)}%`;
      where.push("(q.speaker = ? OR q.subject_name = ? OR q.subject_user = ? OR q.subject_users LIKE ? ESCAPE '\\')");
      params.push(name, name, name, like);
    }

    const sql = [
      'SELECT q.id, q.group_id, q.speaker, q.content, q.image_path, q.source, q.subject_user, q.subject_name, q.subject_users, q.created_at',
      ...from,
      where.length > 0 ? `WHERE ${where.join(' AND ')}` : '',
      'ORDER BY RANDOM() LIMIT 1',
    ]
      .filter(Boolean)
      .join(' ');
    const row = db.prepare(sql).get(...params);
    return row ? toQuote(row, tagsFor(Number(row.id))) : null;
  }

  function searchQuotes({ query, group, speaker, tag, limit } = {}) {
    const where = [];
    const params = [];
    const text = String(query ?? '').trim();
    if (text) {
      where.push("q.content LIKE ? ESCAPE '\\'");
      params.push(`%${escapeLike(text)}%`);
    }
    const groupId = String(group ?? '').trim();
    if (groupId) {
      where.push('q.group_id = ?');
      params.push(groupId);
    }
    const name = String(speaker ?? '').trim();
    if (name) {
      const like = `%${escapeLike(name)}%`;
      where.push("(q.speaker LIKE ? ESCAPE '\\' OR q.subject_name LIKE ? ESCAPE '\\' OR q.subject_users LIKE ? ESCAPE '\\')");
      params.push(like, like, like);
    }
    const tags = normalizeTags(tag);
    const joins = ['FROM quotes q'];
    if (tags.length > 0) {
      joins.push('JOIN quote_tags qt ON qt.quote_id = q.id');
      joins.push('JOIN tags t ON t.id = qt.tag_id');
      where.push(`t.name IN (${tags.map(() => '?').join(', ')})`);
      params.push(...tags);
    }
    const sql = [
      'SELECT q.id, q.group_id, q.speaker, q.content, q.image_path, q.source, q.subject_user, q.subject_name, q.subject_users, q.created_at',
      ...joins,
      where.length > 0 ? `WHERE ${where.join(' AND ')}` : '',
      'ORDER BY q.created_at DESC, q.id DESC',
      'LIMIT ?',
    ]
      .filter(Boolean)
      .join(' ');
    params.push(clamp(limit ?? DEFAULT_LIMIT, 1, MAX_LIMIT));
    return db.prepare(sql).all(...params).map((row) => toQuote(row, tagsFor(Number(row.id))));
  }

  /**
   * v0.24.0 hybrid tool search: literal substring hits (multi-term aware)
   * first, then BM25 lexical hits for anything not already matched.
   */
  function hybridSearchQuotes({ query, group, speaker, tag, limit } = {}) {
    const text = String(query ?? '').trim();
    const cap = clamp(limit ?? DEFAULT_LIMIT, 1, MAX_LIMIT);
    if (!text) return searchQuotes({ query: '', group, speaker, tag, limit: cap });
    const terms = Array.from(new Set(text.split(/[\s,，。.;；:：!！?？、/|\\]+/).map((term) => term.trim()).filter(Boolean)));
    const groupId = String(group ?? '').trim();
    const name = String(speaker ?? '').trim();
    const tags = normalizeTags(tag);
    const where = [];
    const params = [];
    const joins = ['FROM quotes q'];
    if (groupId) {
      where.push('q.group_id = ?');
      params.push(groupId);
    }
    if (name) {
      const like = `%${escapeLike(name)}%`;
      where.push("(q.speaker LIKE ? ESCAPE '\\' OR q.subject_name LIKE ? ESCAPE '\\' OR q.subject_users LIKE ? ESCAPE '\\')");
      params.push(like, like, like);
    }
    if (tags.length > 0) {
      joins.push('JOIN quote_tags qt ON qt.quote_id = q.id');
      joins.push('JOIN tags t ON t.id = qt.tag_id');
      where.push(`t.name IN (${tags.map(() => '?').join(', ')})`);
      params.push(...tags);
    }
    const scored = [];
    if (terms.length > 0) {
      const cond = terms.map(() => "(q.content LIKE ? ESCAPE '\\')").join(' OR ');
      const literalWhere = where.concat([`(${cond})`]);
      const literalParams = params.concat(terms.map((term) => `%${escapeLike(term)}%`));
      const sql = [
        'SELECT DISTINCT q.id, q.group_id, q.speaker, q.content, q.image_path, q.source, q.subject_user, q.subject_name, q.subject_users, q.created_at',
        ...joins,
        `WHERE ${literalWhere.join(' AND ')}`,
        'ORDER BY q.created_at DESC, q.id DESC',
        'LIMIT ?',
      ].join(' ');
      literalParams.push(cap * 3);
      for (const row of db.prepare(sql).all(...literalParams)) {
        const content = String(row.content ?? '').toLowerCase();
        let hits = 0;
        let partial = 0;
        for (const term of terms) {
          const lower = term.toLowerCase();
          if (content.includes(lower)) {
            hits += 1;
            partial += 1;
            continue;
          }
          if (lower.length >= 4) {
            const grams = [];
            for (let i = 0; i + 1 < lower.length; i += 1) grams.push(lower.slice(i, i + 2));
            const gramHits = grams.filter((gram) => content.includes(gram)).length;
            const coverage = gramHits / grams.length;
            if (coverage >= 0.6) partial += coverage * 0.5;
          }
        }
        const literal = Math.min(1, Math.max(hits / terms.length, (partial / terms.length) * 0.6));
        if (literal <= 0) continue;
        scored.push({ row, literal });
      }
    }
    scored.sort(
      (a, b) =>
        b.literal - a.literal ||
        Number(b.row.created_at || 0) - Number(a.row.created_at || 0) ||
        Number(b.row.id) - Number(a.row.id),
    );
    const out = [];
    const seen = new Set();
    for (const { row } of scored) {
      if (out.length >= cap) break;
      const id = Number(row.id);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(toQuote(row, tagsFor(id)));
    }
    if (out.length < cap) {
      try {
        const sem = querySemanticIndex(db, { group: groupId, query: text, limit: Math.min(1000, cap * 3), minScore: 0 });
        const ids = (sem.hits || []).map((hit) => Number(hit.quoteId)).filter((id) => !seen.has(id));
        if (ids.length > 0) {
          const placeholders = ids.map(() => '?').join(', ');
          const rows = db
            .prepare(
              `SELECT q.id, q.group_id, q.speaker, q.content, q.image_path, q.source, q.subject_user, q.subject_name, q.subject_users, q.created_at
                 FROM quotes q WHERE q.id IN (${placeholders})`,
            )
            .all(...ids);
          const byId = new Map(rows.map((row) => [Number(row.id), row]));
          for (const id of ids) {
            if (out.length >= cap) break;
            const row = byId.get(id);
            if (!row) continue;
            const quote = toQuote(row, tagsFor(id));
            if (name) {
              const hay = `${quote.speaker || ''} ${quote.subjectName || ''} ${JSON.stringify(quote.subjectUsers || [])}`;
              if (!hay.includes(name)) continue;
            }
            if (tags.length > 0) {
              const quoteTags = Array.isArray(quote.tags) ? quote.tags : [];
              if (!quoteTags.some((tg) => tags.includes(String(tg)))) continue;
            }
            seen.add(id);
            out.push(quote);
          }
        }
      } catch {
        /* semantic index is optional */
      }
    }
    return out;
  }

  function listQuotes({ group, speaker, tag, limit, offset } = {}) {
    const where = [];
    const params = [];
    const groupId = String(group ?? '').trim();
    if (groupId) {
      where.push('q.group_id = ?');
      params.push(groupId);
    }
    const name = String(speaker ?? '').trim();
    if (name) {
      const like = `%${escapeLike(name)}%`;
      where.push("(q.speaker LIKE ? ESCAPE '\\' OR q.subject_name LIKE ? ESCAPE '\\' OR q.subject_users LIKE ? ESCAPE '\\')");
      params.push(like, like, like);
    }
    const tags = normalizeTags(tag);
    const joins = ['FROM quotes q'];
    if (tags.length > 0) {
      joins.push('JOIN quote_tags qt ON qt.quote_id = q.id');
      joins.push('JOIN tags t ON t.id = qt.tag_id');
      where.push(`t.name IN (${tags.map(() => '?').join(', ')})`);
      params.push(...tags);
    }
    const sql = [
      'SELECT q.id, q.group_id, q.speaker, q.content, q.image_path, q.source, q.subject_user, q.subject_name, q.subject_users, q.created_at',
      ...joins,
      where.length > 0 ? `WHERE ${where.join(' AND ')}` : '',
      'ORDER BY q.created_at DESC, q.id DESC',
      'LIMIT ? OFFSET ?',
    ]
      .filter(Boolean)
      .join(' ');
    params.push(clamp(limit ?? DEFAULT_LIMIT, 1, MAX_LIMIT), clamp(offset ?? 0, 0, 100000));
    return db.prepare(sql).all(...params).map((row) => toQuote(row, tagsFor(Number(row.id))));
  }

  function stats() {
    return {
      totals: {
        quotes: Number(quotesCount.get().n),
        groups: Number(quotedGroupsCount.get().n),
        speakers: Number(speakersCount.get().n),
        tags: Number(tagsCount.get().n),
      },
      groups: perGroup.all().map((row) => ({ group: String(row.group_id), count: Number(row.n) })),
      topSpeakers: topSpeakers.all().map((row) => ({ speaker: String(row.speaker), count: Number(row.n) })),
    };
  }

  function listGroups() {
    return groupRows.all().map((row) => ({
      group: String(row.group_id),
      name: String(row.name ?? ''),
      count: Number(row.n),
    }));
  }


  // ------------------------------------------------------------------ //
  // Manage-page helpers (AstrBot-compatible admin API).
  // ------------------------------------------------------------------ //

  function rowToManageQuote(row, tags) {
    return {
      id: Number(row.id),
      group: String(row.group_id),
      speaker: String(row.speaker ?? ''),
      content: String(row.content ?? ''),
      imagePath: String(row.image_path ?? ''),
      source: String(row.source ?? 'local'),
      restricted: Number(row.restricted ?? 0) !== 0,
      rating: Number(row.rating ?? 0),
      subjectUser: String(row.subject_user ?? ''),
      subjectName: String(row.subject_name ?? ''),
      subjectUsers: parseSubjectEntries(row),
      createdAt: Number(row.created_at ?? 0),
      tags,
    };
  }

  const IMAGE_COLUMNS =
    'q.id, q.group_id, q.speaker, q.content, q.image_path, q.source, q.restricted, q.rating, ' +
    'q.subject_user, q.subject_name, q.subject_users, q.created_at';

  function imageWhere(options = {}) {
    const where = ["q.image_path <> ''"];
    const params = [];
    const group = String(options.group ?? '').trim();
    if (group) {
      where.push('q.group_id = ?');
      params.push(group);
    }
    const restricted = String(options.restricted ?? '').trim();
    if (restricted === '1') where.push('q.restricted <> 0');
    else if (restricted === '0') where.push('q.restricted = 0');
    const assigned = String(options.assigned ?? '').trim();
    if (assigned === '1') where.push("(q.subject_name <> '' OR q.subject_user <> '' OR q.subject_users <> '')");
    else if (assigned === '0') where.push("(q.subject_name = '' AND q.subject_user = '' AND q.subject_users = '')");
    const speaker = String(options.speaker ?? '').trim();
    if (speaker && !options.personId && !options.subjectUserId) {
      where.push('q.speaker = ?');
      params.push(speaker);
    }
    const fromTs = Number(options.fromTs ?? 0);
    if (Number.isFinite(fromTs) && fromTs > 0) {
      where.push('q.created_at >= ?');
      params.push(Math.trunc(fromTs));
    }
    const q = String(options.q ?? '').trim();
    if (q) {
      where.push("(q.content LIKE ? ESCAPE '\\' OR q.speaker LIKE ? ESCAPE '\\' OR q.subject_name LIKE ? ESCAPE '\\' OR q.subject_users LIKE ? ESCAPE '\\' OR q.image_path LIKE ? ESCAPE '\\')");
      const like = `%${escapeLike(q)}%`;
      params.push(like, like, like, like, like);
    }
    const tags = normalizeTags(options.tag);
    const joins = ['FROM quotes q'];
    if (tags.length > 0) {
      joins.push('JOIN quote_tags qt ON qt.quote_id = q.id');
      joins.push('JOIN tags t ON t.id = qt.tag_id');
      where.push(`t.name IN (${tags.map(() => '?').join(', ')})`);
      params.push(...tags);
    }
    return { joins, where, params };
  }

  /**
   * Paginated image-quote listing for the admin page.
   * @returns {{items: object[], total: number}}
   */
  function listImageQuotes(options = {}) {
    const page = clamp(options.page ?? 1, 1, 1e6);
    const pageSize = clamp(options.pageSize ?? 48, 6, 200);
    const personId = String(options.personId ?? '').trim();
    const subjectUserId = String(options.subjectUserId ?? '').trim();
    const { joins, where, params } = imageWhere(options);
    const order = String(options.sort ?? 'new') === 'old' ? 'ASC' : 'DESC';
    if (personId || subjectUserId) {
      const uids = new Set();
      const names = new Set();
      if (subjectUserId) uids.add(subjectUserId);
      if (personId) {
        const resolved = identityResolve(personId);
        if (resolved) {
          if (resolved.user_id) uids.add(resolved.user_id);
          for (const uid of resolved.user_ids || []) if (uid) uids.add(uid);
          if (resolved.display_name) names.add(resolved.display_name);
        } else {
          uids.add(personId);
          names.add(personId);
        }
      }
      const allRows = db
        .prepare(
          [
            `SELECT ${IMAGE_COLUMNS}`,
            ...joins,
            'WHERE',
            where.join(' AND '),
            `ORDER BY q.created_at ${order}, q.id ${order}`,
          ].join(' '),
        )
        .all(...params);
      const matched = allRows.filter(
        (row) =>
          rowMatchesSubject(row, { userIds: uids, names }) ||
          (personId && String(row.speaker ?? '').trim() === personId),
      );
      const start = (page - 1) * pageSize;
      return {
        items: matched.slice(start, start + pageSize).map((row) => rowToManageQuote(row, tagsFor(Number(row.id)))),
        total: matched.length,
      };
    }
    const totalRow = db
      .prepare(['SELECT COUNT(*) AS n', ...joins, 'WHERE', where.join(' AND ')].join(' '))
      .get(...params);
    const rows = db
      .prepare(
        [
          `SELECT ${IMAGE_COLUMNS}`,
          ...joins,
          'WHERE',
          where.join(' AND '),
          `ORDER BY q.created_at ${order}, q.id ${order}`,
          'LIMIT ? OFFSET ?',
        ].join(' '),
      )
      .all(...params, pageSize, (page - 1) * pageSize);
    return {
      items: rows.map((row) => rowToManageQuote(row, tagsFor(Number(row.id)))),
      total: Number(totalRow?.n ?? 0),
    };
  }

  /** Distinct groups that actually contain image quotes, newest activity first. */
  function imageGroups() {
    return db
      .prepare(
        "SELECT q.group_id AS group_id, COUNT(*) AS n, MAX(q.created_at) AS latest_ts, g.name AS name " +
          "FROM quotes q LEFT JOIN groups g ON g.group_id = q.group_id " +
          "WHERE q.image_path <> '' GROUP BY q.group_id ORDER BY n DESC, q.group_id ASC LIMIT 100",
      )
      .all()
      .map((row) => ({
        group: String(row.group_id),
        name: String(row.name ?? ''),
        count: Number(row.n ?? 0),
        latestTs: Number(row.latest_ts ?? 0),
      }));
  }

  function findImageQuote(groupId, name) {
    const gid = String(groupId ?? '').trim();
    const file = String(name ?? '').trim();
    if (!gid || !file) return null;
    const row = db
      .prepare(
        `SELECT ${IMAGE_COLUMNS} FROM quotes q WHERE q.group_id = ? AND q.image_path LIKE ? ESCAPE '\\' LIMIT 1`,
      )
      .get(gid, `%/${escapeLike(file)}`);
    return row ? rowToManageQuote(row, tagsFor(Number(row.id))) : null;
  }

  function deleteQuoteById(id) {
    db.prepare('DELETE FROM quotes WHERE id = ?').run(Number(id));
  }

  function updateImageQuoteRef(id, groupId, imagePath) {
    db.prepare('UPDATE quotes SET group_id = ?, image_path = ? WHERE id = ?').run(
      String(groupId),
      String(imagePath),
      Number(id),
    );
  }

  function setRestricted(groupId, names, restricted) {
    const gid = String(groupId ?? '').trim();
    const value = restricted ? 1 : 0;
    let updated = 0;
    for (const name of names || []) {
      const row = findImageQuote(gid, name);
      if (!row) continue;
      db.prepare('UPDATE quotes SET restricted = ?, rating = ? WHERE id = ?').run(
        value,
        value ? Math.max(Number(row.rating) || 0, 0.5) : 0,
        row.id,
      );
      updated += 1;
    }
    return updated;
  }

  function setSubjects(groupId, names, subjects = [], mode = 'replace') {
    const gid = String(groupId ?? '').trim();
    const action = ['replace', 'add', 'remove'].includes(String(mode || '').trim())
      ? String(mode).trim()
      : 'replace';
    const incoming = serializeSubjectEntries(subjects).entries;
    const merge = personMergeMap();
    const personKeyOf = (entry) => (entry.user_id ? merge.get(entry.user_id) || entry.user_id : `n:${entry.name}`);
    let updated = 0;
    for (const name of names || []) {
      const row = findImageQuote(gid, name);
      if (!row) continue;
      let nextEntries = [];
      if (action === 'replace') {
        nextEntries = incoming;
      } else {
        const existingRow = db
          .prepare('SELECT subject_user, subject_name, subject_users FROM quotes WHERE id = ?')
          .get(row.id);
        const existing = parseSubjectEntries(existingRow);
        if (action === 'add') {
          nextEntries = [...existing];
          const seen = new Set(nextEntries.map(personKeyOf));
          for (const entry of incoming) {
            const key = personKeyOf(entry);
            if (!key || seen.has(key)) continue;
            seen.add(key);
            nextEntries.push(entry);
          }
        } else {
          const drop = new Set(incoming.map(personKeyOf));
          const dropUids = new Set(incoming.map((e) => e.user_id).filter(Boolean));
          nextEntries = existing.filter((entry) => {
            const key = personKeyOf(entry);
            if (key && drop.has(key)) return false;
            if (entry.user_id && dropUids.has(entry.user_id)) return false;
            return true;
          });
        }
      }
      const packed = serializeSubjectEntries(nextEntries);
      db.prepare('UPDATE quotes SET subject_name = ?, subject_user = ?, subject_users = ? WHERE id = ?').run(
        packed.subjectName,
        packed.subjectUser,
        packed.subjectUsersJson,
        row.id,
      );
      updated += 1;
    }
    return updated;
  }

  function setSubject(groupId, names, subjectName, subjectUser = '') {
    const display = String(subjectName ?? '').trim().slice(0, 120);
    const user = String(subjectUser ?? '').trim().slice(0, 120);
    const list = display || user ? [{ user_id: user, name: display }] : [];
    return setSubjects(groupId, names, list, 'replace');
  }

  function deleteAllInGroup(groupId) {
    const gid = String(groupId ?? '').trim();
    if (!gid) return [];
    const rows = db
      .prepare("SELECT id, image_path FROM quotes WHERE group_id = ? AND image_path <> ''")
      .all(gid);
    for (const row of rows) deleteQuoteById(Number(row.id));
    db.prepare('DELETE FROM group_settings WHERE group_id = ?').run(gid);
    return rows.map((row) => ({ id: Number(row.id), imagePath: String(row.image_path ?? '') }));
  }

  function listSpeakers({ group, q, limit, offset } = {}) {
    const where = ["speaker <> ''"];
    const params = [];
    const gid = String(group ?? '').trim();
    if (gid) {
      where.push('group_id = ?');
      params.push(gid);
    }
    const keyword = String(q ?? '').trim();
    if (keyword) {
      where.push("speaker LIKE ? ESCAPE '\\'");
      params.push(`%${escapeLike(keyword)}%`);
    }
    return db
      .prepare(
        [
          'SELECT speaker, COUNT(*) AS n, MAX(created_at) AS latest_ts FROM quotes',
          `WHERE ${where.join(' AND ')}`,
          'GROUP BY speaker ORDER BY n DESC, speaker ASC',
          'LIMIT ? OFFSET ?',
        ].join(' '),
      )
      .all(...params, clamp(limit ?? 100, 1, 500), clamp(offset ?? 0, 0, 1e6))
      .map((row) => ({
        speaker: String(row.speaker ?? ''),
        count: Number(row.n ?? 0),
        latestTs: Number(row.latest_ts ?? 0),
      }));
  }

  function getGroupSettings(groupId) {
    const gid = String(groupId ?? '').trim();
    if (!gid) return null;
    const row = db.prepare('SELECT data FROM group_settings WHERE group_id = ?').get(gid);
    if (!row) return null;
    try {
      return JSON.parse(String(row.data ?? '{}'));
    } catch {
      return {};
    }
  }

  function saveGroupSettings(groupId, patch) {
    const gid = String(groupId ?? '').trim();
    const current = getGroupSettings(gid) || {};
    const next = { ...current, ...(patch || {}) };
    db.prepare(
      'INSERT INTO group_settings(group_id, data) VALUES (?, ?) ' +
        'ON CONFLICT(group_id) DO UPDATE SET data = excluded.data',
    ).run(gid, JSON.stringify(next));
    return next;
  }


  // ------------------------------------------------------------------ //
  // Trash, statistics and insights (manage-page modules).
  // ------------------------------------------------------------------ //

  function imageQuoteRefs(groupId) {
    const gid = String(groupId ?? '').trim();
    if (!gid) return [];
    return db
      .prepare("SELECT id, image_path FROM quotes WHERE group_id = ? AND image_path <> ''")
      .all(gid)
      .map((row) => ({ id: Number(row.id), imagePath: String(row.image_path ?? '') }));
  }

  function trashQuoteRow(row) {
    const full = db.prepare('SELECT message_id, added_at FROM quotes WHERE id = ?').get(Number(row.id)) || {};
    const tags = tagsFor(Number(row.id));
    const name = String(row.image_path ?? '').split('/').pop() || '';
    const data = JSON.stringify({
      quote: {
        group: String(row.group_id),
        speaker: String(row.speaker ?? ''),
        content: String(row.content ?? ''),
        imagePath: String(row.image_path ?? ''),
        source: String(row.source ?? 'local'),
        restricted: Number(row.restricted ?? 0),
        rating: Number(row.rating ?? 0),
        subjectUser: String(row.subject_user ?? ''),
        subjectName: String(row.subject_name ?? ''),
        subjectUsers: String(row.subject_users ?? ''),
        messageId: String(full.message_id ?? ''),
        createdAt: Number(row.created_at ?? 0),
        addedAt: Number(full.added_at ?? 0),
      },
      tags,
    });
    db.prepare(
      'INSERT INTO trash(group_id, name, image_path, data, deleted_at) VALUES (?, ?, ?, ?, ?)',
    ).run(String(row.group_id), name, String(row.image_path ?? ''), data, nowSeconds());
    db.prepare('DELETE FROM quotes WHERE id = ?').run(Number(row.id));
    return { id: Number(row.id), name, group: String(row.group_id), imagePath: String(row.image_path ?? '') };
  }

  /** Move one image quote into the trash table (the caller moves the file). */
  function trashQuote(groupId, name) {
    const gid = String(groupId ?? '').trim();
    const file = String(name ?? '').trim();
    if (!gid || !file) return null;
    const found = findImageQuote(gid, file);
    if (!found) return null;
    const row = db.prepare(`SELECT ${IMAGE_COLUMNS} FROM quotes q WHERE q.id = ?`).get(Number(found.id));
    return row ? trashQuoteRow(row) : null;
  }

  /** Move every image quote of one group into the trash table. */
  function trashGroup(groupId) {
    const gid = String(groupId ?? '').trim();
    if (!gid) return [];
    const rows = db
      .prepare(`SELECT ${IMAGE_COLUMNS} FROM quotes q WHERE q.group_id = ? AND q.image_path <> ''`)
      .all(gid);
    const moved = rows.map((row) => trashQuoteRow(row));
    db.prepare('DELETE FROM group_settings WHERE group_id = ?').run(gid);
    return moved;
  }

  function listTrash(groupId) {
    const gid = String(groupId ?? '').trim();
    if (!gid) return { items: [], total: 0 };
    const rows = db
      .prepare('SELECT id, name, image_path, data, deleted_at FROM trash WHERE group_id = ? ORDER BY deleted_at DESC, id DESC')
      .all(gid);
    return {
      items: rows.map((row) => {
        let meta = {};
        try {
          meta = JSON.parse(String(row.data ?? '{}')).quote || {};
        } catch {
          meta = {};
        }
        return {
          name: String(row.name ?? ''),
          image_path: String(row.image_path ?? ''),
          deleted_at: Number(row.deleted_at ?? 0),
          meta: {
            subject_name: String(meta.subjectName ?? ''),
            nickname: String(meta.speaker ?? ''),
            user_id: String(meta.subjectUser ?? ''),
          },
        };
      }),
      total: rows.length,
    };
  }

  function findTrash(groupId, name) {
    const gid = String(groupId ?? '').trim();
    const file = String(name ?? '').trim();
    if (!gid || !file) return null;
    return (
      db
        .prepare('SELECT id, group_id, name, image_path, data, deleted_at FROM trash WHERE group_id = ? AND name = ? ORDER BY id DESC LIMIT 1')
        .get(gid, file) || null
    );
  }

  /** Re-insert a trashed quote after its file was moved back into place. */
  function restoreTrashQuote(groupId, name) {
    const row = findTrash(groupId, name);
    if (!row) return null;
    let parsed;
    try {
      parsed = JSON.parse(String(row.data ?? '{}'));
    } catch {
      return null;
    }
    const quote = parsed.quote || {};
    const imagePath = String(row.image_path ?? '') || `${String(row.group_id)}/${String(row.name)}`;
    const msgId = String(quote.messageId ?? '');
    try {
      const result = db
        .prepare(
          'INSERT INTO quotes(group_id, message_id, speaker, content, image_path, source, restricted, rating, subject_user, subject_name, subject_users, created_at, added_at) ' +
            'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          String(quote.group ?? row.group_id),
          msgId || null,
          String(quote.speaker ?? ''),
          String(quote.content ?? '[图片语录]'),
          imagePath,
          String(quote.source ?? 'local'),
          Number(quote.restricted ?? 0) ? 1 : 0,
          Number(quote.rating ?? 0) || 0,
          String(quote.subjectUser ?? ''),
          String(quote.subjectName ?? ''),
          String(quote.subjectUsers ?? ''),
          Number(quote.createdAt ?? 0) || nowSeconds(),
          Number(quote.addedAt ?? 0) || nowSeconds(),
        );
      const newId = Number(result.lastInsertRowid);
      for (const tag of parsed.tags || []) {
        insertTag.run(String(tag));
        const tagRow = tagByName.get(String(tag));
        if (tagRow) linkTag.run(newId, Number(tagRow.id));
      }
      db.prepare('DELETE FROM trash WHERE id = ?').run(Number(row.id));
      return { id: newId, name: String(row.name ?? ''), imagePath };
    } catch (error) {
      // A re-sync may already have re-created the same message id.
      if (msgId && String(error?.message ?? '').includes('UNIQUE')) {
        const existing = quoteByMessageId.get(msgId);
        if (existing) {
          db.prepare('UPDATE quotes SET image_path = ? WHERE id = ?').run(imagePath, Number(existing.id));
          db.prepare('DELETE FROM trash WHERE id = ?').run(Number(row.id));
          return { id: Number(existing.id), name: String(row.name ?? ''), imagePath };
        }
      }
      return null;
    }
  }

  function purgeTrash(groupId, names, all = false) {
    const gid = String(groupId ?? '').trim();
    if (!gid) return [];
    let rows = [];
    if (all) {
      rows = db.prepare('SELECT id, name, image_path FROM trash WHERE group_id = ?').all(gid);
    } else {
      for (const name of names || []) {
        const file = String(name ?? '').trim();
        if (!file) continue;
        const row = db
          .prepare('SELECT id, name, image_path FROM trash WHERE group_id = ? AND name = ? ORDER BY id DESC LIMIT 1')
          .get(gid, file);
        if (row) rows.push(row);
      }
    }
    for (const row of rows) db.prepare('DELETE FROM trash WHERE id = ?').run(Number(row.id));
    return rows.map((row) => ({
      name: String(row.name ?? ''),
      imagePath: String(row.image_path ?? ''),
    }));
  }

  function manageStatistics({ group, top = 10, days = 30 } = {}) {
    const gid = String(group ?? '').trim();
    const span = clamp(Number(days) || 30, 1, 3650);
    const limit = clamp(Number(top) || 10, 1, 100);
    const rows = db
      .prepare(
        "SELECT id, group_id, speaker, subject_user, subject_name, subject_users, created_at FROM quotes WHERE image_path <> ''" +
          (gid ? ' AND group_id = ?' : ''),
      )
      .all(...(gid ? [gid] : []));
    const merge = personMergeMap();
    const preferredUsers = preferredNames({ group: gid });
    const now = nowSeconds();
    const startOfToday = new Date(now * 1000);
    startOfToday.setHours(0, 0, 0, 0);
    const todayStart = Math.floor(startOfToday.getTime() / 1000);
    const weekAgo = now - 7 * 86400;
    const since = now - span * 86400;
    const groups = new Map();
    const subjects = new Map();
    const speakers = new Map();
    const trendMap = new Map();
    let assigned = 0;
    let today = 0;
    let last7 = 0;
    for (const row of rows) {
      const g = String(row.group_id ?? '');
      const ts = Number(row.created_at ?? 0);
      const subjectEntries = parseSubjectEntries(row);
      const speaker = String(row.speaker ?? '').trim();
      const entry = groups.get(g) || {
        group_id: g,
        quotes: 0,
        assigned: 0,
        semantic: 0,
        submitters: new Set(),
        last_ts: 0,
      };
      entry.quotes += 1;
      entry.last_ts = Math.max(entry.last_ts, ts);
      if (subjectEntries.length > 0) {
        entry.assigned += 1;
        assigned += 1;
        const seenPersons = new Set();
        for (const sub of subjectEntries) {
          const subjectUser = sub.user_id;
          const personKey = subjectUser ? merge.get(subjectUser) || subjectUser : sub.name;
          if (!personKey || seenPersons.has(personKey)) continue;
          seenPersons.add(personKey);
          const displayName = (subjectUser && preferredUsers.get(subjectUser)) || sub.name || subjectUser;
          const person = subjects.get(personKey) || {
            display_name: displayName,
            person_id: subjectUser ? merge.get(subjectUser) || subjectUser : '',
            count: 0,
            last_ts: 0,
            groups: new Set(),
          };
          if (!person.person_id && subjectUser) person.person_id = merge.get(subjectUser) || subjectUser;
          person.count += 1;
          person.last_ts = Math.max(person.last_ts, ts);
          person.groups.add(g);
          subjects.set(personKey, person);
        }
      }
      if (speaker) {
        entry.submitters.add(speaker);
        const contributor = speakers.get(speaker) || {
          display_name: speaker,
          person_id: '',
          count: 0,
          last_ts: 0,
          groups: new Set(),
        };
        contributor.count += 1;
        contributor.last_ts = Math.max(contributor.last_ts, ts);
        contributor.groups.add(g);
        speakers.set(speaker, contributor);
      }
      groups.set(g, entry);
      if (ts >= since) {
        const key = localDateKey(ts);
        trendMap.set(key, (trendMap.get(key) || 0) + 1);
      }
      if (ts >= todayStart) today += 1;
      if (ts >= weekAgo) last7 += 1;
    }
    const rank = (rowsMap, withPerson) =>
      [...rowsMap.values()]
        .sort((a, b) => b.count - a.count || String(a.display_name).localeCompare(String(b.display_name)))
        .slice(0, limit)
        .map((row, index) => ({
          rank: index + 1,
          display_name: row.display_name,
          person_id: withPerson ? row.person_id : '',
          user_ids: withPerson && row.person_id ? [row.person_id] : [],
          avatar_sha: '',
          count: row.count,
          groups: [...row.groups],
          last_ts: row.last_ts,
        }));
    const trend = [];
    for (let offset = span - 1; offset >= 0; offset -= 1) {
      const date = localDateKey(now - offset * 86400);
      trend.push({ date, count: trendMap.get(date) || 0 });
    }
    const groupRows = [...groups.values()]
      .map((entry) => ({
        group_id: entry.group_id,
        quotes: entry.quotes,
        assigned: entry.assigned,
        semantic: entry.semantic,
        submitters: entry.submitters.size,
        bytes: 0,
      }))
      .sort((a, b) => b.quotes - a.quotes || String(a.group_id).localeCompare(String(b.group_id)));
    const total = rows.length;
    const preferred = preferredPersonNames({ group: gid });
    const preferredUid = preferredNames({ group: gid });
    const ranking = rank(subjects, true).map((row) => {
      const key = row.person_id;
      const alias = key ? preferred.get(key) || preferredUid.get(key) : '';
      return alias ? { ...row, display_name: alias } : row;
    });
    return {
      totals: {
        quotes: total,
        groups: groupRows.length,
        persons: subjects.size,
        assigned,
        unassigned: total - assigned,
        assigned_rate: total ? assigned / total : 0,
        contributors: speakers.size,
        submissions: total,
        today,
        last7,
        semantic: 0,
        semantic_rate: 0,
        bytes: 0,
      },
      ranking,
      contributors: rank(speakers, false),
      trend,
      groups: groupRows,
    };
  }

  function insightsHeatmap({ group, days = 365 } = {}) {
    const gid = String(group ?? '').trim();
    const span = clamp(Number(days) || 365, 7, 3650);
    const since = nowSeconds() - span * 86400;
    const rows = db
      .prepare("SELECT created_at FROM quotes WHERE image_path <> '' AND created_at >= ?" + (gid ? ' AND group_id = ?' : ''))
      .all(...(gid ? [since, gid] : [since]));
    const hours = Array.from({ length: 24 }, () => Array(7).fill(0));
    const hourSums = Array(24).fill(0);
    const weekdaySums = Array(7).fill(0);
    const calendar = new Map();
    let maxDay = 0;
    for (const row of rows) {
      const date = new Date(Number(row.created_at ?? 0) * 1000);
      const weekday = (date.getDay() + 6) % 7;
      const hour = date.getHours();
      hours[hour][weekday] += 1;
      hourSums[hour] += 1;
      weekdaySums[weekday] += 1;
      const key = localDateKey(Number(row.created_at ?? 0));
      const count = (calendar.get(key) || 0) + 1;
      calendar.set(key, count);
      if (count > maxDay) maxDay = count;
    }
    const peakHour = hourSums.indexOf(Math.max(...hourSums));
    const peakWeekday = weekdaySums.indexOf(Math.max(...weekdaySums));
    const calendarRows = [];
    const end = new Date();
    for (let offset = 181; offset >= 0; offset -= 1) {
      const date = new Date(end);
      date.setDate(end.getDate() - offset);
      const key = localDateKey(date.getTime() / 1000);
      calendarRows.push({ date: key, count: calendar.get(key) || 0 });
    }
    return {
      hours,
      total: rows.length,
      peak_hour: peakHour,
      peak_weekday: peakWeekday,
      max_day: maxDay,
      calendar: calendarRows,
      weekdays: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'],
      weekday_sums: weekdaySums,
      hour_sums: hourSums,
    };
  }

  function insightsTimeline({ pid, group } = {}) {
    const person = String(pid ?? '').trim();
    const gid = String(group ?? '').trim();
    if (!person) return { display_name: '', total: 0, first_ts: 0, months: [], top_tags: [] };
    const resolved = identityResolve(person);
    const uids = resolved ? new Set([resolved.user_id, ...(resolved.user_ids || [])].filter(Boolean)) : new Set([person]);
    const allRows = db
      .prepare(
        "SELECT id, speaker, subject_user, subject_name, subject_users, created_at FROM quotes WHERE image_path <> ''" +
          (gid ? ' AND group_id = ?' : ''),
      )
      .all(...(gid ? [gid] : []));
    const rows = allRows.filter(
      (row) =>
        rowMatchesSubject(row, { userIds: uids, names: new Set([person]) }) ||
        String(row.speaker ?? '').trim() === person,
    );
    const months = new Map();
    const tags = new Map();
    let first = 0;
    for (const row of rows) {
      const ts = Number(row.created_at ?? 0);
      if (!first || ts < first) first = ts;
      const date = new Date(ts * 1000);
      const month = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      months.set(month, (months.get(month) || 0) + 1);
      for (const tag of tagsFor(Number(row.id))) {
        tags.set(tag, (tags.get(tag) || 0) + 1);
      }
    }
    return {
      display_name: resolved?.display_name || person,
      total: rows.length,
      first_ts: first,
      months: [...months.entries()]
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
        .map(([month, count]) => ({ month, count })),
      top_tags: [...tags.entries()]
        .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
        .slice(0, 12)
        .map(([tag, count]) => ({ tag, count })),
    };
  }

  // ---------------------------------------------------------------- //
  // Annual report (manage-page "年度报告" section).
  // ---------------------------------------------------------------- //

  /**
   * Annual report for one person, mirroring AstrBot v3.1.0
   * `quote_insights.annual_report_sync` field for field.
   *
   * Only image quotes count (they are the ones the archive manages) and the
   * one-year window is computed in local time, exactly like the AstrBot
   * implementation. A year without data yields a zero-filled structure.
   */
  function annualReport({ pid, year, group, now } = {}) {
    const personKey = String(pid ?? '').trim();
    const gid = String(group ?? '').trim();
    const nowSec = Number.isFinite(Number(now)) ? Number(now) : nowSeconds();
    const fallbackYear = new Date(nowSec * 1000).getFullYear();
    const requested = Number(year);
    const targetYear =
      Number.isFinite(requested) && requested >= 1970 && requested <= 3000 ? Math.floor(requested) : fallbackYear;
    const startSec = Math.floor(new Date(targetYear, 0, 1, 0, 0, 0, 0).getTime() / 1000);
    const endSec = Math.floor(new Date(targetYear + 1, 0, 1, 0, 0, 0, 0).getTime() / 1000);
    const person = personKey ? identityResolve(personKey) : null;
    const uids = person ? new Set([person.user_id, ...person.user_ids].filter(Boolean)) : new Set();
    const personId = person ? person.person_id : '';
    const rows = db
      .prepare(
        "SELECT id, group_id, speaker, content, image_path, subject_user, subject_name, subject_users, created_at FROM quotes " +
          "WHERE image_path <> '' AND created_at >= ? AND created_at < ?" +
          (gid ? ' AND group_id = ?' : ''),
      )
      .all(...(gid ? [startSec, endSec, gid] : [startSec, endSec]));
    const merge = personMergeMap();
    const months = Array(12).fill(0);
    const hours = Array(24).fill(0);
    const weekdays = Array(7).fill(0);
    const personCounts = new Map();
    const groups = new Map();
    const tags = new Map();
    const submitters = new Map();
    const captions = [];
    let total = 0;
    let groupTotal = 0;
    let firstTs = 0;
    let lastTs = 0;
    for (const row of rows) {
      const ts = Number(row.created_at ?? 0);
      groupTotal += 1;
      const entries = parseSubjectEntries(row);
      const seenRowPersons = new Set();
      let matchedTarget = false;
      for (const entry of entries) {
        const uid = entry.user_id;
        if (!uid) continue;
        const rowPerson = merge.get(uid) || uid;
        if (rowPerson && !seenRowPersons.has(rowPerson)) {
          seenRowPersons.add(rowPerson);
          personCounts.set(rowPerson, (personCounts.get(rowPerson) || 0) + 1);
        }
        if (uids.has(uid)) matchedTarget = true;
      }
      if (!matchedTarget) continue;
      total += 1;
      const date = new Date(ts * 1000);
      months[date.getMonth()] += 1;
      hours[date.getHours()] += 1;
      weekdays[(date.getDay() + 6) % 7] += 1;
      if (!firstTs || ts < firstTs) firstTs = ts;
      if (ts > lastTs) lastTs = ts;
      const rowGroup = String(row.group_id ?? '');
      groups.set(rowGroup, (groups.get(rowGroup) || 0) + 1);
      const rowTags = tagsFor(Number(row.id));
      for (const tag of rowTags) tags.set(tag, (tags.get(tag) || 0) + 1);
      const speaker = String(row.speaker ?? '').trim();
      if (speaker) submitters.set(speaker, (submitters.get(speaker) || 0) + 1);
      const text = String(row.content ?? '').trim();
      const caption = text && text !== '[图片语录]' ? text.slice(0, 120) : '';
      if (caption) {
        captions.push({
          name: String(row.image_path ?? '').split('/').pop() || '',
          group_id: rowGroup,
          caption,
          tags: rowTags.slice(0, 3),
          ts,
        });
      }
    }
    const ranked = [...personCounts.entries()].sort(
      (a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])),
    );
    const rankIndex = personId ? ranked.findIndex(([key]) => key === personId) : -1;
    const topEntries = (map) =>
      [...map.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
    // AstrBot keeps the chronologically last three captions, ties broken by length.
    captions.sort((a, b) => a.ts - b.ts || a.caption.length - b.caption.length);
    // AstrBot's annual reaction summary has no trend entry (windowed aggregate).
    const reactions = reactionStats({ group: gid, top: 3, since: startSec, until: endSec });
    delete reactions.trend;
    return {
      pid: personKey,
      person_id: personId,
      year: targetYear,
      display_name: person ? person.display_name : '',
      avatar_sha: '',
      group_id: gid,
      total,
      group_total: groupTotal,
      share: groupTotal ? Math.round((total / groupTotal) * 10000) / 10000 : 0,
      rank: rankIndex >= 0 ? rankIndex + 1 : 0,
      ranked_total: ranked.length,
      months,
      hours,
      weekdays,
      top_month: total ? months.indexOf(Math.max(...months)) : 0,
      top_hour: total ? hours.indexOf(Math.max(...hours)) : 0,
      top_weekday: total ? weekdays.indexOf(Math.max(...weekdays)) : 0,
      top_tags: topEntries(tags)
        .slice(0, 5)
        .map(([tag, count]) => ({ tag, count })),
      submitters: topEntries(submitters)
        .slice(0, 5)
        .map(([name, count]) => ({ name, count })),
      reactions: {
        ...reactions,
        year: targetYear,
      },
      groups: topEntries(groups).map(([group_id, count]) => ({ group_id, count })),
      first_ts: firstTs,
      last_ts: lastTs,
      captions: captions.slice(-3),
    };
  }

  // ---------------------------------------------------------------- //
  // People / identity (manage-page "人物" module).
  // ---------------------------------------------------------------- //

  function personMergeMap() {
    const map = new Map();
    for (const row of db.prepare('SELECT user_id, person_key FROM person_merge').all()) {
      map.set(String(row.user_id), String(row.person_key));
    }
    return map;
  }

  function identityUsers() {
    const rows = db
      .prepare(
        "SELECT id, group_id, speaker, subject_user, subject_name, subject_users, created_at, image_path, content FROM quotes " +
          "WHERE image_path <> '' AND (subject_user <> '' OR subject_users <> '') ORDER BY created_at DESC, id DESC",
      )
      .all();
    const users = new Map();
    for (const row of rows) {
      const entries = parseSubjectEntries(row);
      const ts = Number(row.created_at ?? 0);
      const gid = String(row.group_id ?? '');
      const quoteName = String(row.image_path ?? '').split('/').pop() || '';
      const caption = String(row.content ?? '') === '[图片语录]' ? '' : String(row.content ?? '');
      const joinedDisplay = entries.map((e) => e.name || e.user_id).filter(Boolean).join('、');
      for (const entry of entries) {
        const uid = entry.user_id;
        if (!uid) continue;
        const name = entry.name;
        const user = users.get(uid) || {
          user_id: uid,
          quote_count: 0,
          last_seen: 0,
          groups: new Set(),
          names: new Map(),
          quotes: [],
        };
        user.quote_count += 1;
        user.last_seen = Math.max(user.last_seen, ts);
        user.groups.add(gid);
        if (name) {
          const nameRow = user.names.get(name) || { count: 0, first_seen: ts, last_seen: ts };
          nameRow.count += 1;
          nameRow.first_seen = Math.min(nameRow.first_seen, ts);
          nameRow.last_seen = Math.max(nameRow.last_seen, ts);
          user.names.set(name, nameRow);
        }
        user.quotes.push({
          id: Number(row.id),
          group_id: gid,
          name: quoteName,
          ts,
          caption,
          subject_name: joinedDisplay || name,
        });
        users.set(uid, user);
      }
    }
    return users;
  }

  function latestNameOf(user) {
    let best = '';
    let bestTs = -1;
    for (const [name, entry] of user.names) {
      if (entry.last_seen > bestTs) {
        bestTs = entry.last_seen;
        best = name;
      }
    }
    return best;
  }

  function identityPersons() {
    const users = identityUsers();
    const merge = personMergeMap();
    const persons = new Map();
    for (const [uid, user] of users) {
      const key = merge.get(uid) || uid;
      const person = persons.get(key) || {
        person_id: key,
        user_ids: [],
        quote_count: 0,
        groups: new Set(),
        last_seen: 0,
        quotes: [],
        _quoteKeys: new Set(),
        display_name: '',
        name_ts: -1,
      };
      person.user_ids.push(uid);
      person.last_seen = Math.max(person.last_seen, user.last_seen);
      for (const gid of user.groups) person.groups.add(gid);
      for (const q of user.quotes) {
        const qKey = q.id ? `id:${q.id}` : `${q.group_id}/${q.name}`;
        if (person._quoteKeys.has(qKey)) continue;
        person._quoteKeys.add(qKey);
        person.quotes.push(q);
      }
      person.quote_count = person.quotes.length;
      const name = latestNameOf(user);
      if (name && user.last_seen > person.name_ts) {
        person.name_ts = user.last_seen;
        person.display_name = name;
      }
      persons.set(key, person);
    }
    const preferred = preferredPersonNames();
    for (const person of persons.values()) {
      delete person._quoteKeys;
      person.user_ids.sort();
      person.quotes.sort((a, b) => b.ts - a.ts);
      const alias = preferred.get(person.person_id);
      if (alias) person.display_name = alias;
      if (!person.display_name) person.display_name = `QQ ${person.user_ids[0] || ''}`.trim();
    }
    return persons;
  }

  function identityOverview() {
    const users = identityUsers();
    const persons = identityPersons();
    let updated = 0;
    for (const person of persons.values()) {
      updated = Math.max(updated, person.last_seen);
    }
    const assignedRow = db
      .prepare(
        "SELECT COUNT(*) AS n FROM quotes WHERE image_path <> '' AND (subject_user <> '' OR subject_users <> '')",
      )
      .get();
    return {
      persons: persons.size,
      users: users.size,
      with_avatar: 0,
      assigned_quotes: Number(assignedRow?.n ?? 0),
      quote_users: users.size,
      threshold: 0,
      named: persons.size,
      updated_at: updated,
    };
  }

  /** All recorded aliases for a set of user ids, deduplicated by normalized key. */
  function aliasRowsForUsers(userIds = []) {
    const uidSet = new Set((userIds || []).map((uid) => String(uid ?? '').trim()).filter(Boolean));
    if (!uidSet.size) return [];
    let rows = [];
    try {
      rows = readAliasRows(db, { limit: 5000 });
    } catch {
      return [];
    }
    const seen = new Set();
    const list = [];
    for (const row of rows) {
      const uid = String(row.target_user_id ?? '').trim();
      if (!uidSet.has(uid)) continue;
      const key = row.alias_key || normalizeAliasKey(row.alias_name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      list.push({
        id: row.id,
        name: row.alias_name,
        source: row.source,
        confidence: Number(row.confidence) || 0,
        count: Math.max(1, Number(row.count) || 1),
        group_id: row.group_id || '',
        updated_at: Number(row.updated_at) || 0,
      });
    }
    return list.sort(
      (left, right) =>
        right.confidence - left.confidence ||
        right.count - left.count ||
        (left.group_id === '' ? 1 : 0) - (right.group_id === '' ? 1 : 0) ||
        left.name.localeCompare(right.name),
    );
  }

  /** Every nickname variant recorded for the given user maps, aliases excluded. */
  function nameRowsForUsers(users, aliasRows = []) {
    const aliasKeys = new Set(aliasRows.map((row) => normalizeAliasKey(row.name)));
    const merged = new Map();
    for (const user of users.values()) {
      for (const [name, entry] of user.names || []) {
        const key = normalizeAliasKey(name);
        if (!key || aliasKeys.has(key)) continue;
        const current = merged.get(key) || { name, count: 0, first_seen: 0, last_seen: 0, groups: new Set() };
        current.count += Number(entry.count) || 0;
        const first = Number(entry.first_seen) || 0;
        const last = Number(entry.last_seen) || 0;
        current.first_seen = current.first_seen ? Math.min(current.first_seen, first || current.first_seen) : first;
        current.last_seen = Math.max(current.last_seen, last);
        for (const gid of user.groups || []) current.groups.add(gid);
        merged.set(key, current);
      }
    }
    return [...merged.values()]
      .map((entry) => ({
        name: entry.name,
        count: entry.count,
        first_seen: entry.first_seen,
        last_seen: entry.last_seen,
        groups: [...entry.groups].sort(),
      }))
      .sort((left, right) => right.count - left.count || right.last_seen - left.last_seen);
  }

  const ASSIGN_RECOMMEND_MIN_SCORE = 0.35;
  const SPEAKER_SPLIT_RE = /[、,，;；|｜/\\\n\r\t]+/;
  const TITLE_PREFIX_RE = /^(?:LV\s*\d+\s*)?(?:群主|管理员|王者|钻石|黄金|白银|青铜|大佬|新人|冒泡|吐槽|活跃|潜水|传说|龙王|首席|执事|头衔|称号)\s*/i;
  const GENERIC_SPEAKERS = new Set(['投稿人', '未知', '群友', '匿名', 'unknown']);

  function expandSpeakerClues(rawList) {
    const out = [];
    const seen = new Set();
    const push = (val) => {
      const s = String(val ?? '').trim().slice(0, 80);
      if (!s || GENERIC_SPEAKERS.has(s.toLowerCase())) return;
      const k = normalizeAliasKey(s);
      if (!k || seen.has(k)) return;
      seen.add(k);
      out.push(s);
    };
    for (const raw of rawList || []) {
      const s = String(raw ?? '').trim().slice(0, 80);
      if (!s) continue;
      push(s);
      const cleaned = s.replace(TITLE_PREFIX_RE, '').trim();
      if (cleaned && cleaned !== s) push(cleaned);
      const parts = s.split(SPEAKER_SPLIT_RE).map((p) => p.trim()).filter(Boolean);
      if (parts.length >= 2) {
        for (const part of parts.slice(0, 6)) {
          push(part);
          const cp = part.replace(TITLE_PREFIX_RE, '').trim();
          if (cp && cp !== part) push(cp);
        }
      }
    }
    return out;
  }

  function extractQuoteAssignClues(gid, quoteNames, hintNames) {
    const clues = [];
    const assignedUserIds = new Set();
    const hints = [];
    const seenHints = new Set();
    const pushHint = (val) => {
      const s = String(val ?? '').trim().slice(0, 48);
      if (!s || GENERIC_SPEAKERS.has(s.toLowerCase())) return;
      const k = normalizeAliasKey(s);
      if (k && !seenHints.has(k)) {
        seenHints.add(k);
        hints.push(s);
      }
    };
    const cleanHints = (hintNames || []).map((h) => String(h ?? '').trim()).filter(Boolean).slice(0, 16);
    if (cleanHints.length) {
      const expanded = expandSpeakerClues(cleanHints);
      for (const h of cleanHints) pushHint(h);
      if (expanded.length) clues.push({ speakers: expanded, tags: [], text: '', caption: '' });
    }
    const cleanQNames = (quoteNames || []).map((n) => String(n ?? '').trim()).filter(Boolean).slice(0, 20);
    if (gid && (cleanQNames.length || cleanHints.length)) {
      const wanted = new Set(cleanQNames);
      const qRows = db
        .prepare(
          "SELECT id, speaker, content, image_path, subject_user, subject_name, subject_users FROM quotes WHERE group_id = ? AND image_path <> ''",
        )
        .all(gid);
      const tagStmt = db.prepare(
        'SELECT t.name FROM quote_tags qt JOIN tags t ON t.id = qt.tag_id WHERE qt.quote_id = ? ORDER BY t.name ASC',
      );
      const rawHistory = new Map();
      for (const row of qRows) {
        const entries = parseSubjectEntries(row);
        if (entries.length > 0) {
          const sp = String(row.speaker ?? '').trim();
          if (sp && !GENERIC_SPEAKERS.has(sp.toLowerCase())) {
            for (const expandedSp of expandSpeakerClues([sp])) {
              const rk = normalizeAliasKey(expandedSp);
              if (rk.length < 2) continue;
              const bucket = rawHistory.get(rk) || new Map();
              for (const e of entries) {
                if (!e.user_id) continue;
                const prev = bucket.get(e.user_id);
                if (!prev) bucket.set(e.user_id, { count: 1, label: expandedSp.slice(0, 24) });
                else prev.count += 1;
              }
              rawHistory.set(rk, bucket);
            }
          }
        }
        const base = String(row.image_path ?? '').split('/').pop() || '';
        if (!base || !wanted.has(base)) continue;
        for (const e of entries) {
          if (e.user_id) assignedUserIds.add(e.user_id);
        }
        const rawSpeakers = [];
        const subjName = String(row.subject_name ?? '').trim();
        if (subjName && entries.length === 0) {
          rawSpeakers.push(subjName);
          pushHint(subjName);
        }
        const sp = String(row.speaker ?? '').trim();
        if (sp && !GENERIC_SPEAKERS.has(sp.toLowerCase())) {
          rawSpeakers.push(sp);
          pushHint(sp);
        }
        let tags = [];
        try {
          tags = tagStmt
            .all(row.id)
            .map((t) => String(t?.name ?? '').trim())
            .filter(Boolean)
            .slice(0, 16);
        } catch {
          tags = [];
        }
        const rawContent = String(row.content ?? '').trim();
        const text = rawContent === '[图片语录]' ? '' : rawContent.slice(0, 600);
        const expanded = expandSpeakerClues(rawSpeakers);
        if (expanded.length || tags.length || text) {
          clues.push({ speakers: expanded, tags, text, caption: text.slice(0, 200) });
        }
      }
      if (rawHistory.size > 0 && clues.length > 0) {
        for (const clue of clues) {
          const hHits = new Map();
          for (const sp of clue.speakers || []) {
            const spKey = normalizeAliasKey(sp);
            if (spKey.length < 2) continue;
            const exact = rawHistory.get(spKey);
            if (exact) {
              for (const [uid, info] of exact.entries()) {
                const sc = Math.min(0.97, Math.round((0.93 + 0.015 * Math.min(info.count - 1, 3)) * 1000) / 1000);
                const prev = hHits.get(uid);
                if (!prev || sc > prev.score) {
                  hHits.set(uid, { score: sc, reason: `历史归属匹配「${info.label.slice(0, 20)}」` });
                }
              }
            } else {
              for (const [hKey, hBucket] of rawHistory.entries()) {
                if (Math.abs(hKey.length - spKey.length) > 3) continue;
                const ratio = nameRatio(spKey, hKey);
                if (ratio >= 0.72) {
                  const sc = Math.round(Math.min(0.87, ratio * 0.88) * 1000) / 1000;
                  for (const [uid, info] of hBucket.entries()) {
                    const prev = hHits.get(uid);
                    if (!prev || sc > prev.score) {
                      hHits.set(uid, { score: sc, reason: `历史归属相似「${info.label.slice(0, 20)}」` });
                    }
                  }
                }
              }
            }
          }
          if (hHits.size > 0) clue.historyHits = hHits;
        }
      }
    }
    return { clues, assignedUserIds, hints: hints.slice(0, 8) };
  }

  function scoreTokenVsClue(clueKey, token) {
    const tk = token.key;
    if (!clueKey || !tk) return { score: 0, reason: '', source: '' };
    const grpFactor = token.sameGroup ? 1.0 : 0.94;
    const kind = token.isAlias ? '俗名' : '昵称';
    const src = token.isAlias ? 'alias' : 'name';
    const shortName = token.name.slice(0, 20);
    const conf = Math.max(0, Math.min(1, Number(token.confidence ?? 1)));

    if (tk === clueKey) {
      if (token.isAlias) {
        const base = Math.min(0.99, 0.92 + 0.07 * conf);
        return { score: Math.round(base * grpFactor * 1000) / 1000, reason: `俗名匹配「${shortName}」`, source: src };
      }
      return { score: Math.round(0.98 * grpFactor * 1000) / 1000, reason: `昵称精确匹配「${shortName}」`, source: src };
    }
    if (tk.length >= 2 && clueKey.length >= 2 && (tk.includes(clueKey) || clueKey.includes(tk))) {
      const overlap = Math.min(tk.length, clueKey.length) / Math.max(tk.length, clueKey.length);
      let base = 0.72 + 0.22 * overlap;
      if (token.isAlias) base *= 0.95 + 0.05 * conf;
      return {
        score: Math.round(Math.min(0.95, base * grpFactor) * 1000) / 1000,
        reason: `${kind}包含「${shortName}」`,
        source: src,
      };
    }
    if (tk.length >= 2 && clueKey.length >= 2) {
      let ratio = nameRatio(tk, clueKey);
      const shortS = tk.length <= clueKey.length ? tk : clueKey;
      const longS = tk.length <= clueKey.length ? clueKey : tk;
      if (shortS.length >= 2 && longS.length > shortS.length && longS.length <= 48) {
        const win = shortS.length;
        let bestPart = 0;
        for (let idx = 0; idx <= longS.length - win; idx += 1) {
          const pr = nameRatio(shortS, longS.slice(idx, idx + win));
          if (pr > bestPart) bestPart = pr;
        }
        if (bestPart >= 0.65) {
          const partEff = bestPart * (0.76 + 0.24 * (shortS.length / longS.length));
          if (partEff > ratio) ratio = partEff;
        }
      }
      if (ratio >= 0.45) {
        let base = ratio * 0.88;
        if (token.isAlias) base *= 0.96 + 0.04 * conf;
        return {
          score: Math.round(Math.min(0.87, base * grpFactor) * 1000) / 1000,
          reason: `${kind}相似「${shortName}」`,
          source: src,
        };
      }
      // Unordered character-bag overlap (catches reordered/garbled CJK nicknames like 药小枚 <-> 小补药)
      const counts = new Map();
      for (const ch of tk) counts.set(ch, (counts.get(ch) || 0) + 1);
      let shared = 0;
      for (const ch of clueKey) {
        const rem = counts.get(ch) || 0;
        if (rem > 0) {
          shared += 1;
          counts.set(ch, rem - 1);
        }
      }
      if (shared >= 2) {
        const dice = (2 * shared) / (tk.length + clueKey.length);
        if (dice >= 0.55) {
          let base = dice * 0.76;
          if (token.isAlias) base *= 0.96 + 0.04 * conf;
          return {
            score: Math.round(Math.min(0.76, base * grpFactor) * 1000) / 1000,
            reason: `${kind}字形重叠「${shortName}」`,
            source: src,
          };
        }
      }
    }
    return { score: 0, reason: '', source: '' };
  }

  function scorePersonForAssign(tokens, userIds, clues, assignedUids) {
    const isAssigned = userIds.some((uid) => assignedUids.has(uid));
    if (!clues.length) {
      return isAssigned
        ? { score: 0, reason: '当前已归属', source: 'assigned', isAssigned: true }
        : { score: 0, reason: '', source: '', isAssigned: false };
    }
    const uidSet = new Set(userIds);
    let bestScore = 0;
    let bestReason = '';
    let bestSource = '';
    let matchedQuotes = 0;

    for (const clue of clues) {
      let qScore = 0;
      let qReason = '';
      let qSource = '';
      if (clue.historyHits && clue.historyHits.size > 0) {
        for (const uid of userIds) {
          const hit = clue.historyHits.get(uid);
          if (hit && hit.score > qScore) {
            qScore = hit.score;
            qReason = hit.reason;
            qSource = 'history';
          }
        }
      }
      for (const sp of clue.speakers || []) {
        const spKey = normalizeAliasKey(sp);
        if (!spKey) continue;
        if (uidSet.has(spKey)) {
          if (0.97 > qScore) {
            qScore = 0.97;
            qReason = `QQ 匹配「${spKey}」`;
            qSource = 'name';
          }
          continue;
        }
        for (const tok of tokens) {
          const hit = scoreTokenVsClue(spKey, tok);
          if (hit.score > qScore) {
            qScore = hit.score;
            qReason = hit.reason;
            qSource = hit.source;
          }
        }
      }
      if ((clue.tags || []).length && qScore < 0.84) {
        for (const tag of clue.tags) {
          const tk = normalizeAliasKey(tag);
          if (tk.length < 2) continue;
          for (const tok of tokens) {
            if (tok.key.length < 2) continue;
            if (tk === tok.key) {
              const sc = tok.isAlias ? 0.84 : 0.82;
              if (sc > qScore) {
                qScore = sc;
                qReason = `标签提及「${tok.name.slice(0, 20)}」`;
                qSource = 'tag';
              }
            } else if (tk.length >= 3 && tok.key.length >= 3) {
              const ratio = nameRatio(tok.key, tk);
              if (ratio >= 0.72) {
                const sc = Math.round(ratio * 0.78 * 1000) / 1000;
                if (sc > qScore) {
                  qScore = sc;
                  qReason = `标签相似「${tok.name.slice(0, 20)}」`;
                  qSource = 'tag';
                }
              }
            }
          }
        }
      }
      const rawText = String(clue.text || '');
      if (rawText && qScore < 0.78) {
        const textLines = rawText
          .split(/\r?\n/)
          .map((ln) => normalizeAliasKey(ln.slice(0, 40)))
          .filter(Boolean);
        const textKey = normalizeAliasKey(rawText);
        for (const tok of tokens) {
          if (tok.key.length < 2) continue;
          if (textLines.some((ln) => ln.startsWith(tok.key) || ln.includes(`@${tok.key}`))) {
            const sc = tok.key.length >= 3 || tok.isAlias ? 0.78 : 0.72;
            if (sc > qScore) {
              qScore = sc;
              qReason = `截图正文提及「${tok.name.slice(0, 20)}」`;
              qSource = 'text';
            }
            continue;
          }
          if (tok.key.length >= 3 && textKey.includes(tok.key)) {
            if (0.66 > qScore) {
              qScore = 0.66;
              qReason = `正文/摘要提及「${tok.name.slice(0, 20)}」`;
              qSource = 'text';
            }
          } else if (tok.key.length === 2 && tok.isAlias && textKey.includes(tok.key)) {
            if (0.58 > qScore) {
              qScore = 0.58;
              qReason = `正文提及俗名「${tok.name.slice(0, 20)}」`;
              qSource = 'text';
            }
          }
        }
      }
      if (qScore >= ASSIGN_RECOMMEND_MIN_SCORE) matchedQuotes += 1;
      if (qScore > bestScore) {
        bestScore = qScore;
        bestReason = qReason;
        bestSource = qSource;
      }
    }
    if (bestScore >= ASSIGN_RECOMMEND_MIN_SCORE) {
      if (clues.length > 1 && matchedQuotes > 1) {
        bestScore = Math.min(0.99, Math.round((bestScore + Math.min(0.05, 0.015 * (matchedQuotes - 1))) * 1000) / 1000);
        bestReason = `${bestReason}（命中 ${matchedQuotes}/${clues.length} 条）`;
      }
      return { score: bestScore, reason: bestReason, source: bestSource, isAssigned };
    }
    return isAssigned
      ? { score: 0, reason: '当前已归属', source: 'assigned', isAssigned: true }
      : { score: 0, reason: '', source: '', isAssigned: false };
  }

  function scorePersonForQuery(keyword, keywordKey, person, tokens) {
    if (!keyword) return 0;
    let best = 0;
    for (const uid of person.user_ids || []) {
      const u = String(uid).toLowerCase();
      if (u === keyword) best = Math.max(best, 1.0);
      else if (u.startsWith(keyword)) best = Math.max(best, 0.92);
      else if (u.includes(keyword)) best = Math.max(best, 0.8);
    }
    const pid = String(person.person_id || '').toLowerCase();
    if (pid === keyword) best = Math.max(best, 0.96);
    else if (pid.includes(keyword)) best = Math.max(best, 0.76);
    const disp = String(person.display_name || '').toLowerCase();
    if (disp === keyword) best = Math.max(best, 1.0);
    else if (disp.startsWith(keyword)) best = Math.max(best, 0.91);
    else if (disp.includes(keyword)) best = Math.max(best, 0.82);

    for (const tok of tokens) {
      const tl = tok.name.toLowerCase();
      if (tl === keyword || (keywordKey && tok.key === keywordKey)) {
        best = Math.max(best, tok.isAlias ? 0.99 : 0.98);
      } else if (tl.startsWith(keyword) || (keywordKey && tok.key.startsWith(keywordKey))) {
        best = Math.max(best, tok.isAlias ? 0.89 : 0.87);
      } else if (tl.includes(keyword) || (keywordKey && tok.key.includes(keywordKey))) {
        best = Math.max(best, tok.isAlias ? 0.8 : 0.78);
      } else if (keywordKey.length >= 2 && tok.key.length >= 2) {
        const ratio = nameRatio(keywordKey, tok.key);
        if (ratio >= 0.55) best = Math.max(best, Math.round(ratio * 0.74 * 1000) / 1000);
      }
    }
    return best;
  }

  function identityList({ q, group, page, pageSize, quoteNames = [], hintNames = [] } = {}) {
    const keyword = String(q ?? '').trim().toLowerCase();
    const keywordKey = keyword ? normalizeAliasKey(keyword) : '';
    const gid = String(group ?? '').trim();
    const size = clamp(Number(pageSize) || 60, 1, 500);
    const current = Math.max(1, Number(page) || 1);
    let rows = [...identityPersons().values()];
    if (gid) rows = rows.filter((person) => person.groups.has(gid));

    const aliasIndex = new Map();
    const aliasDetails = new Map();
    try {
      for (const row of readAliasRows(db, { limit: 5000 })) {
        const uid = String(row.target_user_id ?? '').trim();
        const key = row.alias_key || normalizeAliasKey(row.alias_name);
        if (!uid || !key) continue;
        const keys = aliasIndex.get(uid) || new Set();
        keys.add(key);
        aliasIndex.set(uid, keys);
        const list = aliasDetails.get(uid) || [];
        list.push({
          name: String(row.alias_name ?? '').trim(),
          key,
          group_id: String(row.group_id ?? '').trim(),
          confidence: Number(row.confidence ?? 1) || 1,
        });
        aliasDetails.set(uid, list);
      }
    } catch {
      /* alias table missing on very old schemas — counts stay zero */
    }

    const people = identityUsers();
    const hasHintArgs = (quoteNames && quoteNames.length > 0) || (hintNames && hintNames.length > 0);
    const cluePack = hasHintArgs
      ? extractQuoteAssignClues(gid, quoteNames, hintNames)
      : { clues: [], assignedUserIds: new Set(), hints: [] };
    const hasClues = cluePack.clues.length > 0 || cluePack.assignedUserIds.size > 0;

    const scored = [];
    for (const person of rows) {
      const aliasKeys = new Set();
      const nameKeys = new Set();
      const tokens = [];
      const seenTok = new Set();
      for (const uid of person.user_ids) {
        for (const key of aliasIndex.get(uid) || []) aliasKeys.add(key);
        if (keyword || hasClues) {
          for (const a of aliasDetails.get(uid) || []) {
            const tk = `a:${a.key}`;
            if (!seenTok.has(tk)) {
              seenTok.add(tk);
              tokens.push({
                name: a.name,
                key: a.key,
                isAlias: true,
                sameGroup: !gid || !a.group_id || a.group_id === gid,
                confidence: a.confidence,
              });
            }
          }
        }
        const user = people.get(uid);
        for (const name of (user && user.names ? user.names.keys() : [])) {
          const key = normalizeAliasKey(name);
          if (key && !aliasKeys.has(key)) nameKeys.add(key);
          if ((keyword || hasClues) && key) {
            const tk = `n:${key}`;
            if (!seenTok.has(tk)) {
              seenTok.add(tk);
              tokens.push({ name: String(name), key, isAlias: false, sameGroup: true, confidence: 1 });
            }
          }
        }
      }
      if ((keyword || hasClues) && person.display_name) {
        const dk = normalizeAliasKey(person.display_name);
        if (dk && !seenTok.has(`n:${dk}`)) {
          seenTok.add(`n:${dk}`);
          tokens.push({ name: person.display_name, key: dk, isAlias: false, sameGroup: true, confidence: 1 });
        }
      }
      for (const key of aliasKeys) nameKeys.delete(key);

      let qScore = 0;
      if (keyword) {
        qScore = scorePersonForQuery(keyword, keywordKey, person, tokens);
        if (qScore <= 0) continue;
      }

      let match = { score: 0, reason: '', source: '', isAssigned: false };
      if (hasClues) {
        match = scorePersonForAssign(tokens, person.user_ids, cluePack.clues, cluePack.assignedUserIds);
      }

      const item = {
        pid: person.person_id,
        person_id: person.person_id,
        display_name: person.display_name,
        name: person.display_name,
        user_ids: person.user_ids,
        avatar_sha: '',
        quote_count: person.quote_count,
        alias_count: aliasKeys.size,
        name_count: nameKeys.size,
        groups: [...person.groups].sort(),
        last_seen: person.last_seen,
        is_merged: person.user_ids.length > 1,
      };
      if (hasClues || keyword) {
        item.match_score = match.score;
        item.match_reason = match.reason;
        item.match_source = match.source;
        item.recommended = match.score >= ASSIGN_RECOMMEND_MIN_SCORE;
      }
      scored.push({ item, qScore, matchScore: match.score, isAssigned: match.isAssigned });
    }

    if (keyword) {
      scored.sort(
        (a, b) =>
          b.qScore - a.qScore ||
          b.matchScore - a.matchScore ||
          Number(b.isAssigned) - Number(a.isAssigned) ||
          b.item.quote_count - a.item.quote_count ||
          a.item.display_name.localeCompare(b.item.display_name),
      );
    } else if (hasClues) {
      scored.sort((a, b) => {
        const tierA = a.item.recommended ? 2 : a.isAssigned ? 1 : 0;
        const tierB = b.item.recommended ? 2 : b.isAssigned ? 1 : 0;
        return (
          tierB - tierA ||
          b.matchScore - a.matchScore ||
          Number(b.isAssigned) - Number(a.isAssigned) ||
          b.item.quote_count - a.item.quote_count ||
          a.item.display_name.localeCompare(b.item.display_name)
        );
      });
    } else {
      scored.sort(
        (a, b) =>
          b.item.quote_count - a.item.quote_count ||
          a.item.display_name.localeCompare(b.item.display_name),
      );
    }

    const total = scored.length;
    const start = (current - 1) * size;
    const res = {
      items: scored.slice(start, start + size).map((row) => row.item),
      total,
      pages: Math.max(1, Math.ceil(total / size)),
      page: current,
      page_size: size,
    };
    if (cluePack.hints.length) res.match_hints = cluePack.hints;
    return res;
  }

  function identityDetail(personId) {
    const key = String(personId ?? '').trim();
    if (!key) return { ok: false, error: 'person_id required' };
    const users = identityUsers();
    const person = identityPersons().get(key);
    if (!person) return { ok: false, error: 'person not found' };
    const aliasRows = aliasRowsForUsers(person.user_ids);
    return {
      ok: true,
      pid: key,
      person_id: key,
      display_name: person.display_name,
      is_merged: person.user_ids.length > 1,
      quote_count: person.quote_count,
      user_ids: person.user_ids,
      aliases: aliasRows,
      names: nameRowsForUsers(
        new Map(person.user_ids.map((uid) => [uid, users.get(uid) || { names: new Map(), groups: new Set() }])),
        aliasRows,
      ),
      users: person.user_ids.map((uid) => {
        const user = users.get(uid) || { quote_count: 0, last_seen: 0, names: new Map(), groups: new Set() };
        return {
          user_id: uid,
          quote_count: user.quote_count,
          last_seen: user.last_seen,
          names: [...user.names.entries()]
            .map(([name, entry]) => ({
              name,
              count: entry.count,
              first_seen: entry.first_seen,
              last_seen: entry.last_seen,
            }))
            .sort((a, b) => b.count - a.count || b.last_seen - a.last_seen),
          current_avatar: '',
          avatars: [],
          groups: [...user.groups].sort(),
        };
      }),
      quotes: person.quotes.slice(0, 200).map((quote) => ({
        group_id: quote.group_id,
        name: quote.name,
        ts: quote.ts,
        caption: quote.caption,
        subject_name: quote.subject_name,
      })),
    };
  }

  function identityMerge(userIds) {
    const ids = [...new Set((userIds || []).map((value) => String(value ?? '').trim()).filter(Boolean))];
    if (ids.length < 2) return { ok: false, error: 'at least two user ids required' };
    const merge = personMergeMap();
    const keys = new Set(ids.map((uid) => merge.get(uid) || uid));
    const members = new Set(ids);
    for (const [uid, key] of merge) {
      if (keys.has(key)) members.add(uid);
    }
    const canonical = ids[0];
    const upsert = db.prepare(
      'INSERT INTO person_merge(user_id, person_key) VALUES (?, ?) ' +
        'ON CONFLICT(user_id) DO UPDATE SET person_key = excluded.person_key',
    );
    for (const uid of members) upsert.run(uid, canonical);
    return { ok: true, person_id: canonical, merged: members.size };
  }

  function identitySplit({ personId, userId } = {}) {
    const uid = String(userId ?? '').trim();
    const pid = String(personId ?? '').trim();
    let restored = 0;
    if (uid) {
      const result = db.prepare('DELETE FROM person_merge WHERE user_id = ?').run(uid);
      restored = Number(result.changes || 0);
    } else if (pid) {
      db.prepare('DELETE FROM person_merge WHERE person_key = ?').run(pid);
      db.prepare('DELETE FROM person_merge WHERE user_id = ?').run(pid);
      restored = 1;
    }
    return { ok: true, restored };
  }

  function identityReview() {
    const rows = db
      .prepare(
        "SELECT group_id, subject_name, COUNT(*) AS n FROM quotes " +
          "WHERE image_path <> '' AND subject_user = '' AND subject_name <> '' " +
          'GROUP BY group_id, subject_name ORDER BY n DESC',
      )
      .all();
    const byName = new Map();
    for (const row of rows) {
      const name = String(row.subject_name ?? '');
      const entry = byName.get(name) || { subject_name: name, count: 0, groups: [] };
      entry.count += Number(row.n || 0);
      const gid = String(row.group_id ?? '');
      if (gid && !entry.groups.includes(gid)) entry.groups.push(gid);
      byName.set(name, entry);
    }
    const items = [...byName.values()];
    return {
      items,
      total_names: items.length,
      total_quotes: items.reduce((sum, item) => sum + item.count, 0),
    };
  }

  /**
   * Nickname variants of the same person inside one group.
   *
   * AstrBot stores an OCR alias table, so it can cluster "look-alike" names.
   * The DSH port keeps the assigned subject directly on the quote row; two or
   * more distinct `subject_name` values bound to the same `subject_user` are
   * exactly the same kind of "one person, several spellings" cluster.
   */
  function identityClusters({ group, limit = 40 } = {}) {
    const gid = String(group ?? '').trim();
    const max = clamp(Number(limit) || 40, 1, 120);
    const rows = db
      .prepare(
        'SELECT group_id, subject_user, subject_name, COUNT(*) AS n FROM quotes ' +
          "WHERE image_path <> '' AND subject_user <> '' AND subject_name <> ''" +
          (gid ? ' AND group_id = ?' : '') +
          ' GROUP BY group_id, subject_user, subject_name',
      )
      .all(...(gid ? [gid] : []));
    const byPerson = new Map();
    for (const row of rows) {
      const key = `${row.group_id}\u0000${row.subject_user}`;
      const entry = byPerson.get(key) || {
        group_id: String(row.group_id ?? ''),
        user_id: String(row.subject_user ?? ''),
        names: [],
        quote_count: 0,
      };
      entry.names.push({ name: String(row.subject_name ?? ''), count: Number(row.n || 0) });
      entry.quote_count += Number(row.n || 0);
      byPerson.set(key, entry);
    }
    const persons = identityPersons();
    const merge = personMergeMap();
    const items = [];
    for (const entry of byPerson.values()) {
      if (entry.names.length < 2) continue;
      entry.names.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
      const personKey = merge.get(entry.user_id) || entry.user_id;
      const person = persons.get(personKey);
      const names = entry.names.map((row) => row.name);
      items.push({
        group_id: entry.group_id,
        user_id: entry.user_id,
        person_id: personKey,
        display_name: (person && person.display_name) || names[0] || entry.user_id,
        keep: names[0],
        removable: names.slice(1),
        names,
        quote_count: entry.quote_count,
        records: entry.names,
        distance: 0,
      });
    }
    items.sort((a, b) => b.names.length - a.names.length || b.quote_count - a.quote_count);
    return { ok: true, total: items.length, items: items.slice(0, max) };
  }

  /** Resolve a person id or a QQ user id to the current person record. */
  function identityResolve(key) {
    const needle = String(key ?? '').trim();
    if (!needle) return null;
    const persons = identityPersons();
    const direct = persons.get(needle);
    if (direct) {
      return {
        person_id: direct.person_id,
        user_id: direct.user_ids[0] || '',
        user_ids: direct.user_ids,
        display_name: direct.display_name,
      };
    }
    for (const person of persons.values()) {
      if (person.user_ids.includes(needle)) {
        return {
          person_id: person.person_id,
          user_id: needle,
          user_ids: person.user_ids,
          display_name: person.display_name,
        };
      }
    }
    return null;
  }

  /**
   * Bind every quote whose `subject_name` is one of `names` to one person.
   * Used by `identity/cluster_merge`: the variants collapse into `subjectName`.
   */
  function bindSubjectNames({ group, names, subjectName, subjectUser = '' } = {}) {
    const gid = String(group ?? '').trim();
    const display = String(subjectName ?? '').trim().slice(0, 120);
    const user = String(subjectUser ?? '').trim().slice(0, 120);
    const wanted = [
      ...new Set((Array.isArray(names) ? names : []).map((name) => String(name ?? '').trim()).filter(Boolean)),
    ].slice(0, 200);
    if (!wanted.length) return 0;
    const placeholders = wanted.map(() => '?').join(', ');
    const suffix = gid ? ' AND group_id = ?' : '';
    const filter = `subject_name IN (${placeholders})${suffix}`;
    const params = gid ? [...wanted, gid] : wanted;
    const result = user
      ? db.prepare(`UPDATE quotes SET subject_name = ?, subject_user = ? WHERE ${filter}`).run(display, user, ...params)
      : db.prepare(`UPDATE quotes SET subject_name = ? WHERE ${filter}`).run(display, ...params);
    return Number(result.changes || 0);
  }

  // ---------------------------------------------------------------- //
  // Person aliases ("俗名"): confirmed nicknames + learning candidates.
  // See lib/alias.js for the AstrBot-compatible semantics.
  // ---------------------------------------------------------------- //

  function listAliases({ group = '', userId = '', limit = 1000 } = {}) {
    return readAliasRows(db, { group, userId, limit });
  }

  function getAlias(id) {
    return readAliasRow(db, id);
  }

  function upsertAlias(options = {}) {
    return writeAliasRow(db, options);
  }

  function deleteAlias(options = {}) {
    return removeAliasRow(db, options);
  }

  function lookupAlias(name, group = '') {
    return resolveAlias(db, name, group);
  }

  function aliasesForUser(userId) {
    return readAliasesForUser(db, userId);
  }

  function listAliasCandidates({ group = '', status = 'pending', limit = 200 } = {}) {
    return readAliasCandidateRows(db, { group, status, limit });
  }

  function aliasCandidateCount(options = {}) {
    return countAliasCandidates(db, options);
  }

  function addAliasCandidate(options = {}) {
    return insertAliasCandidate(db, options);
  }

  function confirmAliasCandidate(id) {
    return confirmAliasCandidateRow(db, id);
  }

  function rejectAliasCandidate(id) {
    return rejectAliasCandidateRow(db, id);
  }

  function learnAliases(options = {}) {
    return learnAliasCandidates(db, options);
  }

  function cleanupSubjects(options = {}) {
    return runCleanupSubjects(db, options);
  }

  /** uid → preferred display name (confirmed alias first, then subject nickname). */
  function preferredNames({ group = '' } = {}) {
    return buildPreferredNameMap(db, { group });
  }

  /** One person's preferred display name. */
  function preferredName({ userId = '', group = '' } = {}) {
    return buildPreferredName(db, { userId, group });
  }

  /** person id → preferred display name, merging aliases through person_merge. */
  function preferredPersonNames({ group = '' } = {}) {
    const aliasRows = readAliasRows(db, { limit: 5000 });
    const merge = personMergeMap();
    const gid = String(group ?? '').trim();
    const byPerson = new Map();
    for (const row of aliasRows) {
      if (gid && row.group_id && row.group_id !== gid) continue;
      const key = merge.get(row.target_user_id) || row.target_user_id;
      const list = byPerson.get(key) || [];
      list.push(row);
      byPerson.set(key, list);
    }
    const map = new Map();
    for (const [key, rows] of byPerson) {
      const best = pickPreferredAlias(rows, rows.map((row) => row.target_user_id), gid ? [gid] : []);
      if (best && best.alias_name) map.set(key, best.alias_name);
    }
    return map;
  }

  // ---------------------------------------------------------------- //
  // People star map (v0.18.0, see lib/star.js).
  // ---------------------------------------------------------------- //

  /** Build the alias/nickname star graph for one person. */
  function starMap(options = {}) {
    return buildStarMap(db, options);
  }

  /** List people with alias/nickname counts for the star map picker. */
  function starIndex(options = {}) {
    return buildStarIndex(db, options);
  }

  // ---------------------------------------------------------------- //
  // Local semantic index (v0.16.0, see lib/semantic.js).
  // ---------------------------------------------------------------- //

  /** Build searchable document text: caption, speaker, subject, group, tags, collections. */
  function semanticDocuments(rows) {
    const preferred = preferredNames({});
    const groupNames = new Map(listGroups().map((row) => [String(row.group), String(row.name ?? '')]));
    const collectionRows = db.prepare('SELECT group_id, name, ids FROM collections').all();
    const collectionsByQuote = new Map();
    for (const row of collectionRows) {
      const gid = String(row.group_id ?? '');
      for (const quoteId of parseCollectionIds(row.ids)) {
        const key = `${gid}:${quoteId}`;
        const list = collectionsByQuote.get(key) || [];
        list.push(String(row.name ?? ''));
        collectionsByQuote.set(key, list);
      }
    }
    return rows.map((row) => {
      const quoteId = Number(row.id);
      const gid = String(row.group_id ?? '');
      const entries = parseSubjectEntries(row);
      const subjectNames = entries
        .map((e) => (e.user_id && preferred.get(e.user_id)) || e.name || e.user_id)
        .filter(Boolean);
      const subjectName = subjectNames.length ? subjectNames.join(' ') : String(row.subject_name ?? '');
      const text = buildSemanticText({
        content: row.content,
        speaker: row.speaker,
        subjectName,
        groupName: groupNames.get(gid) || '',
        tags: tagsFor(quoteId),
        collections: collectionsByQuote.get(`${gid}:${quoteId}`) || [],
      });
      return {
        quoteId,
        groupId: gid,
        text,
        signature: semanticSignature(text),
        imagePath: String(row.image_path ?? ''),
        imageFile: row.image_path ? path.join(imagesDir, String(row.image_path)) : '',
      };
    });
  }

  const MODEL_CONFIG_META_KEY = 'semantic_models_config';

  function getSemanticModelConfig() {
    const raw = getMeta(MODEL_CONFIG_META_KEY);
    if (!raw) return normalizeModelConfig(null);
    try {
      const parsed = JSON.parse(raw);
      return normalizeModelConfig(parsed);
    } catch {
      return normalizeModelConfig(null);
    }
  }

  function saveSemanticModelConfig(patch) {
    const current = getSemanticModelConfig();
    const merged = normalizeModelConfig(patch, current, { validate: true });
    setMeta(MODEL_CONFIG_META_KEY, JSON.stringify(merged));
    return merged;
  }

  function recordDetectedEmbeddingDim(baseUrl, model, dim) {
    const cleanDim = Math.max(0, Math.trunc(Number(dim) || 0));
    if (!cleanDim) return;
    const current = getSemanticModelConfig();
    if (
      current.embedding.mode === 'custom' &&
      normalizeBaseUrl(current.embedding.base_url) === normalizeBaseUrl(baseUrl) &&
      String(current.embedding.model || '').trim() === String(model || '').trim() &&
      Number(current.embedding.detected_dimension || 0) !== cleanDim
    ) {
      current.embedding.detected_dimension = cleanDim;
      setMeta(MODEL_CONFIG_META_KEY, JSON.stringify(current));
    }
  }

  function applyVisionResult({ quoteId, fields = {} } = {}) {
    const id = Number(quoteId || 0);
    if (!Number.isFinite(id) || id <= 0) return null;
    const row = db
      .prepare('SELECT id, group_id, speaker, content, image_path, subject_user, subject_name, subject_users FROM quotes WHERE id = ?')
      .get(id);
    if (!row) return null;
    const caption = String(fields.caption ?? '').trim().slice(0, 160);
    const curContent = String(row.content ?? '').trim();
    if (caption && (!curContent || curContent === '[图片语录]')) {
      db.prepare('UPDATE quotes SET content = ? WHERE id = ?').run(caption, id);
      row.content = caption;
    }
    const speaker = String(fields.speaker ?? '').trim().slice(0, 80);
    if (speaker && !String(row.speaker ?? '').trim()) {
      db.prepare('UPDATE quotes SET speaker = ? WHERE id = ?').run(speaker, id);
      row.speaker = speaker;
    }
    const newTags = Array.isArray(fields.tags) ? normalizeTags(fields.tags) : [];
    if (newTags.length) {
      const insertTag = db.prepare('INSERT OR IGNORE INTO tags(name) VALUES (?)');
      const selectTag = db.prepare('SELECT id FROM tags WHERE name = ?');
      const linkTag = db.prepare('INSERT OR IGNORE INTO quote_tags(quote_id, tag_id) VALUES (?, ?)');
      for (const tag of newTags) {
        insertTag.run(tag);
        const tagRow = selectTag.get(tag);
        if (tagRow?.id) linkTag.run(id, Number(tagRow.id));
      }
    }
    const visibleText = String(fields.visible_text ?? '').trim().slice(0, 4000);
    const docs = semanticDocuments([row]);
    const doc = docs[0];
    if (doc && visibleText && !doc.text.includes(visibleText)) {
      doc.text = `${visibleText} ${doc.text}`.trim().slice(0, 2000);
      doc.signature = semanticSignature(doc.text);
    }
    if (doc) {
      doc.caption = caption;
      doc.visibleText = visibleText;
      doc.tone = String(fields.tone ?? '').trim().slice(0, 24);
    }
    return doc;
  }

  /**
   * Enumerate the quotes that still need indexing. `pending` covers new or
   * changed documents, `failed` the ones never indexed, `all` rebuilds.
   */
  function semanticPlan({ group = '', scope = 'pending' } = {}) {
    const gid = String(group ?? '').trim();
    const nextScope = ['pending', 'failed', 'all'].includes(String(scope)) ? String(scope) : 'pending';
    const prov = semanticProvider();
    const customEmb = prov.embedding?.mode === 'custom' && prov.embedding?.ready;
    const activeSig = String(prov.signature || '');
    const activeDim = Number(prov.embedding?.dimension || 0) || 0;
    const activeSigPrefix = activeSig && activeDim === 0 ? activeSig.replace(/:[^:]*$/, ':') : '';
    const rows = db
      .prepare(
        'SELECT q.id, q.group_id, q.speaker, q.content, q.image_path, q.subject_user, q.subject_name, q.subject_users, ' +
          'd.signature AS doc_signature, d.length AS doc_length, d.vector AS doc_vector, d.dimension AS doc_dimension, d.model_signature AS doc_model_signature ' +
          'FROM quotes q LEFT JOIN semantic_doc d ON d.quote_id = q.id ' +
          `WHERE q.image_path <> ''${gid ? ' AND q.group_id = ?' : ''} ORDER BY q.id ASC`,
      )
      .all(...(gid ? [gid] : []));
    const docs = semanticDocuments(rows);
    const targets = [];
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      const doc = docs[index];
      const indexed = String(row.doc_signature ?? '');
      const length = Number(row.doc_length ?? 0);
      const hasVec = Boolean(String(row.doc_vector ?? '').trim());
      const docDim = Number(row.doc_dimension ?? 0);
      const docModelSig = String(row.doc_model_signature ?? '');
      const needsVector =
        customEmb &&
        (!hasVec ||
          (activeDim > 0 && docDim > 0 && docDim !== activeDim) ||
          (activeSig &&
            docModelSig &&
            docModelSig !== activeSig &&
            !(activeSigPrefix && docModelSig.startsWith(activeSigPrefix))));
      if (nextScope === 'all') targets.push(doc);
      else if (nextScope === 'failed') {
        if (!indexed || length <= 0 || needsVector) targets.push(doc);
      } else if (!indexed || indexed !== doc.signature || length <= 0 || needsVector) targets.push(doc);
    }
    return {
      scope: nextScope,
      group: gid,
      total: rows.length,
      targets,
      groups: [...new Set(targets.map((doc) => doc.groupId))],
    };
  }

  /** Write one batch of prepared documents into the inverted index. */
  function semanticIndex(docs = []) {
    return writeSemanticDocuments(db, docs);
  }

  /** Rank quotes for a free-text query; returns manage-quote shaped items. */
  function semanticSearch({ group = '', q = '', limit = 100, minScore = 0 } = {}) {
    const result = querySemanticIndex(db, { group, query: q, limit, minScore });
    const gid = String(group ?? '').trim();
    const activeWeights = gid ? activePersonWeights({ group: gid }) : new Map();
    const merge = activeWeights.size > 0 ? personMergeMap() : new Map();
    const items = result.hits.map((hit) => {
      const quote = rowToManageQuote(hit.quote, tagsFor(Number(hit.quote.id)));
      let score = Number(hit.score || 0);
      if (activeWeights.size > 0 && Array.isArray(quote.subjectUsers)) {
        let maxW = 0;
        for (const entry of quote.subjectUsers) {
          if (!entry.user_id) continue;
          const pid = merge.get(entry.user_id) || entry.user_id;
          const w = activeWeights.get(pid) || 0;
          if (w > maxW) maxW = w;
        }
        if (maxW > 0) {
          score = Math.round((score + Math.min(AI_SOFT_BOOST_MAX, maxW * AI_SOFT_BOOST_MAX)) * 10000) / 10000;
        }
      }
      return {
        ...quote,
        score,
        matched: hit.matched,
        literal: hit.literal || 0,
        semanticText: hit.text,
      };
    });
    if (activeWeights.size > 0) {
      items.sort((a, b) => b.score - a.score || a.id - b.id);
    }
    return { items, total: result.total, terms: result.terms };
  }

  // ---------------------------------------------------------------- //
  // Hourly activity-weighted temporary quote pool (v0.22.0).
  // ---------------------------------------------------------------- //

  const tempPoolHelpers = {
    getGroupSettings,
    personMergeMap,
    preferredNames,
    preferredPersonNames,
  };

  function recordActivity({ group = '', userId = '', ts, delta = 1 } = {}) {
    return recordHourlyActivity(db, { groupId: group, userId, ts, delta });
  }

  function getTempPool({ group = '', now, force = false } = {}) {
    return readTempPool(db, tempPoolHelpers, group, { now, force });
  }

  function refreshTempPool({ group = '', now } = {}) {
    return buildTempPool(db, tempPoolHelpers, group, { now, persist: true });
  }

  function activePersonWeights({ group = '', now } = {}) {
    return readActivePersonWeights(db, tempPoolHelpers, group, { now });
  }

  function semanticVectorSearch({ group = '', queryVector = [], limit = 100, minScore = 0, q = '' } = {}) {
    const result = querySemanticVectorIndex(db, { group, queryVector, limit, minScore, query: q });
    const gid = String(group ?? '').trim();
    const activeWeights = gid ? activePersonWeights({ group: gid }) : new Map();
    const merge = activeWeights.size > 0 ? personMergeMap() : new Map();
    const items = result.hits.map((hit) => {
      const quote = rowToManageQuote(hit.quote, tagsFor(Number(hit.quote.id)));
      let score = Number(hit.score || 0);
      if (activeWeights.size > 0 && Array.isArray(quote.subjectUsers)) {
        let maxW = 0;
        for (const entry of quote.subjectUsers) {
          if (!entry.user_id) continue;
          const pid = merge.get(entry.user_id) || entry.user_id;
          const w = activeWeights.get(pid) || 0;
          if (w > maxW) maxW = w;
        }
        if (maxW > 0) {
          score = Math.round((score + Math.min(AI_SOFT_BOOST_MAX, maxW * AI_SOFT_BOOST_MAX)) * 1000000) / 1000000;
        }
      }
      return {
        ...quote,
        score,
        matched: hit.matched,
        literal: hit.literal || 0,
        vectorScore: hit.vectorScore ?? null,
        semanticText: hit.text,
      };
    });
    if (activeWeights.size > 0) {
      items.sort((a, b) => b.score - a.score || a.id - b.id);
    }
    return { items, total: result.total, vectorizedCount: result.vectorizedCount, terms: [] };
  }

  /** Index coverage for the semantic settings panel. */
  function semanticStatus({ group = '' } = {}) {
    const prov = semanticProvider();
    return readSemanticStats(db, {
      group,
      activeEmbedding: {
        mode: prov.embedding?.mode || 'auto',
        dimension: prov.embedding?.dimension || 0,
        signature: prov.signature || '',
      },
    });
  }

  /** Drop the semantic index (optionally one group). */
  function semanticReset({ group = '' } = {}) {
    return dropSemanticIndex(db, { group });
  }

  /** Provider metadata shared with the management page. */
  function semanticProvider() {
    const cfg = getSemanticModelConfig();
    const emb = cfg.embedding;
    const sem = cfg.semantic;
    const customEmbReady = isCustomEmbeddingReady(emb);
    const customSemReady = isCustomSemanticReady(sem);
    const embDim = Number(emb.dimension || emb.detected_dimension || 0) || 0;
    const embedding =
      emb.mode === 'custom'
        ? {
            id: customEmbReady ? `custom:${emb.model}` : '',
            model: emb.model || '',
            dimension: embDim,
            ready: customEmbReady,
            mode: 'custom',
            is_custom: true,
          }
        : {
            ...SEMANTIC_PROVIDER,
            mode: 'auto',
            is_custom: false,
          };
    const signature = emb.mode === 'custom' ? customEmbeddingSignature(emb) : SEMANTIC_VERSION;
    const captionProviderId =
      sem.mode === 'custom'
        ? customSemReady
          ? `custom:${sem.model}`
          : ''
        : SEMANTIC_CAPTION_PROVIDER;
    return {
      embedding,
      captionProviderId,
      semanticMode: sem.mode,
      semanticModel: sem.mode === 'custom' ? sem.model || '' : SEMANTIC_CAPTION_PROVIDER,
      signature,
      modelConfig: sanitizeModelConfig(cfg),
    };
  }

  // ---------------------------------------------------------------- //
  // Collections (manage-page "专题合集" module) and meta helpers.
  // ---------------------------------------------------------------- //

  function parseCollectionIds(value) {
    try {
      const parsed = JSON.parse(String(value ?? '[]'));
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }

  function normalizeCollectionIds(ids) {
    const out = [];
    for (const value of Array.isArray(ids) ? ids : []) {
      const name = String(value ?? '').trim();
      if (!name || out.includes(name)) continue;
      out.push(name);
      if (out.length >= 500) break;
    }
    return out;
  }

  function cleanCollectionIds(groupId, names) {
    const out = [];
    for (const name of normalizeCollectionIds(names)) {
      if (findImageQuote(groupId, name)) out.push(name);
    }
    return out;
  }

  function collectionRow(collectionId) {
    return (
      db
        .prepare(
          'SELECT collection_id, group_id, name, description, ids, created_at, updated_at FROM collections WHERE collection_id = ?',
        )
        .get(String(collectionId ?? '').trim()) || null
    );
  }

  function toCollection(row) {
    return {
      collection_id: String(row.collection_id ?? ''),
      name: String(row.name ?? ''),
      desc: String(row.description ?? ''),
      ids: parseCollectionIds(row.ids),
      created_at: Number(row.created_at ?? 0),
      updated_at: Number(row.updated_at ?? 0),
    };
  }

  function listCollections(groupId) {
    const gid = String(groupId ?? '').trim();
    if (!gid) return [];
    return db
      .prepare(
        'SELECT collection_id, group_id, name, description, ids, created_at, updated_at FROM collections ' +
          'WHERE group_id = ? ORDER BY updated_at DESC, collection_id ASC',
      )
      .all(gid)
      .map((row) => ({
        collection_id: String(row.collection_id ?? ''),
        name: String(row.name ?? ''),
        desc: String(row.description ?? ''),
        count: parseCollectionIds(row.ids).length,
      }));
  }

  function getCollection(groupId, collectionId) {
    const gid = String(groupId ?? '').trim();
    const row = collectionRow(collectionId);
    if (!row || String(row.group_id) !== gid) return null;
    return toCollection(row);
  }

  function createCollection(groupId, name, desc, ids) {
    const gid = String(groupId ?? '').trim();
    const title = String(name ?? '').trim().slice(0, 60);
    if (!gid || !title) return null;
    const now = nowSeconds();
    const collectionId = 'c' + now.toString(36) + Math.random().toString(36).slice(2, 8);
    const names = cleanCollectionIds(gid, ids);
    db.prepare(
      'INSERT INTO collections(collection_id, group_id, name, description, ids, created_at, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(collectionId, gid, title, String(desc ?? '').trim().slice(0, 200), JSON.stringify(names), now, now);
    return getCollection(gid, collectionId);
  }

  function updateCollection(groupId, collectionId, patch) {
    const gid = String(groupId ?? '').trim();
    const row = collectionRow(collectionId);
    if (!row || String(row.group_id) !== gid) return null;
    const title =
      patch && patch.name !== undefined ? String(patch.name ?? '').trim().slice(0, 60) : String(row.name ?? '');
    const desc =
      patch && patch.desc !== undefined
        ? String(patch.desc ?? '').trim().slice(0, 200)
        : String(row.description ?? '');
    db.prepare('UPDATE collections SET name = ?, description = ?, updated_at = ? WHERE collection_id = ?').run(
      title,
      desc,
      nowSeconds(),
      String(row.collection_id),
    );
    return getCollection(gid, row.collection_id);
  }

  function deleteCollection(groupId, collectionId) {
    const gid = String(groupId ?? '').trim();
    const row = collectionRow(collectionId);
    if (!row || String(row.group_id) !== gid) return false;
    db.prepare('DELETE FROM collections WHERE collection_id = ?').run(String(row.collection_id));
    return true;
  }

  function mutateCollection(groupId, collectionId, names, mode) {
    const gid = String(groupId ?? '').trim();
    const row = collectionRow(collectionId);
    if (!row || String(row.group_id) !== gid) return null;
    const current = new Set(parseCollectionIds(row.ids));
    if (mode === 'add') {
      for (const name of cleanCollectionIds(gid, names)) current.add(name);
    } else {
      for (const name of normalizeCollectionIds(names)) current.delete(name);
    }
    const next = [...current].slice(0, 500);
    db.prepare('UPDATE collections SET ids = ?, updated_at = ? WHERE collection_id = ?').run(
      JSON.stringify(next),
      nowSeconds(),
      String(row.collection_id),
    );
    return getCollection(gid, row.collection_id);
  }

  function addToCollection(groupId, collectionId, names) {
    return mutateCollection(groupId, collectionId, names, 'add');
  }

  function removeFromCollection(groupId, collectionId, names) {
    return mutateCollection(groupId, collectionId, names, 'remove');
  }

  // ---- collaboration records (local-only) --------------------------------

  const COLLAB_ROLE_LABELS = { maintainer: '维护员', viewer: '只读成员' };

  function collabMembers(groupId) {
    return db
      .prepare('SELECT qq, role, added_by, added_at FROM collab_members WHERE group_id = ? ORDER BY added_at ASC, qq ASC')
      .all(String(groupId))
      .map((row) => ({
        qq: row.qq,
        role: row.role,
        role_label: COLLAB_ROLE_LABELS[row.role] || row.role,
        added_by: row.added_by || '',
        added_at: Number(row.added_at) || 0,
      }));
  }

  function collabSetMember({ groupId, qq, role = 'maintainer', actor = '' }) {
    db.prepare(
      `INSERT INTO collab_members(group_id, qq, role, added_by, added_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(group_id, qq) DO UPDATE SET role = excluded.role, added_by = excluded.added_by, added_at = excluded.added_at`,
    ).run(String(groupId), String(qq), String(role), String(actor), nowSeconds());
    return collabMembers(groupId);
  }

  function collabRemoveMember(groupId, qq) {
    return (
      db.prepare('DELETE FROM collab_members WHERE group_id = ? AND qq = ?').run(String(groupId), String(qq))
        .changes > 0
    );
  }

  function collabTokens(groupId) {
    const now = nowSeconds();
    return db
      .prepare(
        'SELECT id, qq, role, created_at, expires_at, revoked, last_used, use_count FROM collab_tokens WHERE group_id = ? ORDER BY id DESC',
      )
      .all(String(groupId))
      .map((row) => {
        const expiresAt = Number(row.expires_at) || 0;
        const permanent = expiresAt === 0;
        const expired = !permanent && expiresAt <= now;
        return {
          id: Number(row.id),
          qq: row.qq,
          role: row.role,
          role_label: COLLAB_ROLE_LABELS[row.role] || row.role,
          permanent,
          expired,
          expires_in: permanent ? 0 : Math.max(0, expiresAt - now),
          revoked: Number(row.revoked) ? 1 : 0,
          created_at: Number(row.created_at) || 0,
          last_used: Number(row.last_used) || 0,
          use_count: Number(row.use_count) || 0,
        };
      });
  }

  function collabCreateToken({ groupId, qq, role = 'maintainer', hours = 0, token }) {
    const now = nowSeconds();
    const hoursValue = Math.max(0, Math.min(87600, Number(hours) || 0));
    const expiresAt = hoursValue > 0 ? now + Math.round(hoursValue * 3600) : 0;
    const result = db
      .prepare(
        'INSERT INTO collab_tokens(group_id, qq, role, token, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(String(groupId), String(qq), String(role), String(token), now, expiresAt);
    return collabTokens(groupId).find((item) => item.id === Number(result.lastInsertRowid)) || null;
  }

  function collabRevokeToken(groupId, tokenId) {
    return (
      db.prepare('UPDATE collab_tokens SET revoked = ? WHERE group_id = ? AND id = ?').run(1, String(groupId), Number(tokenId))
        .changes > 0
    );
  }

  function collabAudit(groupId, limit = 40) {
    return db
      .prepare(
        'SELECT id, actor_qq, actor_name, action, target, ts, undone FROM collab_audit WHERE group_id = ? ORDER BY id DESC LIMIT ?',
      )
      .all(String(groupId), clamp(Number(limit) || 40, 1, 200))
      .map((row) => ({
        id: Number(row.id),
        actor_qq: row.actor_qq || '',
        actor_name: row.actor_name || '',
        action: row.action,
        target: row.target || '',
        ts: Number(row.ts) || 0,
        undone: Number(row.undone) ? 1 : 0,
      }));
  }

  function collabLog({ groupId = '', actorQq = '', actorName = '', action, target = '', payload = null }) {
    const result = db
      .prepare(
        'INSERT INTO collab_audit(group_id, actor_qq, actor_name, action, target, ts, payload) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        String(groupId),
        String(actorQq),
        String(actorName),
        String(action),
        String(target),
        nowSeconds(),
        JSON.stringify(payload || {}),
      );
    return Number(result.lastInsertRowid);
  }

  function collabUndoAudit(id) {
    const row = db.prepare('SELECT * FROM collab_audit WHERE id = ?').get(Number(id));
    if (!row || Number(row.undone)) return 0;
    let payload = {};
    try {
      payload = JSON.parse(String(row.payload || '{}'));
    } catch {
      payload = {};
    }
    let changed = 0;
    if (row.action === 'member_set') {
      if (payload.previous && payload.previous.role) {
        changed = db
          .prepare('UPDATE collab_members SET role = ? WHERE group_id = ? AND qq = ?')
          .run(String(payload.previous.role), row.group_id, payload.qq).changes;
      } else {
        changed = db
          .prepare('DELETE FROM collab_members WHERE group_id = ? AND qq = ?')
          .run(row.group_id, payload.qq).changes;
      }
    } else if (row.action === 'member_remove') {
      changed = db
        .prepare(
          'INSERT OR REPLACE INTO collab_members(group_id, qq, role, added_by, added_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(
          row.group_id,
          payload.qq,
          payload.role || 'maintainer',
          payload.added_by || '',
          Number(payload.added_at) || nowSeconds(),
        ).changes;
    } else if (row.action === 'token_create') {
      changed = db.prepare('UPDATE collab_tokens SET revoked = 1 WHERE id = ?').run(Number(payload.token_id)).changes;
    } else if (row.action === 'token_revoke') {
      changed = db.prepare('UPDATE collab_tokens SET revoked = 0 WHERE id = ?').run(Number(payload.token_id)).changes;
    } else if (row.action === 'base_set') {
      setMeta('collab_public_base', payload.previous || '');
      changed = 1;
    }
    db.prepare('UPDATE collab_audit SET undone = 1 WHERE id = ?').run(Number(id));
    return changed;
  }

  function getMeta(key) {
    const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(String(key ?? ''));
    if (!row) return null;
    try {
      return JSON.parse(String(row.value));
    } catch {
      return null;
    }
  }

  function setMeta(key, value) {
    db.prepare(
      'INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).run(String(key ?? ''), JSON.stringify(value ?? null));
    return value;
  }

  // ---- emoji reactions / reply comments (see lib/reactions.js) ----

  /** Remember the QQ message id of a quote image we sent. */
  function recordSentQuote(options = {}) {
    return insertSentQuote(db, options);
  }

  /** Look up the quote (group + filename) behind a sent message id. */
  function lookupSentQuote(messageId) {
    return lookupSentRow(db, messageId);
  }

  /** Add or remove one reaction row. */
  function recordReaction(options = {}) {
    return applyReaction(db, options);
  }

  /** Store one reply-comment (30s dedupe window). */
  function recordComment(options = {}) {
    return insertComment(db, options);
  }

  /** Apply one `group_msg_emoji_like` notice. */
  function handleEmojiNotice(rawMessage) {
    return applyEmojiNotice(db, rawMessage);
  }

  /** Aggregated reaction/comment statistics for the management page. */
  function reactionStats(options = {}) {
    const stats = reactionStatistics(db, options);
    if (!stats || typeof stats !== 'object') return stats;
    const merge = personMergeMap();
    const preferred = preferredPersonNames({ group: options?.group });
    const decorate = (rows) =>
      Array.isArray(rows)
        ? rows.map((row) => {
            const uid = String(row.uid ?? '');
            if (!uid) return row;
            const personId = merge.get(uid) || uid;
            const alias = preferred.get(personId) || preferred.get(uid);
            return alias
              ? { ...row, person_id: personId, display_name: alias }
              : { ...row, person_id: row.person_id || personId };
          })
        : rows;
    return {
      ...stats,
      top_persons: decorate(stats.top_persons),
      top_commenters: decorate(stats.top_commenters),
    };
  }

  function close() {
    try {
      db.close();
    } catch {
      // Already closed.
    }
  }

  return {
    path: file,
    schemaVersion: SCHEMA_VERSION,
    imagesDir,
    addQuote,
    findQuoteByMessageId,
    getQuote,
    setGroupName,
    recallQuote,
    searchQuotes,
    hybridSearchQuotes,
    listQuotes,
    stats,
    listGroups,
    listImageQuotes,
    imageGroups,
    findImageQuote,
    deleteQuoteById,
    updateImageQuoteRef,
    setRestricted,
    setSubject,
    setSubjects,
    personMergeMap,
    imageQuoteRefs,
    trashQuote,
    trashGroup,
    listTrash,
    findTrash,
    restoreTrashQuote,
    purgeTrash,
    manageStatistics,
    reactionStats,
    recordSentQuote,
    lookupSentQuote,
    recordReaction,
    recordComment,
    handleEmojiNotice,
    insightsHeatmap,
    insightsTimeline,
    annualReport,
    identityOverview,
    identityList,
    identityDetail,
    identityMerge,
    identitySplit,
    identityReview,
    identityClusters,
    identityResolve,
    bindSubjectNames,
    listAliases,
    getAlias,
    upsertAlias,
    deleteAlias,
    lookupAlias,
    aliasesForUser,
    listAliasCandidates,
    aliasCandidateCount,
    addAliasCandidate,
    confirmAliasCandidate,
    rejectAliasCandidate,
    learnAliases,
    cleanupSubjects,
    preferredNames,
    preferredName,
    preferredPersonNames,
    starMap,
    starIndex,
    semanticProvider,
    getSemanticModelConfig,
    saveSemanticModelConfig,
    recordDetectedEmbeddingDim,
    applyVisionResult,
    semanticPlan,
    semanticIndex,
    semanticSearch,
    semanticVectorSearch,
    semanticStatus,
    semanticReset,
    recordActivity,
    getTempPool,
    refreshTempPool,
    activePersonWeights,
    listCollections,
    getCollection,
    createCollection,
    updateCollection,
    deleteCollection,
    addToCollection,
    removeFromCollection,
    collabMembers,
    collabSetMember,
    collabRemoveMember,
    collabTokens,
    collabCreateToken,
    collabRevokeToken,
    collabAudit,
    collabLog,
    collabUndoAudit,
    getMeta,
    setMeta,
    deleteAllInGroup,
    listSpeakers,
    getGroupSettings,
    saveGroupSettings,
    close,
  };
}
