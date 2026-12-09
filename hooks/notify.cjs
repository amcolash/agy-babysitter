#!/usr/bin/env node

const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

function getStoredAuthToken() {
  try {
    const configDir = process.env.XDG_CONFIG_HOME
      ? path.join(process.env.XDG_CONFIG_HOME, 'agy-babysitter')
      : path.join(os.homedir(), '.config', 'agy-babysitter');
    const tokensFile = path.join(configDir, 'auth-tokens.json');
    if (!fs.existsSync(tokensFile)) return null;
    const raw = fs.readFileSync(tokensFile, 'utf-8');
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.tokens) ? parsed.tokens : []);
    const now = Date.now();
    const valid = list.find(
      (entry) => entry && typeof entry.token === 'string' && entry.token.length > 0 && entry.expiresAt > now
    );
    return valid ? valid.token : null;
  } catch (e) {
    return null;
  }
}

let input = '';
process.stdin.setEncoding('utf-8');

process.stdin.on('data', (chunk) => {
  input += chunk;
});

process.stdin.on('end', () => {
  let payload = {};
  try {
    if (input && input.trim()) {
      payload = JSON.parse(input);
    }
  } catch (e) {
    // Ignore invalid JSON
  }

  const event = process.argv[2] || 'unknown';
  const workspacePath = payload.workspacePaths && payload.workspacePaths.length > 0 ? payload.workspacePaths[0] : (payload.cwd || null);

  const AUGMENTED_PATH = [
    process.env.HOME ? path.join(process.env.HOME, '.local/share/fnm') : '',
    process.env.HOME ? path.join(process.env.HOME, '.cargo/bin') : '',
    process.env.HOME ? path.join(process.env.HOME, '.local/bin') : '',
    '/home/linuxbrew/.linuxbrew/bin',
    '/usr/local/sbin',
    '/usr/local/bin',
    '/usr/sbin',
    '/usr/bin',
    '/sbin',
    '/bin',
    process.env.PATH || ''
  ].filter(Boolean).join(':');

  let sessionName = null;
  // 1. First priority: Query tmux for the specific pane running this hook (immune to stale shell env vars)
  if (process.env.TMUX_PANE) {
    try {
      const { execSync } = require('child_process');
      const out = execSync(`tmux display-message -p -t "${process.env.TMUX_PANE}" "#S"`, {
        encoding: 'utf-8',
        timeout: 1500,
        env: { ...process.env, PATH: AUGMENTED_PATH }
      });
      if (out && out.trim()) {
        sessionName = out.trim();
      }
    } catch (e) {}
  }

  // 2. Second priority: Query tmux directly if TMUX socket exists
  if (!sessionName && process.env.TMUX) {
    try {
      const { execSync } = require('child_process');
      const out = execSync('tmux display-message -p "#S"', {
        encoding: 'utf-8',
        timeout: 1500,
        env: { ...process.env, PATH: AUGMENTED_PATH }
      });
      if (out && out.trim()) {
        sessionName = out.trim();
      }
    } catch (e) {}
  }

  // 3. Third priority: Workspace path directory name
  if (!sessionName && workspacePath) {
    sessionName = path.basename(workspacePath);
  }

  // 4. Fallback to environment variables if nothing else succeeded
  if (!sessionName) {
    sessionName = process.env.AGY_SESSION_NAME || process.env.TMUX_SESSION_NAME || null;
  }

  const postData = JSON.stringify({
    event,
    session: sessionName,
    conversationId: payload.conversationId,
    workspacePath,
    toolCall: payload.toolCall ? payload.toolCall.name : null
  });

  const headers = {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(postData)
  };
  const authToken = getStoredAuthToken();
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`;
  }

  const req = http.request({
    hostname: '127.0.0.1',
    port: 8080,
    path: '/api/hook/notify',
    method: 'POST',
    timeout: 200,
    headers
  }, (res) => {
    // Consume response to free socket
    res.resume();
    res.on('end', () => {
      process.stdout.write('{}');
      process.exit(0);
    });
  });

  req.on('error', () => {
    // Graceful fallback when server is not running
    process.stdout.write('{}');
    process.exit(0);
  });

  req.on('timeout', () => {
    req.destroy();
    process.stdout.write('{}');
    process.exit(0);
  });

  req.write(postData);
  req.end();
});
