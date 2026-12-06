import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';

export async function startFixture(invalid) {
  const id = randomUUID();
  const servers = [];
  let redirectHits = 0;
  let readinessProbes = 0;
  function close() {
    for (const server of servers) {
      server.close();
      server.closeAllConnections();
    }
  }
  async function listen(handler) {
    const server = createServer((req, res) => {
      res.setHeader('X-Phase4-Fixture', id);
      res.setHeader('Cache-Control', 'no-store');
      handler(req, res);
    });
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return server.address().port;
  }
  try {
    const readyPort = await listen((req, res) => {
      if (req.url === '/health/ready') {
        // Admit a healthy fixture, then expose a broken dependency under load.
        const rbac = invalid && readinessProbes > 0 ? 'down' : 'up';
        readinessProbes++;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            service: 'api',
            status: 'ok',
            checks: { database: 'up', redis: 'up', storage: 'up', rbac },
          })
        );
      } else {
        res.writeHead(404).end();
      }
    });
    const edgePort = await listen((req, res) => {
      if (req.url === '/redirect-sink') {
        redirectHits++;
        return res.end('redirect followed');
      }
      switch (req.headers.host + req.url) {
        case 'console.test/_next/static/phase4.js':
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          return res.end('/* phase4 fixture asset */');
        case 'api.test/api/v1/example':
          if (invalid) res.setHeader('CDN-Cache-Control', 'public, max-age=60');
          return res.end('fixture api');
        case 'console.test/settings/shop':
          return res.end('fixture web');
        case 'console.test/api/admin/shops':
          if (invalid) return res.writeHead(302, { Location: '/redirect-sink' }).end();
          return res.end('fixture bridge');
        default:
          return res.writeHead(404).end();
      }
    });
    return { id, readyPort, edgePort, close, redirectHits: () => redirectHits };
  } catch (error) {
    close();
    throw error;
  }
}
