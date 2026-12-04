/**
 * Multi-person quote attribution helpers shared by store, manage, star, alias,
 * semantic and reactions modules.
 *
 * Storage format on `quotes`:
 *   - `subject_user`: primary QQ / user id (legacy column, always populated for compat)
 *   - `subject_name`: joined display names (`A、B`) or single name (legacy column)
 *   - `subject_users`: JSON array `[{"user_id":"...","name":"..."}, ...]` (empty on legacy rows)
 */

function readStr(value) {
  return String(value ?? '').trim();
}

/**
 * Extract ordered, deduplicated subject entries from a SQLite quote row or
 * camelCase manage-quote object.
 *
 * @param {object} row
 * @returns {Array<{user_id: string, name: string}>}
 */
export function parseSubjectEntries(row) {
  if (!row || typeof row !== 'object') return [];
  const rawJson = row.subject_users ?? row.subjectUsers ?? '';
  const out = [];
  const seen = new Set();
  const push = (uid, name) => {
    const cleanUid = readStr(uid).slice(0, 120);
    const cleanName = readStr(name).slice(0, 80);
    if (!cleanUid && !cleanName) return;
    const key = cleanUid ? `u:${cleanUid}` : `n:${cleanName}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ user_id: cleanUid, name: cleanName });
  };

  if (Array.isArray(rawJson)) {
    for (const item of rawJson) {
      if (typeof item === 'string') push(item, '');
      else if (item && typeof item === 'object') {
        push(item.user_id ?? item.userId ?? '', item.name ?? item.display_name ?? '');
      }
    }
  } else if (typeof rawJson === 'string' && rawJson.trim()) {
    try {
      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string') push(item, '');
          else if (item && typeof item === 'object') {
            push(item.user_id ?? item.userId ?? '', item.name ?? item.display_name ?? '');
          }
        }
      }
    } catch {
      /* ignore malformed JSON and fall back to scalar columns */
    }
  }

  if (out.length === 0) {
    const legacyUid = readStr(row.subject_user ?? row.subjectUser ?? '');
    const legacyName = readStr(row.subject_name ?? row.subjectName ?? '');
    if (legacyUid || legacyName) push(legacyUid, legacyName);
  }
  return out;
}

/**
 * Normalize a list of `{user_id, name}` entries into the three `quotes` columns.
 *
 * @param {Array<{user_id?: string, name?: string}>} list
 */
export function serializeSubjectEntries(list) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item !== 'object') continue;
    const uid = readStr(item.user_id ?? item.userId ?? '').slice(0, 120);
    const name = readStr(item.name ?? item.display_name ?? '').slice(0, 80);
    if (!uid && !name) continue;
    const key = uid ? `u:${uid}` : `n:${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ user_id: uid, name });
    if (out.length >= 12) break;
  }
  const subjectUser = out.find((e) => e.user_id)?.user_id || '';
  const subjectName = out
    .map((e) => e.name || e.user_id)
    .filter(Boolean)
    .join('、')
    .slice(0, 120);
  const subjectUsersJson = out.length > 0 ? JSON.stringify(out) : '';
  return { entries: out, subjectUser, subjectName, subjectUsersJson };
}

/**
 * Check whether a row belongs to any of the given user ids or display names.
 */
export function rowMatchesSubject(row, { userIds, names } = {}) {
  const entries = parseSubjectEntries(row);
  if (entries.length === 0) return false;
  const uidSet = userIds instanceof Set ? userIds : new Set(Array.isArray(userIds) ? userIds.filter(Boolean) : []);
  const nameSet = names instanceof Set ? names : new Set(Array.isArray(names) ? names.filter(Boolean) : []);
  for (const entry of entries) {
    if (entry.user_id && uidSet.has(entry.user_id)) return true;
    if (entry.name && nameSet.has(entry.name)) return true;
  }
  return false;
}

/**
 * Format structured multi-person subject fields aligned with AstrBot's API contract.
 */
export function formatSubjectsForRow(row, preferred = new Map(), merge = new Map()) {
  const entries = parseSubjectEntries(row);
  const subjects = [];
  const seenPersons = new Set();
  for (const entry of entries) {
    const uid = entry.user_id;
    const pid = uid ? (merge.get(uid) || uid) : '';
    const dedupe = pid || `n:${entry.name}`;
    if (!dedupe || seenPersons.has(dedupe)) continue;
    seenPersons.add(dedupe);
    const display = (uid && preferred.get(uid)) || entry.name || uid;
    subjects.push({
      user_id: uid,
      person_id: pid,
      pid,
      display_name: display,
      avatar_sha: '',
    });
  }
  const primary = subjects[0] || null;
  const joined = subjects.map((s) => s.display_name).filter(Boolean).join('、');
  return {
    subjects,
    subject_user_id: primary?.user_id || '',
    subject_user_ids: subjects.map((s) => s.user_id).filter(Boolean),
    subject_person_id: primary?.person_id || '',
    subject_person_ids: subjects.map((s) => s.person_id).filter(Boolean),
    subject_display_name: joined,
    subject_name: joined || readStr(row?.subject_name ?? row?.subjectName ?? ''),
    subject_assigned: subjects.length > 0 && Boolean(subjects.some((s) => s.user_id || s.display_name)),
  };
}
