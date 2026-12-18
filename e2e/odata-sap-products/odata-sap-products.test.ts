import { createTenv, type Container, type ServeRunner } from '@e2e/tenv';
import { findMissingHttpHeaderTerminator } from './assertMultipartBatchHttpTerminator';

const { compose, container, serve } = createTenv(__dirname);

describe('multipart $batch HTTP header terminator (SAP 400 mode)', () => {
  const boundary = 'batch_test';

  it('rejects GET parts that lose the blank line after RFC 2046 MIME framing', () => {
    // One trailing CRLF before --boundary is delimiter framing, not an HTTP terminator.
    const broken =
      `--${boundary}\r\n` +
      `Content-Type: application/http\r\n` +
      `Content-Transfer-Encoding: binary\r\n` +
      `Content-ID: 0\r\n` +
      `\r\n` +
      `GET Product('A') HTTP/1.1\r\n` +
      `Host: example.com\r\n` +
      `\r\n` +
      `--${boundary}--\r\n`;
    expect(findMissingHttpHeaderTerminator(broken, boundary)).toMatch(/missing a blank line/);
  });

  it('accepts GET parts that keep a blank line after MIME consumes the boundary CRLF', () => {
    const ok =
      `--${boundary}\r\n` +
      `Content-Type: application/http\r\n` +
      `Content-Transfer-Encoding: binary\r\n` +
      `Content-ID: 0\r\n` +
      `\r\n` +
      `GET Product('A') HTTP/1.1\r\n` +
      `Host: example.com\r\n` +
      `\r\n` +
      `\r\n` +
      `--${boundary}--\r\n`;
    expect(findMissingHttpHeaderTerminator(ok, boundary)).toBeUndefined();
  });
});

/**
 * Upstream: mock-sap 0.23.0 (S/4HANA-like OData V4 product API).
 * Image: python:3.12-slim + pip install (no published mock-sap registry tag).
 * Compose loads `$metadata` from the live container (not a checked-in fixture).
 * See ./Dockerfile for a bakeable image.
 */
describe('SAP S/4HANA-like OData V4 product service (parentheses keys, multipart batch)', () => {
  let mockSap: Container;

  beforeAll(async () => {
    mockSap = await container({
      name: 'mock-sap',
      image: 'python:3.12-slim',
      containerPort: 8000,
      entrypoint: ['sh', '-c'],
      cmd: [
        'pip install --no-cache-dir mock-sap==0.23.0 && exec mock-sap --host 0.0.0.0 --port 8000 --seed 42',
      ],
      healthcheck: [
        'CMD-SHELL',
        'python -c "import urllib.request; urllib.request.urlopen(\'http://127.0.0.1:8000/_mock/health\')"',
      ],
    });
  }, 180_000);

  it('composes parentheses Product key URLs and multipart batch options', async () => {
    const { result } = await compose({
      output: 'graphql',
      services: [mockSap],
      maskServicePorts: true,
    });
    expect(result).toMatch(/Product\('\{\$args\.Product\}'\)/);
    expect(result).not.toMatch(/Product\/\{\$args\.Product\}\//);
    expect(result).toMatch(/batch:\s*"multipart"/);
    expect(result).not.toMatch(/csrf:\s*true/);
    expect(result).toMatchSnapshot();
  });

  describe.each(['hive'] as ServeRunner[])('execute with %s', runner => {
    const productLookup = /* GraphQL */ `
      query {
        a: ProductByProduct(Product: "MZ-FG-C100") {
          Product
          ProductType
          ProductGroup
          BaseUnit
        }
        b: ProductByProduct(Product: "MZ-RM-S200") {
          Product
          ProductType
        }
      }
    `;

    it('looks up products by parentheses key (batched sibling lookups; GET $batch HTTP terminator)', async () => {
      const composition = await compose({
        output: 'graphql',
        services: [mockSap],
      });
      const { execute } = await serve({
        runner,
        supergraph: composition.output,
      });
      const queryResult = await execute({
        query: productLookup,
      });
      expect(queryResult.errors).toBeFalsy();
      expect(queryResult.data).toMatchObject({
        a: {
          Product: 'MZ-FG-C100',
          ProductType: expect.any(String),
          ProductGroup: expect.any(String),
          BaseUnit: expect.any(String),
        },
        b: {
          Product: 'MZ-RM-S200',
          ProductType: expect.any(String),
        },
      });
    });

    it('refreshes CSRF after mock session expiry (403 Required) and retries once', async () => {
      const composition = await compose({
        output: 'graphql',
        services: [mockSap],
      });
      const { execute } = await serve({
        runner,
        supergraph: composition.output,
      });

      const first = await execute({ query: productLookup });
      expect(first.errors).toBeFalsy();
      expect(first.data).toMatchObject({
        a: { Product: 'MZ-FG-C100' },
        b: { Product: 'MZ-RM-S200' },
      });

      // Simulate SAP session / CSRF token expiry: mock-sap drops issued tokens.
      const reset = await fetch(`http://127.0.0.1:${mockSap.port}/_mock/reset`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ seed: 42 }),
      });
      expect(reset.ok).toBe(true);

      const afterExpiry = await execute({ query: productLookup });
      expect(afterExpiry.errors).toBeFalsy();
      expect(afterExpiry.data).toMatchObject({
        a: { Product: 'MZ-FG-C100' },
        b: { Product: 'MZ-RM-S200' },
      });
    }, 120_000);
  });
});
