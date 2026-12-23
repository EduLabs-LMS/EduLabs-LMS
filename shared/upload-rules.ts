/**
 * Size limit and allowed types of each file bucket: what the Supabase bucket settings enforce, held by the app for uploads
 * that go straight to R2. scripts/r2-storage.test.cjs keeps this equal to the bucket definitions in the migrations.
 */
const images = ['image/jpeg', 'image/png', 'image/webp'];
export const uploadRules: Record<string, { limit: number; types: string[] } | undefined> = {
  'lms-course-media': { limit: 536870912, types: [...images, 'application/pdf', 'video/mp4', 'text/plain'] },
  'lms-homework': { limit: 50000000, types: ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'video/mp4'] },
  'lms-exams': { limit: 5242880, types: ['image/png', 'image/jpeg', 'image/webp'] },
};
