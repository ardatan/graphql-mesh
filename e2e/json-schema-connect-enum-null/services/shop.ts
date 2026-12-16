import { createServer } from 'http';
import { createRouter, Response } from 'fets';
import { Opts } from '@e2e/opts';

const opts = Opts(process.argv);

/** Issue #10198 mock upstream responses (same keys as the issue `run.ts`). */
const responses: Record<string, unknown> = {
  'GET /customers/full': { id: 'full', terms: 30, address: { city: 'Haifa' } },
  'GET /customers/bare': { id: 'bare' },
  'POST /customers': { id: 'new', terms: 30 },
};

const app = createRouter()
  .route({
    path: '/customers/:id',
    method: 'GET',
    handler(request) {
      const id = request.params.id;
      const key = `GET /customers/${id}`;
      return Response.json(responses[key] ?? { id });
    },
  })
  .route({
    path: '/customers',
    method: 'POST',
    async handler(request) {
      const body = (await request.json()) as { name?: string };
      // Parsed by the e2e test via service.getStd('out').
      console.log('POST_BODY', JSON.stringify(body));
      // Plain oneOf ErrorResponse branch (exclusive fields vs Customer).
      if (body?.name === 'err') {
        return Response.json({ errorCode: 400, errorMessage: 'rejected' });
      }
      return Response.json(responses['POST /customers']);
    },
  });

const port = opts.getServicePort('shop', true);

createServer(app).listen(port, () => {
  console.log(`Shop service listening on http://localhost:${port}`);
});
