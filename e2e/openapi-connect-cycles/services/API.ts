import { createServer } from 'http';
import { createRouter, Response } from 'fets';
import { Opts } from '@e2e/opts';

type User = { id: string; name: string; friends: User[] };

const users: Record<string, User> = {
  u1: {
    id: 'u1',
    name: 'Ada',
    friends: [
      { id: 'u2', name: 'Grace', friends: [] },
      { id: 'u3', name: 'Alan', friends: [] },
    ],
  },
};

const app = createRouter().route({
  method: 'GET',
  path: '/users/:id',
  handler(req) {
    const user = users[req.params.id];
    if (!user) {
      return Response.json({ error: 'not found' }, { status: 404 });
    }
    return Response.json(user);
  },
});

const port = Opts(process.argv).getServicePort('API');

createServer(app).listen(port, () => {
  console.log(`Connect-cycles API at http://localhost:${port}`);
});
