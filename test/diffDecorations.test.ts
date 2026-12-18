import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeReferenceHighlights } from '../src/renderer/diffDecorations';

test('identical sides produce no highlights', () => {
  const text = 'one\ntwo\nthree';
  assert.deepEqual(computeReferenceHighlights({ base: text, local: text, remote: text }), {
    local: [],
    base: [],
    remote: [],
  });
});

test('local-only changes highlight the added lines and the replaced base line', () => {
  const base = 'a\nb\nc\nd';
  const local = 'a\nB1\nB2\nc\nd';
  const remote = base;
  assert.deepEqual(computeReferenceHighlights({ base, local, remote }), {
    local: [{ startLine: 1, endLine: 2 }],
    base: [{ startLine: 1, endLine: 1 }],
    remote: [],
  });
});

test('base combines changes from both sides, merging adjacent ranges', () => {
  const base = '1\n2\n3\n4\n5';
  const local = '1\nX\n3\n4\n5'; // replaces line index 1
  const remote = '1\n2\n3\nY\n5'; // replaces line index 3
  assert.deepEqual(computeReferenceHighlights({ base, local, remote }), {
    local: [{ startLine: 1, endLine: 1 }],
    base: [
      { startLine: 1, endLine: 1 },
      { startLine: 3, endLine: 3 },
    ],
    remote: [{ startLine: 3, endLine: 3 }],
  });

  const adjacentRemote = '1\n2\nZ\nY\n5'; // replaces lines 2 and 3 -> touches line 1 range
  assert.deepEqual(computeReferenceHighlights({ base, local, remote: adjacentRemote }).base, [
    { startLine: 1, endLine: 3 },
  ]);
});

test('add/add without a base compares local and remote directly', () => {
  const local = 'same\nlocal only\nend';
  const remote = 'same\nremote only\nend';
  assert.deepEqual(computeReferenceHighlights({ base: null, local, remote }), {
    local: [{ startLine: 1, endLine: 1 }],
    base: [],
    remote: [{ startLine: 1, endLine: 1 }],
  });
});

test('missing sides contribute no ranges but the remaining side is still diffed against base', () => {
  const base = 'a\nb\nc';
  const remote = 'a\nB\nc';
  assert.deepEqual(computeReferenceHighlights({ base, local: null, remote }), {
    local: [],
    base: [{ startLine: 1, endLine: 1 }],
    remote: [{ startLine: 1, endLine: 1 }],
  });
  assert.deepEqual(computeReferenceHighlights({ base, local: null, remote: null }), {
    local: [],
    base: [],
    remote: [],
  });
});

test('whole file added relative to an empty base', () => {
  const local = 'x\ny';
  const remote = 'x\ny\nz';
  assert.deepEqual(computeReferenceHighlights({ base: '', local, remote }), {
    local: [{ startLine: 0, endLine: 1 }],
    base: [{ startLine: 0, endLine: 0 }],
    remote: [{ startLine: 0, endLine: 2 }],
  });
});
