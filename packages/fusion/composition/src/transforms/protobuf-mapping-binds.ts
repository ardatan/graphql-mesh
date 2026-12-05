import { PROTOBUF_MAPPING_SKIP_WS } from '@graphql-mesh/utils';

/**
 * Protobuf mapping bind matchers for rename / naming-convention transforms.
 *
 * Separator trivia is {@link PROTOBUF_MAPPING_SKIP_WS} from `@graphql-mesh/utils`,
 * the same rule as `skipWs` / `skipProtobufMappingWs` in the protobuf mapping parser.
 */

export { PROTOBUF_MAPPING_SKIP_WS };

const FLAT_WIRE_PATH = '[\\w$]+(?:\\.[\\w$]+)*';
const FLAT_BIND_PATH = '[A-Za-z_$][\\w$]*(?:\\.[\\w$]+)*';

const TYPE_SCOPED_WIRE_PATH =
  '\\$this(?:\\.[\\w$]+)*(?:\\|\\$args(?:\\.[\\w$]+)*)?|\\$args(?:\\.[\\w$]+)*|[\\w$]+(?:\\.[\\w$]+)*(?:\\|[\\w$]+(?:\\.[\\w$]+)*)?';
const TYPE_SCOPED_BIND_PATH =
  '\\$this(?:\\.[\\w$]+)*(?:\\|\\$args(?:\\.[\\w$]+)*)?|\\$args(?:\\.[\\w$]+)*|[A-Za-z_$][\\w$]*(?:\\.[\\w$]+)*(?:\\|[A-Za-z_$][\\w$]*(?:\\.[\\w$]+)*)?';

/**
 * Wire-id-first (`1(type): path`) and GraphQL-field-first (`path: 1(type)`) binds
 * for the flat rename pass. Delimiters match parseMapping (`\\s`, `}`, `{`, `#`, EOS).
 */
export function createProtobufFlatBindRe(): RegExp {
  const ws = PROTOBUF_MAPPING_SKIP_WS;
  return new RegExp(
    `(\\)${ws}:${ws})(${FLAT_WIRE_PATH})(?=[\\s{}#]|$)|(^|[\\s{}])(${FLAT_BIND_PATH})(${ws}:${ws}\\d+${ws}\\()`,
    'g',
  );
}

/**
 * Same shapes as {@link createProtobufFlatBindRe}, plus dual `$this.x|$args.y`
 * and relative `a|b` paths for type-scoped rewrites.
 */
export function createProtobufTypeScopedBindRe(): RegExp {
  const ws = PROTOBUF_MAPPING_SKIP_WS;
  return new RegExp(
    `(\\)${ws}:${ws})(${TYPE_SCOPED_WIRE_PATH})(?=[\\s{}#]|$)|(^|[\\s{}])(${TYPE_SCOPED_BIND_PATH})(${ws}:${ws}\\d+${ws}\\()`,
    'g',
  );
}
