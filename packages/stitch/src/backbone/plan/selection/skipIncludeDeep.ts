import { Kind, type DirectiveNode, type FieldNode, type SelectionSetNode } from 'graphql';
import { stripOwnSkipIncludeDirectives } from '../complete/runIfRoot.js';
import { isUnconditionallyOmittedByDirectives } from '../local/nodeMeta.js';
import { isSkipOrIncludeDirective } from './mergeFieldsOccupancy.js';
import { selectionSetOf } from './setBasics.js';

/** Literal `@skip(if: true)` / `@include(if: false)` - never plan this field. */
export function isUnconditionallyOmittedBySkipInclude(field: FieldNode): boolean {
  return isUnconditionallyOmittedByDirectives(field.directives);
}

const strippedGates = new WeakMap<FieldNode, readonly DirectiveNode[]>();

/** `@skip` / `@include` that apply to `field`, including those `stripSkipIncludeDeep` removed. */
export function skipIncludeGatesOf(field: FieldNode): readonly DirectiveNode[] {
  return strippedGates.get(field) ?? (field.directives ?? []).filter(isSkipOrIncludeDirective);
}

/** Deep-strip `@skip`/`@include` so DPB/collectSubFields keeps every branch. */
export function stripSkipIncludeDeep(
  selectionSet: SelectionSetNode,
  parentGates: readonly DirectiveNode[] = [],
): SelectionSetNode {
  return selectionSetOf(
    selectionSet.selections.map(sel => {
      const gates = [...parentGates, ...(sel.directives ?? []).filter(isSkipOrIncludeDirective)];
      if (sel.kind === Kind.FIELD) {
        const cleaned = stripOwnSkipIncludeDirectives(sel);
        if (!cleaned.selectionSet && !gates.length) {
          return cleaned;
        }
        // Always a new node: one fragment can be used under different gates.
        const stripped: FieldNode = cleaned.selectionSet
          ? { ...cleaned, selectionSet: stripSkipIncludeDeep(cleaned.selectionSet) }
          : { ...cleaned };
        if (gates.length) {
          strippedGates.set(stripped, gates);
        }
        return stripped;
      }
      if (sel.kind === Kind.INLINE_FRAGMENT) {
        const directives = sel.directives?.filter(d => !isSkipOrIncludeDirective(d));
        return {
          ...sel,
          directives: directives?.length ? directives : undefined,
          selectionSet: stripSkipIncludeDeep(sel.selectionSet, gates),
        };
      }
      return sel;
    }),
  );
}
