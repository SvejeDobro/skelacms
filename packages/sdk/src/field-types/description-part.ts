/**
 * What the SDK knows of one field type (plan repository, ADR 0146): how it
 * reads the description of a field of that type. Each type has one, in a
 * file of its own beside this one, and `DESCRIPTION_PARTS` holds them all.
 *
 * It is not generic in the type and needs no pairing function: what it is
 * given is JSON of a server, not yet a field.
 */
export interface DescriptionPart {
  /**
   * Whether a description has what a form needs to show a field of this
   * type. Asked after the members every description has were checked one
   * by one (`FIELD_CHECKS`), so each member that is there has its form.
   */
  readonly isComplete: (description: Readonly<Record<string, unknown>>) => boolean;
}
