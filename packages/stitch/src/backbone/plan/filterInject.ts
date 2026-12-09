import {
  isInterfaceType,
  Kind,
  type DirectiveNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
  type GraphQLSchema,
  type GraphQLUnionType,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import { stampSkipIncludeOntoFields } from './selection/skipIncludeStamp.js';

/**
 * Collect client field nodes that apply to a concrete implementer of an
 * interface/union: shared fields on the abstract type + fields from matching
 * inline fragments / spreads.
 */
export function collectFieldsForConcreteType(
  abstractType: GraphQLInterfaceType | GraphQLUnionType,
  concrete: GraphQLObjectType,
  selectionSet: SelectionSetNode,
  fragments: Record<string, FragmentDefinitionNode>,
  schema: GraphQLSchema,
): FieldNode[] {
  const fields: FieldNode[] = [];
  const concreteFields = concrete.getFields();

  const visit = (
    selections: readonly SelectionNode[],
    underConcreteFragment: boolean,
    parentGates: readonly DirectiveNode[] | undefined,
  ) => {
    for (const sel of selections) {
      if (sel.kind === Kind.FIELD) {
        const stamped = stampSkipIncludeOntoFields([sel], parentGates)[0]!;
        if (sel.name.value === '__typename') {
          fields.push(stamped);
          continue;
        }
        // Shared interface fields, or fields selected under a matching fragment
        if (
          underConcreteFragment ||
          (isInterfaceType(abstractType) && abstractType.getFields()[sel.name.value] != null)
        ) {
          if (concreteFields[sel.name.value] != null || sel.name.value === '__typename') {
            fields.push(stamped);
          }
        }
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        const cond = sel.typeCondition?.name.value;
        const gates = [...(parentGates ?? []), ...(sel.directives ?? [])];
        if (!cond || cond === concrete.name || cond === abstractType.name) {
          visit(
            sel.selectionSet.selections,
            cond === concrete.name || underConcreteFragment,
            gates,
          );
        } else {
          // Fragment on a sibling interface the concrete also implements
          const t = schema.getType(cond);
          if (isInterfaceType(t) && concrete.getInterfaces().some(i => i.name === cond)) {
            visit(sel.selectionSet.selections, true, gates);
          }
        }
      } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = fragments[sel.name.value];
        if (!fragment) {
          continue;
        }
        const cond = fragment.typeCondition.name.value;
        const gates = [
          ...(parentGates ?? []),
          ...(fragment.directives ?? []),
          ...(sel.directives ?? []),
        ];
        if (cond === concrete.name || cond === abstractType.name) {
          visit(
            fragment.selectionSet.selections,
            cond === concrete.name || underConcreteFragment,
            gates,
          );
        } else {
          // `...NodeFragment` on Node under a Vehicle union: apply when the
          // concrete implements that interface (same as inline `... on Node`).
          const t = schema.getType(cond);
          if (isInterfaceType(t) && concrete.getInterfaces().some(i => i.name === cond)) {
            visit(fragment.selectionSet.selections, true, gates);
          }
        }
      }
    }
  };

  visit(selectionSet.selections, false, undefined);
  return fields;
}
