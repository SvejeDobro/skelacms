export type Comparison = 'eq' | 'ne' | 'lt' | 'lte' | 'gt' | 'gte';
export type TextMatch = 'contains' | 'startsWith';
export type FilterOperator = Comparison | TextMatch | 'in' | 'null';
