// Fails when the running Node does not satisfy "engines.node" in package.json.
// pnpm already refuses to install on an older Node (engineStrict in
// pnpm-workspace.yaml). This check covers the steps that do not install.

import { readFileSync } from 'node:fs';

function parseVersion(text: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(text);
  if (match === null) throw new Error(`"${text}" is not a version.`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
  engines?: { node?: string };
};
const range = manifest.engines?.node;

// Only the form ">=x.y.z" is understood. Anything else must be added here on purpose.
const minimumText = range === undefined ? undefined : /^>=(\d+\.\d+\.\d+)$/.exec(range)?.[1];
if (minimumText === undefined) {
  console.error(`package.json: engines.node is "${range ?? 'missing'}". Expected ">=x.y.z".`);
  process.exit(1);
}

const minimum = parseVersion(minimumText);
const running = parseVersion(process.versions.node);

let comparison = 0;
for (let index = 0; index < 3 && comparison === 0; index += 1) {
  comparison = (running[index] ?? 0) - (minimum[index] ?? 0);
}

if (comparison < 0) {
  console.error(`Node ${process.versions.node} is too old. This repository needs ${range}.`);
  process.exit(1);
}

console.log(`Node ${process.versions.node} satisfies ${range}.`);
