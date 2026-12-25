export type Comparison = 'eq' | 'ne' | 'lt' | 'lte' | 'gt' | 'gte';
export type TextMatch = 'contains' | 'startsWith';
/** What a filter asks of a list (ADR 0182): that it holds one value, every one of several, or at least one of them. */
export type ListMatch = 'has' | 'hasAll' | 'hasAny';
export type FilterOperator = Comparison | TextMatch | ListMatch | 'in' | 'null';
