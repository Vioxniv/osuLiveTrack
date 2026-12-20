const POLL_MS = 2000;

const EMPTY_COPY = {
  demo: 'Demo mode shows a sample next step and does not write plays.',
  'no-credentials': 'Add an osu! client secret on this machine to store plays.',
  'no-model': 'Add a model file on this machine to get a next step.',
  'no-plays': 'No stored plays for this ruleset yet.',
  waiting: 'Waiting for the next result.',
};

const RULESET_LABELS = {
  osu: 'osu!',
  taiko: 'osu!taiko',
  fruits: 'osu!catch',
  mania: 'osu!mania',
};

const rulesetEl = document.getElementById('olt-breakdown-ruleset');
const sentenceEl = document.getElementById('olt-breakdown-sentence');
const rowsEl = document.getElementById('olt-breakdown-rows');

let pollTimer = 0;

function rulesetLabel(ruleset) {
  return RULESET_LABELS[ruleset] || ruleset || '';
}

function formatAccuracy(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';
  return `${Math.round(value * 100) / 100}%`;
}

function sentenceFor(status, payloadSentence) {
  if (status === 'ready') {
    return typeof payloadSentence === 'string' ? payloadSentence : '';
  }
  if (status === 'waiting') {
    if (typeof payloadSentence === 'string' && payloadSentence.trim()) return payloadSentence;
    return EMPTY_COPY.waiting;
  }
  return EMPTY_COPY[status] || EMPTY_COPY.waiting;
}

function renderRow(play) {
  const row = document.createElement('article');
  row.className = 'olt-breakdown-row';

  const title = document.createElement('h2');
  title.className = 'olt-breakdown-map';
  title.textContent = typeof play.title === 'string' ? play.title : '';

  const difficulty = document.createElement('p');
  difficulty.className = 'olt-breakdown-diff';
  difficulty.textContent = typeof play.difficulty === 'string' ? play.difficulty : '';

  const meta = document.createElement('p');
  meta.className = 'olt-breakdown-meta';

  const grade = document.createElement('span');
  grade.className = 'olt-breakdown-grade';
  grade.textContent = typeof play.grade === 'string' ? play.grade : '';

  const accuracy = document.createElement('span');
  accuracy.className = 'olt-breakdown-accuracy';
  accuracy.textContent = formatAccuracy(play.accuracy);

  const mods = document.createElement('span');
  mods.className = 'olt-breakdown-mods';
  mods.textContent = Array.isArray(play.mods)
    ? play.mods.filter((mod) => typeof mod === 'string').join(', ')
    : '';

  const result = document.createElement('span');
  result.className = 'olt-breakdown-result';
  const passed = play.passed === true;
  result.dataset.result = passed ? 'pass' : 'fail';
  result.textContent = passed ? 'Pass' : 'Fail';

  meta.append(grade, accuracy, mods, result);
  row.append(title, difficulty, meta);
  return row;
}

function paint(payload) {
  const ruleset = typeof payload.ruleset === 'string' ? payload.ruleset : '';
  const status = payload.status;
  const sentence = sentenceFor(status, payload.sentence);
  const plays = Array.isArray(payload.plays) ? payload.plays : [];
  const fragment = document.createDocumentFragment();
  for (const play of plays) {
    if (play && typeof play === 'object') fragment.append(renderRow(play));
  }

  rulesetEl.textContent = rulesetLabel(ruleset);
  sentenceEl.textContent = sentence;
  rowsEl.replaceChildren(fragment);
}

async function poll() {
  try {
    const res = await fetch('/api/coach', { cache: 'no-store' });
    if (!res.ok) return;
    const payload = await res.json();
    paint(payload);
  } catch {
    // Keep the previous paint if the poll fails.
  }
}

function startPolling() {
  window.clearInterval(pollTimer);
  pollTimer = 0;
  if (document.visibilityState !== 'visible') return;
  pollTimer = window.setInterval(() => {
    void poll();
  }, POLL_MS);
}

document.addEventListener('visibilitychange', () => {
  startPolling();
  if (document.visibilityState === 'visible') void poll();
});

startPolling();
void poll();
