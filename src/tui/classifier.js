import { buildCapturedFromRaw } from './capture.js';
import { detectRegions } from './regions.js';

const PROMPT_CARET_RE = /^[>›❯▶»](?:\s|$)/;
const TASK_STATUS_BAR_RE = /^[●○◉◎✓✗]\s+\[\d{1,2}:\d{2}(?::\d{2})?\]/;
const SPINNER_CHAR_RE = /[\u2800-\u28FF]/;
const AGY_COMMAND_RE = /(?:^|\/)(?:agy|antigravity|node)\b/i;

function isStatusBarLine(line) {
  const trimmed = (line || '').trim();
  if (!trimmed) return false;
  return (
    /Context:\s*\d+%/i.test(trimmed) ||
    /Quota\s+\d+[hd]\b/i.test(trimmed) ||
    /Daily\s+Left\b/i.test(trimmed)
  );
}

/**
 * Normalizes either a raw ANSI string or a captured pane object into the
 * standard captured format.
 * @param {string|Object} input
 * @returns {Object}
 */
export function ensureCaptured(input) {
  if (input && typeof input === 'object' && Array.isArray(input.plainLines)) {
    return input;
  }
  return buildCapturedFromRaw(typeof input === 'string' ? input : '');
}

/**
 * Checks whether a detected inputBox region has an active prompt caret on its
 * first non-empty line (and is not a background task status bar).
 * @param {Object|null} inputBox
 * @returns {boolean}
 */
export function hasPromptCaret(inputBox) {
  if (!inputBox || !Array.isArray(inputBox.lines) || inputBox.lines.length === 0) {
    return false;
  }
  const firstNonEmpty = inputBox.lines.find((l) => l && l.trim().length > 0);
  if (!firstNonEmpty) return false;
  const trimmed = firstNonEmpty.trim();
  if (TASK_STATUS_BAR_RE.test(trimmed)) return false;
  return PROMPT_CARET_RE.test(trimmed);
}

/**
 * Checks whether an active braille spinner appears in the region above the
 * input box (or above the status bar if no input box is present), within a
 * window of up to 20 lines so step checklists do not push it out of range.
 * @param {string|Object} input
 * @param {Object|null} [regions]
 * @returns {boolean}
 */
export function hasActiveSpinner(input, regions = null) {
  const captured = ensureCaptured(input);
  const regs = regions || detectRegions(captured);
  const plainLines = captured.plainLines || [];
  if (plainLines.length === 0) return false;

  let endIdx;
  if (regs.inputBox) {
    endIdx = regs.inputBox.topDivider - 1;
  } else if (regs.statusBar) {
    endIdx = regs.statusBar.start - 1;
  } else {
    endIdx = plainLines.length - 1;
  }

  if (endIdx < 0) return false;
  const startIdx = Math.max(0, endIdx - 19);

  for (let i = startIdx; i <= endIdx; i++) {
    const line = plainLines[i];
    if (!line || !line.trim()) continue;
    if (isStatusBarLine(line)) continue;
    if (TASK_STATUS_BAR_RE.test(line.trim())) continue;
    if (SPINNER_CHAR_RE.test(line)) {
      return true;
    }
  }

  return false;
}

function getNonStatusTailLines(plainLines, regions, maxLines = 60) {
  let end = regions.statusBar ? regions.statusBar.start : plainLines.length;
  while (end > 0 && !plainLines[end - 1].trim()) {
    end--;
  }
  const filtered = [];
  for (let i = Math.max(0, end - maxLines); i < end; i++) {
    if (!isStatusBarLine(plainLines[i])) {
      filtered.push(plainLines[i]);
    }
  }
  return filtered;
}

function matchesPermissionPrompt(lines) {
  const text = lines.join('\n');

  // Condition 1: Interactive choice prompt with navigation hint and numbered choices
  const hasNavCursor = /(?:↑\/↓|Navigate\s*·)/.test(text);
  const hasMenuChoices = /(?:^|\n)\s*(?:>|\s)\s*1\.\s+\S[\s\S]*?(?:^|\n)\s*(?:>|\s)\s*2\.\s+\S/m.test(text);
  if (hasNavCursor && hasMenuChoices) {
    return 'choice_prompt_with_nav_hint';
  }

  // Condition 2: Explicit permission question with yes/no choices
  const hasPermissionHeader = /(?:Requesting|Requires?)\s+permission|Run this command\?|Allow calling this tool\?|Allow access to|Do you want to (?:run|proceed|continue)/i.test(text);
  const hasYesChoice = /(?:(?:>|\s)\s*1\.\s*(?:Yes|Allow|Run)|\bYes,\s*(?:run|allow|proceed))\b/i.test(text);
  const hasNoChoice = /(?:(?:>|\s)\s*[23]\.\s*(?:No|Cancel|Reject|Deny)|\bNo,\s*cancel)\b/i.test(text);
  if (hasPermissionHeader && hasYesChoice && hasNoChoice) {
    return 'permission_header_with_yes_no';
  }

  // Condition 3: Generic [y/n] prompt at the last non-empty line
  let lastNonEmpty = '';
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i] && lines[i].trim()) {
      lastNonEmpty = lines[i].trim();
      break;
    }
  }
  if (lastNonEmpty && /(?:\[y\/n\]|\([yY]\/[nN]\)|\[[yY]\/[nN]\])\s*$/i.test(lastNonEmpty)) {
    return 'yn_prompt_suffix';
  }

  return null;
}

/**
 * Unified, mutually-exclusive screen classifier for captured agy tmux panes.
 * @param {string|Object} input - Captured pane object or raw ANSI string
 * @returns {{
 *   state: 'non_agy'|'copy_mode'|'overlay_quota'|'overlay_tasks_list'|'overlay_task_output'|'overlay_resume'|'overlay_model'|'permission_prompt'|'thinking'|'idle_prompt'|'unknown',
 *   confidence: number,
 *   reasons: string[],
 *   regions: ReturnType<typeof detectRegions>
 * }}
 */
export function classifyScreen(input) {
  const captured = ensureCaptured(input);
  const meta = captured.meta || null;
  const regions = detectRegions(captured);
  const plainLines = captured.plainLines || [];

  // 1. copy_mode
  if (meta?.inMode === true) {
    return {
      state: 'copy_mode',
      confidence: 1,
      reasons: ['meta.inMode is true'],
      regions
    };
  }

  // 2. non_agy
  const command = typeof meta?.command === 'string' ? meta.command.trim() : '';
  if (command && !AGY_COMMAND_RE.test(command)) {
    return {
      state: 'non_agy',
      confidence: 0.95,
      reasons: [`meta.command "${command}" does not match agy/node/antigravity`],
      regions
    };
  }

  const hasInputCaret = !regions.overlayBox && hasPromptCaret(regions.inputBox);
  const statusStart = regions.statusBar ? regions.statusBar.start : plainLines.length;
  const belowInputLines = [];
  if (hasInputCaret && regions.inputBox) {
    for (let i = regions.inputBox.bottomDivider + 1; i < statusStart; i++) {
      const l = plainLines[i];
      if (l && l.trim() && !isStatusBarLine(l)) {
        belowInputLines.push(l);
      }
    }
  }
  const hasOverlayBelowInput = belowInputLines.length > 0;
  const hasActivePrompt = hasInputCaret && !hasOverlayBelowInput;

  // Inspect overlays when either:
  // (a) no normal prompt box is active at the bottom, OR
  // (b) agy 1.6.4+ rendered an overlay *below* the normal prompt box (inspect only below-input lines so chat history cannot false-trigger!)
  if (!hasActivePrompt) {
    const scopeLines = hasOverlayBelowInput ? belowInputLines : null;
    const getScopedTail = (maxLines) =>
      scopeLines ? scopeLines.slice(-maxLines) : getNonStatusTailLines(plainLines, regions, maxLines);

    // 3. overlay_task_output
    const outputTail = getScopedTail(20).join('\n');
    const hasOutputFooter = /↑\/↓\s*scroll\s*·\s*pgup\/pgdown\s*page.*esc\s*back/i.test(outputTail);
    const hasLineRange = /\(\d+[–-]\d+\s+of\s+\d+\s+lines\)/i.test(outputTail);
    if (hasOutputFooter || (hasLineRange && /\besc\s+back\b/i.test(outputTail))) {
      return {
        state: 'overlay_task_output',
        confidence: 0.95,
        reasons: [hasOutputFooter ? 'task output scroll footer detected' : 'task output line range with esc back detected'],
        regions
      };
    }

    // 4. overlay_quota (never match /model)
    const quotaTail = getScopedTail(60).join('\n');
    const hasExplicitQuotaTitle = /(?:^|\n)[^\n]*(?:Models\s*&\s*Quota|Quota\s+Usage|Model\s+Quota|Usage\s*&\s*Quota|Rate\s+Limits?|Weekly\s+Limit\s+Remaining|5-Hour\s+Limit\s+Remaining|Five\s+Hour\s+Limit\s+Remaining|CLAUDE\s+AND\s+GPT\s+MODELS)\b/i.test(quotaTail);
    const hasGeminiModelsTitle = /(?:^|\n)[^\n]*GEMINI\s+MODELS\b/i.test(quotaTail);
    const hasQuotaMetrics = /(?:\d+(?:\.\d+)?%\s*(?:left|used|remaining)?|Quota\s+available|Refreshes?\s+in|\[[█▓▒░]{8,}\]\s*\d+(?:\.\d+)?)/i.test(quotaTail);
    const hasDismissHint = /(?:Esc|Escape|Enter|Press\s+any\s+key)\s*(?:to\s*)?(?:close|dismiss|cancel|back|exit)/i.test(quotaTail);
    if ((hasExplicitQuotaTitle && (hasQuotaMetrics || hasDismissHint)) || (hasGeminiModelsTitle && hasQuotaMetrics)) {
      return {
        state: 'overlay_quota',
        confidence: 0.95,
        reasons: [hasExplicitQuotaTitle ? 'explicit quota title and metrics/dismiss hint' : 'GEMINI MODELS header with quota metrics'],
        regions
      };
    }

    // 5. overlay_model (never match Models & Quota)
    const modelTail = getScopedTail(40).join('\n');
    const hasQuotaTitleInModelTail = /Models\s*&\s*Quota/i.test(modelTail);
    if (!hasQuotaTitleInModelTail) {
      const hasExplicitModelHeader = /(?:^|\n)\s*[╭┌│]?\s*(?:Select\s+Model|Choose\s+(?:a\s+)?Model|Model\s+Selection|Switch\s+Model|Models?\s*(?:&|and)\s*Thinking)\b/i.test(modelTail);
      const hasModelHint = /(?:↑\/↓|←\/→|Thinking|Effort|Reasoning|Enter\s+(?:to\s+)?(?:select|confirm)|Esc\s+(?:to\s+)?(?:close|dismiss|cancel|back)|Keyboard:)/i.test(modelTail);
      const hasEffortSlider = /(?:^|\n)[^\n]*\bEffort\b[^\n]*[●◉○◂▸]/i.test(modelTail) && /\bSelect\b/i.test(modelTail);
      if ((hasExplicitModelHeader && hasModelHint) || hasEffortSlider) {
        return {
          state: 'overlay_model',
          confidence: 0.95,
          reasons: [hasExplicitModelHeader ? 'explicit model picker header with hint' : 'effort slider with Select hint'],
          regions
        };
      }
    }

    // 5b. overlay_agents (check before overlay_resume so "enter Select / Toggle" + "esc Go Back" does not match resume)
    const agentsTail = getScopedTail(35).join('\n');
    const hasAgentsHeader = /(?:^|\n)\s*[╭┌│]?\s*(?:Available\s+Agents|Create\s+New\s+Agents|Active\s+Subagents)\b/i.test(agentsTail);
    const hasAgentsHint = /(?:Kill\s+Active\s+Subagent|Select\s*\/\s*Toggle|esc\s+Go\s+Back|No\s+(?:available|active)?\s*(?:agents|subagents))/i.test(agentsTail);
    if (hasAgentsHeader && hasAgentsHint) {
      return {
        state: 'overlay_agents',
        confidence: 0.95,
        reasons: ['agents header with navigation/action hint'],
        regions
      };
    }

    // 5c. overlay_artifacts
    const artifactsTail = getScopedTail(35).join('\n');
    const hasArtifactsHeader = /(?:^|\n)\s*[╭┌│]?\s*Artifacts(?:\s*\(\d+\))?\s*:?(?:\n|$)/im.test(artifactsTail);
    const hasArtifactsHint = /(?:p\s+preview|ctrl\+g\s+open\s+in\s+editor|No\s+artifacts\.?)/i.test(artifactsTail);
    if (hasArtifactsHeader && hasArtifactsHint) {
      return {
        state: 'overlay_artifacts',
        confidence: 0.95,
        reasons: ['artifacts header with preview/editor hint'],
        regions
      };
    }

    // 6. overlay_resume
    const resumeTail = getScopedTail(35).join('\n');
    const hasResumeFooter = /(?:Keyboard:\s*(?:↑\/↓\s+Navigate\s+)?.*?enter\s+Select(?!\s*\/\s*Toggle)|esc\s+Go\s+back|\[\d+-\d+\s+of\s+\d+\s+items\])/i.test(resumeTail);
    const hasResumeHeader = /(?:^|\n)\s*[╭┌│]?\s*(?:Resume\s+Session|Resume\s+Conversation|Select\s+(?:a\s+)?Session|Recent\s+Sessions|Conversations|Resume)\b/i.test(resumeTail);
    const hasResumeHint = /(?:↑\/↓|Enter\s+(?:to\s+)?(?:resume|select|open)|Esc\s+(?:to\s+)?(?:close|dismiss|cancel|back)|Press\s+Esc|No\s+(?:saved|previous|recent|resumable)?\s*(?:sessions|conversations))/i.test(resumeTail);
    if (hasResumeFooter || (hasResumeHeader && hasResumeHint)) {
      return {
        state: 'overlay_resume',
        confidence: 0.95,
        reasons: [hasResumeFooter ? 'resume pagination/keyboard footer detected' : 'resume header with hint'],
        regions
      };
    }

    // 7. overlay_tasks_list
    const tasksTail = getScopedTail(30).join('\n');
    const hasTasksHeader = /(?:^|\n)\s*[╭┌│]?\s*(?:Background Tasks|Running Tasks|Active Tasks|Tasks)\b/i.test(tasksTail);
    const hasTaskHint = /(?:↑\/↓|Esc\s+(?:to\s+)?(?:close|dismiss|back)|Press\s+Esc|\[K\]|\bK\s+(?:to\s+)?[Kk]ill|\bk\s+Kill\s+Task\b|No (?:active|running|background|open)?\s*tasks)/i.test(tasksTail);
    if (hasTasksHeader && hasTaskHint) {
      return {
        state: 'overlay_tasks_list',
        confidence: 0.95,
        reasons: ['tasks header with navigation/action hint'],
        regions
      };
    }

    // 8. permission_prompt (only when not idle_prompt)
    const visibleLinesAboveStatus = hasOverlayBelowInput
      ? belowInputLines
      : getNonStatusTailLines(plainLines, regions, plainLines.length);
    const permReason = matchesPermissionPrompt(visibleLinesAboveStatus);
    if (permReason) {
      return {
        state: 'permission_prompt',
        confidence: 0.9,
        reasons: [permReason],
        regions
      };
    }
  }

  // 9. thinking (active braille spinner above inputBox)
  if (hasActiveSpinner(captured, regions)) {
    return {
      state: 'thinking',
      confidence: 0.9,
      reasons: ['active braille spinner above input box'],
      regions
    };
  }

  // 10. idle_prompt
  if (hasActivePrompt) {
    return {
      state: 'idle_prompt',
      confidence: 0.95,
      reasons: ['input box detected with active prompt caret'],
      regions
    };
  }

  // 11. unknown
  return {
    state: 'unknown',
    confidence: 0,
    reasons: ['no matching screen pattern'],
    regions
  };
}
