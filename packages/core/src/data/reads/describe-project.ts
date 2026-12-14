import type { CollectionDefinition, SortRule } from '../../schema/collection-definition.ts';
import type {
  FieldDefinition,
  FieldType,
  LocalizedText,
  Required,
} from '../../schema/field-definition.ts';
import { slugLimit } from '../../schema/field-rules.ts';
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

export interface OptionDescription {
  readonly value: string;
  readonly label?: LocalizedText;
}

export interface FieldDescription {
  readonly name: string;
  readonly type: FieldType;
  readonly label?: LocalizedText;
  readonly required: Required;
  readonly localized: boolean;
  /** Never shown by the delivery API. The admin marks it. */
  readonly private: boolean;
  /** Of a text. */
  readonly multiline?: boolean;
  /** Of a text that has one, and of every slug: in code points. */
  readonly maxLength?: number;
  /** Of an enum, in the order of the definition. */
  readonly options?: readonly OptionDescription[];
  /** Of a slug: the field it is generated from when it is left empty. */
  readonly from?: string;
  /** Whether a list of the working state can be filtered by it. */
  readonly filterable: boolean;
  /** Whether a list of the working state can be sorted by it. */
  readonly sortable: boolean;
}

export interface CollectionDescription {
  readonly name: string;
  readonly labels: { readonly singular: LocalizedText; readonly plural: LocalizedText };
  readonly drafts: boolean;
  readonly titleField?: string;
  readonly defaultSort?: readonly SortRule[];
  /** In the order of the definition, which is the order of a form. */
  readonly fields: readonly FieldDescription[];
}

export interface ProjectDescription {
  readonly locales: readonly string[];
  readonly defaultLocale: string;
  readonly collections: readonly CollectionDescription[];
}

export interface ProjectToDescribe {
  readonly locales: readonly string[];
  readonly defaultLocale: string;
  readonly collections: readonly CollectionDefinition[];
}

function describeField(
  collection: CollectionDefinition,
  name: string,
  field: FieldDefinition,
): FieldDescription {
  const readable = readableFields(collection, 'working').get(name);
  const common = {
    name,
    type: field.type,
    ...(field.label === undefined ? {} : { label: { ...field.label } }),
    required: field.required ?? false,
    localized: field.localized === true,
    private: field.private === true,
  };
  const query = {
    filterable: readable !== undefined,
    sortable: readable !== undefined && isSortable(readable),
  };
  switch (field.type) {
    case 'text':
      return {
        ...common,
        ...(field.multiline === true ? { multiline: true } : {}),
        ...(field.maxLength === undefined ? {} : { maxLength: field.maxLength }),
        ...query,
      };
    case 'slug':
      return { ...common, maxLength: slugLimit(field), from: field.from, ...query };
    case 'enum':
      return {
        ...common,
        options: field.options.map((option) => ({
          value: option.value,
          ...(option.label === undefined ? {} : { label: { ...option.label } }),
        })),
        ...query,
      };
    case 'date':
      return { ...common, ...query };
  }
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
    collections: project.collections.map((collection) => ({
      name: collection.name,
      labels: {
        singular: { ...collection.labels.singular },
        plural: { ...collection.labels.plural },
      },
      drafts: collection.drafts,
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
