// Unstable until v0.1 (plan repository, ADR 0134): the first slice is the
// client of the admin API. The client for frontends is a later one.
export type {
  CollectionDescription,
  EveryFieldDescription,
  FieldDescription,
  FieldDescriptionByType,
  FieldType,
  CurrencyDescription,
  OptionDescription,
  ProjectDescription,
} from '@skelacms/core';
export { createAdminClient } from './admin-client.ts';
export type {
  AdminClient,
  AdminClientOptions,
  CallOptions,
  DocumentVersion,
  ListQuery,
  ReadOptions,
  WriteValues,
} from './admin-client.ts';
export type {
  Done,
  Failure,
  NotFound,
  Outcome,
  OutcomeCode,
  RequestProblem,
  UniqueViolation,
  ValidationFailed,
  VersionConflict,
} from './outcome.ts';
export type { AdminDocument, AdminList } from './read-response.ts';
export { SdkError } from './sdk-error.ts';
export type { SdkErrorDetails, SdkErrorReason } from './sdk-error.ts';
