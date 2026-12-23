import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/shared/contracts/database.types';

/**
 * May the signed-in person edit this course? The database decides (public.staff_course_rights, migration 20261231140000): a staff member with a
 * permission record is judged by the record, everyone else as before. Null: the database does not have the function yet, so the caller keeps its
 * old role check (a deploy never has to wait for the migration).
 */
export async function courseEditRight(client: SupabaseClient<Database>, courseId: string): Promise<boolean | null> {
  const { data, error } = await client.rpc('staff_course_rights', { p_course_ids: [courseId] });
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') return null;
    throw new Error('Permission lookup failed');
  }
  return !!data?.some(row => row.course_id === courseId && row.can_edit);
}
