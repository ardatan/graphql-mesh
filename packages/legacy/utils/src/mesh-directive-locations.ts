import {
  isMeshStitchingSourceArgs,
  MESH_DIRECTIVE_ALLOWED_LOCATIONS,
  MESH_NEO4J_ALLOWED_LOCATIONS,
} from './mesh-directive-specs.js';
import type { MeshDirectiveLocation } from './mesh-directive-specs.js';
import type { MeshDirectiveFailFn } from './validator-helpers.js';

export function formatAllowedLocations(allowed: ReadonlySet<MeshDirectiveLocation>): string {
  return [...allowed].join(' | ');
}

/** Validate that a known Mesh directive is placed on a permitted GraphQL location. */
export function validateMeshDirectiveLocation(
  directiveName: string,
  location: MeshDirectiveLocation,
  coordinate: string,
  directiveArgs: unknown,
  isNeo4jSubgraph: boolean,
  fail: MeshDirectiveFailFn,
  meshOwnsSource = false,
): void {
  // Connectors SCHEMA `@source(http:)` is not Mesh stitching `@source`.
  if (directiveName === 'source' && !isMeshStitchingSourceArgs(directiveArgs, meshOwnsSource)) {
    return;
  }
  const allowed =
    MESH_DIRECTIVE_ALLOWED_LOCATIONS.get(directiveName) ??
    (isNeo4jSubgraph ? MESH_NEO4J_ALLOWED_LOCATIONS.get(directiveName) : undefined);
  if (!allowed || allowed.has(location)) {
    return;
  }
  if (directiveName === 'transport') {
    fail(`@transport is SCHEMA-only; found on ${coordinate}`, 'transport');
    return;
  }
  fail(
    `@${directiveName} is only allowed on ${formatAllowedLocations(allowed)}; found on ${coordinate} (${location})`,
    directiveName,
  );
}
