import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import https from 'https';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocket } from 'ws';
import {
  buildProbeCandidates,
  normalizeSavedServer,
  DEFAULT_LOCAL_HOSTS,
  SCAN_PORT,
  HTTPS_SCAN_PORT
} from '../src/client/discoveryTargets.js';
import { setupWebSocketServer } from '../src/websocket.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

describe('discoveryTargets', () => {
  it('includes configured local hosts and ports', () => {
    assert.equal(SCAN_PORT, 8080);
    assert.equal(HTTPS_SCAN_PORT, 8081);
    assert.ok(DEFAULT_LOCAL_HOSTS.includes('192.168.1.106'));
    assert.ok(DEFAULT_LOCAL_HOSTS.includes('cachyos-x8664.local'));
  });

  it('builds HTTPS-first candidates with HTTP fallback for schemeless hosts', () => {
    assert.deepEqual(buildProbeCandidates('192.168.1.106'), [
      'https://192.168.1.106:8081',
      'http://192.168.1.106:8080'
    ]);
    assert.deepEqual(buildProbeCandidates('cachyos-x8664.local'), [
      'https://cachyos-x8664.local:8081',
      'http://cachyos-x8664.local:8080'
    ]);
    assert.deepEqual(buildProbeCandidates('localhost'), [
      'https://localhost:8081',
      'http://localhost:8080'
    ]);
  });

  it('upgrades legacy schemeless :8080 entries to probe HTTPS :8081 first', () => {
    assert.deepEqual(buildProbeCandidates('192.168.1.106:8080'), [
      'https://192.168.1.106:8081',
      'http://192.168.1.106:8080'
    ]);
  });

  it('honors explicit schemes directly', () => {
    assert.deepEqual(buildProbeCandidates('https://192.168.1.106:8081/'), [
      'https://192.168.1.106:8081'
    ]);
    assert.deepEqual(buildProbeCandidates('http://192.168.1.106:8080'), [
      'http://192.168.1.106:8080'
    ]);
  });

  it('handles explicit :8081 and IPv6 literals', () => {
    assert.deepEqual(buildProbeCandidates('cachyos-x8664.local:8081'), [
      'https://cachyos-x8664.local:8081',
      'http://cachyos-x8664.local:8081'
    ]);
    assert.deepEqual(buildProbeCandidates('[::1]'), [
      'https://[::1]:8081',
      'http://[::1]:8080'
    ]);
  });

  it('normalizes saved server URLs while preserving schemes', () => {
    assert.equal(normalizeSavedServer('https://cachyos-x8664.local:8081/'), 'https://cachyos-x8664.local:8081');
    assert.equal(normalizeSavedServer('http://192.168.1.106:8080/'), 'http://192.168.1.106:8080');
    assert.equal(normalizeSavedServer('192.168.1.106:8080'), '192.168.1.106:8080');
  });
});

describe('dual HTTP + HTTPS WebSocket server', () => {
  it('accepts WebSocket upgrades on both HTTP and HTTPS servers when certs exist', async (t) => {
    const certPath = path.join(rootDir, 'certs', 'cert.pem');
    const keyPath = path.join(rootDir, 'certs', 'key.pem');
    if (!fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
      t.skip('Local TLS certs not present');
      return;
    }

    const httpServer = http.createServer((req, res) => res.end('ok'));
    const httpsServer = https.createServer(
      { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) },
      (req, res) => res.end('ok')
    );

    const wss = setupWebSocketServer([httpServer, httpsServer]);

    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    await new Promise((resolve) => httpsServer.listen(0, '127.0.0.1', resolve));

    const httpPort = httpServer.address().port;
    const httpsPort = httpsServer.address().port;

    try {
      // Unauthenticated WS upgrade should return 401 when AUTH_PASSWORD is set, or open when disabled
      const probeWs = (wsEndpoint, extraOpts = {}) => new Promise((resolve) => {
        const client = new WebSocket(wsEndpoint, extraOpts);
        client.once('open', () => {
          client.close();
          resolve({ opened: true, statusCode: 101 });
        });
        client.once('unexpected-response', (_req, res) => {
          resolve({ opened: false, statusCode: res.statusCode });
        });
        client.once('error', (err) => {
          resolve({ opened: false, error: err.message });
        });
      });

      const httpRes = await probeWs(`ws://127.0.0.1:${httpPort}/ws`);
      const httpsRes = await probeWs(`wss://127.0.0.1:${httpsPort}/ws`, { rejectUnauthorized: false });

      assert.ok(httpRes.opened || httpRes.statusCode === 401, `Unexpected HTTP WS response: ${JSON.stringify(httpRes)}`);
      assert.ok(httpsRes.opened || httpsRes.statusCode === 401, `Unexpected HTTPS WS response: ${JSON.stringify(httpsRes)}`);
      assert.equal(httpRes.statusCode, httpsRes.statusCode);
    } finally {
      wss.close();
      await Promise.all([
        new Promise((resolve) => httpServer.close(resolve)),
        new Promise((resolve) => httpsServer.close(resolve))
      ]);
    }
  });
});
