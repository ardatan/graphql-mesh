import { parse, print } from 'graphql';
import { composeServices } from '@theguild/federation-composition';
import {
  clampFederationLinkVersion,
  clampFederationLinkVersions,
  composeAnnotatedSubgraphs,
  getMaxSupportedFederationVersion,
  MAX_ACCEPTED_FEDERATION_LINK_VERSION,
} from '../src/index.js';

function fedLinks(sdl: string) {
  return [...sdl.matchAll(/specs\.apollo\.dev\/federation\/(v\d+\.\d+)/g)].map(m => m[1]);
}

function clampSdl(sdl: string) {
  return print(clampFederationLinkVersion(parse(sdl, { noLocation: true })));
}

describe('clampFederationLinkVersion', () => {
  const max = getMaxSupportedFederationVersion();
  const guildMax = `v${max.major}.${max.minor}`;

  it('detects the highest federation version Guild composition supports', () => {
    const supported = (minor: number) =>
      !composeServices([
        {
          name: 'a',
          typeDefs: parse(`
            extend schema @link(url: "https://specs.apollo.dev/federation/v2.${minor}")
            type Query { a: String }
          `),
        },
      ]).errors?.some(e => e.extensions?.code === 'UNKNOWN_FEDERATION_LINK_VERSION');
    expect(supported(max.minor)).toBe(true);
    expect(supported(max.minor + 1)).toBe(false);
    expect(max.major).toBe(2);
    expect(max.minor).toBeGreaterThanOrEqual(9);
  });

  it('keeps the Mesh ceiling above Guild support and at v2.14', () => {
    expect(MAX_ACCEPTED_FEDERATION_LINK_VERSION).toEqual({ major: 2, minor: 14 });
    expect(MAX_ACCEPTED_FEDERATION_LINK_VERSION.minor).toBeGreaterThanOrEqual(max.minor);
  });

  it('leaves v2.6 and versions at Guild max unchanged', () => {
    const v26 = `extend schema @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@key"])`;
    const doc = parse(v26, { noLocation: true });
    expect(clampFederationLinkVersion(doc)).toBe(doc);

    const atMax = `extend schema @link(url: "https://specs.apollo.dev/federation/${guildMax}")`;
    const maxDoc = parse(atMax, { noLocation: true });
    expect(clampFederationLinkVersion(maxDoc)).toBe(maxDoc);
  });

  it.each(['v2.10', 'v2.11', 'v2.12', 'v2.13', 'v2.14'])(
    'clamps %s to the Guild max only when Guild does not accept that version',
    version => {
      const out = clampSdl(`
        schema
          @link(url: "https://specs.apollo.dev/federation/${version}", import: ["@key", "@composeDirective"], as: "fed")
          @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect"]) {
          query: Query
        }
      `);
      const minor = Number(version.slice(3));
      expect(fedLinks(out)).toEqual([minor > max.minor ? guildMax : version]);
      expect(out).toContain('import: ["@key", "@composeDirective"]');
      expect(out).toContain('as: "fed"');
      expect(out).toContain('https://specs.apollo.dev/connect/v0.4');
    },
  );

  it('clamps schema extensions only when the version is above Guild max', () => {
    const out = clampSdl(`
      extend schema @link(url: "https://specs.apollo.dev/federation/v2.14", import: ["@key"])
    `);
    expect(fedLinks(out)).toEqual([max.minor < 14 ? guildMax : 'v2.14']);
    expect(out).toContain('import: ["@key"]');
  });

  it('does not clamp versions above the v2.14 ceiling', () => {
    const doc = parse(
      `extend schema @link(url: "https://specs.apollo.dev/federation/v2.15", import: ["@key"])`,
      { noLocation: true },
    );
    expect(clampFederationLinkVersion(doc)).toBe(doc);
  });

  it('returns untouched subgraphs as-is and clamps only the ones above Guild max', () => {
    const sg = (name: string, sdl: string) => ({ name, typeDefs: parse(sdl) });
    const unchanged = sg('a', 'type Query { a: String }');
    const low = sg('b', 'extend schema @link(url: "https://specs.apollo.dev/federation/v2.6")');
    const high = sg('c', 'extend schema @link(url: "https://specs.apollo.dev/federation/v2.14")');
    const [a, b, c] = clampFederationLinkVersions([unchanged, low, high]);
    expect(a).toBe(unchanged);
    expect(b).toBe(low);
    if (max.minor < 14) {
      expect(fedLinks(print(c.typeDefs))).toEqual([guildMax]);
    } else {
      expect(c).toBe(high);
      expect(fedLinks(print(c.typeDefs))).toEqual(['v2.14']);
    }
    expect(fedLinks(print(high.typeDefs))).toEqual(['v2.14']);
  });
});

describe('composeAnnotatedSubgraphs federation link clamp', () => {
  const connectSubgraph = (fedVersion: string) => ({
    name: 'rest',
    typeDefs: parse(/* GraphQL */ `
      schema
        @link(url: "https://specs.apollo.dev/link/v1.0")
        @link(url: "https://specs.apollo.dev/federation/${fedVersion}", import: ["@key"])
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "api", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        user(id: ID!): User
          @connect(source: "api", http: { GET: "/users/{$args.id}" }, selection: "id", entity: true)
      }
      type User @key(fields: "id") {
        id: ID!
      }
    `),
  });

  it('composes a Connect v0.4 subgraph linking federation v2.14', () => {
    const result = composeAnnotatedSubgraphs([connectSubgraph('v2.14')]);
    expect(result.errors ?? []).toEqual([]);
    expect(result.supergraphSdl).toBeTruthy();
    expect(result.supergraphSdl).toContain('name: "connect"');
  });

  it('still composes a v2.6 link unchanged', () => {
    const result = composeAnnotatedSubgraphs([connectSubgraph('v2.6')]);
    expect(result.errors ?? []).toEqual([]);
    expect(result.supergraphSdl).toBeTruthy();
  });

  it('fails with the Invalid version error above v2.14', () => {
    const result = composeAnnotatedSubgraphs([connectSubgraph('v2.15')]);
    expect(
      (result.errors ?? []).some(e =>
        /Invalid version v2\.15 for the federation feature/.test(e.message),
      ),
    ).toBe(true);
  });

  it('leaves annotated subgraph inputs untouched', () => {
    const subgraph = connectSubgraph('v2.14');
    const result = composeAnnotatedSubgraphs([subgraph]);
    expect(result.annotatedSubgraphs[0]).toBe(subgraph);
    expect(print(subgraph.typeDefs)).toContain('federation/v2.14');
  });
});
