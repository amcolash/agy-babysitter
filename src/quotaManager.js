import fs from 'fs';
import path from 'path';
import os from 'os';

const QUOTA_CACHE_FILE = path.join(os.homedir(), '.config', 'agy-babysitter', 'quota.json');

let cachedQuota = null;
const quotaListeners = new Set();

export function formatRelativeTime(resetIso) {
  if (!resetIso || resetIso === 'null') return '';
  const targetEpoch = Math.floor(new Date(resetIso).getTime() / 1000);
  if (isNaN(targetEpoch)) return '';
  const nowEpoch = Math.floor(Date.now() / 1000);
  const diff = targetEpoch - nowEpoch;

  if (diff <= 0) return 'now';
  const days = Math.floor(diff / 86400);
  const hours = Math.floor((diff % 86400) / 3600);
  const mins = Math.floor((diff % 3600) / 60);

  if (days > 0) {
    return hours > 0 ? `in ${days}d ${hours}h` : `in ${days}d`;
  }
  if (hours > 0) {
    return mins > 0 ? `in ${hours}h ${mins}m` : `in ${hours}h`;
  }
  if (mins > 0) {
    return `in ${mins}m`;
  }
  return 'in <1m';
}

export function computeDailyLeft(quota7d, atTimestamp = Date.now()) {
  const remFraction = quota7d?.remainingFraction ?? (1 - (quota7d?.usedPercentage ?? 0) / 100);
  const resetIso = quota7d?.resetTime;
  if (!resetIso || typeof remFraction !== 'number') return null;

  const resetDt = new Date(resetIso);
  if (isNaN(resetDt.getTime())) return null;

  const startDt = new Date(resetDt.getTime() - 7 * 86400 * 1000);
  const nowDt = new Date(atTimestamp);

  const startDate = new Date(startDt.getFullYear(), startDt.getMonth(), startDt.getDate());
  const resetDate = new Date(resetDt.getFullYear(), resetDt.getMonth(), resetDt.getDate());
  const nowDate = new Date(nowDt.getFullYear(), nowDt.getMonth(), nowDt.getDate());

  let todayAllowance = 1.0;
  let accumBudget = 1.0;

  if (resetDt.getHours() === 0 && resetDt.getMinutes() === 0 && resetDt.getSeconds() === 0) {
    let dayNum = Math.round((nowDate.getTime() - startDate.getTime()) / 86400000) + 1;
    dayNum = Math.max(1, Math.min(7, dayNum));
    todayAllowance = 1.0;
    accumBudget = dayNum;
  } else {
    const startNextMidnight = new Date(startDt.getFullYear(), startDt.getMonth(), startDt.getDate() + 1);
    const day0Allowance = (startNextMidnight.getTime() - startDt.getTime()) / 86400000;

    const resetMidnight = new Date(resetDt.getFullYear(), resetDt.getMonth(), resetDt.getDate());
    const dayLastAllowance = (resetDt.getTime() - resetMidnight.getTime()) / 86400000;

    if (nowDt >= resetDt || nowDate.getTime() >= resetDate.getTime()) {
      todayAllowance = dayLastAllowance;
      accumBudget = 7.0;
    } else if (nowDate.getTime() <= startDate.getTime()) {
      todayAllowance = day0Allowance;
      accumBudget = day0Allowance;
    } else {
      const fullDaysPassed = Math.round((nowDate.getTime() - startDate.getTime()) / 86400000);
      todayAllowance = 1.0;
      accumBudget = Math.min(7.0, day0Allowance + fullDaysPassed * 1.0);
    }
  }

  const usedFraction = 1.0 - remFraction;
  const usedDays = usedFraction * 7.0;
  let dailyLeftDays = accumBudget - usedDays;
  const totalRemDays = remFraction * 7.0;
  if (dailyLeftDays > totalRemDays) {
    dailyLeftDays = totalRemDays;
  }
  let dailyPct;
  if (todayAllowance && todayAllowance > 0) {
    if (dailyLeftDays <= todayAllowance) {
      dailyPct = (dailyLeftDays / todayAllowance) * 100.0;
    } else {
      const rolloverDays = dailyLeftDays - todayAllowance;
      dailyPct = 100.0 + rolloverDays * 100.0;
    }
  } else {
    dailyPct = dailyLeftDays * 100.0;
  }
  dailyPct = Math.min(700.0, dailyPct);

  return {
    percentage: parseFloat(dailyPct.toFixed(2)),
    remainingDays: parseFloat(dailyLeftDays.toFixed(2)),
    todayAllowance: parseFloat(todayAllowance.toFixed(2))
  };
}

function mergeWindowQuota(currentWin, incomingWin, now = Date.now()) {
  if (!currentWin) return incomingWin;
  if (!incomingWin) return currentWin;

  const currRem = currentWin.remainingFraction ?? (1 - (currentWin.usedPercentage ?? 0) / 100);
  const incRem = incomingWin.remainingFraction ?? (1 - (incomingWin.usedPercentage ?? 0) / 100);
  const currReset = currentWin.resetTime ? new Date(currentWin.resetTime).getTime() : NaN;
  const incReset = incomingWin.resetTime ? new Date(incomingWin.resetTime).getTime() : NaN;

  // An unstarted/empty bucket (100% remaining) often reports a floating resetTime = now + window.
  // Never let an unstarted bucket overwrite an active bucket whose reset window hasn't expired,
  // and always let an active bucket replace an unstarted one.
  if (currRem >= 1 && incRem < 1) {
    return incomingWin;
  }
  if (currRem < 1 && incRem >= 1 && !isNaN(currReset) && currReset > now) {
    return currentWin;
  }

  const RESET_JITTER_MS = 60_000;
  if (!isNaN(incReset) && !isNaN(currReset)) {
    if (incReset - currReset > RESET_JITTER_MS) {
      return incomingWin;
    }
    if (currReset - incReset > RESET_JITTER_MS) {
      return currentWin;
    }
  }

  // Same cycle: prevent higher remaining / lower usage
  const remainingFraction = Math.min(currRem, incRem);
  const usedPct = Math.max(0, Math.min(100, (1 - remainingFraction) * 100));
  const resetTime = incomingWin.resetTime || currentWin.resetTime;
  return {
    usedPercentage: parseFloat(usedPct.toFixed(2)),
    remainingFraction,
    resetTime,
    resetRelative: formatRelativeTime(resetTime)
  };
}

export function mergeQuota(current, incoming) {
  if (!current) return incoming;
  if (!incoming) return current;

  const detectPool = (item) => {
    if (item?.pool) return item.pool;
    const id = `${item?.modelId || ''} ${item?.model || ''}`.toLowerCase();
    if (/argon/.test(id)) return 'gemini-argon';
    if (/claude|anthropic|gpt|oss|3p/.test(id)) return '3p';
    return 'gemini-flash';
  };

  const currentPool = detectPool(current);
  const incomingPool = detectPool(incoming);

  // If switching between different model pools (Gemini Flash vs Gemini Argon vs 3P), accept incoming
  if (currentPool !== incomingPool) {
    return incoming;
  }

  const now = Date.now();
  const result = {
    model: incoming.model || current.model || 'agy',
    modelId: incoming.modelId ?? current.modelId ?? '',
    pool: incoming.pool || current.pool || incomingPool,
    contextWindowUsed: incoming.contextWindowUsed ?? current.contextWindowUsed ?? null,
    dailyLeft: null,
    quota7d: mergeWindowQuota(current.quota7d, incoming.quota7d, now),
    quota5h: mergeWindowQuota(current.quota5h, incoming.quota5h, now),
    updatedAt: now
  };

  // Compute Daily Left dynamically from quota7d and current local calendar day
  if (result.quota7d) {
    const computedDaily = computeDailyLeft(result.quota7d, now);
    result.dailyLeft = computedDaily || incoming.dailyLeft || current.dailyLeft;
  } else {
    result.dailyLeft = incoming.dailyLeft || current.dailyLeft;
  }

  return result;
}

export function saveQuota(payload) {
  if (!payload || typeof payload !== 'object') return null;

  // Ignore raw unparsed hook payloads that do not contain pre-computed statusline fields
  if (!('dailyLeft' in payload) && !('quota7d' in payload) && !('quota5h' in payload)) {
    return cachedQuota;
  }

  const current = cachedQuota || getQuota();
  const nextQuota = mergeQuota(current, payload);

  cachedQuota = nextQuota;

  try {
    const dir = path.dirname(QUOTA_CACHE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(QUOTA_CACHE_FILE, JSON.stringify(cachedQuota, null, 2), 'utf-8');
  } catch (e) {}

  for (const listener of quotaListeners) {
    try {
      listener(cachedQuota);
    } catch (e) {}
  }

  return cachedQuota;
}

function refreshQuotaDerivedFields(data) {
  if (!data) return data;
  if (data.quota5h?.resetTime) {
    data.quota5h.resetRelative = formatRelativeTime(data.quota5h.resetTime);
  }
  if (data.quota7d?.resetTime) {
    data.quota7d.resetRelative = formatRelativeTime(data.quota7d.resetTime);
    const computedDaily = computeDailyLeft(data.quota7d, Date.now());
    if (computedDaily) {
      data.dailyLeft = computedDaily;
    }
  }
  return data;
}

export function getQuota() {
  if (cachedQuota) {
    return refreshQuotaDerivedFields(cachedQuota);
  }
  try {
    if (fs.existsSync(QUOTA_CACHE_FILE)) {
      const data = JSON.parse(fs.readFileSync(QUOTA_CACHE_FILE, 'utf-8'));
      cachedQuota = refreshQuotaDerivedFields(data);
      return cachedQuota;
    }
  } catch (e) {}
  return null;
}

export function onQuotaChange(listener) {
  quotaListeners.add(listener);
  return () => quotaListeners.delete(listener);
}

export default {
  mergeQuota,
  saveQuota,
  getQuota,
  onQuotaChange,
  formatRelativeTime
};
