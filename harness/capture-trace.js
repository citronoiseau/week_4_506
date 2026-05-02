#!/usr/bin/env node
/**
 * Runs the app with HTTP instrumentation and the race harness, writing a single
 * chronological trace.txt at the repo root (ISO timestamps + [server]/[harness]).
 *
 *   npm run trace
 *   SAVE_COMMIT_DELAY_MS=400 npm run trace
 */

const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');
const readline = require('readline');

const ROOT = path.join(__dirname, '..');
const TRACE_PATH = path.join(ROOT, 'trace.txt');

/** Prefer env PORT; otherwise bind an ephemeral port so trace runs even if :3000 is busy. */
function pickPort() {
  if (process.env.PORT) {
    return Promise.resolve(String(process.env.PORT));
  }
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      try {
        const addr = s.address();
        const p = addr && typeof addr === 'object' ? addr.port : null;
        s.close(() => (p != null ? resolve(String(p)) : reject(new Error('no port'))));
      } catch (e) {
        reject(e);
      }
    });
    s.on('error', reject);
  });
}

function wallIso() {
  return new Date().toISOString();
}

function appendTrace(line) {
  fs.appendFileSync(TRACE_PATH, line, 'utf8');
  process.stdout.write(line);
}

/**
 * @param {import('stream').Readable | null} stream
 * @param {string} label
 * @param {(line: string) => void} [onLine]
 */
function wireStream(stream, label, onLine) {
  if (!stream) {
    return;
  }
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  rl.on('line', (line) => {
    appendTrace(`${wallIso()} [${label}] ${line}\n`);
    if (onLine) {
      onLine(line);
    }
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const port = await pickPort();

  const header =
    `# trace.txt — interleaved server instrumentation + harness (npm run trace)\n` +
    `# Generated: ${wallIso()}\n` +
    `# Server: INSTRUMENT_DRAFT_HTTP=1 SAVE_COMMIT_DELAY_MS=${process.env.SAVE_COMMIT_DELAY_MS || '300'} PORT=${port}\n` +
    `# Each line: ISO time [server|harness] … — compare timestamps and instrument logs (latestSubmittedDraft vs published).\n\n`;

  fs.writeFileSync(TRACE_PATH, header, 'utf8');
  process.stdout.write(header);

  let sawListen = false;
  const serverEnv = {
    ...process.env,
    INSTRUMENT_DRAFT_HTTP: '1',
    SAVE_COMMIT_DELAY_MS: process.env.SAVE_COMMIT_DELAY_MS || '300',
    PORT: port,
  };

  const server = spawn(process.execPath, [path.join(ROOT, 'app/server.js')], {
    cwd: ROOT,
    env: serverEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const ready = new Promise((resolve, reject) => {
    const check = (line) => {
      if (
        !sawListen &&
        (line.includes('Draft editor running') || line.includes('localhost'))
      ) {
        sawListen = true;
        resolve();
      }
    };
    wireStream(server.stdout, 'server', check);
    wireStream(server.stderr, 'server', check);
    server.on('exit', (code, sig) => {
      if (!sawListen) {
        reject(
          new Error(
            `server exited before listen (code=${code} signal=${sig}) — fix bind errors or port conflicts`,
          ),
        );
      }
    });
  });

  await Promise.race([ready, sleep(3000)]);
  if (!sawListen) {
    server.kill('SIGTERM');
    throw new Error('server did not become ready within 3s');
  }

  const harness = spawn(
    process.execPath,
    [path.join(ROOT, 'harness/race-harness.js'), '--delays', '0'],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        BASE_URL: `http://127.0.0.1:${port}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  wireStream(harness.stdout, 'harness');
  wireStream(harness.stderr, 'harness');

  const exitCode = await new Promise((resolve) => {
    harness.on('close', resolve);
  });

  server.kill('SIGTERM');
  await sleep(100);

  appendTrace(
    `\n${wallIso()} [capture-trace] done (harness exit ${exitCode})\n`,
  );

  if (exitCode !== 0) {
    process.exitCode = exitCode;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
