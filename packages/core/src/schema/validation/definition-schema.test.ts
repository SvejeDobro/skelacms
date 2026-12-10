import type Type from 'typebox';
import { describe, expectTypeOf, test } from 'vitest';

import type { CollectionDefinition } from '../collection-definition.ts';
import type { FieldDefinition } from '../field-definition.ts';
import type { CollectionDefinitionSchema, FieldDefinitionSchema } from './definition-schema.ts';

// The definition types and the schemas describe the same thing twice. These
// tests fail in "pnpm typecheck" as soon as the two differ, in either
// direction: an option added to one and not to the other, or a changed type.

/** The same type without `readonly`, which the schemas do not express. */
type Writable<T> = T extends (infer Item)[] | readonly (infer Item)[]
  ? Writable<Item>[]
  : T extends object
    ? { -readonly [Key in keyof T]: Writable<T[Key]> }
    : T;

describe('the schemas and the definition types are the same', () => {
  test('fields', () => {
    expectTypeOf<Type.Static<typeof FieldDefinitionSchema>>().toEqualTypeOf<
      Writable<FieldDefinition>
    >();
  });

  test('collections', () => {
    expectTypeOf<Type.Static<typeof CollectionDefinitionSchema>>().toEqualTypeOf<
      Writable<CollectionDefinition>
    >();
  });
});
