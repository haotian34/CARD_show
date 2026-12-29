const STORAGE_KEY = 'card-show-mobile-preferences-v2';

const els = {
  stickyHeader: document.getElementById('sticky-header'),
  headerCount: document.getElementById('header-count'),
  searchToggle: document.getElementById('search-toggle'),
  searchPanel: document.getElementById('search-panel'),
  searchInput: document.getElementById('search-input'),
  searchClear: document.getElementById('search-clear'),
  updateButton: document.getElementById('update-button'),
  installButton: document.getElementById('install-button'),
  shareButton: document.getElementById('share-button'),
  filterRow: document.getElementById('filter-row'),
  resultCount: document.getElementById('result-count'),
  resetFilters: document.getElementById('reset-filters'),
  sortSelect: document.getElementById('sort-select'),
  viewGrid: document.getElementById('view-grid'),
  viewList: document.getElementById('view-list'),
  cardGrid: document.getElementById('card-grid'),
  emptyState: document.getElementById('empty-state'),
  emptyTitle: document.getElementById('empty-title'),
  emptyDesc: document.getElementById('empty-desc'),
  emptyReset: document.getElementById('empty-reset'),
  viewerRoot: document.getElementById('viewer-root'),
  viewerCounter: document.getElementById('viewer-counter'),
  viewerShare: document.getElementById('viewer-share'),
  viewerLoading: document.getElementById('viewer-loading'),
  loadingThumb: document.getElementById('loading-thumb'),
  loadingName: document.getElementById('loading-name'),
  loadingStatus: document.getElementById('loading-status'),
  viewerError: document.getElementById('viewer-error'),
  viewerErrorText: document.getElementById('viewer-error-text'),
  viewerRetry: document.getElementById('viewer-retry'),
  viewerErrorBack: document.getElementById('viewer-error-back'),
  hudPlayer: document.getElementById('hud-player'),
  hudTags: document.getElementById('hud-tags'),
  hudTitle: document.getElementById('hud-title'),
  prevBtn: document.getElementById('prev-btn'),
  flipBtn: document.getElementById('flip-btn'),
  resetBtn: document.getElementById('reset-btn'),
  nextBtn: document.getElementById('next-btn'),
  toast: document.getElementById('toast'),
};

let cards = [];
let filteredCards = [];
let activeCard = null;
let lastViewedId = '';
let activeFilter = 'all';
let searchQuery = '';
let sortMode = 'year-desc';
let viewMode = 'grid';
let manifestVersion = '';
let updateInFlight = false;
let deferredInstallPrompt = null;
let toastTimer = null;

// Lazy-loaded 3D viewer module (Three.js is NOT loaded until a user taps a card)
let viewerModulePromise = null;
let viewerApi = null;
let viewerOpen = false;
let viewerHistoryPushed = false;
let viewerOpenSeq = 0;
const loadedThumbUrls = new Set();

function readPreferences() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function writePreferences(patch) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readPreferences(), ...patch }));
  } catch {
    // Ignore storage errors in private browsing mode
  }
}

function versionedAssetUrl(url, version) {
  if (!url || !version || /^(data:|blob:)/.test(url)) return url;
  return `${url}${url.includes('?') ? '&' : '?'}v=${encodeURIComponent(version)}`;
}

function normalizeCards(rawCards, version) {
  return rawCards.map((card) => {
    const urls = {};
    for (const [key, value] of Object.entries(card.urls || {})) {
      urls[key] = value ? versionedAssetUrl(value, version) : value;
    }
    return {
      ...card,
      thumbnail: versionedAssetUrl(card.thumbnail, version),
      urls,
    };
  });
}

function displaySeries(card) {
  if (card.displaySeries) return card.displaySeries;
  return [card.year, card.set, card.insert, card.serial].filter(Boolean).join(' ');
}

function usesSlab(card) {
  return Boolean(card?.slab && card.slabEnabled && card.urls?.slabFront);
}

function isLandscape(card) {
  const source = usesSlab(card) ? card.slab : card.dimensions;
  return Number(source?.width) > Number(source?.height);
}

function playerKey(card) {
  return String(card.name || '其他').trim().toLowerCase();
}

function shortPlayerLabel(name, allNames) {
  const clean = String(name || '其他').trim();
  const lower = clean.toLowerCase();
  if (lower.includes('scottie')) return 'Scottie';
  if (lower.includes('giannis')) return 'Giannis';
  if (lower.includes('middleton')) return 'Middleton';
  const parts = clean.split(/\s+/);
  if (parts.length <= 1) return clean;
  if (clean.length <= 11) return clean;
  const last = parts[parts.length - 1];
  const lastCount = allNames.filter((n) => n.split(/\s+/).slice(-1)[0] === last).length;
  if (lastCount === 1 && last.length <= 11) return last;
  return clean;
}

function extractSerialTag(card) {
  const raw = String(card.serial || '').trim();
  if (!raw) return '';
  const match = raw.match(/\/\s*(\d+)/);
  return match ? `/${match[1]}` : raw;
}

function cardBadges(card, maxCount = 3) {
  const tags = [];
  if (usesSlab(card)) {
    if (card.slab?.type === 'panini_onetouch') {
      tags.push({ text: '卡砖', tone: 'accent' });
    } else {
      const grade = String(card.title || card.badge || '').match(/PSA\s*\d+(?:\.\d+)?/i)?.[0]?.toUpperCase();
      tags.push({ text: grade || '评级壳', tone: 'accent' });
    }
  }
  const serial = extractSerialTag(card);
  if (serial) tags.push({ text: serial, tone: 'gold' });
  if (card.autograph) tags.push({ text: '签字', tone: 'default' });
  if (card.rookie && tags.length < maxCount) tags.push({ text: 'RC', tone: 'default' });
  if (isLandscape(card) && tags.length < maxCount) tags.push({ text: '横版', tone: 'default' });
  return tags.slice(0, maxCount);
}

function parseStartYear(card) {
  const m = String(card.year || card.title || '').match(/(19|20)\d{2}/);
  return m ? Number(m[0]) : 0;
}

function matchesFilter(card, filterKey) {
  if (filterKey === 'all') return true;
  if (filterKey === 'type:slab') return usesSlab(card);
  if (filterKey === 'type:auto') return Boolean(card.autograph);
  if (filterKey === 'type:rookie') return Boolean(card.rookie);
  if (filterKey === 'type:landscape') return isLandscape(card);
  if (filterKey.startsWith('player:')) return playerKey(card) === filterKey.slice(7);
  return true;
}

function matchesSearch(card, query) {
  if (!query) return true;
  const haystack = [
    card.name,
    card.title,
    card.displaySeries,
    card.team,
    card.year,
    card.set,
    card.insert,
    card.serial,
    card.badge,
    card.parallel,
    usesSlab(card) ? (card.slab?.type === 'panini_onetouch' ? '卡砖 onetouch one-touch 原封砖' : 'psa 评级 评级壳') : '裸卡',
    card.autograph ? '签字 auto autograph' : '',
    card.rookie ? '新秀 rc rookie' : '',
    isLandscape(card) ? '横版 horizontal' : '竖版',
  ].join(' ').toLowerCase();

  return query.split(/\s+/).filter(Boolean).every((token) => haystack.includes(token));
}

function sortCards(list) {
  const copy = [...list];
  if (sortMode === 'year-desc') {
    copy.sort((a, b) => (parseStartYear(b) - parseStartYear(a)) || String(a.id).localeCompare(String(b.id)));
  } else if (sortMode === 'year-asc') {
    copy.sort((a, b) => (parseStartYear(a) - parseStartYear(b)) || String(a.id).localeCompare(String(b.id)));
  } else if (sortMode === 'player') {
    copy.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')) || (parseStartYear(b) - parseStartYear(a)) || String(a.id).localeCompare(String(b.id)));
  } else {
    copy.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  }
  return copy;
}

function computeFilteredCards() {
  const q = searchQuery.trim().toLowerCase();
  filteredCards = sortCards(cards.filter((card) => matchesFilter(card, activeFilter) && matchesSearch(card, q)));
  return filteredCards;
}

function buildFilterChips() {
  const playerMap = new Map();
  for (const card of cards) {
    const key = playerKey(card);
    if (!playerMap.has(key)) {
      playerMap.set(key, { key, name: card.name || '其他', count: 0 });
    }
    playerMap.get(key).count += 1;
  }
  const players = [...playerMap.values()].sort((a, b) => (b.count - a.count) || a.name.localeCompare(b.name));
  const allNames = players.map((p) => p.name);

  const makeChip = (key, label, count) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', activeFilter === key ? 'true' : 'false');
    btn.className = `filter-chip${activeFilter === key ? ' active' : ''}`;
    btn.textContent = label;
    const countNode = document.createElement('small');
    countNode.textContent = String(count);
    btn.appendChild(countNode);
    btn.addEventListener('click', () => {
      if (activeFilter === key) return;
      activeFilter = key;
      buildFilterChips();
      renderCardGrid();
    });
    return btn;
  };

  els.filterRow.replaceChildren();
  els.filterRow.appendChild(makeChip('all', '全部', cards.length));

  for (const player of players) {
    const label = shortPlayerLabel(player.name, allNames);
    els.filterRow.appendChild(makeChip(`player:${player.key}`, label, player.count));
  }

  const typeGroups = [
    ['type:slab', '卡砖/评级'],
    ['type:auto', '签字'],
    ['type:rookie', 'RC'],
    ['type:landscape', '横版'],
  ].map(([key, label]) => ({
    key,
    label,
    count: cards.filter((card) => matchesFilter(card, key)).length,
  })).filter((item) => item.count > 0);

  if (typeGroups.length > 0) {
    const divider = document.createElement('span');
    divider.className = 'filter-divider';
    divider.setAttribute('aria-hidden', 'true');
    els.filterRow.appendChild(divider);
    for (const item of typeGroups) {
      els.filterRow.appendChild(makeChip(item.key, item.label, item.count));
    }
  }
}

function createTagElements(badges) {
  return badges.map((badge) => {
    const span = document.createElement('span');
    span.className = `tag-chip${badge.tone === 'accent' ? ' accent' : badge.tone === 'gold' ? ' gold' : ''}`;
    span.textContent = badge.text;
    return span;
  });
}

function applyViewMode() {
  els.cardGrid.classList.toggle('grid-view', viewMode === 'grid');
  els.cardGrid.classList.toggle('list-view', viewMode === 'list');
  els.viewGrid.classList.toggle('active', viewMode === 'grid');
  els.viewGrid.setAttribute('aria-pressed', viewMode === 'grid' ? 'true' : 'false');
  els.viewList.classList.toggle('active', viewMode === 'list');
  els.viewList.setAttribute('aria-pressed', viewMode === 'list' ? 'true' : 'false');
}

function renderCardGrid() {
  computeFilteredCards();
  const isFiltered = activeFilter !== 'all' || searchQuery.trim().length > 0;

  els.headerCount.textContent = `${cards.length} 张收藏`;
  els.resultCount.textContent = isFiltered
    ? `筛选结果 ${filteredCards.length} / ${cards.length} 张`
    : `全部 ${cards.length} 张`;
  els.resetFilters.hidden = !isFiltered;

  applyViewMode();
  els.cardGrid.replaceChildren();

  if (filteredCards.length === 0) {
    els.emptyReset.hidden = false;
    els.emptyState.hidden = false;
    return;
  }
  els.emptyState.hidden = true;

  const fragment = document.createDocumentFragment();
  filteredCards.forEach((card, index) => {
    const thumbUrl = card.thumbnail || card.urls?.front || '';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `card-tile${card.id === lastViewedId ? ' is-last-viewed' : ''}`;
    button.dataset.cardId = card.id;
    button.setAttribute('aria-label', `打开 ${card.title || card.name} 的 3D 展示`);

    const media = document.createElement('span');
    media.className = `tile-media${loadedThumbUrls.has(thumbUrl) ? ' is-loaded' : ''}`;

    const skeleton = document.createElement('span');
    skeleton.className = 'tile-skeleton';
    skeleton.setAttribute('aria-hidden', 'true');

    const img = document.createElement('img');
    img.src = thumbUrl;
    img.alt = card.title || card.name || '球星卡';
    img.draggable = false;
    if (index < 6) {
      img.loading = 'eager';
      img.decoding = 'sync';
      if ('fetchPriority' in img) img.fetchPriority = 'high';
    } else {
      img.loading = 'lazy';
      img.decoding = 'async';
    }
    const markLoaded = () => {
      if (thumbUrl) loadedThumbUrls.add(thumbUrl);
      media.classList.add('is-loaded');
    };
    if (!loadedThumbUrls.has(thumbUrl)) {
      img.addEventListener('load', markLoaded, { once: true });
      img.addEventListener('error', markLoaded, { once: true });
      if (img.complete && img.naturalWidth > 0) markLoaded();
    }

    media.append(skeleton, img);

    const body = document.createElement('span');
    body.className = 'tile-body';

    const player = document.createElement('span');
    player.className = 'tile-player';
    player.textContent = card.name || '未命名球星卡';

    const series = document.createElement('span');
    series.className = 'tile-series';
    series.textContent = displaySeries(card);

    const meta = document.createElement('span');
    meta.className = 'tile-meta';
    if (card.year) {
      const year = document.createElement('span');
      year.className = 'meta-year';
      year.textContent = card.year;
      meta.appendChild(year);
    }
    for (const tagEl of createTagElements(cardBadges(card, 3))) {
      meta.appendChild(tagEl);
    }

    body.append(player, series, meta);

    const chevron = document.createElement('span');
    chevron.className = 'tile-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.innerHTML = '3D<svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>';

    button.append(media, body, chevron);
    button.addEventListener('click', () => openCardInViewer(card.id));
    fragment.appendChild(button);
  });

  els.cardGrid.appendChild(fragment);
}

function updateLastViewedMarker() {
  document.querySelectorAll('.card-tile[data-card-id]').forEach((node) => {
    node.classList.toggle('is-last-viewed', node.dataset.cardId === lastViewedId);
  });
}

function navListForViewer() {
  if (activeCard && filteredCards.some((c) => c.id === activeCard.id)) return filteredCards;
  return cards;
}

function updateViewerHud(card) {
  if (!card) return;
  const list = navListForViewer();
  const idx = list.findIndex((c) => c.id === card.id);
  els.viewerCounter.textContent = `${String(Math.max(0, idx) + 1).padStart(2, '0')} / ${String(list.length).padStart(2, '0')}`;
  els.hudPlayer.textContent = card.name || '球星卡';
  els.hudTitle.textContent = card.title || displaySeries(card);
  els.hudTags.replaceChildren(...createTagElements(cardBadges(card, 4)));

  const single = list.length <= 1;
  els.prevBtn.disabled = single;
  els.nextBtn.disabled = single;
}

function showViewerError(message) {
  els.viewerLoading.classList.add('ready');
  els.viewerErrorText.textContent = message || '这张卡暂时无法加载高清 3D 资源';
  els.viewerError.hidden = false;
  els.flipBtn.disabled = true;
  els.resetBtn.disabled = true;
}

function clearViewerError() {
  els.viewerError.hidden = true;
  els.flipBtn.disabled = false;
  els.resetBtn.disabled = false;
}

async function ensureViewerApi() {
  if (viewerApi) return viewerApi;
  if (!viewerModulePromise) {
    viewerModulePromise = import('./viewer3d.js').then(async (mod) => {
      await mod.initViewer({
        onClose: handleViewerClosed,
      });
      viewerApi = mod;
      return mod;
    }).catch((error) => {
      viewerModulePromise = null;
      throw error;
    });
  }
  return viewerModulePromise;
}

function setCardUrlParam(cardId, mode = 'replace') {
  const url = new URL(window.location.href);
  if (cardId) {
    url.searchParams.set('card', cardId);
  } else {
    url.searchParams.delete('card');
  }
  if (mode === 'push') {
    history.pushState({ cardViewer: Boolean(cardId), cardId: cardId || '' }, '', url);
  } else {
    history.replaceState({ cardViewer: Boolean(cardId), cardId: cardId || '' }, '', url);
  }
}

async function openCardInViewer(cardId, options = {}) {
  const next = cards.find((c) => c.id === cardId);
  if (!next) return;

  const seq = ++viewerOpenSeq;
  const wasOpen = viewerOpen;
  activeCard = next;
  lastViewedId = next.id;
  writePreferences({ lastViewedId });
  updateLastViewedMarker();
  updateViewerHud(next);

  clearViewerError();
  els.loadingThumb.src = next.thumbnail || '';
  els.loadingName.textContent = next.name || '球星卡';
  els.loadingStatus.textContent = viewerApi ? '正在加载高清卡面…' : '正在启动 3D 展厅…';
  els.viewerLoading.classList.remove('ready');

  viewerOpen = true;
  document.body.classList.add('viewer-open');
  els.viewerRoot.classList.remove('hidden');
  els.viewerRoot.setAttribute('aria-hidden', 'false');

  if (!options.fromHistory) {
    if (!wasOpen) {
      setCardUrlParam(next.id, 'push');
      viewerHistoryPushed = true;
    } else {
      setCardUrlParam(next.id, 'replace');
    }
  }

  try {
    const api = await ensureViewerApi();
    if (seq !== viewerOpenSeq || !viewerOpen) return;

    els.loadingStatus.textContent = '正在加载高清卡面…';
    const loaded = wasOpen
      ? await api.setViewerCard(next)
      : await api.openCardViewer(next);

    if (!loaded || seq !== viewerOpenSeq || !viewerOpen) return;
    els.viewerLoading.classList.add('ready');
    document.title = `${next.name || '球星卡'} · 球星卡show`;
  } catch (error) {
    if (seq !== viewerOpenSeq || !viewerOpen) return;
    console.error('Failed to load card in 3D viewer:', error);
    showViewerError(navigator.onLine === false ? '当前处于离线状态，这张卡的高清文件尚未缓存' : '高清卡面加载失败，请检查网络后重试');
  }
}

function handleViewerClosed() {
  viewerOpenSeq += 1;
  viewerOpen = false;
  clearViewerError();
  els.viewerRoot.classList.add('hidden');
  els.viewerRoot.setAttribute('aria-hidden', 'true');
  els.viewerLoading.classList.remove('ready');
  document.body.classList.remove('viewer-open');
  document.title = '球星卡show · 掌上 3D 卡册';

  if (viewerHistoryPushed) {
    viewerHistoryPushed = false;
    history.back();
  } else {
    setCardUrlParam('', 'replace');
  }
}

function closeViewerNow(fromHistory = false) {
  if (!viewerOpen) return;
  if (fromHistory) {
    viewerHistoryPushed = false;
  }
  if (viewerApi) {
    viewerApi.closeCardViewer();
  } else {
    handleViewerClosed();
  }
}

function stepViewerCard(delta) {
  if (!viewerOpen || !activeCard) return;
  const list = navListForViewer();
  if (list.length <= 1) return;
  const idx = Math.max(0, list.findIndex((c) => c.id === activeCard.id));
  const next = list[(idx + delta + list.length) % list.length];
  if (next) openCardInViewer(next.id, { fromHistory: false });
}

function showToast(message) {
  window.clearTimeout(toastTimer);
  els.toast.textContent = message;
  els.toast.classList.add('visible');
  toastTimer = window.setTimeout(() => els.toast.classList.remove('visible'), 2400);
}

async function shareUrl(targetCard = null) {
  const url = new URL(window.location.href);
  if (targetCard) {
    url.searchParams.set('card', targetCard.id);
  } else {
    url.searchParams.delete('card');
  }
  const shareData = targetCard
    ? {
        title: `${targetCard.name} · 球星卡show`,
        text: `看看这张 ${targetCard.title || targetCard.name}`,
        url: url.toString(),
      }
    : {
        title: '球星卡show · 掌上 3D 卡册',
        text: `我的 ${cards.length} 张 3D 球星卡收藏`,
        url: url.toString(),
      };

  try {
    if (navigator.share) {
      await navigator.share(shareData);
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url.toString());
      showToast(targetCard ? '卡片链接已复制' : '卡册链接已复制');
    } else {
      window.prompt('复制链接', url.toString());
    }
  } catch (error) {
    if (error?.name !== 'AbortError') {
      console.warn('Share failed:', error);
      showToast('暂时无法调用分享');
    }
  }
}

function resetAllFilters() {
  activeFilter = 'all';
  searchQuery = '';
  els.searchInput.value = '';
  els.searchClear.hidden = true;
  buildFilterChips();
  renderCardGrid();
}

function setSearchOpen(open) {
  els.searchPanel.hidden = !open;
  els.searchToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) {
    els.searchInput.focus();
  } else if (searchQuery) {
    searchQuery = '';
    els.searchInput.value = '';
    els.searchClear.hidden = true;
    renderCardGrid();
  }
}

function bindEvents() {
  // Subtle sticky border when scrolling
  window.addEventListener('scroll', () => {
    els.stickyHeader.classList.toggle('is-scrolled', window.scrollY > 8);
  }, { passive: true });

  // Search
  els.searchToggle.addEventListener('click', () => {
    setSearchOpen(els.searchPanel.hidden);
  });
  els.searchInput.addEventListener('input', () => {
    searchQuery = els.searchInput.value;
    els.searchClear.hidden = searchQuery.length === 0;
    renderCardGrid();
  });
  els.searchClear.addEventListener('click', () => {
    searchQuery = '';
    els.searchInput.value = '';
    els.searchClear.hidden = true;
    els.searchInput.focus();
    renderCardGrid();
  });

  // Reset filters
  els.resetFilters.addEventListener('click', resetAllFilters);
  els.emptyReset.addEventListener('click', resetAllFilters);

  // Sort & View mode
  els.sortSelect.addEventListener('change', () => {
    sortMode = els.sortSelect.value;
    writePreferences({ sortMode });
    renderCardGrid();
  });
  els.viewGrid.addEventListener('click', () => {
    if (viewMode === 'grid') return;
    viewMode = 'grid';
    writePreferences({ viewMode });
    applyViewMode();
  });
  els.viewList.addEventListener('click', () => {
    if (viewMode === 'list') return;
    viewMode = 'list';
    writePreferences({ viewMode });
    applyViewMode();
  });

  // Top bar actions
  els.updateButton.addEventListener('click', refreshCardsFromServer);
  els.shareButton.addEventListener('click', () => shareUrl(null));
  els.viewerShare.addEventListener('click', () => shareUrl(activeCard));

  // Viewer actions
  document.getElementById('close-btn').addEventListener('click', () => closeViewerNow(false));
  els.viewerErrorBack.addEventListener('click', () => closeViewerNow(false));
  els.viewerRetry.addEventListener('click', () => {
    if (activeCard) openCardInViewer(activeCard.id, { fromHistory: true });
  });
  els.prevBtn.addEventListener('click', () => stepViewerCard(-1));
  els.nextBtn.addEventListener('click', () => stepViewerCard(1));
  els.flipBtn.addEventListener('click', () => viewerApi?.flipViewerCard?.());
  els.resetBtn.addEventListener('click', () => viewerApi?.resetViewerAngle?.());

  // Keyboard navigation inside viewer
  document.addEventListener('keydown', (event) => {
    if (!viewerOpen) {
      if (event.key === '/' && document.activeElement !== els.searchInput) {
        event.preventDefault();
        setSearchOpen(true);
      }
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      stepViewerCard(-1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      stepViewerCard(1);
    } else if (event.key.toLowerCase() === 'f' || event.key === ' ') {
      event.preventDefault();
      viewerApi?.flipViewerCard?.();
    } else if (event.key.toLowerCase() === 'r') {
      event.preventDefault();
      viewerApi?.resetViewerAngle?.();
    }
  });

  // Browser / Android swipe-back support
  window.addEventListener('popstate', () => {
    const requestedId = new URL(window.location.href).searchParams.get('card');
    if (requestedId && cards.some((c) => c.id === requestedId)) {
      if (!viewerOpen || activeCard?.id !== requestedId) {
        openCardInViewer(requestedId, { fromHistory: true });
      }
    } else if (viewerOpen) {
      closeViewerNow(true);
    }
  });

  // PWA install prompt
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    els.installButton.hidden = false;
  });

  els.installButton.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    els.installButton.hidden = true;
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    els.installButton.hidden = true;
    showToast('已添加到手机桌面');
  });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((error) => {
      console.warn('Service worker registration failed:', error);
    });
  });
}

async function loadCards() {
  const response = await fetch('./cards/manifest.json', { cache: 'no-store' });
  if (!response.ok) throw new Error(`Card manifest request failed: ${response.status}`);
  const payload = await response.json();
  const rawCards = Array.isArray(payload) ? payload : payload?.cards;
  if (!Array.isArray(rawCards) || rawCards.length === 0) throw new Error('Card manifest is empty');
  const version = Array.isArray(payload) ? '' : String(payload.version || '');
  return { version, cards: normalizeCards(rawCards, version) };
}

async function refreshCardsFromServer() {
  if (updateInFlight) return;
  updateInFlight = true;
  els.updateButton.classList.add('is-busy');
  els.updateButton.setAttribute('aria-busy', 'true');

  try {
    if (navigator.onLine === false) {
      showToast('当前离线，显示本地缓存卡册');
      return;
    }

    const loaded = await loadCards();
    if (loaded.version && manifestVersion && loaded.version === manifestVersion) {
      showToast(`卡册已是最新（${cards.length} 张）`);
      return;
    }

    const previousId = activeCard?.id;
    cards = loaded.cards;
    manifestVersion = loaded.version;
    if (activeFilter !== 'all' && !cards.some((c) => matchesFilter(c, activeFilter))) {
      activeFilter = 'all';
    }
    buildFilterChips();
    renderCardGrid();

    if (viewerOpen && previousId) {
      const updated = cards.find((c) => c.id === previousId) || cards[0];
      if (updated) await openCardInViewer(updated.id, { fromHistory: true });
    }

    showToast(`卡册已更新（${cards.length} 张）`);
    navigator.serviceWorker?.getRegistration?.()
      .then((reg) => reg?.update())
      .catch(() => {});
  } catch (error) {
    console.error('Card update failed:', error);
    showToast('更新失败，请检查网络后重试');
  } finally {
    updateInFlight = false;
    els.updateButton.classList.remove('is-busy');
    els.updateButton.setAttribute('aria-busy', 'false');
  }
}

async function init() {
  const prefs = readPreferences();
  if (prefs.viewMode === 'list' || prefs.viewMode === 'grid') viewMode = prefs.viewMode;
  if (['year-desc', 'year-asc', 'player', 'default'].includes(prefs.sortMode)) sortMode = prefs.sortMode;
  if (typeof prefs.lastViewedId === 'string') lastViewedId = prefs.lastViewedId;
  els.sortSelect.value = sortMode;

  bindEvents();
  registerServiceWorker();

  try {
    const loaded = await loadCards();
    cards = loaded.cards;
    manifestVersion = loaded.version;
    buildFilterChips();
    renderCardGrid();

    // Shared deep-link ?card=<id> opens that exact card directly on demand
    const requestedId = new URL(window.location.href).searchParams.get('card');
    if (requestedId && cards.some((c) => c.id === requestedId)) {
      await openCardInViewer(requestedId, { fromHistory: true });
    }
  } catch (error) {
    console.error('Initialization failed:', error);
    els.headerCount.textContent = '载入失败';
    els.resultCount.textContent = '无法读取卡册';
    els.emptyState.hidden = false;
    els.emptyTitle.textContent = '卡册载入失败';
    els.emptyDesc.textContent = '请检查网络连接后刷新页面重试。';
    els.emptyReset.hidden = true;
    showToast('卡册载入失败，请刷新重试');
  }
}

init();
