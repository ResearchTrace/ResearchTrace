import { normalizeStoredPdfRecord, openFileDb, FILE_STORE, type StoredPdf } from './storage';

export type DocumentPageText = StoredPdf['pages'][number];
export type LocalPaperDocument = StoredPdf;

export async function readPaperDocument(paperId: string): Promise<LocalPaperDocument | undefined> {
  const db = await openFileDb();
  try {
    const raw = await new Promise<unknown>((resolve, reject) => {
      try {
        const request = db.transaction(FILE_STORE, 'readonly').objectStore(FILE_STORE).get(paperId);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('读取论文本地页面文本失败。'));
      } catch (error) {
        reject(error);
      }
    });
    // Page text remains useful for local review even when an old record has no
    // Blob field. The PDF reader itself still requires a real Blob.
    return normalizeStoredPdfRecord(raw, true);
  } finally {
    db.close();
  }
}
