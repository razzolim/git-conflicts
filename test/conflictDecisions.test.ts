import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  conflictBlockKey,
  conflictSignature,
  resolveBlockText,
} from '../src/shared/conflictDecisions';
import { parseConflictHunks } from '../src/shared/conflictMarkers';

const HUNK = parseConflictHunks(
  ['<<<<<<< HEAD', 'ours', '=======', 'theirs', '>>>>>>> feature'].join('\n'),
)[0];

const DIFF3_HUNK = parseConflictHunks(
  ['<<<<<<< HEAD', 'ours', '||||||| base', 'common', '=======', 'theirs', '>>>>>>> feature'].join('\n'),
)[0];

test('accept + ignore keeps the accepted side', () => {
  assert.equal(resolveBlockText(HUNK, 'accept', 'ignore'), 'ours');
  assert.equal(resolveBlockText(HUNK, 'ignore', 'accept'), 'theirs');
});

test('accept + accept appends both sides in the order they were accepted', () => {
  assert.equal(resolveBlockText(HUNK, 'accept', 'accept', 'local'), 'ours\ntheirs');
  assert.equal(resolveBlockText(HUNK, 'accept', 'accept', 'remote'), 'theirs\nours');
  assert.equal(resolveBlockText(HUNK, 'accept', 'accept', null), 'ours\ntheirs');
});

test('ignore + ignore keeps the base content when available, else empty', () => {
  assert.equal(resolveBlockText(DIFF3_HUNK, 'ignore', 'ignore'), 'common');
  assert.equal(resolveBlockText(HUNK, 'ignore', 'ignore'), '');
});

test('signature tracks the block text, so edits invalidate old decisions', () => {
  const same = parseConflictHunks(
    ['<<<<<<< HEAD', 'ours', '=======', 'theirs', '>>>>>>> other-label'].join('\n'),
  )[0];
  const edited = parseConflictHunks(
    ['<<<<<<< HEAD', 'ours edited', '=======', 'theirs', '>>>>>>> feature'].join('\n'),
  )[0];
  assert.equal(conflictSignature(HUNK), conflictSignature(same));
  assert.notEqual(conflictSignature(HUNK), conflictSignature(edited));
});

test('identical blocks in one file get distinct keys', () => {
  const duplicated = parseConflictHunks(
    [
      '<<<<<<< HEAD',
      'ours',
      '=======',
      'theirs',
      '>>>>>>> feature',
      'middle',
      '<<<<<<< HEAD',
      'ours',
      '=======',
      'theirs',
      '>>>>>>> feature',
    ].join('\n'),
  );
  assert.equal(duplicated.length, 2);
  assert.notEqual(conflictBlockKey(duplicated, 0), conflictBlockKey(duplicated, 1));
});
