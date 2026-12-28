import type { GraphQLError } from 'graphql';
import { relocatedError } from '@graphql-tools/utils';
import type { ClientObject, ResponsePath } from './selection.js';

/** Errors that only say that a value is missing, not why. */
function isConsequence({ message, extensions }: GraphQLError): boolean {
  return (
    message.startsWith('Cannot return null for non-nullable field ') ||
    extensions?.code === 'SATISFIABILITY_ERROR'
  );
}

/** Errors that are already in the result, found by the paths they explain. */
export class PlacedErrors {
  readonly errors: Error[] = [];
  private byPrefix = new Map<string, number>();
  private failedKeys = new Map<string, Set<string>>();

  add(error: Error, isNull: boolean): void {
    const index = this.errors.push(error) - 1;
    const path = (error as GraphQLError).path ?? [];
    let prefix = '';
    for (const segment of path) {
      if (isNull && typeof segment === 'string') {
        const key = `${prefix}\0${error.message}`;
        const keys = this.failedKeys.get(key) ?? new Set();
        this.failedKeys.set(key, keys.add(segment));
      }
      prefix += `.${segment}`;
      if (!this.byPrefix.has(prefix)) {
        this.byPrefix.set(prefix, index);
      }
    }
  }

  /** Report `error` at a null field, unless another error explains that null. */
  report(error: GraphQLError, path: ResponsePath): boolean {
    const index = this.byPrefix.get(path.map(segment => `.${segment}`).join(''));
    const relocated = relocatedError(error, path);
    if (index == null) {
      this.add(relocated, true);
      return true;
    }
    if (!isConsequence(this.errors[index] as GraphQLError)) {
      return false;
    }
    this.errors[index] = relocated;
    return true;
  }

  /** The client can have the failed field under another name, with its own error. */
  hasFailedField(object: ClientObject, fieldName: string, { message }: GraphQLError): boolean {
    const prefix = object.path.map(segment => `.${segment}`).join('');
    const keys = this.failedKeys.get(`${prefix}\0${message}`) ?? [];
    return [...keys].some(key => object.fields.get(key)?.fieldName === fieldName);
  }
}
