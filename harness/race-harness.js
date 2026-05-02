#!/usr/bin/env node
/**
 * Race-condition harness: drives POST /draft and POST /publish with controlled
 * delays so response ordering and stale publishes are visible in the trace.
 *
 * Start the app first, e.g.:
 *   SAVE_COMMIT_DELAY_MS=300 npm start
 *
 * Then:
 *   node harness/race-harness.js
 *   DELAY_BEFORE_PUBLISH_MS=150 node harness/race-harness.js
 *   node harness/race-harness.js --delays 0,50,100,400
 *
 * Capture interleaved server + client trace:
 *   npm run trace   → writes repo-root trace.txt (starts instrumented app + this harness)
 */

const { performance } = require('node:perf_hooks');

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(
  /\/$/,
  '',
);

/** @param {number} ms */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let t0 = performance.now();

function resetClock() {
  t0 = performance.now();
}

/** @param {string} msg */
function log(msg) {
  const elapsed = (performance.now() - t0).toFixed(3);
  process.stdout.write(`[t=${elapsed.padStart(10)}ms] ${msg}\n`);
}

/**
 * @param {string} method
 * @param {string} path
 * @param {object} [opts]
 * @param {object} [opts.jsonBody]
 */
async function request(method, path, opts = {}) {
  const label = opts.label || `${method} ${path}`;
  const start = performance.now();
  log(`${label} → sent`);

  const fetchOpts = { method };
  if (opts.jsonBody !== undefined) {
    fetchOpts.headers = { 'Content-Type': 'application/json' };
    fetchOpts.body = JSON.stringify(opts.jsonBody);
  }

  let res;
  let bodyText;
  try {
    res = await fetch(`${BASE_URL}${path}`, fetchOpts);
    bodyText = await res.text();
  } catch (err) {
    const dt = (performance.now() - start).toFixed(3);
    log(`${label} → ERROR after ${dt}ms: ${err.message}`);
    throw err;
  }

  const dt = (performance.now() - start).toFixed(3);
  let parsed;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    parsed = bodyText;
  }
  log(
    `${label} ← completed in ${dt}ms status=${res.status} body=${JSON.stringify(parsed)}`,
  );
  return { res, body: parsed, elapsedMs: parseFloat(dt) };
}

async function resetState() {
  await request('POST', '/reset', { label: 'POST /reset' });
}

/**
 * Reproduces the race: committed "draft A", then "draft B" in flight,
 * then /publish after an optional delay (simulates user clicking Publish
 * at different times relative to the slow save commit).
 *
 * @param {object} options
 * @param {number} [options.delayBeforePublishMs] wait after /draft B is *sent* before /publish
 */
async function runRaceScenario(options) {
  const delayBeforePublishMs = options.delayBeforePublishMs ?? 0;

  resetClock();
  log('--- scenario start ---');
  log(
    `parameters: delayBeforePublishMs=${delayBeforePublishMs} (set SAVE_COMMIT_DELAY_MS on server so commit finishes after this window to surface the bug)`,
  );

  await resetState();

  await request('POST', '/draft', {
    label: 'POST /draft (draft A)',
    jsonBody: { content: 'draft A' },
  });

  const saveBLabel = 'POST /draft (draft B)';
  log(`${saveBLabel} → sent (not awaiting yet)`);
  const saveBStart = performance.now();

  /** @type {{ body: unknown, status: number } | null} */
  let publishResult = null;
  /** @type {{ body: unknown, status: number } | null} */
  let saveBResult = null;
  /** Wall-clock ms when each HTTP response finished (for trace.txt ordering). */
  let saveBCompletedWallMs = null;
  let publishCompletedWallMs = null;

  const saveBPromise = (async () => {
    const res = await fetch(`${BASE_URL}/draft`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'draft B' }),
    });
    const text = await res.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
    saveBResult = { body: parsed, status: res.status };
    saveBCompletedWallMs = Date.now();
    log(
      `${saveBLabel} ← HTTP response completed at epochMs=${saveBCompletedWallMs} wallClock (relative ${(performance.now() - saveBStart).toFixed(3)}ms) status=${res.status} body=${JSON.stringify(parsed)}`,
    );
    return saveBResult;
  })();

  if (delayBeforePublishMs > 0) {
    log(`sleep ${delayBeforePublishMs}ms before publish`);
    await sleep(delayBeforePublishMs);
  }

  const publishLabel = 'POST /publish';
  log(`${publishLabel} → sent`);
  const publishStart = performance.now();

  const publishPromise = (async () => {
    const res = await fetch(`${BASE_URL}/publish`, { method: 'POST' });
    const text = await res.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
    publishResult = { body: parsed, status: res.status };
    publishCompletedWallMs = Date.now();
    log(
      `${publishLabel} ← HTTP response completed at epochMs=${publishCompletedWallMs} wallClock (relative ${(performance.now() - publishStart).toFixed(3)}ms) status=${res.status} body=${JSON.stringify(parsed)}`,
    );
    return publishResult;
  })();

  await Promise.all([saveBPromise, publishPromise]);

  const publishBody = publishResult && publishResult.body;
  const saveBBody = saveBResult && saveBResult.body;

  const published =
    publishBody && typeof publishBody === 'object'
      ? publishBody.published
      : undefined;
  const savedB =
    saveBBody && typeof saveBBody === 'object' ? saveBBody.saved : undefined;

  const publishResponseBeforeSaveB =
    publishCompletedWallMs != null &&
    saveBCompletedWallMs != null &&
    publishCompletedWallMs < saveBCompletedWallMs;

  log('--- ordering summary ---');
  log(
    `publish saw published="${published}" | draft B eventually saved="${savedB}"`,
  );
  log('--- trace reader summary (for trace.txt) ---');
  log(
    `Publish /publish HTTP response completed BEFORE /draft (draft B) HTTP response completed: ${publishResponseBeforeSaveB ? 'YES' : 'NO'}`,
  );
  if (publishResponseBeforeSaveB && published === 'draft B') {
    log(
      'Publish responded before draft-B HTTP completed, but published text is still draft B — server uses latest submitted save intent, not only committed storage.',
    );
  } else if (publishResponseBeforeSaveB) {
    log(
      'Publish ran while draft B was still in flight; if published is not draft B, the handler read stale committed state instead of latest save intent.',
    );
  }
  if (published === 'draft A' && savedB === 'draft B') {
    log(
      'Confirmed stale publish: published string is draft A (previous commit) while draft B save eventually succeeded.',
    );
  }
  if (published !== 'draft B') {
    log(
      '★ mismatch: publish did not pick up in-flight draft B (race / stale read)',
    );
  } else {
    log('publish matched draft B (correct latest draft regardless of HTTP completion order).');
  }
  log('--- scenario end ---\n');
}

function parseDelays(argv) {
  const delays = [];
  const dash = argv.indexOf('--delays');
  if (dash !== -1 && argv[dash + 1]) {
    delays.push(
      ...argv[dash + 1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => parseInt(s, 10)),
    );
  }
  return delays;
}

async function main() {
  const argv = process.argv.slice(2);
  const envDelay = parseInt(process.env.DELAY_BEFORE_PUBLISH_MS || '', 10);
  const hasEnv = !Number.isNaN(envDelay);

  let delays = parseDelays(argv);
  if (delays.length === 0) {
    delays = hasEnv ? [envDelay] : [0];
  }

  log(`BASE_URL=${BASE_URL}`);
  log(
    'Tip: match server SAVE_COMMIT_DELAY_MS (e.g. 300) so publish fires before B commits when delay is small.',
  );

  for (const d of delays) {
    if (Number.isNaN(d)) {
      console.error('Invalid delay in --delays');
      process.exitCode = 1;
      return;
    }
    await runRaceScenario({ delayBeforePublishMs: d });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
