import { isAbstractType, type GraphQLSchema } from 'graphql';

export interface FieldCoverage {
  /** Fields selected without a type condition. */
  names: Set<string>;
  mark(fieldName: string, typeCondition?: string | null): void;
  has(fieldName: string, typeName?: string): boolean;
}

/**
 * Tracks which fields the root fetches select. Fields under a type condition stay
 * separate, so that `Book.title` does not suppress `Movie.title`.
 */
export function createFieldCoverage(schema: GraphQLSchema): FieldCoverage {
  const names = new Set<string>();
  const byType = new Map<string, Set<string>>();
  return {
    names,
    mark(fieldName, typeCondition) {
      if (!typeCondition) {
        names.add(fieldName);
        return;
      }
      let set = byType.get(typeCondition);
      if (!set) {
        set = new Set();
        byType.set(typeCondition, set);
      }
      set.add(fieldName);
    },
    has(fieldName, typeName) {
      if (names.has(fieldName)) {
        return true;
      }
      if (!typeName) {
        return false;
      }
      if (byType.get(typeName)?.has(fieldName)) {
        return true;
      }
      // Abstract parent (Media.publisher): a selection under any concrete arm
      // (`... on Book { publisher }`) counts, to avoid planning the owner again for
      // @provides leaves that are already on the root fetch.
      const type = schema.getType(typeName);
      return (
        isAbstractType(type) &&
        schema.getPossibleTypes(type).some(pt => byType.get(pt.name)?.has(fieldName))
      );
    },
  };
}
