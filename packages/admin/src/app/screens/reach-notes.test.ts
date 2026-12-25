import { describe, expect, test } from 'vitest';

import { en } from '../texts/en.ts';
import { hr } from '../texts/hr.ts';

import { reachNotes } from './reach-notes.ts';

// What the form says under a field about who reads it depends on how what
// is saved reaches the public (plan repository, ADR 0033, 0186).

describe('the sentences a form hands its controls', () => {
  test('with drafts: a private field is never published, and a public value is published whole', () => {
    expect(reachNotes({ drafts: true, delivery: false }, en)).toEqual({
      privateNote: 'For editors only. It is never published.',
      publicNote: 'Everything typed here is published, all of it.',
    });
  });

  test('without drafts and delivered: a private field is not public, and a public value is public as soon as it is saved', () => {
    expect(reachNotes({ drafts: false, delivery: true }, en)).toEqual({
      privateNote: 'For editors only. It is not public.',
      publicNote: 'Everything you write here is public as soon as you save, in full.',
    });
  });

  test('without drafts and not delivered: nothing is public, so nothing is said of a public value', () => {
    expect(reachNotes({ drafts: false, delivery: false }, en)).toEqual({
      privateNote: 'For editors only. It is not public.',
      publicNote: undefined,
    });
  });

  test('in Croatian', () => {
    expect(reachNotes({ drafts: true, delivery: false }, hr).publicNote).toBe(
      'Sve što ovdje upišeš objavljuje se, u cijelosti.',
    );
    expect(reachNotes({ drafts: false, delivery: true }, hr)).toEqual({
      privateNote: 'Samo za urednike. Nije javno.',
      publicNote: 'Sve što ovdje upišeš javno je čim spremiš, u cijelosti.',
    });
  });
});
