/* Events and active-run manager for /events. */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const SYDNEY = 'Australia/Sydney';

  const state = {
    events: [],
    runs: [],
    past: [],
    admin: false,
    tab: 'events',
    currentRun: null,
    currentRunHistory: [],
    pendingRun: null
  };

  const DATE_FMT = new Intl.DateTimeFormat('en-AU', {
    timeZone: SYDNEY, weekday: 'short', day: 'numeric', month: 'short'
  });
  const TIME_FMT = new Intl.DateTimeFormat('en-AU', {
    timeZone: SYDNEY, hour: '2-digit', minute: '2-digit', hour12: false
  });
  const DATE_TIME_FMT = new Intl.DateTimeFormat('en-AU', {
    timeZone: SYDNEY, weekday: 'short', day: 'numeric', month: 'short',
    hour: '2-digit', minute: '2-digit', hour12: false
  });

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function formatDate(epoch) {
    if (!epoch) return '';
    return DATE_FMT.format(new Date(Number(epoch) * 1000));
  }

  function formatTime(epoch) {
    if (!epoch) return '';
    return TIME_FMT.format(new Date(Number(epoch) * 1000));
  }

  function formatDateTime(epoch) {
    if (!epoch) return '';
    return DATE_TIME_FMT.format(new Date(Number(epoch) * 1000));
  }

  function sydneyDateInput(epoch) {
    if (!epoch) return '';
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: SYDNEY, year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date(Number(epoch) * 1000));
    const get = (type) => parts.find((part) => part.type === type)?.value || '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  }

  function sydneyTimeInput(epoch) {
    if (!epoch) return '';
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: SYDNEY, hour: '2-digit', minute: '2-digit', hour12: false
    }).formatToParts(new Date(Number(epoch) * 1000));
    const get = (type) => parts.find((part) => part.type === type)?.value || '';
    return `${get('hour')}:${get('minute')}`;
  }

  function formatDuration(minutes) {
    const value = Number(minutes);
    if (!Number.isFinite(value) || value <= 0) return '';
    if (value < 60) return `${Math.round(value)} min`;
    const hours = Math.floor(value / 60);
    const mins = Math.round(value % 60);
    return mins ? `${hours}h ${String(mins).padStart(2, '0')}m` : `${hours}h`;
  }

  function phaseOf(run) {
    const value = String(run.phase || run.run_state || 'scheduled').toLowerCase();
    if (value === 'cancelled') return 'cancelled';
    if (value === 'completed' || value === 'past') return 'completed';
    if (value === 'running') return 'running';
    return 'scheduled';
  }

  function phaseLabel(run) {
    const phase = phaseOf(run);
    return {
      scheduled: 'Scheduled',
      running: 'Running now',
      completed: 'Completed',
      cancelled: 'Cancelled'
    }[phase] || 'Scheduled';
  }

  function ratingText(run) {
    const score = Number(run.rating_effective || run.rating || run.interest_score || 0);
    if (!score) return 'Unrated';
    const source = run.rating_source_effective || run.rating_source;
    return `${score}/10${source === 'auto' ? ' · auto' : ''}`;
  }

  function whenText(run) {
    const date = run.date_text || formatDate(run.starts_at);
    const start = formatTime(run.starts_at) || run.time_text || '';
    const end = formatTime(run.ends_at);
    const duration = formatDuration(run.duration_minutes);
    let text = date || 'Date to be confirmed';
    if (start) text += ` · ${start}`;
    if (end) text += `–${end}`;
    if (duration) text += ` · ${duration}`;
    return text;
  }

  function categoryLabel(category) {
    const value = String(category || 'event').toLowerCase();
    if (value === 'heritage') return 'Heritage';
    if (value === 'rare') return 'Rare';
    return 'Event';
  }

  let toastTimer = null;
  function showToast(message, isError) {
    const toast = $('pageToast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('show');
    toast.style.borderColor = isError ? '#7a3138' : '';
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('show'), 3200);
  }

  async function api(url, options) {
    const response = await fetch(url, Object.assign({
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' }
    }, options || {}));
    let data = {};
    try {
      data = await response.json();
    } catch (err) {}
    return { response, data };
  }

  /* ---------------- Admin session ---------------- */

  function updateAdminUI() {
    const button = $('adminButton');
    if (button) button.textContent = state.admin ? 'Sign out' : 'Admin';
    const stat = $('evStatAdmin');
    if (stat) stat.textContent = state.admin ? 'Signed in' : 'Read only';
    const locked = $('runLocked');
    if (locked) locked.hidden = state.admin;
    if ($('runForm')) {
      Array.from($('runForm').elements).forEach((element) => {
        if (element.id === 'runReason' || element.id === 'runSave') return;
        if (element.tagName === 'BUTTON') return;
        element.disabled = !state.admin;
      });
    }
    if ($('runSave')) $('runSave').disabled = !state.admin;
    if ($('runDelete')) $('runDelete').hidden = !state.admin || !state.currentRun;
    if (!state.admin) {
      ['runEnd', 'runCancel', 'runReactivate'].forEach((id) => {
        if ($(id)) $(id).hidden = true;
      });
    } else if (state.currentRun) {
      updateRunButtons(state.currentRun);
    }
  }

  async function checkSession() {
    try {
      const { response, data } = await api('/api/admin/session');
      if (response.ok) state.admin = !!data.admin;
    } catch (err) {
      state.admin = false;
    }
    updateAdminUI();
  }

  function openAdminDialog(pendingRun) {
    state.pendingRun = pendingRun || null;
    if ($('adminError')) $('adminError').hidden = true;
    if ($('adminToken')) $('adminToken').value = '';
    const dialog = $('adminDialog');
    if (dialog && !dialog.open) dialog.showModal();
    window.setTimeout(() => $('adminToken') && $('adminToken').focus(), 60);
  }

  async function submitLogin(event) {
    event.preventDefault();
    const token = ($('adminToken') && $('adminToken').value || '').trim();
    if (!token) {
      if ($('adminError')) {
        $('adminError').textContent = 'Enter the admin token.';
        $('adminError').hidden = false;
      }
      return;
    }
    const submit = $('adminSubmit');
    if (submit) submit.disabled = true;
    try {
      const { response, data } = await api('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({ token })
      });
      if (!response.ok) {
        if ($('adminError')) {
          $('adminError').textContent = data.message || 'Could not sign in.';
          $('adminError').hidden = false;
        }
        return;
      }
      state.admin = true;
      updateAdminUI();
      $('adminDialog').close();
      showToast('Signed in as manager.');
      await Promise.all([loadRuns(), loadPast()]);
      if (state.currentRun) await openRun(state.currentRun.id);
      if (state.pendingRun) {
        const pending = state.pendingRun;
        state.pendingRun = null;
        await openRun(pending);
      }
    } catch (err) {
      if ($('adminError')) {
        $('adminError').textContent = 'Could not reach the server.';
        $('adminError').hidden = false;
      }
    } finally {
      if (submit) submit.disabled = false;
    }
  }

  async function logout() {
    try {
      await api('/api/admin/logout', { method: 'POST' });
    } catch (err) {}
    state.admin = false;
    updateAdminUI();
    if (state.currentRun) populateRun(state.currentRun, state.currentRunHistory);
    showToast('Signed out.');
  }

  /* ---------------- Events ---------------- */

  function renderEvents() {
    const grid = $('eventsGrid');
    if (!grid) return;
    if (!state.events.length) {
      grid.innerHTML = '<div class="ev-empty">No published events yet. Forward a post to the Discord <strong>#run-pull</strong> channel or use the Telegram bot to add one.</div>';
      return;
    }
    grid.innerHTML = state.events.map((event) => {
      const score = Number(event.interest_score || event.rating_effective || 0);
      const meta = [];
      if (event.date_text) meta.push(`<span>📅 ${esc(event.date_text)}${event.time_text ? ' · ' + esc(event.time_text) : ''}</span>`);
      else if (event.starts_at) meta.push(`<span>📅 ${esc(formatDateTime(event.starts_at))}</span>`);
      if (event.location) meta.push(`<span>📍 ${esc(event.location)}</span>`);
      if (event.fleet) meta.push(`<span>🚆 ${esc(event.fleet)}</span>`);
      return (
        `<article class="ev-card" data-event-id="${esc(event.id)}" tabindex="0" role="button" aria-label="Open ${esc(event.title)}">` +
          `<div class="ev-media">` +
            `<span class="ev-cat">${esc(categoryLabel(event.category))}</span>` +
            (score ? `<span class="ev-score">${esc(score)}/10</span>` : '') +
          `</div>` +
          `<div class="ev-body">` +
            `<h2>${esc(event.title)}</h2>` +
            `<div class="ev-meta">${meta.join('')}</div>` +
            `<p class="ev-summary">${esc(event.summary || event.banner || '')}</p>` +
            `<div class="ev-foot"><span>${esc(event.source || 'OpenRailsNSW')}</span><span>View details →</span></div>` +
          `</div>` +
        `</article>`
      );
    }).join('');
    grid.querySelectorAll('.ev-card').forEach((card) => {
      const event = state.events.find((item) => String(item.id) === card.dataset.eventId);
      const media = card.querySelector('.ev-media');
      if (event && event.image_url && media) {
        media.style.backgroundImage = cssBackground(event.image_url);
      }
    });
  }

  function cssBackground(url) {
    const safe = String(url || '').replace(/[\\"'\n\r]/g, (ch) => `\\${ch}`);
    return `linear-gradient(180deg,#10192310,#101923e8),url("${safe}")`;
  }

  function openEvent(event) {
    if (!event) return;
    state.currentEvent = event;
    if ($('evDialogTitle')) $('evDialogTitle').textContent = event.title || 'Event';
    if ($('evDialogEyebrow')) $('evDialogEyebrow').textContent =
      `${categoryLabel(event.category).toUpperCase()} · ${ratingText(event)}`;
    if ($('evDetailMedia')) {
      if (event.image_url) {
        $('evDetailMedia').hidden = false;
        $('evDetailMedia').style.backgroundImage = cssBackground(event.image_url);
      } else {
        $('evDetailMedia').hidden = true;
      }
    }
    const meta = [];
    if (event.starts_at || event.date_text) meta.push(`<span>📅 ${esc(whenText(event))}</span>`);
    if (event.location) meta.push(`<span>📍 ${esc(event.location)}</span>`);
    if (event.fleet) meta.push(`<span>🚆 ${esc(event.fleet)}</span>`);
    if (event.source) meta.push(`<span>🔗 ${esc(event.source)}</span>`);
    if ($('evDialogMeta')) $('evDialogMeta').innerHTML = meta.join('');
    if ($('evDialogSummary')) $('evDialogSummary').textContent = event.summary || event.banner || '';
    if ($('evDialogFleet')) {
      const facts = [];
      if (event.fleet_rarity) facts.push(`<span>${esc(event.fleet_rarity)}</span>`);
      if (event.rating_effective) facts.push(`<span>★ ${esc(event.rating_effective)}/10</span>`);
      if (event.run_state) facts.push(`<span>${esc(phaseLabel(event))}</span>`);
      $('evDialogFleet').innerHTML = facts.join('');
    }
    if ($('evDialogLink')) {
      if (event.url) {
        $('evDialogLink').href = event.url;
        $('evDialogLink').hidden = false;
      } else {
        $('evDialogLink').hidden = true;
      }
    }
    if ($('evDialogManage')) $('evDialogManage').hidden = !event.active && event.run_state !== 'cancelled';
    const dialog = $('eventDialog');
    if (dialog && !dialog.open) dialog.showModal();
  }

  /* ---------------- Runs ---------------- */

  function renderRunCard(run, options) {
    const phase = phaseOf(run);
    const className = phase === 'running' ? 'is-running' : '';
    const cancelled = run.cancelled_reason
      ? `<p class="run-reason">${esc(run.cancelled_reason)}</p>` : '';
    const meta = [];
    if (run.fleet) meta.push(`<span>${esc(run.fleet)}</span>`);
    meta.push(`<span>★ ${esc(ratingText(run))}</span>`);
    if (run.source) meta.push(`<span>${esc(run.source)}</span>`);
    const canManage = options && options.manage;
    return (
      `<article class="run-card ${className}" data-run-id="${esc(run.id)}">` +
        `<div class="run-top"><span class="run-state ${esc(phase)}">${esc(phaseLabel(run))}</span><span class="run-rating">${esc(ratingText(run))}</span></div>` +
        `<h3>${esc(run.title)}</h3>` +
        `<div class="run-when"><strong>${esc(whenText(run))}</strong></div>` +
        `<div class="run-meta">${meta.join('')}</div>` +
        cancelled +
        `<div class="run-actions">` +
          `<button class="btn small ${canManage ? 'primary' : ''}" type="button" data-run-action="manage" data-run-id="${esc(run.id)}">${canManage ? 'Manage run' : 'View details'}</button>` +
          (canManage && phase !== 'completed' && phase !== 'cancelled'
            ? `<button class="btn small" type="button" data-run-action="end" data-run-id="${esc(run.id)}">End</button>` : '') +
        `</div>` +
      `</article>`
    );
  }

  function renderRunLists() {
    const runsList = $('runsList');
    if (runsList) {
      runsList.innerHTML = state.runs.length
        ? state.runs.map((run) => renderRunCard(run, { manage: state.admin })).join('')
        : '<div class="ev-empty">No active runs right now. Forward a post to Discord or send one to the Telegram bot, then add its date and time.</div>';
    }
    const pastList = $('pastList');
    if (pastList) {
      pastList.innerHTML = state.past.length
        ? state.past.map((run) => renderRunCard(run, { manage: state.admin })).join('')
        : '<div class="ev-empty">No completed or cancelled runs yet.</div>';
    }
    const count = $('runsTabCount');
    if (count) count.textContent = String(state.runs.length);
    const stat = $('evStatRuns');
    if (stat) stat.textContent = String(state.runs.length);
    const statEvents = $('evStatEvents');
    if (statEvents) statEvents.textContent = String(state.events.length);
    const updated = $('eventsUpdated');
    if (updated) {
      updated.textContent = 'Updated ' + new Intl.DateTimeFormat('en-AU', {
        timeZone: SYDNEY, hour: '2-digit', minute: '2-digit', hour12: false
      }).format(new Date());
    }
  }

  function openRun(id) {
    if (!state.admin) {
      openAdminDialog(id);
      return;
    }
    return loadRun(id);
  }

  async function loadRun(id) {
    try {
      const { response, data } = await api(`/api/runs/${encodeURIComponent(id)}`);
      if (!response.ok) {
        showToast(data.message || 'Could not open that run.', true);
        return;
      }
      state.currentRun = data.run;
      state.currentRunHistory = Array.isArray(data.history) ? data.history : [];
      populateRun(data.run, state.currentRunHistory);
      const dialog = $('runDialog');
      if (dialog && !dialog.open) dialog.showModal();
    } catch (err) {
      showToast('Could not reach the server.', true);
    }
  }

  function populateRun(run, history) {
    if (!run) return;
    state.currentRun = run;
    if ($('runDialogTitle')) $('runDialogTitle').textContent = run.title || 'Manage run';
    if ($('runDialogSub')) {
      $('runDialogSub').textContent =
        `${run.fleet || 'Rail run'} · ${ratingText(run)} · ${run.source || 'OpenRailsNSW'}`;
    }
    if ($('runDate')) $('runDate').value = sydneyDateInput(run.starts_at);
    if ($('runStart')) $('runStart').value = sydneyTimeInput(run.starts_at);
    if ($('runEndTime')) {
      $('runEndTime').value = sydneyTimeInput(run.ends_at);
      $('runEndTime').dataset.dirty = '';
    }
    if ($('runDuration')) $('runDuration').value = run.duration_minutes || '';
    if ($('runRating')) {
      $('runRating').value = run.rating_source === 'manual' && run.rating
        ? String(run.rating)
        : '';
    }
    if ($('runState')) $('runState').value = String(run.run_state || 'scheduled').toLowerCase();
    if ($('runTitle')) $('runTitle').value = run.title || '';
    if ($('runSummary')) $('runSummary').value = run.summary || '';
    if ($('runReason')) $('runReason').value = '';
    if ($('runError')) $('runError').hidden = true;

    updateAdminUI();
    updateRunButtons(run);
    renderHistory(history || []);
  }

  function updateRunButtons(run) {
    const phase = phaseOf(run);
    const canManage = state.admin;
    const cancelled = phase === 'cancelled';
    const completed = phase === 'completed';
    if ($('runEnd')) $('runEnd').hidden = !canManage || cancelled || completed;
    if ($('runCancel')) $('runCancel').hidden = !canManage || cancelled || completed;
    if ($('runReactivate')) $('runReactivate').hidden = !canManage || !(cancelled || completed);
    if ($('runDelete')) $('runDelete').hidden = !canManage;
    if ($('runSave')) $('runSave').disabled = !canManage;
  }

  function renderHistory(history) {
    const wrapper = $('runHistory');
    const list = $('runHistoryList');
    if (!wrapper || !list) return;
    if (!history || !history.length) {
      wrapper.hidden = true;
      return;
    }
    wrapper.hidden = false;
    const labels = {
      created: 'Created', details: 'Run details updated', edit: 'Information edited',
      cancel: 'Cancelled', end: 'Ended', reactivate: 'Reactivated'
    };
    list.innerHTML = history.map((item) => {
      const when = item.changed_at ? formatDateTime(item.changed_at) : '';
      return (
        `<div class="history-item">` +
          `<span class="history-dot"></span>` +
          `<div><strong>${esc(labels[item.action] || item.action || 'Update')}</strong>` +
          `<span> · ${esc(when)}${item.changed_by ? ` · ${esc(item.changed_by)}` : ''}</span>` +
          (item.reason ? `<span class="reason">${esc(item.reason)}</span>` : '') +
          `</div>` +
        `</div>`
      );
    }).join('');
  }

  function runPayload() {
    return {
      date: $('runDate') && $('runDate').value || '',
      start: $('runStart') && $('runStart').value || '',
      duration: $('runDuration') && $('runDuration').value || '',
      end: $('runEndTime') && $('runEndTime').value || '',
      rating: $('runRating') && $('runRating').value || 'auto',
      run_state: $('runState') && $('runState').value || 'scheduled',
      title: $('runTitle') && $('runTitle').value || '',
      summary: $('runSummary') && $('runSummary').value || '',
      reason: $('runReason') && $('runReason').value || ''
    };
  }

  function showRunError(message) {
    const box = $('runError');
    if (!box) return;
    box.textContent = message;
    box.hidden = false;
  }

  async function saveRun(event) {
    event.preventDefault();
    if (!state.currentRun) return;
    const payload = runPayload();
    if (!payload.reason.trim()) {
      showRunError('Add a short reason for the change.');
      return;
    }
    if ($('runSave')) $('runSave').disabled = true;
    try {
      const { response, data } = await api(`/api/runs/${state.currentRun.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload)
      });
      if (response.status === 401) {
        state.pendingRun = state.currentRun.id;
        $('runDialog').close();
        openAdminDialog(state.pendingRun);
        return;
      }
      if (!response.ok) {
        showRunError(data.message || 'Could not save those changes.');
        return;
      }
      state.currentRun = data.run;
      showToast('Run updated.');
      await Promise.all([loadEvents(), loadRuns(), loadPast()]);
      await loadRun(data.run.id);
    } catch (err) {
      showRunError('Could not reach the server.');
    } finally {
      if ($('runSave')) $('runSave').disabled = !state.admin;
    }
  }

  async function runAction(action) {
    if (!state.currentRun) return;
    const id = state.currentRun.id;
    let url = '';
    let method = 'POST';
    let body = {};
    if (action === 'end') {
      const reason = window.prompt('Why is this run ending?', 'Run finished');
      if (reason === null) return;
      url = `/api/runs/${id}/end`;
      body = { reason };
      const endField = $('runEndTime');
      if (endField && endField.value && endField.dataset.dirty === '1') {
        body.end = endField.value;
      }
    } else if (action === 'cancel') {
      const reason = window.prompt('Why is this run cancelled?', '');
      if (reason === null || !reason.trim()) return;
      url = `/api/runs/${id}/cancel`;
      body = { reason };
    } else if (action === 'reactivate') {
      const reason = window.prompt('Why should this run be reactivated?', 'Back on');
      if (reason === null) return;
      url = `/api/runs/${id}/reactivate`;
      body = { reason };
    } else if (action === 'delete') {
      if (!window.confirm('Delete this run permanently? This cannot be undone.')) return;
      url = `/api/runs/${id}`;
      method = 'DELETE';
    }
    if (!url) return;
    try {
      const { response, data } = await api(url, {
        method,
        body: method === 'DELETE' ? undefined : JSON.stringify(body)
      });
      if (!response.ok) {
        showToast(data.message || 'That action failed.', true);
        return;
      }
      showToast('Run updated.');
      if (action === 'delete') {
        $('runDialog').close();
        state.currentRun = null;
      }
      await Promise.all([loadEvents(), loadRuns(), loadPast()]);
      if (action !== 'delete') await loadRun(id);
    } catch (err) {
      showToast('Could not reach the server.', true);
    }
  }

  if ($('runEndTime')) {
    $('runEndTime').addEventListener('input', (event) => {
      event.target.dataset.dirty = '1';
    });
  }

  function quickEnd(id) {
    if (!state.admin) {
      openAdminDialog(id);
      return;
    }
    const reason = window.prompt('Why is this run ending?', 'Run finished');
    if (reason === null) return;
    api(`/api/runs/${id}/end`, {
      method: 'POST', body: JSON.stringify({ reason })
    }).then(({ response, data }) => {
      if (!response.ok) {
        showToast(data.message || 'Could not end that run.', true);
        return;
      }
      showToast('Run ended.');
      Promise.all([loadEvents(), loadRuns(), loadPast()]);
    }).catch(() => showToast('Could not reach the server.', true));
  }

  /* ---------------- Tabs + loading ---------------- */

  function setTab(name) {
    state.tab = name;
    const tabs = { events: 'tabEvents', runs: 'tabRuns', past: 'tabPast' };
    Object.entries(tabs).forEach(([key, id]) => {
      const button = $(id);
      if (!button) return;
      const active = key === name;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
    });
    if ($('eventsPanel')) $('eventsPanel').hidden = name !== 'events';
    if ($('runsPanel')) $('runsPanel').hidden = name !== 'runs';
    if ($('pastPanel')) $('pastPanel').hidden = name !== 'past';
    if (name === 'runs') loadRuns();
    if (name === 'past') loadPast();
  }

  async function loadEvents() {
    try {
      const { response, data } = await api('/api/events?limit=50');
      if (!response.ok) return;
      state.events = Array.isArray(data.events) ? data.events : [];
      renderEvents();
      renderRunLists();
    } catch (err) {}
  }

  async function loadRuns() {
    try {
      const { response, data } = await api('/api/runs?state=active');
      if (!response.ok) return;
      state.runs = Array.isArray(data.runs) ? data.runs : [];
      const notice = $('runsNotice');
      if (notice) {
        notice.hidden = true;
      }
      renderRunLists();
    } catch (err) {}
  }

  async function loadPast() {
    try {
      const { response, data } = await api('/api/runs?state=all&limit=300');
      if (!response.ok) return;
      const all = Array.isArray(data.runs) ? data.runs : [];
      state.past = all.filter((run) => {
        const phase = phaseOf(run);
        return phase === 'completed' || phase === 'cancelled' || run.phase === 'past';
      });
      renderRunLists();
    } catch (err) {}
  }

  /* ---------------- Wiring ---------------- */

  function wire() {
    if ($('runDate')) $('runDate').addEventListener('change', () => {
      if ($('runReason')) $('runReason').focus();
    });
    if ($('runDuration')) $('runDuration').addEventListener('input', () => {
      if ($('runEndTime')) $('runEndTime').value = '';
    });
    if ($('runEndTime')) $('runEndTime').addEventListener('change', () => {
      if ($('runEndTime').value && $('runDuration')) $('runDuration').value = '';
    });

    if ($('adminButton')) {
      $('adminButton').addEventListener('click', () => {
        if (state.admin) logout();
        else openAdminDialog();
      });
    }
    if ($('adminForm')) $('adminForm').addEventListener('submit', submitLogin);
    if ($('runForm')) $('runForm').addEventListener('submit', saveRun);
    if ($('runEnd')) $('runEnd').addEventListener('click', () => runAction('end'));
    if ($('runCancel')) $('runCancel').addEventListener('click', () => runAction('cancel'));
    if ($('runReactivate')) $('runReactivate').addEventListener('click', () => runAction('reactivate'));
    if ($('runDelete')) $('runDelete').addEventListener('click', () => runAction('delete'));

    ['tabEvents', 'tabRuns', 'tabPast'].forEach((id) => {
      const button = $(id);
      if (!button) return;
      button.addEventListener('click', () => setTab(button.id === 'tabEvents' ? 'events' : button.id === 'tabRuns' ? 'runs' : 'past'));
    });

    document.addEventListener('click', (event) => {
      const close = event.target.closest('[data-close-dialog]');
      if (close) {
        const dialog = $(close.dataset.closeDialog);
        if (dialog) dialog.close();
        return;
      }
      const card = event.target.closest('.ev-card');
      if (card) {
        const found = state.events.find((item) => String(item.id) === card.dataset.eventId);
        if (found) openEvent(found);
        return;
      }
      const action = event.target.closest('[data-run-action]');
      if (action) {
        event.stopPropagation();
        const id = action.dataset.runId;
        if (action.dataset.runAction === 'manage') openRun(id);
        if (action.dataset.runAction === 'end') quickEnd(id);
        return;
      }
      const runCard = event.target.closest('.run-card');
      if (runCard && !state.admin) {
        openAdminDialog(runCard.dataset.runId);
        return;
      }
      if (runCard) openRun(runCard.dataset.runId);
    });

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const card = event.target.closest('.ev-card');
      if (!card) return;
      event.preventDefault();
      const found = state.events.find((item) => String(item.id) === card.dataset.eventId);
      if (found) openEvent(found);
    });

    if ($('evDialogManage')) {
      $('evDialogManage').addEventListener('click', () => {
        const id = state.currentEvent && state.currentEvent.id;
        if (!id) return;
        $('eventDialog').close();
        openRun(id);
      });
    }
  }

  wire();
  checkSession();
  loadEvents();
  loadRuns();
  loadPast();
})();
