import { library } from './library.js';
import { market } from './market.js';
import { shop } from './shop.js';
import { travel } from './travel.js';

export interface SchemaDefinition {
  /** How the subgraphs describe their keys. */
  directives: 'federation' | 'stitching';
  subgraphs: Readonly<Record<string, string>>;
}

export const SCHEMAS = {
  shop: { directives: 'federation', subgraphs: shop },
  library: { directives: 'federation', subgraphs: library },
  travel: { directives: 'federation', subgraphs: travel },
  market: { directives: 'stitching', subgraphs: market },
} satisfies Record<string, SchemaDefinition>;

export type SchemaName = keyof typeof SCHEMAS;

export const SCHEMA_NAMES = Object.keys(SCHEMAS) as SchemaName[];
