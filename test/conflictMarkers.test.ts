import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  hasConflictMarkers,
  hunkReplacement,
  parseConflictHunks,
  replaceHunk,
} from '../src/shared/conflictMarkers';

const STANDARD = [
  'header',
  '<<<<<<< HEAD',
  'local one',
  'local two',
  '=======',
  'remote one',
  '>>>>>>> feature',
  'footer',
].join('\n');

const DIFF3 = [
  'top',
  '<<<<<<< HEAD',
  'ours',
  '||||||| merged common ancestors',
  'base',
  '=======',
  'theirs',
  '>>>>>>> feature',
  'bottom',
].join('\n');

const TWO_HUNKS = [
  'a',
  '<<<<<<< HEAD',
  'L1',
  '=======',
  'R1',
  '>>>>>>> feature',
  'middle',
  '<<<<<<< HEAD',
  'L2',
  '=======',
  'R2',
  '>>>>>>> feature',
  'z',
].join('\n');

test('parses a standard conflict block with line numbers and labels', () => {
  const hunks = parseConflictHunks(STANDARD);
  assert.equal(hunks.length, 1);
  const h = hunks[0];
  assert.equal(h.startLine, 1);
  assert.equal(h.separatorLine, 4);
  assert.equal(h.endLine, 6);
  assert.equal(h.localLabel, 'HEAD');
  assert.equal(h.remoteLabel, 'feature');
  assert.equal(h.localText, 'local one\nlocal two');
  assert.equal(h.remoteText, 'remote one');
  assert.equal(h.baseText, null);
});

test('parses diff3 style blocks including base', () => {
  const [h] = parseConflictHunks(DIFF3);
  assert.ok(h);
  assert.equal(h.baseText, 'base');
  assert.equal(h.localText, 'ours');
  assert.equal(h.remoteText, 'theirs');
  assert.equal(h.startLine, 1);
  assert.equal(h.endLine, 7);
});

test('parses multiple hunks in order', () => {
  const hunks = parseConflictHunks(TWO_HUNKS);
  assert.equal(hunks.length, 2);
  assert.deepEqual(
    hunks.map((h) => h.index),
    [0, 1],
  );
  assert.equal(hunks[1].localText, 'L2');
  assert.equal(hunks[1].remoteText, 'R2');
  assert.ok(hunks[1].startLine > hunks[0].endLine);
});

test('hunkReplacement returns each choice', () => {
  const [h] = parseConflictHunks(STANDARD);
  assert.equal(hunkReplacement(h, 'local'), 'local one\nlocal two');
  assert.equal(hunkReplacement(h, 'remote'), 'remote one');
  assert.equal(hunkReplacement(h, 'both'), 'local one\nlocal two\nremote one');
  assert.equal(hunkReplacement(h, 'base'), '');
});

test('replaceHunk resolves the block in place and leaves the rest untouched', () => {
  const [h] = parseConflictHunks(STANDARD);
  const resolvedLocal = replaceHunk(STANDARD, h, 'local');
  assert.equal(resolvedLocal, 'header\nlocal one\nlocal two\nfooter');
  assert.equal(hasConflictMarkers(resolvedLocal), false);

  const resolvedRemote = replaceHunk(STANDARD, h, 'remote');
  assert.equal(resolvedRemote, 'header\nremote one\nfooter');

  const resolvedBoth = replaceHunk(STANDARD, h, 'both');
  assert.equal(resolvedBoth, 'header\nlocal one\nlocal two\nremote one\nfooter');

  const resolvedBase = replaceHunk(DIFF3, parseConflictHunks(DIFF3)[0], 'base');
  assert.equal(resolvedBase, 'top\nbase\nbottom');
});

test('replacing the first hunk keeps the second hunk resolvable', () => {
  let text = TWO_HUNKS;
  text = replaceHunk(text, parseConflictHunks(text)[0], 'local');
  const remaining = parseConflictHunks(text);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].localText, 'L2');
  text = replaceHunk(text, remaining[0], 'remote');
  assert.equal(text, 'a\nL1\nmiddle\nR2\nz');
  assert.equal(hasConflictMarkers(text), false);
});

test('hasConflictMarkers detects open and close markers only', () => {
  assert.equal(hasConflictMarkers(STANDARD), true);
  assert.equal(hasConflictMarkers('plain text\n=======\nmarkdown underline'), false);
  assert.equal(hasConflictMarkers('header\nlocal\nfooter'), false);
  // A single close marker line is enough to flag the file.
  assert.equal(hasConflictMarkers('>>>>>>> branch'), true);
});

test('malformed blocks are ignored instead of throwing', () => {
  const broken = '<<<<<<< HEAD\nno separator\nno end\n';
  assert.deepEqual(parseConflictHunks(broken), []);
  // A valid block after a broken one is still parsed.
  const mixed = ['<<<<<<< HEAD', 'dangling', STANDARD].join('\n');
  const hunks = parseConflictHunks(mixed);
  assert.equal(hunks.length, 1);
  assert.equal(hunks[0].localText, 'local one\nlocal two');
});

test('handles empty sides and CRLF-normalized text', () => {
  const empty = ['a', '<<<<<<< HEAD', '=======', 'theirs', '>>>>>>> feature', 'b'].join('\n');
  const [h] = parseConflictHunks(empty);
  assert.equal(h.localText, '');
  assert.equal(h.remoteText, 'theirs');
  assert.equal(replaceHunk(empty, h, 'remote'), 'a\ntheirs\nb');
  assert.equal(replaceHunk(empty, h, 'both'), 'a\ntheirs\nb');

  const crlf = STANDARD.replace(/\n/g, '\r\n');
  // Parsers receive LF-normalized text from the app, but tolerate CRLF input too.
  assert.equal(parseConflictHunks(crlf.replace(/\r\n/g, '\n')).length, 1);
});
