import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeSideBySideDiff, composeText } from '../src/renderer/diffModel';

test('identical texts have no marks or blocks', () => {
  const diff = computeSideBySideDiff('a\nb\nc', 'a\nb\nc');
  assert.deepEqual(diff.oldMarks, []);
  assert.deepEqual(diff.newMarks, []);
  assert.deepEqual(diff.blocks, []);
});

test('contiguous differences form modified blocks and pure additions are marked added', () => {
  const oldText = 'keep\nold1\nold2\nold3\nstill';
  const newText = 'keep\nnew1\nnew2\nstill\nbrand new';
  const diff = computeSideBySideDiff(oldText, newText);

  assert.deepEqual(diff.oldMarks, [
    { line: 1, kind: 'modified' },
    { line: 2, kind: 'modified' },
    { line: 3, kind: 'modified' },
  ]);
  assert.deepEqual(diff.newMarks, [
    { line: 1, kind: 'modified' },
    { line: 2, kind: 'modified' },
    { line: 4, kind: 'added' },
  ]);
  assert.equal(diff.blocks.length, 2);
  assert.equal(diff.blocks[0].kind, 'modified');
  assert.equal(diff.blocks[0].oldStartLine, 1);
  assert.equal(diff.blocks[0].oldEndLine, 3);
  assert.equal(diff.blocks[0].newStartLine, 1);
  assert.equal(diff.blocks[0].newEndLine, 2);
  assert.equal(diff.blocks[1].kind, 'added');
  assert.equal(diff.blocks[1].oldStartLine, -1);
  assert.equal(diff.blocks[1].newStartLine, 4);
  // The added block anchors on the old side at the insertion position.
  assert.equal(diff.blocks[1].oldAnchorLine, 4);
  assert.equal(diff.blocks[1].newAnchorLine, 4);
});

test('pure deletions are marked deleted', () => {
  const diff = computeSideBySideDiff('a\nb\nc', 'a\nc');
  assert.deepEqual(diff.oldMarks, [{ line: 1, kind: 'deleted' }]);
  assert.deepEqual(diff.newMarks, []);
  assert.equal(diff.blocks.length, 1);
  assert.equal(diff.blocks[0].kind, 'deleted');
  assert.equal(diff.blocks[0].newStartLine, -1);
  assert.equal(diff.blocks[0].newAnchorLine, 1);
});

test('new file (null old side) marks every new line as added', () => {
  const diff = computeSideBySideDiff(null, 'one\ntwo');
  assert.deepEqual(diff.oldMarks, []);
  assert.deepEqual(diff.newMarks, [
    { line: 0, kind: 'added' },
    { line: 1, kind: 'added' },
  ]);
  assert.equal(diff.blocks.length, 1);
  assert.equal(diff.blocks[0].oldAnchorLine, 0);
  assert.equal(diff.blocks[0].newStartLine, 0);
});

test('deleted file (null new side) marks every old line as deleted', () => {
  const diff = computeSideBySideDiff('gone\nfile', null);
  assert.deepEqual(diff.oldMarks, [
    { line: 0, kind: 'deleted' },
    { line: 1, kind: 'deleted' },
  ]);
  assert.deepEqual(diff.newMarks, []);
  assert.equal(diff.blocks[0].kind, 'deleted');
  assert.equal(diff.blocks[0].newAnchorLine, 0);
});

test('composeText applies whole blocks onto the old text', () => {
  const oldText = 'a\nb\nc\nd\ne';
  const newText = 'a\nB\nc\nD\ne';
  const diff = computeSideBySideDiff(oldText, newText);
  const onlyFirst = composeText(oldText, newText, diff, { fullyApplyBlocks: new Set([0]) });
  assert.equal(onlyFirst, 'a\nB\nc\nd\ne');
  const all = composeText(oldText, newText, diff, { fullyApplyBlocks: new Set([0, 1]) });
  assert.equal(all, newText);
});

test('composeText can splice individual new lines into a modified block', () => {
  const oldText = 'x\nold1\nold2\ny';
  const newText = 'x\nnew1\nnew2\ny';
  const diff = computeSideBySideDiff(oldText, newText);
  // Keep only the first new line of the block (new line index 1).
  const partial = composeText(oldText, newText, diff, {
    fullyApplyBlocks: new Set(),
    keptNewLines: new Set([1]),
  });
  assert.equal(partial, 'x\nnew1\nold2\ny');
});

test('composeText supports pure deletions and null old text', () => {
  const oldText = 'a\nb\nc';
  const newText = 'a\nc';
  const deleted = computeSideBySideDiff(oldText, newText);
  assert.equal(composeText(oldText, newText, deleted, { fullyApplyBlocks: new Set([0]) }), 'a\nc');
  assert.equal(composeText(oldText, newText, deleted, { fullyApplyBlocks: new Set() }), oldText);

  const added = computeSideBySideDiff(null, 'one\ntwo\nthree');
  // Keep only the middle added line of the untracked file.
  const partial = composeText(null, 'one\ntwo\nthree', added, {
    fullyApplyBlocks: new Set(),
    keptNewLines: new Set([1]),
  });
  assert.equal(partial, 'two');
});
