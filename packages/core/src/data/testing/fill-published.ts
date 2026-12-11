import { escapeIdentifier, escapeLiteral } from 'pg';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { buildStorageModel, collectionIdOf, isLocaleTable } from '../migrations/storage-model.ts';
import type { TestInstallation } from './test-installation.ts';

/**
 * **Temporary, until publishing exists (prototype pull request 8).** Copies
 * documents from `content` to `published`, as the superuser, so that reads
 * of the published perspective have something to read.
 *
 * Pull request 8 moves the tests that use this to the real publish and
 * removes it (plan repository, ADR 0073): a helper that stays would drift
 * from what publishing does.
 *
 * The columns are those of the storage model of `published`, so a private
 * field is not copied, as publishing will not copy it.
 */
export async function copyToPublished(
  installation: TestInstallation,
  collection: CollectionDefinition,
  ids: readonly string[],
): Promise<void> {
  const { model } = buildStorageModel([collection]);
  if (model === undefined) throw new Error('The collection has no storage model.');
  if (ids.length === 0) return;
  const list = ids.map((id) => escapeLiteral(id)).join(', ');
  const tables = model.tables
    .filter((table) => table.schema === 'published' && collectionIdOf(table) === collection.id)
    // The main table first: the rows of the locales refer to it.
    .sort((left, right) => Number(isLocaleTable(left)) - Number(isLocaleTable(right)));

  for (const table of tables) {
    const name = escapeIdentifier(table.name);
    const key = isLocaleTable(table) ? '_document_id' : 'id';
    const source = (column: string): string => {
      switch (column) {
        case '_published_at':
          return 'pg_catalog.now()';
        case '_published_by':
          return 'null';
        case '_published_version':
          return '_version';
        default:
          return escapeIdentifier(column);
      }
    };
    if (!isLocaleTable(table)) {
      await installation.asSuperuser(`delete from published.${name} where id in (${list})`);
    }
    await installation.asSuperuser(
      `insert into published.${name} (${table.columns.map((column) => escapeIdentifier(column.name)).join(', ')})
       select ${table.columns.map((column) => source(column.name)).join(', ')}
       from content.${name} where ${key} in (${list})`,
    );
  }
}
