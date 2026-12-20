const ALL_PANELS = [
  { id: 'now-playing', label: 'Now Playing' },
  { id: 'live', label: 'Live / What-If PP' },
  { id: 'session', label: 'This stream' },
  { id: 'recent-best', label: 'Recent Best' },
  { id: 'rank-graph', label: 'Rank Bar Graph' },
];

const LAYOUT_SIZES = {
  slot: [462, 540],
  'slot-compact': [462, 256],
  wide: [640, 200],
  compact: [360, 120],
  minimal: [360, 56],
};

const adminToken =
  document.querySelector('meta[name="olt-admin-token"]')?.getAttribute('content') ?? '';

let panelOrder = ['now-playing', 'live', 'session', 'rank-graph', 'recent-best'];
let enabledPanels = new Set(['now-playing', 'live', 'session', 'rank-graph']);

const els = {
  form: document.getElementById('config-form'),
  username: document.getElementById('osu-username'),
  mode: document.getElementById('osu-mode'),
  autoMode: document.getElementById('osu-auto-mode'),
  modeButtons: [...document.querySelectorAll('.dash-mode-btn')],
  modeSource: document.getElementById('mode-source'),
  clientId: document.getElementById('osu-client-id'),
  clientSecret: document.getElementById('osu-client-secret'),
  secretStatus: document.getElementById('secret-status'),
  logsPath: document.getElementById('lazer-logs-path'),
  detectedLogs: document.getElementById('detected-logs'),
  tosuEnabled: document.getElementById('tosu-enabled'),
  tosuUrl: document.getElementById('tosu-url'),
  layout: document.getElementById('overlay-layout'),
  w: document.getElementById('overlay-w'),
  h: document.getElementById('overlay-h'),
  theme: document.getElementById('overlay-theme'),
  days: document.getElementById('overlay-days'),
  glass: document.getElementById('overlay-glass'),
  accent: document.getElementById('overlay-accent'),
  accent2: document.getElementById('overlay-accent2'),
  radius: document.getElementById('overlay-radius'),
  opacity: document.getElementById('overlay-opacity'),
  compactIdle: document.getElementById('overlay-compact-idle'),
  showMods: document.getElementById('overlay-show-mods'),
  panelsList: document.getElementById('panels-list'),
  saveStatus: document.getElementById('save-status'),
  streamlabsUrl: document.getElementById('streamlabs-url'),
  streamlabsDims: document.getElementById('streamlabs-dims'),
  previewFrame: document.getElementById('preview-frame'),
  healthPill: document.getElementById('health-pill'),
  capsList: document.getElementById('capabilities-list'),
  btnCopy: document.getElementById('btn-copy-url'),
  btnCopyNoHandcam: document.getElementById('btn-copy-no-handcam'),
  btnCopyHandcam: document.getElementById('btn-copy-handcam'),
  breakdownLink: document.getElementById('breakdown-link'),
  companionLink: document.getElementById('companion-link'),
  btnRefresh: document.getElementById('btn-refresh'),
  btnReset: document.getElementById('btn-reset-session'),
};

let serverUrls = null;

const MODE_SOURCE_TEXT = {
  config: 'default from config',
  lazer: 'following osu!lazer',
  score: 'from your last score',
  manual: 'set manually',
};

function renderActiveMode(gameMode, source) {
  for (const btn of els.modeButtons) {
    const active = btn.dataset.mode === gameMode;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  els.modeSource.textContent = MODE_SOURCE_TEXT[source] || '';
}

function watchActiveMode() {
  const es = new EventSource('/api/stream');
  es.addEventListener('state', (ev) => {
    try {
      const state = JSON.parse(ev.data);
      renderActiveMode(state.gameMode, state.gameModeSource);
    } catch {
      // ignore malformed frames
    }
  });
}

for (const btn of els.modeButtons) {
  btn.addEventListener('click', async () => {
    try {
      const res = await apiPost('/api/mode', { mode: btn.dataset.mode });
      renderActiveMode(res.gameMode, res.gameModeSource);
    } catch (err) {
      els.saveStatus.textContent = err.message;
    }
  });
}

function buildOverlayUrl() {
  const layout = els.layout.value;
  const w = Number(els.w.value) || 462;
  const h = Number(els.h.value) || 540;
  const origin = window.location.origin;
  const url = new URL('/overlay/tracker', origin);
  url.searchParams.set('layout', layout);
  url.searchParams.set('w', String(w));
  url.searchParams.set('h', String(h));
  return url.toString();
}

function syncPreviewAndUrl() {
  const url = buildOverlayUrl();
  els.streamlabsUrl.value = url;
  const w = Number(els.w.value) || 462;
  const h = Number(els.h.value) || 540;
  els.streamlabsDims.textContent = `Recommended Browser Source size: ${w} × ${h} (leave Custom CSS empty)`;
  els.previewFrame.style.width = `${w}px`;
  els.previewFrame.style.height = `${h}px`;
  if (els.previewFrame.src !== url) {
    els.previewFrame.src = url;
  }
}

function renderPanelControls() {
  els.panelsList.innerHTML = '';
  for (let i = 0; i < panelOrder.length; i += 1) {
    const id = panelOrder[i];
    const meta = ALL_PANELS.find((p) => p.id === id);
    if (!meta) continue;

    const row = document.createElement('div');
    row.className = 'dash-panel-item';

    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = enabledPanels.has(id);
    cb.addEventListener('change', () => {
      if (cb.checked) enabledPanels.add(id);
      else enabledPanels.delete(id);
    });
    const span = document.createElement('span');
    span.textContent = meta.label;
    label.append(cb, span);

    const btns = document.createElement('div');
    btns.className = 'dash-panel-order';

    const up = document.createElement('button');
    up.type = 'button';
    up.className = 'dash-btn dash-btn--secondary dash-btn--mini';
    up.textContent = '↑';
    up.disabled = i === 0;
    up.addEventListener('click', () => {
      const copy = [...panelOrder];
      [copy[i - 1], copy[i]] = [copy[i], copy[i - 1]];
      panelOrder = copy;
      renderPanelControls();
    });

    const down = document.createElement('button');
    down.type = 'button';
    down.className = 'dash-btn dash-btn--secondary dash-btn--mini';
    down.textContent = '↓';
    down.disabled = i === panelOrder.length - 1;
    down.addEventListener('click', () => {
      const copy = [...panelOrder];
      [copy[i], copy[i + 1]] = [copy[i + 1], copy[i]];
      panelOrder = copy;
      renderPanelControls();
    });

    btns.append(up, down);
    row.append(label, btns);
    els.panelsList.append(row);
  }
}

async function apiPost(endpoint, payload = {}) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-OLT-Admin-Token': adminToken,
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Request failed' }));
    throw new Error(err.error || 'Request failed');
  }
  return res.json();
}

async function loadInitialData() {
  const [cfg, health, caps, urls] = await Promise.all([
    fetch('/api/config').then((r) => r.json()),
    fetch('/api/health').then((r) => r.json()),
    fetch('/api/capabilities').then((r) => r.json()),
    fetch('/api/urls')
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
  ]);
  serverUrls = urls;

  els.username.value = cfg.osu.username || '';
  els.mode.value = cfg.osu.mode || 'osu';
  els.autoMode.checked = cfg.osu.autoDetectMode !== false;
  renderActiveMode(health.gameMode, health.gameModeSource);
  els.clientId.value = cfg.osu.clientId || '';
  els.secretStatus.textContent = cfg.hasClientSecret ? 'Set' : 'Not set';
  els.secretStatus.classList.toggle('is-set', Boolean(cfg.hasClientSecret));
  els.logsPath.value = cfg.lazer.logsPath || 'auto';
  els.detectedLogs.textContent = cfg.detectedLogsPath || '—';
  els.tosuEnabled.checked = Boolean(cfg.tosu.enabled);
  els.tosuUrl.value = cfg.tosu.url || '';

  els.layout.value = cfg.overlay.layout;
  els.w.value = String(cfg.overlay.w);
  els.h.value = String(cfg.overlay.h);
  els.theme.value = cfg.overlay.theme;
  els.days.value = String(cfg.overlay.days);
  els.glass.value = cfg.overlay.glass ? 'true' : 'false';
  els.accent.value = cfg.overlay.accent;
  els.accent2.value = cfg.overlay.accent2;
  els.radius.value = String(cfg.overlay.radius);
  els.opacity.value = String(cfg.overlay.opacity);
  els.compactIdle.checked = Boolean(cfg.overlay.compactWhenIdle);
  els.showMods.checked = Boolean(cfg.overlay.showMods);

  enabledPanels = new Set(cfg.overlay.panels);
  const fullOrder = [...cfg.overlay.order];
  for (const p of ALL_PANELS) {
    if (!fullOrder.includes(p.id)) fullOrder.push(p.id);
  }
  panelOrder = fullOrder;
  renderPanelControls();
  syncPreviewAndUrl();

  els.healthPill.textContent = `${health.mode.toUpperCase()} · v${health.version}`;
  els.capsList.innerHTML = [
    `<li><strong>Baseline (Logs + API):</strong> ${caps.baselineLogsApi.reason}</li>`,
    `<li><strong>What-If PP:</strong> ${caps.whatIfPp.reason}</li>`,
    `<li><strong>Live Mid-Play:</strong> ${caps.liveInPlay.reason}</li>`,
  ].join('');
}

els.layout.addEventListener('change', () => {
  const preset = LAYOUT_SIZES[els.layout.value];
  if (preset) {
    els.w.value = String(preset[0]);
    els.h.value = String(preset[1]);
  }
  syncPreviewAndUrl();
});

els.w.addEventListener('change', syncPreviewAndUrl);
els.h.addEventListener('change', syncPreviewAndUrl);

els.form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  els.saveStatus.textContent = 'Saving…';

  const activeOrdered = panelOrder.filter((id) => enabledPanels.has(id));
  const payload = {
    osu: {
      username: els.username.value.trim(),
      mode: els.mode.value,
      autoDetectMode: els.autoMode.checked,
      clientId: els.clientId.value.trim(),
    },
    lazer: {
      logsPath: els.logsPath.value.trim() || 'auto',
    },
    tosu: {
      enabled: els.tosuEnabled.checked,
      url: els.tosuUrl.value.trim(),
    },
    overlay: {
      layout: els.layout.value,
      w: Number(els.w.value),
      h: Number(els.h.value),
      theme: els.theme.value,
      days: Number(els.days.value),
      glass: els.glass.value === 'true',
      accent: els.accent.value,
      accent2: els.accent2.value,
      radius: Number(els.radius.value),
      opacity: Number(els.opacity.value),
      compactWhenIdle: els.compactIdle.checked,
      showMods: els.showMods.checked,
      panels: activeOrdered.length > 0 ? activeOrdered : ['rank-graph'],
      order: panelOrder,
    },
  };

  if (els.clientSecret.value.trim()) {
    payload.osu.clientSecret = els.clientSecret.value.trim();
  }

  try {
    const updated = await apiPost('/api/config', payload);
    els.clientSecret.value = '';
    els.secretStatus.textContent = updated.hasClientSecret ? 'Set' : 'Not set';
    els.secretStatus.classList.toggle('is-set', Boolean(updated.hasClientSecret));
    els.saveStatus.textContent = 'Saved & synced live.';
    syncPreviewAndUrl();
  } catch (err) {
    els.saveStatus.textContent = err.message;
  }
});

async function copyTextWithFeedback(button, value, idleLabel) {
  try {
    await navigator.clipboard.writeText(value);
    button.textContent = 'Copied!';
    setTimeout(() => {
      button.textContent = idleLabel;
    }, 1400);
  } catch {
    els.streamlabsUrl.value = value;
    els.streamlabsUrl.select();
  }
}

els.btnCopy.addEventListener('click', () => {
  void copyTextWithFeedback(els.btnCopy, els.streamlabsUrl.value, 'Copy Streamlabs URL');
});

els.btnCopyNoHandcam.addEventListener('click', () => {
  const fallback = `${window.location.origin}/overlay/tracker?layout=slot&w=462&h=540`;
  void copyTextWithFeedback(
    els.btnCopyNoHandcam,
    serverUrls?.noHandcam || fallback,
    'Copy No-handcam URL (462×540)',
  );
});

els.btnCopyHandcam.addEventListener('click', () => {
  const fallback = `${window.location.origin}/overlay/tracker?layout=slot-compact&w=462&h=256`;
  void copyTextWithFeedback(
    els.btnCopyHandcam,
    serverUrls?.handcam || fallback,
    'Copy Handcam URL (462×256)',
  );
});

els.btnRefresh.addEventListener('click', async () => {
  await apiPost('/api/refresh');
  els.saveStatus.textContent = 'Refresh triggered.';
});

els.btnReset.addEventListener('click', async () => {
  await apiPost('/api/session/reset');
  els.saveStatus.textContent = 'Session reset.';
});

if (els.breakdownLink && els.companionLink) {
  const origin = window.location.origin;
  els.breakdownLink.href = `${origin}/breakdown.html`;
  els.companionLink.href = `${origin}/companion.html`;
}

loadInitialData();
watchActiveMode();
