import { doTypesOverlap, isAbstractType, isCompositeType, Kind } from 'graphql';
import type {
  DirectiveNode,
  FragmentDefinitionNode,
  GraphQLSchema,
  InlineFragmentNode,
  SelectionNode,
} from 'graphql';
import type { PathSegment, StitchRunIfClause } from '../../types.js';
import { skipIncludeGateFromDirectives } from '../local/nodeMetaMore.js';

type Clauses = readonly StitchRunIfClause[] | null;

/** One place where the client selects a field, with every condition that applies there. */
export interface ClientField {
  name: string;
  responseKey: string;
  /** `@skip` / `@include` of the field and of everything around it (AND), `null` for never. */
  clauses: Clauses;
  /** Type conditions between the parent object and the field. */
  typeConditions: readonly string[];
  selections: readonly SelectionNode[];
}

/** Add the conditions of `directives`, or `null` when they can never hold together. */
function withDirectives(
  clauses: Clauses,
  directives: readonly DirectiveNode[] | undefined,
): Clauses {
  if (clauses == null || !directives?.length) {
    return clauses;
  }
  const gate = skipIncludeGateFromDirectives(directives);
  if ('omit' in gate) {
    return null;
  }
  let out = clauses;
  for (const clause of gate.clauses) {
    const same = out.find(c => c.variable === clause.variable);
    if (same == null) {
      out = [...out, clause];
    } else if (same.equals !== clause.equals) {
      return null;
    }
  }
  return out;
}

/** Selections to read per operation. Fragments that spread each other can multiply. */
const MAX_SELECTIONS = 50_000;

/** What the client selects at a response path, looked up lazily and once per path. */
export class ClientFields {
  private readonly byPath = new Map<string, readonly ClientField[]>();
  private selectionsRead = 0;

  constructor(
    private readonly schema: GraphQLSchema,
    private readonly fragments: Record<string, FragmentDefinitionNode>,
    rootSelections: readonly SelectionNode[],
  ) {
    this.byPath.set('', this.collect(rootSelections, [], [], [], new Set()));
  }

  /** True when the operation is too large to read, so what {@link at} returns is not complete. */
  get incomplete(): boolean {
    return this.selectionsRead > MAX_SELECTIONS;
  }

  /** Fields selected on the objects at `path`. Empty when the client does not select `path`. */
  at(path: readonly PathSegment[]): readonly ClientField[] {
    const segments = path.filter(segment => typeof segment === 'string');
    const key = segments.join('\0');
    let fields = this.byPath.get(key);
    if (fields == null) {
      const responseKey = segments.at(-1);
      const out: ClientField[] = [];
      const spreads = new Set<string>();
      for (const parent of this.at(segments.slice(0, -1))) {
        if (parent.responseKey === responseKey) {
          this.collect(parent.selections, parent.clauses, [], out, spreads);
        }
      }
      fields = out;
      this.byPath.set(key, fields);
    }
    return fields;
  }

  isAbstract(typeName: string | undefined): boolean {
    return typeName != null && isAbstractType(this.schema.getType(typeName));
  }

  /** False when no object of type `typeName` can match every one of `conditions`. */
  canApply(conditions: readonly string[], typeName: string | undefined): boolean {
    const type = typeName == null ? undefined : this.schema.getType(typeName);
    return (
      !isCompositeType(type) ||
      conditions.every(condition => {
        const other = this.schema.getType(condition);
        return !isCompositeType(other) || doTypesOverlap(this.schema, type, other);
      })
    );
  }

  private collect(
    selections: readonly SelectionNode[],
    clauses: Clauses,
    typeConditions: readonly string[],
    out: ClientField[],
    spreads: Set<string>,
  ): ClientField[] {
    for (const selection of selections) {
      if (++this.selectionsRead > MAX_SELECTIONS) {
        break;
      }
      const own = withDirectives(clauses, selection.directives);
      if (selection.kind === Kind.FIELD) {
        out.push({
          name: selection.name.value,
          responseKey: selection.alias?.value ?? selection.name.value,
          clauses: own,
          typeConditions,
          selections: selection.selectionSet?.selections ?? [],
        });
        continue;
      }
      let fragment: FragmentDefinitionNode | InlineFragmentNode | undefined;
      if (selection.kind === Kind.FRAGMENT_SPREAD) {
        // The same fragment under the same conditions adds nothing.
        const spread = JSON.stringify([selection.name.value, own, typeConditions]);
        if (spreads.has(spread)) {
          continue;
        }
        spreads.add(spread);
        fragment = this.fragments[selection.name.value];
      } else {
        fragment = selection;
      }
      if (fragment != null) {
        const condition = fragment.typeCondition?.name.value;
        this.collect(
          fragment.selectionSet.selections,
          own,
          condition == null || typeConditions.includes(condition)
            ? typeConditions
            : [...typeConditions, condition],
          out,
          spreads,
        );
      }
    }
    return out;
  }
}
