import type { ExecutionRequest, ExecutionResult } from '@graphql-tools/utils';
import { checkResultAndHandleErrors } from './checkResultAndHandleErrors.js';
import {
  getDelegatedClientKeys as getDelegatedClientKeysImport,
  isolateDelegatedDocument as isolateDelegatedDocumentImport,
} from './clientKeys/delegatedClientKeys.js';
import { finalizeGatewayRequest } from './finalizeGatewayRequest.js';
import { prepareDeferredSelections } from './prepareDeferredSelections.js';
import { prepareGatewayDocument } from './prepareGatewayDocument.js';
import { type DelegationContext, type Transform } from './types.js';

// Capture live ESM bindings once (vitest / Vite module-runner export-getter tax).
const getDelegatedClientKeys = getDelegatedClientKeysImport;
const isolateDelegatedDocument = isolateDelegatedDocumentImport;

interface Transformation<TContext> {
  transform: Transform<any, TContext>;
  context: Record<string, any>;
}

export class Transformer<TContext extends Record<string, any> = Record<string, any>> {
  private transformations: Array<Transformation<TContext>> = [];
  private delegationContext: DelegationContext<TContext>;
  private hasOverlappingAliases = false;

  constructor(context: DelegationContext<TContext>) {
    this.delegationContext = context;
    const transforms = context.transforms;
    const delegationTransforms = transforms.slice().reverse();
    for (const transform of delegationTransforms) {
      this.addTransform(transform);
    }
  }

  private addTransform(transform: Transform<any, TContext>, context = {}) {
    this.transformations.push({ transform, context });
  }

  public transformRequest(originalRequest: ExecutionRequest): ExecutionRequest {
    const clientKeys = getDelegatedClientKeys(this.delegationContext.info);
    const document =
      clientKeys == null
        ? originalRequest.document
        : isolateDelegatedDocument(originalRequest.document, clientKeys);
    let request = {
      ...originalRequest,
      document: prepareGatewayDocument(
        prepareDeferredSelections(document, this.delegationContext),
        this.delegationContext,
      ),
    };

    for (const transformation of this.transformations) {
      if (transformation.transform.transformRequest) {
        request = transformation.transform.transformRequest(
          request,
          this.delegationContext,
          transformation.context,
        );
      }
    }

    return finalizeGatewayRequest(request, this.delegationContext, () => {
      this.hasOverlappingAliases = true;
    });
  }

  public transformResult(originalResult: ExecutionResult) {
    let result = originalResult;
    // from right to left
    for (let i = this.transformations.length - 1; i >= 0; i--) {
      const transformation = this.transformations[i];
      if (transformation?.transform.transformResult) {
        result = transformation.transform.transformResult(
          result,
          this.delegationContext,
          transformation.context,
        );
      }
    }
    if (this.hasOverlappingAliases) {
      result = removeOverlappingAliases(result);
    }
    return checkResultAndHandleErrors(result, this.delegationContext);
  }
}

function removeOverlappingAliases(result: any): any {
  if (result != null) {
    if (Array.isArray(result)) {
      return result.map(removeOverlappingAliases);
    } else if (typeof result === 'object') {
      const newResult: Record<string, any> = {};
      for (const key in result) {
        if (key.startsWith('_nullable_') || key.startsWith('_nonNullable_')) {
          const newKey = key.replace(/^_nullable_/, '').replace(/^_nonNullable_/, '');
          newResult[newKey] = removeOverlappingAliases(result[key]);
        } else {
          newResult[key] = removeOverlappingAliases(result[key]);
        }
      }
      return newResult;
    }
  }
  return result;
}
