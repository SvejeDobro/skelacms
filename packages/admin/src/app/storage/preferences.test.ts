import { describe, expect, test } from 'vitest';

import {
  PREFERENCES_KEY,
  type PreferenceStore,
  readPreferences,
  writePreferences,
} from './preferences.ts';

// What the admin keeps in the browser (plan repository, ADR 0137).

function store(initial?: string): PreferenceStore & { readonly items: Map<string, string> } {
  const items = new Map<string, string>(initial === undefined ? [] : [[PREFERENCES_KEY, initial]]);
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
  };
}

describe('the preferences', () => {
  test('are written under one key, with a version, and read back', () => {
    const kept = store();

    writePreferences({ language: 'hr', contentLocale: 'en' }, kept);

    expect([...kept.items.keys()]).toEqual(['skelacms.admin.preferences']);
    expect(JSON.parse(kept.items.get(PREFERENCES_KEY) ?? '')).toEqual({
      version: 1,
      language: 'hr',
      contentLocale: 'en',
    });
    expect(readPreferences(kept)).toEqual({ language: 'hr', contentLocale: 'en' });
  });

  test('hold nothing but the two: whatever else is handed in is not written', () => {
    const kept = store();

    writePreferences(
      { language: 'en', title: 'A draft', token: 'secret' } as Parameters<
        typeof writePreferences
      >[0],
      kept,
    );

    expect(kept.items.get(PREFERENCES_KEY)).toBe('{"version":1,"language":"en"}');
  });

  test.each([
    ['nothing', undefined],
    ['what is no JSON', '{'],
    ['a list', '[]'],
    ['a text', '"hr"'],
    ['another version', '{"version":2,"language":"hr"}'],
    ['no version', '{"language":"hr"}'],
    ['something too long to be ours', `{"version":1,"language":"hr","x":"${'a'.repeat(1000)}"}`],
  ])('%s is read as no preference', (_name, value) => {
    expect(readPreferences(store(value))).toEqual({});
  });

  test('a member of the wrong type or shape is dropped, and the rest is read', () => {
    expect(readPreferences(store('{"version":1,"language":"de","contentLocale":"en"}'))).toEqual({
      contentLocale: 'en',
    });
    expect(
      readPreferences(store('{"version":1,"language":"hr","contentLocale":"<script>"}')),
    ).toEqual({ language: 'hr' });
    expect(readPreferences(store('{"version":1,"language":7,"contentLocale":["en"]}'))).toEqual({});
  });

  test('a browser that refuses storage loses the preference and nothing else', () => {
    const refusing: PreferenceStore = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };

    expect(readPreferences(refusing)).toEqual({});
    expect(() => {
      writePreferences({ language: 'hr' }, refusing);
    }).not.toThrow();
  });
});
