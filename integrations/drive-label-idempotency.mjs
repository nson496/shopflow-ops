const asFile = (file, idempotencyKey) => ({
  id: String(file?.id || ''),
  name: String(file?.name || ''),
  url: String(file?.webViewLink || (file?.id ? `https://drive.google.com/file/d/${encodeURIComponent(String(file.id))}/view` : '')),
  mimeType: String(file?.mimeType || ''),
  parents: Array.isArray(file?.parents) ? file.parents.map(String) : [],
  sameLabel: Boolean(idempotencyKey && file?.appProperties?.shopflowLabelKey === idempotencyKey)
});

/** Distinguish a recovered Label from an unrelated file with the same name. */
export function classifyDriveLabelFiles({ idempotencyKey = '', folderId = '', name = '', keyedFiles = [], sameNameFiles = [] } = {}) {
  const files = new Map();
  for (const file of [...keyedFiles, ...sameNameFiles]) {
    const mapped = asFile(file, idempotencyKey);
    if (mapped.id) files.set(mapped.id, mapped);
  }
  const all = [...files.values()];
  const matches = all.filter(file => file.sameLabel);
  if (matches.length > 1) return { status: 'ambiguous', matches, nameCollisions: [] };
  if (matches.length === 1) {
    const existingFile = matches[0];
    const nameCollisions = all.filter(file => file.id !== existingFile.id && file.name === name && file.parents.includes(String(folderId)));
    if (!existingFile.parents.length) return { status: 'parent_unknown', existingFile, nameCollisions };
    if (!existingFile.parents.includes(String(folderId))) return { status: 'wrong_folder', existingFile, nameCollisions };
    return { status: 'recovered', existingFile, nameCollisions };
  }
  const nameCollisions = all.filter(file => sameNameFiles.some(item => String(item?.id || '') === file.id));
  return { status: nameCollisions.length ? 'name_collision' : 'new', nameCollisions };
}
