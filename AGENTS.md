# Agent Guidelines for agy-babysitter

## Deployment Rule
- Whenever a code change, feature, or bugfix is completed, always re-deploy the changes by running:
  ```bash
  npm run deploy
  ```
- Verify that the systemd service is active and running cleanly with `npm run status`.

## Essential Commands
```bash
npm test                       # Node built-in test runner (test/**/*.test.js)
npm run check                  # node --check + npm test + Vite build check
npm run tui:capture -- --list  # List active tmux sessions with size & command
npm run tui:capture -- <session> <category>/<name> [--write-expected]
npm run tui:capture-all        # Isolated probe session capturing all overlays at desktop & mobile widths
npm run quota:check            # Read cached agy-statusline quota (zero API cost)
npm run hooks:install          # Install/refresh ~/.gemini/config/hooks.json
```

## Architecture Snapshot
- **Server** (`src/` → copied to `dist/server/` by `scripts/build-server.js`):
  - `server.js`, `websocket.js`, `tmuxManager.js`, `sessionMonitor.js`, `quotaManager.js`, `pushManager.js`
  - `routes/tui.js` — serialized `/api/sessions/:name/tui/*` endpoints + `GET /tui/debug`
  - `tuiParser.js` — facade re-exporting all modular parsers + input-box/status-bar helpers
  - `tui/` — `ansi.js`, `capture.js`, `regions.js`, `classifier.js`, `sessionLock.js`, `drift.js`, plus per-overlay parsers (`quotaParser.js`, `tasksParser.js`, `resumeParser.js`, `modelParser.js`, `agentsParser.js`, `artifactsParser.js`)
- **Client** (`src/client/` → bundled to `dist/client/` by Vite):
  - `app.js`, `actions.js` (2×4 FAB/desktop command grid), `tuiModals.js` (per-session modal state)
  - Per-command modals: `quotaModal.js`, `tasksModal.js`, `resumeModal.js`, `modelModal.js`, `agentsModal.js`, `artifactsModal.js`, `permissionModal.js`

## TUI Parsing & Automation Rules
- **Never scrape raw scrollback into overlay detectors**: use `captureSessionPane()` (`src/tui/capture.js`), which keeps visible viewport and optional scrollback separate and fetches tmux pane metadata (`width`, `height`, `inMode`, `alternateOn`, `command`).
- **Use `src/tui/ansi.js`**, never ad-hoc regexes, for `stripAnsi()` and row highlight detection (`hasRowHighlight()` / `isAllDim`).
- **No circular imports**: `src/tuiParser.js` and `src/sessionMonitor.js` both import from `src/tui/*` — never from each other's ANSI helpers.
- **Overlays can render *below* the `> ────` input box in `agy 1.6.4`**: `classifyScreen()` checks for non-status-bar lines below `regions.inputBox.bottomDivider` and scopes overlay checks to those lines.
- **Safety first in `src/routes/tui.js`**:
  - Wrap every mutating `/tui/*` route in `withSessionLock(sessionName, ...)`.
  - **Fail closed** (`409` + `recordTuiDrift()`) whenever `selectedIndex === -1` before sending `k`/`K`/`Enter`.
  - Only send `Escape` in `/tui/close` when `wasOpen === true` (never interrupt an active agent turn).
- **Hooks**: `scripts/install-hooks.sh` registers `PreInvocation`, `PostToolUse`, and `Stop`. Do **not** register `PreToolUse` returning `{}` (omitting `decision` defaults to `"allow"` in the Antigravity hook contract).
- **When `agy` updates its UI**: capture real fixtures with `npm run tui:capture` or `npm run tui:capture-all`, update the targeted parser in `src/tui/`, lock in a test under `test/`, and run `npm run check && npm run deploy`.

## Further Docs
- [docs/tui-architecture.md](docs/tui-architecture.md) — TUI pipeline, slash command table, API endpoints, and checklist for adding new commands
- [docs/tui-update-playbook.md](docs/tui-update-playbook.md) — Step-by-step fixture capture & drift-handling workflow
- [docs/notifications.md](docs/notifications.md) — Audio, browser, and Web Push notification routing
