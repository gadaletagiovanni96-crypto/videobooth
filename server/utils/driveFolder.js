'use strict';
/**
 * Estrae il Folder ID da un link Google Drive. Formati supportati:
 *  - https://drive.google.com/drive/folders/<ID>?usp=sharing
 *  - https://drive.google.com/drive/u/0/folders/<ID>
 *  - https://drive.google.com/open?id=<ID>
 *  - https://drive.google.com/folderview?id=<ID>
 *  - <ID> nudo
 */
const ID_RE = /^[A-Za-z0-9_-]{10,}$/;

function extractFolderId(input) {
  if (!input) return null;
  const s = String(input).trim();
  if (ID_RE.test(s)) return s;
  let m = s.match(/\/folders\/([A-Za-z0-9_-]{10,})/);
  if (m) return m[1];
  try {
    const id = new URL(s).searchParams.get('id');
    if (id && ID_RE.test(id)) return id;
  } catch { /* non è un URL */ }
  m = s.match(/[A-Za-z0-9_-]{25,}/);
  return m ? m[0] : null;
}

const folderUrl = (id) => (id ? `https://drive.google.com/drive/folders/${id}?usp=sharing` : null);

module.exports = { extractFolderId, folderUrl };
