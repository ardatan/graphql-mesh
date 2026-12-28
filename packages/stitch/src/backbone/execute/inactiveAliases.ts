import { isObjectType, Kind, type DirectiveNode, type SelectionSetNode } from 'graphql';
import { ensureVariableValue } from '../runIf.js';
import type { BackboneExecutionContext, StitchBatchAlias } from '../types.js';

/**
 * An inactive alias stays in the document, which is fine when no key has its type or when
 * its own `@skip` and `@include` leave out all of its fields.
 */
export function inactiveAliasesSelectNothing(
  aliases: readonly StitchBatchAlias[],
  activeAliases: readonly StitchBatchAlias[],
  ctx: BackboneExecutionContext,
): boolean {
  if (activeAliases.length === aliases.length) {
    return true;
  }
  const activeTypes = new Set(activeAliases.map(alias => alias.entityTypeName));
  return aliases.every(
    alias =>
      isObjectType(ctx.schema.getType(alias.entityTypeName)) &&
      (activeAliases.includes(alias) ||
        !activeTypes.has(alias.entityTypeName) ||
        selectsNothingNow(alias.selectionSet, ctx)),
  );
}

function selectsNothingNow(selectionSet: SelectionSetNode, ctx: BackboneExecutionContext): boolean {
  return selectionSet.selections.every(sel => {
    if (sel.kind === Kind.FRAGMENT_SPREAD) {
      return false;
    }
    if (sel.kind === Kind.FIELD && sel.name.value === '__typename' && !sel.alias) {
      return true;
    }
    if (leftOut(sel.directives, ctx)) {
      return true;
    }
    return sel.kind === Kind.INLINE_FRAGMENT && selectsNothingNow(sel.selectionSet, ctx);
  });
}

function leftOut(
  directives: readonly DirectiveNode[] | undefined,
  ctx: BackboneExecutionContext,
): boolean {
  return (
    directives?.some(directive => {
      const name = directive.name.value;
      if (name !== 'skip' && name !== 'include') {
        return false;
      }
      const arg = directive.arguments?.find(a => a.name.value === 'if')?.value;
      let value: unknown;
      if (arg?.kind === Kind.BOOLEAN) {
        value = arg.value;
      } else if (arg?.kind === Kind.VARIABLE) {
        value = ensureVariableValue(ctx.variableValues ?? {}, arg.name.value, ctx.variableCoercers);
      } else {
        return false;
      }
      return name === 'skip' ? value === true : value === false;
    }) ?? false
  );
}
