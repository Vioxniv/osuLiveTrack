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

const FOCUSES = new Set(['aim', 'speed', 'accuracy', 'reading']);

const imageEl = document.getElementById('olt-companion-image');
const rulesetEl = document.getElementById('olt-companion-ruleset');
const accuracyEl = document.getElementById('olt-companion-accuracy');
const focusEl = document.getElementById('olt-companion-focus');
const sentenceEl = document.getElementById('olt-companion-sentence');

let pollTimer = 0;
let held = null;

function rulesetLabel(ruleset) {
  return RULESET_LABELS[ruleset] || ruleset || '';
}

function formatAccuracy(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';
  return `${Math.round(value * 100) / 100}%`;
}

function paintAccuracy(show, value) {
  if (show && typeof value === 'number' && Number.isFinite(value)) {
    accuracyEl.hidden = false;
    accuracyEl.textContent = formatAccuracy(value);
    return;
  }
  accuracyEl.hidden = true;
  accuracyEl.textContent = '';
}

function paint(payload) {
  const ruleset = typeof payload.ruleset === 'string' ? payload.ruleset : '';
  if (held && held.ruleset !== ruleset) held = null;

  let sentence = EMPTY_COPY.waiting;
  let accuracy = null;
  let showAccuracy = false;
  let focus = '';

  if (payload.status === 'ready') {
    sentence = typeof payload.sentence === 'string' ? payload.sentence : '';
    accuracy = typeof payload.accuracy === 'number' ? payload.accuracy : null;
    held = { ruleset, sentence, accuracy };
    showAccuracy = accuracy !== null;
    if (typeof payload.focus === 'string' && FOCUSES.has(payload.focus)) focus = payload.focus;
  } else if (payload.status === 'waiting') {
    if (held?.sentence) {
      sentence = held.sentence;
      accuracy = held.accuracy;
      showAccuracy = typeof accuracy === 'number';
    } else if (typeof payload.sentence === 'string' && payload.sentence.trim()) {
      sentence = payload.sentence;
      accuracy = typeof payload.accuracy === 'number' ? payload.accuracy : null;
      held = { ruleset, sentence, accuracy };
      showAccuracy = accuracy !== null;
    } else {
      sentence = EMPTY_COPY.waiting;
      showAccuracy = false;
    }
  } else {
    held = null;
    sentence = EMPTY_COPY[payload.status] || EMPTY_COPY.waiting;
    showAccuracy = false;
  }

  rulesetEl.textContent = rulesetLabel(ruleset);
  sentenceEl.textContent = sentence;
  paintAccuracy(showAccuracy, accuracy);
  if (focus) {
    focusEl.hidden = false;
    focusEl.textContent = focus;
  } else {
    focusEl.hidden = true;
    focusEl.textContent = '';
  }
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

imageEl.addEventListener('error', () => {
  imageEl.hidden = true;
});

document.addEventListener('visibilitychange', () => {
  startPolling();
  if (document.visibilityState === 'visible') void poll();
});

startPolling();
void poll();
