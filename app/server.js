// Save-and-Publish Draft Editor
//
// This app has a known race condition between /draft and /publish.
// See README.md for the bug description and what you're being asked to do.

const express = require('express');
const path = require('path');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'static')));

// ---------------------------------------------------------------------------
// In-memory storage
// ---------------------------------------------------------------------------
// `currentDraft` is the last draft committed after SAVE_COMMIT_DELAY_MS (simulated storage).
// `latestSubmittedDraft` is updated synchronously on each valid POST /draft — the client's
// latest save intent, including while a commit is still pending — so /publish never reads stale intent.
// `publishedDraft` is what /publish has marked as live.
//
// In a real app these would live in a database. For this assignment, in-memory
// is fine — the bug is in the timing, not the storage.
let currentDraft = '';
let latestSubmittedDraft = '';
let publishedDraft = '';

// SAVE_COMMIT_DELAY_MS controls how long a /draft request takes to commit.
// In production this would represent database write latency, network latency,
// or any other delay between "request received" and "value updated."
//
// Set to 200ms by default to make the race condition reliably reproducible.
// Tests may override this via environment variable.
const SAVE_COMMIT_DELAY_MS = parseInt(process.env.SAVE_COMMIT_DELAY_MS || '200', 10);

// Code-under-test instrumentation: ENTRY/EXIT logs for POST /draft and /publish.
// Off by default; enable when debugging ordering (e.g. INSTRUMENT_DRAFT_HTTP=1 npm start).
const INSTRUMENT_DRAFT_HTTP =
  process.env.INSTRUMENT_DRAFT_HTTP === '1' ||
  process.env.INSTRUMENT_DRAFT_HTTP === 'true';

// ---------------------------------------------------------------------------
// Request instrumentation (harness triggers behavior; logs observe ordering)
// ---------------------------------------------------------------------------

function instrumentTimestamp() {
  return new Date().toISOString();
}

/**
 * @param {'ENTRY' | 'EXIT'} phase
 * @param {string} route
 * @param {unknown} payload — request body (shape logged as-is)
 * @param {Record<string, unknown>} [extra] — e.g. httpStatus, commitDelayMs, note
 */
function instrumentLog(phase, route, payload, extra = {}) {
  if (!INSTRUMENT_DRAFT_HTTP) {
    return;
  }
  const row = {
    phase,
    method: 'POST',
    route,
    payload,
    ...extra,
    currentDraft,
    latestSubmittedDraft,
    publishedDraft,
  };
  console.log(`[instrument] ${instrumentTimestamp()} ${JSON.stringify(row)}`);
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

// POST /draft — save the current draft text.
//
// Note the artificial delay: the draft is not committed to currentDraft
// until SAVE_COMMIT_DELAY_MS milliseconds after the request arrives.
app.post('/draft', (req, res) => {
  const { content } = req.body;

  if (typeof content !== 'string') {
    instrumentLog('ENTRY', '/draft', req.body, {
      commitDelayMs: SAVE_COMMIT_DELAY_MS,
    });
    instrumentLog('EXIT', '/draft', req.body, {
      httpStatus: 400,
      error: 'content must be a string',
    });
    return res.status(400).json({ error: 'content must be a string' });
  }

  // Latest client save intent (visible to /publish immediately; commit still delayed below).
  latestSubmittedDraft = content;

  instrumentLog('ENTRY', '/draft', req.body, {
    commitDelayMs: SAVE_COMMIT_DELAY_MS,
  });

  // Simulate write latency.
  setTimeout(() => {
    currentDraft = content;
    instrumentLog('EXIT', '/draft', { content }, {
      responseBody: { ok: true, saved: content },
    });
    res.json({ ok: true, saved: content });
  }, SAVE_COMMIT_DELAY_MS);
});

// POST /publish — mark the most recent save intent as live (see latestSubmittedDraft).
app.post('/publish', (req, res) => {
  instrumentLog('ENTRY', '/publish', req.body, {});
  publishedDraft = latestSubmittedDraft;
  instrumentLog('EXIT', '/publish', req.body, {
    responseBody: { ok: true, published: publishedDraft },
  });
  res.json({ ok: true, published: publishedDraft });
});

// GET /published — return the currently published draft.
app.get('/published', (req, res) => {
  res.json({ published: publishedDraft });
});

// GET /current — return the currently saved (committed) draft.
app.get('/current', (req, res) => {
  res.json({ current: currentDraft });
});

// Reset endpoint for tests.
app.post('/reset', (req, res) => {
  currentDraft = '';
  latestSubmittedDraft = '';
  publishedDraft = '';
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Server startup
// ---------------------------------------------------------------------------
const PORT = parseInt(process.env.PORT || '3000', 10);

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Draft editor running on http://localhost:${PORT}`);
    console.log(`SAVE_COMMIT_DELAY_MS = ${SAVE_COMMIT_DELAY_MS}`);
    if (INSTRUMENT_DRAFT_HTTP) {
      console.log('INSTRUMENT_DRAFT_HTTP — ENTRY/EXIT logs enabled for /draft and /publish');
    }
  });
}

module.exports = app;
