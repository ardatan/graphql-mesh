/**
 * Runtime values available to JSONSelection evaluation.
 */

export type JSONSelectionVars = {
  args: Record<string, any>;
  thisValue: any;
  env: Record<string, string | undefined>;
  context: any;
  config?: Record<string, any>;
  batch?: Record<string, any>;
};

/** Runtime values available to JSONSelection / errors mapping. */
export type JSONSelectionExtras = {
  status?: number;
  responseHeaders?: Headers;
  /** Virtual connectors / path templates: resolve `$args` / `$this` in selections. */
  vars?: JSONSelectionVars;
  /**
   * Value bound to `@` inside a method argument (`->map`, `->filter`, `->echo`, …).
   * `$` stays the enclosing selection root / parent; only `@` moves with the method.
   */
  at?: any;
  /**
   * Object-literal match arms (`[@, { postal_code }]`) project bare fields from this
   * value while `$` / `$.…` keep the enclosing selection root.
   */
  objectLitRoot?: any;
};
