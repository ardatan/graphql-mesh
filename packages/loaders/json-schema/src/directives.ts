import {
  DirectiveLocation,
  GraphQLDirective,
  GraphQLInt,
  GraphQLList,
  GraphQLNonNull,
  GraphQLString,
} from 'graphql';
import { ObjMapScalar } from '@graphql-mesh/transport-common';

export const LengthDirective = new GraphQLDirective({
  name: 'length',
  locations: [DirectiveLocation.SCALAR],
  // Per-subgraph apps must survive Fed merge when the same scalar name is shared.
  isRepeatable: true,
  args: {
    subgraph: {
      type: GraphQLString,
    },
    min: {
      type: GraphQLInt,
    },
    max: {
      type: GraphQLInt,
    },
  },
});

export const DiscriminatorDirective = new GraphQLDirective({
  name: 'discriminator',
  locations: [DirectiveLocation.INTERFACE, DirectiveLocation.UNION],
  // Same interface/union name across subgraphs carries one app each.
  isRepeatable: true,
  args: {
    subgraph: {
      type: GraphQLString,
    },
    field: {
      type: GraphQLString,
    },
    mapping: {
      type: new GraphQLList(new GraphQLList(GraphQLString)),
    },
  },
});

export const ResolveRootDirective = new GraphQLDirective({
  name: 'resolveRoot',
  locations: [DirectiveLocation.FIELD_DEFINITION],
  args: {
    subgraph: {
      type: GraphQLString,
    },
  },
});

export const ResolveRootFieldDirective = new GraphQLDirective({
  name: 'resolveRootField',
  locations: [
    DirectiveLocation.FIELD_DEFINITION,
    DirectiveLocation.ARGUMENT_DEFINITION,
    DirectiveLocation.INPUT_FIELD_DEFINITION,
  ],
  args: {
    subgraph: {
      type: GraphQLString,
    },
    field: {
      type: GraphQLString,
    },
  },
});

export const RegExpDirective = new GraphQLDirective({
  name: 'regexp',
  locations: [DirectiveLocation.SCALAR],
  // FHIR-like shared scalars stamp `@regexp(subgraph:)` per subgraph; Fed/Router
  // reject a second non-repeatable app on the merged scalar ("already exists").
  isRepeatable: true,
  args: {
    subgraph: {
      type: GraphQLString,
    },
    pattern: {
      type: GraphQLString,
    },
  },
});

export const PubSubOperationDirective = new GraphQLDirective({
  name: 'pubsubOperation',
  locations: [DirectiveLocation.FIELD_DEFINITION],
  args: {
    /** Composition subgraph name stamp. Optional for hand-written SDL. */
    subgraph: {
      type: GraphQLString,
    },
    /** Topic template. May interpolate {$args}, {$context}, {$env}, {$request.headers}. */
    pubsubTopic: {
      type: new GraphQLNonNull(GraphQLString),
    },
    /** Optional JSONSelection mapping the bus payload to the GraphQL field value. */
    selection: {
      type: GraphQLString,
    },
  },
});

/** Optional publisher companion; loaders rarely stamp it (hand-written / compose). */
export const PubSubPublishDirective = new GraphQLDirective({
  name: 'pubsubPublish',
  locations: [DirectiveLocation.FIELD_DEFINITION],
  args: {
    /** Composition subgraph name stamp. Optional for hand-written SDL. */
    subgraph: {
      type: GraphQLString,
    },
    /** Topic template. May interpolate {$args}, {$context}, {$env}, {$request.headers}. */
    pubsubTopic: {
      type: new GraphQLNonNull(GraphQLString),
    },
    /** Optional JSONSelection shaping the published payload from the field result. */
    selection: {
      type: GraphQLString,
    },
  },
});

export const TypeScriptDirective = new GraphQLDirective({
  name: 'typescript',
  locations: [DirectiveLocation.SCALAR, DirectiveLocation.ENUM],
  // Pair of `@regexp` - same scalar/const-enum name across subgraphs.
  isRepeatable: true,
  args: {
    subgraph: {
      type: GraphQLString,
    },
    type: {
      type: GraphQLString,
    },
  },
});

export const DictionaryDirective = new GraphQLDirective({
  name: 'dictionary',
  locations: [DirectiveLocation.FIELD_DEFINITION],
  args: {
    subgraph: {
      type: GraphQLString,
    },
  },
});

export const StatusCodeTypeNameDirective = new GraphQLDirective({
  name: 'statusCodeTypeName',
  locations: [DirectiveLocation.UNION],
  isRepeatable: true,
  args: {
    subgraph: {
      type: GraphQLString,
    },
    typeName: {
      type: GraphQLString,
    },
    statusCode: {
      type: GraphQLString,
    },
  },
});

export const EnumDirective = new GraphQLDirective({
  name: 'enum',
  locations: [DirectiveLocation.ENUM_VALUE],
  // Const/enum values stamped per subgraph (e.g. Observation_const) merge by name.
  isRepeatable: true,
  args: {
    subgraph: {
      type: GraphQLString,
    },
    value: {
      type: GraphQLString,
    },
  },
});

/**
 * Printable provenance for Connect cycle wrappers (`User_friends`). Survives
 * `printSchemaWithDirectives` → SDL reload so Fusion filters can still mirror
 * `@inaccessible` from the source type without in-memory extensions.
 */
export const MeshConnectCycleWrapperDirective = new GraphQLDirective({
  name: 'meshConnectCycleWrapper',
  locations: [DirectiveLocation.OBJECT],
  args: {
    of: {
      type: new GraphQLNonNull(GraphQLString),
      description: 'Source object type this wrapper was emitted for.',
    },
    field: {
      type: GraphQLString,
      description: 'Source field name that was rewritten to this wrapper.',
    },
  },
});

export const OneOfDirective = new GraphQLDirective({
  name: 'oneOf',
  locations: [
    DirectiveLocation.OBJECT,
    DirectiveLocation.INTERFACE,
    DirectiveLocation.INPUT_OBJECT,
  ],
});

export const ExampleDirective = new GraphQLDirective({
  name: 'example',
  locations: [
    DirectiveLocation.FIELD_DEFINITION,
    DirectiveLocation.OBJECT,
    DirectiveLocation.INPUT_OBJECT,
    DirectiveLocation.ENUM,
    DirectiveLocation.SCALAR,
  ],
  args: {
    subgraph: {
      type: GraphQLString,
    },
    value: {
      type: ObjMapScalar,
    },
  },
  isRepeatable: true,
});
