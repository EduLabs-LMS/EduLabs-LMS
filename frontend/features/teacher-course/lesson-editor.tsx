'use client';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { AlertCircle, Loader2 } from 'lucide-react';
import { Button, buttonClass } from '@/frontend/components/design/button';
import { Collapse } from '@/frontend/components/design/collapse';
import { Dialog } from '@/frontend/components/design/dialog';
import { Field } from '@/frontend/components/design/field';
import { Icon } from '@/frontend/components/design/icon';
import { PageHeader } from '@/frontend/components/design/page-header';
import { StatusPill } from '@/frontend/components/design/status-pill';
import { useUnsavedChanges } from '@/frontend/components/design/unsaved-guard';
import { L, useLanguage } from '@/frontend/components/language-provider';
import { actionToast } from '@/frontend/lib/action-toast';
import { uploadLessonFile } from '@/frontend/lib/lesson-upload';
import type { MessageKey } from '@/frontend/locales/messages';
import { SectionError, StatusBadge } from '@/frontend/features/teacher-home/parts';
import { lessonPlayback } from '@/shared/contracts/lessons';
import { coursePagePath } from '@/shared/teacher-course-page';
import {
  COVER_TYPES, FILE_TYPES, LESSON_TITLE_MAX, NOTES_MAX, VIDEO_TYPE, attachEdit, coverEdit, createPartEdit, deletePartEdit, editorFailure, fileProblem, inOrder, lessonEditorApi,
  lessonTextEdit, megabytes, partEdit, removeFileEdit, reorderPartsEdit, videoLinkProblem,
  type EditorEdit, type EditorFailure, type EditorPart, type LessonEditorData, type LinkProblem,
} from '@/shared/lesson-editor';
import { countWord, partRefusalSentences } from './content-words';
import { LessonVideoCard, LessonVideoUpload, useLessonVideos } from './lesson-video';

/** A failure, said where it happened: `at` is the place (the lesson form, the cover, a part). `local` is one the screen found before sending anything. */
type Shown = { at: string; failure: EditorFailure | { kind: 'local'; words: MessageKey } };
type Popup = { type: 'delete'; id: string } | { type: 'unpublish' } | null;
type Text = { title: string; description: string };

const failureWords: Partial<Record<string, MessageKey>> = {
  changed: 'tc.content.changed', denied: 'tc.content.denied', invalid: 'tc.content.invalid', failed: 'tc.content.failed', too_large: 'tc.content.too_large',
  unknown: 'tc.error.unknown', signin: 'tc.error.signin', archived: 'tc.content.archived', needs_content: 'tc.editor.needs_content',
};
const linkWords: Record<LinkProblem, MessageKey> = {
  empty: 'tc.editor.link.empty', too_long: 'tc.editor.link.too_long', not_link: 'tc.editor.link.not_link', not_https: 'tc.editor.link.not_https', unsupported: 'tc.editor.link.unsupported',
};

/** Best effort: an upload nothing references any more goes the existing way (archive_unused_lesson_upload, then the Storage object). Refused when it is still used. */
function cleanup(courseId: string, assetId: string | null) {
  if (!assetId) return;
  void fetch(`/api/learning/${courseId}/cleanup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: assetId }) }).catch(() => undefined);
}

/** A short-lived signed address of an uploaded video or cover, through the existing media route (row-level security decides who may see it). */
function useMediaUrl(courseId: string, assetId: string | null) {
  const [state, setState] = useState<{ id: string; url: string | null; failed: boolean } | null>(null);
  useEffect(() => {
    if (!assetId) return;
    let live = true;
    setState({ id: assetId, url: null, failed: false });
    fetch(`/api/learning/${courseId}/media`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: assetId }) })
      .then(async r => { const body = await r.json() as { url?: string }; if (!r.ok || !body.url) throw new Error('media'); if (live) setState({ id: assetId, url: body.url, failed: false }); })
      .catch(() => { if (live) setState({ id: assetId, url: null, failed: true }); });
    return () => { live = false; };
  }, [courseId, assetId]);
  return state?.id === assetId ? state : null;
}

/** The lesson editor: the lesson's text, cover and publishing, and its parts with their video, notes and files. Every change goes through the server, which answers with a fresh read. */
export function LessonEditor({ courseId, lessonId, initial }: { courseId: string; lessonId: string; initial: LessonEditorData | null }) {
  const { t } = useLanguage();
  const api = lessonEditorApi(courseId, lessonId);
  const videos = useLessonVideos(courseId, lessonId);
  const [data, setData] = useState<LessonEditorData | null>(initial);
  const [readFailure, setReadFailure] = useState<number | null | undefined>(initial ? undefined : null);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [lessonText, setLessonText] = useState<Text | null>(null);
  const [partText, setPartText] = useState<Record<string, Text>>({});
  const [links, setLinks] = useState<Record<string, string>>({});
  const [linkProblem, setLinkProblem] = useState<{ id: string; problem: LinkProblem } | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newTitleError, setNewTitleError] = useState(false);
  const [titleError, setTitleError] = useState<{ at: string; words: MessageKey } | null>(null);
  const [popup, setPopup] = useState<Popup>(null);
  const [live, setLive] = useState('');
  const sending = useRef(false);
  const lastRead = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const focusTarget = useRef<string | null>(null);
  const popupOpen = useRef(false);
  const [focusTick, setFocusTick] = useState(0);

  const canEdit = Boolean(data?.canEdit && !data.archived);
  const parts = data ? inOrder(data.parts) : [];
  const lesson = data?.lesson;

  // ---- reading
  const read = useCallback(async () => {
    const mine = ++lastRead.current;
    const response = await fetch(api, { cache: 'no-store' });
    if (!response.ok) throw Object.assign(new Error('editor'), { status: response.status });
    const next = await response.json() as LessonEditorData;
    if (mine === lastRead.current) setData(next);
    return next;
  }, [api]);
  const retryFirst = () => { setReading(true); read().then(() => setReadFailure(undefined)).catch((e: unknown) => setReadFailure((e as { status?: number }).status ?? null)).finally(() => setReading(false)); };
  const reload = async () => {
    setReading(true);
    try { await read(); setShown(null); } catch { setShown(current => current && { ...current, failure: { kind: 'unknown' } }); } finally { setReading(false); }
  };

  // ---- focus: the control that acted keeps the focus once the read has re-rendered and any dialog has handed it back
  const focusOn = useCallback((key: string) => { focusTarget.current = key; setFocusTick(n => n + 1); }, []);
  useEffect(() => {
    const key = focusTarget.current;
    if (!key || popupOpen.current || !root.current) return;
    const element = root.current.querySelector<HTMLElement>(`[data-focus="${key}"]`);
    if (element) { element.focus(); focusTarget.current = null; }
  }, [focusTick, data, open, adding]);
  const say = useCallback((text: string) => { setLive(text); actionToast(text); }, []);

  // ---- writing, one at a time: the next change needs the versions this one returns
  async function run<T>(at: string, work: () => Promise<T>): Promise<T | undefined> {
    if (sending.current) return undefined;
    sending.current = true; setBusy(at); setShown(null);
    try { return await work(); } finally { sending.current = false; setBusy(null); }
  }
  /** One POST; a saved change takes the read in its reply (or reads again). Any failure is shown at `at` and nothing on screen changes. */
  async function post(url: string, body: unknown, at: string, ownRead: boolean): Promise<string | null> {
    let response: Response | null = null;
    try { response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); } catch { response = null; }
    const reply = response ? await response.json().catch(() => null) as { id?: string; editor?: LessonEditorData | null } | null : null;
    if (response?.ok && reply?.id) {
      lastRead.current++;
      if (ownRead && reply.editor) setData(reply.editor);
      else await read().catch(() => setShown({ at, failure: { kind: 'unknown' } }));
      return reply.id;
    }
    const failure = editorFailure(response ? response.status : null, reply);
    setShown({ at, failure });
    if (failure.kind === 'archived' || failure.kind === 'refused') void read().catch(() => undefined);
    return null;
  }
  const send = (edit: EditorEdit, at: string) => run(at, () => post(api, edit, at, true));

  /** Check the file, upload it (direct to private Storage, then the server's byte check), then attach it. An upload that is never attached is cleaned up. */
  const uploadThen = (file: File, allowed: readonly string[], at: string, make: (asset: { id: string; name: string }) => EditorEdit, freed: string | null = null) => run(at, async () => {
    const problem = fileProblem(file, allowed);
    if (problem) { setShown({ at, failure: { kind: 'local', words: problem === 'type' ? 'tc.editor.file.type' : 'tc.editor.file.size' } }); return null; }
    setUploading(at);
    let asset: { id: string; name: string };
    try { asset = await uploadLessonFile(courseId, file); }
    catch { setShown({ at, failure: { kind: 'local', words: 'tc.editor.upload_failed' } }); return null; }
    finally { setUploading(null); }
    const id = await post(api, make(asset), at, true);
    if (!id) { cleanup(courseId, asset.id); return null; }
    cleanup(courseId, freed);
    return id;
  });

  // ---- the lesson
  async function saveLessonNow(): Promise<boolean> {
    if (!lesson || !lessonText) return false;
    const title = lessonText.title.trim();
    if (!title) { setTitleError({ at: 'lesson', words: 'tc.content.empty_name' }); return false; }
    if (title.length > LESSON_TITLE_MAX) { setTitleError({ at: 'lesson', words: 'tc.settings.too_long' }); return false; }
    setTitleError(null);
    const id = await send(lessonTextEdit(lesson, title, lessonText.description), 'lesson');
    if (id) { setLessonText(null); say(t('tc.editor.saved')); focusOn('lesson-save'); return true; }
    return false;
  }
  async function saveLesson(event: FormEvent) {
    event.preventDefault();
    await saveLessonNow();
  }
  async function setLessonStatus(action: 'publish_lesson' | 'unpublish_lesson') {
    if (!lesson) return;
    const id = await run('status', () => post(`/api/teacher/courses/${courseId}/content`, { action, id: lesson.id, updatedAt: lesson.updatedAt }, 'status', false));
    if (id) say(t(action === 'publish_lesson' ? 'tc.content.live.published' : 'tc.content.live.unpublished', { title: lesson.title }));
    focusOn('lesson-status');
  }
  const pickCover = (file: File) => lesson && void uploadThen(file, COVER_TYPES, 'cover', asset => coverEdit(lesson, asset.id), lesson.coverAssetId).then(id => { if (id) { say(t('tc.editor.saved')); focusOn('cover-pick'); } });
  async function removeCover() {
    if (!lesson) return;
    const freed = lesson.coverAssetId;
    const id = await send(coverEdit(lesson, null), 'cover');
    if (id) { cleanup(courseId, freed); say(t('tc.editor.saved')); focusOn('cover-pick'); }
  }

  // ---- parts
  async function addPart(event: FormEvent) {
    event.preventDefault();
    const title = newTitle.trim();
    if (!title) { setNewTitleError(true); return; }
    setNewTitleError(false);
    const id = await send(createPartEdit(lessonId, title), 'add');
    if (id) {
      setAdding(false); setNewTitle('');
      setOpen(current => new Set(current).add(id));
      say(t('tc.content.live.added', { title }));
      focusOn(`title-${id}`);
    }
  }
  async function savePartNow(part: EditorPart): Promise<boolean> {
    const text = partText[part.id];
    if (!text) return false;
    const title = text.title.trim();
    if (!title) { setTitleError({ at: part.id, words: 'tc.content.empty_name' }); return false; }
    if (title.length > LESSON_TITLE_MAX) { setTitleError({ at: part.id, words: 'tc.settings.too_long' }); return false; }
    setTitleError(null);
    const id = await send(partEdit(part, { title, description: text.description }), part.id);
    if (id) { setPartText(({ [part.id]: _done, ...rest }) => rest); say(t('tc.editor.saved')); focusOn(`save-${part.id}`); return true; }
    return false;
  }
  async function savePart(part: EditorPart, event: FormEvent) {
    event.preventDefault();
    await savePartNow(part);
  }
  async function applyLink(part: EditorPart) {
    const value = (links[part.id] ?? '').trim();
    const problem = videoLinkProblem(value);
    setLinkProblem(problem ? { id: part.id, problem } : null);
    if (problem) return;
    const id = await send(partEdit(part, { videoUrl: value, videoAssetId: null }), part.id);
    if (id) { setLinks(({ [part.id]: _done, ...rest }) => rest); say(t('tc.editor.saved')); focusOn(`video-remove-${part.id}`); }
  }
  const pickVideo = (part: EditorPart, file: File) => void uploadThen(file, [VIDEO_TYPE], part.id, asset => partEdit(part, { videoAssetId: asset.id, videoUrl: null }))
    .then(id => { if (id) { say(t('tc.editor.saved')); focusOn(`video-remove-${part.id}`); } });
  async function removeVideo(part: EditorPart) {
    const freed = part.videoAssetId;
    const id = await send(partEdit(part, { videoUrl: null, videoAssetId: null }), part.id);
    if (id) { cleanup(courseId, freed); say(t('tc.editor.saved')); focusOn(`video-link-${part.id}`); }
  }
  const pickFile = (part: EditorPart, file: File) => void uploadThen(file, FILE_TYPES, part.id, asset => attachEdit(part, asset.name || file.name, asset.id))
    .then(id => { if (id) { say(t('tc.editor.saved')); focusOn(`file-add-${part.id}`); } });
  async function removeFile(part: EditorPart, fileId: string) {
    const file = part.files.find(f => f.id === fileId);
    const id = await send(removeFileEdit(part, fileId), part.id);
    if (id) { cleanup(courseId, file?.assetId ?? null); say(t('tc.editor.saved')); focusOn(`file-add-${part.id}`); }
  }
  async function setPartStatus(part: EditorPart, status: 'draft' | 'published') {
    // Typed but unsaved notes or a title are not sent with a publish: the part publishes as the server has it.
    const id = await send(partEdit(part, { status }), part.id);
    if (id) say(t(status === 'published' ? 'tc.content.live.published' : 'tc.content.live.unpublished', { title: part.title }));
    focusOn(`status-${part.id}`);
  }
  async function movePart(index: number, to: number, key: 'up' | 'down') {
    const edit = reorderPartsEdit(lessonId, parts, index, to);
    const part = parts[index];
    if (!edit || !part) return;
    const id = await send(edit, part.id);
    if (id) say(t('tc.editor.live.moved', { title: part.title, n: to + 1 }));
    // At the top or the bottom the button just used is off; the other one takes the focus.
    const last = parts.length - 1, landed = id ? to : index;
    focusOn(`${key === 'up' && landed === 0 ? 'down' : key === 'down' && landed === last ? 'up' : key}-${part.id}`);
  }
  async function confirmDelete() {
    if (popup?.type !== 'delete') return;
    const index = parts.findIndex(p => p.id === popup.id), part = parts[index];
    if (!part) { closePopup(); return; }
    const id = await send(deletePartEdit(part), part.id);
    if (id) {
      cleanup(courseId, part.videoAssetId);
      void videos.cancel(part.id);
      part.files.forEach(f => cleanup(courseId, f.assetId));
      say(t('tc.content.live.deleted', { title: part.title }));
      const neighbour = parts[index + 1] ?? parts[index - 1];
      focusOn(neighbour ? `toggle-${neighbour.id}` : 'add-part');
    } else focusOn(`delete-${part.id}`);
    closePopup();
  }
  async function confirmUnpublish() { await setLessonStatus('unpublish_lesson'); closePopup(); }
  const openPopup = (next: Popup) => { popupOpen.current = true; setPopup(next); };
  const closePopup = () => setPopup(null);
  const onPopupClosed = () => { popupOpen.current = false; setFocusTick(n => n + 1); };

  const lessonDirty = Boolean(canEdit && lesson && lessonText && (lessonText.title !== lesson.title || lessonText.description !== lesson.description));
  const dirtyParts = canEdit ? parts.filter(p => {
    const d = partText[p.id];
    return Boolean(d && (d.title !== p.title || d.description !== p.description));
  }) : [];
  const anyDirty = lessonDirty || dirtyParts.length > 0;
  const unsaved = useUnsavedChanges({
    dirty: anyDirty,
    onSave: async () => {
      if (lessonDirty && !(await saveLessonNow())) return false;
      for (const p of dirtyParts) if (!(await savePartNow(p))) return false;
      return true;
    },
    onDiscard: () => { setLessonText(null); setPartText({}); setTitleError(null); },
  });

  // ---- rendering
  const back = { href: coursePagePath(courseId), label: <L id="tc.editor.back" />, data: { 'data-editor-back': '' } };
  if (!data || !lesson) return <div data-lesson-editor data-state="error" className="d-page">
    <Link href={back.href} data-editor-back className="d-back d-focus"><Icon name="back" size={16} /><L id="tc.editor.back" /></Link>
    <SectionError status={readFailure ?? null} onRetry={retryFirst} pending={reading} />
  </div>;

  const failureAt = (at: string) => shown?.at === at ? <FailureBox shown={shown} reload={() => void reload()} reading={reading} /> : null;
  const working = (at: string) => busy === at;
  const spinner = (at: string) => working(at) ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null;
  const text = lessonText ?? { title: lesson.title, description: lesson.description };
  const deleting = popup?.type === 'delete' ? parts.find(p => p.id === popup.id) : undefined;

  return <div ref={root} data-lesson-editor data-lesson={lesson.id} className="d-page">
    <PageHeader back={back} title={<span data-editor-title><bdi dir="auto">{lesson.title}</bdi></span>} pill={<StatusBadge status={lesson.status} />}
      meta={<span data-editor-label>{t('tc.content.lesson_n', { n: lesson.label })}</span>} />

    {data.archived && <p data-editor-readonly="archived" className="d-content-line"><Icon name="info" /><L id="tc.content.archived" /></p>}
    {!data.archived && !data.canEdit && <p data-editor-readonly="staff" className="d-content-line"><Icon name="info" /><L id="tc.content.read_only" /></p>}

    <div className="d-lesson-layout">
      <div className="d-lesson-main d-stack-lg d-stretch">
        <section aria-labelledby="le-d" data-section="lesson" data-tour="lesson-details" className="d-lesson-card d-stack">
          <h2 id="le-d" className="d-section"><L id="tc.editor.details" /></h2>
          {canEdit ? <form data-lesson-form className="d-stack-form d-stretch" noValidate onSubmit={e => void saveLesson(e)}>
            <Field label={<L id="tc.editor.title" />} data-lesson-title-input dir="auto" value={text.title} maxLength={LESSON_TITLE_MAX + 20} autoComplete="off"
              error={titleError?.at === 'lesson' ? t(titleError.words, { max: LESSON_TITLE_MAX }) : undefined}
              onChange={e => { setLessonText({ ...text, title: e.target.value }); setTitleError(null); }} />
            <TextArea id="le-about" label={<L id="tc.editor.description" />} value={text.description} data={{ 'data-lesson-description': '' }} onChange={value => setLessonText({ ...text, description: value })} />
            <div className="d-actions">
              {lessonDirty && <Button type="button" variant="secondary" disabled={Boolean(busy)} onClick={() => { setLessonText(null); setTitleError(null); }}><L id="tc.cancel" /></Button>}
              <Button type="submit" variant="primary" data-lesson-save data-focus="lesson-save" aria-disabled={!lessonDirty || undefined} disabled={Boolean(busy) || !lessonDirty}>{spinner('lesson')}<L id="tc.content.save" /></Button>
            </div>
            {failureAt('lesson')}
          </form> : <div className="d-details-card"><dl className="d-details-dl">
            <div className="d-details-row"><dt><L id="tc.editor.title" /></dt><dd className="d-wrap"><bdi dir="auto">{lesson.title}</bdi></dd></div>
            {lesson.description && <div className="d-details-row"><dt><L id="tc.editor.description" /></dt><dd className="d-pre d-wrap"><bdi dir="auto">{lesson.description}</bdi></dd></div>}
          </dl></div>}
        </section>

        <section aria-labelledby="le-p" data-section="parts" data-tour="lesson-parts" className="d-stack d-stretch">
          <div className="d-content-head">
            <div className="d-stack-xs">
              <h2 id="le-p" className="d-section"><L id="tc.editor.parts" /></h2>
              <span data-parts-summary className="d-meta">{parts.length ? countWord(t, 'part', parts.length) : t('tc.editor.no_parts')}</span>
            </div>
            {canEdit && !adding && <Button variant="secondary" data-add-part data-tour="add-part" data-focus="add-part" disabled={Boolean(busy)} onClick={() => { setAdding(true); setNewTitle(''); setNewTitleError(false); setShown(null); focusOn('new-part'); }}><Icon name="plus" size={18} /><L id="tc.editor.add_part" /></Button>}
          </div>
          {parts.length > 0 && <ol data-parts className="d-parts-list">
            {parts.map((part, index) => {
              const expanded = open.has(part.id);
              const n = index + 1;
              const draft = partText[part.id] ?? { title: part.title, description: part.description };
              const dirty = Boolean(partText[part.id] && (draft.title !== part.title || draft.description !== part.description));
              const playback = lessonPlayback(part.videoUrl);
              const hasVideo = Boolean(part.videoUrl || part.videoAssetId || videos.has(part.id));
              const partIcon = hasVideo ? 'video' : part.files.length > 0 ? 'classwork' : 'courses';
              const togglePart = () => setOpen(current => { const next = new Set(current); if (expanded) next.delete(part.id); else next.add(part.id); return next; });
              return <li key={part.id} data-part={part.id} data-part-status={part.status} className="d-part-item">
                <div className="d-part-row">
                  <Button variant="icon" className="d-chapter-toggle-btn" aria-expanded={expanded} aria-controls={`le-part-${part.id}`} aria-label={t(expanded ? 'tc.editor.close_part' : 'tc.editor.open_part', { n })} data-part-toggle data-focus={`toggle-${part.id}`}
                    onClick={togglePart}><span className="d-chev-rot" data-open={expanded ? 'true' : undefined}><Icon name="chevron" /></span></Button>
                  <button type="button" className="d-part-head-trigger d-focus" onClick={togglePart}>
                    <span className="d-group-ic" aria-hidden="true"><Icon name={partIcon} size={18} /></span>
                    <span className="d-row-body">
                      <span data-part-label className="d-content-eyebrow">{t('tc.editor.part_n', { n })}</span>
                      <h3 data-part-title className="d-content-chapter-title"><bdi dir="auto">{part.title}</bdi></h3>
                    </span>
                  </button>
                  <span className="d-content-pills">
                    {hasVideo && <StatusPill tone="info"><Icon name="video" size={14} /><L id="tc.editor.video" /></StatusPill>}
                    {part.files.length > 0 && <StatusPill tone="neutral"><Icon name="classwork" size={14} />{part.files.length}</StatusPill>}
                    {part.status === 'draft' ? <StatusPill tone="neutral" data-part-draft=""><L id="tc.content.draft" /></StatusPill> : <StatusPill tone="success" data-part-published=""><L id="th.courses.published" /></StatusPill>}
                  </span>
                </div>
                {!expanded && failureAt(part.id)}
                <Collapse open={expanded}><div id={`le-part-${part.id}`} data-part-body className="d-part-body d-stack">
                  {canEdit ? <form data-part-form className="d-stack-form d-stretch" noValidate onSubmit={e => void savePart(part, e)}>
                    <Field label={<L id="tc.editor.part_title" />} data-part-title-input data-focus={`title-${part.id}`} dir="auto" value={draft.title} maxLength={LESSON_TITLE_MAX + 20} autoComplete="off"
                      error={titleError?.at === part.id ? t(titleError.words, { max: LESSON_TITLE_MAX }) : undefined}
                      onChange={e => { setPartText(current => ({ ...current, [part.id]: { ...draft, title: e.target.value } })); setTitleError(null); }} />
                    <TextArea id={`le-notes-${part.id}`} label={<L id="tc.editor.notes" />} value={draft.description} data={{ 'data-part-notes': '' }}
                      onChange={value => setPartText(current => ({ ...current, [part.id]: { ...draft, description: value } }))} />
                    <div className="d-actions">
                      {dirty && <Button type="button" variant="secondary" disabled={Boolean(busy)} onClick={() => { setPartText(({ [part.id]: _drop, ...rest }) => rest); setTitleError(null); }}><L id="tc.cancel" /></Button>}
                      <Button type="submit" variant="primary" data-part-save data-focus={`save-${part.id}`} aria-disabled={!dirty || undefined} disabled={Boolean(busy) || !dirty}>{working(part.id) && dirty ? spinner(part.id) : null}<L id="tc.editor.save_part" /></Button>
                    </div>
                  </form> : <div className="d-stack-xs">
                    {part.description && <p data-part-notes-read className="d-pre d-wrap"><bdi dir="auto">{part.description}</bdi></p>}
                  </div>}

                  <div data-part-video className="d-part-block d-stack-sm">
                    <h4 className="d-part-block-head"><Icon name="video" size={16} /><L id="tc.editor.video" /></h4>
                    {playback?.kind === 'embed' && <iframe data-video-embed src={playback.url} title={t('tc.editor.video_title', { title: part.title })} loading="lazy" referrerPolicy="strict-origin-when-cross-origin"
                      allow="encrypted-media; picture-in-picture; fullscreen" allowFullScreen className="aspect-video w-full rounded-xl border-0" />}
                    {part.videoUrl && playback?.kind !== 'embed' && <p className="d-meta d-wrap"><bdi dir="ltr">{part.videoUrl}</bdi></p>}
                    {part.videoAssetId && <UploadedVideo courseId={courseId} assetId={part.videoAssetId} title={part.title} />}
                    {videos.has(part.id) && <LessonVideoCard courseId={courseId} partId={part.id} title={part.title} videos={videos} canEdit={canEdit} />}
                    {!hasVideo && !canEdit && <p className="d-meta"><L id="tc.editor.video_none" /></p>}
                    {canEdit && !videos.has(part.id) && (part.videoUrl || part.videoAssetId
                      ? <div className="d-actions"><Button data-video-remove data-focus={`video-remove-${part.id}`} disabled={Boolean(busy)} onClick={() => void removeVideo(part)}><L id="tc.editor.video_remove" /></Button></div>
                      : <div className="d-stack-sm">
                        <form data-video-link-form className="d-stack-xs" noValidate onSubmit={e => { e.preventDefault(); void applyLink(part); }}>
                          <div className="d-video-link-row">
                            <Field label={<L id="tc.editor.video_link" />} type="url" inputMode="url" dir="ltr" autoComplete="off" placeholder="https://youtube.com/watch?v=..." data-video-link data-focus={`video-link-${part.id}`} value={links[part.id] ?? ''}
                              error={linkProblem?.id === part.id ? t(linkWords[linkProblem.problem]) : undefined}
                              onChange={e => { setLinks(current => ({ ...current, [part.id]: e.target.value })); setLinkProblem(null); }} />
                            <Button type="submit" variant="secondary" data-video-use disabled={Boolean(busy) || !(links[part.id] ?? '').trim()}><L id="tc.editor.video_use" /></Button>
                          </div>
                        </form>
                        <div className="d-part-divider"><span className="d-meta"><L id="tc.editor.video_or" /></span></div>
                        {videos.enabled ? <LessonVideoUpload partId={part.id} videos={videos} disabled={Boolean(busy)} /> : <div className="d-part-upload-row">
                          <FilePick accept={VIDEO_TYPE} busy={working(part.id)} uploading={uploading === part.id} disabled={Boolean(busy)} focus={`video-pick-${part.id}`} data={{ 'data-video-pick': '' }}
                            label={<L id="tc.editor.video_upload" />} onFile={file => pickVideo(part, file)} />
                          <p className="d-meta"><L id="tc.editor.video_hint" values={{ mb: megabytes(VIDEO_TYPE) }} /></p>
                        </div>}
                      </div>)}
                  </div>

                  <div data-part-files className="d-part-block d-stack-sm">
                    <h4 className="d-part-block-head"><Icon name="classwork" size={16} /><L id="tc.editor.files" /></h4>
                    {part.files.length ? <ul className="d-part-files-list">
                      {part.files.map(file => <li key={file.id} data-file={file.id} className="d-part-file-row">
                        <a href={`/api/learning/${courseId}/resources/${file.id}`} target="_blank" rel="noopener noreferrer" data-file-open className="d-focus d-wrap flex min-h-[40px] min-w-0 flex-1 items-center gap-2 font-medium hover:underline"><Icon name="classwork" size={16} /><bdi dir="auto">{file.name}</bdi></a>
                        {canEdit && <Button variant="icon" className="d-chapter-toggle-btn" data-file-remove aria-label={t('tc.editor.file_remove', { name: file.name })} disabled={Boolean(busy)} onClick={() => void removeFile(part, file.id)}><Icon name="close" size={16} /></Button>}
                      </li>)}
                    </ul> : <p className="d-meta"><L id="tc.editor.files_none" /></p>}
                    {canEdit && <div className="d-part-upload-row">
                      <FilePick accept={FILE_TYPES.join(',')} busy={working(part.id)} uploading={uploading === part.id} disabled={Boolean(busy)} focus={`file-add-${part.id}`} data={{ 'data-file-pick': '' }}
                        label={<L id="tc.editor.file_add" />} onFile={file => pickFile(part, file)} />
                      <p className="d-meta"><L id="tc.editor.files_hint" values={{ pdf: megabytes('application/pdf'), image: megabytes('image/png') }} /></p>
                    </div>}
                  </div>

                  <div data-part-status-row className="d-part-footer d-stack-sm">
                    <p className="d-meta"><L id={part.status === 'published' ? 'tc.editor.part_published' : 'tc.editor.part_draft'} /></p>
                    {canEdit && <div className="d-part-footer-actions">
                      <Button variant={part.status === 'draft' ? 'primary' : 'secondary'} data-part-publish={part.status === 'draft' ? '' : undefined} data-part-unpublish={part.status === 'published' ? '' : undefined} data-focus={`status-${part.id}`} disabled={Boolean(busy)}
                        onClick={() => void setPartStatus(part, part.status === 'draft' ? 'published' : 'draft')}><L id={part.status === 'draft' ? 'tc.editor.publish_part' : 'tc.editor.unpublish_part'} /></Button>
                      <div className="d-part-footer-secondary">
                        <Button variant="tertiary" data-part-up data-focus={`up-${part.id}`} aria-disabled={index === 0 || undefined} disabled={Boolean(busy) || index === 0} onClick={() => { if (index > 0) void movePart(index, index - 1, 'up'); }}><L id="tc.content.move_up" /></Button>
                        <Button variant="tertiary" data-part-down data-focus={`down-${part.id}`} aria-disabled={index === parts.length - 1 || undefined} disabled={Boolean(busy) || index === parts.length - 1} onClick={() => { if (index < parts.length - 1) void movePart(index, index + 1, 'down'); }}><L id="tc.content.move_down" /></Button>
                        <Button variant="tertiary" className="d-btn--danger-text" data-part-delete data-focus={`delete-${part.id}`} disabled={Boolean(busy)} onClick={() => openPopup({ type: 'delete', id: part.id })}><L id="tc.editor.delete_part" /></Button>
                      </div>
                    </div>}
                  </div>
                  {failureAt(part.id)}
                </div></Collapse>
              </li>;
            })}
          </ol>}
          {canEdit && adding && <form data-add-part-form className="d-lesson-card d-stack-form d-reveal" noValidate onSubmit={e => void addPart(e)} onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setAdding(false); focusOn('add-part'); } }}>
            <Field label={<L id="tc.editor.new_part" />} data-new-part data-focus="new-part" value={newTitle} maxLength={LESSON_TITLE_MAX} dir="auto" autoComplete="off"
              error={newTitleError ? t('tc.content.empty_name') : undefined} onChange={e => { setNewTitle(e.target.value); setNewTitleError(false); }} />
            <div className="d-content-form-actions">
              <Button data-add-cancel onClick={() => { setAdding(false); focusOn('add-part'); }}><L id="tc.cancel" /></Button>
              <Button type="submit" variant="primary" data-add-submit aria-busy={working('add') || undefined}>{spinner('add')}<L id="tc.content.add" /></Button>
            </div>
          </form>}
          {failureAt('add')}
        </section>
      </div>

      <aside className="d-lesson-rail d-stack">
        <div data-section="lesson-status" className="d-course-rail-card d-stack-sm">
          <h3 className="d-label"><L id="tc.editor.status" /></h3>
          <p data-lesson-status={lesson.status} className="d-body"><L id={lesson.status === 'published' ? 'tc.editor.status_published' : 'tc.editor.status_draft'} /></p>
          {canEdit && <div className="d-actions">
            {lesson.status === 'draft'
              ? <Button variant="primary" data-lesson-publish data-focus="lesson-status" disabled={Boolean(busy)} onClick={() => void setLessonStatus('publish_lesson')}>{spinner('status')}<L id="tc.content.publish" /></Button>
              : <Button variant="secondary" data-lesson-unpublish data-focus="lesson-status" disabled={Boolean(busy)} onClick={() => openPopup({ type: 'unpublish' })}><L id="tc.content.unpublish" /></Button>}
          </div>}
          {failureAt('status')}
        </div>

        <div data-section="cover" className="d-course-rail-card d-stack-sm">
          <h3 className="d-label"><L id="tc.editor.cover" /></h3>
          <Cover courseId={courseId} assetId={lesson.coverAssetId} title={lesson.title} />
          {canEdit && <div className="d-stack-xs">
            <div className="d-actions">
              <FilePick accept={COVER_TYPES.join(',')} busy={working('cover')} uploading={uploading === 'cover'} disabled={Boolean(busy)} focus="cover-pick" data={{ 'data-cover-pick': '' }}
                label={<L id={lesson.coverAssetId ? 'tc.editor.cover_replace' : 'tc.editor.cover_add'} />} onFile={pickCover} />
              {lesson.coverAssetId && <Button variant="tertiary" data-cover-remove disabled={Boolean(busy)} onClick={() => void removeCover()}><L id="tc.editor.cover_remove" /></Button>}
            </div>
            <p className="d-meta"><L id="tc.editor.cover_hint" values={{ mb: megabytes('image/png') }} /></p>
          </div>}
          {failureAt('cover')}
        </div>

        {lesson.contentItems > 0 && <p data-editor-items className="d-content-line"><Icon name="info" /><span><L id="tc.editor.content_items" values={{ items: countWord(t, 'item', lesson.contentItems) }} /></span></p>}
      </aside>
    </div>
    <p role="status" data-editor-live className="sr-only">{live}</p>

    {deleting && <Dialog open onOpenChange={o => { if (!o && !busy) closePopup(); }} onClosed={onPopupClosed} data-part-confirm="" title={t('tc.content.confirm_title', { title: deleting.title })} description={t('tc.editor.confirm_delete_body')}
      footer={<><Button data-confirm-no disabled={Boolean(busy)} onClick={closePopup}><L id="tc.cancel" /></Button><Button variant="destructive" data-confirm-yes disabled={Boolean(busy)} onClick={() => void confirmDelete()}>{spinner(deleting.id)}<L id="tc.content.delete" /></Button></>} />}
    {popup?.type === 'unpublish' && <Dialog open onOpenChange={o => { if (!o && !busy) closePopup(); }} onClosed={onPopupClosed} data-lesson-unpublish-confirm="" title={t('tc.content.unpublish_title', { title: lesson.title })} description={t('tc.content.unpublish_body')}
      footer={<><Button data-unpublish-no disabled={Boolean(busy)} onClick={closePopup}><L id="tc.cancel" /></Button><Button variant="primary" data-unpublish-yes disabled={Boolean(busy)} onClick={() => void confirmUnpublish()}>{spinner('status')}<L id="tc.content.unpublish" /></Button></>} />}
    {unsaved.dialog}
  </div>;
}

/** A plain multi-line text field with its label and hint tied to it, as the course settings form has. */
function TextArea({ id, label, hint, value, onChange, data }: { id: string; label: ReactNode; hint?: ReactNode; value: string; onChange: (value: string) => void; data: Record<string, string> }) {
  return <div className="d-field">
    <label htmlFor={id} className="d-field-label">{label}</label>
    <textarea id={id} dir="auto" rows={4} value={value} maxLength={NOTES_MAX} aria-describedby={hint ? `${id}-hint` : undefined} className="d-field-input d-textarea" onChange={e => onChange(e.target.value)} {...data} />
    {hint && <p id={`${id}-hint`} className="d-field-hint">{hint}</p>}
  </div>;
}

/** A button that opens the file chooser; the input itself is hidden. While uploading it says so and stays busy, never stuck: the work always ends. */
function FilePick({ accept, label, onFile, busy, uploading, disabled, focus, data }: { accept: string; label: ReactNode; onFile: (file: File) => void; busy: boolean; uploading: boolean; disabled: boolean; focus: string; data: Record<string, string> }) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <input ref={input} type="file" accept={accept} hidden tabIndex={-1} aria-hidden="true" onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) onFile(file); }} {...Object.fromEntries(Object.keys(data).map(k => [`${k}-input`, '']))} />
    <Button data-focus={focus} disabled={disabled} aria-busy={busy || undefined} onClick={() => input.current?.click()} {...data}>
      {uploading ? <><Loader2 aria-hidden className="h-4 w-4 animate-spin" /><L id="tc.editor.uploading" /></> : <><Icon name="plus" size={16} />{label}</>}
    </Button>
  </>;
}

function Cover({ courseId, assetId, title }: { courseId: string; assetId: string | null; title: string }) {
  const { t } = useLanguage();
  const media = useMediaUrl(courseId, assetId);
  if (!assetId) return <div className="d-cover-empty"><Icon name="courses" size={24} /><p data-cover-none className="d-meta"><L id="tc.editor.cover_none" /></p></div>;
  // A short-lived signed Storage address: next/image would cache and re-sign nothing useful.
  // eslint-disable-next-line @next/next/no-img-element
  if (media?.url) return <img data-cover-image src={media.url} alt={t('tc.editor.cover_alt', { title })} className="aspect-video w-full rounded-2xl object-cover" />;
  return <p className="d-meta">{media?.failed ? <L id="tc.editor.video_unavailable" /> : <L id="th.state.loading" />}</p>;
}

function UploadedVideo({ courseId, assetId, title }: { courseId: string; assetId: string; title: string }) {
  const { t } = useLanguage();
  const media = useMediaUrl(courseId, assetId);
  return <div className="d-stack-xs">
    <p className="d-meta"><L id="tc.editor.video_uploaded" /></p>
    {media?.url ? <video data-video-player src={media.url} controls preload="metadata" aria-label={t('tc.editor.video_title', { title })} className="aspect-video w-full max-w-xl rounded-md bg-black" />
      : <p className="d-meta">{media?.failed ? <L id="tc.editor.video_unavailable" /> : <L id="tc.editor.video_loading" />}</p>}
  </div>;
}

/** Said where it happened. A stale write offers Reload and leaves what was typed alone. */
function FailureBox({ shown, reload, reading }: { shown: Shown; reload: () => void; reading: boolean }) {
  const { t } = useLanguage();
  const { failure } = shown;
  const words = failure.kind === 'local' ? t(failure.words) : failure.kind === 'refused' ? partRefusalSentences(t, failure.refusal).join(' ') : t(failureWords[failure.kind] ?? 'tc.content.failed');
  return <div role="alert" data-state="error" data-failure={failure.kind} className="d-alert">
    <p className="d-alert-text"><AlertCircle aria-hidden className="d-alert-icon" /><span>{words}</span></p>
    {(failure.kind === 'changed' || failure.kind === 'unknown') && <Button data-editor-reload onClick={reload} disabled={reading}>{reading && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}<L id="tc.reload" /></Button>}
    {failure.kind === 'signin' && <Link href="/sign-in" className={buttonClass('secondary')}><L id="th.state.signin" /></Link>}
  </div>;
}
