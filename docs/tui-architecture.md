# TUI Parsing Architecture & Slash Command Guide

How `agy-babysitter` captures, classifies, parses, and automates Antigravity CLI (`agy`) terminal UI screens — and how to safely fix or add slash commands.

## 1. Pipeline Overview

```
tmux pane
  └─ src/tui/capture.js      captureSessionPane() -> { raw, plain, rawLines, plainLines, parsedLines, meta, scrollback }
       └─ src/tui/ansi.js    stripAnsi(), parseAnsiLine() (16/256/truecolor + colon SGR, isRowHighlighted, isAllDim)
            └─ src/tui/regions.js     detectRegions() -> { statusBar, inputBox, overlayBox, body }
                 └─ src/tui/classifier.js  classifyScreen() -> mutually exclusive state
                      ├─ src/tui/quotaParser.js      (/quota)
                      ├─ src/tui/tasksParser.js      (/tasks list + output)
                      ├─ src/tui/resumeParser.js     (/resume)
                      ├─ src/tui/modelParser.js      (/model)
                      ├─ src/tui/agentsParser.js     (/agents)
                      ├─ src/tui/artifactsParser.js  (/artifact)
                      └─ src/sessionMonitor.js       (permission prompts + active thinking)
```

`src/tuiParser.js` is a thin facade that re-exports all parsers plus `isInputBoxEmpty()`, `hasCommandInInput()`, `hasActivePromptAtBottom()`, `extractStatusBarWorkspace()`, and `extractStatusBarModel()`.

## 2. Classifier Precedence (`src/tui/classifier.js`)

`classifyScreen(input)` returns **one** mutually-exclusive state:

1. `copy_mode` (`meta.inMode === true`)
2. `non_agy` (`meta.command` is not `agy`/`antigravity`/`node`)
3. `overlay_task_output`
4. `overlay_quota` *(never matches `/model`)*
5. `overlay_model` *(never matches `Models & Quota`)*
6. `overlay_agents` *(checked before `overlay_resume` so `enter Select / Toggle` does not collide)*
7. `overlay_artifacts`
8. `overlay_resume`
9. `overlay_tasks_list`
10. `permission_prompt`
11. `thinking` (active braille spinner up to 20 lines above `inputBox`)
12. `idle_prompt`
13. `unknown`

> **Important `agy 1.6.4` behavior**: Overlays render **below** the normal `> ────` input box (right above the status bar). When non-status-bar lines exist below `regions.inputBox.bottomDivider`, `classifyScreen()` scopes overlay checks strictly to those lines so chat history cannot false-trigger an overlay.

## 3. Safety & Automation Helpers

- **Per-session mutex (`src/tui/sessionLock.js`)**: `withSessionLock(sessionName, fn)` serializes all mutating `/api/sessions/:name/tui/*` requests so concurrent clicks, polling, and tab restores cannot interleave keystrokes.
- **Drift telemetry (`src/tui/drift.js`)**: `recordTuiDrift(kind, reason, context)` logs throttled `[TUI:Drift]` warnings and stores the last 50 events, exposed via auth-protected `GET /api/sessions/:name/tui/debug`.
- **Fail-closed guards (`src/routes/tui.js`)**:
  - `navigateToTaskInList`, `alignModelCursor`, and `resume/select` abort with `409` whenever `selectedIndex === -1`.
  - `POST /tui/close` only sends `Escape` when the overlay is confirmed open (`wasOpen === true`).
  - `isCommandPendingInInput()` scopes slash-command double-Enter checks strictly to `regions.inputBox`.
  - `model/select` re-captures and verifies `activeThinkingLevel` after `Left`/`Right` effort steps before pressing `Enter`.
  - `resume/select` disambiguates truncated titles with `findResumeSessionIndex()` and validates auto-rename names with `isValidAutoRenameDir()`.

## 4. Supported Slash Commands

| Command Menu Button | `agy` Command | `kind` | Classifier State | Parser Module | Client Modal |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Compact | `/compact` | *(one-shot)* | — | — | Confirm modal |
| Clear | `/clear` | *(one-shot)* | — | — | Confirm modal |
| Agents | `/agents` | `agents` | `overlay_agents` | `src/tui/agentsParser.js` | `src/client/agentsModal.js` |
| Artifacts | `/artifact` *(singular)* | `artifacts` | `overlay_artifacts` | `src/tui/artifactsParser.js` | `src/client/artifactsModal.js` |
| Model | `/model` | `model` | `overlay_model` | `src/tui/modelParser.js` | `src/client/modelModal.js` |
| Resume | `/resume` | `resume` | `overlay_resume` | `src/tui/resumeParser.js` | `src/client/resumeModal.js` |
| Quota | `/quota` | `quota` | `overlay_quota` | `src/tui/quotaParser.js` | `src/client/quotaModal.js` |
| Tasks | `/tasks` | `tasks` | `overlay_tasks_list` / `overlay_task_output` | `src/tui/tasksParser.js` | `src/client/tasksModal.js` |

## 5. Checklist: Adding a New Slash Command

1. **Probe the live command** in an isolated tmux session at desktop (`120x36`) and narrow mobile (`46x28`) widths to verify the exact command name, headers, rows, empty state, and footers.
2. **Add parser**: create `src/tui/<name>Parser.js` reusing `stripAnsi`, `hasRowHighlight`, `classifyScreen`, and `ensureCaptured`. Handle wrapped mobile lines and clipped right edges.
3. **Add classifier state**: add `overlay_<name>` in `src/tui/classifier.js` in the right precedence position (check against existing footers like `enter Select` / `esc Go Back`).
4. **Re-export in `src/tuiParser.js`**: export `is<Name>OverlayOpen` and `parse<Name>Pane`.
5. **Wire backend routes in `src/routes/tui.js`**: update `normalizeKind`, `isOverlayOpen`, `parseOverlay`, `getCommandForKind`, `/tui/status`, and `/tui/debug`.
6. **Add capture spec**: add the command to `OVERLAY_SPECS` in `scripts/capture-all-overlays.js`.
7. **Add frontend UI**:
   - Modal HTML in `index.html` + button in `#fab-commands-section`
   - `src/client/<name>Modal.js` (register with `registerTuiModal` in `src/client/tuiModals.js`)
   - Wire into `src/client/app.js` and `src/client/actions.js`
8. **Add tests**: create `test/tui-<name>.test.js` covering desktop, mobile 46-col, empty state, populated rows, and classifier mutual exclusivity.
9. **Verify & deploy**: run `npm run check && npm run deploy && npm run status`.

## 6. Testing & Updating After an `agy` Update

See [docs/tui-update-playbook.md](tui-update-playbook.md) for the fixture capture workflow (`npm run tui:capture` and `npm run tui:capture-all`).

Also note that `agy --help` exposes native structured subcommands (`agy models`, `agy usage`, `agy conversations`) which are good future candidates to replace remaining TUI scraping where appropriate.
