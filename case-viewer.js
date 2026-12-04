const viewer = document.querySelector('.viewer');
if (viewer && typeof viewer.showModal === 'function') {
  const photo = viewer.querySelector('.viewer-canvas img');
  const title = viewer.querySelector('.viewer-title');
  const original = viewer.querySelector('.viewer-original');
  const position = viewer.querySelector('.viewer-position');
  const previous = viewer.querySelector('[data-step="-1"]');
  const next = viewer.querySelector('[data-step="1"]');
  let group = [];
  let current = 0;

  function display(index) {
    current = index;
    const link = group[index];
    const figure = link.closest('figure');
    const caption = figure.querySelector('figcaption strong') || figure.querySelector('figcaption');
    const label = caption.textContent.trim();
    photo.src = link.classList.contains('inspect') ? link.querySelector('img').src : link.href;
    photo.alt = label;
    title.textContent = label;
    original.href = link.href;
    original.target = '_blank';
    original.rel = 'noopener';
    position.textContent = (index + 1) + ' / ' + group.length;
    previous.disabled = index === 0;
    next.disabled = index === group.length - 1;
  }

  function move(step) {
    const index = current + step;
    if (index >= 0 && index < group.length) display(index);
  }

  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest('.plates figure a, .asset-grid figure a');
    if (!link) return;
    event.preventDefault();
    group = Array.from(link.closest('.plates, .asset-grid').querySelectorAll('figure a'));
    display(group.indexOf(link));
    viewer.showModal();
  });
  viewer.querySelector('.viewer-close').addEventListener('click', () => viewer.close());
  previous.addEventListener('click', () => move(-1));
  next.addEventListener('click', () => move(1));
  viewer.addEventListener('keydown', event => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      move(event.key === 'ArrowLeft' ? -1 : 1);
    }
  });
  viewer.addEventListener('click', event => {
    if (event.target !== viewer) return;
    const bounds = viewer.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) viewer.close();
  });
}
