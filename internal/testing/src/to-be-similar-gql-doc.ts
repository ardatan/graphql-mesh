import { parse, print, type ASTNode, type DefinitionNode, type DocumentNode } from 'graphql';
import { diff } from 'jest-diff';
import { compareNodes } from '@graphql-tools/utils';

declare global {
  namespace jest {
    interface Matchers<R, T> {
      /**
       * Normalizes whitespace and performs string comparisons
       */
      toBeSimilarGqlDoc(expected: string): R;
    }
  }
}

function sortRecursive(a: ASTNode) {
  for (const attrStr in a) {
    const attr = attrStr as keyof ASTNode;
    const attrValue = a[attr];
    if (attrValue instanceof Array) {
      if (attrValue.length === 1) {
        sortRecursive(attrValue[0]);
        continue;
      }
      // Directive order is significant for some serializers/comparisons — keep it.
      // List-value order is also significant — recurse without reordering.
      if (attrStr === 'directives' || attrStr === 'values') {
        for (const child of attrValue) {
          sortRecursive(child);
        }
        continue;
      }
      attrValue.sort((b: ASTNode, c: ASTNode) => {
        sortRecursive(b);
        sortRecursive(c);
        const cmp = compareNodes(b, c);
        if (cmp !== 0) {
          return cmp;
        }
        // Inline fragments share kind with no name/alias — print as tie-break
        // so selection order normalizes stably under reversed input.
        const pb = print(b);
        const pc = print(c);
        return pb < pc ? -1 : pb > pc ? 1 : 0;
      });
    } else if (
      attrValue != null &&
      typeof attrValue === 'object' &&
      'kind' in (attrValue as object)
    ) {
      // Recurse into object-valued children (e.g. selectionSet, type, defaultValue)
      // so nested argument order normalizes the same as top-level arrays.
      // `loc` is Location (also an object); cast via unknown for the kind guard.
      sortRecursive(attrValue as unknown as ASTNode);
    }
  }
}

function normalizeDocumentString(docStr: string) {
  const doc = parse(docStr, { noLocation: true }) as DocumentNode & {
    definitions: DefinitionNode[];
  };
  sortRecursive(doc);
  return print(doc);
}

expect.extend({
  toBeSimilarGqlDoc(received: string, expected: string) {
    const strippedReceived = normalizeDocumentString(received);
    const strippedExpected = normalizeDocumentString(expected);

    if (strippedReceived.trim() === strippedExpected.trim()) {
      return {
        message: () =>
          `expected
       ${received}
       not to be a string containing (ignoring indents)
       ${expected}`,
        pass: true,
      };
    } else {
      return {
        message: () => diff(strippedExpected, strippedReceived) || '',
        pass: false,
      };
    }
  },
});
