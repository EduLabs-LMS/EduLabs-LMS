import 'server-only';
import { getSupabaseServerClient } from '@/server/integrations/supabase';
import { createS3 } from '@/server/storage/s3';
import { databaseGate, objectKey, r2Config, type Rpc } from '@/server/storage/r2';
import { uploadRules } from '@/shared/upload-rules';

export const uploadUrlFailure = (message: string, status = 400) => Object.assign(new Error(message), { status });
export const UPLOAD_URL_SECONDS = 600;

/**
 * Where the browser should send a file. While R2 is the only store: a link for exactly that object, size and type, made
 * only if the database lets this caller add it (the same rule the Storage insert policy applies). Otherwise "supabase".
 */
export async function uploadUrl(input: { bucket: string; path: string; contentType: string; size: number }): Promise<{ mode: 'supabase' } | { mode: 'r2'; url: string; headers: Record<string, string> }> {
  const config = r2Config();
  if (config?.mode !== 'r2') return { mode: 'supabase' };
  const rules = uploadRules[input.bucket];
  // Supabase Storage enforced each bucket's size and types; on R2 this is where they are held.
  if (!rules || !rules.types.includes(input.contentType) || !Number.isSafeInteger(input.size) || input.size < 1 || input.size > rules.limit) throw uploadUrlFailure('Unsupported file type or size', 415);
  if (input.path.length > 500 || input.path.startsWith('/') || input.path.split('/').some((part) => part === '' || part === '.' || part === '..')) throw uploadUrlFailure('Unexpected upload path');
  const client = await getSupabaseServerClient();
  const gate = databaseGate((name, args) => (client as unknown as { rpc: Rpc }).rpc(name, args), async () => false);
  if (!(await gate.may(input.bucket, input.path, 'insert'))) throw uploadUrlFailure('Upload denied', 403);
  return { mode: 'r2', ...createS3(config).presignPut(objectKey(input.bucket, input.path), UPLOAD_URL_SECONDS, input.size, input.contentType) };
}
