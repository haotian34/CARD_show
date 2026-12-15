const { app, BrowserWindow, ipcMain, screen, Menu, Tray, nativeImage, protocol, net } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const CARDS_DIR = path.join(PROJECT_ROOT, 'cards');
const DEFAULT_CARD_ID = 'scottie-barnes-prizm-silver';

const PET_SIZES_RAW = {
  small: { width: 124, height: 164 },
  medium: { width: 152, height: 200 },
  large: { width: 184, height: 240 },
};

const PET_SIZES_SLAB = {
  small: { width: 112, height: 184 },
  medium: { width: 136, height: 224 },
  large: { width: 164, height: 268 },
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
    slabEnabled: true,
    petX: null,
    petY: null,
  };
  try {
    const raw = fs.readFileSync(getPrefsPath(), 'utf-8');
    return { ...fallback, ...JSON.parse(raw) };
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

function getPetSizeDimensions(sizeKey = prefs.petSize, slabEnabled = prefs.slabEnabled) {
  const table = slabEnabled ? PET_SIZES_SLAB : PET_SIZES_RAW;
  return table[sizeKey] || table.medium;
}

function loadCardConfig(cardId = DEFAULT_CARD_ID) {
  const cardDir = path.join(CARDS_DIR, cardId);
  const configPath = path.join(cardDir, 'card.json');
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8'));

  const assetUrl = (relFile) =>
    relFile ? `card-asset://local/cards/${encodeURIComponent(cardId)}/${encodeURIComponent(relFile)}` : null;

  return {
    ...raw,
    slabEnabled: Boolean(prefs.slabEnabled && raw.slab),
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

function getDefaultPetPosition(size) {
  const { workArea } = screen.getPrimaryDisplay();
  return {
    x: Math.round(workArea.x + workArea.width - size.width - 36),
    y: Math.round(workArea.y + workArea.height - size.height - 36),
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
  return {
    x: Math.round(Math.max(b.x - width * 0.3, Math.min(b.x + b.width - width * 0.7, x))),
    y: Math.round(Math.max(b.y - margin, Math.min(b.y + b.height - height + margin, y))),
  };
}

function getViewerBounds() {
  let display = screen.getPrimaryDisplay();
  if (petWin && !petWin.isDestroyed()) {
    const pb = petWin.getBounds();
    display = screen.getDisplayNearestPoint({
      x: Math.round(pb.x + pb.width / 2),
      y: Math.round(pb.y + pb.height / 2),
    });
  }
  const wa = display.workArea;
  const height = Math.min(780, Math.round(wa.height * 0.88));
  const width = Math.min(680, Math.round(height * 0.88));
  return {
    width,
    height,
    x: Math.round(wa.x + (wa.width - width) / 2),
    y: Math.round(wa.y + (wa.height - height) / 2),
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

function resizePetWindow(sizeKey = prefs.petSize, slabEnabled = prefs.slabEnabled) {
  if (!petWin || petWin.isDestroyed()) return;
  const oldBounds = petWin.getBounds();
  const next = getPetSizeDimensions(sizeKey, slabEnabled);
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

function setSlabEnabled(enabled) {
  prefs.slabEnabled = Boolean(enabled);
  savePrefs();
  resizePetWindow(prefs.petSize, prefs.slabEnabled);

  const updated = loadCardConfig(prefs.activeCardId);
  if (petWin && !petWin.isDestroyed()) {
    petWin.webContents.send('card:updated', updated);
  }
  if (viewerWin && !viewerWin.isDestroyed()) {
    viewerWin.webContents.send('card:updated', updated);
  }
}

function buildContextMenu() {
  return Menu.buildFromTemplate([
    {
      label: viewerVisible ? '收起 3D 展示' : '打开 3D 展示',
      click: () => toggleViewer(),
    },
    { type: 'separator' },
    {
      label: 'PSA 评级壳（带壳）',
      type: 'checkbox',
      checked: prefs.slabEnabled,
      click: (item) => setSlabEnabled(item.checked),
    },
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
          click: () => resizePetWindow('small', prefs.slabEnabled),
        },
        {
          label: '中号（推荐）',
          type: 'radio',
          checked: prefs.petSize === 'medium',
          click: () => resizePetWindow('medium', prefs.slabEnabled),
        },
        {
          label: '大号',
          type: 'radio',
          checked: prefs.petSize === 'large',
          click: () => resizePetWindow('large', prefs.slabEnabled),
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
    },
  ]);
}

function createTray() {
  const slabPath = path.join(CARDS_DIR, prefs.activeCardId, 'slab_front.png');
  const fallbackPath = path.join(CARDS_DIR, prefs.activeCardId, 'front.png');
  let icon = nativeImage.createFromPath(fs.existsSync(slabPath) ? slabPath : fallbackPath);
  if (!icon.isEmpty()) {
    icon = icon.resize({ width: 32, height: 32, quality: 'best' });
  }
  tray = new Tray(icon);
  tray.setToolTip('球星卡show · Scottie Barnes Prizm Silver PSA 9');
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
  ipcMain.handle('card:get-active', () => loadCardConfig(prefs.activeCardId));

  ipcMain.on('pet:toggle-viewer', () => toggleViewer());
  ipcMain.on('viewer:close', () => closeViewer());

  ipcMain.on('pet:context-menu', () => {
    if (petWin && !petWin.isDestroyed()) {
      buildContextMenu().popup({ window: petWin });
    }
  });

  ipcMain.on('pet:drag-move', (_event, { x, y }) => {
    if (!petWin || petWin.isDestroyed()) return;
    const size = getPetSizeDimensions();
    // Use setBounds with explicit fixed width/height to avoid Electron's Windows fractional-DPI setPosition() growth bug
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
