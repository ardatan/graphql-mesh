import { Kind, type FieldNode, type SelectionSetNode } from 'graphql';
import { stripOwnSkipIncludeDirectives } from '../complete/runIfRoot.js';
import { isUnconditionallyOmittedByDirectives } from '../local/nodeMeta.js';
import { selectionSetOf } from './setBasics.js';

/** Literal `@skip(if: true)` / `@include(if: false)` - never plan this field. */
export function isUnconditionallyOmittedBySkipInclude(field: FieldNode): boolean {
  return isUnconditionallyOmittedByDirectives(field.directives);
}

/** Deep-strip `@skip`/`@include` so DPB/collectSubFields keeps every branch. */
export function stripSkipIncludeDeep(selectionSet: SelectionSetNode): SelectionSetNode {
  return selectionSetOf(
    selectionSet.selections.map(sel => {
      if (sel.kind === Kind.FIELD) {
        const cleaned = stripOwnSkipIncludeDirectives(sel);
        return cleaned.selectionSet
          ? { ...cleaned, selectionSet: stripSkipIncludeDeep(cleaned.selectionSet) }
          : cleaned;
      }
      if (sel.kind === Kind.INLINE_FRAGMENT) {
        const directives = sel.directives?.filter(
          d => d.name.value !== 'skip' && d.name.value !== 'include',
        );
        return {
          ...sel,
          directives: directives?.length ? directives : undefined,
          selectionSet: stripSkipIncludeDeep(sel.selectionSet),
        };
      }
      return sel;
    }),
  );
}
