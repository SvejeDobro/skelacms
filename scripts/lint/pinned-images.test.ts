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

describe('the ZAP image of the scan', () => {
  const dockerfile = read('.github/zap/Dockerfile');
  const from = /^FROM (\S+)$/m.exec(dockerfile)?.[1] ?? '';

  test('is pinned to a digest in the Dockerfile that Dependabot reads', () => {
    expect(from).toMatch(/^ghcr\.io\/zaproxy\/zaproxy:stable@sha256:[0-9a-f]{64}$/);
    expect(dockerfile.match(/^FROM /gm)).toHaveLength(1);
  });

  test('is named nowhere else: the script and the workflow read it from the Dockerfile', () => {
    const script = read('scripts/ci/zap-scan.sh');

    expect(script).toContain('image_of zap');
    expect(script).toContain('image_of postgres');
    for (const text of [script, read('.github/workflows/zap.yml')]) {
      expect(text).not.toMatch(/sha256:[0-9a-f]{64}/);
      expect(text).not.toMatch(/zaproxy:(?!stable@sha256)\w/);
      expect(text).not.toMatch(/postgres:\d/);
      expect(text).not.toMatch(/^\s+image:/m);
    }
  });

  test('Dependabot watches the Dockerfile', () => {
    expect(read('.github/dependabot.yml')).toContain('directory: /.github/zap');
  });

  // The add-ons of ZAP are those of the pinned image: a run downloads
  // none. `-silent` is the option of ZAP, and with it among the options of
  // `-z` the scan scripts of the image leave out `-addonupdate` and
  // `-addoninstall`.
  test('every run of ZAP is silent, has a port of its own, and its log is read for a download', () => {
    const script = read('scripts/ci/zap-scan.sh');
    const calls = script.split('\n').filter((line) => /^\s+zap-[a-z-]+\.py /.test(line));

    expect(script).toContain("readonly ZAP_SILENT='-silent'");
    expect(calls).toHaveLength(3);
    for (const call of calls) expect(call).toMatch(/^\s+zap-[a-z-]+\.py -z "\$ZAP_SILENT[ "]/);
    // ZAP is started in one place only, and that place checks the port and the log.
    expect(script.match(/^\s+docker run --name "\$container" --network host/gm)).toHaveLength(1);
    expect(script).toMatch(
      /run_zap\(\) \{[^}]*port_is_free "\$port"[^}]*-P "\$port" [^}]*\n\s+downloaded_nothing /,
    );

    const ports = [...script.matchAll(/^readonly ZAP_PORT_[A-Z_]+='(\d+)'$/gm)].map(
      (found) => found[1],
    );
    expect(ports).toHaveLength(5);
    expect(new Set(ports).size).toBe(5);
    for (const name of script.match(/ZAP_PORT_[A-Z_]+/g) ?? []) {
      // Each port is used by one run.
      expect(script.split('"$' + name + '"')).toHaveLength(2);
    }
  });
});

describe('the exceptions of the scan', () => {
  test('are a file that the checker reads, and it is empty or every entry is whole', async () => {
    const { exceptionsOf } = await import('../zap/evaluate-report.ts');

    expect(exceptionsOf(JSON.parse(read('.github/zap/exceptions.json')))).toBeInstanceOf(Array);
  });
});
