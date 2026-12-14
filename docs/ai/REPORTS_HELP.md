# Reports: what the numbers mean (teacher help text)

Audit finding A8-09. This is the text for the teacher help; the partner decides where it appears and how it looks. The same sentences, in English and Arabic,
are in `frontend/locales/en.ts` and `frontend/locales/ar.ts` as the keys `rp.help.*` (no screen uses them yet). The rules below are what the database does today; this
file changes no behaviour.

| Key | What it says |
| --- | --- |
| `rp.help.title` | How to read these numbers |
| `rp.help.period` | The default is the last 4 weeks, by Cairo time. |
| `rp.help.attendance` | A session is marked attended, absent or not marked. There is no "excused". A session that is not marked is never counted, for or against the student. |
| `rp.help.homework` | A homework handed in late counts as done and is not flagged as late in these numbers. A student's page shows only done, missing or still open. |
| `rp.help.exams` | The exam percentage is weighted by points: all the scores added up, over all the maximums added up. A 50-point exam therefore counts more than a 12-point quiz. The exam count on the summary counts exams; a student's line counts that student's results. |
| `rp.help.attention` | "Needs attention" is a count, not a judgement. A student is listed when any one of these is true: 2 or more absences; 2 or more homework missing; an exam result under 50%; or one exam missed. The reason is shown with its number. |
| `rp.help.caps` | Lists are capped so that they stay quick: "Everyone" shows up to 300 students, and "needs attention" shows 25 at a time. The totals are always the full count, and the screen says when a list is cut. |
| `rp.help.moved` | A student who moved to another Group is counted in each Group for the sessions they attended there. The Students screen adds the two together, and says which Group each miss belongs to. |
