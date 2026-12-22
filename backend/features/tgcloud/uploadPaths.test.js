import assert from 'node:assert/strict';
import test from 'node:test';
import { parseUploadRelativePath } from './uploadPaths.js';

test('plain file uploads stay in the selected folder', () => {
  assert.deepEqual(parseUploadRelativePath('', 'notes.txt'), {
    folderSegments: [],
    displayPath: 'notes.txt',
  });
});

test('folder uploads preserve the root and nested relative path', () => {
  assert.deepEqual(parseUploadRelativePath('Project/Docs/plan.pdf', 'plan.pdf'), {
    folderSegments: ['Project', 'Docs'],
    displayPath: 'Project/Docs/plan.pdf',
  });
});

test('folder upload paths reject absolute paths, traversal, and mismatched filenames', () => {
  for (const path of ['/Project/file.txt', 'C:\\Project\\file.txt', 'Project/../file.txt', 'Project/other.txt']) {
    assert.throws(() => parseUploadRelativePath(path, 'file.txt'));
  }
});
