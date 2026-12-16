const petEl = document.getElementById('card-pet');
const frontImg = document.getElementById('card-front');

let isPointerDown = false;
let hasDragged = false;
let startScreenX = 0;
let startScreenY = 0;
let startWinX = 0;
let startWinY = 0;

function applyCardVisual(card) {
  if (!card) return;
  const useSlab = Boolean(card.slabEnabled && card.urls?.slabFront);
  const isBaseCard = card.shader?.type === 'base_card';
  petEl.classList.toggle('slab-mode', useSlab);
  petEl.classList.toggle('no-refract', isBaseCard);
  frontImg.src = useSlab ? card.urls.slabFront : card.urls.front;
  frontImg.alt = card.title || card.name || 'Sports Card';
  petEl.title = `${card.title || card.name}\n左键点击查看 3D · 拖动移动位置 · 右键菜单`;
}

async function init() {
  const card = await window.cardPet.getActiveCard();
  applyCardVisual(card);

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
