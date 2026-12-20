const VALID_LAYOUTS = new Set(['slot', 'slot-compact', 'wide', 'compact', 'minimal']);
const VALID_THEMES = new Set(['vidoxlabs', 'dark-glass', 'osu-pink', 'minimal-transparent']);
const VALID_PANELS = new Set(['now-playing', 'live', 'session', 'recent-best', 'rank-graph']);
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

function parseIntParam(raw, min, max) {
  if (raw === null || raw.trim() === '') return undefined;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min || num > max) return undefined;
  return num;
}

function parseFloatParam(raw, min, max) {
  if (raw === null || raw.trim() === '') return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < min || num > max) return undefined;
  return num;
}

function parseQueryOverrides() {
  const qs = new URLSearchParams(window.location.search);
  const path = window.location.pathname;
  const out = {};

  // Thin route presets for legacy /overlay/* URLs
  if (path === '/overlay/rank-graph') {
    out.panels = ['rank-graph'];
    out.w = 360;
    out.h = 220;
  } else if (path === '/overlay/now-playing') {
    out.panels = ['now-playing'];
    out.w = 360;
    out.h = 120;
  } else if (path === '/overlay/session') {
    out.panels = ['session'];
    out.w = 360;
    out.h = 110;
  } else if (path === '/overlay/full') {
    out.layout = 'slot';
  }

  const layout = qs.get('layout');
  if (layout && VALID_LAYOUTS.has(layout)) {
    out.layout = layout;
    if (layout === 'slot-compact' && !qs.has('w') && !qs.has('h')) {
      out.w = 462;
      out.h = 256;
    } else if (layout === 'wide' && !qs.has('w') && !qs.has('h')) {
      out.w = 640;
      out.h = 200;
    } else if (layout === 'compact' && !qs.has('w') && !qs.has('h')) {
      out.w = 360;
      out.h = 120;
    } else if (layout === 'minimal' && !qs.has('w') && !qs.has('h')) {
      out.w = 360;
      out.h = 56;
    }
  }

  const w = parseIntParam(qs.get('w'), 240, 1920);
  if (w !== undefined) out.w = w;
  const h = parseIntParam(qs.get('h'), 48, 1080);
  if (h !== undefined) out.h = h;
  const scale = parseFloatParam(qs.get('scale'), 0.25, 4);
  if (scale !== undefined) out.scale = scale;

  const theme = qs.get('theme');
  if (theme && VALID_THEMES.has(theme)) out.theme = theme;
  const accent = qs.get('accent');
  if (accent && HEX_RE.test(accent)) out.accent = accent;
  const accent2 = qs.get('accent2');
  if (accent2 && HEX_RE.test(accent2)) out.accent2 = accent2;

  const radius = parseIntParam(qs.get('radius'), 0, 32);
  if (radius !== undefined) out.radius = radius;
  const opacity = parseFloatParam(qs.get('opacity'), 0, 1);
  if (opacity !== undefined) out.opacity = opacity;

  if (qs.get('glass') === '0' || qs.get('glass') === 'false') out.glass = false;
  if (qs.get('glass') === '1' || qs.get('glass') === 'true') out.glass = true;

  const days = parseIntParam(qs.get('days'), 7, 30);
  if (days === 7 || days === 14 || days === 30) out.days = days;

  const panelsRaw = qs.get('panels');
  if (panelsRaw) {
    const parsed = [
      ...new Set(
        panelsRaw
          .split(',')
          .map((s) => s.trim())
          .filter((s) => VALID_PANELS.has(s)),
      ),
    ];
    if (parsed.length > 0) out.panels = parsed;
  }

  const orderRaw = qs.get('order');
  if (orderRaw) {
    const parsed = [
      ...new Set(
        orderRaw
          .split(',')
          .map((s) => s.trim())
          .filter((s) => VALID_PANELS.has(s)),
      ),
    ];
    if (parsed.length > 0) out.order = parsed;
  }

  const hideRaw = qs.get('hide');
  if (hideRaw) {
    out.hide = new Set(
      hideRaw
        .split(',')
        .map((s) => s.trim())
        .filter((s) => VALID_PANELS.has(s)),
    );
  }

  if (qs.get('hideStats') === '1' || qs.get('hideStats') === 'true') out.hideStats = true;
  if (qs.get('demo') === '1' || qs.get('demo') === 'true') out.demo = true;
  if (qs.get('debug') === '1' || qs.get('debug') === 'true') out.debug = true;
  if (qs.get('state') === 'offline' || qs.get('state') === 'stale')
    out.forceConnState = qs.get('state');

  const watchdogMs = parseIntParam(qs.get('watchdogMs'), 100, 120000);
  if (watchdogMs !== undefined) out.watchdogMs = watchdogMs;

  const fps = Number(qs.get('fps'));
  if (Number.isInteger(fps) && fps >= 10 && fps <= 60) out.fps = fps;

  return out;
}

const overrides = parseQueryOverrides();
const rootEl = document.getElementById('olt-root');
const shellEl = document.getElementById('olt-shell');
const badgesEl = document.getElementById('olt-status-badges');

const tweenMap = new Map();
let lastState = null;
let connStatus = 'connecting';
let eventSource = null;
let reconnectAttempt = 0;
let reconnectTimer = null;
let watchdogTimer = null;
let lastDeltaValues = { rank: null, pp: null };
let lastComboMilestone = 0;
let modeCueTimer = null;
let modeCue = null;

const MODE_LABELS = {
  osu: 'osu!standard',
  taiko: 'osu!taiko',
  fruits: 'osu!catch',
  mania: 'osu!mania',
};

// Short forms for tight spots (the rank line must fit the 462×256 handcam slot).
const MODE_SHORT_LABELS = { osu: 'osu!', taiko: 'taiko', fruits: 'catch', mania: 'mania' };

function modeLabel(mode) {
  return MODE_LABELS[mode] || String(mode || '');
}

function modeShortLabel(mode) {
  return MODE_SHORT_LABELS[mode] || String(mode || '');
}

/**
 * A ruleset switch replaces every per-mode number at once. Snap instead of tweening (a tween
 * from the osu! rank to the mania rank would read as a fake climb), skip gain/drop flashes,
 * and show a short cue so viewers know what changed.
 */
function handleModeSwitch(prevState, nextState) {
  if (!prevState || prevState.gameMode === nextState.gameMode) return;
  tweenMap.clear();
  lastDeltaValues = { rank: null, pp: null };
  lastComboMilestone = 0;
  modeCue = modeLabel(nextState.gameMode);
  shellEl.classList.remove('olt-mode-switch');
  void shellEl.offsetWidth; // restart the CSS animation
  shellEl.classList.add('olt-mode-switch');
  // Panels are re-created on every render, so drop the class once the fade has played.
  setTimeout(() => shellEl.classList.remove('olt-mode-switch'), 450);
  if (modeCueTimer) clearTimeout(modeCueTimer);
  modeCueTimer = setTimeout(() => {
    modeCue = null;
    renderBadges(lastState);
  }, 2600);
}

function fmtRank(rank, units = 'short') {
  if (rank === null || rank === undefined || !Number.isFinite(rank)) return '—';
  if (units === 'exact' || rank < 1000) return `#${Math.round(rank).toLocaleString('en-US')}`;
  if (rank >= 10000) return `${(rank / 1000).toFixed(1)}k`;
  return `#${Math.round(rank).toLocaleString('en-US')}`;
}

function fmtNum(val, decimals = 0, suffix = '') {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${Number(val).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}${suffix}`;
}

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function tweenNumber(key, target, renderFn, durationMs = 420) {
  if (target === null || target === undefined || !Number.isFinite(target)) {
    tweenMap.delete(key);
    renderFn(null);
    return;
  }

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const prev = tweenMap.get(key);
  if (reduced || prev === undefined || Math.abs(prev.value - target) < 0.01) {
    tweenMap.set(key, { value: target, raf: null });
    renderFn(target);
    return;
  }

  if (prev.raf) cancelAnimationFrame(prev.raf);
  const startVal = prev.value;
  const startTime = performance.now();
  const minFrameMs = 1000 / (overrides.fps || 60);
  let lastFrame = 0;

  const step = (now) => {
    if (now - lastFrame < minFrameMs && now - startTime < durationMs) {
      const raf = requestAnimationFrame(step);
      tweenMap.set(key, { value: startVal, raf });
      return;
    }
    lastFrame = now;
    const t = Math.min(1, (now - startTime) / durationMs);
    const eased = 1 - (1 - t) ** 3;
    const current = startVal + (target - startVal) * eased;
    renderFn(current);

    if (t < 1) {
      const raf = requestAnimationFrame(step);
      tweenMap.set(key, { value: current, raf });
    } else {
      tweenMap.set(key, { value: target, raf: null });
      renderFn(target);
    }
  };

  const raf = requestAnimationFrame(step);
  tweenMap.set(key, { value: startVal, raf });
}

function applyThemeAndSizing(displayConfig) {
  const cfg = { ...displayConfig, ...overrides };
  rootEl.dataset.theme = cfg.theme;
  rootEl.dataset.layout = cfg.layout;
  rootEl.dataset.glass = cfg.glass ? '1' : '0';
  rootEl.dataset.sessionDetail = sessionShowsLast(cfg.layout) ? 'full' : 'compact';

  rootEl.style.setProperty('--olt-w', String(cfg.w));
  rootEl.style.setProperty('--olt-h', String(cfg.h));
  rootEl.style.setProperty('--olt-scale', String(cfg.scale));
  rootEl.style.setProperty('--olt-accent', cfg.accent);
  rootEl.style.setProperty('--olt-accent-2', cfg.accent2);
  rootEl.style.setProperty('--olt-radius', `${cfg.radius}px`);
  rootEl.style.setProperty('--olt-opacity', String(cfg.opacity));
  return cfg;
}

function renderBadges(state) {
  const effectiveConn = overrides.forceConnState || connStatus;
  shellEl.dataset.conn = effectiveConn;
  const chips = [];

  if (effectiveConn === 'offline') {
    chips.push('<span class="olt-pill olt-pill--error">RECONNECTING…</span>');
  } else if (effectiveConn === 'stale') {
    chips.push('<span class="olt-pill olt-pill--warn">STALE</span>');
  } else if (effectiveConn === 'connecting') {
    chips.push('<span class="olt-pill olt-pill--info">CONNECTING</span>');
  } else if (state?.mode === 'demo' || overrides.demo) {
    const layout = rootEl.dataset.layout;
    const label =
      layout === 'slot' || layout === 'wide' ? 'Demo data — run setup to go live' : 'DEMO';
    chips.push(`<span class="olt-pill olt-pill--warn">${label}</span>`);
  }

  if (overrides.debug && state?.connection) {
    chips.push(
      `<span class="olt-pill">${esc(state.connection.apiStatus)} · ${esc(state.connection.logStatus)}</span>`,
    );
    if (state.connection.lastError) {
      chips.push(
        `<span class="olt-pill olt-pill--error">${esc(state.connection.lastError)}</span>`,
      );
    }
  }

  if (modeCue) {
    chips.unshift(`<span class="olt-pill olt-pill--info olt-mode-cue">→ ${esc(modeCue)}</span>`);
  }

  badgesEl.innerHTML = chips.join('');
}

function shouldShowLabel(index, total, days, isToday) {
  if (isToday || index === 0) return true;
  if (days <= 7) return true;
  if (days <= 14) return index % 2 === 0;
  return index % 6 === 0 || index === total - 1;
}

function renderRankGraph(state, cfg) {
  const days = cfg.days;
  const allBars = state.rankHistory?.bars ?? [];
  const bars = allBars.slice(-days);
  const delta =
    bars.length >= 2 ? bars[0].rank - bars[bars.length - 1].rank : (state.rankHistory?.delta ?? 0);
  const deltaClass = delta > 0 ? 'olt-pill--success' : delta < 0 ? 'olt-pill--error' : '';
  const deltaPrefix = delta > 0 ? '▲ ' : delta < 0 ? '▼ ' : '';
  const deltaText = delta === 0 ? '0' : `${deltaPrefix}${Math.abs(delta).toLocaleString('en-US')}`;

  const barCols = bars
    .map((bar, idx) => {
      const showVal = days <= 7 || bar.isToday || idx === 0;
      const valText = showVal ? fmtRank(bar.rank, cfg.units) : '';
      return `
        <div class="olt-bar-col ${bar.isToday ? 'is-today' : ''}">
          <span class="olt-bar-val olt-num">${esc(valText)}</span>
          <div class="olt-bar-track">
            <div class="olt-bar-fill" style="height:${bar.heightPct}%"></div>
          </div>
        </div>
      `;
    })
    .join('');

  const axisCols = bars
    .map((bar, idx) => {
      const showAxis = shouldShowLabel(idx, bars.length, days, bar.isToday);
      return `<span class="olt-axis-lbl olt-num ${bar.isToday ? 'is-today' : ''}">${showAxis ? esc(bar.label) : ''}</span>`;
    })
    .join('');

  return `
    <section class="olt-panel olt-panel--rank-graph" data-panel="rank-graph">
      <div class="olt-panel-head">
        <span class="olt-kicker">GLOBAL RANK · ${days}D</span>
        <span class="olt-pill ${deltaClass} olt-num">${esc(deltaText)} (${days}d)</span>
      </div>
      <div class="olt-rank-hero">
        <span id="olt-global-rank" class="olt-rank-main olt-num">#${fmtNum(state.profile.globalRank)}</span>
        <span id="olt-profile-pp" class="olt-rank-sub olt-num">${fmtNum(state.profile.pp, 0, ' pp')}<span class="olt-rank-mode"> · ${esc(modeShortLabel(state.gameMode))}</span></span>
      </div>
      <div class="olt-bars-wrap">${barCols || '<span class="olt-kicker">Waiting for rank history</span>'}</div>
      <div class="olt-bars-axis">${axisCols}</div>
    </section>
  `;
}

function renderNowPlaying(state, cfg) {
  const map = state.currentMap;
  const statusMap = {
    PLAYING: ['PLAYING', 'olt-pill--success'],
    BROWSING: ['BROWSING', 'olt-pill--warn'],
    RESULTS: ['RESULTS', 'olt-pill--info'],
    IDLE: ['IDLE', ''],
  };
  const [badgeLabel, badgeCls] = statusMap[state.screenState] || ['IDLE', ''];

  const coverHtml = map?.coverUrl
    ? `<img src="${esc(map.coverUrl)}" alt="" referrerpolicy="no-referrer" />`
    : `<span class="olt-cover-fallback">${esc(state.gameMode.toUpperCase())}</span>`;

  const modsHtml =
    cfg.showMods && map?.mods?.length
      ? map.mods.map((m) => `<span class="olt-mod-chip olt-num">${esc(m)}</span>`).join('')
      : '';

  const statsHtml =
    !cfg.hideStats && map
      ? `
        <div class="olt-np-stats olt-num">
          <span>★ ${map.stars !== null ? map.stars.toFixed(2) : '—'}</span>
          <span>${map.bpm !== null ? `${Math.round(map.bpm)} BPM` : '— BPM'}</span>
          <span>AR ${map.ar !== null ? map.ar.toFixed(1) : '—'}</span>
          <span>OD ${map.od !== null ? map.od.toFixed(1) : '—'}</span>
          ${modsHtml}
        </div>
      `
      : '';

  return `
    <section class="olt-panel olt-panel--now-playing" data-panel="now-playing">
      <div class="olt-np-body">
        <div class="olt-cover">${coverHtml}</div>
        <div class="olt-np-meta">
          <div class="olt-np-title-row">
            <div class="olt-np-title">${esc(map?.title || 'No beatmap active')}</div>
            <span class="olt-pill ${badgeCls}">${esc(badgeLabel)}</span>
          </div>
          <div class="olt-np-sub">${
            map ? `${esc(map.artist)} · ${esc(map.difficulty)}` : 'Launch osu!lazer to track maps'
          }</div>
          ${statsHtml}
        </div>
      </div>
    </section>
  `;
}

function renderLiveOrWhatIf(state, cfg) {
  const live = state.live;
  const whatIf = state.currentMap?.whatIf;
  const isLive = live?.active;
  const title = isLive ? 'LIVE PLAY' : 'WHAT-IF PP';
  const badge = isLive
    ? `<span class="olt-pill olt-pill--success">${esc(live.source.toUpperCase())}</span>`
    : '<span class="olt-pill">WHAT-IF</span>';

  if (isLive) {
    const comboPulse =
      live.combo && live.combo >= 100 && Math.floor(live.combo / 100) !== lastComboMilestone
        ? 'is-combo-pulse'
        : '';
    if (live.combo) lastComboMilestone = Math.floor(live.combo / 100);

    const hits = live.hits;
    const hitsLine =
      cfg.showHitCounts && hits
        ? `<div class="olt-hits-row olt-num">
             <span>300: ${hits.count300 ?? '—'} · 100: ${hits.count100 ?? '—'} · Miss: ${hits.countMiss ?? '—'}</span>
             <span>${live.progressPct !== null ? `${live.progressPct}%` : '—'}</span>
           </div>`
        : '';

    return `
      <section class="olt-panel olt-panel--live" data-panel="live">
        <div class="olt-panel-head">
          <span class="olt-kicker">${title}</span>
          ${badge}
        </div>
        <div class="olt-live-grid">
          <div class="olt-metric"><div class="olt-metric-lbl">ACC</div><div class="olt-metric-val olt-num">${fmtNum(live.accuracy, 2, '%')}</div></div>
          <div class="olt-metric"><div class="olt-metric-lbl">COMBO</div><div class="olt-metric-val olt-num ${comboPulse}">${live.combo !== null ? `${live.combo}x` : '—'}</div></div>
          <div class="olt-metric"><div class="olt-metric-lbl">PP</div><div class="olt-metric-val olt-num">${fmtNum(live.currentPp, 0)}</div></div>
          <div class="olt-metric"><div class="olt-metric-lbl">${cfg.showPpIfFc ? 'IF FC' : 'GRADE'}</div><div class="olt-metric-val olt-num">${cfg.showPpIfFc ? fmtNum(live.ppIfFc, 0) : esc(live.grade || '—')}</div></div>
        </div>
        ${hitsLine}
      </section>
    `;
  }

  return `
    <section class="olt-panel olt-panel--live" data-panel="live">
      <div class="olt-panel-head">
        <span class="olt-kicker">${title}</span>
        ${badge}
      </div>
      <div class="olt-live-grid">
        <div class="olt-metric"><div class="olt-metric-lbl">95%</div><div class="olt-metric-val olt-num">${fmtNum(whatIf?.acc95, 0, 'pp')}</div></div>
        <div class="olt-metric"><div class="olt-metric-lbl">98%</div><div class="olt-metric-val olt-num">${fmtNum(whatIf?.acc98, 0, 'pp')}</div></div>
        <div class="olt-metric"><div class="olt-metric-lbl">99%</div><div class="olt-metric-val olt-num">${fmtNum(whatIf?.acc99, 0, 'pp')}</div></div>
        <div class="olt-metric"><div class="olt-metric-lbl">SS</div><div class="olt-metric-val olt-num">${fmtNum(whatIf?.acc100, 0, 'pp')}</div></div>
      </div>
    </section>
  `;
}

function sessionShowsLast(layout) {
  return layout === 'slot' && window.location.pathname !== '/overlay/session';
}

function renderRankDelta(rankDelta) {
  if (rankDelta > 0) return `▲${fmtNum(rankDelta, 0)}`;
  if (rankDelta < 0) return `▼${fmtNum(Math.abs(rankDelta), 0)}`;
  return '0';
}

function renderSession(state, cfg) {
  const s = state.session;
  const last = state.lastPlay;
  const best = s.bestPlay;
  const rankDeltaStr = renderRankDelta(s.rankDelta);
  const rankColor =
    s.rankDelta > 0
      ? 'color:var(--olt-success)'
      : s.rankDelta < 0
        ? 'color:var(--olt-error)'
        : 'color:var(--olt-text-secondary)';
  const ppSign = s.ppDelta >= 0 ? '+' : '';

  const rankChanged = lastDeltaValues.rank !== null && lastDeltaValues.rank !== s.rankDelta;
  const ppChanged = lastDeltaValues.pp !== null && lastDeltaValues.pp !== s.ppDelta;
  const rankFlash = rankChanged
    ? s.rankDelta >= lastDeltaValues.rank
      ? 'is-flash-gain'
      : 'is-flash-drop'
    : '';
  const ppFlash = ppChanged
    ? s.ppDelta >= lastDeltaValues.pp
      ? 'is-flash-gain'
      : 'is-flash-drop'
    : '';
  lastDeltaValues = { rank: s.rankDelta, pp: s.ppDelta };

  const fromRank = s.startRank == null ? '—' : `#${fmtNum(s.startRank, 0)}`;
  const nowRank =
    state.profile.globalRank == null ? '—' : `#${fmtNum(state.profile.globalRank, 0)}`;
  const playLabel = s.playCount === 1 ? '1 play' : `${s.playCount} plays`;

  let bestName = '';
  if (best) {
    bestName = best.difficulty ? `${best.beatmapTitle} [${best.difficulty}]` : best.beatmapTitle;
  }
  const bestRow = best
    ? `
      <div class="olt-play-row">
        <span class="olt-kicker">BEST</span>
        <div class="olt-last-main">
          <span class="olt-grade">${esc(best.grade)}</span>
          <span class="olt-truncate">${esc(bestName)}</span>
        </div>
        <span class="olt-num olt-play-meta">${fmtNum(best.accuracy, 2, '%')} · ${fmtNum(best.pp, 0, 'pp')}</span>
      </div>
    `
    : `<div class="olt-play-row"><span class="olt-kicker">BEST</span><span class="olt-num">—</span></div>`;

  const lastRow = !sessionShowsLast(cfg.layout)
    ? ''
    : last
      ? `
      <div class="olt-last-row">
        <span class="olt-kicker">LAST</span>
        <div class="olt-last-main">
          <span class="olt-grade ${last.passed ? '' : 'is-fail'}">${esc(last.grade)}</span>
          <span class="olt-truncate">${esc(last.beatmapTitle)}</span>
        </div>
        <span class="olt-num olt-play-meta">${fmtNum(last.accuracy, 2, '%')} · ${fmtNum(last.pp, 0, 'pp')}</span>
      </div>
    `
      : `<div class="olt-last-row"><span class="olt-kicker">LAST</span><span class="olt-num">—</span></div>`;

  return `
    <section class="olt-panel olt-panel--session" data-panel="session">
      <div class="olt-panel-head olt-session-head">
        <span class="olt-kicker">THIS STREAM</span>
      </div>
      <div class="olt-race-hero olt-num">
        <span class="olt-race-num ${rankFlash}" style="${rankColor}">${esc(rankDeltaStr)}</span>
        <span class="olt-race-num ${ppFlash}">${ppSign}${fmtNum(s.ppDelta, 1)} pp</span>
      </div>
      <div class="olt-race-from olt-num">${esc(fromRank)} → ${esc(nowRank)} · ${esc(playLabel)}</div>
      ${bestRow}
      ${lastRow}
    </section>
  `;
}

function renderRecentBest(state) {
  const best = state.recentBest;
  return `
    <section class="olt-panel olt-panel--recent-best" data-panel="recent-best">
      <div class="olt-panel-head">
        <span class="olt-kicker">RECENT BEST</span>
        <span class="olt-pill olt-pill--info olt-num">${best ? fmtNum(best.pp, 0, 'pp') : '—'}</span>
      </div>
      <div class="olt-session-row">
        <span class="olt-truncate">${best ? esc(`${best.beatmapTitle} [${best.difficulty}]`) : '—'}</span>
        <span class="olt-num">${best ? fmtNum(best.accuracy, 2, '%') : '—'}</span>
      </div>
    </section>
  `;
}

function renderMinimal(state, cfg) {
  const mapText = state.currentMap ? `${state.currentMap.title}` : 'Idle';
  const rankDelta = state.rankHistory?.delta ?? 0;
  const deltaText =
    rankDelta > 0 ? `▲${rankDelta}` : rankDelta < 0 ? `▼${Math.abs(rankDelta)}` : '0';
  const deltaColor =
    rankDelta > 0
      ? 'var(--olt-success)'
      : rankDelta < 0
        ? 'var(--olt-error)'
        : 'var(--olt-text-secondary)';
  return `
    <section class="olt-panel">
      <span class="olt-num" style="font-weight:700">#${fmtNum(state.profile.globalRank)} <span data-role="minimal-delta" style="color:${deltaColor}">${esc(deltaText)}</span></span>
      <span class="olt-truncate" style="font-size:12px;color:var(--olt-text-secondary)">${esc(mapText)}</span>
      <span class="olt-pill olt-num">${cfg.days}d</span>
    </section>
  `;
}

function renderState(state) {
  handleModeSwitch(lastState, state);
  lastState = state;
  const cfg = applyThemeAndSizing(state.displayConfig);
  renderBadges(state);

  if (cfg.layout === 'minimal') {
    shellEl.innerHTML = renderMinimal(state, cfg);
    return;
  }

  const enabled = new Set(cfg.panels);
  if (overrides.hide) {
    for (const h of overrides.hide) enabled.delete(h);
  }
  if (cfg.compactWhenIdle && state.screenState === 'IDLE' && !state.lazerRunning) {
    enabled.delete('now-playing');
  }

  const ordered = [];
  for (const id of cfg.order) {
    if (enabled.has(id) && !ordered.includes(id)) ordered.push(id);
  }
  for (const id of enabled) {
    if (!ordered.includes(id)) ordered.push(id);
  }

  const html = ordered
    .map((panel) => {
      if (panel === 'rank-graph') return renderRankGraph(state, cfg);
      if (panel === 'now-playing') return renderNowPlaying(state, cfg);
      if (panel === 'live') return renderLiveOrWhatIf(state, cfg);
      if (panel === 'session') return renderSession(state, cfg);
      if (panel === 'recent-best') return renderRecentBest(state);
      return '';
    })
    .join('');

  shellEl.innerHTML = html;

  const rankEl = document.getElementById('olt-global-rank');
  if (rankEl && state.profile.globalRank !== null) {
    tweenNumber('globalRank', state.profile.globalRank, (val) => {
      rankEl.textContent = val === null ? '—' : `#${Math.round(val).toLocaleString('en-US')}`;
    });
  }
}

function resetWatchdog() {
  if (watchdogTimer) clearTimeout(watchdogTimer);
  const timeoutMs = overrides.watchdogMs || 35000;
  watchdogTimer = setTimeout(() => {
    connStatus = 'stale';
    renderBadges(lastState);
    scheduleReconnect();
  }, timeoutMs);
}

function scheduleReconnect() {
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
  if (reconnectTimer) return;
  const delay = Math.min(15000, 1000 * 2 ** reconnectAttempt) + Math.floor(Math.random() * 400);
  reconnectAttempt += 1;
  connStatus = 'offline';
  renderBadges(lastState);

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectSse();
  }, delay);
}

function connectSse() {
  const qs = overrides.demo ? '?demo=1' : '';
  eventSource = new EventSource(`/api/stream${qs}`);

  eventSource.addEventListener('open', () => {
    reconnectAttempt = 0;
    resetWatchdog();
  });

  eventSource.addEventListener('state', (ev) => {
    resetWatchdog();
    try {
      const parsed = JSON.parse(ev.data);
      connStatus = parsed.mode === 'demo' ? 'demo' : 'live';
      renderState(parsed);
    } catch {
      // Ignore malformed SSE frames
    }
  });

  eventSource.addEventListener('ping', () => {
    resetWatchdog();
    if (connStatus === 'stale' || connStatus === 'offline') {
      connStatus = lastState?.mode === 'demo' ? 'demo' : 'live';
      renderBadges(lastState);
    }
  });

  eventSource.onerror = () => {
    scheduleReconnect();
  };
}

// Initial fast snapshot before SSE handshake completes
fetch(`/api/state${overrides.demo ? '?demo=1' : ''}`)
  .then((r) => (r.ok ? r.json() : null))
  .then((data) => {
    if (data) {
      connStatus = data.mode === 'demo' ? 'demo' : 'live';
      renderState(data);
    }
  })
  .catch(() => {
    connStatus = 'offline';
    renderBadges(lastState);
  })
  .finally(() => {
    connectSse();
  });
