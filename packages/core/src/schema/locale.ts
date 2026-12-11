/**
 * The shape of a locale of a project: `hr`, `en`, `pt-BR`. A locale becomes
 * part of the name of a collation (plan repository, ADR 0077), so its shape
 * is held wherever a list of locales is taken in: by the check of the
 * project configuration (ADR 0093) and again by every request context.
 */
export const LOCALE_SHAPE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

/** The same shape, in words, for a message. */
export const LOCALE_SHAPE_IN_WORDS =
  'two or three lowercase letters, then optional parts of 2 to 8 letters or digits joined by "-", such as "hr" or "pt-BR"';
