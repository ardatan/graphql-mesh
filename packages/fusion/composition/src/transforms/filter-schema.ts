import {
  getNamedType,
  isEnumType,
  isNonNullType,
  type GraphQLFieldConfig,
  type GraphQLInputFieldConfig,
  type GraphQLNamedType,
  type GraphQLSchema,
} from 'graphql';
import { Minimatch } from 'minimatch';
import {
  getDirectiveExtensions,
  getRootTypeNames,
  MapperKind,
  mapSchema,
  pruneSchema,
  type PruneSchemaOptions,
  type SchemaMapper,
} from '@graphql-tools/utils';
import type { SubgraphTransform } from '../compose.js';
import { stripFieldsFromConnectSelection } from './utils.js';

export interface FilterTransformConfig {}

export function addInaccessibleDirective(
  directableObj: Parameters<typeof getDirectiveExtensions>[0],
) {
  const directives = getDirectiveExtensions(directableObj);
  directives.inaccessible = [{}];
  const extensions: any = (directableObj.extensions ||= {});
  extensions.directives = directives;
  directableObj.astNode = undefined;
}

function compareAndAddInaccessibleDirective(
  originalSchema: GraphQLSchema,
  filteredSchema: GraphQLSchema,
  typesMadeUnreachable: Set<string>,
) {
  const rootTypeNames = getRootTypeNames(originalSchema);
  return mapSchema(originalSchema, {
    [MapperKind.TYPE]: type => {
      const typeInFiltered = filteredSchema.getType(type.name);
      if (!typeInFiltered || typesMadeUnreachable.has(type.name)) {
        addInaccessibleDirective(type);
      } else if ('getFields' in type) {
        if (!('getFields' in typeInFiltered)) {
          addInaccessibleDirective(type);
        } else {
          const numOfFieldsInFiltered = Object.keys(typeInFiltered.getFields()).length;
          if (numOfFieldsInFiltered === 0 && !rootTypeNames.has(type.name)) {
            addInaccessibleDirective(type);
          }
        }
      }
      return type;
    },
    [MapperKind.FIELD]: (fieldConfig, fieldName, typeName) => {
      const typeInFiltered = filteredSchema.getType(typeName);
      if (!typeInFiltered || !('getFields' in typeInFiltered)) {
        addInaccessibleDirective(fieldConfig);
      } else {
        const filteredFields = typeInFiltered.getFields();
        const fieldInFiltered = filteredFields[fieldName];
        if (!fieldInFiltered) {
          addInaccessibleDirective(fieldConfig);
        } else {
          if ('args' in fieldConfig && !('args' in fieldInFiltered)) {
            for (const argName in fieldConfig.args) {
              const argConfig = fieldConfig.args[argName];
              addInaccessibleDirective(argConfig);
            }
          } else if ('args' in fieldConfig && 'args' in fieldInFiltered) {
            const filteredArgs = fieldInFiltered.args;
            for (const argName in fieldConfig.args) {
              if (!filteredArgs.some(arg => arg.name === argName)) {
                const argConfig = fieldConfig.args[argName];
                addInaccessibleDirective(argConfig);
                if (isNonNullType(argConfig.type)) {
                  argConfig.type = argConfig.type.ofType;
                }
              }
            }
          }
        }
      }
      return fieldConfig;
    },
  });
}

export interface CreateFilterTransformOpts {
  // Declarative filters
  // TODO: For backwards compatibility; remove this in the next major
  /**
   * Array of filter rules
   */
  filters?: string[];
  /**
   * Filter deprecated types
   */
  filterDeprecatedTypes?: boolean;
  /**
   * Filter deprecated fields
   */
  filterDeprecatedFields?: boolean;

  // Programmatic filters
  rootFieldFilter?: (typeName: string, fieldName: string) => boolean;
  typeFilter?: (type: GraphQLNamedType) => boolean;
  fieldFilter?: (
    typeName: string,
    fieldName: string,
    fieldConfig: GraphQLFieldConfig<any, any> | GraphQLInputFieldConfig,
  ) => boolean;
  objectFieldFilter?: (typeName: string, fieldName: string) => boolean;
  interfaceFieldFilter?: (typeName: string, fieldName: string) => boolean;
  inputObjectFieldFilter?: (typeName: string, fieldName: string) => boolean;
  argumentFilter?: (typeName: string, fieldName: string, argName: string) => boolean;
}

export function createFilterTransform({
  // Declarative Filters
  filters,
  filterDeprecatedTypes,
  filterDeprecatedFields,

  // Programmatic Filters
  ...programmaticFilters
}: CreateFilterTransformOpts): SubgraphTransform {
  const typeFilters: CreateFilterTransformOpts['typeFilter'][] = programmaticFilters.typeFilter
    ? [programmaticFilters.typeFilter]
    : [];
  const fieldFilters: CreateFilterTransformOpts['fieldFilter'][] = programmaticFilters.fieldFilter
    ? [programmaticFilters.fieldFilter]
    : [];
  const argumentFilters: CreateFilterTransformOpts['argumentFilter'][] =
    programmaticFilters.argumentFilter ? [programmaticFilters.argumentFilter] : [];
  if (filters?.length) {
    for (const filter of filters) {
      const [typeName, fieldNameOrGlob, argsGlob] = filter.split('.');
      const typeMatcher = new Minimatch(typeName);

      if (!fieldNameOrGlob) {
        throw new Error(
          `Type-only filter "${filter}" is no longer supported. Use "Type.${filter}" instead.`,
        );
      }

      let fixedFieldGlob = argsGlob || fieldNameOrGlob;
      if (fixedFieldGlob.includes('{') && !fixedFieldGlob.includes(',')) {
        fixedFieldGlob = fieldNameOrGlob.replace('{', '').replace('}', '');
      }
      fixedFieldGlob = fixedFieldGlob.split(', ').join(',');

      const globalTypeMatcher = new Minimatch(fixedFieldGlob.trim());

      if (typeName === 'Type') {
        typeFilters.push(type => globalTypeMatcher.match(type.name));
        continue;
      }

      if (argsGlob) {
        const fieldMatcher = new Minimatch(fieldNameOrGlob);

        argumentFilters.push((typeName, fieldName, argName) => {
          if (typeMatcher.match(typeName) && fieldMatcher.match(fieldName)) {
            return globalTypeMatcher.match(argName);
          }
        });
        continue;
      }

      // If the glob is not for Types nor Args, finally we register Fields filters
      fieldFilters.push((typeName, fieldName) => {
        if (typeMatcher.match(typeName)) {
          return globalTypeMatcher.match(fieldName);
        }
        return true;
      });
    }
  }
  if (filterDeprecatedFields) {
    fieldFilters.push((_, __, fieldConfig) => !fieldConfig.deprecationReason);
  }
  if (filterDeprecatedTypes) {
    typeFilters.push(type => !getDirectiveExtensions(type)?.deprecated?.length);
  }

  const schemaMapper: SchemaMapper = {};
  if (programmaticFilters.rootFieldFilter) {
    schemaMapper[MapperKind.ROOT_FIELD] = (fieldConfig, fieldName, typeName: string, schema) => {
      const filterResult = programmaticFilters.rootFieldFilter(typeName, fieldName);
      if (filterResult != null && !filterResult) {
        return null;
      }
    };
  }
  if (typeFilters.length) {
    schemaMapper[MapperKind.TYPE] = type => {
      for (const filter of typeFilters) {
        const filterResult = filter(type);
        if (filterResult != null && !filterResult) {
          return null;
        }
      }
      return type;
    };
  }
  if (argumentFilters.length || fieldFilters.length) {
    schemaMapper[MapperKind.FIELD] = (fieldConfig, fieldName, typeName: string, schema) => {
      for (const filter of fieldFilters) {
        const filterResult = filter(typeName, fieldName, fieldConfig);
        if (filterResult != null && !filterResult) {
          return null;
        }
      }
      if (argumentFilters.length && 'args' in fieldConfig && fieldConfig.args) {
        const newArgs = {};
        for (const argName in fieldConfig.args) {
          const argConfig = fieldConfig.args[argName];
          let filtered = false;
          for (const argFilter of argumentFilters) {
            const argFilterResult = argFilter(typeName, fieldName, argName);
            if (argFilterResult != null && !argFilterResult) {
              filtered = true;
              break;
            }
          }
          if (!filtered) {
            newArgs[argName] = argConfig;
          }
        }
        fieldConfig.args = newArgs;
      }
      return fieldConfig;
    };
  }
  if (programmaticFilters.objectFieldFilter) {
    schemaMapper[MapperKind.OBJECT_FIELD] = (fieldConfig, fieldName, typeName, schema) => {
      const filterResult = programmaticFilters.objectFieldFilter(typeName, fieldName);
      if (filterResult != null && !filterResult) {
        return null;
      }
    };
  }
  if (programmaticFilters.interfaceFieldFilter) {
    schemaMapper[MapperKind.INTERFACE_FIELD] = (
      fieldConfig,
      fieldName,
      typeName: string,
      schema,
    ) => {
      const filterResult = programmaticFilters.interfaceFieldFilter(typeName, fieldName);
      if (filterResult != null && !filterResult) {
        return null;
      }
    };
  }
  if (programmaticFilters.inputObjectFieldFilter) {
    schemaMapper[MapperKind.INPUT_OBJECT_FIELD] = (
      fieldConfig,
      fieldName,
      typeName: string,
      schema,
    ) => {
      const filterResult = programmaticFilters.inputObjectFieldFilter(typeName, fieldName);
      if (filterResult != null && !filterResult) {
        return null;
      }
    };
  }

  return function filterTransform(schema) {
    const rootTypeNames = getRootTypeNames(schema);
    // keep empty root types around since composition handles their inaccessible fields
    const pruneOptions: PruneSchemaOptions = {
      skipPruning: type => rootTypeNames.has(type.name),
    };
    // apply the requested filters structurally in a temporary schema
    const filteredSchema = mapSchema(schema, schemaMapper);
    // prune both versions to find types disconnected specifically by those filters
    const reachableOriginalSchema = pruneSchema(schema, pruneOptions);
    const reachableFilteredSchema = pruneSchema(filteredSchema, pruneOptions);
    const typesMadeUnreachable = new Set(
      Object.values(reachableOriginalSchema.getTypeMap())
        .filter(
          type =>
            !rootTypeNames.has(type.name) && // do not filter out root types ever
            !isEnumType(type) && // federation validates enum defaults before removing inaccessible fields, so keep enums public
            !reachableFilteredSchema.getType(type.name),
        )
        .map(type => type.name),
    );
    // preserve the executable schema and hide filtered fields and newly orphaned types from clients
    const withInaccessible = compareAndAddInaccessibleDirective(
      schema,
      filteredSchema,
      typesMadeUnreachable,
    );
    // Connect cycle wrappers copy scalar leaves onto a new type name; mirror
    // `@inaccessible` from the source type so filters on `User.secret` also hide
    // `User_friends.secret` without operators tracking generated names.
    const withWrapperVisibility = propagateInaccessibleToConnectCycleWrappers(withInaccessible);
    // Strip inaccessible fields from `@connect(selection:)` so Connectors don't over-fetch.
    return stripInaccessibleFromConnectSelections(withWrapperVisibility);
  };
}

/** Extension keys stamped by json-schema Connect cycle wrappers. */
const MESH_CONNECT_CYCLE_WRAPPER_EXT = 'meshConnectCycleWrapper';
const MESH_CONNECT_CYCLE_OF_EXT = 'meshConnectCycleOf';

/**
 * Copy `@inaccessible` from a cycle-wrapper's source object fields onto the
 * matching wrapper fields (same GraphQL names).
 */
function propagateInaccessibleToConnectCycleWrappers(schema: GraphQLSchema): GraphQLSchema {
  return mapSchema(schema, {
    [MapperKind.OBJECT_FIELD]: (fieldConfig, fieldName, typeName) => {
      const owner = schema.getType(typeName);
      if (!owner || !('getFields' in owner)) {
        return fieldConfig;
      }
      const ext = (owner.extensions || {}) as Record<string, unknown>;
      if (ext[MESH_CONNECT_CYCLE_WRAPPER_EXT] !== true) {
        return fieldConfig;
      }
      const sourceName = ext[MESH_CONNECT_CYCLE_OF_EXT];
      if (typeof sourceName !== 'string') {
        return fieldConfig;
      }
      const sourceType = schema.getType(sourceName);
      if (!sourceType || !('getFields' in sourceType)) {
        return fieldConfig;
      }
      const sourceField = sourceType.getFields()[fieldName];
      if (!sourceField) {
        return fieldConfig;
      }
      const sourceDirs = getDirectiveExtensions(sourceField as any);
      if (!sourceDirs?.inaccessible?.length) {
        return fieldConfig;
      }
      const dirs = getDirectiveExtensions(fieldConfig);
      if (dirs?.inaccessible?.length) {
        return fieldConfig;
      }
      addInaccessibleDirective(fieldConfig);
      return fieldConfig;
    },
  });
}

function stripInaccessibleFromConnectSelections(schema: GraphQLSchema): GraphQLSchema {
  const inaccessibleByType = new Map<string, Set<string>>();
  for (const type of Object.values(schema.getTypeMap())) {
    if (!('getFields' in type)) continue;
    const removed = new Set<string>();
    for (const [fieldName, field] of Object.entries(type.getFields())) {
      const dirs = getDirectiveExtensions(field as any);
      if (dirs?.inaccessible?.length) {
        removed.add(fieldName);
      }
    }
    if (removed.size) {
      inaccessibleByType.set(type.name, removed);
    }
  }
  if (!inaccessibleByType.size) {
    return schema;
  }
  return mapSchema(schema, {
    [MapperKind.FIELD]: (fieldConfig, _fieldName, _typeName) => {
      const directives = getDirectiveExtensions(fieldConfig);
      const connectList = directives?.connect;
      if (!connectList?.length) {
        return fieldConfig;
      }
      const returnTypeName = getNamedType(fieldConfig.type).name;
      const nextConnect = connectList.map((connectArgs: any) => {
        if (typeof connectArgs?.selection !== 'string') {
          return connectArgs;
        }
        const removed = inaccessibleByType.get(returnTypeName);
        let selection = connectArgs.selection;
        if (removed?.size) {
          selection = stripFieldsFromConnectSelection(selection, removed);
        }
        selection = stripNestedInaccessibleFromConnectSelection(
          selection,
          returnTypeName,
          schema,
          inaccessibleByType,
        );
        if (selection === connectArgs.selection) {
          return connectArgs;
        }
        return {
          ...connectArgs,
          selection,
        };
      });
      if (nextConnect.every((c: any, i: number) => c === connectList[i])) {
        return fieldConfig;
      }
      return {
        ...fieldConfig,
        extensions: {
          ...fieldConfig.extensions,
          directives: {
            ...directives,
            connect: nextConnect,
          },
        },
        astNode: undefined,
      };
    },
  });
}

/**
 * Strip inaccessible picks inside nested `{ … }` blocks using each nest field's
 * return type (e.g. `friends { secret }` when `User_friends.secret` is inaccessible).
 */
function stripNestedInaccessibleFromConnectSelection(
  selection: string,
  typeName: string,
  schema: GraphQLSchema,
  inaccessibleByType: Map<string, Set<string>>,
): string {
  const type = schema.getType(typeName);
  if (!type || !('getFields' in type)) {
    return selection;
  }
  const fields = type.getFields();
  let out = '';
  let i = 0;
  while (i < selection.length) {
    const brace = selection.indexOf('{', i);
    if (brace < 0) {
      out += selection.slice(i);
      break;
    }
    // Field name immediately before `{` (skip whitespace).
    let nameEnd = brace;
    while (nameEnd > i && /\s/.test(selection[nameEnd - 1])) nameEnd--;
    let nameStart = nameEnd;
    while (nameStart > i && /[A-Za-z0-9_]/.test(selection[nameStart - 1])) nameStart--;
    const fieldName = selection.slice(nameStart, nameEnd);
    out += selection.slice(i, brace + 1);
    let depth = 1;
    let j = brace + 1;
    while (j < selection.length && depth > 0) {
      if (selection[j] === '{') depth++;
      else if (selection[j] === '}') depth--;
      j++;
    }
    const body = selection.slice(brace + 1, j - 1);
    const field = fieldName ? fields[fieldName] : undefined;
    if (field) {
      const nestedTypeName = getNamedType(field.type).name;
      const nestedRemoved = inaccessibleByType.get(nestedTypeName);
      let nextBody = nestedRemoved?.size
        ? stripFieldsFromConnectSelection(body, nestedRemoved)
        : body;
      nextBody = stripNestedInaccessibleFromConnectSelection(
        nextBody,
        nestedTypeName,
        schema,
        inaccessibleByType,
      );
      out += nextBody;
    } else {
      out += body;
    }
    out += '}';
    i = j;
  }
  return out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
