/** A uuid as PostgreSQL writes it: lowercase, with hyphens. */
export const UUID_AS_STORED = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A uuid as a caller may send it: the same, in either case. PostgreSQL reads both. */
export const UUID_AS_SENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
