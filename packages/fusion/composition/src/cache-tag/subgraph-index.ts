import type {
  DocumentNode,
  FieldDefinitionNode,
  InputValueDefinitionNode,
  OperationDefinitionNode,
  SelectionSetNode,
  TypeNode,
} from 'graphql';
import { Kind, parse } from 'graphql';
import { getQueryTypeName, getStringArg } from './format.js';

const BUILTIN_SCALARS = new Set(['ID', 'String', 'Int', 'Float', 'Boolean']);

export interface SubgraphObjectInfo {
  fields: Map<string, FieldDefinitionNode>;
  resolvableKeys: SelectionSetNode[];
}

export interface SubgraphIndex {
  queryTypeName: string;
  objects: Map<string, SubgraphObjectInfo>;
  inputObjects: Map<string, Map<string, InputValueDefinitionNode>>;
  scalars: Set<string>;
  enums: Set<string>;
}

export function buildSubgraphIndex(doc: DocumentNode, keyLocalNames: Set<string>): SubgraphIndex {
  const queryTypeName = getQueryTypeName(doc);
  const objects = new Map<string, SubgraphObjectInfo>();
  const inputObjects = new Map<string, Map<string, InputValueDefinitionNode>>();
  const scalars = new Set<string>(BUILTIN_SCALARS);
  const enums = new Set<string>();

  for (const def of doc.definitions) {
    switch (def.kind) {
      case Kind.OBJECT_TYPE_DEFINITION:
      case Kind.OBJECT_TYPE_EXTENSION: {
        let info = objects.get(def.name.value);
        if (!info) {
          info = { fields: new Map(), resolvableKeys: [] };
          objects.set(def.name.value, info);
        }
        for (const field of def.fields || []) {
          info.fields.set(field.name.value, field);
        }
        for (const dir of def.directives || []) {
          if (!keyLocalNames.has(dir.name.value)) {
            continue;
          }
          const resolvableArg = dir.arguments?.find(a => a.name.value === 'resolvable');
          if (resolvableArg?.value.kind === Kind.BOOLEAN && resolvableArg.value.value === false) {
            continue;
          }
          const fieldsStr = getStringArg(dir, 'fields');
          if (!fieldsStr) {
            continue;
          }
          const parsedSelSet = parseFieldSet(fieldsStr);
          if (parsedSelSet) {
            info.resolvableKeys.push(parsedSelSet);
          }
        }
        break;
      }
      case Kind.INPUT_OBJECT_TYPE_DEFINITION:
      case Kind.INPUT_OBJECT_TYPE_EXTENSION: {
        let fields = inputObjects.get(def.name.value);
        if (!fields) {
          fields = new Map();
          inputObjects.set(def.name.value, fields);
        }
        for (const field of def.fields || []) {
          fields.set(field.name.value, field);
        }
        break;
      }
      case Kind.SCALAR_TYPE_DEFINITION:
      case Kind.SCALAR_TYPE_EXTENSION:
        scalars.add(def.name.value);
        break;
      case Kind.ENUM_TYPE_DEFINITION:
      case Kind.ENUM_TYPE_EXTENSION:
        enums.add(def.name.value);
        break;
    }
  }

  return { queryTypeName, objects, inputObjects, scalars, enums };
}

function parseFieldSet(fieldsStr: string): SelectionSetNode | undefined {
  try {
    const doc = parse(`{ ${fieldsStr} }`, { noLocation: true });
    const op = doc.definitions[0] as OperationDefinitionNode | undefined;
    if (op?.kind === Kind.OPERATION_DEFINITION) {
      return op.selectionSet;
    }
  } catch {
    // Let Guild report invalid @key(fields:) syntax.
  }
  return undefined;
}

export function selectionSetContainsPath(
  selectionSet: SelectionSetNode,
  path: string[],
  index = 0,
): boolean {
  const segment = path[index];
  const isLast = index === path.length - 1;
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD && selection.name.value === segment) {
      if (isLast) {
        return !selection.selectionSet;
      }
      if (
        selection.selectionSet &&
        selectionSetContainsPath(selection.selectionSet, path, index + 1)
      ) {
        return true;
      }
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      if (selectionSetContainsPath(selection.selectionSet, path, index)) {
        return true;
      }
    }
  }
  return false;
}

function unwrapTypeNode(typeNode: TypeNode): { namedType: string; isList: boolean } {
  let current: TypeNode = typeNode;
  let isList = false;
  while (current.kind !== Kind.NAMED_TYPE) {
    if (current.kind === Kind.LIST_TYPE) {
      isList = true;
    }
    current = current.type;
  }
  return { namedType: current.name.value, isList };
}

export function validateObjectFieldPathIsLeaf(
  index: SubgraphIndex,
  rootTypeName: string,
  path: string[],
): string | undefined {
  let currentTypeName = rootTypeName;
  for (let i = 0; i < path.length; i++) {
    const seg = path[i];
    const obj = index.objects.get(currentTypeName);
    const field = obj?.fields.get(seg);
    if (!field) {
      return `references unknown field "${seg}" on type "${currentTypeName}"`;
    }
    const { namedType, isList } = unwrapTypeNode(field.type);
    if (isList) {
      return `cannot traverse or interpolate list field "${currentTypeName}.${seg}"`;
    }
    if (i === path.length - 1) {
      if (!index.scalars.has(namedType) && !index.enums.has(namedType)) {
        return `must resolve to a scalar or enum type, got "${namedType}"`;
      }
      return undefined;
    }
    if (!index.objects.has(namedType)) {
      return `cannot traverse into non-object type "${namedType}" at "${seg}"`;
    }
    currentTypeName = namedType;
  }
  return undefined;
}

export function validateFieldArgPathIsLeaf(
  index: SubgraphIndex,
  field: FieldDefinitionNode,
  path: string[],
): string | undefined {
  const rootArg = field.arguments?.find(arg => arg.name.value === path[0]);
  if (!rootArg) {
    return `references unknown argument "${path[0]}"`;
  }
  let currentType = unwrapTypeNode(rootArg.type);
  if (currentType.isList) {
    return `cannot traverse or interpolate list argument "${path[0]}"`;
  }
  for (let i = 1; i < path.length; i++) {
    const seg = path[i];
    const inputFields = index.inputObjects.get(currentType.namedType);
    if (!inputFields) {
      return `cannot traverse into non-input-object type "${currentType.namedType}" at "${seg}"`;
    }
    const inputField = inputFields.get(seg);
    if (!inputField) {
      return `references unknown input field "${seg}" on "${currentType.namedType}"`;
    }
    currentType = unwrapTypeNode(inputField.type);
    if (currentType.isList) {
      return `cannot traverse or interpolate list input field "${currentType.namedType}.${seg}"`;
    }
  }
  if (!index.scalars.has(currentType.namedType) && !index.enums.has(currentType.namedType)) {
    return `must resolve to a scalar or enum type, got "${currentType.namedType}"`;
  }
  return undefined;
}
