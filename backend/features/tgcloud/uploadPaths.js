export function parseUploadRelativePath(relativePath, fileName) {
  if (!fileName) throw new Error('An uploaded file must have a name.');
  if (relativePath === undefined || relativePath === null || relativePath === '') {
    return { folderSegments: [], displayPath: fileName };
  }
  if (typeof relativePath !== 'string') throw new Error('Invalid upload path.');

  const normalized = relativePath.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw new Error('Upload paths must be relative to the selected folder.');
  }
  const segments = normalized.split('/');
  if (segments.some(segment => !segment || segment === '.' || segment === '..' || segment.includes('\0'))) {
    throw new Error('Upload path contains an invalid folder name.');
  }
  if (segments.pop() !== fileName) throw new Error('Upload path does not match the selected file.');

  return {
    folderSegments: segments,
    displayPath: [...segments, fileName].join('/'),
  };
}
