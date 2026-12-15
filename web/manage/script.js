'use strict';

/**
 * quote_collocter — 语录管理页面
 *
 * 通过 AstrBot 插件页面桥接 SDK（window.AstrBotPluginPage）调用插件注册的 Web API。
 * 路由（相对当前插件）：
 *   overview | quotes | image | quotes/delete | quotes/move | group/delete | settings
 */

(function () {
  const EP = {
    overview: 'overview',
    quotes: 'quotes',
    image: 'image',
    imagesBatch: 'images/batch',
    deleteQuotes: 'quotes/delete',
    moveQuotes: 'quotes/move',
    deleteGroup: 'group/delete',
    settings: 'settings',
    semanticStatus: 'semantic/status',
    semanticModels: 'semantic/models',
    semanticModelsTest: 'semantic/models/test',
    semanticRun: 'semantic/run',
    semanticProgress: 'semantic/progress',
    semanticReset: 'semantic/reset',
    sent: 'sent',
    identityOverview: 'identity/overview',
    identityList: 'identity/list',
    identityDetail: 'identity/detail',
    identityAvatars: 'identity/avatars',
    identityMatch: 'identity/match',
    identitySync: 'identity/sync',
    identityMerge: 'identity/merge',
    identitySplit: 'identity/split',
    identityMatchNames: 'identity/match_names',
    quotesSubject: 'quotes/subject',
    quotesAutoSubject: 'quotes/auto_subject',
    quotesReview: 'quotes/review',
    quotesBindName: 'quotes/bind_name',
    quotesRebind: 'quotes/rebind',
    semanticBackfillSpeaker: 'semantic/backfill_speaker',
    identityClusters: 'identity/clusters',
    identityClusterMerge: 'identity/cluster_merge',
    identityStarMap: 'identity/star_map',
    identityStarIndex: 'identity/star_index',
    identityCleanup: 'identity/cleanup',
    aliasCandidates: 'alias/candidates',
    aliasConfirm: 'alias/candidate_confirm',
    aliasReject: 'alias/candidate_reject',
    aliasLearn: 'alias/learn',
    statistics: 'statistics',
    identitySchedule: 'identity/schedule',
    collections: 'collections',
    weekly: 'weekly',
    weeklyTest: 'weekly/test',
    quotesSearch: 'quotes/search',
    trash: 'trash',
    trashRestore: 'trash/restore',
    trashPurge: 'trash/purge',
    tagQueue: 'tag/queue',
    insightsHeatmap: 'insights/heatmap',
    insightsTimeline: 'insights/timeline',
    insightsAnnual: 'insights/annual',
    insightsAnnualImage: 'insights/annual_image',
    quotesRestricted: 'quotes/restricted',
    quotesRating: 'quotes/rating',
    quotesAutoRating: 'quotes/auto_rating',
    collabMembers: 'collab/members',
    collabTokens: 'collab/tokens',
    collabAudit: 'collab/audit',
    collabBase: 'collab/base',
    tempPool: 'temp_pool',
    tempPoolRefresh: 'temp_pool/refresh',
  };

  const THUMB_CONCURRENCY = 8;
  const TASK_POLL_MS = 1500;

  const state = {
    plugin: null,
    ctx: null,
    groups: [],
    groupId: null,
    dataRoot: '',
    thumbAvailable: true,
    page: 1,
    pageSize: 24,
    sort: 'new',
    keyword: '',
    items: [],
    total: 0,
    pages: 1,
    totalBytes: 0,
    selected: new Set(),
    loading: false,
    settings: null,
    mode: 'browse',
    minScore: 0.2,
    semantic: null,
    task: null,
    taskTimer: null,
    subjectFilter: '',
    filterPerson: '',
    filterTags: '',
    filterRange: 0,
    restrictedFilter: '0',
    collab: { open: false, members: [], tokens: [], audit: [], loading: false },
    trash: { open: false, loading: false, items: [], total: 0 },
    tag: { loading: false, timer: null, paused: false },
    insights: { open: false, heat: null, people: [], timeline: null, annual: null, loading: false },
    identitySync: { enabled: true, interval_hours: 24, last_sync_at: 0, next_sync_at: 0 },
    lightboxItem: null,
    lightboxGroupId: '',
    assign: {
      open: false,
      mode: 'single',
      names: [],
      q: '',
      items: [],
      loading: false,
      targetName: '',
    },
    stats: {
      open: false,
      loading: false,
      scope: '',
      top: 20,
      data: null,
    },
    collections: {
      open: false,
      loading: false,
      items: [],
      detailId: '',
      draft: false,
    },
    weekly: {
      loading: false,
      settings: null,
      groups: [],
      preview: {},
    },
    people: {
      open: false,
      q: '',
      page: 1,
      pageSize: 24,
      items: [],
      total: 0,
      pages: 1,
      selected: new Set(),
      detail: null,
      match: null,
      loading: false,
    },
    star: {
      open: false,
      personId: '',
      data: null,
      layout: null,
      hover: null,
      view: { scale: 1, x: 0, y: 0 },
      size: { width: 960, height: 620 },
      dragging: false,
    },
  };

  const el = (id) => document.getElementById(id);

  // ------------------------------------------------------------------ //
  // 基础设施
  // ------------------------------------------------------------------ //
  function waitForBridge(timeoutMs) {
    const limit = timeoutMs || 8000;
    return new Promise((resolve, reject) => {
      const started = Date.now();
      (function loop() {
        if (window.AstrBotPluginPage) {
          resolve(window.AstrBotPluginPage);
          return;
        }
        if (Date.now() - started > limit) {
          reject(new Error('未能连接到 AstrBot 插件页面桥接 SDK'));
          return;
        }
        setTimeout(loop, 60);
      })();
    });
  }

  async function apiGet(path, params) {
    return state.plugin.apiGet(path, params || {});
  }

  async function apiPost(path, body) {
    return state.plugin.apiPost(path, body || {});
  }

  function toast(message, ms) {
    const node = el('toast');
    node.textContent = message;
    node.classList.remove('hidden');
    clearTimeout(toast.__timer);
    toast.__timer = setTimeout(() => node.classList.add('hidden'), ms || 2600);
  }

  /**
   * 页面内确认框。
   * AstrBot 把插件页面放在 sandbox iframe（allow-scripts allow-forms allow-downloads）里加载，
   * 没有 allow-modals，window.confirm() 会被浏览器静默拦截并直接返回 false，
   * 导致「一键语义化 / 删除 / 移动 / 清空」等按钮看起来毫无反应。这里改用 DOM 对话框。
   */
  function uiConfirm(message, options) {
    const opts = options || {};
    return new Promise((resolve) => {
      const modal = el('confirm-modal');
      const body = el('confirm-message');
      const ok = el('confirm-ok');
      const cancel = el('confirm-cancel');
      if (!modal || !body || !ok || !cancel) {
        // 兜底：页面里没有对话框节点时退回原生 confirm（普通浏览器里可用）
        resolve(typeof window.confirm === 'function' ? window.confirm(String(message)) : false);
        return;
      }
      body.textContent = String(message == null ? '' : message);
      ok.textContent = opts.okText || '确定';
      cancel.textContent = opts.cancelText || '取消';
      ok.className = opts.danger === false ? 'btn' : 'btn danger';
      cancel.className = 'btn ghost';
      const prevFocus = document.activeElement;
      let settled = false;
      const cleanup = () => {
        settled = true;
        modal.classList.add('hidden');
        ok.removeEventListener('click', onOk);
        cancel.removeEventListener('click', onCancel);
        modal.removeEventListener('click', onBackdrop);
        document.removeEventListener('keydown', onKeydown, true);
        if (prevFocus && typeof prevFocus.focus === 'function') {
          try { prevFocus.focus(); } catch (_) { /* ignore */ }
        }
      };
      const finish = (value) => {
        if (settled) return;
        cleanup();
        resolve(value);
      };
      function onOk() { finish(true); }
      function onCancel() { finish(false); }
      function onBackdrop(event) { if (event.target === modal) finish(false); }
      function onKeydown(event) {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); }
        else if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); event.stopPropagation(); finish(true); }
      }
      ok.addEventListener('click', onOk);
      cancel.addEventListener('click', onCancel);
      modal.addEventListener('click', onBackdrop);
      document.addEventListener('keydown', onKeydown, true);
      modal.classList.remove('hidden');
      try { ok.focus(); } catch (_) { /* ignore */ }
    });
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  function fmtBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024) return value + ' B';
    if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
    if (value < 1024 * 1024 * 1024) return (value / 1048576).toFixed(1) + ' MB';
    return (value / 1073741824).toFixed(2) + ' GB';
  }

  function fmtTime(seconds) {
    const value = Number(seconds) || 0;
    if (!value) return '未知时间';
    const date = new Date(value * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function whoLabel(item) {
    if (item.display_name) return item.display_name;
    if (item.nickname) return item.nickname;
    if (item.user_id) return 'QQ ' + item.user_id;
    return '未知投稿人';
  }

  function itemSubjects(item) {
    if (!item || typeof item !== 'object') return [];
    if (Array.isArray(item.subjects) && item.subjects.length) {
      return item.subjects
        .filter((s) => s && (s.user_id || s.person_id || s.display_name))
        .map((s) => ({
          user_id: String(s.user_id || ''),
          person_id: String(s.person_id || s.pid || s.user_id || ''),
          display_name: String(s.display_name || s.name || s.user_id || ''),
          avatar_sha: String(s.avatar_sha || ''),
        }));
    }
    const uid = String(item.subject_user_id || '');
    const pid = String(item.subject_person_id || uid);
    const name = String(item.subject_display_name || item.subject_person_name || '');
    if (uid || name) {
      return [
        {
          user_id: uid,
          person_id: pid,
          display_name: name || (uid ? 'QQ ' + uid : ''),
          avatar_sha: String(item.subject_avatar_sha || ''),
        },
      ];
    }
    return [];
  }

  function subjectLabel(item) {
    const subs = itemSubjects(item);
    if (subs.length) {
      const names = subs.map((s) => s.display_name).filter(Boolean);
      if (names.length) return names.join('、');
    }
    const name = item.subject_display_name || item.subject_person_name || '';
    if (name) return name;
    const review = item.subject_review_name || item.subject_name || '';
    if (review) return review + '（待确认）';
    return '';
  }

  function isSubjectAssigned(item) {
    return Boolean(
      item &&
        (item.subject_assigned ||
          item.subject_user_id ||
          (Array.isArray(item.subjects) && item.subjects.length > 0))
    );
  }

  // ------------------------------------------------------------------ //
  // 头像缩略图（人物档案 / 语录卡片共用）
  // ------------------------------------------------------------------ //
  const avatarCache = new Map();

  async function loadAvatarBatch(shas) {
    const wanted = [];
    (shas || []).forEach((sha) => {
      const key = String(sha || '').toLowerCase();
      if (/^[0-9a-f]{16}$/.test(key) && !avatarCache.has(key) && !wanted.includes(key)) {
        wanted.push(key);
      }
    });
    for (let start = 0; start < wanted.length; start += 30) {
      const chunk = wanted.slice(start, start + 30);
      try {
        const data = await apiPost(EP.identityAvatars, { shas: chunk });
        const items = (data && data.items) || {};
        Object.keys(items).forEach((sha) => avatarCache.set(sha, items[sha]));
      } catch (error) {
        /* 头像加载失败不阻塞页面 */
      }
    }
    return avatarCache;
  }

  function avatarUrl(sha) {
    const key = String(sha || '').toLowerCase();
    return key ? avatarCache.get(key) || '' : '';
  }

  async function hydrateAvatars(scope) {
    const root = scope || document;
    const nodes = Array.from(root.querySelectorAll('[data-avatar-sha]'));
    if (!nodes.length) return;
    // 先让当前界面绘一帧，再补头像，避免打开弹层时被头像解码阻塞
    await new Promise((resolve) => setTimeout(resolve, 60));
    await loadAvatarBatch(nodes.map((node) => node.getAttribute('data-avatar-sha')));
    nodes.forEach((node) => {
      const src = avatarUrl(node.getAttribute('data-avatar-sha'));
      if (src) node.src = src;
      else node.classList.add('avatar-missing');
    });
  }

  function avatarNode(sha, className) {
    const safe = String(sha || '').toLowerCase();
    if (!/^[0-9a-f]{16}$/.test(safe)) {
      const fallback = document.createElement('span');
      fallback.className = (className || '') + ' avatar avatar-fallback';
      fallback.textContent = '?';
      return fallback;
    }
    const img = document.createElement('img');
    img.className = (className || '') + ' avatar';
    img.alt = '';
    img.loading = 'lazy';
    img.setAttribute('data-avatar-sha', safe);
    const cached = avatarUrl(safe);
    if (cached) img.src = cached;
    else img.classList.add('avatar-missing');
    return img;
  }

  function semanticLine(item) {
    const status = String(item.semantic_status || 'pending');
    let text;
    if (status === 'done') {
      text = item.has_vector ? '语义：已索引' : '语义：仅描述';
      if (item.tone) text += ' · ' + item.tone;
      if (item.tags && item.tags.length) text += ' · ' + item.tags.slice(0, 3).join('/');
    } else if (status === 'failed') {
      text = '语义：失败（可重试）';
    } else {
      text = '语义：待处理';
    }
    return `<div class="semline ${escapeHtml(status)}">${escapeHtml(text)}</div>`;
  }

  // ------------------------------------------------------------------ //
  // 缩略图并发队列
  // ------------------------------------------------------------------ //
  const thumbQueue = [];
  let thumbActive = 0;
  const thumbCache = new Map();
  const THUMB_CACHE_MAX = 480;

  function thumbCacheKey(gid, name, mode) {
    return `${gid}|${name}|${mode}`;
  }

  function thumbCacheGet(key) {
    if (!thumbCache.has(key)) return null;
    const value = thumbCache.get(key);
    thumbCache.delete(key);
    thumbCache.set(key, value);
    return value;
  }

  function thumbCachePut(key, value) {
    thumbCache.set(key, value);
    while (thumbCache.size > THUMB_CACHE_MAX) {
      const oldest = thumbCache.keys().next().value;
      thumbCache.delete(oldest);
    }
  }

  function pumpThumbs() {
    while (thumbActive < THUMB_CONCURRENCY && thumbQueue.length) {
      const task = thumbQueue.shift();
      thumbActive += 1;
      Promise.resolve()
        .then(task)
        .catch(() => {})
        .finally(() => {
          thumbActive -= 1;
          pumpThumbs();
        });
    }
  }

  function enqueueThumb(task) {
    thumbQueue.push(task);
    pumpThumbs();
  }

  // 批量取图：40ms 内的请求合并成一次 images/batch（最多 15 张）
  const thumbBatchWaiters = new Map();

  function fetchThumbBatched(gid, name, mode) {
    const key = thumbCacheKey(gid, name, mode);
    const cached = thumbCacheGet(key);
    if (cached) return Promise.resolve(cached);
    const bucketKey = gid + '|' + mode;
    let bucket = thumbBatchWaiters.get(bucketKey);
    if (!bucket) {
      bucket = { names: new Map(), timer: 0 };
      thumbBatchWaiters.set(bucketKey, bucket);
    }
    return new Promise((resolve, reject) => {
      bucket.names.set(name, { resolve, reject });
      if (!bucket.timer) {
        bucket.timer = setTimeout(() => flushThumbBatch(gid, mode, bucket), 40);
      }
    });
  }

  async function flushThumbBatch(gid, mode, bucket) {
    bucket.timer = 0;
    const entries = Array.from(bucket.names.entries()).slice(0, 15);
    entries.forEach(([name]) => bucket.names.delete(name));
    if (!entries.length) {
      thumbBatchWaiters.delete(gid + '|' + mode);
      return;
    }
    try {
      const data = await apiGet(EP.imagesBatch, {
        group_id: gid,
        names: entries.map(([name]) => name).join(','),
        size: mode,
      });
      const items = (data && data.items) || {};
      entries.forEach(([name, waiter]) => {
        const url = items[name];
        if (url) {
          thumbCachePut(thumbCacheKey(gid, name, mode), url);
          waiter.resolve(url);
        } else {
          waiter.reject(new Error('missing ' + name));
        }
      });
    } catch (error) {
      // 旧版本服务端没有批量接口时，退回逐张读取
      await Promise.all(
        entries.map(async ([name, waiter]) => {
          try {
            const data = await apiGet(EP.image, { group_id: gid, name, size: mode });
            thumbCachePut(thumbCacheKey(gid, name, mode), data.data_url);
            waiter.resolve(data.data_url);
          } catch (inner) {
            waiter.reject(inner);
          }
        })
      );
    }
    if (bucket.names.size) {
      bucket.timer = setTimeout(() => flushThumbBatch(gid, mode, bucket), 40);
    } else {
      thumbBatchWaiters.delete(gid + '|' + mode);
    }
  }

  // ------------------------------------------------------------------ //
  // 下一页预取：首屏渲染后预取下一页的缩略图到缓存
  // ------------------------------------------------------------------ //
  let prefetchToken = '';
  let prefetchTimer = 0;

  function schedulePrefetch() {
    if (!state.groupId || !state.thumbAvailable) return;
    if (state.keyword || state.filterPerson || state.filterTags || state.filterRange) return;
    if (state.mode === 'semantic') return;
    if (state.page >= state.pages) return;
    const token = `${state.groupId}|${state.page}|${state.pageSize}`;
    if (token === prefetchToken) return;
    prefetchToken = token;
    clearTimeout(prefetchTimer);
    prefetchTimer = setTimeout(() => runPrefetch(state.groupId, state.page, state.pageSize, state.sort), 900);
  }

  async function runPrefetch(gid, page, pageSize, sort) {
    try {
      const data = await apiGet(EP.quotes, {
        group_id: gid,
        page: page + 1,
        page_size: pageSize,
        sort: sort,
      });
      const items = data.items || [];
      const mode = state.thumbAvailable ? 'thumb' : 'original';
      const missing = items
        .map((item) => item.name)
        .filter((name) => !thumbCacheGet(thumbCacheKey(gid, name, mode)));
      for (let i = 0; i < missing.length; i += 15) {
        const chunk = missing.slice(i, i + 15);
        try {
          const batch = await apiGet(EP.imagesBatch, {
            group_id: gid,
            names: chunk.join(','),
            size: mode,
          });
          const got = (batch && batch.items) || {};
          Object.keys(got).forEach((name) => {
            if (got[name]) thumbCachePut(thumbCacheKey(gid, name, mode), got[name]);
          });
        } catch (error) {
          return;
        }
      }
    } catch (error) {
      /* 预取失败不影响正常浏览 */
    }
  }

  const observer = 'IntersectionObserver' in window
    ? new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (!entry.isIntersecting) return;
            observer.unobserve(entry.target);
            const task = entry.target.__thumbTask;
            if (task) enqueueThumb(task);
          });
        },
        { rootMargin: '400px' }
      )
    : null;

  // ------------------------------------------------------------------ //
  // 总览 / 群列表
  // ------------------------------------------------------------------ //
  async function loadOverview() {
    const data = await apiGet(EP.overview);
    state.groups = data.groups || [];
    state.dataRoot = data.data_root || '';
    state.thumbAvailable = data.thumbnail !== false;

    el('data-root').textContent = state.dataRoot || '-';
    el('badge-total').textContent = `${data.total_quotes || 0} 张 · ${fmtBytes(data.total_bytes)}`;
    el('badge-thumb').classList.toggle('hidden', !state.thumbAvailable);
    el('group-count').textContent = `${state.groups.length} 个群`;
    el('group-empty').classList.toggle('hidden', state.groups.length > 0);

    renderGroups();

    if (!state.groupId && state.groups.length) {
      await selectGroup(state.groups[0].group_id);
    } else if (state.groupId) {
      const still = state.groups.some((item) => item.group_id === state.groupId);
      if (!still) {
        state.groupId = null;
        if (state.groups.length) await selectGroup(state.groups[0].group_id);
        else resetMain();
      } else {
        renderMoveTargets();
      }
    }
  }

  function renderGroups() {
    const list = el('group-list');
    list.innerHTML = '';
    state.groups.forEach((group) => {
      const li = document.createElement('li');
      li.className = 'group-item' + (group.group_id === state.groupId ? ' active' : '');
      const modeText = ['关闭投稿', '仅管理员', '全员可投'][Number(group.settings && group.settings.mode) || 0];
      li.innerHTML =
        `<div><span class="gid">${escapeHtml(group.group_id)}</span>` +
        `<span class="sub muted">${escapeHtml(modeText)} · ${escapeHtml(fmtTime(group.latest_ts))}</span></div>` +
        `<span class="badge">${group.count} 张</span>`;
      li.addEventListener('click', () => selectGroup(group.group_id));
      list.appendChild(li);
    });
  }

  function renderMoveTargets() {
    const select = el('move-target');
    const previous = select.value;
    select.innerHTML = '<option value="">移动到…</option>';
    state.groups
      .filter((group) => group.group_id !== state.groupId)
      .forEach((group) => {
        const option = document.createElement('option');
        option.value = group.group_id;
        option.textContent = `${group.group_id}（${group.count} 张）`;
        select.appendChild(option);
      });
    if (previous && select.querySelector(`option[value="${previous}"]`)) select.value = previous;
  }

  async function selectGroup(groupId) {
    state.groupId = groupId;
    state.page = 1;
    state.selected.clear();
    state.keyword = '';
    el('search').value = '';
    renderGroups();
    renderMoveTargets();
    updateSelectionUi();
    await Promise.all([loadQuotes(), loadSettings(), loadTempPool(), loadSemanticStatus(), loadSent()]);
  }

  function resetMain() {
    state.items = [];
    state.total = 0;
    state.pages = 1;
    el('grid').innerHTML = '';
    el('grid-empty').classList.remove('hidden');
    el('grid-empty').textContent = '还没有任何群投稿过语录。';
    el('page-label').textContent = '-';
    el('settings-form').classList.add('hidden');
    el('settings-empty').classList.remove('hidden');
    el('settings-group').textContent = '未选择';
  }

  // ------------------------------------------------------------------ //
  // 语录列表
  // ------------------------------------------------------------------ //
  async function loadQuotes() {
    if (!state.groupId) return;
    state.pageSize = gridPageSize();
    state.loading = true;
    el('subtitle').textContent = `群 ${state.groupId} · 加载中…`;
    try {
      const useSearch =
        !!state.filterPerson ||
        !!state.filterTags ||
        !!state.filterRange ||
        (!!state.keyword && state.mode !== 'semantic');
      const data = useSearch
        ? await apiGet(EP.quotesSearch, {
            group_id: state.groupId,
            page: state.page,
            page_size: state.pageSize,
            q: state.keyword,
            tag: state.filterTags,
            person_id: state.filterPerson,
            assigned: state.subjectFilter,
            restricted: state.restrictedFilter,
            from_ts: state.filterRange
              ? Math.floor(Date.now() / 1000) - state.filterRange * 86400
              : 0,
            sort: state.sort,
          })
        : await apiGet(EP.quotes, {
            group_id: state.groupId,
            page: state.page,
            page_size: state.pageSize,
            sort: state.sort,
            q: state.keyword,
            mode: state.mode,
            min_score: state.minScore,
            assigned: state.subjectFilter,
            restricted: state.restrictedFilter,
          });
      state.items = data.items || [];
      state.total = data.total || 0;
      state.pages = data.pages || 1;
      state.totalBytes = data.total_bytes || 0;
      renderGrid();
      schedulePrefetch();
      const semanticNote = data.mode === 'semantic' && state.keyword ? ' · 语义检索' : '';
      el('subtitle').textContent =
        `${state.groups.length} 个群 · 当前群 ${state.groupId} · 共 ${state.total} 张${semanticNote}`;
    } catch (error) {
      toast('加载语录失败：' + (error && error.message ? error.message : error));
    } finally {
      state.loading = false;
    }
  }

  const GRID_MAX_COLS = 5;
  const GRID_ROWS_PER_PAGE = 3;
  const GRID_MIN_COL_W = 196;

  function gridColumns() {
    const grid = el('grid');
    const width = grid ? grid.clientWidth : 0;
    if (!width) return GRID_MAX_COLS;
    const cols = Math.floor((width + 14) / (GRID_MIN_COL_W + 14));
    return Math.max(1, Math.min(GRID_MAX_COLS, cols));
  }

  // 页大小 = 列数 × 3 排；5 列时最多 15 张，窄屏自动减少
  function gridPageSize() {
    return Math.max(GRID_ROWS_PER_PAGE, gridColumns() * GRID_ROWS_PER_PAGE);
  }

  let gridColsCache = 0;
  let gridResizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(gridResizeTimer);
    gridResizeTimer = setTimeout(() => {
      const cols = gridColumns();
      if (!state.groupId || cols === gridColsCache) return;
      gridColsCache = cols;
      loadQuotes();
    }, 260);
  });

  const RENDER_CHUNK = 12;
  const modalCacheAt = new Map();
  let renderCursor = 0;
  let renderSentinel = null;
  let renderMoreObserver = null;

  function modalFresh(key, ttl) {
    const at = modalCacheAt.get(key) || 0;
    return Date.now() - at < ttl;
  }

  function markModalFresh(key) {
    modalCacheAt.set(key, Date.now());
  }

  function clearRenderMore() {
    if (renderMoreObserver) {
      renderMoreObserver.disconnect();
      renderMoreObserver = null;
    }
    if (renderSentinel && renderSentinel.parentNode) {
      renderSentinel.parentNode.removeChild(renderSentinel);
    }
    renderSentinel = null;
  }

  function armRenderMore() {
    if (renderSentinel) return;
    const grid = el('grid');
    renderSentinel = document.createElement('div');
    renderSentinel.className = 'grid-sentinel';
    grid.insertAdjacentElement('afterend', renderSentinel);
    if ('IntersectionObserver' in window) {
      renderMoreObserver = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) appendRenderChunk();
        },
        { rootMargin: '800px' }
      );
      renderMoreObserver.observe(renderSentinel);
    }
  }

  function appendRenderChunk() {
    const grid = el('grid');
    if (!grid) return;
    const slice = state.items.slice(renderCursor, renderCursor + RENDER_CHUNK);
    if (!slice.length) {
      clearRenderMore();
      return;
    }
    const frag = document.createDocumentFragment();
    slice.forEach((item) => frag.appendChild(buildCard(item)));
    grid.appendChild(frag);
    renderCursor += slice.length;
    hydrateAvatars(grid);
    if (renderCursor >= state.items.length) {
      clearRenderMore();
      return;
    }
    armRenderMore();
    requestAnimationFrame(() => {
      if (
        renderSentinel &&
        renderSentinel.getBoundingClientRect().top < window.innerHeight + 800
      ) {
        appendRenderChunk();
      }
    });
  }

  function renderGrid() {
    const grid = el('grid');
    clearRenderMore();
    grid.innerHTML = '';
    el('grid-empty').classList.toggle('hidden', state.items.length > 0);
    el('grid-empty').textContent = state.keyword ? '没有匹配的语录。' : '这里还没有语录。';
    el('page-label').textContent = `第 ${state.page} / ${state.pages} 页 · ${state.total} 张 · ${fmtBytes(state.totalBytes)}`;
    el('btn-prev').disabled = state.page <= 1;
    el('btn-next').disabled = state.page >= state.pages;
    renderCursor = 0;
    if (!renderGridVirtual()) {
      grid.style.gridTemplateColumns = `repeat(${gridColumns()}, minmax(0, 1fr))`;
      appendRenderChunk();
    }
  }

  // ------------------------------------------------------------------ //
  // 虚拟列表（v2.17.7）：固定行高 + 绝对定位，只为视口附近的卡片建 DOM
  // ------------------------------------------------------------------ //
  const VIRTUAL_MIN_ITEMS = 40;
  const VIRTUAL_BUFFER_ROWS = 2;
  const VIRTUAL_GAP = 14;
  const VIRTUAL_CARD_H = 324;
  const VIRTUAL_THUMB_H = 160;
  const VIRTUAL_MIN_COL_W = 196;
  let vRows = new Map();
  let vState = null;
  let vRaf = 0;
  let vResizeTimer = 0;

  function vMeasure() {
    const grid = el('grid');
    if (!grid) return null;
    const width = grid.clientWidth || 0;
    if (!width) return null;
    const cols = Math.max(
      1,
      Math.min(
        GRID_MAX_COLS,
        Math.floor((width + VIRTUAL_GAP) / (VIRTUAL_MIN_COL_W + VIRTUAL_GAP))
      )
    );
    const cardW = (width - VIRTUAL_GAP * (cols - 1)) / cols;
    const rows = Math.ceil(state.items.length / cols) || 0;
    return { width, cols, cardW, rows };
  }

  function vRenderRange(m) {
    const grid = el('grid');
    if (!grid || !vState) return;
    const rowH = VIRTUAL_CARD_H + VIRTUAL_GAP;
    const top = grid.getBoundingClientRect().top;
    const offset = Math.max(0, -top);
    const viewH = window.innerHeight || 800;
    const r0 = Math.max(0, Math.floor(offset / rowH) - VIRTUAL_BUFFER_ROWS);
    const r1 = Math.min(
      m.rows - 1,
      Math.floor((offset + viewH) / rowH) + VIRTUAL_BUFFER_ROWS
    );
    if (vState.lastR0 === r0 && vState.lastR1 === r1) return;
    vState.lastR0 = r0;
    vState.lastR1 = r1;
    for (const [row, nodes] of vRows) {
      if (row < r0 || row > r1) {
        nodes.forEach((node) => node.remove());
        vRows.delete(row);
      }
    }
    for (let row = r0; row <= r1; row++) {
      if (vRows.has(row)) continue;
      const nodes = [];
      const frag = document.createDocumentFragment();
      for (let col = 0; col < m.cols; col++) {
        const index = row * m.cols + col;
        if (index >= state.items.length) break;
        const card = buildCard(state.items[index]);
        card.style.position = 'absolute';
        card.style.width = m.cardW + 'px';
        card.style.height = VIRTUAL_CARD_H + 'px';
        card.style.left = col * (m.cardW + VIRTUAL_GAP) + 'px';
        card.style.top = row * rowH + 'px';
        frag.appendChild(card);
        nodes.push(card);
      }
      grid.appendChild(frag);
      vRows.set(row, nodes);
    }
    hydrateAvatars(grid);
  }

  function vScheduleRender() {
    if (vRaf) return;
    vRaf = requestAnimationFrame(() => {
      vRaf = 0;
      if (!vState) return;
      const m = vMeasure();
      if (!m) return;
      if (m.cols !== vState.cols || Math.abs(m.width - vState.width) > 1) {
        vRebuild();
        return;
      }
      vRenderRange(m);
    });
  }

  function vRebuild() {
    if (!vState) return;
    const grid = el('grid');
    const m = vMeasure();
    if (!grid || !m) return;
    Object.assign(vState, m);
    for (const nodes of vRows.values()) nodes.forEach((node) => node.remove());
    vRows = new Map();
    const height = m.rows * (VIRTUAL_CARD_H + VIRTUAL_GAP) - VIRTUAL_GAP;
    grid.style.height = Math.max(0, height) + 'px';
    vState.lastR0 = -1;
    vState.lastR1 = -1;
    vRenderRange(m);
  }

  function vClear() {
    if (vResizeTimer) {
      clearTimeout(vResizeTimer);
      vResizeTimer = 0;
    }
    if (vState) {
      window.removeEventListener('scroll', vState.onScroll);
      window.removeEventListener('resize', vState.onResize);
    }
    vState = null;
    vRows = new Map();
    const grid = el('grid');
    if (grid) {
      grid.classList.remove('grid-virtual');
      grid.style.height = '';
      grid.style.removeProperty('--v-thumb-h');
    }
  }

  function renderGridVirtual() {
    const grid = el('grid');
    if (!grid || state.items.length < VIRTUAL_MIN_ITEMS) {
      vClear();
      return false;
    }
    vClear();
    const m = vMeasure();
    if (!m || !m.rows) return false;
    vState = Object.assign({}, m);
    vState.onScroll = () => vScheduleRender();
    vState.onResize = () => {
      clearTimeout(vResizeTimer);
      vResizeTimer = setTimeout(() => {
        if (vState) vRebuild();
      }, 160);
    };
    grid.classList.add('grid-virtual');
    grid.style.setProperty('--v-thumb-h', VIRTUAL_THUMB_H + 'px');
    grid.style.height =
      Math.max(0, m.rows * (VIRTUAL_CARD_H + VIRTUAL_GAP) - VIRTUAL_GAP) + 'px';
    window.addEventListener('scroll', vState.onScroll, { passive: true });
    window.addEventListener('resize', vState.onResize);
    vRenderRange(m);
    return true;
  }

  function buildCard(item) {
    const card = document.createElement('figure');
    card.className = 'card' + (state.selected.has(item.name) ? ' selected' : '');

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = state.selected.has(item.name);
    checkbox.title = item.name;
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) state.selected.add(item.name);
      else state.selected.delete(item.name);
      card.classList.toggle('selected', checkbox.checked);
      updateSelectionUi();
    });

    const image = document.createElement('img');
    image.className = 'thumb';
    image.alt = item.name;
    image.loading = 'lazy';
    image.addEventListener('click', () => openLightbox(item));

    const caption = document.createElement('figcaption');
    caption.className = 'meta';
    const who = document.createElement('div');
    who.className = 'who subject-who';
    const assigned = isSubjectAssigned(item);
    const subjects = itemSubjects(item);
    if (subjects.length > 1) {
      const stack = document.createElement('span');
      stack.className = 'subject-avatar-stack';
      const shas = subjects.filter((s) => s.avatar_sha);
      const showList = shas.length ? shas.slice(0, 3) : subjects.slice(0, 3);
      showList.forEach((s) => {
        stack.appendChild(avatarNode(s.avatar_sha || '', 'card-avatar'));
      });
      if (subjects.length > 3) {
        const more = document.createElement('span');
        more.className = 'subject-avatar-more';
        more.textContent = `+${subjects.length - 3}`;
        stack.appendChild(more);
      }
      who.appendChild(stack);
    } else if (item.subject_avatar_sha) {
      who.appendChild(avatarNode(item.subject_avatar_sha, 'card-avatar'));
    } else if (!assigned) {
      who.appendChild(avatarNode('', 'card-avatar'));
    }
    const whoText = document.createElement('span');
    whoText.textContent = assigned ? subjectLabel(item) : (subjectLabel(item) || '未指定归属');
    if (!assigned) whoText.className = 'subject-unassigned';
    who.appendChild(whoText);
    if (subjects.length > 1) {
      const badge = document.createElement('span');
      badge.className = 'subject-multi-badge';
      badge.textContent = `${subjects.length}人`;
      who.appendChild(badge);
    }
    who.title = assigned
      ? `语录归属：${subjectLabel(item)}（点此修改，支持多人）`
      : '点此指定语录归属人物（支持多人）';
    who.addEventListener('click', () => openAssign('single', [item.name], subjects));
    caption.appendChild(who);
    const when = document.createElement('div');
    when.className = 'when';
    when.textContent = `${fmtTime(item.ts)} · ${fmtBytes(item.size)}`;
    caption.appendChild(when);
    if (item.caption) {
      const tagline = document.createElement('div');
      tagline.className = 'tagline';
      tagline.textContent = item.caption;
      caption.appendChild(tagline);
    }
    if (item.user_id) {
      const byLine = document.createElement('div');
      byLine.className = 'byline';
      byLine.textContent = '投稿：' + whoLabel(item);
      caption.appendChild(byLine);
    }
    caption.insertAdjacentHTML('beforeend', semanticLine(item));

    card.appendChild(checkbox);
    card.appendChild(image);
    card.appendChild(caption);
    if (item.restricted) {
      const flag = document.createElement('span');
      flag.className = 'restricted-flag';
      flag.textContent = '限制级';
      card.appendChild(flag);
    }

    if (item.score != null) {
      const score = document.createElement('span');
      score.className = 'semscore';
      score.textContent = '相似 ' + Number(item.score).toFixed(3);
      score.title = '向量相似度';
      card.appendChild(score);
    }

    const task = async () => {
      const mode = state.thumbAvailable ? 'thumb' : 'original';
      const cacheKey = thumbCacheKey(state.groupId, item.name, mode);
      try {
        const cached = thumbCacheGet(cacheKey);
        if (cached) {
          image.src = cached;
          return;
        }
        const url = await fetchThumbBatched(state.groupId, item.name, mode);
        image.src = url;
      } catch (error) {
        if (state.thumbAvailable) {
          state.thumbAvailable = false;
          el('badge-thumb').classList.add('hidden');
          try {
            const fallback = await apiGet(EP.image, {
              group_id: state.groupId,
              name: item.name,
              size: 'original',
            });
            image.src = fallback.data_url;
            return;
          } catch (inner) {
            /* 落到下面的失败提示 */
          }
        }
        image.alt = '加载失败：' + item.name;
      }
    };

    if (observer) {
      image.__thumbTask = task;
      observer.observe(image);
    } else {
      enqueueThumb(task);
    }
    return card;
  }

  function updateSelectionUi() {
    el('selection-count').textContent = `已选 ${state.selected.size}`;
    el('btn-assign').disabled = state.selected.size === 0;
    const addToCollection = el('btn-add-to-collection');
    if (addToCollection) addToCollection.disabled = state.selected.size === 0;
    const markRestrictedBtn = el('btn-mark-restricted');
    if (markRestrictedBtn) markRestrictedBtn.disabled = state.selected.size === 0;
    const unmarkRestrictedBtn = el('btn-unmark-restricted');
    if (unmarkRestrictedBtn) unmarkRestrictedBtn.disabled = state.selected.size === 0;
  }

  async function openLightbox(item, groupId) {
    const box = el('lightbox');
    const img = el('lightbox-img');
    const gid = groupId || state.groupId;
    state.lightboxItem = item;
    state.lightboxGroupId = gid;
    img.src = '';
    el('lightbox-meta').textContent = '正在加载原图…';
    box.classList.remove('hidden');
    try {
      const data = await apiGet(EP.image, {
        group_id: gid,
        name: item.name,
        size: 'original',
      });
      img.src = data.data_url;
      const size = data.width && data.height ? `${data.width}×${data.height} · ` : '';
      const subjects = itemSubjects(item);
      const subject = isSubjectAssigned(item)
        ? subjects.length > 1
          ? `归属（${subjects.length} 人）：${subjectLabel(item)}`
          : `归属：${subjectLabel(item)}${item.subject_user_id ? `（QQ ${item.subject_user_id}）` : ''}`
        : item.subject_name
          ? `归属待确认：${item.subject_name}`
          : '归属：未指定';
      let text =
        `${subject} · ${fmtTime(item.ts)} · ${size}${fmtBytes(item.size)} · ${item.name}`;
      if (item.user_id) text += `\n投稿人：${whoLabel(item)}（QQ ${item.user_id}）`;
      if (item.caption) text += `\n描述：${item.caption}`;
      if (item.tags && item.tags.length) text += `\n标签：${item.tags.join('、')}`;
      if (item.semantic_text) text += `\n图中文字：${item.semantic_text}`;
      if (item.score != null) text += `\n相似度：${Number(item.score).toFixed(4)}`;
      el('lightbox-meta').textContent = text;
    } catch (error) {
      el('lightbox-meta').textContent = '加载失败：' + (error && error.message ? error.message : error);
    }
  }

  function closeLightbox() {
    el('lightbox').classList.add('hidden');
    el('lightbox-img').src = '';
    state.lightboxItem = null;
    state.lightboxGroupId = '';
  }

  // ------------------------------------------------------------------ //
  // 批量操作
  // ------------------------------------------------------------------ //
  async function deleteSelected() {
    const names = Array.from(state.selected);
    if (!names.length) {
      toast('请先选择要删除的语录');
      return;
    }
    if (!(await uiConfirm(`确定删除选中的 ${names.length} 张语录吗？此操作不可恢复。`))) return;
    try {
      const result = await apiPost(EP.deleteQuotes, { group_id: state.groupId, names });
      toast(`已删除 ${(result.deleted || []).length} 张`);
      state.selected.clear();
      updateSelectionUi();
      await loadOverview();
      await loadQuotes();
    } catch (error) {
      toast('删除失败：' + (error && error.message ? error.message : error));
    }
  }

  async function moveSelected() {
    const names = Array.from(state.selected);
    const target = el('move-target').value;
    if (!names.length) {
      toast('请先选择要移动的语录');
      return;
    }
    if (!target) {
      toast('请先选择目标群');
      return;
    }
    if (!(await uiConfirm(`把选中的 ${names.length} 张语录移动到 ${target}？`))) return;
    try {
      const result = await apiPost(EP.moveQuotes, {
        from_group: state.groupId,
        to_group: target,
        names,
      });
      toast(`已移动 ${(result.moved || []).length} 张到 ${target}`);
      state.selected.clear();
      updateSelectionUi();
      await loadOverview();
      await loadQuotes();
    } catch (error) {
      toast('移动失败：' + (error && error.message ? error.message : error));
    }
  }

  async function deleteWholeGroup() {
    if (!state.groupId) return;
    if (!(await uiConfirm(`确定清空群 ${state.groupId} 的全部语录吗？此操作不可恢复！`))) return;
    if (!(await uiConfirm('再确认一次：目录会被整个删除。'))) return;
    try {
      const result = await apiPost(EP.deleteGroup, { group_id: state.groupId, confirm: true });
      toast(`已清空 ${result.deleted || 0} 张语录`);
      state.groupId = null;
      state.selected.clear();
      updateSelectionUi();
      await loadOverview();
    } catch (error) {
      toast('清空失败：' + (error && error.message ? error.message : error));
    }
  }

  // ------------------------------------------------------------------ //
  // 群设置
  // ------------------------------------------------------------------ //
  async function loadSettings() {
    if (!state.groupId) return;
    try {
      const data = await apiGet(EP.settings, { group_id: state.groupId });
      state.settings = data;
      el('settings-form').classList.remove('hidden');
      el('settings-empty').classList.add('hidden');
      el('settings-group').textContent = '群 ' + state.groupId;
      const radios = document.querySelectorAll('input[name="mode"]');
      radios.forEach((radio) => {
        radio.checked = Number(radio.value) === Number(data.mode);
      });
      el('set-coldown').value = data.coldown;
      el('set-prob').value = data.poke_prob;
      el('set-remember').checked = data.remember !== false;
      el('set-recall').checked = data.recall !== false;
      el('set-auto-recall').checked = data.auto_recall === true;
      el('set-auto-tag').checked = data.auto_tag !== false;
      el('set-trash-days').value = Number(data.trash_keep_days || 30);
      el('set-alias-learn').checked = data.alias_learn !== false;
      el('set-alias-every').value = Number(data.alias_learn_every || 40);
      el('set-auto-semantic').checked = data.auto_semantic !== false;
      el('set-auto-semantic-hours').value = Number(data.auto_semantic_hours || 24);
      el('set-auto-rating').checked = data.auto_rating !== false;
      el('set-allow-restricted').checked = !!data.allow_restricted;
      if (el('set-temp-pool')) el('set-temp-pool').checked = data.temp_pool_enabled !== false;
      if (el('set-temp-pool-size')) el('set-temp-pool-size').value = Number(data.temp_pool_size || 30);
      if (el('set-temp-pool-ratio')) {
        const rawRatio = data.temp_pool_active_ratio != null ? Number(data.temp_pool_active_ratio) : 0.8;
        el('set-temp-pool-ratio').value = Math.round((rawRatio > 1 ? rawRatio : rawRatio * 100));
      }
    } catch (error) {
      toast('读取群设置失败：' + (error && error.message ? error.message : error));
    }
  }

  async function rebindQuotes() {
    const ok = await uiConfirm(
      '将按「俗名 → QQ 当前昵称」重新核对所有语录的归属，并刷新语义索引里的 speaker。\n' +
        '语录较多时可能需要几秒，开始吗？',
      { okText: '开始重填' }
    );
    if (!ok) return;
    toast('正在重填全部归属…');
    try {
      const data = await apiPost(EP.quotesRebind, {});
      toast(
        `重填完成：扫描 ${data.scanned} 条 / 新归属 ${data.assigned} 条 / 改名 ${data.renamed} 条` +
          ` / 语义 ${data.semantic} 条`
      );
      await loadOverview();
      if (state.groupId) {
        try {
          await loadQuotes();
        } catch (_) {
          /* ignore */
        }
      }
    } catch (error) {
      toast('重填失败：' + (error && error.message ? error.message : error));
    }
  }

  async function markRestricted(value) {
    if (!state.groupId || state.selected.size === 0) return;
    const names = Array.from(state.selected);
    try {
      const data = await apiPost(EP.quotesRestricted, {
        group_id: state.groupId,
        names,
        restricted: value,
      });
      toast(`${value ? '已标为限制级' : '已取消限制级'} ${data.updated} 条`);
      state.selected.clear();
      updateSelectionUi();
      await loadQuotes();
    } catch (error) {
      toast('标记失败：' + (error && error.message ? error.message : error));
    }
  }

  async function scanRating() {
    const ok = await uiConfirm(
      '将按描述/标签关键词重新识别全部语录的限制级标记（手动标记的不会被覆盖）。开始吗？',
      { okText: '开始识别' }
    );
    if (!ok) return;
    toast('正在识别限制级…');
    try {
      const data = await apiPost(EP.quotesAutoRating, {
        group_id: state.groupId,
        overwrite: false,
      });
      toast(
        `识别完成：扫描 ${data.scanned} / 更新 ${data.updated} / 限制级 ${data.restricted} 条`
      );
      await loadQuotes();
    } catch (error) {
      toast('识别失败：' + (error && error.message ? error.message : error));
    }
  }

  async function saveSettings() {
    if (!state.groupId) return;
    const checked = document.querySelector('input[name="mode"]:checked');
    const body = {
      group_id: state.groupId,
      mode: checked ? Number(checked.value) : 0,
      coldown: Number(el('set-coldown').value || 0),
      poke_prob: Number(el('set-prob').value || 0),
      remember: !!el('set-remember').checked,
      recall: !!el('set-recall').checked,
      auto_recall: !!el('set-auto-recall').checked,
      auto_tag: !!el('set-auto-tag').checked,
      trash_keep_days: Number(el('set-trash-days').value || 30),
      alias_learn: !!el('set-alias-learn').checked,
      alias_learn_every: Number(el('set-alias-every').value || 40),
      auto_semantic: !!el('set-auto-semantic').checked,
      auto_semantic_hours: Number(el('set-auto-semantic-hours').value || 24),
      auto_rating: !!el('set-auto-rating').checked,
      allow_restricted: !!el('set-allow-restricted').checked,
      temp_pool_enabled: el('set-temp-pool') ? !!el('set-temp-pool').checked : true,
      temp_pool_size: el('set-temp-pool-size') ? Number(el('set-temp-pool-size').value || 30) : 30,
      temp_pool_active_ratio: el('set-temp-pool-ratio')
        ? Math.max(0, Math.min(100, Number(el('set-temp-pool-ratio').value || 80))) / 100
        : 0.8,
    };
    try {
      const data = await apiPost(EP.settings, body);
      toast(
        `设置已保存（权限 ${data.mode} / 冷却 ${data.coldown}s / 概率 ${data.poke_prob}` +
          `${data.remember === false ? ' / 不记忆语录' : ' / 记忆语录'}` +
          `${data.recall === false ? ' / 不召回语录' : ' / 可召回语录'}` +
          `${data.auto_recall === true ? ' / 自动补发' : ''}` +
          `${data.temp_pool_enabled === false ? ' / 临时池关' : ` / 临时池 ${data.temp_pool_size || 30} 张`}）`
      );
      await loadOverview();
      await loadTempPool();
    } catch (error) {
      toast('保存失败：' + (error && error.message ? error.message : error));
    }
  }

  async function loadTempPool() {
    if (!state.groupId || !el('temp-pool-box')) return;
    try {
      const data = await apiGet(EP.tempPool, { group_id: state.groupId });
      renderTempPool(data);
    } catch (error) {
      if (el('temp-pool-summary')) {
        el('temp-pool-summary').textContent =
          '读取临时语录池失败：' + (error && error.message ? error.message : error);
      }
    }
  }

  async function refreshTempPool() {
    if (!state.groupId) return;
    const btn = el('btn-temp-pool-refresh');
    if (btn) btn.disabled = true;
    try {
      const data = await apiPost(EP.tempPoolRefresh, { group_id: state.groupId });
      renderTempPool(data);
      toast(
        `临时语录池已刷新：共 ${(data.items || []).length} 张（活跃 ${data.active_slots || 0} + 探索 ${data.explore_slots || 0}）`
      );
    } catch (error) {
      toast('刷新临时语录池失败：' + (error && error.message ? error.message : error));
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function renderTempPool(data) {
    if (!data || !el('temp-pool-box')) return;
    const winEl = el('temp-pool-window');
    const sumEl = el('temp-pool-summary');
    const wEl = el('temp-pool-weights');
    const prevEl = el('temp-pool-preview');
    if (winEl) winEl.textContent = data.window_label || '-';
    const items = Array.isArray(data.items) ? data.items : [];
    const built = data.built_at ? fmtTime(data.built_at) : '-';
    if (sumEl) {
      if (data.enabled === false) {
        sumEl.textContent = '当前已关闭小时临时语录池（随机语录直接从全库抽取）。';
      } else if (data.fallback) {
        sumEl.textContent =
          `当前小时发言 ${data.total_messages || 0} 条，尚无匹配活跃人物 → 自动回退全库抽取（探索 ${items.length} 张 · ${built}）。`;
      } else {
        sumEl.textContent =
          `区间发言 ${data.total_messages || 0} 条 · 池内 ${items.length} 张` +
          `（活跃 ${data.active_slots || 0} + 探索 ${data.explore_slots || 0}）· ${built}`;
      }
    }
    if (wEl) {
      wEl.innerHTML = '';
      const weights = (data.weights || []).filter((w) => Number(w.msg_count || 0) > 0).slice(0, 6);
      if (!weights.length) {
        const empty = document.createElement('div');
        empty.className = 'muted hint';
        empty.textContent = '本小时暂无群友发言统计';
        wEl.appendChild(empty);
      } else {
        weights.forEach((w) => {
          const row = document.createElement('div');
          row.className = 'temp-pool-wrow';
          const pct = Math.round(Number(w.weight || 0) * 100);
          const statText =
            Number(w.eligible_quotes || 0) > 0
              ? `${w.msg_count} 条 · ${pct}% · ${w.quota || 0} 张`
              : `${w.msg_count} 条 · 无语录`;
          row.innerHTML =
            `<div class="temp-pool-wmeta">` +
            `<span class="temp-pool-wname" title="${escapeHtml(w.display_name || w.person_id)}">${escapeHtml(w.display_name || w.person_id)}</span>` +
            `<span class="temp-pool-wstat">${escapeHtml(statText)}</span>` +
            `</div>` +
            `<div class="temp-pool-bar"><div class="temp-pool-bar-fill" style="width:${Math.max(3, Math.min(100, pct))}%"></div></div>`;
          wEl.appendChild(row);
        });
      }
    }
    if (prevEl) {
      prevEl.innerHTML = '';
      items.slice(0, 12).forEach((item) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'temp-pool-chip' + (item.source === 'explore' ? ' explore' : '');
        const label = item.display_name || item.caption || item.name;
        chip.title =
          `${item.source === 'explore' ? '[全库探索]' : '[活跃权重]'} ` +
          `${item.display_name || '未归属'}${item.caption ? ' · ' + item.caption : ''} (${item.name})`;
        chip.innerHTML = `<span class="temp-pool-dot"></span><span>${escapeHtml(label)}</span>`;
        chip.addEventListener('click', () =>
          openLightbox(
            {
              name: item.name,
              ts: 0,
              size: 0,
              caption: item.caption || '',
              subject_display_name: item.display_name || '',
              subject_person_id: item.person_id || '',
            },
            state.groupId
          )
        );
        prevEl.appendChild(chip);
      });
    }
  }

  // ------------------------------------------------------------------ //
  // 语义化（V2）
  // ------------------------------------------------------------------ //
  async function loadSemanticStatus() {
    try {
      const data = await apiGet(EP.semanticStatus, { group_id: state.groupId || '' });
      state.semantic = data;
      renderSemanticStatus();
    } catch (error) {
      el('semantic-status').textContent =
        '读取语义状态失败：' + (error && error.message ? error.message : error);
    }
  }

  function renderSemanticStatus() {
    const data = state.semantic;
    if (!data) return;
    const provider = el('semantic-provider');
    const embedding = data.embedding || {};
    if (embedding.ready) {
      provider.className = 'badge ok';
      if (embedding.id === 'local-bm25') {
        provider.textContent = '本地 BM25 · 免模型';
      } else {
        const prefix = embedding.mode === 'custom' ? '自定义向量' : '向量';
        const dimText = embedding.dimension ? `${embedding.dimension} 维` : '自动维度';
        provider.textContent = `${prefix} ${embedding.model || embedding.id} · ${dimText}`;
      }
    } else {
      provider.className = 'badge err';
      provider.textContent = embedding.mode === 'custom'
        ? '自定义向量未就绪'
        : embedding.mode === 'provider'
          ? '指定向量不可用'
          : '未找到向量模型';
    }

    const totals = data.totals || {};
    const group = state.groupId
      ? (data.groups || []).find((item) => item.group_id === state.groupId)
      : null;
    if (group) {
      el('semantic-group-line').textContent =
        `语义索引：已处理 ${group.done} · 待处理 ${group.pending} · 失败 ${group.failed}` +
        (group.vectorless ? ` · 无向量 ${group.vectorless}` : '') +
        (group.stale ? ` · 索引过期 ${group.stale}` : '');
    } else {
      el('semantic-group-line').textContent =
        `语义索引：已处理 ${totals.done || 0} · 待处理 ${totals.pending || 0} · 失败 ${totals.failed || 0}` +
        (totals.stale ? ` · 索引过期 ${totals.stale}` : '');
    }

    if (!data.caption_provider_id) {
      el('semantic-status').textContent =
        '未配置语义/视觉模型：点击「模型配置」指定宿主模型或 OpenAI 兼容接口。';
    } else if (!data.task || !data.task.running) {
      const semMode = data.semantic_mode || 'auto';
      const semLabel = semMode === 'custom'
        ? `自定义语义模型 ${data.semantic_model || data.caption_provider_id}`
        : semMode === 'provider'
          ? `指定语义模型 ${data.caption_provider_id}`
          : data.caption_provider_id === 'local-bm25'
            ? '本地 BM25 模式'
            : `视觉模型 ${data.caption_provider_id}`;
      const staleHint = totals.stale ? `（有 ${totals.stale} 条旧模型索引建议全部重做）` : '';
      el('semantic-status').textContent =
        `${semLabel} · 共 ${totals.total || 0} 张，` +
        `待处理 ${totals.pending || 0} 张，失败 ${totals.failed || 0} 张。${staleHint}`;
    }
    renderTask(data.task);
    if (data.task && data.task.running) startTaskPolling();
  }

  // ------------------------------------------------------------------ //
  // 模型配置弹窗（向量模型 + 语义模型）
  // ------------------------------------------------------------------ //
  const modelConfigState = {
    capabilities: null,
    config: null,
    busy: false,
  };

  function setModelTestOutput(elemId, text, kind) {
    const node = el(elemId);
    if (!node) return;
    node.textContent = text || '';
    node.className = 'mc-test-result ' + (kind || 'muted');
  }

  function fillModeOptions(selectEl, supportsHost, isEmbedding) {
    if (!selectEl) return;
    selectEl.innerHTML = '';
    const opts = supportsHost
      ? [
          { value: 'auto', label: isEmbedding ? '跟随 AstrBot 默认向量模型' : '跟随 AstrBot 默认视觉/对话模型' },
          { value: 'provider', label: isEmbedding ? '指定 AstrBot 已配置的向量 Provider' : '指定 AstrBot 已配置的模型 Provider' },
          { value: 'custom', label: '自定义 OpenAI 兼容接口' },
        ]
      : [
          { value: 'auto', label: isEmbedding ? '本地内置 BM25 词法索引（免模型）' : '本地免模型模式（仅索引文本/标签）' },
          { value: 'custom', label: '自定义 OpenAI 兼容接口' },
        ];
    opts.forEach((opt) => {
      const node = document.createElement('option');
      node.value = opt.value;
      node.textContent = opt.label;
      selectEl.appendChild(node);
    });
  }

  function fillProviderOptions(selectEl, providers, selectedId, emptyText) {
    if (!selectEl) return;
    selectEl.innerHTML = '';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = providers.length ? '请选择 Provider…' : emptyText;
    selectEl.appendChild(placeholder);
    const ids = new Set();
    providers.forEach((item) => {
      const id = String(item.id || '');
      if (!id) return;
      ids.add(id);
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = item.label || id;
      selectEl.appendChild(opt);
    });
    if (selectedId && !ids.has(selectedId)) {
      const missing = document.createElement('option');
      missing.value = selectedId;
      missing.textContent = `${selectedId}（当前未找到）`;
      selectEl.appendChild(missing);
    }
    selectEl.value = selectedId || '';
  }

  function syncModelConfigVisibility() {
    const caps = modelConfigState.capabilities || {};
    const supportsHost = Boolean(caps.supports_host_provider);

    const embMode = (el('mc-emb-mode') && el('mc-emb-mode').value) || 'auto';
    if (el('mc-emb-provider-wrap')) {
      el('mc-emb-provider-wrap').classList.toggle('hidden', !supportsHost || embMode !== 'provider');
    }
    if (el('mc-emb-custom-wrap')) {
      el('mc-emb-custom-wrap').classList.toggle('hidden', embMode !== 'custom');
    }
    if (el('mc-emb-badge')) {
      el('mc-emb-badge').textContent = embMode === 'custom' ? 'CUSTOM' : embMode === 'provider' ? 'PROVIDER' : 'AUTO';
      el('mc-emb-badge').className = 'badge ' + (embMode === 'custom' ? 'ok' : 'muted');
    }

    const semMode = (el('mc-sem-mode') && el('mc-sem-mode').value) || 'auto';
    if (el('mc-sem-provider-wrap')) {
      el('mc-sem-provider-wrap').classList.toggle('hidden', !supportsHost || semMode !== 'provider');
    }
    if (el('mc-sem-custom-wrap')) {
      el('mc-sem-custom-wrap').classList.toggle('hidden', semMode !== 'custom');
    }
    if (el('mc-sem-badge')) {
      el('mc-sem-badge').textContent = semMode === 'custom' ? 'CUSTOM' : semMode === 'provider' ? 'PROVIDER' : 'AUTO';
      el('mc-sem-badge').className = 'badge ' + (semMode === 'custom' ? 'ok' : 'muted');
    }
  }

  function populateModelConfigModal(config, caps) {
    modelConfigState.config = config || {};
    modelConfigState.capabilities = caps || {};
    const supportsHost = Boolean(caps && caps.supports_host_provider);
    const emb = (config && config.embedding) || {};
    const sem = (config && config.semantic) || {};

    fillModeOptions(el('mc-emb-mode'), supportsHost, true);
    fillModeOptions(el('mc-sem-mode'), supportsHost, false);
    fillProviderOptions(
      el('mc-emb-provider'),
      (caps && caps.embedding_providers) || [],
      emb.provider_id || '',
      '宿主未配置向量 Provider'
    );
    fillProviderOptions(
      el('mc-sem-provider'),
      (caps && caps.semantic_providers) || [],
      sem.provider_id || '',
      '宿主未配置模型 Provider'
    );

    const embModeVal = !supportsHost && emb.mode === 'provider' ? 'auto' : (emb.mode || 'auto');
    const semModeVal = !supportsHost && sem.mode === 'provider' ? 'auto' : (sem.mode || 'auto');
    el('mc-emb-mode').value = embModeVal;
    el('mc-sem-mode').value = semModeVal;

    el('mc-emb-base-url').value = emb.base_url || '';
    el('mc-emb-api-key').value = '';
    el('mc-emb-clear-key').checked = false;
    el('mc-emb-key-hint').textContent = emb.has_api_key
      ? `已保存 Key：${emb.api_key_masked || '****'}`
      : '未设置 Key';
    el('mc-emb-model').value = emb.model || '';
    el('mc-emb-dim').value = String(emb.dimension || 0);
    el('mc-emb-timeout').value = String(emb.timeout || 45);

    el('mc-sem-base-url').value = sem.base_url || '';
    el('mc-sem-api-key').value = '';
    el('mc-sem-clear-key').checked = false;
    el('mc-sem-key-hint').textContent = sem.has_api_key
      ? `已保存 Key：${sem.api_key_masked || '****'}`
      : '未设置 Key';
    el('mc-sem-model').value = sem.model || '';
    el('mc-sem-timeout').value = String(sem.timeout || 60);

    setModelTestOutput('mc-emb-test-result', '', 'muted');
    setModelTestOutput('mc-sem-test-result', '', 'muted');
    syncModelConfigVisibility();
  }

  function collectModelConfigDraft() {
    const embDraft = {
      mode: (el('mc-emb-mode').value || 'auto').trim(),
      provider_id: (el('mc-emb-provider').value || '').trim(),
      base_url: (el('mc-emb-base-url').value || '').trim(),
      model: (el('mc-emb-model').value || '').trim(),
      dimension: Math.max(0, Number(el('mc-emb-dim').value || 0) || 0),
      timeout: Math.max(5, Math.min(180, Number(el('mc-emb-timeout').value || 45) || 45)),
      clear_api_key: Boolean(el('mc-emb-clear-key').checked),
    };
    const embKey = (el('mc-emb-api-key').value || '').trim();
    if (embKey) embDraft.api_key = embKey;

    const semDraft = {
      mode: (el('mc-sem-mode').value || 'auto').trim(),
      provider_id: (el('mc-sem-provider').value || '').trim(),
      base_url: (el('mc-sem-base-url').value || '').trim(),
      model: (el('mc-sem-model').value || '').trim(),
      timeout: Math.max(10, Math.min(300, Number(el('mc-sem-timeout').value || 60) || 60)),
      clear_api_key: Boolean(el('mc-sem-clear-key').checked),
    };
    const semKey = (el('mc-sem-api-key').value || '').trim();
    if (semKey) semDraft.api_key = semKey;

    return { embedding: embDraft, semantic: semDraft };
  }

  function setModelConfigBusy(busy) {
    modelConfigState.busy = Boolean(busy);
    ['mc-save', 'btn-mc-test-emb', 'btn-mc-test-sem', 'btn-mc-test-all'].forEach((id) => {
      const btn = el(id);
      if (btn) btn.disabled = modelConfigState.busy;
    });
  }

  async function openModelConfig() {
    const modal = el('model-config-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    setModelConfigBusy(true);
    try {
      const data = await apiGet(EP.semanticModels);
      populateModelConfigModal(data.config || {}, data.capabilities || {});
    } catch (error) {
      toast('读取模型配置失败：' + (error && error.message ? error.message : error));
      closeModelConfig();
    } finally {
      setModelConfigBusy(false);
    }
  }

  function closeModelConfig() {
    const modal = el('model-config-modal');
    if (modal) modal.classList.add('hidden');
  }

  async function testModelConfig(target) {
    if (modelConfigState.busy) return;
    const draft = collectModelConfigDraft();
    setModelConfigBusy(true);
    if (target === 'embedding' || target === 'both') {
      setModelTestOutput('mc-emb-test-result', '正在测试向量连接…', 'muted');
    }
    if (target === 'semantic' || target === 'both') {
      setModelTestOutput('mc-sem-test-result', '正在测试语义模型连接…', 'muted');
    }
    try {
      const res = await apiPost(EP.semanticModelsTest, { target, config: draft });
      if (res.embedding) {
        if (res.embedding.ok) {
          const dimPart = res.embedding.dimension ? `${res.embedding.dimension} 维` : (res.embedding.note || '就绪');
          setModelTestOutput(
            'mc-emb-test-result',
            `✓ 连接成功 · ${res.embedding.model || res.embedding.id} (${dimPart}) · ${res.embedding.latency_ms}ms`,
            'ok'
          );
        } else {
          setModelTestOutput(
            'mc-emb-test-result',
            `✗ 失败：${res.embedding.error || '未知错误'}`,
            'err'
          );
        }
      }
      if (res.semantic) {
        if (res.semantic.ok) {
          const preview = res.semantic.preview ? ` · 回复「${res.semantic.preview}」` : '';
          setModelTestOutput(
            'mc-sem-test-result',
            `✓ 连接成功 · ${res.semantic.model || res.semantic.id}${preview} · ${res.semantic.latency_ms}ms`,
            'ok'
          );
        } else {
          setModelTestOutput(
            'mc-sem-test-result',
            `✗ 失败：${res.semantic.error || '未知错误'}`,
            'err'
          );
        }
      }
    } catch (error) {
      const msg = error && error.message ? error.message : String(error);
      if (target === 'embedding' || target === 'both') setModelTestOutput('mc-emb-test-result', `✗ ${msg}`, 'err');
      if (target === 'semantic' || target === 'both') setModelTestOutput('mc-sem-test-result', `✗ ${msg}`, 'err');
    } finally {
      setModelConfigBusy(false);
    }
  }

  async function saveModelConfig() {
    if (modelConfigState.busy) return;
    const draft = collectModelConfigDraft();
    setModelConfigBusy(true);
    try {
      const data = await apiPost(EP.semanticModels, { config: draft });
      if (data.status) {
        state.semantic = data.status;
        renderSemanticStatus();
      } else {
        await loadSemanticStatus();
      }
      toast('模型配置已保存并立即生效');
      closeModelConfig();
    } catch (error) {
      toast('保存失败：' + (error && error.message ? error.message : error));
    } finally {
      setModelConfigBusy(false);
    }
  }

  function renderTask(task) {
    const running = !!(task && task.running);
    const total = Number((task && task.total) || 0);
    const processed = Number((task && task.processed) || 0);
    const percent = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 0;
    const fill = el('semantic-bar');
    fill.style.width = percent + '%';
    fill.classList.toggle('running', running);
    el('btn-semantic-run').disabled = running;
    el('btn-semantic-cancel').classList.toggle('hidden', !running);
    if (running) {
      el('semantic-status').textContent =
        `语义化进行中：${processed}/${total}（成功 ${task.ok || 0}，失败 ${task.failed || 0}）` +
        (task.current ? ` · 当前 ${task.current}` : '');
    } else if (task && task.finished_at) {
      el('semantic-status').textContent =
        `上次语义化：共 ${task.total || 0} 张，成功 ${task.ok || 0}，失败 ${task.failed || 0}` +
        (task.error ? ` · 错误 ${task.error}` : '');
    }
  }

  function stopTaskPolling() {
    if (state.taskTimer) {
      clearInterval(state.taskTimer);
      state.taskTimer = null;
    }
  }

  function startTaskPolling() {
    if (state.taskTimer) return;
    state.taskTimer = setInterval(async () => {
      try {
        const data = await apiGet(EP.semanticProgress);
        state.task = data.task || null;
        renderTask(state.task);
        if (!state.task || !state.task.running) {
          stopTaskPolling();
          await loadSemanticStatus();
          await loadOverview();
          await loadQuotes();
          toast('语义化任务已结束');
        }
      } catch (error) {
        stopTaskPolling();
      }
    }, TASK_POLL_MS);
  }

  async function runSemantic() {
    const scope = el('semantic-scope').value || 'pending';
    const target = state.groupId || '';
    const label = target ? `群 ${target}` : '全部群';
    if (!(await uiConfirm(`对${label}执行一键语义化（范围：${scope}）？会调用视觉与向量模型，耗时取决于图片数量。`))) {
      return;
    }
    try {
      const data = await apiPost(EP.semanticRun, { group_id: target, scope });
      state.task = data.task || null;
      renderTask(state.task);
      toast('语义化任务已启动');
      startTaskPolling();
    } catch (error) {
      toast('启动失败：' + (error && error.message ? error.message : error));
    }
  }

  async function cancelSemantic() {
    try {
      const data = await apiPost(EP.semanticRun, { action: 'cancel' });
      state.task = data.task || state.task;
      renderTask(state.task);
      toast('已请求取消，等待当前批次结束');
    } catch (error) {
      toast('取消失败：' + (error && error.message ? error.message : error));
    }
  }

  async function resetSemantic() {
    if (!state.groupId) {
      toast('请先选择一个群');
      return;
    }
    if (!(await uiConfirm(`清空群 ${state.groupId} 的语义索引吗？（语录图片不会被删除）`))) return;
    try {
      const data = await apiPost(EP.semanticReset, { group_id: state.groupId, confirm: true });
      toast(`已清空 ${data.cleared || 0} 条语义索引`);
      await loadSemanticStatus();
      await loadQuotes();
    } catch (error) {
      toast('清空失败：' + (error && error.message ? error.message : error));
    }
  }

  // ------------------------------------------------------------------ //
  // 发送记忆（V3）
  // ------------------------------------------------------------------ //
  async function loadSent() {
    try {
      const data = await apiGet(EP.sent, { group_id: state.groupId || '' });
      state.sent = data;
      renderSentStatus();
    } catch (error) {
      el('sent-line').textContent = '发送记忆：读取失败';
    }
  }

  function renderSentStatus() {
    const data = state.sent || {};
    const scope = state.groupId ? `群 ${state.groupId}` : '全部会话';
    let text = `发送记忆（${scope}）：已记录 ${data.total || 0} 条`;
    if (data.pending) text += ` · 待注入 ${data.pending} 条`;
    const hours = data.max_age ? Math.round(data.max_age / 3600) : 6;
    text += ` · 上限 ${data.keep || 5} 条 / ${hours} 小时`;
    el('sent-line').textContent = text;
  }

  async function clearSent() {
    const scope = state.groupId ? `群 ${state.groupId}` : '全部会话';
    if (!(await uiConfirm(`确定清空${scope}的发送记忆吗？`))) return;
    try {
      const data = await apiPost(EP.sent, { group_id: state.groupId || '' });
      toast(`已清空 ${data.cleared || 0} 条发送记忆`);
      await loadSent();
      await loadTagStatus();
      await loadFilterPeople();
    } catch (error) {
      toast('清空失败：' + (error && error.message ? error.message : error));
    }
  }

  function applySemanticMode() {
    state.mode = el('semantic-mode').checked ? 'semantic' : 'browse';
    const on = state.mode === 'semantic';
    el('search').placeholder = on
      ? '语义检索：描述你想要的画面 / 台词，回车搜索…'
      : '搜索投稿人 / 文件名 / 标签 / 图中文字…';
    el('min-score-wrap').classList.toggle('hidden', !on);
    el('min-score').value = state.minScore;
  }

  // ------------------------------------------------------------------ //
  // 语录归属：把语录指定给「被拍的那个人」
  // ------------------------------------------------------------------ //
  function isAssignMultiSelect() {
    return state.assign && (state.assign.mode === 'single' || state.assign.mode === 'multi');
  }

  function assignKeyOf(item) {
    return String((item && (item.person_id || item.pid || item.user_id)) || '');
  }

  function syncAssignChrome() {
    const multi = isAssignMultiSelect();
    const selBox = el('assign-selected');
    const modeBar = el('assign-mode-bar');
    const confirmBtn = el('assign-confirm');
    if (selBox) selBox.classList.toggle('hidden', !multi);
    if (modeBar) modeBar.classList.toggle('hidden', state.assign.mode !== 'multi');
    if (confirmBtn) confirmBtn.classList.toggle('hidden', !multi);
    if (modeBar && state.assign.mode === 'multi') {
      modeBar.querySelectorAll('[data-assign-mode]').forEach((btn) => {
        btn.classList.toggle(
          'active',
          btn.getAttribute('data-assign-mode') === (state.assign.assignMode || 'replace')
        );
      });
    }
    if (multi) renderAssignSelected();
  }

  function renderAssignSelected() {
    const selBox = el('assign-selected');
    const confirmBtn = el('assign-confirm');
    if (!selBox) return;
    const picked = state.assign.picked instanceof Map ? Array.from(state.assign.picked.values()) : [];
    selBox.innerHTML = '';
    if (!picked.length) {
      const empty = document.createElement('span');
      empty.className = 'assign-selected-empty';
      empty.textContent =
        state.assign.mode === 'multi'
          ? '尚未选择人物：点击下方人物可多选（支持多人对话语录）'
          : '当前无归属人物：点击下方人物可多选，或直接点「确定」清除归属';
      selBox.appendChild(empty);
    } else {
      picked.forEach((p) => {
        const chip = document.createElement('span');
        chip.className = 'assign-chip';
        const label = document.createElement('span');
        label.textContent = p.display_name || p.person_id || p.user_id;
        chip.appendChild(label);
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'assign-chip-remove';
        rm.title = '移除';
        rm.textContent = '×';
        rm.addEventListener('click', () => {
          state.assign.picked.delete(assignKeyOf(p));
          renderAssignSelected();
          renderAssignList();
        });
        chip.appendChild(rm);
        selBox.appendChild(chip);
      });
    }
    if (confirmBtn) {
      if (!picked.length) {
        confirmBtn.textContent = state.assign.mode === 'single' ? '清除归属' : '确定归属';
        confirmBtn.disabled = state.assign.mode === 'multi';
      } else {
        const verb =
          state.assign.mode === 'multi' && state.assign.assignMode === 'add'
            ? '追加归属'
            : '确定归属';
        confirmBtn.textContent = `${verb}（已选 ${picked.length} 人）`;
        confirmBtn.disabled = false;
      }
    }
  }

  function openAssign(mode, names, initialSubjects) {
    const list = (names || []).filter(Boolean);
    if (!list.length) {
      toast('请先选择语录');
      return;
    }
    const picked = new Map();
    if (mode === 'single' && Array.isArray(initialSubjects)) {
      initialSubjects.forEach((s) => {
        const key = assignKeyOf(s);
        if (!key) return;
        picked.set(key, {
          person_id: String(s.person_id || ''),
          user_id: String(s.user_id || ''),
          display_name: String(s.display_name || s.user_id || ''),
          avatar_sha: String(s.avatar_sha || ''),
        });
      });
    }
    state.assign = {
      open: true,
      mode,
      names: list,
      q: '',
      items: [],
      loading: false,
      picked,
      assignMode: 'replace',
    };
    el('assign-target').textContent =
      mode === 'multi'
        ? `为选中的 ${list.length} 张语录指定归属人物（可多选，支持覆盖或追加）：`
        : '为这条语录指定归属人物（支持勾选多人，如双人对话截图）：';
    el('assign-search').value = '';
    syncAssignChrome();
    el('assign-modal').classList.remove('hidden');
    loadAssignCandidates();
    el('assign-search').focus();
  }

  function closeAssign() {
    state.assign.open = false;
    el('assign-modal').classList.add('hidden');
  }

  async function loadAssignCandidates() {
    if (!state.assign.open) return;
    const list = el('assign-list');
    list.innerHTML = '<p class="muted hint">读取人物…</p>';
    state.assign.loading = true;
    try {
      const params = {
        q: state.assign.q,
        group_id: state.lightboxGroupId || state.groupId || '',
        page: 1,
        page_size: 60,
      };
      if (state.assign.mode === 'single' || state.assign.mode === 'multi') {
        const qNames = (state.assign.names || []).filter(Boolean).slice(0, 20);
        if (qNames.length) params.quote_names = qNames.join(',');
      } else if (state.assign.mode === 'name' && state.assign.targetName) {
        params.hint_name = state.assign.targetName;
      } else if (state.assign.mode === 'cluster') {
        const hints = (state.assign.names || []).filter(Boolean).slice(0, 10);
        if (hints.length) params.hint_name = hints.join(',');
      }
      const data = await apiGet(EP.identityList, params);
      state.assign.items = data.items || [];
      state.assign.matchHints = Array.isArray(data.match_hints) ? data.match_hints : [];
      renderAssignList();
    } catch (error) {
      list.innerHTML =
        `<p class="muted hint">读取失败：${escapeHtml(error && error.message ? error.message : error)}</p>`;
    } finally {
      state.assign.loading = false;
    }
  }

  function renderAssignList() {
    const list = el('assign-list');
    list.innerHTML = '';
    const multi = isAssignMultiSelect();
    const clearRow = document.createElement('button');
    clearRow.type = 'button';
    clearRow.className = 'assign-row assign-clear';
    clearRow.textContent = '清除归属（把语录标记为未指定）';
    clearRow.addEventListener('click', () => assignToTarget({ clear: true }));
    list.appendChild(clearRow);
    const rows = state.assign.items;
    if (!rows.length) {
      const empty = document.createElement('p');
      empty.className = 'muted hint';
      empty.textContent = '没有找到人物；可以先在「语录人物」里同步身份。';
      list.appendChild(empty);
      return;
    }
    const pickedMap = state.assign.picked instanceof Map ? state.assign.picked : new Map();
    const hasRec = rows.some((item) => item && (item.recommended || Number(item.match_score || 0) >= 0.35));
    let shownRecHead = false;
    let shownOtherHead = false;
    rows.forEach((item) => {
      const score = Number(item.match_score || 0);
      const isRec = Boolean(item.recommended) || score >= 0.35;
      if (hasRec && !state.assign.q) {
        if (isRec && !shownRecHead) {
          shownRecHead = true;
          const head = document.createElement('div');
          head.className = 'assign-section-label recommended';
          const hints = Array.isArray(state.assign.matchHints) ? state.assign.matchHints.slice(0, 3) : [];
          head.textContent = hints.length
            ? `高匹配推荐（按置信度/相似度置顶 · 线索：${hints.join(' / ')}）`
            : '高匹配推荐（按置信度/相似度置顶）';
          list.appendChild(head);
        } else if (!isRec && !shownOtherHead) {
          shownOtherHead = true;
          const head = document.createElement('div');
          head.className = 'assign-section-label';
          head.textContent = '其他群友';
          list.appendChild(head);
        }
      }
      const key = assignKeyOf(item);
      const isPicked = multi && key && pickedMap.has(key);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'assign-row' + (isRec ? ' recommended' : '') + (isPicked ? ' picked' : '');
      row.appendChild(avatarNode(item.avatar_sha, 'assign-avatar'));
      const info = document.createElement('div');
      info.className = 'assign-info';
      const uids = (item.user_ids || []).join(' / ');
      const pct = isRec ? Math.round(Math.max(0, Math.min(1, score)) * 100) : 0;
      const scoreHtml = isRec ? `<span class="assign-score">${pct}%</span>` : '';
      const reasonPrefix = item.match_reason
        ? `<span class="assign-reason">${escapeHtml(item.match_reason)}</span> · `
        : '';
      info.innerHTML =
        `<div class="person-name">${escapeHtml(personLabel(item))}${scoreHtml}</div>` +
        `<div class="person-meta">${reasonPrefix}QQ ${escapeHtml(uids)} · ${item.quote_count || 0} 条语录</div>`;
      row.appendChild(info);
      if (multi) {
        const badge = document.createElement('span');
        badge.className = 'assign-check';
        badge.textContent = isPicked ? '✓ 已选' : '选择';
        row.appendChild(badge);
        row.addEventListener('click', () => {
          if (!key) return;
          if (pickedMap.has(key)) {
            pickedMap.delete(key);
          } else {
            pickedMap.set(key, {
              person_id: String(item.person_id || ''),
              user_id: String((item.user_ids && item.user_ids[0]) || ''),
              display_name: personLabel(item),
              avatar_sha: String(item.avatar_sha || ''),
            });
          }
          renderAssignSelected();
          renderAssignList();
        });
      } else {
        row.addEventListener('click', () =>
          assignToTarget({ person_id: item.person_id, display_name: personLabel(item) })
        );
      }
      list.appendChild(row);
      hydrateAvatars(row);
    });
  }

  async function confirmAssignMulti() {
    const picked = state.assign.picked instanceof Map ? Array.from(state.assign.picked.values()) : [];
    if (!picked.length) {
      if (state.assign.mode === 'single') {
        await assignToTarget({ clear: true });
      } else {
        toast('请至少选择一个归属人物');
      }
      return;
    }
    const personIds = picked.map((p) => p.person_id).filter(Boolean);
    const userIds = picked.filter((p) => !p.person_id && p.user_id).map((p) => p.user_id);
    await assignToTarget({
      person_ids: personIds,
      user_ids: userIds,
      subjects: picked,
      mode: state.assign.mode === 'multi' ? (state.assign.assignMode || 'replace') : 'replace',
      display_name: picked.map((p) => p.display_name).filter(Boolean).join('、'),
    });
  }

  async function assignToTarget(target) {
    const names = state.assign.names.slice();
    if (!names.length) return;
    const gid = state.lightboxGroupId || state.groupId;
    try {
      if (target && target.clear) {
        await apiPost(EP.quotesSubject, { group_id: gid, names, clear: true });
        toast(`已清除 ${names.length} 张语录的归属`);
      } else if (state.assign.mode === 'cluster') {
        const body = { group_id: gid, names };
        if (target.person_id) body.person_id = target.person_id;
        else if (target.user_id) body.user_id = target.user_id;
        const result = await apiPost(EP.identityClusterMerge, body);
        toast(
          `已把 ${(result.names || names).length} 个昵称变体归并到「${result.display_name || '人物'}」，` +
            `${result.updated || 0} 条语录归到一处，并记住这些昵称`
        );
      } else if (state.assign.mode === 'name') {
        const body = { subject_name: state.assign.targetName };
        if (target.person_id) body.person_id = target.person_id;
        else if (target.user_id) body.user_id = target.user_id;
        if (gid) body.group_id = gid;
        const result = await apiPost(EP.quotesBindName, body);
        toast(
          `已把「${result.subject_name}」名下 ${result.updated} 条语录归到「${result.display_name}」，并记住这个昵称`
        );
      } else {
        const body = { group_id: gid, names, mode: (target && target.mode) || 'replace' };
        if (Array.isArray(target.person_ids) && target.person_ids.length) {
          body.person_ids = target.person_ids;
        }
        if (Array.isArray(target.user_ids) && target.user_ids.length) {
          body.user_ids = target.user_ids;
        }
        if (Array.isArray(target.subjects) && target.subjects.length) {
          body.subjects = target.subjects;
        }
        if (!body.person_ids && !body.user_ids) {
          if (target.person_id) body.person_id = target.person_id;
          else if (target.user_id) body.user_id = target.user_id;
        }
        const result = await apiPost(EP.quotesSubject, body);
        const label = result.display_name || target.display_name || '人物';
        toast(
          body.mode === 'add'
            ? `已为 ${result.updated || names.length} 张语录追加归属「${label}」`
            : `已把 ${result.updated || names.length} 张语录归到「${label}」`
        );
      }
      closeAssign();
      closeLightbox();
      state.selected.clear();
      updateSelectionUi();
      await loadQuotes();
      if (state.people.open) await loadPeople();
    } catch (error) {
      toast('指定归属失败：' + (error && error.message ? error.message : error));
    }
  }

  function openReview() {
    if (!state.groupId) {
      toast('先选择一个群');
      return;
    }
    state.assign = {
      open: true,
      mode: 'review',
      names: [],
      q: '',
      items: [],
      loading: false,
      targetName: '',
      picked: new Map(),
      assignMode: 'replace',
    };
    el('assign-target').textContent =
      '待确认归属：点一个截图昵称，再把 TA 名下的语录批量归到某个人物。';
    el('assign-search').value = '';
    syncAssignChrome();
    el('assign-modal').classList.remove('hidden');
    loadReviewNames();
  }

  async function loadReviewNames() {
    const list = el('assign-list');
    list.innerHTML = '<p class="muted hint">读取待确认归属…</p>';
    try {
      const data = await apiGet(EP.quotesReview, {
        group_id: state.groupId || '',
        limit: 120,
      });
      state.assign.items = data.items || [];
      list.innerHTML = '';
      const head = document.createElement('p');
      head.className = 'muted hint';
      head.textContent =
        `共 ${data.total_names || 0} 个截图昵称、${data.total_quotes || 0} 条语录待确认。` +
        '点昵称 → 选人物，即可批量归属并记住这个昵称。';
      list.appendChild(head);
      try {
        const clusterData = await apiGet(EP.identityClusters, {
          group_id: state.groupId || '',
          limit: 40,
        });
        const groups = (clusterData.items || []).filter(
          (item) => (item.names || []).length >= 2
        );
        if (groups.length) {
          const title = document.createElement('p');
          title.className = 'muted hint cluster-title';
          title.textContent =
            `另外发现 ${groups.length} 组「同一人被读错」的形近昵称，点一下就能直接归并：`;
          list.appendChild(title);
          groups.forEach((cluster) => {
            const row = document.createElement('button');
            row.type = 'button';
            row.className = 'assign-row cluster-row';
            const info = document.createElement('div');
            info.className = 'assign-info';
            info.innerHTML =
              `<div class="person-name">${escapeHtml(cluster.display_name || cluster.keep || '')}</div>` +
              `<div class="person-meta cluster-meta">${(cluster.names || [])
                .map((name) => escapeHtml(name))
                .join(' / ')} · ${cluster.quote_count || 0} 条 · 点此一键归并</div>`;
            row.appendChild(info);
            row.addEventListener('click', () => mergeCluster(cluster));
            list.appendChild(row);
          });
        }
      } catch (clusterError) {
        /* 聚类只是加分项，失败不影响待确认列表 */
      }
      if (!state.assign.items.length) {
        const empty = document.createElement('p');
        empty.className = 'muted hint';
        empty.textContent = '没有待确认的归属；可以先点「按语义回填归属」。';
        list.appendChild(empty);
        return;
      }
      state.assign.items.forEach((row) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'assign-row';
        const info = document.createElement('div');
        info.className = 'assign-info';
        info.innerHTML =
          `<div class="person-name">${escapeHtml(row.subject_name)}</div>` +
          `<div class="person-meta">${row.count || 0} 条 · 群 ${escapeHtml((row.groups || []).join('、'))}</div>`;
        btn.appendChild(info);
        btn.addEventListener('click', async () => {
          state.assign.names = [row.subject_name];
          state.assign.targetName = row.subject_name;
          state.assign.mode = 'name';
          el('assign-target').textContent =
            `把昵称「${row.subject_name}」下的 ${row.count || 0} 条语录归到：`;
          el('assign-search').value = '';
          state.assign.q = '';
          await loadAssignCandidates();
        });
        list.appendChild(btn);
      });
    } catch (error) {
      list.innerHTML =
        `<p class="muted hint">读取失败：${escapeHtml(error && error.message ? error.message : error)}</p>`;
    }
  }

  async function mergeCluster(cluster) {
    const names = (cluster.names || []).slice();
    if (!names.length) return;
    const who = cluster.display_name || cluster.keep || '该人物';
    const ok = await uiConfirm(
      `把下面 ${names.length} 个「看起来同一个人」的昵称归并到「${who}」？

` +
        names.join(' / ') +
        `

会把这 ${cluster.quote_count || 0} 条语录归到同一个档案，并记住这些昵称（之后同昵称直接识别）。`
    );
    if (!ok) return;
    try {
      const body = { group_id: state.groupId || '', names };
      if (cluster.person_id) body.person_id = cluster.person_id;
      else if (cluster.user_id) body.user_id = cluster.user_id;
      const result = await apiPost(EP.identityClusterMerge, body);
      toast(
        `已归并 ${names.length} 个昵称到「${result.display_name || who}」，` +
          `${result.updated || 0} 条语录归到一处`
      );
      await loadReviewNames();
      if (state.people.open) await loadPeople();
    } catch (error) {
      toast('归并失败：' + (error && error.message ? error.message : error));
    }
  }

  async function tidyAliases() {
    const btn = el('btn-people-tidy');
    const groupId = state.groupId || '';
    btn.disabled = true;
    try {
      const preview = await apiPost(EP.identityCleanup, { group_id: groupId, dry_run: true });
      const samples = (preview.samples || []).slice(0, 8).join('、');
      const message =
        `整理旧昵称会影响已归属语录的别名表：
` +
        `· 把 ${preview.bound_quotes || 0} 条语录的截图昵称迁入别名表` +
        `（${preview.alias_names || 0} 个昵称 / ${preview.alias_users || 0} 个 QQ 号）
` +
        `· 清理 ${preview.drop_names || 0} 个疑似被读错的形近昵称
` +
        `· 屏蔽 ${preview.title_aliases || 0} 个群头衔/等级昵称，解除 ${preview.title_quotes || 0} 条错误归属
` +
        (samples ? `
样例：${samples}
` : '') +
        `
是否执行？（只影响别名与绑定关系，不删除语录）`;
      if (!(await uiConfirm(message))) return;
      const result = await apiPost(EP.identityCleanup, { group_id: groupId, dry_run: false });
      toast(
        `整理完成：迁移 ${result.bound_quotes || 0} 条、新增 ${result.alias_names || 0} 个别名、` +
          `清理 ${result.drop_names || 0} 个昵称、屏蔽头衔 ${result.titles_cleaned || 0} 个并解绑 ${result.quotes_unbound || 0} 条`
      );
      if (state.people.open) await loadPeople();
      if (!el('assign-modal').classList.contains('hidden')) await loadReviewNames();
    } catch (error) {
      toast('整理旧别名失败：' + (error && error.message ? error.message : error));
    } finally {
      btn.disabled = false;
    }
  }

  async function clearLightboxSubject() {
    const item = state.lightboxItem;
    if (!item) {
      toast('先在列表里点开一条语录');
      return;
    }
    if (!(await uiConfirm('清除这条语录的归属人物？'))) return;
    state.assign = {
      open: false,
      mode: 'single',
      names: [item.name],
      q: '',
      items: [],
      loading: false,
    };
    await assignToTarget({ clear: true });
  }

  async function backfillSubjects() {
    const btn = el('btn-people-backfill');
    btn.disabled = true;
    el('people-status').textContent = '正在按已有语义化结果回填语录归属（不调用视觉模型，较快）…';
    try {
      const data = await apiPost(EP.quotesAutoSubject, {
        group_id: state.groupId || '',
        limit: 200,
      });
      const pending = (data.ambiguous || 0) + (data.no_name || 0);
      toast(
        `回填完成：扫描 ${data.scanned} 条，自动归属 ${data.assigned} 条，` +
          `待确认 ${pending} 条，跳过 ${data.skipped} 条`
      );
      await loadPeople();
      if (state.groupId) await loadQuotes();
    } catch (error) {
      el('people-status').textContent =
        '回填失败：' + (error && error.message ? error.message : error);
    } finally {
      btn.disabled = false;
    }
  }

  async function backfillSpeakers() {
    const btn = el('btn-people-speaker');
    const ok = await uiConfirm(
      '把已归属人物的最新昵称写回每条语录的语义 speaker 吗？（不重算向量，速度很快；之后 AI 语义召回与昵称匹配都会用这个规范名）'
    );
    if (!ok) return;
    btn.disabled = true;
    el('people-status').textContent = '正在把人物档案写回语义 speaker…';
    try {
      const data = await apiPost(EP.semanticBackfillSpeaker, {
        group_id: state.groupId || '',
      });
      toast(
        `已回填 ${data.updated || 0} 条语义 speaker（已扫描 ${data.scanned || 0} 条，跳过 ${data.skipped || 0} 条）`
      );
      el('people-status').textContent = `语义 speaker 已回填 ${data.updated || 0} 条。`;
      if (state.people.open && state.people.detail) {
        await loadPersonDetail(state.people.detail.person_id);
      }
    } catch (error) {
      el('people-status').textContent =
        '回填失败：' + (error && error.message ? error.message : error);
    } finally {
      btn.disabled = false;
    }
  }

  // ------------------------------------------------------------------ //
  // 人物档案
  // ------------------------------------------------------------------ //
  function personLabel(item) {
    if (item.display_name) return item.display_name;
    if (item.user_ids && item.user_ids.length) return 'QQ ' + item.user_ids[0];
    return '未知';
  }

  function closeOtherSheets(except) {
    const sheet = {
      people: ['people-modal', closePeople],
      stats: ['stats-modal', closeStats],
      collections: ['collections-modal', closeCollections],
      insights: ['insights-modal', closeInsights],
      trash: ['trash-modal', closeTrash],
      collab: ['collab-modal', closeCollab],
    };
    Object.keys(sheet).forEach((key) => {
      if (key === except) return;
      const item = sheet[key];
      const node = el(item[0]);
      if (node && !node.classList.contains('hidden')) item[1]();
    });
  }

  function openPeople() {
    closeOtherSheets('people');
    state.people.open = true;
    el('people-modal').classList.remove('hidden');
    if (state.people.items.length) renderPeople();
    else loadPeople();
    if (!modalFresh('people', 60000)) {
      loadIdentitySchedule();
      loadAliasCandidates();
      markModalFresh('people');
    }
  }

  function closePeople() {
    state.people.open = false;
    el('people-modal').classList.add('hidden');
  }

  async function loadAliasCandidates() {
    try {
      const data = await apiGet(EP.aliasCandidates, {
        group_id: state.groupId || '',
        status: 'pending',
        limit: 100,
      });
      state.aliases = data.items || [];
      renderAliasCandidates();
    } catch (error) {
      state.aliases = [];
      renderAliasCandidates();
      toast('读取待确认俗名失败：' + (error && error.message ? error.message : error));
    }
  }

  function renderAliasCandidates() {
    const list = el('alias-list');
    const items = state.aliases || [];
    list.innerHTML = '';
    el('alias-count').textContent = String(items.length);
    el('alias-empty').classList.toggle('hidden', items.length > 0);
    items.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'alias-item';
      const main = document.createElement('div');
      main.className = 'alias-main';
      const name = document.createElement('span');
      name.className = 'alias-name';
      name.textContent = item.alias_name || '';
      const target = document.createElement('span');
      target.className = 'alias-target';
      target.textContent = '→ ' + (item.display_name || item.target_user_id || '');
      const conf = document.createElement('span');
      conf.className = 'badge muted';
      conf.textContent = Math.round(Number(item.confidence || 0) * 100) + '%';
      main.appendChild(name);
      main.appendChild(target);
      main.appendChild(conf);
      if (Number(item.occurrences || 0) > 0) {
        const occ = document.createElement('span');
        occ.className = 'badge muted';
        occ.textContent = '出现 ' + Number(item.occurrences) + ' 次';
        main.appendChild(occ);
      }
      if (item.evidence) {
        const evidence = document.createElement('p');
        evidence.className = 'alias-evidence';
        evidence.textContent = '“' + item.evidence + '”';
        main.appendChild(evidence);
      }
      const actions = document.createElement('div');
      actions.className = 'alias-actions';
      const ok = document.createElement('button');
      ok.className = 'btn small';
      ok.type = 'button';
      ok.textContent = '确认';
      ok.dataset.aliasAction = 'confirm';
      ok.dataset.id = String(item.id);
      const no = document.createElement('button');
      no.className = 'btn ghost small';
      no.type = 'button';
      no.textContent = '忽略';
      no.dataset.aliasAction = 'reject';
      no.dataset.id = String(item.id);
      actions.appendChild(ok);
      actions.appendChild(no);
      row.appendChild(main);
      row.appendChild(actions);
      list.appendChild(row);
    });
  }

  async function confirmAlias(id) {
    try {
      await apiPost(EP.aliasConfirm, { id });
      toast('已确认俗名，之后会用这个称呼识别该群友');
      await loadAliasCandidates();
    } catch (error) {
      toast('确认失败：' + (error && error.message ? error.message : error));
    }
  }

  async function rejectAlias(id) {
    try {
      await apiPost(EP.aliasReject, { id });
      toast('已忽略这条候选');
      await loadAliasCandidates();
    } catch (error) {
      toast('忽略失败：' + (error && error.message ? error.message : error));
    }
  }

  async function learnAliasesNow() {
    if (!state.groupId) {
      toast('先在左侧选择一个群');
      return;
    }
    const button = el('btn-alias-learn');
    button.disabled = true;
    try {
      const data = await apiPost(EP.aliasLearn, { group_id: state.groupId });
      if (data && data.skipped) {
        const reasons = {
          not_due: '消息还不够多，稍后再试',
          too_few_messages: '最近消息太少，先聊几句',
          no_provider: '未配置可用的对话模型',
        };
        toast('这次没有学习：' + (reasons[data.reason] || data.reason || '未知原因'));
      } else {
        toast('学习完成：新增 ' + Number((data && data.added) || 0) + ' 条候选');
      }
      await loadAliasCandidates();
    } catch (error) {
      toast('学习失败：' + (error && error.message ? error.message : error));
    } finally {
      button.disabled = false;
    }
  }

  async function loadPeople() {
    if (state.people.loading) return;
    state.people.loading = true;
    el('people-status').textContent = '读取人物档案…';
    try {
      const data = await apiGet(EP.identityList, {
        q: state.people.q,
        group_id: state.groupId || '',
        page: state.people.page,
        page_size: state.people.pageSize,
      });
      state.people.items = data.items || [];
      state.people.total = data.total || 0;
      state.people.pages = data.pages || 1;
      renderPeople();
      const overview = await apiGet(EP.identityOverview).catch(() => null);
      if (overview) {
        el('people-count').textContent =
          `${overview.persons} 人 · ${overview.users} 个 QQ · ${overview.with_avatar} 张头像`;
        el('people-status').textContent =
          `按人物归纳语录：已归属 ${overview.assigned_quotes || 0} 条（${overview.quote_users || 0} 人）。` +
          `头像指纹（dHash）相似阈值 ${overview.threshold}，已命名 ${overview.named} 人；` +
          `点人物卡片可查看 TA 的全部语录与昵称/头像历史。` +
          (overview.updated_at ? ` 最近更新 ${fmtTime(overview.updated_at)}。` : '');
      }
    } catch (error) {
      el('people-status').textContent =
        '读取失败：' + (error && error.message ? error.message : error);
    } finally {
      state.people.loading = false;
    }
  }

  function renderPeople() {
    const grid = el('people-grid');
    grid.innerHTML = '';
    const items = state.people.items;
    el('people-empty').classList.toggle('hidden', items.length > 0);
    el('people-page-label').textContent =
      `第 ${state.people.page} / ${state.people.pages} 页 · ${state.people.total} 人`;
    el('people-prev').disabled = state.people.page <= 1;
    el('people-next').disabled = state.people.page >= state.people.pages;
    items.forEach((item) => grid.appendChild(buildPersonCard(item)));
    hydrateAvatars(grid);
    updatePeopleSelectionUi();
  }

  function buildPersonCard(item) {
    const userIds = item.user_ids || [];
    const allSelected = userIds.length > 0 && userIds.every((uid) => state.people.selected.has(uid));
    const card = document.createElement('div');
    card.className = 'person-card' + (allSelected ? ' selected' : '');

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = allSelected;
    checkbox.title = '勾选多个卡片后可合并为同一个人';
    checkbox.addEventListener('change', () => {
      userIds.forEach((uid) => {
        if (checkbox.checked) state.people.selected.add(uid);
        else state.people.selected.delete(uid);
      });
      card.classList.toggle('selected', checkbox.checked);
      updatePeopleSelectionUi();
    });

    const body = document.createElement('div');
    body.className = 'person-body';
    const groups = (item.groups || []).length;
    body.innerHTML =
      `<div class="person-name">${escapeHtml(personLabel(item))}` +
      `${item.is_merged ? ' <span class="chip">合并</span>' : ''}</div>` +
      `<div class="person-meta">编号 ${escapeHtml(item.pid || item.person_id)} · ${userIds.length} 个 QQ</div>` +
      `<div class="person-meta">${item.quote_count || 0} 条语录 · ${groups} 个群 · 最近 ${escapeHtml(fmtTime(item.last_seen))}</div>` +
      `<div class="person-meta">俗名 ${Number(item.alias_count) || 0} 条 · 曾用名 ${Number(item.name_count) || 0} 个</div>`;
    body.addEventListener('click', () => loadPersonDetail(item.pid || item.person_id));

    card.appendChild(checkbox);
    card.appendChild(avatarNode(item.avatar_sha, 'person-avatar'));
    card.appendChild(body);
    const actions = document.createElement('div');
    actions.className = 'person-actions';
    const star = document.createElement('button');
    star.type = 'button';
    star.className = 'btn ghost mini person-star';
    star.textContent = '星图';
    star.title = '查看这个人物的俗名 / 昵称关系';
    star.addEventListener('click', (event) => {
      event.stopPropagation();
      openStarMap(item.pid || item.person_id);
    });
    actions.appendChild(star);
    const names = document.createElement('button');
    names.type = 'button';
    names.className = 'btn ghost mini person-names-toggle';
    names.textContent = '俗名';
    names.title = '展开这个人的俗名与曾用名';
    names.addEventListener('click', (event) => {
      event.stopPropagation();
      togglePersonNames(card, item.pid || item.person_id);
    });
    actions.appendChild(names);
    card.appendChild(actions);
    return card;
  }

  function renderNameLists(data) {
    const aliases = (data && data.aliases) || [];
    const names = (data && data.names) || [];
    const chip = (label, meta) =>
      '<span class="chip" title="' + escapeHtml(meta) + '">' + escapeHtml(label) +
      '<span class="chip-meta">' + escapeHtml(meta) + '</span></span>';
    const aliasChips = aliases.length
      ? aliases
          .map((entry) => {
            const confidence = Math.round((Number(entry.confidence) || 0) * 100);
            const meta = [entry.source || 'alias', confidence + '%'];
            if (Number(entry.count) > 0) meta.push(entry.count + '次');
            if (entry.group_id) meta.push('群 ' + entry.group_id);
            return chip(entry.name, meta.join(' · '));
          })
          .join('')
      : '<span class="muted hint">还没有记录俗名</span>';
    const nameChips = names.length
      ? names.map((entry) => chip(entry.name, '出现 ' + (entry.count || 0) + ' 次')).join('')
      : '<span class="muted hint">还没有曾用名记录</span>';
    return (
      '<div class="person-names-group"><p class="person-names-title">俗名（' + aliases.length + '）</p>' +
      '<div class="chip-row">' + aliasChips + '</div></div>' +
      '<div class="person-names-group"><p class="person-names-title">曾用名（' + names.length + '）</p>' +
      '<div class="chip-row">' + nameChips + '</div></div>'
    );
  }

  async function togglePersonNames(card, personId) {
    const existing = card.querySelector('.person-names');
    if (existing) {
      existing.classList.toggle('hidden');
      return;
    }
    const panel = document.createElement('div');
    panel.className = 'person-names';
    panel.innerHTML = '<p class="muted hint">读取中…</p>';
    card.appendChild(panel);
    try {
      const data = await apiGet(EP.identityDetail, { person_id: personId });
      panel.innerHTML = renderNameLists(data);
    } catch (error) {
      panel.innerHTML =
        '<p class="muted hint">读取失败：' + escapeHtml(error && error.message ? error.message : error) + '</p>';
    }
  }

  async function loadPersonDetail(personId) {
    el('people-detail').innerHTML = '<p class="muted hint">读取中…</p>';
    try {
      const data = await apiGet(EP.identityDetail, { person_id: personId });
      state.people.detail = data;
      renderPersonDetail();
    } catch (error) {
      state.people.detail = null;
      el('people-detail').innerHTML =
        `<p class="muted hint">读取失败：${escapeHtml(error && error.message ? error.message : error)}</p>`;
    }
  }

  function renderPersonDetail() {
    const data = state.people.detail;
    const box = el('people-detail');
    box.innerHTML = '';
    if (!data) {
      box.innerHTML =
        '<p class="muted hint">点左侧人物卡片查看档案：昵称历史、头像墙、投稿数；选中多个卡片可合并成同一个人。</p>';
      return;
    }
    const users = data.users || [];
    const first = users[0] || {};
    const names = first.names || [];
    const displayName = names.length ? names[names.length - 1].name : 'QQ ' + (first.user_id || '');
    const head = document.createElement('div');
    head.className = 'detail-head';
    head.appendChild(avatarNode(first.current_avatar || '', 'detail-avatar'));
    const title = document.createElement('div');
    title.className = 'detail-title-wrap';
    title.innerHTML =
      `<div class="detail-title">${escapeHtml(displayName)}</div>` +
      `<div class="muted hint">编号 ${escapeHtml(data.pid || data.person_id || '')}` +
      ` · ${data.is_merged ? users.length + ' 个 QQ' : '1 个 QQ'} · 共 ${data.quote_count || 0} 条语录</div>`;
    const starButton = document.createElement('button');
    starButton.type = 'button';
    starButton.className = 'btn ghost mini';
    starButton.textContent = '关系星图';
    starButton.title = '查看这个人物的俗名 / 昵称关系';
    starButton.addEventListener('click', () => openStarMap(data.pid || data.person_id));
    title.appendChild(starButton);
    head.appendChild(title);
    box.appendChild(head);

    const namesBlock = document.createElement('details');
    namesBlock.className = 'detail-names';
    namesBlock.innerHTML =
      '<summary class="detail-names-summary">俗名 / 曾用名（' +
      ((data.aliases || []).length) + ' / ' + ((data.names || []).length) + '）' +
      '<span class="muted hint">展开查看全部记录</span></summary>' +
      renderNameLists(data);
    box.appendChild(namesBlock);

    users.forEach((user) => {
      const section = document.createElement('div');
      section.className = 'detail-user';
      const rowHead = document.createElement('div');
      rowHead.className = 'detail-user-head';
      rowHead.innerHTML =
        `<span class="chip">QQ ${escapeHtml(user.user_id)}</span>` +
        `<span class="muted hint">${user.quote_count || 0} 条语录 · 最近 ${escapeHtml(fmtTime(user.last_seen))}</span>`;
      const split = document.createElement('button');
      split.className = 'btn ghost mini';
      split.type = 'button';
      split.textContent = '拆分该 QQ';
      split.addEventListener('click', () => splitIdentity({ user_id: user.user_id }));
      rowHead.appendChild(split);
      section.appendChild(rowHead);

      const nameRow = document.createElement('div');
      nameRow.className = 'chip-row';
      const nameItems = (user.names || []).slice().reverse();
      if (nameItems.length) {
        nameItems.forEach((item) => {
          const chip = document.createElement('span');
          chip.className = 'chip';
          chip.textContent = `${item.name}${Number(item.count) > 1 ? ' ×' + item.count : ''}`;
          chip.title = `首次 ${fmtTime(item.first_seen)} · 最近 ${fmtTime(item.last_seen)}`;
          nameRow.appendChild(chip);
        });
      } else {
        nameRow.innerHTML = '<span class="muted hint">暂无昵称记录</span>';
      }
      section.appendChild(nameRow);

      if ((user.groups || []).length) {
        const groupRow = document.createElement('div');
        groupRow.className = 'chip-row';
        user.groups.forEach((gid) => {
          const chip = document.createElement('span');
          chip.className = 'chip soft';
          chip.textContent = '群 ' + gid;
          groupRow.appendChild(chip);
        });
        section.appendChild(groupRow);
      }

      const wall = document.createElement('div');
      wall.className = 'avatar-wall';
      const avatars = (user.avatars || []).slice().reverse();
      if (avatars.length) {
        avatars.forEach((entry, index) => {
          const wrap = document.createElement('div');
          wrap.className = 'avatar-item' + (index === 0 && entry.sha === user.current_avatar ? ' current' : '');
          wrap.title = '点击按这个头像找相似的 QQ 号';
          wrap.appendChild(avatarNode(entry.sha, 'wall-avatar'));
          const label = document.createElement('div');
          label.className = 'avatar-time';
          label.textContent = entry.default ? '默认头像' : fmtTime(entry.last_seen);
          wrap.appendChild(label);
          wrap.addEventListener('click', () => matchAvatarSha(entry.sha));
          wall.appendChild(wrap);
        });
      } else {
        wall.innerHTML = '<span class="muted hint">还没有头像记录（可点「同步身份」拉取）</span>';
      }
      section.appendChild(wall);
      box.appendChild(section);
      hydrateAvatars(section);
    });

    if ((data.quotes || []).length) {
      const quoteBox = document.createElement('div');
      quoteBox.className = 'detail-quotes';
      const label = document.createElement('div');
      label.className = 'detail-user-head';
      label.innerHTML =
        `<span class="chip">TA 的语录</span>` +
        `<span class="muted hint">共 ${data.quotes.length} 条（跨群，点缩略图看大图）</span>`;
      quoteBox.appendChild(label);
      const grid = document.createElement('div');
      grid.className = 'detail-quote-grid';
      data.quotes.forEach((quote) => {
        const wrap = document.createElement('div');
        wrap.className = 'detail-quote';
        wrap.title = `群 ${quote.group_id} · ${fmtTime(quote.ts)}`;
        const img = document.createElement('img');
        img.alt = quote.name;
        img.loading = 'lazy';
        img.addEventListener('click', () =>
          openLightbox(
            {
              name: quote.name,
              ts: quote.ts,
              size: 0,
              caption: quote.caption || '',
              subject_user_id: '',
              subject_name: quote.subject_name || '',
            },
            quote.group_id
          )
        );
        wrap.appendChild(img);
        grid.appendChild(wrap);
        enqueueThumb(async () => {
          try {
            const resp = await apiGet(EP.image, {
              group_id: quote.group_id,
              name: quote.name,
              size: 'thumb',
            });
            img.src = resp.data_url;
          } catch (error) {
            /* 缩略图失败忽略 */
          }
        });
      });
      quoteBox.appendChild(grid);
      box.appendChild(quoteBox);
    }

    renderMatchPanel();
    updatePeopleSelectionUi();
  }

  function renderMatchPanel() {
    const match = state.people.match;
    if (!match || !state.people.detail) return;
    const box = el('people-detail');
    const panel = document.createElement('div');
    panel.className = 'match-panel';
    const head = document.createElement('div');
    head.className = 'detail-user-head';
    head.innerHTML = `<span class="chip warn">以图找人</span>` +
      `<span class="muted hint">相似度阈值 ${match.threshold}，命中 ${(match.candidates || []).length} 个账号</span>`;
    const close = document.createElement('button');
    close.className = 'btn ghost mini';
    close.type = 'button';
    close.textContent = '收起';
    close.addEventListener('click', () => {
      state.people.match = null;
      document.querySelectorAll('.match-panel').forEach((node) => node.remove());
    });
    head.appendChild(close);
    panel.appendChild(head);
    if (!(match.candidates || []).length) {
      const empty = document.createElement('p');
      empty.className = 'muted hint';
      empty.textContent = '没有找到相似头像的账号；可以放宽阈值或先同步头像。';
      panel.appendChild(empty);
    } else {
      (match.candidates || []).forEach((candidate) => {
        const row = document.createElement('div');
        row.className = 'match-row';
        row.appendChild(avatarNode(candidate.sha, 'match-avatar'));
        const info = document.createElement('div');
        info.className = 'match-info';
        info.innerHTML =
          `<div class="person-name">${escapeHtml(candidate.display_name || 'QQ ' + candidate.user_id)}</div>` +
          `<div class="person-meta">QQ ${escapeHtml(candidate.user_id)} · 距离 ${candidate.distance}</div>`;
        row.appendChild(info);
        const merge = document.createElement('button');
        merge.className = 'btn ghost mini';
        merge.type = 'button';
        merge.textContent = '并入当前人物';
        merge.addEventListener('click', () => mergeIntoDetail(candidate.user_id));
        row.appendChild(merge);
        panel.appendChild(row);
      });
    }
    box.insertBefore(panel, box.firstChild);
    hydrateAvatars(panel);
  }

  async function matchAvatarSha(sha) {
    try {
      const data = await apiPost(EP.identityMatch, { sha });
      state.people.match = data;
      if (state.people.detail) renderPersonDetail();
      else {
        el('people-detail').innerHTML =
          `<p class="muted hint">按头像指纹匹配到 ${(data.candidates || []).length} 个账号；先在左侧选一个人物再查看详情。</p>`;
      }
      toast(`以图找人：命中 ${(data.candidates || []).length} 个账号`);
    } catch (error) {
      toast('以图找人失败：' + (error && error.message ? error.message : error));
    }
  }

  async function matchByFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const data = await apiPost(EP.identityMatch, { image: reader.result });
        state.people.match = data;
        if (!state.people.detail) {
          el('people-detail').innerHTML =
            `<p class="muted hint">命中 ${(data.candidates || []).length} 个相似头像；先在左侧选一个人物再点头像查看以图找人。</p>`;
        } else {
          renderPersonDetail();
        }
        toast(`以图找人：命中 ${(data.candidates || []).length} 个账号`);
      } catch (error) {
        toast('以图找人失败：' + (error && error.message ? error.message : error));
      }
    };
    reader.readAsDataURL(file);
  }

  async function syncIdentities() {
    el('btn-people-sync').disabled = true;
    el('people-status').textContent = '正在同步群成员、昵称与头像，第一次会比较慢…';
    try {
      const data = await apiPost(EP.identitySync, { limit: 120, members: true });
      const memberText = data.member_users
        ? `群成员 ${data.member_users} 人（新增 ${data.new_users || 0}）`
        : '群成员列表不可用（收到一条群消息后重试）';
      toast(
        `同步完成：${memberText}，拉取头像 ${data.synced || 0}/${data.tried || 0}` +
          (data.remaining ? `，还有 ${data.remaining} 个待同步（多点几次）` : '')
      );
      await loadPeople();
    } catch (error) {
      el('people-status').textContent = '同步失败：' + (error && error.message ? error.message : error);
    } finally {
      el('btn-people-sync').disabled = false;
    }
  }

  function renderIdentitySchedule() {
    const info = state.identitySync || {};
    el('identity-auto-sync').checked = info.enabled !== false;
    el('identity-sync-interval').value = info.interval_hours || 24;
    const parts = [];
    if (info.last_sync_at) parts.push(`上次同步 ${fmtTime(info.last_sync_at)}`);
    if (info.enabled === false) parts.push('已暂停自动同步');
    else if (info.next_sync_at) parts.push(`下次 ${fmtTime(info.next_sync_at)}`);
    el('identity-sync-hint').textContent = parts.join(' · ');
  }

  async function loadIdentitySchedule() {
    try {
      const data = await apiGet(EP.identitySchedule);
      state.identitySync = {
        enabled: data.enabled !== false,
        interval_hours: data.interval_hours || 24,
        last_sync_at: data.last_sync_at || 0,
        next_sync_at: data.next_sync_at || 0,
        last_result: data.last_result || {},
      };
      renderIdentitySchedule();
    } catch (error) {
      el('identity-sync-hint').textContent = '自动同步设置读取失败';
    }
  }

  async function saveIdentitySchedule(patch) {
    try {
      const data = await apiPost(EP.identitySchedule, patch);
      state.identitySync = {
        enabled: data.enabled !== false,
        interval_hours: data.interval_hours || 24,
        last_sync_at: data.last_sync_at || 0,
        next_sync_at: data.next_sync_at || 0,
        last_result: data.last_result || {},
      };
      renderIdentitySchedule();
      toast(
        data.enabled === false
          ? '已暂停自动同步'
          : `自动同步已保存：每 ${data.interval_hours} 小时一次`
      );
    } catch (error) {
      toast('保存自动同步设置失败：' + (error && error.message ? error.message : error));
    }
  }

  function updatePeopleSelectionUi() {
    const count = state.people.selected.size;
    el('people-selected-line').textContent = count
      ? `已选 ${count} 个 QQ 号，可合并为同一个人。`
      : '已选 0 个 QQ。';
    el('btn-people-merge').disabled = count < 2;
    const detail = state.people.detail;
    el('btn-people-split').disabled = !(detail && detail.is_merged);
  }

  async function mergeIntoDetail(userId) {
    const detail = state.people.detail;
    if (!detail || !userId) return;
    const user_ids = Array.from(new Set([...(detail.user_ids || []), userId]));
    if (user_ids.length < 2) return;
    try {
      await apiPost(EP.identityMerge, { user_ids });
      toast(`已把 QQ ${userId} 并入当前人物`);
      state.people.match = null;
      await loadPeople();
      await loadPersonDetail(detail.person_id);
    } catch (error) {
      toast('合并失败：' + (error && error.message ? error.message : error));
    }
  }

  async function mergePeople() {
    const uids = Array.from(state.people.selected);
    if (uids.length < 2) {
      toast('至少选中两个 QQ 号');
      return;
    }
    if (!(await uiConfirm(`把这 ${uids.length} 个 QQ 号合并为同一个人？合并后共用昵称历史与头像墙。`))) {
      return;
    }
    try {
      await apiPost(EP.identityMerge, { user_ids: uids });
      state.people.selected.clear();
      state.people.detail = null;
      el('people-detail').innerHTML = '<p class="muted hint">已合并，点左侧卡片查看新的身份。</p>';
      toast('合并成功');
      await loadPeople();
    } catch (error) {
      toast('合并失败：' + (error && error.message ? error.message : error));
    }
  }

  async function splitIdentity(payload) {
    if (!(await uiConfirm('确认拆分这个身份？拆分后各自保留自己的昵称与头像历史。'))) return;
    try {
      await apiPost(EP.identitySplit, payload || {});
      state.people.detail = null;
      state.people.match = null;
      el('people-detail').innerHTML = '<p class="muted hint">已拆分，点左侧卡片查看。</p>';
      toast('拆分成功');
      await loadPeople();
    } catch (error) {
      toast('拆分失败：' + (error && error.message ? error.message : error));
    }
  }

  async function splitCurrentPerson() {
    const detail = state.people.detail;
    if (!detail) {
      toast('先在左侧选择一个人物');
      return;
    }
    await splitIdentity({ person_id: detail.person_id });
  }

  // ------------------------------------------------------------------ //
  // 事件绑定与启动
  // ------------------------------------------------------------------ //
  // ------------------------------------------------------------------ //
  // 专题合集
  // ------------------------------------------------------------------ //
  function openCollections() {
    closeOtherSheets('collections');
    state.collections.open = true;
    el('collections-modal').classList.remove('hidden');
    if (!state.groupId) {
      el('collections-status').textContent = '请先在左侧选择一个群聊。';
      return;
    }
    loadCollections();
  }

  function closeCollections() {
    state.collections.open = false;
    el('collections-modal').classList.add('hidden');
  }

  async function loadCollections() {
    if (!state.groupId) {
      el('collections-status').textContent = '请先在左侧选择一个群聊。';
      return;
    }
    state.collections.loading = true;
    try {
      const data = await apiGet(EP.collections, { group_id: state.groupId });
      state.collections.items = data.collections || [];
      renderCollectionList();
      el('collections-count').textContent = state.collections.items.length + ' 个';
      el('collections-status').textContent =
        '把同类语录整理成主题合集，群里用「/合集 名称」随机看图。';
      if (state.collections.detailId) {
        const exists = state.collections.items.some(
          (row) => row.collection_id === state.collections.detailId
        );
        if (exists) await selectCollection(state.collections.detailId);
        else el('collection-detail').classList.add('hidden');
      } else {
        el('collection-detail').classList.add('hidden');
      }
    } catch (error) {
      el('collections-status').textContent =
        '读取合集失败：' + (error && error.message ? error.message : error);
    } finally {
      state.collections.loading = false;
    }
  }

  function renderCollectionList() {
    const list = el('collections-list');
    list.innerHTML = '';
    if (!state.collections.items.length) {
      const empty = document.createElement('li');
      empty.className = 'empty';
      empty.textContent = '还没有合集，点「新建合集」开始。';
      list.appendChild(empty);
      return;
    }
    state.collections.items.forEach((row) => {
      const li = document.createElement('li');
      li.className =
        'collection-row' + (state.collections.detailId === row.collection_id ? ' active' : '');
      const title = document.createElement('strong');
      title.textContent = row.name;
      const count = document.createElement('span');
      count.className = 'muted';
      count.textContent = (row.count || 0) + ' 张';
      li.appendChild(title);
      li.appendChild(count);
      if (row.desc) {
        const desc = document.createElement('p');
        desc.className = 'muted';
        desc.textContent = row.desc;
        li.appendChild(desc);
      }
      li.addEventListener('click', () => selectCollection(row.collection_id));
      list.appendChild(li);
    });
  }

  async function selectCollection(collectionId) {
    state.collections.detailId = collectionId;
    state.collections.draft = false;
    renderCollectionList();
    el('collection-detail').classList.remove('hidden');
    el('collection-name').value = '';
    el('collection-desc').value = '';
    el('btn-collection-delete').disabled = false;
    el('btn-collection-add-selected').disabled = state.selected.size === 0;
    try {
      const data = await apiGet(EP.collections, {
        group_id: state.groupId,
        collection_id: collectionId,
      });
      const row = data.collection || {};
      el('collection-name').value = row.name || '';
      el('collection-desc').value = row.desc || '';
      renderCollectionItems(row);
    } catch (error) {
      el('collections-status').textContent =
        '读取合集详情失败：' + (error && error.message ? error.message : error);
    }
  }

  function renderCollectionItems(row) {
    const box = el('collection-items');
    box.innerHTML = '';
    const ids = row.ids || [];
    if (!ids.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = '这个合集还没有语录：在语录列表勾选后点「加入合集」。';
      box.appendChild(empty);
      return;
    }
    ids.forEach((name) => {
      const wrap = document.createElement('figure');
      wrap.className = 'collection-item';
      const image = document.createElement('img');
      image.loading = 'lazy';
      image.alt = name;
      image.addEventListener('click', () =>
        openLightbox({ name: name, ts: 0, size: 0 }, state.groupId)
      );
      wrap.appendChild(image);
      const remove = document.createElement('button');
      remove.className = 'btn tiny ghost';
      remove.type = 'button';
      remove.textContent = '移除';
      remove.addEventListener('click', async (event) => {
        event.stopPropagation();
        await collectionAction({
          action: 'remove',
          collection_id: row.collection_id,
          remove_ids: [name],
        });
      });
      wrap.appendChild(remove);
      box.appendChild(wrap);
      apiGet(EP.image, { group_id: state.groupId, name: name, size: 'thumb' })
        .then((data) => {
          image.src = data.data_url;
        })
        .catch(() => {
          image.alt = '加载失败：' + name;
        });
    });
  }

  function newCollectionDraft() {
    if (!state.groupId) {
      toast('先选择一个群聊');
      return;
    }
    state.collections.detailId = '';
    state.collections.draft = true;
    renderCollectionList();
    el('collection-detail').classList.remove('hidden');
    el('collection-name').value = '';
    el('collection-desc').value = '';
    el('btn-collection-delete').disabled = true;
    el('btn-collection-add-selected').disabled = true;
    el('collection-items').innerHTML =
      '<p class="muted">保存后即可把勾选的语录加入这个合集。</p>';
    try {
      el('collection-name').focus();
    } catch (_) {
      /* ignore */
    }
  }

  async function collectionAction(body) {
    if (!state.groupId) return null;
    body.group_id = state.groupId;
    try {
      const data = await apiPost(EP.collections, body);
      state.collections.items = data.collections || state.collections.items;
      renderCollectionList();
      el('collections-count').textContent = state.collections.items.length + ' 个';
      if (data.collection) {
        state.collections.detailId = data.collection.collection_id;
        state.collections.draft = false;
        await selectCollection(state.collections.detailId);
      }
      return data;
    } catch (error) {
      toast('操作失败：' + (error && error.message ? error.message : error));
      return null;
    }
  }

  async function saveCollection() {
    const name = (el('collection-name').value || '').trim();
    const desc = (el('collection-desc').value || '').trim();
    if (!name) {
      toast('请填写合集名称');
      return;
    }
    if (state.collections.draft) {
      await collectionAction({
        action: 'create',
        name: name,
        desc: desc,
        ids: Array.from(state.selected),
      });
    } else if (state.collections.detailId) {
      await collectionAction({
        action: 'update',
        collection_id: state.collections.detailId,
        name: name,
        desc: desc,
      });
    } else {
      toast('先新建合集或选择一个合集');
      return;
    }
    toast('合集已保存');
  }

  async function deleteCollection() {
    if (!state.collections.detailId) return;
    const ok = await uiConfirm('删除这个专题合集？合集中的语录不会被删除。');
    if (!ok) return;
    await collectionAction({ action: 'delete', collection_id: state.collections.detailId });
    state.collections.detailId = '';
    el('collection-detail').classList.add('hidden');
    toast('合集已删除');
  }

  async function addSelectedToCollection() {
    if (!state.selected.size) {
      toast('先在语录列表勾选语录');
      return;
    }
    if (!state.collections.detailId) {
      toast('先在左侧选择或新建一个合集');
      return;
    }
    const data = await collectionAction({
      action: 'add',
      collection_id: state.collections.detailId,
      add_ids: Array.from(state.selected),
    });
    if (data) toast('已加入 ' + state.selected.size + ' 张语录');
  }

  // ------------------------------------------------------------------ //
  // 每周语录周报
  // ------------------------------------------------------------------ //
  async function loadWeekly() {
    if (state.weekly.loading) return;
    state.weekly.loading = true;
    try {
      const data = await apiGet(EP.weekly, {});
      state.weekly.settings = data.settings || {};
      state.weekly.groups = data.groups || [];
      state.weekly.preview = data.previews || {};
      state.weekly.weekLabel = data.week_label || '';
      renderWeekly();
    } catch (error) {
      el('weekly-status').textContent =
        '读取周报设置失败：' + (error && error.message ? error.message : error);
    } finally {
      state.weekly.loading = false;
    }
  }

  function renderWeekly() {
    const settings = state.weekly.settings || {};
    el('weekly-enabled').checked = !!settings.enabled;
    el('weekly-weekday').value = String(settings.weekday || 1);
    el('weekly-hour').value = settings.hour == null ? 9 : settings.hour;
    const box = el('weekly-groups');
    box.innerHTML = '';
    const selected = new Set(settings.groups || []);
    (state.weekly.groups || []).forEach((gid) => {
      const label = document.createElement('label');
      label.className = 'switch weekly-group';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = gid;
      input.checked = selected.has(gid);
      const span = document.createElement('span');
      span.textContent = '群 ' + gid;
      label.appendChild(input);
      label.appendChild(span);
      box.appendChild(label);
    });
    const preview = el('weekly-preview');
    const keys = Object.keys(state.weekly.preview || {});
    preview.textContent = keys.length ? state.weekly.preview[keys[0]] : '';
    el('weekly-status').textContent =
      (state.weekly.weekLabel || '') +
      ' · ' +
      (settings.enabled ? '已启用' : '未启用') +
      (settings.last_week ? '（上次已推送 ' + settings.last_week + '）' : '');
  }

  function weeklyGroups() {
    return Array.from(el('weekly-groups').querySelectorAll('input[type=checkbox]'))
      .filter((input) => input.checked)
      .map((input) => input.value);
  }

  async function saveWeekly() {
    const body = {
      enabled: el('weekly-enabled').checked,
      weekday: Number(el('weekly-weekday').value || 1),
      hour: Number(el('weekly-hour').value || 9),
      groups: weeklyGroups(),
    };
    try {
      const data = await apiPost(EP.weekly, body);
      state.weekly.settings = data.settings || state.weekly.settings;
      renderWeekly();
      toast('周报设置已保存');
    } catch (error) {
      toast('保存失败：' + (error && error.message ? error.message : error));
    }
  }

  async function testWeekly() {
    const button = el('btn-weekly-test');
    button.disabled = true;
    try {
      const data = await apiPost(EP.weeklyTest, {});
      const results = data.results || [];
      const ok = results.filter((item) => item.ok).length;
      toast('已推送 ' + ok + '/' + results.length + ' 个群');
      await loadWeekly();
    } catch (error) {
      toast('推送失败：' + (error && error.message ? error.message : error));
    } finally {
      button.disabled = false;
    }
  }

  // ------------------------------------------------------------------ //
  // 语录统计（V9）
  // ------------------------------------------------------------------ //
  function openStats() {
    closeOtherSheets('stats');
    state.stats.open = true;
    el('stats-modal').classList.remove('hidden');
    fillStatsScopes();
    if (!modalFresh('stats', 60000)) {
      loadStats();
      loadWeekly();
      markModalFresh('stats');
    }
  }

  function closeStats() {
    state.stats.open = false;
    el('stats-modal').classList.add('hidden');
  }

  function fillStatsScopes() {
    const select = el('stats-scope');
    select.innerHTML = '<option value="">全部群</option>';
    (state.groups || []).forEach((group) => {
      const option = document.createElement('option');
      option.value = group.group_id;
      option.textContent = '群 ' + group.group_id + '（' + (group.count || 0) + ' 张）';
      select.appendChild(option);
    });
    select.value = state.stats.scope;
  }

  async function loadStats() {
    if (state.stats.loading) return;
    state.stats.loading = true;
    el('stats-status').textContent = '正在统计…';
    el('btn-stats-refresh').disabled = true;
    try {
      const data = await apiGet(EP.statistics, {
        group_id: state.stats.scope,
        top: state.stats.top,
        days: 30,
      });
      state.stats.data = data;
      renderStats();
      const totals = data.totals || {};
      el('stats-count').textContent = (totals.quotes || 0) + ' 张 · ' + (totals.persons || 0) + ' 人';
      el('stats-status').textContent =
        '共 ' + (totals.quotes || 0) + ' 张语录，已归属 ' + (totals.assigned || 0) + ' 张（' +
        Math.round((totals.assigned_rate || 0) * 100) + '%），今日新增 ' + (totals.today || 0) +
        ' 张；统计时间 ' + fmtTime(data.generated_at) + '。';
    } catch (error) {
      el('stats-status').textContent =
        '统计失败：' + (error && error.message ? error.message : error);
    } finally {
      state.stats.loading = false;
      el('btn-stats-refresh').disabled = false;
    }
  }

  function renderStats() {
    const data = state.stats.data;
    if (!data) return;
    const totals = data.totals || {};
    const reactions = data.reactions || {};

    const cards = el('stats-cards');
    cards.innerHTML = '';
    const cardDefs = [
      ['语录总数', (totals.quotes || 0) + ' 张', (totals.groups || 0) + ' 个群'],
      ['已归属', (totals.assigned || 0) + ' 张',
        Math.round((totals.assigned_rate || 0) * 100) + '% · 未归属 ' + (totals.unassigned || 0) + ' 张'],
      ['人物', (totals.persons || 0) + ' 位', '按人物排行'],
      ['投稿人', (totals.contributors || 0) + ' 位', '投稿 ' + (totals.submissions || 0) + ' 次'],
      ['今日 / 近 7 天', (totals.today || 0) + ' / ' + (totals.last7 || 0) + ' 张', '新增趋势'],
      ['语义化', (totals.semantic || 0) + ' 张',
        '覆盖 ' + Math.round((totals.semantic_rate || 0) * 100) + '%'],
      ['占用空间', fmtBytes(totals.bytes || 0), '图片合计'],
      ['表情回应', (reactions.reactions || 0) + ' 次',
        '引用评论 ' + (reactions.comments || 0) + ' 条'],
    ];
    cardDefs.forEach((def) => {
      const card = document.createElement('div');
      card.className = 'stat-card';
      card.innerHTML =
        '<div class="stat-label">' + escapeHtml(def[0]) + '</div>' +
        '<div class="stat-value">' + escapeHtml(def[1]) + '</div>' +
        '<div class="stat-hint">' + escapeHtml(def[2]) + '</div>';
      cards.appendChild(card);
    });

    const ranking = data.ranking || [];
    renderRankTable(el('stats-ranking'), ranking, 'person');
    const contributors = data.contributors || [];
    renderRankTable(el('stats-contributors'), contributors, 'contributor');

    const trend = data.trend || [];
    const trendBox = el('stats-trend');
    trendBox.innerHTML = '';
    const trendMax = trend.reduce((acc, item) => Math.max(acc, item.count), 0);
    let trendSum = 0;
    trend.forEach((item) => {
      trendSum += item.count;
      const bar = document.createElement('div');
      bar.className = 'trend-bar';
      bar.title = item.date + '：' + item.count + ' 张';
      const fill = document.createElement('div');
      fill.className = 'trend-fill' + (item.count ? ' has-data' : '');
      fill.style.height = trendMax ? Math.max(3, Math.round((item.count / trendMax) * 100)) + '%' : '3px';
      bar.appendChild(fill);
      trendBox.appendChild(bar);
    });
    el('stats-trend-total').textContent = '共 ' + trendSum + ' 张';

    renderReactionStats(reactions);
    renderGroupTable(el('stats-groups'), data.groups || []);
  }

  // ---------------- v3.1.0：表情回应 / 评论图形化统计（纯 SVG，零第三方依赖） ----------------

  const CHART_COLORS = [
    '#111111', '#b5e944', '#7a5f10', '#8c8a86', '#a03a29',
    '#3e3c3d', '#d0e516', '#c6c0b3', '#6a6868'
  ];

  function chartSvgEl(tag, attrs, text) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    const map = attrs || {};
    Object.keys(map).forEach((key) => {
      node.setAttribute(key, String(map[key]));
    });
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function chartShorten(value, limit) {
    const text = String(value === undefined || value === null ? '' : value);
    return text.length > limit ? text.slice(0, limit) + '…' : text;
  }

  function chartPlaceholder(target, text) {
    if (!target) return;
    target.innerHTML = '<p class="muted chart-empty">' + escapeHtml(text) + '</p>';
  }

  function chartLegend(target, entries) {
    if (!target || !entries.length) return;
    const legend = document.createElement('div');
    legend.className = 'chart-legend';
    entries.forEach((entry) => {
      const row = document.createElement('div');
      row.className = 'chart-legend-row';
      row.innerHTML =
        '<span class="chart-swatch" style="background:' + entry.color + '"></span>' +
        '<span class="chart-legend-label">' + escapeHtml(entry.label) + '</span>' +
        '<b>' + escapeHtml(String(entry.value)) + '</b>' +
        '<span class="muted">' + escapeHtml(String(entry.suffix || '')) + '</span>';
      legend.appendChild(row);
    });
    target.appendChild(legend);
  }

  function renderDonutChart(target, items) {
    if (!target) return;
    target.innerHTML = '';
    const rows = (items || []).filter((item) => (Number(item.count) || 0) > 0);
    const total = rows.reduce((acc, item) => acc + (Number(item.count) || 0), 0);
    if (!rows.length || !total) {
      chartPlaceholder(target, '还没有表情回应记录。');
      return;
    }
    const size = 210;
    const center = size / 2;
    const radius = 74;
    const thickness = 26;
    const circumference = 2 * Math.PI * radius;
    const svg = chartSvgEl('svg', {
      viewBox: '0 0 ' + size + ' ' + size,
      class: 'chart-svg chart-donut',
      role: 'img',
      'aria-label': '情绪分布环形图'
    });
    let offset = 0;
    rows.forEach((item, index) => {
      const count = Number(item.count) || 0;
      const length = (count / total) * circumference;
      const visible = Math.max(0, length - 2);
      const arc = chartSvgEl('circle', {
        cx: center,
        cy: center,
        r: radius,
        fill: 'none',
        stroke: CHART_COLORS[index % CHART_COLORS.length],
        'stroke-width': thickness,
        'stroke-dasharray': visible + ' ' + (circumference - visible),
        'stroke-dashoffset': -offset,
        transform: 'rotate(-90 ' + center + ' ' + center + ')'
      });
      arc.appendChild(chartSvgEl('title', {}, item.label + '：' + count + ' 次'));
      svg.appendChild(arc);
      offset += length;
    });
    svg.appendChild(chartSvgEl('text', {
      x: center, y: center - 2, 'text-anchor': 'middle', class: 'chart-total'
    }, String(total)));
    svg.appendChild(chartSvgEl('text', {
      x: center, y: center + 18, 'text-anchor': 'middle', class: 'chart-caption'
    }, '总回应'));
    target.appendChild(svg);
    chartLegend(target, rows.map((item, index) => ({
      color: CHART_COLORS[index % CHART_COLORS.length],
      label: String(item.label || '其他'),
      value: (Number(item.count) || 0) + ' 次',
      suffix: Math.round(((Number(item.count) || 0) / total) * 100) + '%'
    })));
  }

  function renderQuoteBarChart(target, quotes) {
    if (!target) return;
    target.innerHTML = '';
    const rows = (quotes || []).filter((item) => (Number(item.count) || 0) > 0).slice(0, 5);
    if (!rows.length) {
      chartPlaceholder(target, '还没有相关语录记录。');
      return;
    }
    const max = rows.reduce((acc, item) => Math.max(acc, Number(item.count) || 0), 0) || 1;
    const width = 480;
    const rowHeight = 44;
    const height = rows.length * rowHeight + 6;
    const barWidth = width - 46;
    const svg = chartSvgEl('svg', {
      viewBox: '0 0 ' + width + ' ' + height,
      class: 'chart-svg chart-bars',
      role: 'img'
    });
    rows.forEach((item, index) => {
      const count = Number(item.count) || 0;
      const full = String(item.caption || item.filename || '未命名语录');
      const top = index * rowHeight + 4;
      svg.appendChild(chartSvgEl('text', {
        x: 0, y: top + 12, class: 'chart-label'
      }, chartShorten(full, 30)));
      svg.appendChild(chartSvgEl('text', {
        x: width, y: top + 12, 'text-anchor': 'end', class: 'chart-value'
      }, count + ' 次'));
      svg.appendChild(chartSvgEl('rect', {
        x: 0, y: top + 18, width: barWidth, height: 12, rx: 6, class: 'chart-track'
      }));
      const fill = chartSvgEl('rect', {
        x: 0,
        y: top + 18,
        width: Math.max(6, Math.round((count / max) * barWidth)),
        height: 12,
        rx: 6,
        class: index === 0 ? 'chart-bar chart-bar-top' : 'chart-bar'
      });
      fill.appendChild(chartSvgEl('title', {},
        '第 ' + (index + 1) + ' 名 · ' + count + ' 次\n' + full + '\n' + String(item.filename || '')));
      svg.appendChild(fill);
    });
    target.appendChild(svg);
  }

  function buildReactionTrendSeries(trend) {
    const rows = Array.isArray(trend) ? trend : [];
    const points = rows.map((item) => ({
      date: String((item && item.date) || ''),
      reactions: Number((item && item.reactions) || 0) || 0,
      comments: Number((item && item.comments) || 0) || 0
    }));
    let max = 1;
    const sums = { reactions: 0, comments: 0 };
    points.forEach((point) => {
      max = Math.max(max, point.reactions, point.comments);
      sums.reactions += point.reactions;
      sums.comments += point.comments;
    });
    return { points: points, max: max, sums: sums };
  }

  function renderTrendChart(target, series) {
    if (!target) return;
    target.innerHTML = '';
    const data = series || buildReactionTrendSeries([]);
    const points = (data.points || []).filter((point) => point.date);
    if (!points.length || (!data.sums.reactions && !data.sums.comments)) {
      chartPlaceholder(target, '近 30 天还没有表情回应或引用评论。');
      return;
    }
    const width = 520;
    const height = 190;
    const padLeft = 34;
    const padRight = 8;
    const padTop = 14;
    const padBottom = 26;
    const plotWidth = width - padLeft - padRight;
    const plotHeight = height - padTop - padBottom;
    const max = data.max || 1;
    const stepX = points.length > 1 ? plotWidth / (points.length - 1) : plotWidth;
    const svg = chartSvgEl('svg', {
      viewBox: '0 0 ' + width + ' ' + height,
      class: 'chart-svg chart-line',
      role: 'img',
      'aria-label': '近 30 天表情回应与引用评论趋势'
    });
    [0, 0.5, 1].forEach((ratio) => {
      const y = padTop + plotHeight * (1 - ratio);
      svg.appendChild(chartSvgEl('line', {
        x1: padLeft, y1: y, x2: width - padRight, y2: y, class: 'chart-grid'
      }));
      svg.appendChild(chartSvgEl('text', {
        x: padLeft - 6, y: y + 3, 'text-anchor': 'end', class: 'chart-axis'
      }, String(Math.round(max * ratio))));
    });
    const drawLine = (key, color, withArea) => {
      const coords = points.map((point, index) => ({
        x: padLeft + stepX * index,
        y: padTop + plotHeight * (1 - (point[key] / max))
      }));
      if (withArea && coords.length > 1) {
        const bottom = padTop + plotHeight;
        const areaPath = coords.map((c, i) => (i ? 'L' : 'M') + c.x.toFixed(1) + ' ' + c.y.toFixed(1)).join(' ')
          + ' L' + coords[coords.length - 1].x.toFixed(1) + ' ' + bottom
          + ' L' + coords[0].x.toFixed(1) + ' ' + bottom + ' Z';
        svg.appendChild(chartSvgEl('path', { d: areaPath, class: 'chart-area' }));
      }
      const path = coords.map((c, i) => (i ? 'L' : 'M') + c.x.toFixed(1) + ' ' + c.y.toFixed(1)).join(' ');
      svg.appendChild(chartSvgEl('path', {
        d: path, fill: 'none', stroke: color, 'stroke-width': 2, class: 'chart-line-path'
      }));
      points.forEach((point, index) => {
        const dot = chartSvgEl('circle', {
          cx: coords[index].x.toFixed(1),
          cy: coords[index].y.toFixed(1),
          r: 2.4,
          fill: color,
          class: 'chart-dot'
        });
        dot.appendChild(chartSvgEl('title', {},
          point.date + '\n回应 ' + point.reactions + ' 次 · 评论 ' + point.comments + ' 条'));
        svg.appendChild(dot);
      });
    };
    drawLine('reactions', '#111111', true);
    drawLine('comments', '#a03a29', false);
    const labelStep = Math.max(1, Math.ceil(points.length / 6));
    points.forEach((point, index) => {
      if (index % labelStep !== 0 && index !== points.length - 1) return;
      svg.appendChild(chartSvgEl('text', {
        x: padLeft + stepX * index,
        y: height - 8,
        'text-anchor': 'middle',
        class: 'chart-axis'
      }, point.date.slice(5)));
    });
    target.appendChild(svg);
    chartLegend(target, [
      { color: '#111111', label: '表情回应', value: data.sums.reactions + ' 次', suffix: '' },
      { color: '#a03a29', label: '引用评论', value: data.sums.comments + ' 条', suffix: '' }
    ]);
  }

  function renderReactionStats(payload) {
    const data = payload || {};
    const reactionTotal = Number(data.reactions) || 0;
    const commentTotal = Number(data.comments) || 0;
    const totalEl = el('stats-reactions-total');
    if (totalEl) {
      totalEl.textContent = reactionTotal || commentTotal
        ? '表情回应 ' + reactionTotal + ' 次 · 引用评论 ' + commentTotal + ' 条'
        : '暂无表情回应或引用评论';
    }

    const emotions = Array.isArray(data.emotions) ? data.emotions : [];
    renderDonutChart(el('stats-emotions'), emotions.map((item) => ({
      label: String(item.emotion || '其他'),
      count: Number(item.count) || 0
    })));

    renderQuoteBarChart(el('stats-hot-quotes'), Array.isArray(data.top_quotes) ? data.top_quotes : []);
    renderQuoteBarChart(
      el('stats-comment-quotes'),
      Array.isArray(data.top_comment_quotes) ? data.top_comment_quotes : []
    );
    renderTrendChart(el('stats-reaction-trend'), buildReactionTrendSeries(data.trend));

    renderReactionPeople(el('stats-reaction-people'), data.top_persons || [], '获赞', '次');
    renderReactionPeople(el('stats-commenters'), data.top_commenters || [], '评论', '条');
  }

  function renderReactionPeople(target, rows, verb, unit) {
    if (!target) return;
    target.innerHTML = '';
    if (!rows.length) {
      target.innerHTML = '<p class="muted hint">还没有' + verb + '记录。</p>';
      return;
    }
    const base = rows.reduce((acc, row) => acc + (Number(row.count) || 0), 0) || 1;
    const table = document.createElement('table');
    table.className = 'stats-table';
    table.innerHTML =
      '<thead><tr>' +
      '<th class="col-rank">排名</th>' +
      '<th class="col-person">人物</th>' +
      '<th class="col-count">' + verb + '数</th>' +
      '<th class="col-share">占比</th>' +
      '</tr></thead>';
    const body = document.createElement('tbody');
    rows.forEach((row, index) => {
      const count = Number(row.count) || 0;
      const share = Math.round((count / base) * 100);
      const rankClass = index < 3 ? ' stats-rank-top' : '';
      const tr = document.createElement('tr');
      tr.innerHTML =
        '<td class="col-rank"><span class="stats-rank' + rankClass + '">' + (index + 1) + '</span></td>' +
        '<td class="col-person"><div class="stats-person"></div></td>' +
        '<td class="col-count"><b>' + count + '</b> <span class="muted">' + unit + '</span></td>' +
        '<td class="col-share"><span class="muted">' + share + '%</span></td>';
      const person = tr.querySelector('.stats-person');
      person.appendChild(avatarNode(row.avatar_sha, 'stats-avatar'));
      const info = document.createElement('div');
      info.className = 'stats-person-info';
      const pid = row.person_id
        ? '<div class="stats-pid muted">' + escapeHtml(String(row.person_id)) + '</div>'
        : '';
      const uid = !pid && row.uid
        ? '<div class="stats-pid muted">QQ ' + escapeHtml(String(row.uid)) + '</div>'
        : '';
      info.innerHTML =
        '<div class="stats-name">' + escapeHtml(String(row.display_name || '群友')) + '</div>' +
        (pid || uid);
      person.appendChild(info);
      body.appendChild(tr);
    });
    table.appendChild(body);
    target.appendChild(table);
    hydrateAvatars(target);
  }

  function renderRankTable(target, rows, kind) {
    target.innerHTML = '';
    if (!rows.length) {
      target.innerHTML = '<p class="muted hint">' +
        (kind === 'contributor' ? '还没有投稿记录。' : '还没有已归属的语录。') + '</p>';
      return;
    }
    const base = rows.reduce((acc, row) => acc + (Number(row.count) || 0), 0) || 1;
    const headLabel = kind === 'contributor' ? '投稿人' : '语录人物';
    const countLabel = kind === 'contributor' ? '投稿数' : '语录数';
    const table = document.createElement('table');
    table.className = 'stats-table';
    table.innerHTML =
      '<thead><tr>' +
      '<th class="col-rank">排名</th>' +
      '<th class="col-person">' + headLabel + '</th>' +
      '<th class="col-count">' + countLabel + '</th>' +
      '<th class="col-share">占比</th>' +
      '<th class="col-groups">群数</th>' +
      '<th class="col-last">最近</th>' +
      '</tr></thead>';
    const body = document.createElement('tbody');
    rows.forEach((row) => {
      const name = row.display_name || '群友';
      const groups = Array.isArray(row.groups) ? row.groups : [];
      const rowEl = document.createElement('tr');
      const share = Math.round(((Number(row.count) || 0) / base) * 100);
      const last = row.last_ts ? fmtTime(row.last_ts) : '-';
      const rank = Number(row.rank) || 0;
      const rankClass = rank <= 3 ? ' stats-rank-top' : '';
      rowEl.innerHTML =
        '<td class="col-rank"><span class="stats-rank' + rankClass + '">' + rank + '</span></td>' +
        '<td class="col-person"><div class="stats-person"></div></td>' +
        '<td class="col-count"><b>' + (Number(row.count) || 0) + '</b></td>' +
        '<td class="col-share">' +
          '<div class="stats-share"><span style="width:' + Math.max(4, share) + '%"></span></div>' +
          '<span class="muted">' + share + '%</span>' +
        '</td>' +
        '<td class="col-groups">' + (groups.length || 1) + '</td>' +
        '<td class="col-last muted">' + escapeHtml(last) + '</td>';
      const person = rowEl.querySelector('.stats-person');
      person.appendChild(avatarNode(row.avatar_sha, 'stats-avatar'));
      const info = document.createElement('div');
      info.className = 'stats-person-info';
      const pid = row.person_id ? '<div class="stats-pid muted">' + escapeHtml(String(row.person_id)) + '</div>' : '';
      const qq = row.user_ids && row.user_ids.length ? '<div class="stats-pid muted">QQ ' + escapeHtml(String(row.user_ids[0])) + '</div>' : '';
      info.innerHTML = '<div class="stats-name">' + escapeHtml(String(name)) + '</div>' + (pid || qq);
      person.appendChild(info);
      body.appendChild(rowEl);
    });
    table.appendChild(body);
    target.appendChild(table);
    hydrateAvatars(target);
  }

  function renderGroupTable(target, groups) {
    target.innerHTML = '';
    if (!groups.length) {
      target.innerHTML = '<p class="muted hint">没有群数据。</p>';
      return;
    }
    const table = document.createElement('table');
    table.className = 'stats-table';
    table.innerHTML =
      '<thead><tr>' +
      '<th>群号</th><th>语录</th><th>已归属</th><th>语义化</th><th>投稿人</th><th>占用</th>' +
      '</tr></thead>';
    const body = document.createElement('tbody');
    groups.forEach((group) => {
      const tr = document.createElement('tr');
      const rate = group.quotes ? Math.round((group.assigned / group.quotes) * 100) : 0;
      tr.innerHTML =
        '<td class="stats-group-id">群 ' + escapeHtml(String(group.group_id)) + '</td>' +
        '<td><b>' + group.quotes + '</b></td>' +
        '<td>' + group.assigned + ' <span class="muted">(' + rate + '%)</span></td>' +
        '<td>' + group.semantic + '</td>' +
        '<td>' + group.submitters + '</td>' +
        '<td class="muted">' + escapeHtml(fmtBytes(group.bytes)) + '</td>';
      body.appendChild(tr);
    });
    table.appendChild(body);
    target.appendChild(table);
  }



  // ------------------------------------------------------------------ //
  // 数据可视化（E1）+ 年度报告（C3）
  // ------------------------------------------------------------------ //
  const HEAT_LEVELS = ['heat-l0', 'heat-l1', 'heat-l2', 'heat-l3', 'heat-l4'];

  function heatLevel(value, max) {
    if (!value) return 0;
    const ratio = value / Math.max(1, max);
    if (ratio < 0.25) return 1;
    if (ratio < 0.5) return 2;
    if (ratio < 0.75) return 3;
    return 4;
  }

  async function openInsights() {
    closeOtherSheets('insights');
    state.insights.open = true;
    el('insights-modal').classList.remove('hidden');
    if (!el('annual-year').children.length) {
      const now = new Date();
      for (let y = now.getFullYear(); y >= now.getFullYear() - 3; y -= 1) {
        const option = document.createElement('option');
        option.value = String(y);
        option.textContent = y + ' 年';
        el('annual-year').appendChild(option);
      }
    }
    if (!state.insights.people.length) await loadInsightsPeople();
    if (!modalFresh('insights', 120000)) {
      await loadHeatmap();
      markModalFresh('insights');
    }
  }

  function closeInsights() {
    state.insights.open = false;
    el('insights-modal').classList.add('hidden');
  }

  async function loadInsightsPeople() {
    try {
      const data = await apiGet(EP.identityList, { page: 1, page_size: 300 });
      state.insights.people = data.items || [];
      [el('timeline-person'), el('annual-person')].forEach((select) => {
        select.innerHTML = '<option value="">选择人物…</option>';
        state.insights.people.forEach((person) => {
          const option = document.createElement('option');
          option.value = person.pid || '';
          option.textContent = (person.display_name || person.name || person.pid) + ` · ${person.pid || ''}`;
          select.appendChild(option);
        });
      });
    } catch (error) {
      toast('读取人物列表失败：' + (error && error.message ? error.message : error));
    }
  }

  async function loadHeatmap() {
    try {
      const params = { days: 365 };
      if (state.groupId) params.group_id = state.groupId;
      const data = await apiGet(EP.insightsHeatmap, params);
      state.insights.heat = data;
      renderHeatmap(data);
    } catch (error) {
      toast('读取热力图失败：' + (error && error.message ? error.message : error));
    }
  }

  function renderHeatmap(data) {
    const grid = el('heatmap-grid');
    grid.innerHTML = '';
    const hours = (data && data.hours) || [];
    const max = Math.max(1, ...hours.flat());
    const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
    const table = document.createElement('table');
    table.className = 'heatmap-table';
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    headRow.appendChild(document.createElement('th'));
    weekdays.forEach((label) => {
      const th = document.createElement('th');
      th.textContent = label;
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);
    const tbody = document.createElement('tbody');
    hours.forEach((row, hour) => {
      const tr = document.createElement('tr');
      const head = document.createElement('th');
      head.textContent = hour + '点';
      tr.appendChild(head);
      row.forEach((value, weekday) => {
        const td = document.createElement('td');
        const cell = document.createElement('i');
        cell.className = 'heat-cell ' + HEAT_LEVELS[heatLevel(value, max)];
        cell.title = `${weekdays[weekday]} ${hour}:00 · ${value} 张`;
        td.appendChild(cell);
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    grid.appendChild(table);
    el('insights-count').textContent = `${(data && data.total) || 0} 张`;
    el('heatmap-hint').textContent =
      `共 ${(data && data.total) || 0} 张 · 最活跃 ${data?.peak_hour ?? '-'} 点 · 星期${weekdays[data?.peak_weekday ?? 0]} · 单日最高 ${(data && data.max_day) || 0} 张`;
    renderCalendar((data && data.calendar) || []);
    renderHeatmapSide(data || {});
  }

  function renderHeatmapSide(data) {
    const side = el('heatmap-side');
    if (!side) return;
    side.innerHTML = '';
    const weekdays = data.weekdays || ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
    const weekdaySums = data.weekday_sums || [];
    const hourSums = data.hour_sums || [];
    const weekMax = Math.max(1, ...weekdaySums);
    const hourMax = Math.max(1, ...hourSums);
    const block = document.createElement('div');
    block.className = 'hm-side-block';
    block.innerHTML = '<h4>星期分布 <span class="muted">按星期合计</span></h4>';
    weekdays.forEach((label, index) => {
      const value = Number(weekdaySums[index] || 0);
      const row = document.createElement('div');
      row.className = 'hm-bar-row';
      row.innerHTML = '<span class="hm-bar-label">' + label + '</span>' +
        '<span class="hm-bar-track"><i class="hm-bar-fill" style="width:' + Math.round((value / weekMax) * 100) + '%"></i></span>' +
        '<span class="hm-bar-count">' + value + '</span>';
      block.appendChild(row);
    });
    side.appendChild(block);

    const ranked = hourSums
      .map((value, hour) => ({ hour, value: Number(value || 0) }))
      .filter((item) => item.value > 0)
      .sort((a, b) => b.value - a.value)
      .slice(0, 6);
    const second = document.createElement('div');
    second.className = 'hm-side-block';
    second.innerHTML = '<h4>活跃时段 <span class="muted">TOP 6</span></h4>';
    ranked.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'hm-bar-row';
      row.innerHTML = '<span class="hm-bar-label">' + String(item.hour).padStart(2, '0') + ':00</span>' +
        '<span class="hm-bar-track"><i class="hm-bar-fill" style="width:' + Math.round((item.value / hourMax) * 100) + '%"></i></span>' +
        '<span class="hm-bar-count">' + item.value + '</span>';
      second.appendChild(row);
    });
    side.appendChild(second);
  }

  function renderCalendar(rows) {
    const grid = el('calendar-grid');
    grid.innerHTML = '';
    if (!rows.length) {
      grid.innerHTML = '<p class="empty">暂无数据。</p>';
      return;
    }
    const byDate = new Map(rows.map((row) => [row.date, row.count]));
    const max = Math.max(1, ...rows.map((row) => row.count));
    const last = new Date(rows[rows.length - 1].date + 'T00:00:00');
    const weeks = 26;
    const start = new Date(last);
    start.setDate(start.getDate() - weeks * 7 + 1);
    while (start.getDay() !== 1) start.setDate(start.getDate() - 1);
    const wrap = document.createElement('div');
    wrap.className = 'calendar-weeks';
    for (let week = 0; week < weeks; week += 1) {
      const column = document.createElement('div');
      column.className = 'calendar-week';
      for (let day = 0; day < 7; day += 1) {
        const date = new Date(start);
        date.setDate(start.getDate() + week * 7 + day);
        const key = date.toISOString().slice(0, 10);
        const cell = document.createElement('i');
        cell.className = 'heat-cell ' + HEAT_LEVELS[heatLevel(byDate.get(key) || 0, max)];
        cell.title = `${key} · ${byDate.get(key) || 0} 张`;
        column.appendChild(cell);
      }
      wrap.appendChild(column);
    }
    grid.appendChild(wrap);
  }

  async function loadTimeline() {
    const pid = el('timeline-person').value;
    if (!pid) {
      toast('请先选择人物');
      return;
    }
    try {
      const params = { pid };
      if (state.groupId) params.group_id = state.groupId;
      const data = await apiGet(EP.insightsTimeline, params);
      state.insights.timeline = data;
      renderTimeline(data);
    } catch (error) {
      toast('读取时间线失败：' + (error && error.message ? error.message : error));
    }
  }

  function renderTimeline(data) {
    const body = el('timeline-body');
    body.innerHTML = '';
    el('timeline-hint').textContent =
      `${data.display_name || ''} · 共 ${data.total || 0} 张` +
      (data.first_ts ? ` · ${fmtTime(data.first_ts)} 起` : '');
    const months = data.months || [];
    const max = Math.max(1, ...months.map((row) => row.count || 0));
    const chart = document.createElement('div');
    chart.className = 'timeline-months';
    months.forEach((row) => {
      const item = document.createElement('div');
      item.className = 'timeline-month';
      const bar = document.createElement('i');
      bar.className = 'timeline-bar';
      bar.style.height = `${Math.max(4, Math.round((row.count / max) * 90))}px`;
      bar.title = `${row.month} · ${row.count} 张`;
      const label = document.createElement('span');
      label.textContent = row.month.slice(5);
      const count = document.createElement('b');
      count.textContent = row.count ? String(row.count) : '';
      item.appendChild(count);
      item.appendChild(bar);
      item.appendChild(label);
      chart.appendChild(item);
    });
    body.appendChild(chart);
    const tags = document.createElement('div');
    tags.className = 'timeline-tags';
    (data.top_tags || []).slice(0, 8).forEach((row) => {
      const tag = document.createElement('span');
      tag.className = 'badge';
      tag.textContent = `#${row.tag} ${row.count}`;
      tags.appendChild(tag);
    });
    body.appendChild(tags);
  }

  async function loadAnnualPreview() {
    const pid = el('annual-person').value;
    if (!pid) {
      toast('请先选择人物');
      return;
    }
    el('btn-annual-load').disabled = true;
    el('annual-hint').textContent = '生成中…';
    try {
      const params = { pid, year: Number(el('annual-year').value) || new Date().getFullYear() };
      if (state.groupId) params.group_id = state.groupId;
      const data = await apiGet(EP.insightsAnnualImage, params);
      const preview = el('annual-preview');
      preview.innerHTML = '';
      const image = document.createElement('img');
      image.className = 'annual-image';
      image.alt = '年度报告';
      image.src = data.image;
      preview.appendChild(image);
      const download = document.createElement('a');
      download.className = 'btn ghost';
      download.textContent = '下载图片';
      download.href = data.image;
      download.download = data.filename || 'annual.png';
      preview.appendChild(download);
      const report = data.report || {};
      el('annual-hint').textContent =
        `${report.display_name || ''} · ${report.year} 年 · ${report.total || 0} 张` +
        (report.rank ? ` · 全群第 ${report.rank} 名` : '');
    } catch (error) {
      el('annual-hint').textContent = '生成失败：' + (error && error.message ? error.message : error);
    } finally {
      el('btn-annual-load').disabled = false;
    }
  }

  // ------------------------------------------------------------------ //
  // 回收站（A3）
  // ------------------------------------------------------------------ //
  async function openTrash() {
    closeOtherSheets('trash');
    state.trash.open = true;
    el('trash-modal').classList.remove('hidden');
    if (!modalFresh('trash', 30000)) {
      await loadTrash();
      markModalFresh('trash');
    }
  }

  function closeTrash() {
    state.trash.open = false;
    el('trash-modal').classList.add('hidden');
  }

  async function loadTrash() {
    if (!state.groupId) {
      toast('请先在左侧选择一个群');
      return;
    }
    state.trash.loading = true;
    try {
      const data = await apiGet(EP.trash, { group_id: state.groupId });
      state.trash.items = data.items || [];
      state.trash.total = data.total || 0;
      renderTrash();
    } catch (error) {
      toast('读取回收站失败：' + (error && error.message ? error.message : error));
    } finally {
      state.trash.loading = false;
    }
  }

  function renderTrash() {
    el('trash-count').textContent = `${state.trash.total} 项`;
    el('trash-hint').textContent = state.trash.total ? '恢复后语录会回到原群（语义索引需重新生成）' : '';
    const body = el('trash-body');
    body.innerHTML = '';
    if (!state.trash.items.length) {
      body.innerHTML = '<p class="empty">回收站是空的。</p>';
      return;
    }
    const table = document.createElement('table');
    table.className = 'trash-table';
    const head = document.createElement('thead');
    head.innerHTML = '<tr><th>文件名</th><th>人物 / 投稿人</th><th>删除时间</th><th>操作</th></tr>';
    table.appendChild(head);
    const tbody = document.createElement('tbody');
    state.trash.items.forEach((item) => {
      const meta = item.meta || {};
      const tr = document.createElement('tr');
      const name = document.createElement('td');
      name.className = 'trash-name';
      name.textContent = item.name;
      const who = document.createElement('td');
      who.textContent =
        meta.subject_name || meta.nickname || meta.user_id || '未记录';
      const when = document.createElement('td');
      when.textContent = item.deleted_at ? fmtTime(item.deleted_at) : '-';
      const ops = document.createElement('td');
      const restore = document.createElement('button');
      restore.className = 'btn ghost small';
      restore.type = 'button';
      restore.textContent = '恢复';
      restore.addEventListener('click', () => restoreTrashItem(item.name));
      const purge = document.createElement('button');
      purge.className = 'btn danger small';
      purge.type = 'button';
      purge.textContent = '彻底删除';
      purge.addEventListener('click', () => purgeTrashItem(item.name));
      ops.appendChild(restore);
      ops.appendChild(purge);
      tr.appendChild(name);
      tr.appendChild(who);
      tr.appendChild(when);
      tr.appendChild(ops);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    body.appendChild(table);
  }

  async function restoreTrashItem(name) {
    try {
      await apiPost(EP.trashRestore, { group_id: state.groupId, names: [name] });
      toast('已恢复 ' + name);
      await loadTrash();
      await loadOverview();
      if (state.groupId) await loadQuotes();
      await loadTagStatus();
    } catch (error) {
      toast('恢复失败：' + (error && error.message ? error.message : error));
    }
  }

  async function purgeTrashItem(name) {
    if (!(await uiConfirm('彻底删除后不可恢复，确定删除 ' + name + ' ？'))) return;
    try {
      await apiPost(EP.trashPurge, { group_id: state.groupId, names: [name] });
      toast('已彻底删除');
      await loadTrash();
    } catch (error) {
      toast('删除失败：' + (error && error.message ? error.message : error));
    }
  }

  async function emptyTrashAll() {
    if (!state.groupId) return;
    if (!(await uiConfirm('清空本群回收站？该操作不可恢复。'))) return;
    try {
      await apiPost(EP.trashPurge, { group_id: state.groupId, all: true });
      toast('回收站已清空');
      await loadTrash();
    } catch (error) {
      toast('清空失败：' + (error && error.message ? error.message : error));
    }
  }

  // ------------------------------------------------------------------ //
  // 打标签队列（B1）
  // ------------------------------------------------------------------ //
  async function loadTagStatus() {
    try {
      const data = await apiGet(EP.tagQueue, { group_id: state.groupId || '' });
      state.tag.paused = data && data.paused === true;
      const pending = Number((data && data.pending) || 0);
      const done = Number((data && data.done) || 0);
      const failed = Number((data && data.failed) || 0);
      const running = data && data.running;
      el('tag-queue-line').textContent =
        `标签队列：待处理 ${pending} · 已完成 ${done} · 失败 ${failed}` +
        (running ? ' · 运行中' : '') +
        (state.tag.paused ? ' · 已暂停' : '');
      el('btn-tag-pause').textContent = state.tag.paused ? '恢复打标签' : '暂停打标签';
      if ((pending > 0 || running) && !state.tag.timer) {
        state.tag.timer = setInterval(loadTagStatus, 3000);
      }
      if (pending === 0 && !running && state.tag.timer) {
        clearInterval(state.tag.timer);
        state.tag.timer = null;
      }
    } catch (error) {
      el('tag-queue-line').textContent = '标签队列：读取失败';
    }
  }

  async function scanTags() {
    if (!state.groupId) {
      toast('请先在左侧选择一个群');
      return;
    }
    try {
      const data = await apiPost(EP.tagQueue, { action: 'enqueue', group_id: state.groupId });
      toast(`已入队 ${data.queued || 0} 张`);
      await loadTagStatus();
    } catch (error) {
      toast('扫描失败：' + (error && error.message ? error.message : error));
    }
  }

  async function toggleTagPause() {
    try {
      await apiPost(EP.tagQueue, { action: state.tag.paused ? 'resume' : 'pause' });
      await loadTagStatus();
    } catch (error) {
      toast('操作失败：' + (error && error.message ? error.message : error));
    }
  }

  async function loadFilterPeople() {
    try {
      const data = await apiGet(EP.identityList, { page: 1, page_size: 200 });
      const select = el('filter-person');
      const current = state.filterPerson;
      select.innerHTML = '<option value="">全部人物</option>';
      (data.items || []).forEach((person) => {
        const option = document.createElement('option');
        option.value = person.pid || person.person_id || '';
        option.textContent = person.display_name || person.name || option.value;
        select.appendChild(option);
      });
      select.value = current;
    } catch (error) {
      /* 忽略：筛选器拉取失败不影响主流程 */
    }
  }

  // ------------------------------------------------------------------ //
  // 协作维护（v2.20.0）
  // ------------------------------------------------------------------ //
  function collabTime(ts) {
    const value = Number(ts || 0);
    if (!value) return '-';
    const d = new Date(value * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function openCollab() {
    closeOtherSheets('collab');
    state.collab.open = true;
    el('collab-modal').classList.remove('hidden');
    loadCollab().catch((error) => toast('读取协作配置失败：' + (error && error.message ? error.message : error)));
  }

  function closeCollab() {
    state.collab.open = false;
    el('collab-modal').classList.add('hidden');
  }

  async function loadCollab(force) {
    if (!state.groupId) {
      toast('请先在左侧选择一个群');
      return;
    }
    if (!force && modalFresh('collab', 20000) && state.collab.members.length) {
      renderCollab();
      return;
    }
    state.collab.loading = true;
    try {
      const [members, tokens, audit, base] = await Promise.all([
        apiGet(EP.collabMembers, { group_id: state.groupId }),
        apiGet(EP.collabTokens, { group_id: state.groupId }),
        apiGet(EP.collabAudit, { group_id: state.groupId, limit: 40 }),
        apiGet(EP.collabBase),
      ]);
      state.collab.members = members.items || [];
      state.collab.tokens = tokens.items || [];
      state.collab.audit = audit.items || [];
      state.collab.publicBase = base.public_base || '';
      el('collab-base').value = state.collab.publicBase;
      renderCollab();
      markModalFresh('collab');
    } finally {
      state.collab.loading = false;
    }
  }

  function renderCollab() {
    const members = state.collab.members || [];
    el('collab-member-count').textContent = members.length ? `共 ${members.length} 人` : '';
    el('collab-member-body').innerHTML = members.length
      ? members.map((item) => `<div class="collab-row">
          <div class="collab-main"><b>${escapeHtml(item.qq)}</b><span class="chip">${escapeHtml(item.role_label || item.role || '')}</span></div>
          <div class="collab-meta muted">来源 ${escapeHtml(item.added_by || '-')} · ${collabTime(item.added_at)}</div>
          <button class="btn ghost" type="button" data-member-remove="${escapeHtml(item.qq)}">移除</button>
        </div>`).join('')
      : '<p class="muted hint">还没有维护成员。可以在这里添加，或在群里用 /维护 添加。</p>';

    const tokens = state.collab.tokens || [];
    el('collab-token-body').innerHTML = tokens.length
      ? tokens.map((item) => {
        const expiry = item.permanent ? '长期' : (item.expired ? '已过期' : `剩 ${Math.max(1, Math.round(Number(item.expires_in || 0) / 3600))} 小时`);
        const stateText = Number(item.revoked || 0) ? '已吊销' : expiry;
        const last = item.last_used ? collabTime(item.last_used) : '未使用';
        const action = Number(item.revoked || 0) ? '' : `<button class="btn ghost" type="button" data-token-revoke="${escapeHtml(item.id)}">吊销</button>`;
        return `<div class="collab-row">
          <div class="collab-main"><b>${escapeHtml(item.qq)}</b><span class="chip">${escapeHtml(item.role_label || item.role || '')}</span><span class="muted">${escapeHtml(stateText)}</span></div>
          <div class="collab-meta muted">最后使用 ${last} · 使用 ${Number(item.use_count || 0)} 次</div>
          ${action}
        </div>`;
      }).join('')
      : '<p class="muted hint">还没有邀请记录。</p>';

    const actionText = { assign: '归属', restricted: '限制级', undo: '撤销', member_set: '成员设置', member_remove: '移除成员', token_create: '生成邀请', token_revoke: '吊销邀请', semantic_retry: '语义重试', login: '登录' };
    const audit = state.collab.audit || [];
    el('collab-audit-body').innerHTML = audit.length
      ? audit.map((item) => {
        const undoable = (item.action === 'assign' || item.action === 'restricted') && !Number(item.undone || 0);
        const flag = Number(item.undone || 0) ? '（已撤销）' : '';
        return `<div class="collab-row">
          <div class="collab-main"><b>${escapeHtml(item.actor_name || item.actor_qq || '-')}</b><span class="chip">${escapeHtml(actionText[item.action] || item.action || '')}${flag}</span></div>
          <div class="collab-meta muted">${collabTime(item.ts)} · ${escapeHtml(item.target || '')}</div>
          ${undoable ? `<button class="btn ghost" type="button" data-audit-undo="${Number(item.id || 0)}">撤销</button>` : ''}
        </div>`;
      }).join('')
      : '<p class="muted hint">暂无操作记录。</p>';
  }

  async function addCollabMember() {
    const qq = (el('collab-qq').value || '').trim();
    if (!/^\d{5,}$/.test(qq)) {
      toast('请输入正确的 QQ 号');
      return;
    }
    try {
      await apiPost(EP.collabMembers, { group_id: state.groupId, action: 'add', qq, role: el('collab-role').value });
      el('collab-qq').value = '';
      toast('已保存成员');
      await loadCollab(true);
    } catch (error) {
      toast('保存失败：' + (error && error.message ? error.message : error));
    }
  }

  async function removeCollabMember(qq) {
    const okay = await uiConfirm(`移除维护成员 ${qq}？TA 之后将无法进入协作页。`, '移除');
    if (!okay) return;
    try {
      await apiPost(EP.collabMembers, { group_id: state.groupId, action: 'remove', qq });
      toast('已移除');
      await loadCollab(true);
    } catch (error) {
      toast('移除失败：' + (error && error.message ? error.message : error));
    }
  }

  function copyTextValue(text) {
    return new Promise((resolve) => {
      const fallback = () => {
        let ok = false;
        try {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.top = '-1000px';
          ta.style.left = '0';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          ta.setSelectionRange(0, ta.value.length);
          ok = document.execCommand('copy');
          document.body.removeChild(ta);
        } catch (error) {
          ok = false;
        }
        resolve(ok);
      };
      try {
        if (navigator.clipboard && window.isSecureContext) {
          navigator.clipboard.writeText(text).then(() => resolve(true)).catch(fallback);
        } else {
          fallback();
        }
      } catch (error) {
        fallback();
      }
    });
  }

  async function saveCollabBase() {
    const value = (el('collab-base').value || '').trim();
    try {
      const data = await apiPost(EP.collabBase, { public_base: value });
      state.collab.publicBase = data.public_base || '';
      el('collab-base').value = state.collab.publicBase;
      toast(data.public_base ? '协作页外网地址已保存' : '已清除协作页外网地址');
    } catch (error) {
      toast('保存失败：' + (error && error.message ? error.message : error));
    }
  }

  async function createCollabInvite() {
    const qq = (el('collab-token-qq').value || '').trim();
    if (!/^\d{5,}$/.test(qq)) {
      toast('请输入正确的 QQ 号');
      return;
    }
    const hours = Number(el('collab-token-hours').value || 168);
    try {
      const data = await apiPost(EP.collabTokens, {
        group_id: state.groupId,
        action: 'create',
        qq,
        role: el('collab-token-role').value,
        hours,
      });
      const box = el('collab-invite-result');
      box.classList.remove('hidden');
      box.innerHTML = `<div class="collab-invite-line"><span>邀请链接（${hours > 0 ? Math.round(hours / 24) + ' 天有效' : '长期有效'}）</span>
        <code class="collab-link">${escapeHtml(data.link)}</code>
        <button class="btn" type="button" data-copy-link="${escapeHtml(data.link)}">复制</button></div>`;
      toast('邀请已生成');
      await loadCollab(true);
    } catch (error) {
      toast('生成失败：' + (error && error.message ? error.message : error));
    }
  }

  async function revokeCollabToken(tokenId) {
    const okay = await uiConfirm('吊销这个邀请？已登录的会话将在过期前仍可继续使用。', '吊销');
    if (!okay) return;
    try {
      await apiPost(EP.collabTokens, { group_id: state.groupId, action: 'revoke', token_id: tokenId });
      toast('已吊销');
      await loadCollab(true);
    } catch (error) {
      toast('吊销失败：' + (error && error.message ? error.message : error));
    }
  }

  async function undoCollabAudit(id) {
    const okay = await uiConfirm('撤销这次操作？会尽量恢复到操作前的状态。', '撤销');
    if (!okay) return;
    try {
      const data = await apiPost(EP.collabAudit, { id });
      toast(`已撤销，写回 ${data.changed || 0} 条`);
      await loadCollab(true);
      if (state.items.length) await loadQuotes(state.page);
    } catch (error) {
      toast('撤销失败：' + (error && error.message ? error.message : error));
    }
  }

  // ---------------------------------------------------------------- //
  // 人物关系星图（v0.18.0 + Terra Lab 天体仪蓝图视觉重构）
  // ---------------------------------------------------------------- //

  const STAR_LABEL_LIMIT = 18;
  const STAR_FONT_SANS = '"Microsoft YaHei UI", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';
  const STAR_FONT_SERIF = '"Songti SC", "SimSun", Georgia, serif';
  const STAR_FONT_MONO = 'Consolas, "JetBrains Mono", "SFMono-Regular", ui-monospace, monospace';

  function starIsDark() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }

  function starPalette() {
    if (starIsDark()) {
      return {
        dark: true,
        bg: '#131512',
        bgGlow: 'rgba(200, 236, 62, 0.13)',
        bgGlowCenter: 'rgba(200, 236, 62, 0.08)',
        grid: 'rgba(241, 239, 231, 0.045)',
        diag: 'rgba(200, 236, 62, 0.16)',
        axis: 'rgba(241, 239, 231, 0.11)',
        orbit: 'rgba(241, 239, 231, 0.20)',
        orbitSoft: 'rgba(241, 239, 231, 0.09)',
        orbitText: 'rgba(241, 239, 231, 0.36)',
        personFill: '#1c1e19',
        personRing: '#d2f24a',
        personInner: 'rgba(241, 239, 231, 0.22)',
        personText: '#f6f4ec',
        personSub: '#d2f24a',
        manual: '#d2f24a',
        learned: '#e4b247',
        merge: '#9a968c',
        nickname: '#1b1d19',
        nicknameDot: '#e6e3d8',
        ink: '#f1efe7',
        muted: '#9a978c',
        edgeManual: 'rgba(210, 242, 74, 0.62)',
        edgeLearned: 'rgba(228, 178, 71, 0.56)',
        edgeMerge: 'rgba(182, 178, 168, 0.45)',
        edgeNickname: 'rgba(241, 239, 231, 0.26)',
        edgeDim: 'rgba(241, 239, 231, 0.06)',
        edgeFocus: '#d2f24a',
        edgeGlow: 'rgba(210, 242, 74, 0.34)',
        pillBg: 'rgba(22, 24, 20, 0.90)',
        pillBorder: 'rgba(241, 239, 231, 0.18)',
        pillText: '#eceae0',
        pillActiveBg: '#d2f24a',
        pillActiveBorder: '#f6f4ec',
        pillActiveText: '#111111',
        hudText: 'rgba(241, 239, 231, 0.44)',
        hudAccent: '#d2f24a',
      };
    }
    return {
      dark: false,
      bg: '#f8f6ef',
      bgGlow: 'rgba(196, 234, 54, 0.24)',
      bgGlowCenter: 'rgba(196, 234, 54, 0.14)',
      grid: 'rgba(17, 17, 17, 0.042)',
      diag: 'rgba(176, 212, 42, 0.32)',
      axis: 'rgba(17, 17, 17, 0.10)',
      orbit: 'rgba(17, 17, 17, 0.18)',
      orbitSoft: 'rgba(17, 17, 17, 0.085)',
      orbitText: 'rgba(17, 17, 17, 0.34)',
      personFill: '#141513',
      personRing: '#c8ec3e',
      personInner: 'rgba(248, 246, 239, 0.24)',
      personText: '#fbfaf6',
      personSub: '#c8ec3e',
      manual: '#c8ec3e',
      learned: '#d9a434',
      merge: '#8d8980',
      nickname: '#fbfaf6',
      nicknameDot: '#141513',
      ink: '#141513',
      muted: '#6c6a63',
      edgeManual: 'rgba(20, 21, 19, 0.56)',
      edgeLearned: 'rgba(178, 128, 24, 0.52)',
      edgeMerge: 'rgba(116, 112, 104, 0.46)',
      edgeNickname: 'rgba(20, 21, 19, 0.22)',
      edgeDim: 'rgba(20, 21, 19, 0.055)',
      edgeFocus: '#141513',
      edgeGlow: 'rgba(200, 236, 62, 0.62)',
      pillBg: 'rgba(251, 250, 246, 0.92)',
      pillBorder: 'rgba(17, 17, 17, 0.16)',
      pillText: '#1a1b18',
      pillActiveBg: '#141513',
      pillActiveBorder: '#c8ec3e',
      pillActiveText: '#fbfaf6',
      hudText: 'rgba(17, 17, 17, 0.44)',
      hudAccent: '#141513',
    };
  }

  function starKindLabel(node) {
    if (!node) return '';
    if (node.kind === 'person') return '人物中心';
    if (node.kind === 'alias') {
      if (node.source === 'manual') return '手动别名';
      if (node.source === 'learned') return '学习别名';
      if (node.source === 'merge') return '整理归并';
      return '别名';
    }
    return '群昵称';
  }

  function starNodeColor(node, pal) {
    const p = pal || starPalette();
    if (!node) return p.ink;
    if (node.kind === 'person') return p.personFill;
    if (node.kind === 'alias') return p[node.source] || p.merge;
    return p.nickname;
  }

  function starClip(value, limit) {
    const text = String(value == null ? '' : value);
    return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
  }

  function drawStarHex(ctx, x, y, r) {
    ctx.beginPath();
    for (let i = 0; i < 6; i += 1) {
      const a = (Math.PI / 3) * i - Math.PI / 2;
      const px = x + Math.cos(a) * r;
      const py = y + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  }

  function drawStarDiamond(ctx, x, y, r) {
    const d = r * 1.18;
    ctx.beginPath();
    ctx.moveTo(x, y - d);
    ctx.lineTo(x + d, y);
    ctx.lineTo(x, y + d);
    ctx.lineTo(x - d, y);
    ctx.closePath();
  }

  function drawStarOctagon(ctx, x, y, r) {
    const k = r * 0.46;
    const d = r * 1.04;
    ctx.beginPath();
    ctx.moveTo(x - k, y - d);
    ctx.lineTo(x + k, y - d);
    ctx.lineTo(x + d, y - k);
    ctx.lineTo(x + d, y + k);
    ctx.lineTo(x + k, y + d);
    ctx.lineTo(x - k, y + d);
    ctx.lineTo(x - d, y + k);
    ctx.lineTo(x - d, y - k);
    ctx.closePath();
  }

  function drawStarRoundedRect(ctx, x, y, w, h, rad) {
    const r = Math.min(rad, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  async function openStarMap(personId) {
    closeOtherSheets('people');
    state.star.open = true;
    state.star.selected = null;
    el('star-modal').classList.remove('hidden');
    el('star-status').textContent = '正在读取人物关系…';
    try {
      await loadStarIndex(personId);
      await loadStarMap();
    } catch (error) {
      el('star-status').textContent =
        '读取失败：' + (error && error.message ? error.message : error);
    }
  }

  function closeStar() {
    state.star.open = false;
    state.star.hover = null;
    state.star.selected = null;
    state.star.dragging = false;
    el('star-modal').classList.add('hidden');
    el('star-tooltip').classList.add('hidden');
  }

  async function loadStarIndex(preferredId) {
    let items = [];
    try {
      const data = await apiGet(EP.identityStarIndex, {
        group_id: state.groupId || '',
        limit: 200,
      });
      items = data.items || [];
    } catch (_) {
      items = [];
    }
    const select = el('star-person');
    select.innerHTML = '';
    if (!items.length && preferredId) {
      items = [{ person_id: preferredId, display_name: preferredId }];
    }
    items.forEach((item) => {
      const option = document.createElement('option');
      option.value = item.person_id;
      const label = item.display_name || item.person_id;
      const extra = item.aliases ? ' · 俗名 ' + item.aliases : '';
      option.textContent = label + extra;
      select.appendChild(option);
    });
    if (preferredId && !items.some((item) => item.person_id === preferredId)) {
      const option = document.createElement('option');
      option.value = preferredId;
      option.textContent = preferredId;
      select.appendChild(option);
    }
    if (preferredId) select.value = preferredId;
    else if (items.length) select.value = items[0].person_id;
    state.star.personId = select.value || preferredId || '';
  }

  async function loadStarMap() {
    const personId = el('star-person').value || state.star.personId;
    if (!personId) {
      el('star-status').textContent = '还没有人物档案：先在「语录人物」里同步身份。';
      el('star-empty').classList.remove('hidden');
      return;
    }
    state.star.personId = personId;
    const data = await apiGet(EP.identityStarMap, {
      person_id: personId,
      group_id: state.groupId || '',
    });
    state.star.data = data;
    state.star.hover = null;
    state.star.selected = null;
    state.star.view = { scale: 1, x: 0, y: 0 };
    renderStarStatus(data);
    layoutStar(data);
    drawStar();
  }

  function renderStarStatus(data) {
    const person = (data && data.person) || {};
    const stats = (data && data.stats) || {};
    el('star-status').textContent =
      (person.display_name || person.person_id || '') +
      ' · ' + (stats.quotes || 0) + ' 条语录 · ' +
      (stats.aliases || 0) + ' 条俗名 · ' +
      (stats.nicknames || 0) + ' 个曾用名 · ' +
      ((person.groups || []).length) + ' 个群' +
      (state.groupId ? '（本群视图）' : '');
    el('star-short').textContent = person.target_user_id ? 'QQ ' + person.target_user_id : '-';
    const nodes = (data && data.nodes) || [];
    el('star-empty').classList.toggle('hidden', nodes.length > 1);
    renderStarLists(person);
  }

  function starListRow(label, meta, className, nodeLabel) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'star-list-item' + (className ? ' ' + className : '');
    row.dataset.label = nodeLabel || label;
    row.innerHTML =
      '<span class="star-list-name">' + escapeHtml(label) + '</span>' +
      '<span class="star-list-meta">' + escapeHtml(meta) + '</span>';
    row.addEventListener('click', () => focusStarNodeByLabel(row.dataset.label));
    return row;
  }

  function renderStarLists(person) {
    const box = el('star-detail');
    box.innerHTML = '';
    const aliases = (person && person.aliases) || [];
    const names = (person && person.names) || [];
    const scroll = document.createElement('div');
    scroll.className = 'star-list-scroll';

    const aliasSection = document.createElement('section');
    aliasSection.className = 'star-list-group';
    aliasSection.innerHTML =
      '<p class="star-list-title">俗名 <span class="badge muted">' + aliases.length + '</span></p>';
    if (aliases.length) {
      aliases.forEach((entry) => {
        const confidence = Math.round((Number(entry.confidence) || 0) * 100);
        const meta = [entry.source || 'alias', confidence + '%'];
        if (Number(entry.count) > 0) meta.push(entry.count + '次');
        if (entry.group_id) meta.push('群 ' + entry.group_id);
        aliasSection.appendChild(starListRow(entry.name, meta.join(' · ')));
      });
    } else {
      aliasSection.insertAdjacentHTML('beforeend', '<p class="muted hint star-list-empty">还没有记录俗名</p>');
    }
    scroll.appendChild(aliasSection);

    const nameSection = document.createElement('section');
    nameSection.className = 'star-list-group';
    nameSection.innerHTML =
      '<p class="star-list-title">曾用名 <span class="badge muted">' + names.length + '</span></p>';
    if (names.length) {
      names.forEach((entry) => {
        const meta = ['出现 ' + (entry.count || 0) + ' 次'];
        const groups = entry.groups && entry.groups.length ? entry.groups : entry.group_id ? [entry.group_id] : [];
        if (groups.length) meta.push('群 ' + groups.join(' / '));
        nameSection.appendChild(starListRow(entry.name, meta.join(' · ')));
      });
    } else {
      nameSection.insertAdjacentHTML('beforeend', '<p class="muted hint star-list-empty">还没有曾用名记录</p>');
    }
    scroll.appendChild(nameSection);
    box.appendChild(scroll);
  }

  function syncStarListActive(label) {
    const wanted = label == null ? '' : String(label);
    const rows = el('star-detail').querySelectorAll('.star-list-item');
    rows.forEach((row) => {
      const hit = Boolean(wanted) && row.dataset.label === wanted;
      row.classList.toggle('active', hit);
      if (hit && row.scrollIntoView) {
        row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    });
  }

  function focusStarNodeByLabel(label) {
    const wanted = String(label || '');
    const nodes = (state.star.data && state.star.data.nodes) || [];
    const node = nodes.find((item) => item.kind !== 'person' && item.label === wanted);
    if (!node) return;
    if (state.star.selected === node.id) {
      state.star.selected = null;
      syncStarListActive('');
    } else {
      state.star.selected = node.id;
      syncStarListActive(wanted);
    }
    drawStar();
  }

  function starEdgeWeight(data, nodeId) {
    const edges = (data && data.edges) || [];
    const edge = edges.find((item) => item.from === nodeId);
    return edge ? Math.max(0.1, Math.min(1, Number(edge.weight) || 0.2)) : 0.2;
  }

  function starSourceOrder(node) {
    if (node.kind === 'alias') {
      if (node.source === 'manual') return 0;
      if (node.source === 'learned') return 1;
      if (node.source === 'merge') return 2;
      return 3;
    }
    return 4;
  }

  function layoutStar(data) {
    const canvas = el('star-canvas');
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(320, Math.round(rect.width || 960));
    const height = Math.max(300, Math.round(rect.height || 620));
    state.star.size = { width, height };
    const nodes = (data && data.nodes) || [];
    const centre = nodes.find((node) => node.kind === 'person') || null;
    const spokes = nodes.filter((node) => node.kind !== 'person');
    const cx = width / 2;
    const cy = height / 2;
    const centreR = 46;
    const layout = {
      centre: centre ? { ...centre, x: cx, y: cy, r: centreR } : null,
      nodes: [],
      orbits: [],
    };
    const maxRadius = Math.max(126, Math.min(width, height) / 2 - 76);
    const minRadius = Math.max(centreR + 58, Math.min(118, maxRadius * 0.54));
    const count = spokes.length;

    const aliasSpokes = spokes
      .filter((node) => node.kind === 'alias')
      .sort((a, b) => starSourceOrder(a) - starSourceOrder(b) || starEdgeWeight(data, b.id) - starEdgeWeight(data, a.id));
    const nickSpokes = spokes
      .filter((node) => node.kind !== 'alias')
      .sort((a, b) => starEdgeWeight(data, b.id) - starEdgeWeight(data, a.id));

    if (count > 0 && count <= 28 && aliasSpokes.length > 0 && nickSpokes.length > 0) {
      const innerR = Math.max(centreR + 68, maxRadius * 0.57);
      const outerR = maxRadius;
      layout.orbits.push({ r: innerR, label: 'ORBIT 01 · ALIAS', dashed: false });
      layout.orbits.push({ r: outerR, label: 'ORBIT 02 · NICKNAME', dashed: true });

      const innerStart = -Math.PI / 2 - Math.PI / 10;
      aliasSpokes.forEach((node, idx) => {
        const angle = innerStart + (Math.PI * 2 * idx) / aliasSpokes.length;
        const weight = starEdgeWeight(data, node.id);
        const radius = innerR - (weight - 0.5) * 14;
        const base = node.source === 'manual' ? 10.5 : 9;
        layout.nodes.push({
          ...node,
          angle,
          weight,
          orbitR: innerR,
          x: cx + Math.cos(angle) * radius,
          y: cy + Math.sin(angle) * radius,
          r: base + 5 * weight,
        });
      });

      const outerStart = innerStart + Math.PI / Math.max(2, nickSpokes.length);
      nickSpokes.forEach((node, idx) => {
        const angle = outerStart + (Math.PI * 2 * idx) / nickSpokes.length;
        const weight = starEdgeWeight(data, node.id);
        const radius = outerR - (weight - 0.5) * 16;
        layout.nodes.push({
          ...node,
          angle,
          weight,
          orbitR: outerR,
          x: cx + Math.cos(angle) * radius,
          y: cy + Math.sin(angle) * radius,
          r: 7.5 + 4.5 * weight,
        });
      });
    } else {
      const ordered = [...aliasSpokes, ...nickSpokes];
      const rings = Math.max(1, Math.min(6, Math.ceil(count / 20)));
      const perRing = Math.ceil(count / rings);
      const baseSize = count > 80 ? 4.8 : count > 40 ? 6.4 : 8.8;
      if (rings === 1) {
        const singleR = maxRadius * 0.88;
        layout.orbits.push({ r: singleR * 0.56, label: '', dashed: true });
        layout.orbits.push({ r: singleR, label: 'ORBIT 01', dashed: false });
      } else {
        for (let rIdx = 0; rIdx < rings; rIdx += 1) {
          const progress = (rIdx + 1) / rings;
          const orbitR = minRadius + (maxRadius - minRadius) * progress;
          layout.orbits.push({
            r: orbitR,
            label: rIdx === 0 || rIdx === rings - 1 ? 'ORBIT 0' + (rIdx + 1) : '',
            dashed: rIdx % 2 === 1,
          });
        }
      }
      ordered.forEach((node, index) => {
        const ringIndex = Math.min(rings - 1, Math.floor(index / Math.max(1, perRing)));
        const slot = index - ringIndex * perRing;
        const slotCount = Math.max(1, Math.min(perRing, count - ringIndex * perRing));
        const ringOffset = ringIndex % 2 === 0 ? 0 : Math.PI / Math.max(1, slotCount);
        const angle = (Math.PI * 2 * slot) / slotCount + ringOffset - Math.PI / 2;
        const orbitR = rings === 1 ? maxRadius * 0.88 : layout.orbits[ringIndex].r;
        const weight = starEdgeWeight(data, node.id);
        layout.nodes.push({
          ...node,
          angle,
          weight,
          orbitR,
          x: cx + Math.cos(angle) * orbitR,
          y: cy + Math.sin(angle) * orbitR,
          r: baseSize + (baseSize > 8 ? 5.5 : 3.2) * weight,
        });
      });
    }
    state.star.layout = layout;
  }

  function starLocalPoint(event) {
    const canvas = el('star-canvas');
    const rect = canvas.getBoundingClientRect();
    const width = rect.width || state.star.size.width;
    const height = rect.height || state.star.size.height;
    const view = state.star.view;
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;
    return {
      x: (px - width / 2 - view.x) / view.scale + width / 2,
      y: (py - height / 2 - view.y) / view.scale + height / 2,
      px,
      py,
    };
  }

  function starHitTest(event) {
    const layout = state.star.layout;
    if (!layout) return null;
    const point = starLocalPoint(event);
    const all = [];
    if (layout.centre) all.push(layout.centre);
    layout.nodes.forEach((node) => all.push(node));
    for (let i = all.length - 1; i >= 0; i -= 1) {
      const node = all[i];
      const dx = node.x - point.x;
      const dy = node.y - point.y;
      if (Math.hypot(dx, dy) <= node.r + 7) return { node, point };
    }
    return null;
  }

  function drawStarBackdrop(ctx, w, h, pal) {
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    // Top-right Terra Lab chartreuse exhibition mist.
    const mist = ctx.createRadialGradient(w * 0.86, h * 0.12, 12, w * 0.86, h * 0.12, Math.max(w, h) * 0.56);
    mist.addColorStop(0, pal.bgGlow);
    mist.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = mist;
    ctx.fillRect(0, 0, w, h);

    // Fine engineering blueprint dot grid.
    const step = 32;
    ctx.fillStyle = pal.grid;
    for (let x = step; x < w; x += step) {
      for (let y = step; y < h; y += step) {
        ctx.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
      }
    }

    // Slanted pale-lime architectural partition hairlines (Terra Lab ref 1 & 2).
    ctx.save();
    ctx.strokeStyle = pal.diag;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(w * 0.18, 0);
    ctx.lineTo(w * 0.25, h);
    ctx.moveTo(w * 0.18 + 7, 0);
    ctx.lineTo(w * 0.25 + 7, h);
    ctx.moveTo(0, h * 0.78);
    ctx.lineTo(w, h * 0.62);
    ctx.stroke();
    ctx.restore();
  }

  function drawStarAstrolabe(ctx, centre, layout, pal) {
    const cx = centre.x;
    const cy = centre.y;
    const outerR = layout.orbits.length
      ? layout.orbits[layout.orbits.length - 1].r
      : 180;
    const reticleR = outerR + 26;

    ctx.save();

    // Subtle chartreuse ambient aura around center identity.
    const aura = ctx.createRadialGradient(cx, cy, centre.r * 0.4, cx, cy, outerR * 0.72);
    aura.addColorStop(0, pal.bgGlowCenter);
    aura.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(cx, cy, outerR * 0.72, 0, Math.PI * 2);
    ctx.fill();

    // Crosshair axes (0/90/180/270 deg).
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 6]);
    ctx.beginPath();
    ctx.moveTo(cx - reticleR - 22, cy);
    ctx.lineTo(cx + reticleR + 22, cy);
    ctx.moveTo(cx, cy - reticleR - 22);
    ctx.lineTo(cx, cy + reticleR + 22);
    ctx.stroke();
    ctx.setLineDash([]);

    // Concentric blueprint orbits.
    layout.orbits.forEach((orbit) => {
      ctx.beginPath();
      ctx.arc(cx, cy, orbit.r, 0, Math.PI * 2);
      ctx.strokeStyle = orbit.dashed ? pal.orbitSoft : pal.orbit;
      ctx.lineWidth = orbit.dashed ? 1 : 1.15;
      ctx.setLineDash(orbit.dashed ? [5, 5] : []);
      ctx.stroke();
      ctx.setLineDash([]);

      if (orbit.label) {
        const candidates = [-Math.PI * 0.32, -Math.PI * 0.68, Math.PI * 0.68, Math.PI * 0.32];
        let bestAngle = candidates[0];
        let bestDist = -1;
        candidates.forEach((cand) => {
          const lx = cx + Math.cos(cand) * (orbit.r + 8);
          const ly = cy + Math.sin(cand) * (orbit.r + 8);
          let nearest = Infinity;
          layout.nodes.forEach((n) => {
            const d = Math.hypot(n.x - lx, n.y - ly);
            if (d < nearest) nearest = d;
          });
          if (nearest > bestDist) {
            bestDist = nearest;
            bestAngle = cand;
          }
        });
        const lx = cx + Math.cos(bestAngle) * (orbit.r + 8);
        const ly = cy + Math.sin(bestAngle) * (orbit.r + 8);
        ctx.font = '600 9px ' + STAR_FONT_MONO;
        ctx.fillStyle = pal.orbitText;
        ctx.textAlign = Math.cos(bestAngle) >= 0 ? 'left' : 'right';
        ctx.textBaseline = Math.sin(bestAngle) < 0 ? 'bottom' : 'top';
        ctx.fillText(orbit.label, lx, ly);
      }
    });

    // Outer technical degree ring with 24 ticks + cardinal bearings.
    ctx.beginPath();
    ctx.arc(cx, cy, reticleR, 0, Math.PI * 2);
    ctx.strokeStyle = pal.orbitSoft;
    ctx.lineWidth = 0.9;
    ctx.setLineDash([2, 6]);
    ctx.stroke();
    ctx.setLineDash([]);

    for (let i = 0; i < 24; i += 1) {
      const a = (Math.PI * 2 * i) / 24 - Math.PI / 2;
      const major = i % 6 === 0;
      const r0 = reticleR - (major ? 6 : 3);
      const r1 = reticleR + (major ? 5 : 2);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.strokeStyle = major ? pal.orbit : pal.orbitSoft;
      ctx.lineWidth = major ? 1.2 : 0.8;
      ctx.stroke();
    }

    // Subtle serif blueprint figure caption (ref 2).
    ctx.font = 'italic 11.5px ' + STAR_FONT_SERIF;
    ctx.fillStyle = pal.orbitText;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('Fig. 02  Identity Astrolabe', cx + reticleR * 0.56, cy + reticleR * 0.78);

    ctx.restore();
  }

  function drawStarSpokeNode(ctx, node, pal, isFocused, isDim) {
    const color = starNodeColor(node, pal);
    ctx.save();
    ctx.globalAlpha = isDim ? 0.24 : 1;

    // Focused outer calibration halo + dashed target ring.
    if (isFocused) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(node.x, node.y, node.r + 7, 0, Math.PI * 2);
      ctx.strokeStyle = pal.personRing;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    if (node.kind === 'alias' && node.source === 'manual') {
      if (!isDim) {
        const glow = ctx.createRadialGradient(node.x, node.y, 1, node.x, node.y, node.r * 2.1);
        glow.addColorStop(0, pal.dark ? 'rgba(210, 242, 74, 0.36)' : 'rgba(200, 236, 62, 0.48)');
        glow.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.r * 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
      drawStarHex(ctx, node.x, node.y, node.r * 1.08);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = isFocused ? 2.4 : 1.6;
      ctx.strokeStyle = pal.ink;
      ctx.stroke();
      if (node.r >= 10) {
        drawStarHex(ctx, node.x, node.y, node.r * 0.52);
        ctx.strokeStyle = pal.dark ? 'rgba(17,17,17,0.55)' : 'rgba(17,17,17,0.34)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    } else if (node.kind === 'alias' && node.source === 'learned') {
      drawStarDiamond(ctx, node.x, node.y, node.r);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = isFocused ? 2.4 : 1.5;
      ctx.strokeStyle = pal.ink;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(node.x, node.y, Math.max(1.8, node.r * 0.24), 0, Math.PI * 2);
      ctx.fillStyle = pal.dark ? '#141513' : '#fbfaf6';
      ctx.fill();
    } else if (node.kind === 'alias') {
      drawStarOctagon(ctx, node.x, node.y, node.r);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = isFocused ? 2.4 : 1.5;
      ctx.strokeStyle = pal.ink;
      ctx.stroke();
    } else {
      // Nickname: clean archival target ring + center dot.
      ctx.beginPath();
      ctx.arc(node.x, node.y, node.r, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = isFocused ? 2.6 : 1.7;
      ctx.strokeStyle = isFocused ? pal.personRing : pal.ink;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(node.x, node.y, Math.max(2.2, node.r * 0.34), 0, Math.PI * 2);
      ctx.fillStyle = isFocused ? pal.personRing : pal.nicknameDot;
      ctx.fill();
    }

    ctx.restore();
  }

  function drawStarCentre(ctx, centre, pal, stats) {
    const cx = centre.x;
    const cy = centre.y;
    const r = centre.r;

    ctx.save();

    // Outer technical compass ring.
    ctx.beginPath();
    ctx.arc(cx, cy, r + 11, 0, Math.PI * 2);
    ctx.strokeStyle = pal.orbit;
    ctx.lineWidth = 1.1;
    ctx.setLineDash([8, 5]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Four cardinal tick brackets around core.
    for (let i = 0; i < 4; i += 1) {
      const a = (Math.PI / 2) * i;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (r + 7), cy + Math.sin(a) * (r + 7));
      ctx.lineTo(cx + Math.cos(a) * (r + 16), cy + Math.sin(a) * (r + 16));
      ctx.strokeStyle = pal.personRing;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Core shadow.
    ctx.shadowColor = pal.dark ? 'rgba(0, 0, 0, 0.55)' : 'rgba(17, 17, 17, 0.18)';
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 6;

    // Obsidian core body.
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = pal.personFill;
    ctx.fill();

    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    // Luminous chartreuse rim.
    ctx.lineWidth = 3;
    ctx.strokeStyle = pal.personRing;
    ctx.stroke();

    // Fine inner archival hairline.
    ctx.beginPath();
    ctx.arc(cx, cy, r - 6, 0, Math.PI * 2);
    ctx.strokeStyle = pal.personInner;
    ctx.lineWidth = 1;
    ctx.stroke();

    // Center name + micro count tag.
    const label = starClip(centre.label, 8);
    const fontSize = label.length >= 6 ? 12.5 : 14.5;
    ctx.fillStyle = pal.personText;
    ctx.font = '700 ' + fontSize + 'px ' + STAR_FONT_SANS;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const quoteCount = stats && Number(stats.quotes);
    if (quoteCount) {
      ctx.fillText(label, cx, cy - 5);
      ctx.fillStyle = pal.personSub;
      ctx.font = '700 9px ' + STAR_FONT_MONO;
      ctx.fillText(quoteCount + ' QUOTES', cx, cy + 12);
    } else {
      ctx.fillText(label, cx, cy);
    }

    ctx.restore();
  }

  function drawStarLabelPill(ctx, node, centre, pal, isActive, isDim, placedBoxes) {
    const text = starClip(node.label, 12);
    ctx.save();
    ctx.font = (isActive ? '700 12px ' : '600 11.5px ') + STAR_FONT_SANS;
    const textW = ctx.measureText(text).width;
    const padX = 8;
    const dotSpace = 11;
    const bw = textW + padX * 2 + dotSpace;
    const bh = 22;
    const angle = typeof node.angle === 'number'
      ? node.angle
      : Math.atan2(node.y - centre.y, node.x - centre.x);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const gap = node.r + 10;

    let bx;
    let by;
    if (Math.abs(cos) < 0.34) {
      bx = node.x - bw / 2;
      by = sin < 0 ? node.y - gap - bh : node.y + gap;
    } else if (cos >= 0) {
      bx = node.x + gap;
      by = node.y - bh / 2 + sin * 4;
    } else {
      bx = node.x - gap - bw;
      by = node.y - bh / 2 + sin * 4;
    }

    const box = { x1: bx - 3, y1: by - 3, x2: bx + bw + 3, y2: by + bh + 3 };
    if (!isActive && placedBoxes) {
      const collides = placedBoxes.some(
        (b) => !(box.x2 < b.x1 || box.x1 > b.x2 || box.y2 < b.y1 || box.y1 > b.y2)
      );
      if (collides) {
        ctx.restore();
        return false;
      }
    }
    if (placedBoxes) placedBoxes.push(box);

    ctx.globalAlpha = isDim ? 0.28 : 1;
    drawStarRoundedRect(ctx, bx, by, bw, bh, 2);
    ctx.fillStyle = isActive ? pal.pillActiveBg : pal.pillBg;
    ctx.fill();
    ctx.lineWidth = isActive ? 1.4 : 1;
    ctx.strokeStyle = isActive ? pal.pillActiveBorder : pal.pillBorder;
    ctx.stroke();

    // Small kind color indicator pip on the left of the pill.
    const pipColor = node.kind === 'alias'
      ? (pal[node.source] || pal.merge)
      : (isActive ? pal.personRing : pal.nicknameDot);
    ctx.beginPath();
    ctx.arc(bx + padX + 2.5, by + bh / 2, 3, 0, Math.PI * 2);
    ctx.fillStyle = pipColor;
    ctx.fill();
    if (node.kind !== 'alias' && !isActive) {
      ctx.strokeStyle = pal.ink;
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    ctx.fillStyle = isActive ? pal.pillActiveText : pal.pillText;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, bx + padX + dotSpace, by + bh / 2 + 0.5);
    ctx.restore();
    return true;
  }

  function drawStarHud(ctx, w, h, pal, layout, view) {
    ctx.save();
    // Top-left drafting badge.
    ctx.fillStyle = pal.hudAccent;
    ctx.fillRect(22, 22, 6, 6);
    ctx.font = '700 10px ' + STAR_FONT_MONO;
    ctx.fillStyle = pal.hudText;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const nodeCount = layout && layout.nodes ? layout.nodes.length : 0;
    ctx.fillText('IDENTITY ASTROLABE // ' + nodeCount + ' NODES', 34, 25);

    // Bottom-right scale & interaction hint.
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.font = '600 10px ' + STAR_FONT_MONO;
    ctx.fillText(
      'SCALE ' + view.scale.toFixed(2) + '× · DRAG PAN · SCROLL ZOOM',
      w - 22,
      h - 18
    );
    ctx.restore();
  }

  function drawStar() {
    const canvas = el('star-canvas');
    const layout = state.star.layout;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const rect = canvas.getBoundingClientRect();
    const cssWidth = Math.max(320, Math.round(rect.width || state.star.size.width || 960));
    const cssHeight = Math.max(300, Math.round(rect.height || state.star.size.height || 620));
    state.star.size = { width: cssWidth, height: cssHeight };
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pixelWidth = Math.round(cssWidth * dpr);
    const pixelHeight = Math.round(cssHeight * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const pal = starPalette();
    drawStarBackdrop(ctx, cssWidth, cssHeight, pal);

    const view = state.star.view;
    ctx.save();
    ctx.translate(cssWidth / 2 + view.x, cssHeight / 2 + view.y);
    ctx.scale(view.scale, view.scale);
    ctx.translate(-cssWidth / 2, -cssHeight / 2);

    if (!layout || !layout.centre) {
      ctx.restore();
      drawStarHud(ctx, cssWidth, cssHeight, pal, layout, view);
      return;
    }

    const centre = layout.centre;
    const activeId = state.star.hover || state.star.selected || null;

    // 1. Blueprint astrolabe orbits & axes.
    drawStarAstrolabe(ctx, centre, layout, pal);

    // 2. Spokes / radial vectors.
    layout.nodes.forEach((node) => {
      const weight = typeof node.weight === 'number' ? node.weight : starEdgeWeight(state.star.data, node.id);
      const isActiveEdge = activeId && activeId === node.id;
      const isDim = Boolean(activeId && activeId !== node.id && activeId !== centre.id);

      const angle = Math.atan2(node.y - centre.y, node.x - centre.x);
      const sx = centre.x + Math.cos(angle) * (centre.r + 3);
      const sy = centre.y + Math.sin(angle) * (centre.r + 3);
      const ex = node.x - Math.cos(angle) * (node.r + 2);
      const ey = node.y - Math.sin(angle) * (node.r + 2);

      ctx.save();
      if (isActiveEdge) {
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.lineWidth = 6.5;
        ctx.strokeStyle = pal.edgeGlow;
        ctx.lineCap = 'round';
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(ex, ey);
      ctx.lineCap = 'round';
      if (node.kind === 'alias' && node.source === 'merge') {
        ctx.setLineDash([5, 4]);
      }
      if (isActiveEdge) {
        ctx.lineWidth = 2.4;
        ctx.strokeStyle = pal.edgeFocus;
      } else if (isDim) {
        ctx.lineWidth = 0.8;
        ctx.strokeStyle = pal.edgeDim;
      } else {
        ctx.lineWidth = 0.9 + 1.8 * weight;
        if (node.kind === 'alias' && node.source === 'manual') ctx.strokeStyle = pal.edgeManual;
        else if (node.kind === 'alias' && node.source === 'learned') ctx.strokeStyle = pal.edgeLearned;
        else if (node.kind === 'alias') ctx.strokeStyle = pal.edgeMerge;
        else ctx.strokeStyle = pal.edgeNickname;
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Subtle calibration diamond at midpoint for high-confidence manual edges.
      if (!isDim && (isActiveEdge || (node.kind === 'alias' && node.source === 'manual'))) {
        const mx = (sx + ex) / 2;
        const my = (sy + ey) / 2;
        drawStarDiamond(ctx, mx, my, isActiveEdge ? 3.4 : 2.3);
        ctx.fillStyle = isActiveEdge ? pal.personRing : pal.manual;
        ctx.fill();
      }
      ctx.restore();
    });

    // 3. Spoke nodes (draw non-active first, active last on top).
    let activeNode = null;
    layout.nodes.forEach((node) => {
      if (activeId && node.id === activeId) {
        activeNode = node;
        return;
      }
      const isDim = Boolean(activeId && activeId !== centre.id);
      drawStarSpokeNode(ctx, node, pal, false, isDim);
    });
    if (activeNode) {
      drawStarSpokeNode(ctx, activeNode, pal, true, false);
    }

    // 4. Center person emblem.
    drawStarCentre(ctx, centre, pal, state.star.data && state.star.data.stats);

    // 5. Collision-aware archival pill labels.
    const ranked = [...layout.nodes].sort((left, right) => {
      const lOrder = starSourceOrder(left);
      const rOrder = starSourceOrder(right);
      const lw = typeof left.weight === 'number' ? left.weight : starEdgeWeight(state.star.data, left.id);
      const rw = typeof right.weight === 'number' ? right.weight : starEdgeWeight(state.star.data, right.id);
      if (rw !== lw) return rw - lw;
      return lOrder - rOrder;
    });
    const placedBoxes = [
      {
        x1: centre.x - centre.r - 16,
        y1: centre.y - centre.r - 16,
        x2: centre.x + centre.r + 16,
        y2: centre.y + centre.r + 16,
      },
    ];
    // Reserve space for active node pill first so it is never hidden by neighbors.
    if (activeNode) {
      // We draw activeNode pill last on top, so pre-reserve only if needed by drawing regular pills with active check.
    }
    let drawnLabels = 0;
    ranked.forEach((node) => {
      if (activeNode && node.id === activeNode.id) return;
      if (drawnLabels >= STAR_LABEL_LIMIT) return;
      const isDim = Boolean(activeId && activeId !== node.id && activeId !== centre.id);
      if (drawStarLabelPill(ctx, node, centre, pal, false, isDim, placedBoxes)) {
        drawnLabels += 1;
      }
    });
    if (activeNode) {
      drawStarLabelPill(ctx, activeNode, centre, pal, true, false, null);
    }

    ctx.restore();

    // 6. Screen-space drafting HUD.
    drawStarHud(ctx, cssWidth, cssHeight, pal, layout, view);
  }

  function showStarTooltip(hit) {
    if (!hit) {
      el('star-tooltip').classList.add('hidden');
      return;
    }
    const node = hit.node;
    const data = state.star.data || {};
    const weight = starEdgeWeight(data, node.id);
    const lines = [
      '<strong>' + escapeHtml(node.label) + '</strong>',
      escapeHtml(starKindLabel(node)),
    ];
    if (node.group_id) lines.push('群 ' + escapeHtml(node.group_id));
    if (node.count) lines.push('出现 ' + node.count + ' 次');
    if (node.kind === 'alias') {
      lines.push('置信度 ' + Math.round((Number(node.confidence) || weight) * 100) + '%');
    } else if (node.kind === 'nickname') {
      lines.push('关联强度 ' + Math.round(weight * 100) + '%');
    }
    const tooltip = el('star-tooltip');
    tooltip.innerHTML = lines.map((line) => '<p>' + line + '</p>').join('');
    tooltip.classList.remove('hidden');
    const stage = el('star-canvas').parentElement;
    const stageRect = stage.getBoundingClientRect();
    const left = Math.max(10, Math.min(stageRect.width - 210, hit.point.px + 16));
    const top = Math.max(10, Math.min(stageRect.height - 110, hit.point.py + 16));
    tooltip.style.left = left + 'px';
    tooltip.style.top = top + 'px';
  }

  function showStarNode(node) {
    if (!node || node.kind === 'person') {
      state.star.selected = null;
      syncStarListActive('');
      drawStar();
      return;
    }
    focusStarNodeByLabel(node.label);
  }

  function bindStarEvents() {
    el('btn-people-star').addEventListener('click', () => openStarMap(''));
    el('star-close').addEventListener('click', closeStar);
    el('star-modal').addEventListener('click', (event) => {
      if (event.target === el('star-modal')) closeStar();
    });
    el('star-person').addEventListener('change', () => loadStarMap());
    el('btn-star-reload').addEventListener('click', () => loadStarMap());
    el('btn-star-reset').addEventListener('click', () => {
      state.star.view = { scale: 1, x: 0, y: 0 };
      state.star.selected = null;
      syncStarListActive('');
      drawStar();
    });

    const canvas = el('star-canvas');
    let dragMoved = false;
    canvas.addEventListener('mousedown', (event) => {
      state.star.dragging = true;
      dragMoved = false;
      state.star.dragAt = { x: event.clientX, y: event.clientY };
    });
    canvas.addEventListener('mousemove', (event) => {
      if (state.star.dragging && state.star.dragAt) {
        const dx = event.clientX - state.star.dragAt.x;
        const dy = event.clientY - state.star.dragAt.y;
        if (Math.hypot(dx, dy) > 2) dragMoved = true;
        state.star.view.x += dx;
        state.star.view.y += dy;
        state.star.dragAt = { x: event.clientX, y: event.clientY };
        drawStar();
        return;
      }
      const hit = starHitTest(event);
      const hoverId = hit ? hit.node.id : null;
      if (hoverId !== state.star.hover) {
        state.star.hover = hoverId;
        drawStar();
      }
      showStarTooltip(hit);
      canvas.style.cursor = hit ? 'pointer' : 'grab';
    });
    canvas.addEventListener('mouseleave', () => {
      state.star.dragging = false;
      state.star.hover = null;
      el('star-tooltip').classList.add('hidden');
      drawStar();
    });
    window.addEventListener('mouseup', () => {
      state.star.dragging = false;
    });
    canvas.addEventListener('click', (event) => {
      if (dragMoved) {
        dragMoved = false;
        return;
      }
      const hit = starHitTest(event);
      if (hit) showStarNode(hit.node);
      else if (state.star.selected) {
        state.star.selected = null;
        syncStarListActive('');
        drawStar();
      }
    });
    canvas.addEventListener(
      'wheel',
      (event) => {
        if (!state.star.open) return;
        event.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const width = rect.width || state.star.size.width;
        const height = rect.height || state.star.size.height;
        const view = state.star.view;
        const nextScale = Math.min(3, Math.max(0.4, view.scale * Math.exp(-event.deltaY * 0.0012)));
        const px = event.clientX - rect.left - width / 2;
        const py = event.clientY - rect.top - height / 2;
        view.x = px - ((px - view.x) / view.scale) * nextScale;
        view.y = py - ((py - view.y) / view.scale) * nextScale;
        view.scale = nextScale;
        drawStar();
      },
      { passive: false }
    );
    window.addEventListener('resize', () => {
      if (!state.star.open) return;
      layoutStar(state.star.data);
      drawStar();
    });
    if (typeof MutationObserver !== 'undefined') {
      const themeObserver = new MutationObserver(() => {
        if (state.star.open) drawStar();
      });
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      });
    }
  }

  function bindEvents() {
    el('btn-collab').addEventListener('click', () => openCollab());
    el('btn-collab-close').addEventListener('click', closeCollab);
    el('btn-collab-refresh').addEventListener('click', () => loadCollab(true).catch((error) => toast(String(error))));
    el('btn-collab-add').addEventListener('click', addCollabMember);
    el('btn-collab-invite').addEventListener('click', createCollabInvite);
    el('btn-collab-base').addEventListener('click', saveCollabBase);
    el('collab-member-body').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-member-remove]');
      if (btn) removeCollabMember(btn.getAttribute('data-member-remove'));
    });
    el('collab-token-body').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-token-revoke]');
      if (btn) revokeCollabToken(btn.getAttribute('data-token-revoke'));
    });
    el('collab-audit-body').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-audit-undo]');
      if (btn) undoCollabAudit(Number(btn.getAttribute('data-audit-undo')));
    });
    el('collab-invite-result').addEventListener('click', async (event) => {
      const btn = event.target.closest('[data-copy-link]');
      if (!btn) return;
      const link = btn.getAttribute('data-copy-link') || '';
      const ok = await copyTextValue(link);
      if (ok) {
        toast('链接已复制');
        return;
      }
      const code = btn.parentElement ? btn.parentElement.querySelector('.collab-link') : null;
      if (code) {
        try {
          const range = document.createRange();
          range.selectNodeContents(code);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        } catch (error) {}
      }
      toast('浏览器限制了剪贴板，已选中链接，请按 Ctrl+C 复制');
    });
    const railArchive = el('rail-archive');
    if (railArchive) {
      railArchive.addEventListener('click', () => {
        closeOtherSheets('');
      });
    }
    el('btn-refresh').addEventListener('click', async () => {
      await loadOverview();
      if (state.groupId) await loadQuotes();
      if (state.stats.open) await loadStats();
      if (state.collab.open) await loadCollab(true);
      toast('已刷新');
    });

    let searchTimer = 0;
    el('search').addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(async () => {
        const next = el('search').value.trim();
        if (next === state.keyword) return;
        state.keyword = next;
        state.page = 1;
        await loadQuotes();
      }, 320);
    });
    el('search').addEventListener('change', async () => {
      state.keyword = el('search').value.trim();
      state.page = 1;
      await loadQuotes();
    });
    el('search').addEventListener('keydown', async (event) => {
      if (event.key === 'Enter') {
        state.keyword = el('search').value.trim();
        state.page = 1;
        await loadQuotes();
      }
    });

    el('sort').addEventListener('change', async () => {
      state.sort = el('sort').value;
      state.page = 1;
      await loadQuotes();
    });

    el('page-size').addEventListener('change', async () => {
      state.pageSize = gridPageSize();
      state.page = 1;
      await loadQuotes();
    });

    el('btn-select-all').addEventListener('click', () => {
      state.items.forEach((item) => state.selected.add(item.name));
      document.querySelectorAll('.card').forEach((card) => {
        card.classList.add('selected');
        const box = card.querySelector('input[type="checkbox"]');
        if (box) box.checked = true;
      });
      updateSelectionUi();
    });

    el('btn-clear').addEventListener('click', () => {
      state.selected.clear();
      document.querySelectorAll('.card').forEach((card) => {
        card.classList.remove('selected');
        const box = card.querySelector('input[type="checkbox"]');
        if (box) box.checked = false;
      });
      updateSelectionUi();
    });

    el('btn-delete').addEventListener('click', deleteSelected);
    el('btn-move').addEventListener('click', moveSelected);
    el('btn-delete-group').addEventListener('click', deleteWholeGroup);
    el('btn-save-settings').addEventListener('click', saveSettings);
    if (el('btn-temp-pool-refresh')) {
      el('btn-temp-pool-refresh').addEventListener('click', refreshTempPool);
    }
    el('btn-rebind-quotes').addEventListener('click', rebindQuotes);
    el('btn-mark-restricted').addEventListener('click', () => markRestricted(true));
    el('btn-unmark-restricted').addEventListener('click', () => markRestricted(false));
    el('btn-scan-rating').addEventListener('click', scanRating);
    el('restricted-filter').addEventListener('change', async () => {
      state.restrictedFilter = el('restricted-filter').value || '0';
      state.page = 1;
      await loadQuotes();
    });
    el('btn-sent-clear').addEventListener('click', clearSent);

    el('btn-semantic-run').addEventListener('click', runSemantic);
    el('btn-semantic-cancel').addEventListener('click', cancelSemantic);
    el('btn-semantic-reset').addEventListener('click', resetSemantic);
    if (el('btn-model-config')) {
      el('btn-model-config').addEventListener('click', openModelConfig);
    }
    if (el('mc-close')) el('mc-close').addEventListener('click', closeModelConfig);
    if (el('mc-cancel')) el('mc-cancel').addEventListener('click', closeModelConfig);
    if (el('mc-save')) el('mc-save').addEventListener('click', saveModelConfig);
    if (el('btn-mc-test-emb')) el('btn-mc-test-emb').addEventListener('click', () => testModelConfig('embedding'));
    if (el('btn-mc-test-sem')) el('btn-mc-test-sem').addEventListener('click', () => testModelConfig('semantic'));
    if (el('btn-mc-test-all')) el('btn-mc-test-all').addEventListener('click', () => testModelConfig('both'));
    if (el('mc-emb-mode')) el('mc-emb-mode').addEventListener('change', syncModelConfigVisibility);
    if (el('mc-sem-mode')) el('mc-sem-mode').addEventListener('change', syncModelConfigVisibility);
    if (el('model-config-modal')) {
      el('model-config-modal').addEventListener('click', (event) => {
        if (event.target === el('model-config-modal')) closeModelConfig();
      });
    }
    el('semantic-mode').addEventListener('change', async () => {
      applySemanticMode();
      state.page = 1;
      await loadQuotes();
    });
    el('min-score').addEventListener('change', async () => {
      state.minScore = Number(el('min-score').value || 0);
      if (state.mode === 'semantic') {
        state.page = 1;
        await loadQuotes();
      }
    });

    el('btn-prev').addEventListener('click', async () => {
      if (state.page <= 1) return;
      state.page -= 1;
      await loadQuotes();
    });
    el('btn-next').addEventListener('click', async () => {
      if (state.page >= state.pages) return;
      state.page += 1;
      await loadQuotes();
    });

    el('lightbox-close').addEventListener('click', closeLightbox);
    el('lightbox').addEventListener('click', (event) => {
      if (event.target === el('lightbox')) closeLightbox();
    });
    el('lightbox-assign').addEventListener('click', () => {
      const item = state.lightboxItem;
      if (item) openAssign('single', [item.name], itemSubjects(item));
    });
    el('lightbox-clear-subject').addEventListener('click', clearLightboxSubject);

    el('subject-filter').addEventListener('change', async () => {
      state.subjectFilter = el('subject-filter').value;
      state.page = 1;
      await loadQuotes();
    });
    el('btn-assign').addEventListener('click', () =>
      openAssign('multi', Array.from(state.selected))
    );

    el('assign-cancel').addEventListener('click', closeAssign);
    if (el('assign-confirm')) {
      el('assign-confirm').addEventListener('click', confirmAssignMulti);
    }
    if (el('assign-mode-bar')) {
      el('assign-mode-bar').addEventListener('click', (event) => {
        const btn = event.target.closest('[data-assign-mode]');
        if (!btn) return;
        state.assign.assignMode = btn.getAttribute('data-assign-mode') || 'replace';
        syncAssignChrome();
      });
    }
    el('assign-modal').addEventListener('click', (event) => {
      if (event.target === el('assign-modal')) closeAssign();
    });
    el('assign-search').addEventListener('change', () => {
      state.assign.q = el('assign-search').value.trim();
      loadAssignCandidates();
    });
    el('assign-search').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        state.assign.q = el('assign-search').value.trim();
        loadAssignCandidates();
      }
    });

    el('btn-people').addEventListener('click', openPeople);
    bindStarEvents();
    el('people-close').addEventListener('click', closePeople);
    el('people-modal').addEventListener('click', (event) => {
      if (event.target === el('people-modal')) closePeople();
    });
    el('people-search').addEventListener('change', () => {
      state.people.q = el('people-search').value.trim();
      state.people.page = 1;
      loadPeople();
    });
    el('people-search').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        state.people.q = el('people-search').value.trim();
        state.people.page = 1;
        loadPeople();
      }
    });
    el('btn-people-sync').addEventListener('click', syncIdentities);
    el('btn-alias-refresh').addEventListener('click', loadAliasCandidates);
    el('btn-alias-learn').addEventListener('click', learnAliasesNow);
    el('alias-list').addEventListener('click', (event) => {
      const button = event.target.closest('[data-alias-action]');
      if (!button) return;
      const id = Number(button.getAttribute('data-id') || 0);
      if (!id) return;
      if (button.getAttribute('data-alias-action') === 'confirm') confirmAlias(id);
      else rejectAlias(id);
    });
    el('identity-auto-sync').addEventListener('change', () =>
      saveIdentitySchedule({ enabled: el('identity-auto-sync').checked })
    );
    el('identity-sync-interval').addEventListener('change', () =>
      saveIdentitySchedule({ interval_hours: Number(el('identity-sync-interval').value) || 24 })
    );
    el('btn-people-backfill').addEventListener('click', backfillSubjects);
    el('btn-people-review').addEventListener('click', openReview);
    el('btn-people-tidy').addEventListener('click', tidyAliases);
    el('btn-people-speaker').addEventListener('click', backfillSpeakers);
    el('btn-people-match').addEventListener('click', () => el('people-file').click());
    el('people-file').addEventListener('change', () => {
      const file = el('people-file').files && el('people-file').files[0];
      el('people-file').value = '';
      matchByFile(file);
    });
    el('people-prev').addEventListener('click', () => {
      if (state.people.page <= 1) return;
      state.people.page -= 1;
      loadPeople();
    });
    el('people-next').addEventListener('click', () => {
      if (state.people.page >= state.people.pages) return;
      state.people.page += 1;
      loadPeople();
    });
    el('btn-people-merge').addEventListener('click', mergePeople);
    el('btn-people-split').addEventListener('click', splitCurrentPerson);
    el('btn-people-clear-sel').addEventListener('click', () => {
      state.people.selected.clear();
      renderPeople();
    });

    el('btn-stats').addEventListener('click', openStats);
    el('btn-collections').addEventListener('click', openCollections);
    el('collections-close').addEventListener('click', closeCollections);
    el('btn-collections-refresh').addEventListener('click', loadCollections);
    el('btn-collections-new').addEventListener('click', newCollectionDraft);
    el('btn-collection-save').addEventListener('click', saveCollection);
    el('btn-collection-delete').addEventListener('click', deleteCollection);
    el('btn-collection-add-selected').addEventListener('click', addSelectedToCollection);
    el('btn-add-to-collection').addEventListener('click', openCollections);
    el('btn-weekly-save').addEventListener('click', saveWeekly);
    el('btn-weekly-test').addEventListener('click', testWeekly);
    el('collections-modal').addEventListener('click', (event) => {
      if (event.target === el('collections-modal')) closeCollections();
    });
    el('stats-close').addEventListener('click', closeStats);
    el('stats-modal').addEventListener('click', (event) => {
      if (event.target === el('stats-modal')) closeStats();
    });
    el('btn-stats-refresh').addEventListener('click', loadStats);
    el('stats-scope').addEventListener('change', () => {
      state.stats.scope = el('stats-scope').value;
      loadStats();
    });
    el('stats-top').addEventListener('change', () => {
      state.stats.top = parseInt(el('stats-top').value, 10) || 20;
      loadStats();
    });

    el('btn-trash').addEventListener('click', openTrash);
    el('trash-close').addEventListener('click', closeTrash);
    el('btn-trash-refresh').addEventListener('click', loadTrash);
    el('btn-trash-empty').addEventListener('click', emptyTrashAll);
    el('trash-modal').addEventListener('click', (event) => {
      if (event.target === el('trash-modal')) closeTrash();
    });
    el('filter-person').addEventListener('change', async () => {
      state.filterPerson = el('filter-person').value;
      state.page = 1;
      await loadQuotes();
    });
    const applyTagFilter = async () => {
      state.filterTags = (el('filter-tag').value || '').trim();
      state.page = 1;
      await loadQuotes();
    };
    el('filter-tag').addEventListener('change', applyTagFilter);
    el('filter-tag').addEventListener('keydown', async (event) => {
      if (event.key === 'Enter') await applyTagFilter();
    });
    el('filter-range').addEventListener('change', async () => {
      state.filterRange = Number(el('filter-range').value) || 0;
      state.page = 1;
      await loadQuotes();
    });
    el('btn-insights').addEventListener('click', openInsights);
    el('insights-close').addEventListener('click', closeInsights);
    el('btn-insights-refresh').addEventListener('click', loadHeatmap);
    el('btn-timeline-load').addEventListener('click', loadTimeline);
    el('btn-annual-load').addEventListener('click', loadAnnualPreview);
    el('insights-modal').addEventListener('click', (event) => {
      if (event.target === el('insights-modal')) closeInsights();
    });
    el('btn-tag-scan').addEventListener('click', scanTags);
    el('btn-tag-pause').addEventListener('click', toggleTagPause);

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        const mcModal = el('model-config-modal');
        if (mcModal && !mcModal.classList.contains('hidden')) {
          closeModelConfig();
          return;
        }
        if (state.assign.open) {
          closeAssign();
          return;
        }
        if (state.stats.open) {
          closeStats();
          return;
        }
        if (state.star.open) {
          closeStar();
          return;
        }
        if (state.people.open) {
          closePeople();
          return;
        }
        if (state.insights.open) {
          closeInsights();
          return;
        }
        if (state.trash.open) {
          closeTrash();
          return;
        }
        closeLightbox();
      }
    });
  }

  function applyContext(context) {
    state.ctx = context || {};
    if (state.ctx.isDark) document.documentElement.setAttribute('data-theme', 'dark');
    else document.documentElement.removeAttribute('data-theme');
    if (state.ctx.pageTitle) document.title = state.ctx.pageTitle;
  }

  async function boot() {
    try {
      state.plugin = await waitForBridge();
      if (typeof state.plugin.ready === 'function') await state.plugin.ready();
      applyContext(typeof state.plugin.getContext === 'function' ? state.plugin.getContext() : {});
      if (typeof state.plugin.onContext === 'function') {
        state.plugin.onContext((context) => applyContext(context));
      }
      bindEvents();
      applySemanticMode();
      resetMain();
      await loadOverview();
      await loadSemanticStatus();
      await loadSent();
      if (!state.groupId) {
        el('subtitle').textContent = '还没有任何群投稿过语录';
      }
    } catch (error) {
      el('subtitle').textContent = '初始化失败：' + (error && error.message ? error.message : error);
      toast('初始化失败：' + (error && error.message ? error.message : error), 6000);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
