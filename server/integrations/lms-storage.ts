import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/shared/contracts/database.types';

// The legacy submissions bucket is retired with the legacy exam system (Track 10); course media is the only bucket this adapter serves.
export interface LmsMediaStorage {
  upload(bucket: 'lms-course-media', path: string, file: Blob): Promise<void>;
  download(bucket: 'lms-course-media', path: string): Promise<Blob>;
}

/** Register metadata, upload once, then complete via RPC. No public URLs. */
export function createSupabaseMediaStorage(client: SupabaseClient<Database>): LmsMediaStorage {
  return {
    async upload(bucket, path, file) {
      if (file.size > 50_000_000) throw new Error('File exceeds bucket limit');
      const { error } = await client.storage.from(bucket).upload(path, file, { upsert: false, contentType: file.type });
      if (error) throw new Error('Private file upload failed');
    },
    async download(bucket, path) {
      const { data, error } = await client.storage.from(bucket).download(path);
      if (error || !data) throw new Error('Private file unavailable');
      return data;
    },
  };
}
