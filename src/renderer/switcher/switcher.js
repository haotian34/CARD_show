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
    const badgeClass =
      card.parallel === 'red_cracked_ice'
        ? 'red-ice'
        : card.parallel === 'silver_prizm'
          ? 'silver-prizm'
          : card.parallel === 'fractal_shimmer'
            ? 'fractal'
            : card.parallel === 'base'
              ? 'base-rc'
              : '';
    const subtitle = [card.year, card.set, card.insert, card.cardNumber].filter(Boolean).join(' ');
    const badgeText =
      card.badge ||
      [card.parallel, card.slabEnabled && card.grade ? `${card.grade.company} ${card.grade.score}` : '裸卡']
        .filter(Boolean)
        .join(' · ');

    item.innerHTML = `
      ${isActive ? '<span class="active-pill">展示中</span>' : ''}
      <div class="thumb-wrap">
        <img class="thumb-img ${useSlabThumb ? 'slab' : 'raw'}" src="${thumbSrc}" alt="${card.name}" draggable="false" />
      </div>
      <div class="card-name">${card.name}</div>
      <div class="card-meta">${subtitle}</div>
      <span class="card-badge ${badgeClass}">${badgeText}</span>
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
