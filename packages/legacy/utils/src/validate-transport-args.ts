import { KNOWN_MESH_TRANSPORT_KINDS } from './mesh-directive-specs.js';

export interface ValidateTransportArgsOptions {
  /**
   * Allowed `@transport(kind:)` values. Defaults to {@link KNOWN_MESH_TRANSPORT_KINDS}.
   * Pass `false` to skip the kind allowlist check.
   */
  allowedTransportKinds?: ReadonlySet<string> | readonly string[] | false;
}

export function resolveAllowedTransportKinds(
  opt: ReadonlySet<string> | readonly string[] | false | undefined,
  defaultAllowlist: boolean,
): ReadonlySet<string> | false {
  if (opt === false) return false;
  if (opt == null) return defaultAllowlist ? KNOWN_MESH_TRANSPORT_KINDS : false;
  return opt instanceof Set ? opt : new Set(opt);
}

export function validateTransportArgs(
  transport: Record<string, unknown> | null | undefined,
  fail: (message: string, directive?: string) => void,
  options: ValidateTransportArgsOptions = {},
) {
  if (transport == null || typeof transport !== 'object' || Array.isArray(transport)) {
    fail('@transport args must be an object', 'transport');
    return;
  }
  const allowedKinds = resolveAllowedTransportKinds(options.allowedTransportKinds, true);
  if (
    transport.kind == null ||
    (typeof transport.kind === 'string' && transport.kind.trim() === '')
  ) {
    // Lean join may emit options/headers-only `@transport` for Connectors;
    // Gateway infers `kind: "connect"` from join connect/source.
    const inferredConnect = transport.options != null || transport.headers != null;
    if (!inferredConnect) {
      fail('@transport.kind is required', 'transport');
    }
  } else if (typeof transport.kind !== 'string') {
    fail('@transport.kind must be a string', 'transport');
  } else if (allowedKinds !== false && !allowedKinds.has(transport.kind)) {
    fail(
      `@transport.kind "${transport.kind}" on schema is not a recognized Mesh transport kind (known kinds: ${[...allowedKinds].sort().join(', ')})`,
      'transport',
    );
  }
  if (transport.subgraph != null) {
    if (typeof transport.subgraph !== 'string') {
      fail('@transport.subgraph must be a string', 'transport');
    } else if (!transport.subgraph.trim()) {
      fail('@transport.subgraph must be a non-empty string on schema', 'transport');
    }
  }
  if (transport.location != null && typeof transport.location !== 'string') {
    fail('@transport.location must be a string', 'transport');
  }
  if (
    transport.options != null &&
    (typeof transport.options !== 'object' || Array.isArray(transport.options))
  ) {
    fail('@transport.options must be an object', 'transport');
  }
  if (transport.headers != null) {
    if (!Array.isArray(transport.headers)) {
      fail('@transport.headers must be an array', 'transport');
    } else {
      for (let i = 0; i < transport.headers.length; i++) {
        const pair = transport.headers[i];
        if (
          !Array.isArray(pair) ||
          pair.length !== 2 ||
          typeof pair[0] !== 'string' ||
          typeof pair[1] !== 'string'
        ) {
          fail(
            `@transport.headers[${i}] must be a [name, value] string pair on schema`,
            'transport',
          );
        }
      }
    }
  }
}
