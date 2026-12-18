import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConflictHunks } from '../src/shared/conflictMarkers';
import { computeConflictAnchors } from '../src/shared/conflictAnchors';

const RESULT = [
  'header',
  'echo one',
  'echo two',
  '<<<<<<< HEAD',
  'local one',
  'local two',
  '=======',
  'remote one',
  '>>>>>>> feature',
  'between one',
  'between two',
  'between three',
  '<<<<<<< HEAD',
  'local three',
  '=======',
  'remote two',
  'remote three',
  '>>>>>>> feature',
  'footer',
].join('\n');

const LOCAL = [
  'intro',
  'echo one',
  'echo two',
  'local one',
  'local two',
  'between one',
  'between two',
  'between three',
  'local three',
  'tail',
].join('\n');

const REMOTE = [
  'changed intro',
  'echo one',
  'echo two',
  'between one',
  'between two',
  'between three',
  'remote one',
  'remote two',
  'remote three',
  'older tail',
].join('\n');

test('maps each hunk to its line in local and remote, advancing monotonically', () => {
  const hunks = parseConflictHunks(RESULT);
  assert.equal(hunks.length, 2);
  const anchors = computeConflictAnchors(hunks, {
    base: LOCAL,
    local: LOCAL,
    remote: REMOTE,
  });
  assert.deepEqual(anchors.local, [3, 8]);
  assert.deepEqual(anchors.remote, [6, 7]);
});

test('without diff3 base text, base falls back to the local anchor clamped to base length', () => {
  const hunks = parseConflictHunks(RESULT);
  const shortBase = ['only', 'two', 'lines'].join('\n');
  const anchors = computeConflictAnchors(hunks, {
    base: shortBase,
    local: LOCAL,
    remote: REMOTE,
  });
  assert.deepEqual(anchors.base, [2, 2]);
});

test('diff3 base text anchors base directly', () => {
  const result = [
    'top',
    '<<<<<<< HEAD',
    'ours a',
    '||||||| base',
    'common one',
    '=======',
    'theirs a',
    '>>>>>>> feature',
    'middle',
    '<<<<<<< HEAD',
    'ours b',
    '||||||| base',
    'common two',
    '=======',
    'theirs b',
    '>>>>>>> feature',
  ].join('\n');
  const hunks = parseConflictHunks(result);
  const anchors = computeConflictAnchors(hunks, {
    base: ['zero', 'common one', 'x', 'common two'].join('\n'),
    local: ['zero', 'ours a', 'x', 'ours b'].join('\n'),
    remote: ['zero', 'theirs a', 'x', 'theirs b'].join('\n'),
  });
  assert.deepEqual(anchors.base, [1, 3]);
  assert.deepEqual(anchors.local, [1, 3]);
  assert.deepEqual(anchors.remote, [1, 3]);
});

test('strongly repeated blocks resolve in order instead of reusing the first match', () => {
  const result = [
    '<<<<<<< HEAD',
    'dup',
    '=======',
    'other',
    '>>>>>>> feature',
    '<<<<<<< HEAD',
    'dup',
    '=======',
    'other',
    '>>>>>>> feature',
  ].join('\n');
  const hunks = parseConflictHunks(result);
  const anchors = computeConflictAnchors(hunks, {
    base: null,
    local: ['a', 'dup', 'b', 'dup', 'c'].join('\n'),
    remote: ['a', 'other', 'b', 'other', 'c'].join('\n'),
  });
  assert.deepEqual(anchors.local, [1, 3]);
  assert.deepEqual(anchors.remote, [1, 3]);
  assert.deepEqual(anchors.base, [-1, -1]);
});

test('missing sides and missing blocks produce -1', () => {
  const hunks = parseConflictHunks(RESULT);
  const anchors = computeConflictAnchors(hunks, {
    base: null,
    local: null,
    remote: ['unrelated', 'content'].join('\n'),
  });
  assert.deepEqual(anchors.local, [-1, -1]);
  assert.deepEqual(anchors.base, [-1, -1]);
  assert.deepEqual(anchors.remote, [-1, -1]);
});
