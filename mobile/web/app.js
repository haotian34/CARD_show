import {
  initViewer,
  setViewerCard,
  openCardViewer,
  closeCardViewer,
} from './viewer3d.js';

const DEFAULT_CARD_ID = 'giannis-contenders-optic-vips-red-ice';
const STORAGE_KEY = 'card-show-mobile-preferences-v1';

const els = {
  heroCard: document.getElementById('hero-card'),
  heroImage: document.getElementById('hero-image'),
  heroQuickOpen: document.getElementById('hero-quick-open'),
  cardStage: document.getElementById('card-stage'),
  cardName: document.getElementById('card-name'),
  cardSeries: document.getElementById('card-series'),
  cardBadge: document.getElementById('card-badge'),
  cardYear: document.getElementById('card-year'),
  cardTeam: document.getElementById('card-team'),
  cardFormat: document.getElementById('card-format'),
  cardIndex: document.getElementById('card-index'),
  openViewer: document.getElementById('open-viewer'),
  openLibraryHero: document.getElementById('open-library-hero'),
  openLibraryRail: document.getElementById('open-library-rail'),
  miniRail: document.getElementById('mini-rail'),
  railCount: document.getElementById('rail-count'),
  shareButton: document.getElementById('share-button'),
  updateButton: document.getElementById('update-button'),
  installButton: document.getElementById('install-button'),
  sheetBackdrop: document.getElementById('sheet-backdrop'),
  librarySheet: document.getElementById('library-sheet'),
  closeLibrary: document.getElementById('close-library'),
  sheetCount: document.getElementById('sheet-count'),
  libraryFilters: document.getElementById('library-filters'),
  libraryGrid: document.getElementById('library-grid'),
  viewerRoot: document.getElementById('viewer-root'),
  viewerLoading: document.getElementById('viewer-loading'),
  viewerShare: document.getElementById('viewer-share'),
  toast: document.getElementById('toast'),
};

let cards = [];
let activeCard = null;
let activeFilter = 'all';
let deferredInstallPrompt = null;
let toastTimer = null;
let viewerActive = false;
let sheetSource = 'page';
let viewerReady = false;
let manifestVersion = '';
let updateInFlight = false;

function readPreferences() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writePreferences(patch) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readPreferences(), ...patch }));
  } catch {
    // Private browsing can make storage unavailable; the app still works for the session.
  }
}

function displaySeries(card) {
  return card.displaySeries || [card.year, card.set, card.insert, card.serial].filter(Boolean).join(' ');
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

function usesSlab(card) {
  return Boolean(card?.slab && card.slabEnabled && card.urls?.slabFront);
}

function displayImage(card, preferThumb = true) {
  if (preferThumb && card?.thumbnail) return card.thumbnail;
  return usesSlab(card) ? card.urls.slabFront : card.urls?.front;
}

function isLandscape(card) {
  const source = usesSlab(card) ? card.slab : card.dimensions;
  return Number(source?.width) > Number(source?.height);
}

function formatType(card) {
  if (usesSlab(card)) {
    if (card.slab?.type === 'panini_onetouch') return 'One-Touch 卡砖';
    return 'PSA 评级壳';
  }
  if (card.autograph) return '签字卡';
  if (card.rookie) return '新秀卡';
  return card.parallel && card.parallel !== 'base' ? `${card.parallel} 平行` : '裸卡展示';
}

function currentCardNumber() {
  const index = cards.findIndex((card) => card.id === activeCard?.id);
  return `${String(Math.max(0, index) + 1).padStart(2, '0')} / ${String(cards.length).padStart(2, '0')}`;
}

function updateMeta() {
  if (!activeCard) return;

  const slab = usesSlab(activeCard);
  const isOneTouch = slab && activeCard.slab?.type === 'panini_onetouch';
  els.heroCard.classList.toggle('slab', slab);
  els.heroCard.classList.toggle('onetouch', isOneTouch);
  els.heroCard.classList.toggle('landscape', isLandscape(activeCard));
  els.heroCard.setAttribute('aria-label', `打开 ${activeCard.title || activeCard.name} 的 3D 展示`);

  els.cardName.textContent = activeCard.name || '未命名球星卡';
  els.cardSeries.textContent = displaySeries(activeCard);
  els.cardBadge.textContent = activeCard.badge || '精选球星卡';
  els.cardYear.textContent = activeCard.year || '';
  els.cardTeam.textContent = activeCard.team || '未知球队';
  els.cardFormat.textContent = formatType(activeCard);
  els.cardIndex.textContent = currentCardNumber();
  document.title = `${activeCard.name || '球星卡'} · 球星卡show`;

  els.heroCard.classList.remove('has-image', 'is-loading');
  const imageUrl = displayImage(activeCard);
  const showLoaded = () => els.heroCard.classList.add('has-image');
  if (imageUrl) {
    const preload = new Image();
    preload.onload = () => {
      if (activeCard?.id && displayImage(activeCard) === imageUrl) {
        els.heroImage.src = imageUrl;
        els.heroImage.alt = activeCard.title || activeCard.name || '球星卡';
        showLoaded();
      }
    };
    preload.onerror = () => {
      els.heroImage.alt = activeCard?.name || '球星卡';
      showLoaded();
    };
    preload.src = imageUrl;
  }
}

function updateActiveMarkers() {
  document.querySelectorAll('[data-card-id]').forEach((node) => {
    node.classList.toggle('active', node.dataset.cardId === activeCard?.id);
    if (node.classList.contains('library-card')) {
      const pill = node.querySelector('.library-active');
      if (pill) pill.hidden = node.dataset.cardId !== activeCard?.id;
    }
  });
}

function buildMiniRail() {
  els.miniRail.replaceChildren();
  els.railCount.textContent = `${cards.length} 张`;

  for (const card of cards) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `mini-card${isLandscape(card) ? ' landscape' : ''}`;
    button.dataset.cardId = card.id;
    button.setAttribute('role', 'listitem');
    button.setAttribute('aria-label', `切换至 ${card.name}`);

    const image = document.createElement('img');
    image.src = card.thumbnail || displayImage(card);
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.draggable = false;

    const label = document.createElement('span');
    label.textContent = card.name;

    button.append(image, label);
    button.addEventListener('click', () => activateCard(card.id));
    els.miniRail.appendChild(button);
  }

  updateActiveMarkers();
}

function playerFilterFor(card) {
  const name = `${card.name || ''} ${card.title || ''}`.toLowerCase();
  if (name.includes('giannis')) return 'giannis';
  if (name.includes('scottie')) return 'scottie';
  if (name.includes('middleton')) return 'middleton';
  return 'other';
}

function buildFilters() {
  const groups = [
    ['all', '全部'],
    ['giannis', 'Giannis'],
    ['scottie', 'Scottie'],
    ['middleton', 'Middleton'],
    ['other', '其他'],
  ];

  els.libraryFilters.replaceChildren();
  for (const [key, label] of groups) {
    const count = key === 'all' ? cards.length : cards.filter((card) => playerFilterFor(card) === key).length;
    if (key !== 'all' && count === 0) continue;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = `filter-chip${activeFilter === key ? ' active' : ''}`;
    button.textContent = `${label} ${count}`;
    button.addEventListener('click', () => {
      activeFilter = key;
      buildFilters();
      buildLibraryGrid();
    });
    els.libraryFilters.appendChild(button);
  }
}

function buildLibraryGrid() {
  const visibleCards = activeFilter === 'all'
    ? cards
    : cards.filter((card) => playerFilterFor(card) === activeFilter);

  els.libraryGrid.replaceChildren();
  for (const card of visibleCards) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = [
      'library-card',
      usesSlab(card) ? 'slab' : '',
      isLandscape(card) ? 'landscape' : '',
      card.id === activeCard?.id ? 'active' : '',
    ].filter(Boolean).join(' ');
    button.dataset.cardId = card.id;

    const thumb = document.createElement('span');
    thumb.className = 'library-thumb';
    const image = document.createElement('img');
    image.src = card.thumbnail || displayImage(card);
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.draggable = false;
    thumb.appendChild(image);

    const name = document.createElement('span');
    name.className = 'library-name';
    name.textContent = card.name;

    const series = document.createElement('span');
    series.className = 'library-series';
    series.textContent = displaySeries(card);

    const activePill = document.createElement('span');
    activePill.className = 'library-active';
    activePill.textContent = '展示中';
    activePill.hidden = card.id !== activeCard?.id;

    button.append(thumb, name, series, activePill);
    button.addEventListener('click', async () => {
      await activateCard(card.id, { syncViewer: viewerActive });
      closeLibrary();
    });
    els.libraryGrid.appendChild(button);
  }

  els.sheetCount.textContent = `${visibleCards.length} 张`;
}

async function syncViewerIfNeeded() {
  if (!viewerActive || !activeCard) return;
  els.viewerLoading.classList.remove('ready');
  try {
    await setViewerCard(activeCard);
    els.viewerLoading.classList.add('ready');
  } catch (error) {
    console.error('Unable to update 3D viewer:', error);
    showToast('这张卡暂时无法载入 3D 展示');
  }
}

async function activateCard(cardId, options = {}) {
  const next = cards.find((card) => card.id === cardId);
  if (!next) return;

  activeCard = next;
  writePreferences({ activeCardId: next.id });

  const url = new URL(window.location.href);
  url.searchParams.set('card', next.id);
  history.replaceState(null, '', url);

  updateMeta();
  updateActiveMarkers();

  if (options.syncViewer) {
    await syncViewerIfNeeded();
  }
}

function openLibrary(source = 'page') {
  sheetSource = source;
  buildFilters();
  buildLibraryGrid();
  els.sheetBackdrop.hidden = false;
  document.body.classList.add('sheet-open');
  requestAnimationFrame(() => {
    els.sheetBackdrop.classList.add('visible');
    els.librarySheet.classList.add('open');
    els.librarySheet.setAttribute('aria-hidden', 'false');
    els.closeLibrary.focus({ preventScroll: true });
  });
}

function closeLibrary() {
  els.sheetBackdrop.classList.remove('visible');
  els.librarySheet.classList.remove('open');
  els.librarySheet.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('sheet-open');
  window.setTimeout(() => {
    if (!els.librarySheet.classList.contains('open')) {
      els.sheetBackdrop.hidden = true;
    }
  }, 300);

  if (sheetSource === 'viewer') {
    document.getElementById('switch-btn')?.focus({ preventScroll: true });
  } else {
    els.openLibraryHero.focus({ preventScroll: true });
  }
}

async function openViewerForCurrentCard() {
  if (!activeCard || !viewerReady) return;
  viewerActive = true;
  els.viewerRoot.setAttribute('aria-hidden', 'false');
  els.viewerLoading.classList.remove('ready');
  els.openViewer.disabled = true;
  try {
    await openCardViewer(activeCard);
    els.viewerLoading.classList.add('ready');
  } catch (error) {
    console.error('Unable to open 3D viewer:', error);
    viewerActive = false;
    closeCardViewer();
    els.viewerRoot.setAttribute('aria-hidden', 'true');
    showToast('3D 展示载入失败，请检查图片资源');
  } finally {
    els.openViewer.disabled = false;
  }
}

function handleViewerClosed() {
  viewerActive = false;
  els.viewerRoot.setAttribute('aria-hidden', 'true');
  els.viewerLoading.classList.remove('ready');
}

function showToast(message) {
  window.clearTimeout(toastTimer);
  els.toast.textContent = message;
  els.toast.classList.add('visible');
  toastTimer = window.setTimeout(() => els.toast.classList.remove('visible'), 2400);
}

async function shareCurrentCard() {
  if (!activeCard) return;
  const url = new URL(window.location.href);
  url.searchParams.set('card', activeCard.id);
  const shareData = {
    title: `${activeCard.name} · 球星卡show`,
    text: `看看这张 ${activeCard.name} 球星卡`,
    url: url.toString(),
  };

  try {
    if (navigator.share) {
      await navigator.share(shareData);
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url.toString());
      showToast('卡片链接已复制');
    } else {
      window.prompt('复制卡片链接', url.toString());
    }
  } catch (error) {
    if (error?.name !== 'AbortError') {
      console.warn('Share failed:', error);
      showToast('暂时无法调用分享');
    }
  }
}

function bindHeroTilt() {
  const reset = () => {
    els.heroCard.style.setProperty('--rx', '5deg');
    els.heroCard.style.setProperty('--ry', '-7deg');
    els.heroCard.style.setProperty('--px', '0');
    els.heroCard.style.setProperty('--py', '0');
  };

  els.cardStage.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'touch') return;
    const rect = els.cardStage.getBoundingClientRect();
    const nx = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width) * 2 - 1));
    const ny = Math.max(-1, Math.min(1, ((event.clientY - rect.top) / rect.height) * 2 - 1));
    els.heroCard.style.setProperty('--rx', `${(5 - ny * 7).toFixed(2)}deg`);
    els.heroCard.style.setProperty('--ry', `${(-7 + nx * 9).toFixed(2)}deg`);
    els.heroCard.style.setProperty('--px', nx.toFixed(3));
    els.heroCard.style.setProperty('--py', ny.toFixed(3));
  });

  els.cardStage.addEventListener('pointerleave', reset);
}

function bindEvents() {
  els.openViewer.addEventListener('click', openViewerForCurrentCard);
  els.heroCard.addEventListener('click', openViewerForCurrentCard);
  els.heroQuickOpen.addEventListener('click', openViewerForCurrentCard);
  els.openLibraryHero.addEventListener('click', () => openLibrary('page'));
  els.openLibraryRail.addEventListener('click', () => openLibrary('page'));
  els.closeLibrary.addEventListener('click', closeLibrary);
  els.sheetBackdrop.addEventListener('click', closeLibrary);
  els.shareButton.addEventListener('click', shareCurrentCard);
  els.viewerShare.addEventListener('click', shareCurrentCard);
  els.updateButton?.addEventListener('click', refreshCardsFromServer);

  document.getElementById('switch-btn').addEventListener('click', () => openLibrary('viewer'));

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (els.librarySheet.classList.contains('open')) closeLibrary();
  });

  window.addEventListener('popstate', () => {
    const id = new URL(window.location.href).searchParams.get('card');
    if (id && cards.some((card) => card.id === id) && id !== activeCard?.id) {
      activateCard(id, { syncViewer: viewerActive });
    }
  });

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
  if (!('serviceWorker' in navigator)) return;
  if (!window.isSecureContext) return;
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
  return { version, generatedAt: (!Array.isArray(payload) && payload.generatedAt) || null, cards: normalizeCards(rawCards, version) };
}

function initialCardId() {
  const requestedId = new URL(window.location.href).searchParams.get('card');
  const prefs = readPreferences();
  if (cards.some((card) => card.id === requestedId)) return requestedId;
  if (cards.some((card) => card.id === prefs.activeCardId)) return prefs.activeCardId;
  if (cards.some((card) => card.id === DEFAULT_CARD_ID)) return DEFAULT_CARD_ID;
  return cards[0].id;
}

function renderAllCards() {
  buildMiniRail();
  buildFilters();
  buildLibraryGrid();
  updateMeta();
  updateActiveMarkers();
}

async function refreshCardsFromServer() {
  if (updateInFlight) return;
  updateInFlight = true;
  els.updateButton?.classList.add('is-busy');
  els.updateButton?.setAttribute('aria-busy', 'true');

  try {
    if (navigator.onLine === false) {
      showToast('当前处于离线状态，显示本地缓存版本');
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
    if (activeFilter !== 'all' && !cards.some((card) => playerFilterFor(card) === activeFilter)) {
      activeFilter = 'all';
    }
    activeCard = cards.find((card) => card.id === previousId)
      || cards.find((card) => card.id === DEFAULT_CARD_ID)
      || cards[0];
    renderAllCards();
    writePreferences({ activeCardId: activeCard.id });

    if (viewerActive) {
      els.viewerLoading.classList.remove('ready');
      try {
        await setViewerCard(activeCard);
        els.viewerLoading.classList.add('ready');
      } catch (error) {
        console.error('Unable to refresh 3D viewer after card update:', error);
        showToast('新卡面载入失败，请稍后重试');
      }
    }

    showToast(`卡册已更新（${cards.length} 张）`);
    navigator.serviceWorker?.getRegistration?.()
      .then((registration) => registration?.update())
      .catch(() => {});
  } catch (error) {
    console.error('Card update check failed:', error);
    showToast('更新失败，请检查网络后重试');
  } finally {
    updateInFlight = false;
    els.updateButton?.classList.remove('is-busy');
    els.updateButton?.setAttribute('aria-busy', 'false');
  }
}

async function init() {
  bindEvents();
  bindHeroTilt();
  registerServiceWorker();

  try {
    const [loadedCards] = await Promise.all([
      loadCards(),
      initViewer({
        onClose: handleViewerClosed,
        onSwitch: () => openLibrary('viewer'),
      }),
    ]);

    cards = loadedCards.cards;
    manifestVersion = loadedCards.version;
    viewerReady = true;

    activeCard = cards.find((card) => card.id === initialCardId()) || cards[0];
    renderAllCards();

    els.openViewer.disabled = false;
  } catch (error) {
    console.error('Initialization failed:', error);
    els.cardName.textContent = '卡册载入失败';
    els.cardSeries.textContent = '请确认使用的是本地服务器地址，并重新载入页面。';
    els.cardBadge.textContent = '连接中断';
    showToast('卡册载入失败，请刷新重试');
  }
}

init();
