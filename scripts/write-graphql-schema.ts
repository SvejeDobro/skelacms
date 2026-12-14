// Writes the GraphQL schema of one API of the test project to a file, in
// the schema language, for the scan of the running server (CONTRIBUTING.md,
// "The scan of the running server"). The scanner reads the schema from the
// file: the admin schema does not answer introspection outside development,
// and a scan should not depend on it anywhere. Not committed.
//
//   node scripts/write-graphql-schema.ts <delivery|admin> <file>

import { writeFileSync } from 'node:fs';

import { schemaAsText } from '../packages/api-graphql/src/index.ts';
import config from '../packages/core/src/testing/skelacms.config.ts';

const [api, file] = process.argv.slice(2);
if ((api !== 'delivery' && api !== 'admin') || file === undefined) {
  console.error('Usage: node scripts/write-graphql-schema.ts <delivery|admin> <file>');
  process.exit(2);
}

const text = schemaAsText(api, config.collections);
writeFileSync(file, text);
console.log(`Wrote ${file}: ${String(text.split('\n').length)} lines.`);
