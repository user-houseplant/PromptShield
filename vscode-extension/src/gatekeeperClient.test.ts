import test from 'node:test';
import assert from 'node:assert/strict';
import http, { Server } from 'node:http';
import { GatekeeperClient } from './gatekeeperClient';

function startMockGatekeeper(port: number): Promise<{ server: Server; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', `http://localhost:${port}`);

      if (req.method === 'GET' && url.pathname === '/config') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          registry: '0x1234567890123456789012345678901234567890',
          projectId: '0x7f3a000000000000000000000000000000000000000000000000000000000000',
          demoAgent: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
        }));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/auth/nonce') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
          const parsed = JSON.parse(body);
          if (parsed.address) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ nonce: 'test-nonce-123', message: 'Sign in to PromptShield' }));
          } else {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Missing address' }));
          }
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/auth/verify') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
          const parsed = JSON.parse(body);
          if (parsed.signature === 'valid-sig') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ token: 'mock-jwt-token-xyz' }));
          } else {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Invalid signature' }));
          }
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/project') {
        const auth = req.headers.authorization;
        const projectId = url.searchParams.get('projectId');
        if (auth === 'Bearer mock-jwt-token-xyz' && projectId) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            projectName: 'PromptShield Demo',
            files: [
              { path: 'src/auth/login.ts', fileId: '0x1111', size: 1420 },
              { path: '.env', fileId: '0x4444', size: 1536 }
            ]
          }));
        } else {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Access denied' }));
        }
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    });

    server.listen(port, () => {
      resolve({
        server,
        close: () => new Promise<void>((resClose) => server.close(() => resClose())),
      });
    });
  });
}

test('GatekeeperClient — health check & offline fallback', async () => {
  const offlineClient = new GatekeeperClient('http://127.0.0.1:59999');
  const isHealthyOffline = await offlineClient.checkHealth();
  assert.equal(isHealthyOffline, false, 'Offline endpoint should return false');
});

test('GatekeeperClient — end-to-end HTTP API integration', async () => {
  const port = 9876;
  const mockServer = await startMockGatekeeper(port);
  const client = new GatekeeperClient(`http://127.0.0.1:${port}`);

  try {
    // 1. Health check
    const isHealthy = await client.checkHealth();
    assert.equal(isHealthy, true, 'Mock Gatekeeper should be healthy');

    // 2. Get Config
    const config = await client.getConfig();
    assert.equal(config.demoAgent, '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
    assert.equal(config.projectId, '0x7f3a000000000000000000000000000000000000000000000000000000000000');

    // 3. Get Nonce
    const nonceData = await client.getNonce('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
    assert.equal(nonceData.nonce, 'test-nonce-123');

    // 4. Verify Auth (valid signature)
    const token = await client.verifyAuth('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', 'test-nonce-123', 'valid-sig');
    assert.equal(token, 'mock-jwt-token-xyz');

    // 5. Verify Auth failure (invalid signature)
    await assert.rejects(
      async () => client.verifyAuth('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', 'test-nonce-123', 'bad-sig'),
      /Invalid signature/
    );

    // 6. Get Project Files
    const projectData = await client.getProject(config.projectId!, token);
    assert.equal(projectData.projectName, 'PromptShield Demo');
    assert.equal(projectData.files.length, 2);
    assert.equal(projectData.files[0].path, 'src/auth/login.ts');
    assert.equal(projectData.files[1].path, '.env');
  } finally {
    await mockServer.close();
  }
});
