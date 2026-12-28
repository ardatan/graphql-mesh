import { getWorld } from '../subgraphs/world.js';
import { describeCause, explains } from './cause.js';
import type { Problem } from './compare.js';

const wrongData: Problem = {
  executor: 'execute',
  kind: 'data',
  data: 'full',
  path: 'users',
  expected: '"a"',
  actual: 'null',
};

describe('describeCause', () => {
  it('names what is special about the query when the data is wrong', () => {
    const world = getWorld('shop');
    expect(describeCause(world, '{ me { id: name } }', [wrongData])).toBe(
      'data: alias named like a key',
    );
    expect(describeCause(world, '{ me { x: __typename name } }', [wrongData])).toBe(
      'data: __typename with an alias',
    );
    expect(
      describeCause(world, 'query($a:Boolean!){ me { name } me @skip(if:$a) { name } }', [
        wrongData,
      ]),
    ).toBe('data: condition + field selected twice');
  });

  it('names the message without the parts that change when only the request is wrong', () => {
    const problem: Problem = {
      ...wrongData,
      kind: 'request',
      actual: 'Wrong key: stock cannot find Product by {"upc":null}',
    };
    expect(describeCause(getWorld('market'), '{ users { id } }', [problem])).toBe(
      'request: Wrong key',
    );
  });
});

describe('explains', () => {
  it('is true when the other cause has all parts of the known one', () => {
    expect(explains('data: condition', 'data: condition + interface field')).toBe(true);
    expect(explains('data: condition', 'data: condition')).toBe(true);
  });

  it('is false when a part is missing or the kind is another one', () => {
    expect(explains('data: condition + interface field', 'data: condition')).toBe(false);
    expect(explains('data: Wrong key', 'request: Wrong key')).toBe(false);
  });
});
