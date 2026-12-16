import {
  getNamedType,
  isEnumType,
  isNonNullType,
  isScalarType,
  type GraphQLFieldConfig,
  type GraphQLInputFieldConfig,
  type GraphQLNamedType,
  type GraphQLSchema,
} from 'graphql';
import { Minimatch } from 'minimatch';
import { sanitizeNameForGraphQL } from '@graphql-mesh/utils';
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

/** In-memory extension keys stamped by json-schema Connect cycle wrappers (not SDL). */
const MESH_CONNECT_CYCLE_WRAPPER_EXT = 'meshConnectCycleWrapper';
const MESH_CONNECT_CYCLE_OF_EXT = 'meshConnectCycleOf';

function namedOutputTypeName(fieldType: unknown): string | undefined {
  let named: any = fieldType;
  while (named && typeof named.ofType !== 'undefined') {
    named = named.ofType;
  }
  return typeof named?.name === 'string' ? named.name : undefined;
}

/** Unique object field that returns `wrapperTypeName`, if exactly one exists. */
function findUniqueWrapperOwner(
  schema: GraphQLSchema,
  wrapperTypeName: string,
): { ownerName: string; fieldName: string } | undefined {
  const matches: { ownerName: string; fieldName: string }[] = [];
  for (const type of Object.values(schema.getTypeMap())) {
    if (!('getFields' in type) || type.name.startsWith('__')) continue;
    const fields = (type as { getFields(): Record<string, { type: unknown }> }).getFields();
    for (const [fieldName, field] of Object.entries(fields)) {
      if (namedOutputTypeName(field.type) === wrapperTypeName) {
        matches.push({ ownerName: type.name, fieldName });
      }
    }
  }
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * Recover wrapper identity after SDL print/reload (extensions are lost; we do not
 * stamp a public directive). Matches loader naming (`Owner_field` / collision
 * suffix) plus leaf-only fields that exist on the unique owner.
 */
function looksLikeConnectCycleWrapper(schema: GraphQLSchema, type: GraphQLNamedType): boolean {
  if (!('getFields' in type)) {
    return false;
  }
  const owner = findUniqueWrapperOwner(schema, type.name);
  if (!owner) {
    return false;
  }
  const base = sanitizeNameForGraphQL(`${owner.ownerName}_${owner.fieldName}`);
  if (type.name !== base && !new RegExp(`^${escapeRegExp(base)}\\d+$`).test(type.name)) {
    return false;
  }
  const sourceType = schema.getType(owner.ownerName);
  if (!sourceType || !('getFields' in sourceType)) {
    return false;
  }
  const sourceFields = sourceType.getFields();
  const wrapperFields = type.getFields();
  const names = Object.keys(wrapperFields);
  if (names.length === 0) {
    return false;
  }
  for (const name of names) {
    const named = getNamedType(wrapperFields[name].type);
    if (!isScalarType(named) && !isEnumType(named)) {
      return false;
    }
    if (!sourceFields[name]) {
      return false;
    }
  }
  return true;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Resolve the source object type for a Connect cycle wrapper.
 * Prefers in-memory `meshConnectCycleOf`, then (when `of` is missing/stale after a
 * rename or SDL reload) the unique object owner that returns this wrapper type.
 */
function resolveConnectCycleWrapperSourceName(
  schema: GraphQLSchema,
  wrapperTypeName: string,
  owner: GraphQLNamedType,
): string | undefined {
  const ext = (owner.extensions || {}) as Record<string, unknown>;
  const fromExt = ext[MESH_CONNECT_CYCLE_OF_EXT];
  if (typeof fromExt === 'string' && schema.getType(fromExt)) {
    return fromExt;
  }
  const unique = findUniqueWrapperOwner(schema, wrapperTypeName);
  if (unique) {
    return unique.ownerName;
  }
  return typeof fromExt === 'string' ? fromExt : undefined;
}

function isConnectCycleWrapperType(schema: GraphQLSchema, type: GraphQLNamedType): boolean {
  const ext = (type.extensions || {}) as Record<string, unknown>;
  if (ext[MESH_CONNECT_CYCLE_WRAPPER_EXT] === true) {
    return true;
  }
  return looksLikeConnectCycleWrapper(schema, type);
}

/**
 * Copy `@inaccessible` from a cycle-wrapper's source object fields onto the
 * matching wrapper fields (same GraphQL names). If every wrapper field becomes
 * inaccessible, hide the wrapper type and any fields that return it (avoids
 * ONLY_INACCESSIBLE_CHILDREN / REFERENCED_INACCESSIBLE compose failures).
 */
function propagateInaccessibleToConnectCycleWrappers(schema: GraphQLSchema): GraphQLSchema {
  const withMirrored = mapSchema(schema, {
    [MapperKind.OBJECT_FIELD]: (fieldConfig, fieldName, typeName) => {
      const owner = schema.getType(typeName);
      if (!owner || !('getFields' in owner)) {
        return fieldConfig;
      }
      if (!isConnectCycleWrapperType(schema, owner)) {
        return fieldConfig;
      }
      const sourceName = resolveConnectCycleWrapperSourceName(schema, typeName, owner);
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

  // Hide wrappers (and any later types) that only have inaccessible fields, then
  // hide fields that return those types. Repeat until stable. Never mark root types
  // `@inaccessible` (Federation rejects that).
  return hideTypesWithOnlyInaccessibleFields(withMirrored);
}

/**
 * Iteratively mark non-root object types `@inaccessible` when every field is
 * already inaccessible, and mark fields that return those types inaccessible.
 */
function hideTypesWithOnlyInaccessibleFields(schema: GraphQLSchema): GraphQLSchema {
  const rootNames = getRootTypeNames(schema);
  let current = schema;
  // Bound by type-map size: each pass hides at least one type, so stability is
  // reached in at most |types| iterations (no fixed 64-step ceiling).
  const maxPasses = Math.max(1, Object.keys(schema.getTypeMap()).length + 1);
  for (let guard = 0; guard < maxPasses; guard++) {
    const toHide = new Set<string>();
    for (const type of Object.values(current.getTypeMap())) {
      if (!('getFields' in type)) continue;
      if (rootNames.has(type.name)) continue;
      if (getDirectiveExtensions(type as any)?.inaccessible?.length) continue;
      const fields = Object.values(type.getFields());
      if (!fields.length) continue;
      if (fields.every(f => getDirectiveExtensions(f as any)?.inaccessible?.length)) {
        toHide.add(type.name);
      }
    }
    if (!toHide.size) {
      return current;
    }
    current = mapSchema(current, {
      [MapperKind.OBJECT_TYPE]: type => {
        if (toHide.has(type.name)) {
          addInaccessibleDirective(type);
        }
        return type;
      },
      [MapperKind.OBJECT_FIELD]: fieldConfig => {
        const named = getNamedType(fieldConfig.type).name;
        if (toHide.has(named)) {
          const dirs = getDirectiveExtensions(fieldConfig);
          if (!dirs?.inaccessible?.length) {
            addInaccessibleDirective(fieldConfig);
          }
        }
        return fieldConfig;
      },
    });
  }
  return current;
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
        const selection = stripInaccessibleSelectionForType(
          connectArgs.selection,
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
 * Strip inaccessible Connectors picks for `typeName` at this brace depth only,
 * then recurse into nested blocks with each nest field's return type. Quote-aware
 * so enum remaps like `["{", "OPEN"]` are left alone.
 */
function stripInaccessibleSelectionForType(
  selection: string,
  typeName: string,
  schema: GraphQLSchema,
  inaccessibleByType: Map<string, Set<string>>,
): string {
  if (!selectionNeedsInaccessibleStrip(selection, typeName, schema, inaccessibleByType)) {
    return selection;
  }
  const removed = inaccessibleByType.get(typeName) || new Set<string>();
  const type = schema.getType(typeName);
  const fields = type && 'getFields' in type ? type.getFields() : undefined;
  const kept: string[] = [];
  for (const block of splitTopLevelConnectSelectionBlocks(selection)) {
    const fieldName = connectSelectionBlockFieldName(block);
    if (fieldName && removed.has(fieldName)) {
      continue;
    }
    const open = indexOfUnquoted(block, '{');
    if (open < 0 || !fieldName || !fields?.[fieldName]) {
      kept.push(block);
      continue;
    }
    const close = findMatchingBrace(block, open);
    if (close < 0) {
      kept.push(block);
      continue;
    }
    const nestedTypeName = getNamedType(fields[fieldName].type).name;
    const nestedBody = block.slice(open + 1, close);
    const nextNested = stripInaccessibleSelectionForType(
      nestedBody,
      nestedTypeName,
      schema,
      inaccessibleByType,
    );
    if (!nextNested.trim()) {
      continue;
    }
    kept.push(block.slice(0, open + 1) + nextNested + block.slice(close));
  }
  return kept
    .join('\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function selectionNeedsInaccessibleStrip(
  selection: string,
  typeName: string,
  schema: GraphQLSchema,
  inaccessibleByType: Map<string, Set<string>>,
  /**
   * Finite selection occurrences already inspected on this path, keyed by
   * `typeName\\0selection`. Sibling or nested occurrences with a different body
   * must still be inspected even when the return type repeats.
   */
  seenOccurrences: Set<string> = new Set(),
): boolean {
  if (inaccessibleByType.get(typeName)?.size) {
    return true;
  }
  const occurrenceKey = `${typeName}\0${selection}`;
  if (seenOccurrences.has(occurrenceKey)) {
    return false;
  }
  const type = schema.getType(typeName);
  if (!type || !('getFields' in type)) {
    return false;
  }
  const nextSeen = new Set(seenOccurrences);
  nextSeen.add(occurrenceKey);
  const fields = type.getFields();
  for (const block of splitTopLevelConnectSelectionBlocks(selection)) {
    const fieldName = connectSelectionBlockFieldName(block);
    const open = indexOfUnquoted(block, '{');
    if (!fieldName || open < 0 || !fields[fieldName]) continue;
    const close = findMatchingBrace(block, open);
    if (close < 0) continue;
    if (
      selectionNeedsInaccessibleStrip(
        block.slice(open + 1, close),
        getNamedType(fields[fieldName].type).name,
        schema,
        inaccessibleByType,
        nextSeen,
      )
    ) {
      return true;
    }
  }
  return false;
}

/** Top-level selection blocks (space- or newline-separated), brace/quote aware. */
function splitTopLevelConnectSelectionBlocks(selection: string): string[] {
  const blocks: string[] = [];
  let i = 0;
  const n = selection.length;
  while (i < n) {
    while (i < n && /\s/.test(selection[i])) i++;
    if (i >= n) break;
    const start = i;
    let braceDepth = 0;
    let parenDepth = 0;
    let bracketDepth = 0;
    let inQuote: '"' | "'" | null = null;
    let escape = false;
    while (i < n) {
      const ch = selection[i];
      if (inQuote) {
        if (escape) {
          escape = false;
        } else if (ch === '\\') {
          escape = true;
        } else if (ch === inQuote) {
          inQuote = null;
        }
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        inQuote = ch;
        i++;
        continue;
      }
      if (ch === '{') {
        braceDepth++;
        i++;
        continue;
      }
      if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        i++;
        continue;
      }
      if (ch === '(') {
        parenDepth++;
        i++;
        continue;
      }
      if (ch === ')') {
        parenDepth = Math.max(0, parenDepth - 1);
        i++;
        continue;
      }
      if (ch === '[') {
        bracketDepth++;
        i++;
        continue;
      }
      if (ch === ']') {
        bracketDepth = Math.max(0, bracketDepth - 1);
        i++;
        continue;
      }
      if (braceDepth === 0 && parenDepth === 0 && bracketDepth === 0 && /\s/.test(ch)) {
        // Bare pick: whitespace ends the block.
        // Alias/expression (`name: …`): keep the first value token with the alias
        // (`name: secret`), then split when a later token starts another named
        // selection (`secret: secret name` / `secret: rawSecret name`).
        const soFar = selection.slice(start, i);
        if (soFar.includes(':')) {
          if (ch === '\n') {
            break;
          }
          let j = i;
          while (j < n && /\s/.test(selection[j])) j++;
          const rest = selection.slice(j);
          if (
            /^(?:\?\?|\?!|->|\.|\[|\(|"|'|`|\$|@|\d)/.test(rest) ||
            (rest.startsWith(',') && parenDepth + bracketDepth > 0)
          ) {
            i++;
            continue;
          }
          // After `alias:`, the first identifier is the value, not a new pick.
          const afterColon = soFar.slice(soFar.indexOf(':') + 1).trim();
          if (!afterColon && /^[A-Za-z_][A-Za-z0-9_]*/.test(rest)) {
            i++;
            continue;
          }
          // After `??` / `?!`, the next literal/ident is still part of the value
          // (`secret: secret ?? null name` must keep `null` with the alias).
          if (
            /(?:\?\?|\?!)$/.test(afterColon) &&
            /^(?:null|true|false|[A-Za-z_][A-Za-z0-9_]*|\d)/.test(rest)
          ) {
            i++;
            continue;
          }
          if (/^[A-Za-z_][A-Za-z0-9_]*(?:\s*[:{]|\s|$)/.test(rest)) {
            break;
          }
          i++;
          continue;
        }
        break;
      }
      i++;
    }
    // Consume a following `{ … }` nest that belongs to this field name.
    while (i < n && /\s/.test(selection[i]) && selection[i] !== '\n') i++;
    if (i < n && selection[i] === '{') {
      const close = findMatchingBrace(selection, i);
      i = close < 0 ? n : close + 1;
    }
    const block = selection.slice(start, i).trim();
    if (block) blocks.push(block);
  }
  return blocks;
}

function connectSelectionBlockFieldName(block: string): string | undefined {
  const trimmed = block.trim();
  if (!trimmed) return undefined;
  const m = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)/);
  return m?.[1];
}

function indexOfUnquoted(source: string, needle: string): number {
  let inQuote: '"' | "'" | null = null;
  let escape = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (inQuote) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      continue;
    }
    if (ch === needle) return i;
  }
  return -1;
}

function findMatchingBrace(source: string, openIndex: number): number {
  let depth = 0;
  let inQuote: '"' | "'" | null = null;
  let escape = false;
  for (let i = openIndex; i < source.length; i++) {
    const ch = source[i];
    if (inQuote) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}
