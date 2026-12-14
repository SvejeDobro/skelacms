/** A value of the kind text, as the form keeps it. Anything else is shown as no value. */
export const textAsTyped = (value: unknown): string => (typeof value === 'string' ? value : '');
