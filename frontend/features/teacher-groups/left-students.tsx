'use client';
import { L, useLanguage } from '@/frontend/components/language-provider';
import { Rows } from '@/frontend/features/teacher-reports/group-report';
import type { GroupRow } from '@/shared/contracts/groups';
import type { GroupReport } from '@/shared/contracts/teacher-reports';

/**
 * Students who have numbers in this Group's report but are not in the Group any more (moved, removed or suspended, A8-05). The Students tab lists
 * the current members only, so without this their record could not be reached from the Group. Shown only when there is someone to show.
 */
export function LeftStudents({ report, present, query, offeringId }: { report: GroupReport; present: readonly Pick<GroupRow, 'user_id'>[]; query: string; offeringId: string }) {
  const { number } = useLanguage();
  const here = new Set(present.map(r => r.user_id));
  const lines = [...report.attention, ...report.everyone].filter(l => !here.has(l.userId) && l.name.toLowerCase().includes(query));
  if (!lines.length) return null;
  return <section className="d-rp-section" data-left-list>
    <h3 className="d-rp-h"><L id="tg.students.left" values={{ count: number(lines.length) }} /></h3>
    <Rows lines={lines} offeringId={offeringId} />
  </section>;
}
