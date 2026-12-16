/* Mobile shell: bottom dock + sliding network panel. */
(function () {
  'use strict';

  const mq = window.matchMedia('(max-width: 760px)');
  const body = document.body;
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sheetBackdrop');
  const closeButton = document.getElementById('sheetClose');
  const title = document.getElementById('sheetTitle');
  const dockButtons = Array.from(document.querySelectorAll('.dock-btn'));
  const vehicleCount = document.getElementById('vehicleCount');
  const dockTrainCount = document.getElementById('dockTrainCount');

  const TITLES = {
    network: 'Network overview',
    filters: 'Train filters',
    trains: 'Trains on map',
    train: 'Train details',
    fleet: 'Fleet information'
  };

  let lastTrigger = null;

  function isMobile() {
    return mq.matches;
  }

  function updateDock(name) {
    dockButtons.forEach((button) => {
      button.setAttribute('aria-expanded', String(button.dataset.sheetTarget === name));
    });
  }

  function refreshCount() {
    if (!dockTrainCount || !vehicleCount) return;
    const value = vehicleCount.textContent.trim();
    dockTrainCount.textContent = value && value !== '—' ? value : '—';
  }

  function openSheet(name, trigger) {
    if (!isMobile()) return;

    if (body.classList.contains('sheet-open') && body.dataset.sheet === name) {
      closeSheet();
      return;
    }

    if (trigger) lastTrigger = trigger;

    body.dataset.sheet = name;
    body.classList.add('sheet-open');
    title.textContent = TITLES[name] || TITLES.network;
    sidebar.inert = false;
    sidebar.setAttribute('aria-hidden', 'false');
    updateDock(name);

    if (closeButton) {
      window.requestAnimationFrame(() => closeButton.focus({ preventScroll: true }));
    }
  }

  function closeSheet(restoreFocus = true) {
    if (!body.classList.contains('sheet-open')) return;

    body.classList.remove('sheet-open');
    delete body.dataset.sheet;
    sidebar.inert = true;
    sidebar.setAttribute('aria-hidden', 'true');
    updateDock(null);

    if (restoreFocus && lastTrigger) {
      try { lastTrigger.focus({ preventScroll: true }); } catch (err) {}
    }
  }

  function syncMode() {
    if (isMobile()) {
      if (!body.classList.contains('sheet-open')) {
        sidebar.inert = true;
        sidebar.setAttribute('aria-hidden', 'true');
      }
    } else {
      body.classList.remove('sheet-open');
      delete body.dataset.sheet;
      sidebar.inert = false;
      sidebar.removeAttribute('aria-hidden');
      updateDock(null);
    }
  }

  dockButtons.forEach((button) => {
    button.addEventListener('click', () => openSheet(button.dataset.sheetTarget, button));
  });

  if (backdrop) backdrop.addEventListener('click', () => closeSheet());
  if (closeButton) closeButton.addEventListener('click', () => closeSheet());

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !body.classList.contains('sheet-open')) return;

    // Let an open station panel or event popup consume Escape first.
    const modal = document.getElementById('eventModal');
    const station = document.getElementById('stationPanel');
    if ((modal && !modal.hidden) || (station && !station.hidden)) return;

    closeSheet();
  });

  // Selecting a train or opening a station should reveal the map.
  const vehicleList = document.getElementById('vehicleList');
  if (vehicleList) {
    vehicleList.addEventListener('click', (event) => {
      if (event.target.closest('.vehicle-item') && isMobile()) {
        window.setTimeout(() => closeSheet(false), 120);
      }
    });
  }

  window.addEventListener('orails:station-open', () => {
    if (isMobile()) closeSheet(false);
  });

  window.addEventListener('orails:track-train', () => {
    if (!isMobile()) return;
    if (body.classList.contains('sheet-open') && body.dataset.sheet === 'train') return;
    openSheet('train', null);
  });

  window.addEventListener('orails:track-stop', () => {
    if (isMobile() && body.dataset.sheet === 'train') closeSheet(false);
  });

  window.addEventListener('orails:fleet-open', () => {
    if (!isMobile()) return;
    if (body.classList.contains('sheet-open') && body.dataset.sheet === 'fleet') return;
    openSheet('fleet', null);
  });

  window.addEventListener('orails:fleet-close', () => {
    if (isMobile() && body.dataset.sheet === 'fleet') closeSheet(false);
  });

  // A station search from the map should not sit behind the panel overlay.
  const searchInput = document.getElementById('stationSearchInput');
  if (searchInput) {
    searchInput.addEventListener('focus', () => {
      if (isMobile()) closeSheet(false);
    });
  }

  if (window.MutationObserver && vehicleCount) {
    new MutationObserver(refreshCount).observe(vehicleCount, {
      childList: true,
      characterData: true,
      subtree: true
    });
  }
  refreshCount();

  if (mq.addEventListener) mq.addEventListener('change', syncMode);
  else if (mq.addListener) mq.addListener(syncMode);

  syncMode();
})();
