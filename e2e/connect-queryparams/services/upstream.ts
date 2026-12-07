import http from 'node:http';
import { Opts } from '@e2e/opts';

/**
 * Records every request URL for Hive Gateway and Apollo Router queryParams e2e.
 * GET /_urls → JSON list of path+search strings; POST /_reset clears the list.
 */
const opts = Opts(process.argv);
const seen: string[] = [];

const server = http.createServer((req, res) => {
  const url = req.url || '/';
  if (req.method === 'GET' && url === '/_urls') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(seen));
    return;
  }
  if (req.method === 'POST' && url === '/_reset') {
    seen.length = 0;
    res.writeHead(204);
    res.end();
    return;
  }
  seen.push(url);
  res.writeHead(200, { 'content-type': 'application/json' });
  // Connectors selection expects a JSON array for list fields.
  res.end(JSON.stringify([{ name: 'ok' }]));
});

server.listen(opts.getServicePort('upstream'));
