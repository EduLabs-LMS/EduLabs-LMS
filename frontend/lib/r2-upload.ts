'use client';

/**
 * Sends a file straight to R2 when the server says R2 is the only store. Returns false when the app still uploads to
 * Supabase Storage, so the caller does what it always did.
 */
export async function uploadedToR2(bucket: string, path: string, file: File, onProgress?: (percent: number) => void): Promise<boolean> {
  const response = await fetch('/api/storage/upload-url', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bucket, path, contentType: file.type, size: file.size }) });
  const where = await response.json().catch(() => null) as { mode?: string; url?: string; headers?: Record<string, string>; error?: string } | null;
  if (!response.ok || !where) throw Object.assign(new Error(where?.error || 'Upload refused'), { status: response.status });
  if (where.mode !== 'r2' || !where.url) return false;
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', where.url!);
    for (const [name, value] of Object.entries(where.headers ?? {})) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100)); };
    xhr.onerror = () => reject(new Error('Upload connection failed.'));
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error('Storage refused this upload.')));
    xhr.send(file);
  });
  return true;
}
