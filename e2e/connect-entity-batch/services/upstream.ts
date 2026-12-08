import http from 'node:http';
import { Opts } from '@e2e/opts';

/**
 * Records upstream HTTP for Connect entity `$batch` / `$this` e2e (Hive Gateway
 * and Apollo Router). GET /_requests returns the log; POST /_reset clears it.
 */
const opts = Opts(process.argv);

type Seen = {
  method: string;
  url: string;
  body: string | null;
};

const seen: Seen[] = [];

function readBody(req: http.IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on('end', () => {
      if (!chunks.length) {
        resolve(null);
        return;
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function productRows(ids: string[]): Array<{ id: string; name: string } | null> {
  return ids.map(id => {
    if (id === 'missing') {
      return null;
    }
    return { id, name: `n-${id}` };
  });
}

const server = http.createServer(async (req, res) => {
  const rawUrl = req.url || '/';
  const method = (req.method || 'GET').toUpperCase();

  if (method === 'GET' && rawUrl === '/_requests') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(seen));
    return;
  }
  if (method === 'POST' && rawUrl === '/_reset') {
    seen.length = 0;
    res.writeHead(204);
    res.end();
    return;
  }

  const body = method === 'GET' || method === 'HEAD' ? null : await readBody(req);
  seen.push({ method, url: rawUrl, body });

  const u = new URL(rawUrl, 'http://127.0.0.1');

  if (method === 'GET' && u.pathname === '/reviews-qp') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify([
        { id: 'r1', productId: '1' },
        { id: 'r2', productId: '2' },
        { id: 'r3', productId: '3' },
      ]),
    );
    return;
  }

  if (method === 'GET' && u.pathname === '/reviews-body') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify([
        { id: 'r1', productId: 'x' },
        { id: 'r2', productId: 'y' },
      ]),
    );
    return;
  }

  if (method === 'GET' && u.pathname === '/reviews-max') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify([
        { id: 'r1', productId: 'a' },
        { id: 'r2', productId: 'b' },
        { id: 'r3', productId: 'c' },
      ]),
    );
    return;
  }

  if (method === 'GET' && u.pathname === '/reviews-dup-null') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify([
        { id: 'r1', productId: '1' },
        { id: 'r2', productId: '1' },
        { id: 'r3', productId: 'missing' },
      ]),
    );
    return;
  }

  if (method === 'GET' && u.pathname === '/reviews-this') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify([
        { id: 'r1', productId: '1' },
        { id: 'r2', productId: '2' },
        { id: 'r3', productId: '3' },
      ]),
    );
    return;
  }

  if (method === 'GET' && u.pathname === '/products') {
    const ids = u.searchParams.getAll('id');
    const rows = productRows(ids).filter((row): row is { id: string; name: string } => row != null);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(rows));
    return;
  }

  if (method === 'POST' && u.pathname === '/products/batch') {
    let ids: string[] = [];
    try {
      const parsed = body ? JSON.parse(body) : {};
      if (Array.isArray(parsed?.ids)) {
        ids = parsed.ids.map(String);
      }
    } catch {
      ids = [];
    }
    const rows = productRows(ids).filter((row): row is { id: string; name: string } => row != null);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(rows));
    return;
  }

  const thisMatch = /^\/products-this\/([^/?#]+)/.exec(u.pathname);
  if (method === 'GET' && thisMatch) {
    const id = decodeURIComponent(thisMatch[1]);
    const row = productRows([id])[0];
    if (!row) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(row));
    return;
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: `no route for ${method} ${rawUrl}` }));
});

server.listen(opts.getServicePort('upstream'));
