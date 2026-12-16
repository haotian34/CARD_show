const { app, BrowserWindow, ipcMain, screen, Menu, Tray, nativeImage, protocol, net } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const CARDS_DIR = path.join(PROJECT_ROOT, 'cards');
const DEFAULT_CARD_ID = 'giannis-contenders-optic-vips-red-ice';

const PET_SIZES_RAW = {
  small: { width: 124, height: 164 },
  medium: { width: 144, height: 192 },
  large: { width: 184, height: 248 },
};

const PET_SIZES_LANDSCAPE = {
  small: { width: 164, height: 124 },
  medium: { width: 192, height: 144 },
  large: { width: 248, height: 184 },
};

const PET_SIZES_SLAB = {
  small: { width: 112, height: 184 },
  medium: { width: 136, height: 224 },
  large: { width: 164, height: 268 },
};

const PET_SIZES_LANDSCAPE_SLAB = {
  small: { width: 176, height: 128 },
  medium: { width: 208, height: 148 },
  large: { width: 264, height: 188 },
};

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'card-asset',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      bypassCSP: false,
    },
  },
]);

let petWin = null;
let viewerWin = null;
let switcherWin = null;
let tray = null;
let viewerVisible = false;
let prefs = null;

function getPrefsPath() {
  return path.join(app.getPath('userData'), 'prefs.json');
}

function loadPrefs() {
  const fallback = {
    activeCardId: DEFAULT_CARD_ID,
    petSize: 'medium',
    alwaysOnTop: true,
    slabOverrides: {},
    petX: null,
    petY: null,
  };
  try {
    const raw = fs.readFileSync(getPrefsPath(), 'utf-8');
    const parsed = JSON.parse(raw);
    return {
      ...fallback,
      ...parsed,
      slabOverrides: parsed.slabOverrides && typeof parsed.slabOverrides === 'object' ? parsed.slabOverrides : {},
    };
  } catch {
    return fallback;
  }
}

function savePrefs() {
  try {
    fs.writeFileSync(getPrefsPath(), JSON.stringify(prefs, null, 2), 'utf-8');
  } catch {
    // Non-fatal
  }
}

function listCardIds() {
  if (!fs.existsSync(CARDS_DIR)) return [];
  return fs
    .readdirSync(CARDS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(CARDS_DIR, d.name, 'card.json')))
    .map((d) => d.name)
    .sort();
}

function isSlabEnabledForCard(rawCard) {
  if (!rawCard || !rawCard.slab) return false;
  if (rawCard.slab.toggleable === false) return true;
  if (Object.prototype.hasOwnProperty.call(prefs.slabOverrides, rawCard.id)) {
    return Boolean(prefs.slabOverrides[rawCard.id]);
  }
  return Boolean(rawCard.slab.enabledByDefault);
}

function loadCardConfig(cardId) {
  const available = listCardIds();
  const targetId = available.includes(cardId) ? cardId : available.includes(DEFAULT_CARD_ID) ? DEFAULT_CARD_ID : available[0];
  if (!targetId) return null;

  const cardDir = path.join(CARDS_DIR, targetId);
  const configPath = path.join(cardDir, 'card.json');
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8'));

  const assetUrl = (relFile) =>
    relFile ? `card-asset://local/cards/${encodeURIComponent(targetId)}/${encodeURIComponent(relFile)}` : null;

  const slabEnabled = isSlabEnabledForCard(raw);

  return {
    ...raw,
    hasSlab: Boolean(raw.slab),
    slabEnabled,
    urls: {
      front: assetUrl(raw.assets?.front),
      back: assetUrl(raw.assets?.back),
      foilMask: assetUrl(raw.assets?.foilMask),
      slabFront: assetUrl(raw.assets?.slabFront),
      labelFront: assetUrl(raw.assets?.labelFront),
      labelBack: assetUrl(raw.assets?.labelBack),
    },
  };
}

function loadAllCards() {
  return listCardIds()
    .map((id) => loadCardConfig(id))
    .filter(Boolean);
}

function getActiveCard() {
  const card = loadCardConfig(prefs.activeCardId);
  if (card && card.id !== prefs.activeCardId) {
    prefs.activeCardId = card.id;
    savePrefs();
  }
  return card;
}

function isLandscapeCard(card) {
  const s = card?.slab;
  if (card?.slabEnabled && s && s.width && s.height) {
    return Number(s.width) > Number(s.height);
  }
  const dims = card?.dimensions;
  return Boolean(dims && Number(dims.width) > Number(dims.height));
}

function getPetSizeDimensions(sizeKey = prefs.petSize, slabEnabled = null, landscape = null) {
  const active = getActiveCard();
  const useSlab = slabEnabled !== null ? Boolean(slabEnabled) : Boolean(active?.slabEnabled);
  const useLandscape = landscape !== null ? Boolean(landscape) : isLandscapeCard(active);
  const table = useSlab
    ? useLandscape
      ? PET_SIZES_LANDSCAPE_SLAB
      : PET_SIZES_SLAB
    : useLandscape
      ? PET_SIZES_LANDSCAPE
      : PET_SIZES_RAW;
  return table[sizeKey] || table.medium;
}

function getDefaultPetPosition(size) {
  const { workArea } = screen.getPrimaryDisplay();
  // Snap to multiples of 4 so 125%/150%/175% Windows DPI aligns to exact physical pixels
  return {
    x: Math.floor((workArea.x + workArea.width - size.width - 36) / 4) * 4,
    y: Math.floor((workArea.y + workArea.height - size.height - 36) / 4) * 4,
  };
}

function clampToDisplays(x, y, width, height) {
  const displays = screen.getAllDisplays();
  const centerX = x + width / 2;
  const centerY = y + height / 2;
  const target =
    displays.find((d) => {
      const b = d.workArea;
      return centerX >= b.x && centerX <= b.x + b.width && centerY >= b.y && centerY <= b.y + b.height;
    }) || screen.getPrimaryDisplay();

  const b = target.workArea;
  const margin = 12;
  const cx = Math.max(b.x - width * 0.3, Math.min(b.x + b.width - width * 0.7, x));
  const cy = Math.max(b.y - margin, Math.min(b.y + b.height - height + margin, y));
  return {
    x: Math.floor(cx / 4) * 4,
    y: Math.floor(cy / 4) * 4,
  };
}

function getActiveDisplay() {
  if (petWin && !petWin.isDestroyed()) {
    const pb = petWin.getBounds();
    return screen.getDisplayNearestPoint({
      x: Math.round(pb.x + pb.width / 2),
      y: Math.round(pb.y + pb.height / 2),
    });
  }
  return screen.getPrimaryDisplay();
}

function getViewerBounds() {
  const wa = getActiveDisplay().workArea;
  // Snap width, height, x, y to multiples of 4 so 125%/150%/175% Windows DPI maps 1:1 to exact physical pixels (zero canvas blur)
  const rawH = Math.min(760, Math.round(wa.height * 0.90));
  const height = Math.floor(rawH / 4) * 4;
  const rawW = Math.min(680, Math.round(height * 0.88));
  const width = Math.floor(rawW / 4) * 4;
  return {
    width,
    height,
    x: Math.floor((wa.x + (wa.width - width) / 2) / 4) * 4,
    y: Math.floor((wa.y + (wa.height - height) / 2) / 4) * 4,
  };
}

function getSwitcherBounds() {
  const wa = getActiveDisplay().workArea;
  const count = listCardIds().length;
  const width = Math.min(784, Math.round(wa.width * 0.86));
  const targetH = count > 4 ? 660 : 416;
  const height = Math.min(targetH, Math.round(wa.height * 0.84));
  return {
    width: Math.floor(width / 4) * 4,
    height: Math.floor(height / 4) * 4,
    x: Math.floor((wa.x + (wa.width - width) / 2) / 4) * 4,
    y: Math.floor((wa.y + (wa.height - height) / 2) / 4) * 4,
  };
}

function createPetWindow() {
  const size = getPetSizeDimensions();
  const defaultPos = getDefaultPetPosition(size);
  const pos =
    typeof prefs.petX === 'number' && typeof prefs.petY === 'number'
      ? clampToDisplays(prefs.petX, prefs.petY, size.width, size.height)
      : defaultPos;

  petWin = new BrowserWindow({
    x: pos.x,
    y: pos.y,
    width: size.width,
    height: size.height,
    minWidth: size.width,
    maxWidth: size.width,
    minHeight: size.height,
    maxHeight: size.height,
    transparent: true,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    hasShadow: false,
    skipTaskbar: true,
    alwaysOnTop: prefs.alwaysOnTop,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  if (prefs.alwaysOnTop) {
    petWin.setAlwaysOnTop(true, 'floating');
  }

  petWin.loadFile(path.join(PROJECT_ROOT, 'src/renderer/pet/index.html'));

  petWin.on('closed', () => {
    petWin = null;
  });
}

function createViewerWindow() {
  const bounds = getViewerBounds();

  viewerWin = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    show: false,
    transparent: true,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    hasShadow: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  viewerWin.setAlwaysOnTop(true, 'screen-saver');
  viewerWin.loadFile(path.join(PROJECT_ROOT, 'src/renderer/viewer/index.html'));

  viewerWin.on('closed', () => {
    viewerWin = null;
    viewerVisible = false;
  });
}

function openSwitcher() {
  const bounds = getSwitcherBounds();
  if (switcherWin && !switcherWin.isDestroyed()) {
    switcherWin.setBounds(bounds, false);
    switcherWin.setAlwaysOnTop(true, 'screen-saver');
    switcherWin.webContents.send('switcher:refresh');
    switcherWin.show();
    switcherWin.focus();
    return;
  }

  switcherWin = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    show: false,
    transparent: true,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    hasShadow: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  switcherWin.setAlwaysOnTop(true, 'screen-saver');
  switcherWin.loadFile(path.join(PROJECT_ROOT, 'src/renderer/switcher/index.html'));
  switcherWin.once('ready-to-show', () => {
    if (switcherWin && !switcherWin.isDestroyed()) {
      switcherWin.show();
      switcherWin.focus();
    }
  });
  switcherWin.on('blur', () => {
    if (switcherWin && !switcherWin.isDestroyed() && switcherWin.isVisible()) {
      switcherWin.hide();
    }
  });
  switcherWin.on('closed', () => {
    switcherWin = null;
  });
}

function closeSwitcher() {
  if (switcherWin && !switcherWin.isDestroyed()) {
    switcherWin.hide();
  }
}

function openViewer() {
  if (!viewerWin || viewerWin.isDestroyed()) {
    createViewerWindow();
  }
  const bounds = getViewerBounds();
  viewerWin.setBounds(bounds, false);
  viewerWin.setAlwaysOnTop(true, 'screen-saver');
  viewerWin.show();
  viewerWin.focus();
  viewerVisible = true;
  viewerWin.webContents.send('viewer:visibility', { visible: true });
  if (petWin && !petWin.isDestroyed()) {
    petWin.webContents.send('pet:viewer-state', { visible: true });
  }
}

function closeViewer() {
  if (!viewerWin || viewerWin.isDestroyed()) {
    viewerVisible = false;
    return;
  }
  viewerVisible = false;
  viewerWin.webContents.send('viewer:visibility', { visible: false });
  if (petWin && !petWin.isDestroyed()) {
    petWin.webContents.send('pet:viewer-state', { visible: false });
  }
  setTimeout(() => {
    if (!viewerVisible && viewerWin && !viewerWin.isDestroyed()) {
      viewerWin.hide();
    }
  }, 210);
}

function toggleViewer() {
  if (viewerVisible) {
    closeViewer();
  } else {
    openViewer();
  }
}

function resizePetWindow(sizeKey = prefs.petSize, slabEnabled = null, landscape = null) {
  if (!petWin || petWin.isDestroyed()) return;
  const oldBounds = petWin.getBounds();
  const next = getPetSizeDimensions(sizeKey, slabEnabled, landscape);
  const centerX = oldBounds.x + oldBounds.width / 2;
  const centerY = oldBounds.y + oldBounds.height / 2;
  const clamped = clampToDisplays(
    Math.round(centerX - next.width / 2),
    Math.round(centerY - next.height / 2),
    next.width,
    next.height
  );

  prefs.petSize = sizeKey;
  prefs.petX = clamped.x;
  prefs.petY = clamped.y;
  savePrefs();

  petWin.setMinimumSize(1, 1);
  petWin.setMaximumSize(10000, 10000);
  petWin.setBounds({ x: clamped.x, y: clamped.y, width: next.width, height: next.height });
  petWin.setMinimumSize(next.width, next.height);
  petWin.setMaximumSize(next.width, next.height);
}

function updateTrayForCard(card) {
  if (!tray || !card) return;
  const cardDir = path.join(CARDS_DIR, card.id);
  const iconFile = card.slabEnabled && card.assets?.slabFront ? card.assets.slabFront : card.assets?.front;
  if (iconFile) {
    const p = path.join(cardDir, iconFile);
    if (fs.existsSync(p)) {
      let img = nativeImage.createFromPath(p);
      if (!img.isEmpty()) {
        img = img.resize({ width: 32, height: 32, quality: 'best' });
        tray.setImage(img);
      }
    }
  }
  tray.setToolTip(`球星卡show · ${card.title || card.name}`);
}

function broadcastActiveCard() {
  const updated = getActiveCard();
  if (!updated) return;
  resizePetWindow(prefs.petSize, updated.slabEnabled, isLandscapeCard(updated));
  updateTrayForCard(updated);

  if (petWin && !petWin.isDestroyed()) {
    petWin.webContents.send('card:updated', updated);
  }
  if (viewerWin && !viewerWin.isDestroyed()) {
    viewerWin.webContents.send('card:updated', updated);
  }
  if (switcherWin && !switcherWin.isDestroyed()) {
    switcherWin.webContents.send('switcher:refresh');
  }
}

function selectActiveCard(cardId) {
  const available = listCardIds();
  if (!available.includes(cardId)) return;
  prefs.activeCardId = cardId;
  savePrefs();
  broadcastActiveCard();
  closeSwitcher();
}

function setSlabEnabled(enabled) {
  const card = getActiveCard();
  if (!card || !card.hasSlab || card.slab?.toggleable === false) return;
  prefs.slabOverrides[card.id] = Boolean(enabled);
  savePrefs();
  broadcastActiveCard();
}

function buildContextMenu() {
  const card = getActiveCard();
  const template = [
    {
      label: viewerVisible ? '收起 3D 展示' : '打开 3D 展示',
      click: () => toggleViewer(),
    },
    {
      label: '切换球星卡...',
      click: () => openSwitcher(),
    },
    { type: 'separator' },
  ];

  if (card?.hasSlab && card.slab?.toggleable !== false) {
    template.push({
      label: 'PSA 评级壳（带壳）',
      type: 'checkbox',
      checked: Boolean(card.slabEnabled),
      click: (item) => setSlabEnabled(item.checked),
    });
  }

  template.push(
    {
      label: '始终置顶',
      type: 'checkbox',
      checked: prefs.alwaysOnTop,
      click: (item) => {
        prefs.alwaysOnTop = item.checked;
        savePrefs();
        if (petWin && !petWin.isDestroyed()) {
          petWin.setAlwaysOnTop(prefs.alwaysOnTop, prefs.alwaysOnTop ? 'floating' : 'normal');
        }
      },
    },
    {
      label: '桌宠大小',
      submenu: [
        {
          label: '小号',
          type: 'radio',
          checked: prefs.petSize === 'small',
          click: () => resizePetWindow('small'),
        },
        {
          label: '中号（推荐）',
          type: 'radio',
          checked: prefs.petSize === 'medium',
          click: () => resizePetWindow('medium'),
        },
        {
          label: '大号',
          type: 'radio',
          checked: prefs.petSize === 'large',
          click: () => resizePetWindow('large'),
        },
      ],
    },
    {
      label: '重置到右下角',
      click: () => {
        if (!petWin || petWin.isDestroyed()) return;
        const size = getPetSizeDimensions();
        const pos = getDefaultPetPosition(size);
        prefs.petX = pos.x;
        prefs.petY = pos.y;
        savePrefs();
        petWin.setBounds({ x: pos.x, y: pos.y, width: size.width, height: size.height });
      },
    },
    { type: 'separator' },
    {
      label: '退出球星卡show',
      click: () => app.quit(),
    }
  );

  return Menu.buildFromTemplate(template);
}

function createTray() {
  const card = getActiveCard();
  const cardDir = path.join(CARDS_DIR, card ? card.id : DEFAULT_CARD_ID);
  const iconFile = card?.slabEnabled && card?.assets?.slabFront ? card.assets.slabFront : card?.assets?.front || 'front.png';
  let icon = nativeImage.createFromPath(path.join(cardDir, iconFile));
  if (!icon.isEmpty()) {
    icon = icon.resize({ width: 32, height: 32, quality: 'best' });
  }
  tray = new Tray(icon);
  tray.setToolTip(`球星卡show · ${card?.title || 'Sports Card Pet'}`);
  tray.on('click', () => toggleViewer());
  tray.on('right-click', () => {
    tray.popUpContextMenu(buildContextMenu());
  });
}

function registerProtocol() {
  protocol.handle('card-asset', (request) => {
    const u = new URL(request.url);
    const relPath = decodeURIComponent(u.pathname).replace(/^\/+/, '');
    const resolved = path.resolve(PROJECT_ROOT, relPath);
    if (!resolved.startsWith(PROJECT_ROOT)) {
      return new Response('Forbidden', { status: 403 });
    }
    return net.fetch(pathToFileURL(resolved).toString());
  });
}

function registerIpc() {
  ipcMain.handle('card:get-active', () => getActiveCard());
  ipcMain.handle('card:list', () => ({
    cards: loadAllCards(),
    activeCardId: getActiveCard()?.id || null,
  }));

  ipcMain.on('card:select', (_event, cardId) => selectActiveCard(cardId));
  ipcMain.on('pet:toggle-viewer', () => toggleViewer());
  ipcMain.on('viewer:close', () => closeViewer());
  ipcMain.on('switcher:open', () => openSwitcher());
  ipcMain.on('switcher:close', () => closeSwitcher());

  ipcMain.on('pet:context-menu', () => {
    if (petWin && !petWin.isDestroyed()) {
      buildContextMenu().popup({ window: petWin });
    }
  });

  ipcMain.on('pet:drag-move', (_event, { x, y }) => {
    if (!petWin || petWin.isDestroyed()) return;
    const size = getPetSizeDimensions();
    petWin.setBounds({
      x: Math.round(x),
      y: Math.round(y),
      width: size.width,
      height: size.height,
    });
  });

  ipcMain.on('pet:drag-end', () => {
    if (!petWin || petWin.isDestroyed()) return;
    const size = getPetSizeDimensions();
    const b = petWin.getBounds();
    const clamped = clampToDisplays(b.x, b.y, size.width, size.height);
    petWin.setBounds({
      x: clamped.x,
      y: clamped.y,
      width: size.width,
      height: size.height,
    });
    prefs.petX = clamped.x;
    prefs.petY = clamped.y;
    savePrefs();
  });

  ipcMain.handle('pet:get-position', () => {
    if (!petWin || petWin.isDestroyed()) return { x: 0, y: 0 };
    const [x, y] = petWin.getPosition();
    return { x, y };
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (petWin && !petWin.isDestroyed()) {
      petWin.show();
      openViewer();
    }
  });

  app.whenReady().then(() => {
    prefs = loadPrefs();
    registerProtocol();
    registerIpc();
    createPetWindow();
    createViewerWindow();
    createTray();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
