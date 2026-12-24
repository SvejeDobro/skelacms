// What the server and the browser both do to the text of JSON before it is
// parsed (plan repository, ADR 0175, 0178). This package has no dependency
// and uses nothing of Node: it runs in a browser as it is.

export { isReadBackAsWritten } from './number-token.ts';
export { MAX_JSON_DEPTH, scanJsonText, type JsonTextRefusal } from './scan-json-text.ts';
