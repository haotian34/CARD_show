const petEl = document.getElementById('card-pet');
const frontCanvas = document.getElementById('card-front');
const frontCtx = frontCanvas.getContext('2d', { alpha: true });

let isPointerDown = false;
let hasDragged = false;
let startScreenX = 0;
let startScreenY = 0;
let startWinX = 0;
let startWinY = 0;

let loadedImg = null;
let loadedSrc = null;
let loadSeq = 0;

function sharpenCanvasInPlace(ctx, w, h, strength = 0.085) {
  if (w < 4 || h < 4) return;
  const imgData = ctx.getImageData(0, 0, w, h);
  const src = imgData.data;
  const dst = new Uint8ClampedArray(src);
  const centerW = 1 + 4 * strength;

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = (row + x) * 4;
      const a = src[idx + 3];
      if (a < 16) continue;
      const up = idx - w * 4;
      const dn = idx + w * 4;
      const lt = idx - 4;
      const rt = idx + 4;
      for (let c = 0; c < 3; c++) {
        const val =
          src[idx + c] * centerW -
          (src[up + c] + src[dn + c] + src[lt + c] + src[rt + c]) * strength;
        dst[idx + c] = val < 0 ? 0 : val > 255 ? 255 : val;
      }
    }
  }
  imgData.data.set(dst);
  ctx.putImageData(imgData, 0, 0);
}

function renderCrispPetImage() {
  if (!loadedImg || !loadedImg.naturalWidth || !loadedImg.naturalHeight) return;

  const rect = petEl.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return;

  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const targetW = Math.max(1, Math.round(rect.width * dpr));
  const targetH = Math.max(1, Math.round(rect.height * dpr));

  if (frontCanvas.width !== targetW || frontCanvas.height !== targetH) {
    frontCanvas.width = targetW;
    frontCanvas.height = targetH;
  }

  // Compute cover crop in source image coordinates to match exact aspect ratio without distortion
  const srcW = loadedImg.naturalWidth;
  const srcH = loadedImg.naturalHeight;
  const srcAspect = srcW / srcH;
  const dstAspect = targetW / targetH;
  let sx = 0;
  let sy = 0;
  let sw = srcW;
  let sh = srcH;
  if (srcAspect > dstAspect) {
    sw = srcH * dstAspect;
    sx = (srcW - sw) * 0.5;
  } else if (srcAspect < dstAspect) {
    sh = srcW / dstAspect;
    sy = (srcH - sh) * 0.5;
  }

  // Progressive 2x halving pyramid eliminates Chromium's blurry single-pass downscale of HD (1280x1792) textures
  let curCanvas = document.createElement('canvas');
  let cw = Math.round(sw);
  let ch = Math.round(sh);
  curCanvas.width = cw;
  curCanvas.height = ch;
  let curCtx = curCanvas.getContext('2d');
  curCtx.imageSmoothingEnabled = true;
  curCtx.imageSmoothingQuality = 'high';
  curCtx.drawImage(loadedImg, sx, sy, sw, sh, 0, 0, cw, ch);

  while (cw > targetW * 1.75 && ch > targetH * 1.75) {
    const nw = Math.max(targetW, Math.round(cw * 0.5));
    const nh = Math.max(targetH, Math.round(ch * 0.5));
    const nextCanvas = document.createElement('canvas');
    nextCanvas.width = nw;
    nextCanvas.height = nh;
    const nextCtx = nextCanvas.getContext('2d');
    nextCtx.imageSmoothingEnabled = true;
    nextCtx.imageSmoothingQuality = 'high';
    nextCtx.drawImage(curCanvas, 0, 0, cw, ch, 0, 0, nw, nh);
    curCanvas = nextCanvas;
    cw = nw;
    ch = nh;
  }

  frontCtx.clearRect(0, 0, targetW, targetH);
  frontCtx.imageSmoothingEnabled = true;
  frontCtx.imageSmoothingQuality = 'high';
  frontCtx.drawImage(curCanvas, 0, 0, cw, ch, 0, 0, targetW, targetH);

  // Subtle post-downsample micro-sharpen keeps small card text & borders razor crisp
  sharpenCanvasInPlace(frontCtx, targetW, targetH, 0.085);
}

function loadAndRenderCardImage(srcUrl, altText) {
  frontCanvas.setAttribute('aria-label', altText || 'Sports Card');
  if (!srcUrl) return;
  if (srcUrl === loadedSrc && loadedImg) {
    renderCrispPetImage();
    return;
  }
  const seq = ++loadSeq;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    if (seq !== loadSeq) return;
    loadedImg = img;
    loadedSrc = srcUrl;
    renderCrispPetImage();
  };
  img.src = srcUrl;
}

function applyCardVisual(card) {
  if (!card) return;
  const useSlab = Boolean(card.slabEnabled && card.urls?.slabFront);
  const isLandscapeDims = Boolean(card.dimensions && Number(card.dimensions.width) > Number(card.dimensions.height));
  const isLandscapeSlab = useSlab && Boolean(card.slab && Number(card.slab.width) > Number(card.slab.height));
  const isPortraitOneTouch = useSlab && !isLandscapeSlab && card.slab?.type === 'panini_onetouch';
  const isLandscape = !useSlab && isLandscapeDims;
  const isPaperFront = card.shader?.type === 'golden_mirror';
  const isBaseCard = card.shader?.type === 'base_card' || card.shader?.type === 'national_treasures_patch' || isPaperFront;
  petEl.classList.toggle('slab-mode', useSlab && !isLandscapeSlab && !isPortraitOneTouch);
  petEl.classList.toggle('onetouch-mode', isPortraitOneTouch);
  petEl.classList.toggle('landscape-slab-mode', isLandscapeSlab);
  petEl.classList.toggle('landscape-mode', isLandscape);
  petEl.classList.toggle('no-refract', isBaseCard);
  petEl.classList.toggle('paper-front', isPaperFront);
  const srcUrl = useSlab ? card.urls.slabFront : card.urls.front;
  const altText = card.title || card.name || 'Sports Card';
  petEl.title = `${altText}\n左键点击查看 3D · 拖动移动位置 · 右键菜单`;

  // Ensure exact integer CSS box (divisible by 4 where possible) for 1:1 physical pixel crispness
  requestAnimationFrame(() => {
    loadAndRenderCardImage(srcUrl, altText);
  });
}

async function init() {
  const card = await window.cardPet.getActiveCard();
  applyCardVisual(card);

  const ro = new ResizeObserver(() => {
    renderCrispPetImage();
  });
  ro.observe(petEl);
  window.addEventListener('resize', () => renderCrispPetImage());

  window.cardPet.onPetViewerState(({ visible }) => {
    petEl.classList.toggle('viewer-open', Boolean(visible));
  });

  window.cardPet.onCardUpdated((updated) => {
    applyCardVisual(updated);
  });
}

petEl.addEventListener('pointerdown', async (e) => {
  if (e.button !== 0) return;
  isPointerDown = true;
  hasDragged = false;
  startScreenX = e.screenX;
  startScreenY = e.screenY;

  const pos = await window.cardPet.getPetPosition();
  startWinX = pos.x;
  startWinY = pos.y;

  petEl.setPointerCapture(e.pointerId);
});

petEl.addEventListener('pointermove', (e) => {
  if (isPointerDown) {
    const dx = e.screenX - startScreenX;
    const dy = e.screenY - startScreenY;
    if (!hasDragged && Math.hypot(dx, dy) >= 5) {
      hasDragged = true;
      petEl.classList.add('dragging');
      petEl.style.transform = '';
    }
    if (hasDragged) {
      window.cardPet.dragMovePet(startWinX + dx, startWinY + dy);
    }
    return;
  }

  const rect = petEl.getBoundingClientRect();
  const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
  const rotY = nx * 11;
  const rotX = -ny * 10;
  petEl.style.transform = `translateY(-3px) scale(1.045) rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg)`;
  petEl.style.setProperty('--sheen-x', `${(-nx * 24).toFixed(1)}%`);
  petEl.style.setProperty('--sheen-y', `${(-ny * 18).toFixed(1)}%`);
});

petEl.addEventListener('pointerup', (e) => {
  if (e.button !== 0 || !isPointerDown) return;
  isPointerDown = false;
  if (petEl.hasPointerCapture(e.pointerId)) {
    petEl.releasePointerCapture(e.pointerId);
  }

  if (hasDragged) {
    hasDragged = false;
    petEl.classList.remove('dragging');
    window.cardPet.dragEndPet();
  } else {
    window.cardPet.toggleViewer();
  }
});

petEl.addEventListener('pointercancel', () => {
  if (isPointerDown && hasDragged) {
    window.cardPet.dragEndPet();
  }
  isPointerDown = false;
  hasDragged = false;
  petEl.classList.remove('dragging');
  petEl.style.transform = '';
});

petEl.addEventListener('pointerleave', () => {
  if (!isPointerDown) {
    petEl.style.transform = '';
    petEl.style.setProperty('--sheen-x', '0%');
    petEl.style.setProperty('--sheen-y', '0%');
  }
});

petEl.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  window.cardPet.openContextMenu();
});

init();
