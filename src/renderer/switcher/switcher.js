const gridEl = document.getElementById('card-grid');
const countEl = document.getElementById('card-count');
const closeBtn = document.getElementById('close-btn');

async function renderCards() {
  const { cards, activeCardId } = await window.cardPet.listCards();
  countEl.textContent = `${cards.length} 张`;
  gridEl.innerHTML = '';

  for (const card of cards) {
    const isActive = card.id === activeCardId;
    const item = document.createElement('div');
    item.className = `card-item${isActive ? ' active' : ''}`;
    item.setAttribute('role', 'button');
    item.tabIndex = 0;

    const useSlabThumb = Boolean(card.slabEnabled && card.urls?.slabFront);
    const thumbSrc = useSlabThumb ? card.urls.slabFront : card.urls.front;
    const seriesText =
      card.displaySeries ||
      [card.year, card.set, card.insert, card.serial].filter(Boolean).join(' ');

    item.innerHTML = `
      ${isActive ? '<span class="active-pill">展示中</span>' : ''}
      <div class="thumb-wrap">
        <img class="thumb-img ${useSlabThumb ? 'slab' : 'raw'}" src="${thumbSrc}" alt="${card.name}" draggable="false" />
      </div>
      <div class="card-name">${card.name}</div>
      <div class="card-meta">${seriesText}</div>
    `;

    const select = () => {
      window.cardPet.selectCard(card.id);
    };
    item.addEventListener('click', select);
    item.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        select();
      }
    });

    gridEl.appendChild(item);
  }
}

closeBtn.addEventListener('click', () => {
  window.cardPet.closeSwitcher();
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    window.cardPet.closeSwitcher();
  }
});

window.cardPet.onSwitcherRefresh(() => {
  renderCards();
});

renderCards();
