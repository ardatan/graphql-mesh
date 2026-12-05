import { createServer } from 'http';
import { createRouter, Response } from 'fets';
import { Opts } from '@e2e/opts';
import { fetch } from '@whatwg-node/fetch';
import { getLocalHostName } from '../../../packages/testing/getLocalHostName';

const opts = Opts(process.argv);

let todos = [];

type WaitUntilContext = { waitUntil(promise: Promise<unknown>): void };

const app = createRouter<WaitUntilContext>()
  .route({
    path: '/todos',
    method: 'GET',
    handler: () => Response.json(todos),
  })
  .route({
    path: '/todo',
    method: 'PUT',
    async handler(request, { waitUntil }) {
      const reqBody = await request.json();
      const todo = {
        id: todos.length.toString(),
        ...reqBody,
      };
      todos.push(todo);
      const port = opts.getPort(true);
      waitUntil(
        getLocalHostName(port).then(hostname =>
          fetch(`http://${hostname}:${port}/webhooks/todo_added`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(todo),
          })
            .then(res =>
              res.text().then(resText =>
                console.log('Webhook payload sent', {
                  status: res.status,
                  statusText: res.statusText,
                  body: resText,
                  headers: Object.fromEntries(res.headers.entries()),
                }),
              ),
            )
            .catch(err => console.error('Webhook payload failed', err)),
        ),
      );
      return Response.json(todo);
    },
  })
  .route({
    path: '/todo',
    method: 'PATCH',
    async handler(request, { waitUntil }) {
      const reqBody = await request.json();
      const todo = {
        ...todos[reqBody.id],
        ...reqBody,
      };
      todos[reqBody.id] = todo;
      const port = opts.getPort(true);
      waitUntil(
        getLocalHostName(port).then(hostname =>
          fetch(`http://${hostname}:${port}/webhooks/todo_updated`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(todo),
          })
            .then(res =>
              res.text().then(resText =>
                console.log('Webhook payload sent', {
                  status: res.status,
                  statusText: res.statusText,
                  body: resText,
                  headers: Object.fromEntries(res.headers.entries()),
                }),
              ),
            )
            .catch(err => console.error('Webhook payload failed', err)),
        ),
      );
      return Response.json(todo);
    },
  });

const port = opts.getServicePort('api', true);

createServer(app).listen(port, () => {
  console.log(`API service listening on http://localhost:${port}`);
});
