#!/usr/bin/env node

import fs from 'fs';
import os from 'os';
import path from 'path';

const QUOTA_FILE = path.join(os.homedir(), '.config', 'agy-babysitter', 'quota.json');
const BASELINE_FILE = path.join(os.tmpdir(), 'agy-babysitter-quota-baseline.json');

function formatAge(updatedAt) {
  if (!updatedAt) return 'unknown';
  const sec = Math.max(0, Math.round((Date.now() - updatedAt) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s ago`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m ago`;
}

function fmtDelta(curr, prev) {
  if (typeof curr !== 'number' || typeof prev !== 'number') return '';
  const diff = curr - prev;
  const sign = diff >= 0 ? '+' : '';
  return ` (${sign}${diff.toFixed(2)}%)`;
}

function main() {
  const args = new Set(process.argv.slice(2));
  const jsonMode = args.has('--json');
  const setBaseline = args.has('--set-baseline');

  if (!fs.existsSync(QUOTA_FILE)) {
    console.error(`Quota file not found: ${QUOTA_FILE}`);
    process.exit(1);
  }

  let data;
  try {
    data = JSON.parse(fs.readFileSync(QUOTA_FILE, 'utf-8'));
  } catch (err) {
    console.error(`Failed to parse ${QUOTA_FILE}: ${err.message}`);
    process.exit(1);
  }

  if (setBaseline) {
    fs.writeFileSync(BASELINE_FILE, JSON.stringify(data, null, 2) + '\n', 'utf-8');
  }

  let baseline = null;
  if (!setBaseline && fs.existsSync(BASELINE_FILE)) {
    try {
      baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf-8'));
    } catch {}
  }

  if (jsonMode) {
    console.log(JSON.stringify({ current: data, baseline }, null, 2));
    return;
  }

  const q5 = data.quota5h?.usedPercentage;
  const q7 = data.quota7d?.usedPercentage;
  const b5 = baseline?.pool === data.pool ? baseline?.quota5h?.usedPercentage : null;
  const b7 = baseline?.pool === data.pool ? baseline?.quota7d?.usedPercentage : null;
  const daily = data.dailyLeft?.percentage;

  const parts = [
    `[Quota:${data.pool || 'unknown'}]`,
    `Model=${data.model || 'unknown'}`,
    `5h=${typeof q5 === 'number' ? q5.toFixed(2) + '%' : 'n/a'}${fmtDelta(q5, b5)} (${data.quota5h?.resetRelative || '?'})`,
    `7d=${typeof q7 === 'number' ? q7.toFixed(2) + '%' : 'n/a'}${fmtDelta(q7, b7)} (${data.quota7d?.resetRelative || '?'})`,
    `DailyLeft=${typeof daily === 'number' ? daily.toFixed(2) + '%' : 'n/a'}`,
    `Updated=${formatAge(data.updatedAt)}`
  ];

  console.log(parts.join(' | '));
  if (setBaseline) {
    console.log(`✓ Saved quota baseline to ${BASELINE_FILE}`);
  }
}

main();
