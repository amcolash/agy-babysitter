#!/usr/bin/env node

/**
 * Programmatically opens and captures agy TUI overlays (/quota, /model, /resume, /tasks)
 * across desktop and narrow mobile viewports inside an isolated temporary tmux session.
 *
 * Usage:
 *   npm run tui:capture-all
 *   npm run tui:capture-all -- --overlays quota,model,resume,tasks --sizes 120x36,46x28
 *   npm run tui:capture-all -- --keep-session
 */

import { execFileSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { AUGMENTED_PATH } from '../src/config.js';
import { captureSessionPane } from '../src/tui/capture.js';
import { classifyScreen } from '../src/tui/classifier.js';
import {
  parseQuotaPane,
  parseModelPane,
  parseResumePane,
  parseTasksPane,
  parseAgentsPane,
  parseArtifactsPane
} from '../src/tuiParser.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const CAPTURE_SCRIPT = path.join(__dirname, 'capture-tui-fixture.js');

const EXEC_OPTS = {
  encoding: 'utf-8',
  timeout: 6000,
  env: { ...process.env, PATH: AUGMENTED_PATH }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const OVERLAY_SPECS = {
  quota: { cmd: '/quota', expectedState: 'overlay_quota', category: 'quota', parse: parseQuotaPane },
  model: { cmd: '/model', expectedState: 'overlay_model', category: 'model', parse: parseModelPane },
  resume: { cmd: '/resume', expectedState: 'overlay_resume', category: 'resume', parse: parseResumePane },
  tasks: { cmd: '/tasks', expectedState: 'overlay_tasks_list', category: 'tasks', parse: parseTasksPane },
  agents: { cmd: '/agents', expectedState: 'overlay_agents', category: 'agents', parse: parseAgentsPane },
  artifact: { cmd: '/artifact', expectedState: 'overlay_artifacts', category: 'artifacts', parse: parseArtifactsPane }
};

function parseArgs(argv) {
  const opts = {
    session: 'agy-tui-probe',
    overlays: ['quota', 'model', 'resume', 'tasks', 'agents', 'artifact'],
    sizes: [
      { label: 'desktop-120x36', w: 120, h: 36 },
      { label: 'mobile-46x28', w: 46, h: 28 }
    ],
    keepSession: false,
    writeExpected: false
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--session' && argv[i + 1]) {
      opts.session = argv[++i];
    } else if (a === '--overlays' && argv[i + 1]) {
      opts.overlays = argv[++i]
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s) => OVERLAY_SPECS[s]);
    } else if (a === '--sizes' && argv[i + 1]) {
      opts.sizes = argv[++i]
        .split(',')
        .map((s) => {
          const m = s.trim().match(/^(\d+)x(\d+)$/i);
          if (!m) return null;
          const w = parseInt(m[1], 10);
          const h = parseInt(m[2], 10);
          return { label: `${w < 70 ? 'mobile' : 'desktop'}-${w}x${h}`, w, h };
        })
        .filter(Boolean);
    } else if (a === '--keep-session') {
      opts.keepSession = true;
    } else if (a === '--write-expected') {
      opts.writeExpected = true;
    } else if (a === '--help' || a === '-h') {
      console.log(`Usage: npm run tui:capture-all -- [options]
Options:
  --session <name>       Temp tmux session name (default: agy-tui-probe)
  --overlays <list>      Comma-separated: quota,model,resume,tasks (default: all)
  --sizes <list>         Comma-separated WxH (default: 120x36,46x28)
  --write-expected       Also generate draft .expected.json files
  --keep-session         Do not kill the temp session when finished`);
      process.exit(0);
    }
  }
  return opts;
}

function tmux(...args) {
  return execFileSync('tmux', args, EXEC_OPTS);
}

function hasTmuxSession(name) {
  try {
    tmux('has-session', '-t', `=${name}`);
    return true;
  } catch {
    return false;
  }
}

async function waitForState(session, predicate, timeoutMs = 8000, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  let lastCaptured = null;
  let lastCls = null;
  while (Date.now() < deadline) {
    lastCaptured = await captureSessionPane(session);
    lastCls = classifyScreen(lastCaptured);
    if (predicate(lastCls, lastCaptured)) {
      return { ok: true, captured: lastCaptured, cls: lastCls };
    }
    await sleep(intervalMs);
  }
  return { ok: false, captured: lastCaptured, cls: lastCls };
}

function saveFixture(session, relPath, writeExpected, notes) {
  const args = [CAPTURE_SCRIPT, session, relPath, '--scrollback', '0', '--notes', notes];
  if (writeExpected) args.push('--write-expected');
  execFileSync('node', args, EXEC_OPTS);
}

function summarizeParsed(kind, parsed) {
  if (!parsed) return 'none';
  if (kind === 'quota') return `items=${parsed.items?.length ?? 0}`;
  if (kind === 'model') return `models=${parsed.models?.length ?? 0}, effort=${parsed.activeThinkingLevel || 'none'}`;
  if (kind === 'resume') return `sessions=${parsed.sessions?.length ?? 0}, page=${parsed.pageInfo ? `${parsed.pageInfo.start}-${parsed.pageInfo.end}/${parsed.pageInfo.total}` : 'none'}`;
  if (kind === 'tasks') return `tasks=${parsed.tasks?.length ?? 0}, empty=${Boolean(parsed.emptyMessage)}`;
  if (kind === 'agents') return `agents=${parsed.agents?.length ?? 0}, selected=${parsed.selectedIndex}`;
  if (kind === 'artifact') return `artifacts=${parsed.artifacts?.length ?? 0}, empty=${Boolean(parsed.emptyMessage)}`;
  return 'ok';
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const target = `=${opts.session}:`;
  let agyVersion = 'unknown';
  try {
    agyVersion = execFileSync('agy', ['--version'], EXEC_OPTS).trim();
  } catch {}

  const created = !hasTmuxSession(opts.session);
  if (created) {
    console.log(`Creating isolated probe session '${opts.session}' running agy...`);
    tmux('new-session', '-d', '-s', opts.session, '-x', '120', '-y', '36', '-c', REPO_ROOT, 'agy');
  }

  const results = [];

  try {
    const ready = await waitForState(opts.session, (cls) => cls.state === 'idle_prompt', 12000, 200);
    if (!ready.ok) {
      throw new Error(`Timed out waiting for idle_prompt in '${opts.session}' (last state: ${ready.cls?.state})`);
    }
    console.log(`✓ Probe session '${opts.session}' ready (agy ${agyVersion})`);

    for (const size of opts.sizes) {
      console.log(`\n=== Viewport: ${size.label} ===`);
      tmux('resize-window', '-t', target, '-x', String(size.w), '-y', String(size.h));
      await sleep(350);

      // Capture idle prompt at this viewport
      saveFixture(
        opts.session,
        `idle/live-${agyVersion}-${size.label}`,
        opts.writeExpected,
        `Auto-captured agy ${agyVersion} idle prompt at ${size.w}x${size.h}`
      );
      results.push({ viewport: size.label, overlay: 'idle', ok: true, detail: 'captured' });

      for (const name of opts.overlays) {
        const spec = OVERLAY_SPECS[name];
        tmux('send-keys', '-t', target, '-l', spec.cmd);
        await sleep(120);
        tmux('send-keys', '-t', target, 'Enter');

        // Give autocomplete a brief chance, only send second Enter if still in input box
        let opened = await waitForState(
          opts.session,
          (cls) => cls.state === spec.expectedState,
          1200,
          120
        );
        if (!opened.ok) {
          const checkCap = await captureSessionPane(opts.session);
          if (checkCap.plain.includes(spec.cmd) && classifyScreen(checkCap).state === 'idle_prompt') {
            tmux('send-keys', '-t', target, 'Enter');
          }
          opened = await waitForState(
            opts.session,
            (cls) => cls.state === spec.expectedState,
            3500,
            150
          );
        }

        // Wait briefly for async lists like /resume to finish populating
        await sleep(300);
        const cap = await captureSessionPane(opts.session);
        const cls = classifyScreen(cap);
        const parsed = spec.parse(cap);
        const rel = `${spec.category}/live-${agyVersion}-${size.label}`;
        saveFixture(
          opts.session,
          rel,
          opts.writeExpected,
          `Auto-captured agy ${agyVersion} ${spec.cmd} at ${size.w}x${size.h} (state=${cls.state})`
        );

        const detail = `state=${cls.state}, ${summarizeParsed(name, parsed)}`;
        results.push({ viewport: size.label, overlay: name, ok: cls.state === spec.expectedState, detail });
        console.log(`${cls.state === spec.expectedState ? '✓' : '⚠'} ${spec.cmd} @ ${size.label}: ${detail}`);

        // Close overlay cleanly
        tmux('send-keys', '-t', target, 'Escape');
        await waitForState(opts.session, (c) => c.state === 'idle_prompt', 2500, 120);
        await sleep(150);
      }
    }

    console.log('\n=== Capture Summary ===');
    for (const r of results) {
      console.log(`  ${r.ok ? 'PASS' : 'WARN'}  ${r.viewport.padEnd(16)} ${r.overlay.padEnd(8)} ${r.detail}`);
    }
  } finally {
    if (created && !opts.keepSession) {
      try {
        tmux('kill-session', '-t', `=${opts.session}`);
        console.log(`\n✓ Cleaned up probe session '${opts.session}'`);
      } catch {}
    }
  }
}

main().catch((err) => {
  console.error('capture-all-overlays failed:', err.message);
  process.exit(1);
});
