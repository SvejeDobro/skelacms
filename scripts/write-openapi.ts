// Writes the OpenAPI document of one API of the test project to a file,
// for the scan of the running server (CONTRIBUTING.md, "The scan of the
// running server"). The document is built when it is needed and is not
// committed; packages/api-rest/src/openapi.test.ts holds it to the routes.
//
//   node scripts/write-openapi.ts <delivery|admin> <server URL with the prefix> <file> [<id> [<cursor>]]
//
// The id of a document and a cursor are values for the scanner to start
// from. An empty one is left out.

import { writeFileSync } from 'node:fs';

import { openApiDocument } from '../packages/api-rest/src/index.ts';
import config from '../packages/core/src/testing/skelacms.config.ts';

const [api, server, file, id, after] = process.argv.slice(2);
if ((api !== 'delivery' && api !== 'admin') || server === undefined || file === undefined) {
  console.error(
    'Usage: node scripts/write-openapi.ts <delivery|admin> <server URL> <file> [<id> [<cursor>]]',
  );
  process.exit(2);
}

const document = openApiDocument({
  api,
  server,
  locales: config.locales,
  collections: config.collections,
  examples: { id: id === '' ? undefined : id, after: after === '' ? undefined : after },
});
writeFileSync(file, `${JSON.stringify(document, null, 2)}\n`);
console.log(`Wrote ${file}: ${String(Object.keys(document['paths'] as object).length)} paths.`);
