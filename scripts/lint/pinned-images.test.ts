import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

// The PostgreSQL image of CI is pinned to a digest in three places that
// must agree. Dependabot reads only the Dockerfile; this test makes its
// pull request fail until the workflow names the same image, so the two
// cannot drift apart without a word.

const ROOT = join(import.meta.dirname, '../..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

const PINNED = /^postgres:\d+@sha256:[0-9a-f]{64}$/;

describe('the PostgreSQL image of CI', () => {
  const dockerfile = read('.github/postgres/Dockerfile');
  const from = /^FROM (\S+)$/m.exec(dockerfile)?.[1] ?? '';

  test('is pinned to a digest in the Dockerfile that Dependabot reads', () => {
    expect(from).toMatch(PINNED);
    expect(dockerfile.match(/^FROM /gm)).toHaveLength(1);
  });

  test('is the same image in the service container of the workflow', () => {
    const images = [...read('.github/workflows/ci.yml').matchAll(/^\s+image: (\S+)$/gm)].map(
      (match) => match[1],
    );

    expect(images).toEqual([from]);
  });

  test('is not named anywhere else: the script of the TLS server reads it from the Dockerfile', () => {
    const script = read('scripts/ci/postgres-with-tls.sh');

    expect(script).toContain('.github/postgres/Dockerfile');
    expect(script).not.toMatch(/postgres:\d/);
    expect(read('.github/workflows/ci.yml').match(/postgres:\d/g)).toHaveLength(1);
  });

  test('Dependabot watches the Dockerfile', () => {
    const dependabot = read('.github/dependabot.yml');

    expect(dependabot).toContain('package-ecosystem: docker');
    expect(dependabot).toContain('directory: /.github/postgres');
  });
});
