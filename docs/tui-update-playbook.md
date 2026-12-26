# TUI Parser Update & Testing Playbook

Whenever Antigravity (`agy`) updates its terminal UI — or when you encounter a parsing quirk on desktop or mobile — follow this workflow to capture a real pane snapshot, diagnose the drift, and lock in a permanent regression test.

## 1. Quick Commands

```bash
# Run all TUI parser & golden-fixture tests
npm test

# Syntax check + tests + Vite build check
npm run check

# List active tmux sessions with dimensions and foreground command
npm run tui:capture -- --list

# Capture a live tmux pane into test/fixtures/tui/<category>/<name>.*
npm run tui:capture -- <session> <category>/<name> --write-expected

# Check current agy-statusline quota cache (zero API cost)
npm run quota:check

# Save a quota baseline before a multi-agent batch, then run `npm run quota:check` to see deltas
npm run quota:check -- --set-baseline
```

## 2. Capturing Fixtures When `agy` Updates

1. Open the target view in a tmux session running `agy` (for example `/quota`, `/tasks`, `/resume`, `/model`, a permission prompt, or an idle/thinking prompt).
2. Capture the pane (read-only — never sends keys to the session):
   ```bash
   npm run tui:capture -- <session> <category>/<descriptive-name> --write-expected --notes "agy vX.Y desktop"
   ```
   This creates:
   - `test/fixtures/tui/<category>/<name>.ansi` — visible viewport with ANSI codes preserved (emails and home paths auto-redacted; pass `--no-redact` to disable).
   - `test/fixtures/tui/<category>/<name>.scrollback.ansi` — viewport + 40 lines of scrollback (pass `--scrollback 0` to skip).
   - `test/fixtures/tui/<category>/<name>.meta.json` — pane width/height, cursor position, copy-mode, alternate-screen flag, foreground command, and `agy --version`.
   - `test/fixtures/tui/<category>/<name>.expected.json` — draft expected output generated from the current parsers.
3. **Also capture a narrow mobile width (~42–50 cols)** for overlays or prompts that wrap on phones.

## 3. Fixing Drift & Locking In Regression Tests

1. Inspect `<name>.expected.json` and edit it to reflect the **true desired parse result** (removing `"_draft": true` and `"_note"`).
2. Run `npm test` — the new fixture is auto-discovered by `test/tui-baseline.test.js` and will fail with the exact field-level diff showing what broke.
3. Update the relevant parser module(s) until `npm test && npm run check` passes across **both** the new `agy` fixture and all older/mobile fixtures.
4. Deploy with `npm run deploy` and confirm `npm run status`.

## 4. Fixture Categories

Keep fixtures organized under `test/fixtures/tui/`:

- `idle/` — normal input prompt (empty, placeholder tips, typed text, tall multi-line drafts)
- `thinking/` — active braille spinner / thinking states
- `prompts/` — permission & confirmation dialogs (command, file edit diff, multi-choice, `[y/n]`)
- `quota/` — `/quota` overlay (desktop & mobile wrapped)
- `tasks/` — `/tasks` list overlay (running, stalled, completed, failed, title-keyword edge cases)
- `task-output/` — `/tasks` detail output view (with dashed separators, line ranges)
- `resume/` — `/resume` session picker (paginated, truncated titles, mobile widths)
- `model/` — `/model` picker & effort slider (rows mode & arrow-slider mode)
- `edge-cases/` — copy-mode, non-`agy` shell/editor, scrollback leakage, colon SGR
