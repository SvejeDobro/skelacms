import { describe, expect, test } from 'vitest';

import * as policy from './policy.ts';
import {
  bundleProblems,
  canBeExcepted,
  exceptionCovers,
  exceptionProblem,
  isAllowed,
  parseExpression,
} from './policy.ts';

describe('distributed code', () => {
  test.each([
    'MIT',
    'MIT-0',
    'BSD-2-Clause',
    'BSD-3-Clause',
    'ISC',
    'Apache-2.0',
    '0BSD',
    'BlueOak-1.0.0',
    'CC0-1.0',
    'Unlicense',
    'Python-2.0',
  ])('allows the permissive licence %s', (license) => {
    expect(isAllowed(license, 'distributed')).toBe(true);
  });

  test.each([
    'MPL-2.0',
    'LGPL-3.0-or-later',
    'LGPL-2.1',
    'GPL-3.0-only',
    'GPL-2.0+',
    'AGPL-3.0-only',
    'EUPL-1.2',
    'SSPL-1.0',
    'BUSL-1.1',
  ])('refuses %s', (license) => {
    expect(isAllowed(license, 'distributed')).toBe(false);
  });

  test('refuses a package without a licence', () => {
    expect(isAllowed(undefined, 'distributed')).toBe(false);
    expect(isAllowed('', 'distributed')).toBe(false);
    expect(isAllowed('UNLICENSED', 'distributed')).toBe(false);
  });

  test('refuses a licence it does not know', () => {
    expect(isAllowed('SEE LICENSE IN LICENSE.txt', 'distributed')).toBe(false);
    expect(isAllowed('BSD', 'distributed')).toBe(false);
  });

  test('accepts a choice of licences when one option is permissive', () => {
    expect(isAllowed('(MIT OR GPL-3.0)', 'distributed')).toBe(true);
    expect(isAllowed('GPL-3.0-only OR Apache-2.0', 'distributed')).toBe(true);
  });

  test('refuses a combination when one part is not permissive', () => {
    expect(isAllowed('MIT AND GPL-3.0-only', 'distributed')).toBe(false);
    expect(isAllowed('(MIT OR Apache-2.0) AND MPL-2.0', 'distributed')).toBe(false);
  });

  test('accepts a combination of permissive licences', () => {
    expect(isAllowed('(MIT AND BSD-3-Clause)', 'distributed')).toBe(true);
    expect(isAllowed('(MIT OR GPL-3.0) AND ISC', 'distributed')).toBe(true);
  });

  test('accepts an ordinary licence exception and refuses the Commons Clause', () => {
    expect(isAllowed('Apache-2.0 WITH LLVM-exception', 'distributed')).toBe(true);
    expect(isAllowed('MIT WITH Commons-Clause', 'distributed')).toBe(false);
  });
});

describe('development tools', () => {
  test.each(['MIT', 'MPL-2.0', 'LGPL-3.0-or-later', 'GPL-3.0-only', 'EUPL-1.2'])(
    'allows %s',
    (license) => {
      expect(isAllowed(license, 'development')).toBe(true);
    },
  );

  test.each(['AGPL-3.0-only', 'SSPL-1.0', 'BUSL-1.1', 'MIT WITH Commons-Clause', 'UNLICENSED'])(
    'refuses %s',
    (license) => {
      expect(isAllowed(license, 'development')).toBe(false);
    },
  );
});

describe('what an exception may cover', () => {
  test('MPL-2.0 and unknown licences can be excepted in distributed code', () => {
    expect(canBeExcepted('MPL-2.0', 'distributed')).toBe(true);
    expect(canBeExcepted('SEE LICENSE IN LICENSE.txt', 'distributed')).toBe(true);
    expect(canBeExcepted(undefined, 'distributed')).toBe(true);
  });

  test.each(['LGPL-3.0-or-later', 'GPL-3.0-only', 'AGPL-3.0-only', 'EUPL-1.2', 'BUSL-1.1'])(
    '%s can never be excepted in distributed code',
    (license) => {
      expect(canBeExcepted(license, 'distributed')).toBe(false);
    },
  );

  test('AGPL and source-available licences can never be excepted for tools either', () => {
    expect(canBeExcepted('AGPL-3.0-only', 'development')).toBe(false);
    expect(canBeExcepted('SSPL-1.0', 'development')).toBe(false);
  });
});

describe('parsing', () => {
  test.each(['MIT OR', '(MIT', 'MIT)', 'AND MIT', 'MIT GPL-3.0', 'MIT WITH', 'MIT, ISC'])(
    'rejects the malformed expression "%s"',
    (text) => {
      expect(parseExpression(text)).toBeUndefined();
    },
  );

  test('AND binds tighter than OR', () => {
    // MIT OR (GPL AND AGPL): the MIT option is enough.
    expect(isAllowed('MIT OR GPL-3.0-only AND AGPL-3.0-only', 'distributed')).toBe(true);
    // (GPL OR MIT) AND AGPL would not be.
    expect(isAllowed('(GPL-3.0-only OR MIT) AND AGPL-3.0-only', 'distributed')).toBe(false);
  });
});

describe('the licence of our own packages', () => {
  test('MIT is in order', () => {
    expect(policy.workspaceLicenceProblem('MIT')).toBeUndefined();
  });

  test.each([undefined, '', '  ', 42])('a missing "license" field is a problem: %j', (license) => {
    expect(policy.workspaceLicenceProblem(license)).toBe('has no "license" field');
  });

  test.each(['GPL-3.0-only', 'UNLICENSED', 'MPL-2.0', 'not a licence!'])(
    'a licence that distributed code may not have is a problem: %s',
    (license) => {
      expect(policy.workspaceLicenceProblem(license)).toContain('not allowed for distributed code');
    },
  );
});

describe('the bundle of the admin', () => {
  const distributed = new Set(['react@19.3.1', 'scheduler@0.28.0', 'left@1.0.0']);
  const bundle = (...packages: unknown[]): unknown => ({ packages, virtualModules: [] });
  const withModules = (...virtualModules: unknown[]): unknown => ({ packages: [], virtualModules });

  test('permissive packages that are production dependencies pass', () => {
    expect(
      bundleProblems(
        bundle(
          { name: 'react', version: '19.3.1', license: 'MIT' },
          { name: 'scheduler', version: '0.28.0', license: 'Apache-2.0' },
        ),
        distributed,
      ),
    ).toEqual([]);
  });

  test.each(['MPL-2.0', 'LGPL-3.0-or-later', 'GPL-3.0-only', 'UNLICENSED', null])(
    'a bundled package under %s is refused, though a tool may have that licence',
    (license) => {
      const problems = bundleProblems(
        bundle({ name: 'left', version: '1.0.0', license }),
        distributed,
      );

      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain('left@1.0.0 is in the bundle of the admin: licence');
    },
  );

  test('a bundled package that is no production dependency is refused, whatever its licence', () => {
    expect(
      bundleProblems(bundle({ name: 'dev-tool', version: '2.0.0', license: 'MIT' }), distributed),
    ).toEqual([
      expect.stringContaining(
        'dev-tool@2.0.0 is in the bundle of the admin and is no production dependency',
      ),
    ]);
  });

  test('a named module without a file passes with a licence allowed for distributed code', () => {
    expect(
      bundleProblems(
        withModules({ id: 'rolldown/runtime.js', license: 'MIT', reason: 'the bundler' }),
        distributed,
      ),
    ).toEqual([]);
  });

  test.each([
    'MPL-2.0',
    'LGPL-3.0-or-later',
    'GPL-3.0-only',
    'UNLICENSED',
    'made up',
    '',
    null,
    undefined,
  ])('a named module without a file under %s is refused', (license) => {
    const problems = bundleProblems(
      withModules({ id: 'virtual:helper', license, reason: 'a helper' }),
      distributed,
    );

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('"virtual:helper" is in the bundle of the admin: licence');
  });

  test.each([
    [{ license: 'MIT' }],
    [{ id: '', license: 'MIT' }],
    [{ id: 7, license: 'MIT' }],
    [null],
  ])('a module without an id is a problem: %j', (entry) => {
    expect(bundleProblems(withModules(entry), distributed)).toHaveLength(1);
  });

  test('a list of the build without the modules is a problem, never a pass', () => {
    expect(bundleProblems({ packages: [] }, distributed)).toHaveLength(1);
    expect(bundleProblems({ packages: [], virtualModules: 'none' }, distributed)).toHaveLength(1);
  });

  test('another version of a production dependency is not that dependency', () => {
    expect(
      bundleProblems(bundle({ name: 'react', version: '18.0.0', license: 'MIT' }), distributed),
    ).toHaveLength(1);
  });

  test.each([
    [undefined],
    [{}],
    [{ packages: 'react' }],
    [{ packages: [{ name: 'react' }] }],
    [{ packages: [null] }],
  ])('a list that is not what the build writes is a problem, never a pass: %j', (value) => {
    expect(bundleProblems(value, distributed).length).toBeGreaterThan(0);
  });
});

describe('an exception for every version of a package', () => {
  const data = {
    package: 'caniuse-lite',
    version: '*',
    licence: 'CC-BY-4.0',
    scope: 'development' as const,
  };
  const installed = (license: string | undefined, version = '1.0.30001832') => ({
    name: 'caniuse-lite',
    version,
    license,
  });

  test('covers every version of that package with that licence, as a development tool', () => {
    expect(exceptionProblem(data)).toBeUndefined();
    expect(exceptionCovers(data, installed('CC-BY-4.0'), 'development')).toBe(true);
    expect(exceptionCovers(data, installed('CC-BY-4.0', '2.0.0'), 'development')).toBe(true);
  });

  test('ends when the package changes its licence', () => {
    expect(exceptionCovers(data, installed('CC-BY-NC-4.0'), 'development')).toBe(false);
    expect(exceptionCovers(data, installed(undefined), 'development')).toBe(false);
  });

  test('covers no other package, and nothing in distributed code', () => {
    expect(
      exceptionCovers(data, { ...installed('CC-BY-4.0'), name: 'caniuse-db' }, 'development'),
    ).toBe(false);
    expect(exceptionCovers(data, installed('CC-BY-4.0'), 'distributed')).toBe(false);
  });

  test('cannot be written for distributed code: there an exception names its version', () => {
    const distributedOne = { ...data, scope: 'distributed' as const };

    expect(exceptionProblem(distributedOne)).toContain('name the exact version');
    expect(exceptionCovers(distributedOne, installed('CC-BY-4.0'), 'distributed')).toBe(false);
  });

  test('cannot cover what no exception covers', () => {
    const agpl = { ...data, licence: 'AGPL-3.0-only' };

    expect(exceptionProblem(agpl)).toContain('can never be excepted');
    expect(exceptionCovers(agpl, installed('AGPL-3.0-only'), 'development')).toBe(false);
  });
});

describe('an exception for one version', () => {
  const one = { package: 'a', version: '1.0.0', licence: 'Unknown', scope: 'development' as const };

  test('covers that version and no other', () => {
    expect(
      exceptionCovers(one, { name: 'a', version: '1.0.0', license: 'Unknown' }, 'development'),
    ).toBe(true);
    expect(
      exceptionCovers(one, { name: 'a', version: '1.0.1', license: 'Unknown' }, 'development'),
    ).toBe(false);
  });
});
