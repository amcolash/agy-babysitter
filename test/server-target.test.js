import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  isLocalhostTarget,
  normalizeServerUrl,
  getActiveServerUrl,
  setActiveServerUrl,
  getPreferredLocalServer,
  setPreferredLocalServer,
  setSkipAutoLocalForSession,
  isAutoLocalSkippedForSession,
  wsUrl
} from '../src/client/serverTarget.js';

const originalWindow = globalThis.window;
const originalLocalStorage = globalThis.localStorage;
const originalSessionStorage = globalThis.sessionStorage;

function createStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
}

function setEnv({ origin = 'http://localhost:8080', local = {}, session = {} } = {}) {
  const url = new URL(origin);
  globalThis.window = {
    location: {
      origin: url.origin,
      protocol: url.protocol,
      hostname: url.hostname,
      host: url.host
    }
  };
  globalThis.localStorage = createStorage(local);
  globalThis.sessionStorage = createStorage(session);
}

afterEach(() => {
  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;

  if (originalLocalStorage === undefined) delete globalThis.localStorage;
  else globalThis.localStorage = originalLocalStorage;

  if (originalSessionStorage === undefined) delete globalThis.sessionStorage;
  else globalThis.sessionStorage = originalSessionStorage;
});

describe('isLocalhostTarget', () => {
  it('returns true for same-origin localhost, 127.0.0.1, and ::1', () => {
    setEnv({ origin: 'http://localhost:8080' });
    assert.equal(isLocalhostTarget(), true);

    setEnv({ origin: 'http://127.0.0.1:8080' });
    assert.equal(isLocalhostTarget(), true);

    setEnv({ origin: 'http://[::1]:8080' });
    assert.equal(isLocalhostTarget(), true);
  });

  it('returns false for remote same-origin hosts', () => {
    setEnv({ origin: 'https://agy.example.com' });
    assert.equal(isLocalhostTarget(), false);

    setEnv({ origin: 'http://192.168.1.50:8080' });
    assert.equal(isLocalhostTarget(), false);
  });

  it('respects active custom server URL override', () => {
    setEnv({
      origin: 'https://agy.example.com',
      session: { agy_active_server_url: 'http://localhost:8080' }
    });
    assert.equal(isLocalhostTarget(), true);

    setEnv({
      origin: 'http://localhost:8080',
      local: { agy_active_server_url: 'https://remote.example.com' }
    });
    assert.equal(isLocalhostTarget(), false);
  });
});

describe('HTTPS local server targets', () => {
  it('defaults schemeless :8081 targets to https://', () => {
    setEnv({ origin: 'https://agy.example.com' });
    assert.equal(normalizeServerUrl('192.168.1.106:8081'), 'https://192.168.1.106:8081');
    assert.equal(normalizeServerUrl('cachyos-x8664.local:8081'), 'https://cachyos-x8664.local:8081');
    assert.equal(normalizeServerUrl('192.168.1.106:8080'), 'http://192.168.1.106:8080');
  });

  it('preserves HTTPS LAN targets on HTTPS origins and builds wss:// URLs', () => {
    setEnv({
      origin: 'https://agy.example.com',
      session: { agy_active_server_url: 'https://192.168.1.106:8081' }
    });
    assert.equal(getActiveServerUrl(), 'https://192.168.1.106:8081');
    assert.equal(wsUrl('/ws?session=main'), 'wss://192.168.1.106:8081/ws?session=main');
  });

  it('persists preferred local HTTPS server and rejects insecure LAN HTTP on HTTPS origin', () => {
    setEnv({ origin: 'https://agy.example.com' });
    setPreferredLocalServer('https://192.168.1.106:8081');
    assert.equal(getPreferredLocalServer(), 'https://192.168.1.106:8081');

    // Insecure LAN HTTP should not overwrite an HTTPS preference on an HTTPS origin
    setPreferredLocalServer('http://192.168.1.106:8080');
    assert.equal(getPreferredLocalServer(), 'https://192.168.1.106:8081');

    // Setting session skip flag does not clear the persisted preference
    setSkipAutoLocalForSession(true);
    assert.equal(isAutoLocalSkippedForSession(), true);
    assert.equal(getPreferredLocalServer(), 'https://192.168.1.106:8081');

    // Re-setting preferred local clears the session skip flag
    setPreferredLocalServer('https://cachyos-x8664.local:8081');
    assert.equal(isAutoLocalSkippedForSession(), false);
    assert.equal(getPreferredLocalServer(), 'https://cachyos-x8664.local:8081');

    // Clearing active server with sessionOnly clears any stale localStorage active URL too
    setActiveServerUrl('https://192.168.1.106:8081');
    setActiveServerUrl('https://cachyos-x8664.local:8081', { sessionOnly: true });
    assert.equal(globalThis.localStorage.getItem('agy_active_server_url'), null);
    assert.equal(getActiveServerUrl(), 'https://cachyos-x8664.local:8081');

    // Explicitly clearing preference removes it
    setPreferredLocalServer('');
    assert.equal(getPreferredLocalServer(), '');
  });
});
