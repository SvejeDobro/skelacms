import type { CollectionDefinition, SortRule } from '../../schema/collection-definition.ts';
import type { FieldDefinition, LocalizedText } from '../../schema/field-definition.ts';
import { withDataPart } from '../field-types/data-parts.ts';
import type { EveryFieldDescription, FieldDescription } from './field-description.ts';
import { readableFields } from './readable-fields.ts';
import { isSortable } from './sort-key.ts';

/**
 * What the admin is told about the collections of a project (plan
 * repository, ADR 0128), so that it can build its lists and forms.
 *
 * **Every member is written out here, one by one.** The description is not
 * a definition with some members removed: a member that is added to a
 * definition later reaches no browser until someone adds it below, and to
 * the list in the test. It holds no id of a collection or a field, no
 * index, no name of the database and no hook.
 *
 * An internal contract between the admin and its server, of one version of
 * both. It is in no OpenAPI document and may change in any release.
 */

export interface CollectionDescription {
  readonly name: string;
  readonly labels: { readonly singular: LocalizedText; readonly plural: LocalizedText };
  readonly drafts: boolean;
  /**
   * Whether a save is public at once: a collection without drafts that is
   * delivered (ADR 0186). The form says so beside its button.
   */
  readonly delivery: boolean;
  readonly titleField?: string;
  readonly defaultSort?: readonly SortRule[];
  /** In the order of the definition, which is the order of a form. */
  readonly fields: readonly FieldDescription[];
}

export interface ProjectDescription {
  readonly locales: readonly string[];
  readonly defaultLocale: string;
  /** The zone in which the admin shows and takes a time (ADR 0152, 0163). */
  readonly timeZone: string;
  readonly collections: readonly CollectionDescription[];
}

export interface ProjectToDescribe {
  readonly locales: readonly string[];
  readonly defaultLocale: string;
  readonly timeZone: string;
  readonly collections: readonly CollectionDefinition[];
}

function describeField(
  collection: CollectionDefinition,
  name: string,
  field: FieldDefinition,
): FieldDescription {
  const readable = readableFields(collection, 'working').get(name);
  const every: EveryFieldDescription = {
    name,
    ...(field.label === undefined ? {} : { label: { ...field.label } }),
    required: field.required ?? false,
    localized: field.localized === true,
    private: field.private === true,
    // That there is one, never what it is (ADR 0153).
    hasDefault: 'default' in field || 'defaultFrom' in field,
    filterable: readable !== undefined,
    sortable: readable !== undefined && isSortable(readable),
  };
  // What only a type says, and so the type of the description, its part gives (ADR 0146).
  return withDataPart<FieldDescription>(field, (part, one) => part.describe(one, every));
}

/**
 * The description of a project for the admin.
 *
 * @throws CmsError `DB_MIGRATION_NOT_SUPPORTED` for a collection the migration engine has no tables for yet
 */
export function describeProject(project: ProjectToDescribe): ProjectDescription {
  return {
    locales: [...project.locales],
    defaultLocale: project.defaultLocale,
    timeZone: project.timeZone,
    collections: project.collections.map((collection) => ({
      name: collection.name,
      labels: {
        singular: { ...collection.labels.singular },
        plural: { ...collection.labels.plural },
      },
      drafts: collection.drafts,
      delivery: collection.delivery === true,
      ...(collection.titleField === undefined ? {} : { titleField: collection.titleField }),
      ...(collection.defaultSort === undefined
        ? {}
        : {
            defaultSort: collection.defaultSort.map(({ field, direction }) => ({
              field,
              direction,
            })),
          }),
      fields: Object.entries(collection.fields).map(([name, field]) =>
        describeField(collection, name, field),
      ),
    })),
  };
}
