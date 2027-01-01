import { useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  FileText,
  FileUp,
  FolderInput,
  Loader2,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import type { DocumentReviewState, DocumentSection } from '../db/schema.ts';
import type { DocumentRecord, SubjectRecord } from '../shared/sampleWorkspace.ts';
import { authFetch } from '../lib/firebase.ts';
import {
  isClientClassificationOutdated,
  shouldShowDocumentWarning,
} from '../utils/documentReview.ts';
import { PdfViewerModal } from './PdfViewerModal.tsx';

interface MyCoursesViewProps {
  isDemoPreview: boolean;
  isRefreshing?: boolean;
  subjects: SubjectRecord[];
  documents: DocumentRecord[];
  selectedSubjectId: number | null;
  selectedUnassigned: boolean;
  selectedSection: DocumentSection;
  onSelectModule: (
    subjectId: number | null,
    unassigned: boolean,
    section: DocumentSection,
  ) => void;
  onRefresh: () => Promise<void>;
  onOpenModuleInTutor: (subjectId: number) => void;
  onDemoAddSubject: (subject: SubjectRecord) => void;
  onDemoUpdateDoc: (doc: DocumentRecord) => void;
  onDemoDeleteDoc: (id: number) => void;
}

const ACCENT_OPTIONS = ['#1E3A8A', '#0F766E', '#4338CA', '#B45309', '#334155', '#0E7490'];

export function MyCoursesView({
  isDemoPreview,
  isRefreshing = false,
  subjects,
  documents,
  selectedSubjectId,
  selectedUnassigned,
  selectedSection,
  onSelectModule,
  onRefresh,
  onOpenModuleInTutor,
  onDemoAddSubject,
  onDemoUpdateDoc,
  onDemoDeleteDoc,
}: MyCoursesViewProps) {
  const [viewerDocId, setViewerDocId] = useState<number | null>(null);

  const [showNewModule, setShowNewModule] = useState(false);
  const [modName, setModName] = useState('');
  const [modCode, setModCode] = useState('');
  const [modDesc, setModDesc] = useState('');
  const [editingModuleId, setEditingModuleId] = useState<number | null>(null);
  const [editModName, setEditModName] = useState('');

  const [uploading, setUploading] = useState(false);
  const [recheckingOutdated, setRecheckingOutdated] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const activeSubjectId = selectedUnassigned
    ? null
    : selectedSubjectId !== null && subjects.some((s) => s.id === selectedSubjectId)
      ? selectedSubjectId
      : subjects[0]?.id ?? null;
  const activeSection = selectedSection;

  const activeSubject = subjects.find((s) => s.id === activeSubjectId) ?? null;
  const viewerDoc = documents.find((d) => d.id === viewerDocId) ?? null;

  const moduleDocs = activeSubject
    ? documents.filter((d) => d.subjectId === activeSubject.id)
    : documents.filter((d) => d.subjectId === null);

  const outdatedInModuleCount = !isDemoPreview
    ? moduleDocs.filter((d) => d.status === 'ready' && isClientClassificationOutdated(d.aiClassification)).length
    : 0;

  const lessonsCount = moduleDocs.filter((d) => (d.section || 'lessons') === 'lessons').length;
  const exercisesCount = moduleDocs.filter((d) => d.section === 'exercises').length;
  const visibleDocs = moduleDocs.filter((d) => (d.section || 'lessons') === activeSection);

  const handleCreateModule = async (e: FormEvent) => {
    e.preventDefault();
    if (!modName.trim()) return;
    setErrorMsg(null);
    setStatusMsg(null);
    const color = ACCENT_OPTIONS[subjects.length % ACCENT_OPTIONS.length];

    if (isDemoPreview) {
      const created: SubjectRecord = {
        id: Date.now(),
        name: modName.trim(),
        code: modCode.trim(),
        description: modDesc.trim(),
        accentColor: color,
        createdAt: new Date().toISOString(),
      };
      onDemoAddSubject(created);
      onSelectModule(created.id, false, 'lessons');
      setModName('');
      setModCode('');
      setModDesc('');
      setShowNewModule(false);
      return;
    }

    try {
      const res = await authFetch('/api/subjects', {
        method: 'POST',
        body: JSON.stringify({
          name: modName.trim(),
          code: modCode.trim(),
          description: modDesc.trim(),
          accentColor: color,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not create module.');
      setModName('');
      setModCode('');
      setModDesc('');
      setShowNewModule(false);
      onSelectModule(data.subject.id, false, 'lessons');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not create module.');
    }
  };

  const handleRenameModule = async (id: number) => {
    const clean = editModName.trim();
    if (!clean) return;
    if (isDemoPreview) {
      setEditingModuleId(null);
      return;
    }
    try {
      const res = await authFetch(`/api/subjects/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: clean }),
      });
      if (!res.ok) throw new Error('Could not rename module.');
      setEditingModuleId(null);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Rename failed.');
    }
  };

  const handleDeleteModule = async (id: number) => {
    if (isDemoPreview) {
      setErrorMsg('Sign in with Google to delete modules from your private workspace.');
      return;
    }
    try {
      await authFetch(`/api/subjects/${id}`, { method: 'DELETE' });
      if (activeSubjectId === id) {
        const nextSubj = subjects.find((s) => s.id !== id);
        onSelectModule(nextSubj?.id ?? null, !nextSubj, 'lessons');
      }
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  const handleUpload = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setErrorMsg(null);
    setStatusMsg(null);

    if (isDemoPreview) {
      setErrorMsg('Sign in with Google to upload your own PDFs, slides, and exercises.');
      return;
    }

    setUploading(true);
    try {
      const formData = new FormData();
      Array.from(fileList).forEach((f) => formData.append('files', f));
      if (activeSubject) formData.append('subjectId', String(activeSubject.id));
      formData.append('section', activeSection);

      const res = await authFetch('/api/documents/upload', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed.');

      const results: Array<{ filename: string; error?: string }> = data.results || [];
      const errors = results.filter((r) => r.error);
      const okCount = results.length - errors.length;
      if (okCount > 0) {
        setStatusMsg(
          `Uploaded ${okCount} file${okCount === 1 ? '' : 's'} to ${activeSection === 'lessons' ? 'Lessons' : 'Exercises'}.`,
        );
      }
      if (errors.length > 0) {
        setErrorMsg(errors.map((e) => `${e.filename}: ${e.error}`).join(' · '));
      }
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleUpdateDoc = async (
    docId: number,
    patch: {
      displayTitle?: string;
      subjectId?: number | null;
      section?: DocumentSection;
      classificationNeedsReview?: boolean;
      reviewState?: DocumentReviewState;
    },
  ) => {
    const existing = documents.find((d) => d.id === docId);
    if (!existing) return;

    if (isDemoPreview) {
      onDemoUpdateDoc({
        ...existing,
        ...patch,
        reviewState: patch.reviewState ?? existing.reviewState ?? 'accepted',
        classificationNeedsReview: patch.classificationNeedsReview ?? false,
      });
      return;
    }

    const res = await authFetch(`/api/documents/${docId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorMsg(data.error || 'Could not update document.');
      return;
    }
    await onRefresh();
  };

  const handleReclassify = async (docId: number) => {
    if (isDemoPreview) return;
    const res = await authFetch(`/api/documents/${docId}/reclassify`, { method: 'POST' });
    if (!res.ok) {
      const data = await res.json();
      setErrorMsg(data.error || 'Could not re-check document.');
      return;
    }
    await onRefresh();
  };

  const handleRecheckOutdated = async () => {
    if (isDemoPreview || recheckingOutdated) return;
    setRecheckingOutdated(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await authFetch('/api/documents/reclassify-outdated', {
        method: 'POST',
        body: JSON.stringify({
          subjectId: activeSubject ? activeSubject.id : null,
          limit: 10,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not re-check documents.');
      setStatusMsg(
        `Re-checked ${data.reclassifiedCount} document${data.reclassifiedCount === 1 ? '' : 's'} with the updated classifier.`,
      );
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not re-check documents.');
    } finally {
      setRecheckingOutdated(false);
    }
  };

  const handleDeleteDoc = async (docId: number) => {
    if (isDemoPreview) {
      onDemoDeleteDoc(docId);
      return;
    }
    await authFetch(`/api/documents/${docId}`, { method: 'DELETE' });
    await onRefresh();
  };

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-[#E4E7EC] dark:border-[#222E3F]">
        <div>
          <h1 className="font-serif text-3xl font-semibold text-[#0F172A] dark:text-white tracking-tight">
            My Courses
          </h1>
          <p className="text-sm text-[#475569] dark:text-[#94A3B8] mt-1">
            Each module is organized into Lessons and Exercises. Open any file to read it right inside Duckely.
            {isRefreshing && (
              <span className="ml-2 inline-flex items-center gap-1 text-xs text-[#64748B]">
                <Loader2 className="w-3 h-3 animate-spin" /> Syncing…
              </span>
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowNewModule((p) => !p)}
          className="px-4 py-2 text-sm font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] inline-flex items-center gap-2 whitespace-nowrap shrink-0 self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" />
          Add module
        </button>
      </div>

      {/* Add Module Inline Form */}
      {showNewModule && (
        <form
          onSubmit={handleCreateModule}
          className="p-5 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] grid grid-cols-1 sm:grid-cols-12 gap-3 items-end"
        >
          <div className="sm:col-span-5">
            <label htmlFor="new-mod-name" className="block text-xs font-medium text-[#475569] dark:text-[#CBD5E1] mb-1">
              Module name
            </label>
            <input
              id="new-mod-name"
              required
              value={modName}
              onChange={(e) => setModName(e.target.value)}
              placeholder="e.g., Microeconomics"
              className="w-full px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
            />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="new-mod-code" className="block text-xs font-medium text-[#475569] dark:text-[#CBD5E1] mb-1">
              Code
            </label>
            <input
              id="new-mod-code"
              value={modCode}
              onChange={(e) => setModCode(e.target.value)}
              placeholder="ECON-101"
              className="w-full px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
            />
          </div>
          <div className="sm:col-span-3">
            <label htmlFor="new-mod-desc" className="block text-xs font-medium text-[#475569] dark:text-[#CBD5E1] mb-1">
              Short note (optional)
            </label>
            <input
              id="new-mod-desc"
              value={modDesc}
              onChange={(e) => setModDesc(e.target.value)}
              placeholder="Supply, demand, elasticity"
              className="w-full px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
            />
          </div>
          <div className="sm:col-span-2">
            <button
              type="submit"
              className="w-full px-4 py-2 text-sm font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E]"
            >
              Create
            </button>
          </div>
        </form>
      )}

      {/* Main Layout: Module Selector + Active Module (Lessons / Exercises) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Modules List */}
        <aside className="lg:col-span-4 space-y-2.5">
          <p className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8] px-1">
            Your modules ({subjects.length})
          </p>

          {subjects.length === 0 ? (
            <div className="p-6 rounded-xl bg-white dark:bg-[#131B26] border border-dashed border-[#CBD5E1] dark:border-[#334155] text-sm text-[#64748B]">
              No modules yet. Click Add module to create your first course.
            </div>
          ) : (
            <div className="space-y-2">
              {subjects.map((subj) => {
                const count = documents.filter((d) => d.subjectId === subj.id).length;
                const active = activeSubjectId === subj.id;
                const warnCount = documents.filter(
                  (d) => d.subjectId === subj.id && shouldShowDocumentWarning(d),
                ).length;

                return (
                  <div
                    key={subj.id}
                    className={`rounded-xl border transition-colors ${
                      active
                        ? 'bg-[#EFF6FF]/70 dark:bg-[#1E3A8A]/20 border-[#1E3A8A] dark:border-[#60A5FA]'
                        : 'bg-white dark:bg-[#131B26] border-[#E4E7EC] dark:border-[#222E3F] hover:border-[#CBD5E1]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (activeSubjectId !== subj.id || selectedUnassigned) {
                          onSelectModule(subj.id, false, 'lessons');
                        }
                      }}
                      className="w-full p-4 text-left"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-serif text-base font-semibold text-[#0F172A] dark:text-white truncate">
                            {subj.name}
                          </p>
                          <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                            {subj.code ? `${subj.code} · ` : ''}
                            {count} {count === 1 ? 'file' : 'files'}
                            {subj.moodleImported ? ' · Moodle' : ''}
                          </p>
                        </div>
                        {warnCount > 0 && (
                          <span className="text-xs font-medium text-[#B45309] dark:text-[#FBBF24] shrink-0">
                            {warnCount} to check
                          </span>
                        )}
                      </div>
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {documents.some((d) => d.subjectId === null) && (
            <button
              type="button"
              onClick={() => onSelectModule(null, true, activeSection)}
              className={`w-full p-3.5 rounded-xl border text-left text-xs font-medium ${
                selectedUnassigned || activeSubjectId === null
                  ? 'border-[#1E3A8A] bg-[#EFF6FF]/70 text-[#1E3A8A]'
                  : 'border-[#E4E7EC] dark:border-[#222E3F] bg-white dark:bg-[#131B26] text-[#64748B]'
              }`}
            >
              Unassigned files ({documents.filter((d) => d.subjectId === null).length})
            </button>
          )}
        </aside>

        {/* Active Module Content — EXACTLY TWO PRIMARY SECTIONS: Lessons & Exercises */}
        <section className="lg:col-span-8 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] overflow-hidden flex flex-col">
          {/* Module Header */}
          <div className="p-5 border-b border-[#E4E7EC] dark:border-[#222E3F] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              {activeSubject && editingModuleId === activeSubject.id ? (
                <div className="flex items-center gap-2">
                  <input
                    value={editModName}
                    onChange={(e) => setEditModName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleRenameModule(activeSubject.id);
                    }}
                    className="px-2.5 py-1 text-sm rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118]"
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={() => void handleRenameModule(activeSubject.id)}
                    className="px-3 py-1 text-xs font-medium rounded bg-[#1E3A8A] text-white"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingModuleId(null)}
                    className="text-xs text-[#64748B]"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <h2 className="font-serif text-2xl font-semibold text-[#0F172A] dark:text-white truncate">
                    {activeSubject ? activeSubject.name : 'Unassigned files'}
                  </h2>
                  {activeSubject && !isDemoPreview && (
                    <button
                      type="button"
                      aria-label="Rename module"
                      onClick={() => {
                        setEditingModuleId(activeSubject.id);
                        setEditModName(activeSubject.name);
                      }}
                      className="p-1 text-[#64748B] hover:text-[#0F172A] dark:hover:text-white"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )}
              {activeSubject?.description && (
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1">
                  {activeSubject.description}
                </p>
              )}
            </div>

            {activeSubject && (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onOpenModuleInTutor(activeSubject.id)}
                  className="px-3.5 py-2 text-xs font-medium rounded-lg border border-[#CBD5E1] dark:border-[#334155] text-[#0F172A] dark:text-white hover:bg-[#F8FAFC] dark:hover:bg-[#1E293B] inline-flex items-center gap-1.5"
                >
                  Study with Tutor
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
                {!isDemoPreview && (
                  <button
                    type="button"
                    aria-label="Delete module"
                    onClick={() => void handleDeleteModule(activeSubject.id)}
                    className="p-2 rounded-lg text-[#94A3B8] hover:text-[#B91C1C]"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Exactly two primary content tabs: Lessons & Exercises */}
          <div className="px-4 sm:px-5 pt-4 border-b border-[#E4E7EC] dark:border-[#222E3F] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-5 sm:gap-6" role="tablist" aria-label="Module content sections">
              <button
                type="button"
                role="tab"
                aria-selected={activeSection === 'lessons'}
                onClick={() => onSelectModule(activeSubjectId, selectedUnassigned, 'lessons')}
                className={`pb-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
                  activeSection === 'lessons'
                    ? 'border-[#1E3A8A] text-[#1E3A8A] dark:border-[#60A5FA] dark:text-[#60A5FA]'
                    : 'border-transparent text-[#64748B] hover:text-[#0F172A] dark:hover:text-white'
                }`}
              >
                Lessons ({lessonsCount})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeSection === 'exercises'}
                onClick={() => onSelectModule(activeSubjectId, selectedUnassigned, 'exercises')}
                className={`pb-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
                  activeSection === 'exercises'
                    ? 'border-[#1E3A8A] text-[#1E3A8A] dark:border-[#60A5FA] dark:text-[#60A5FA]'
                    : 'border-transparent text-[#64748B] hover:text-[#0F172A] dark:hover:text-white'
                }`}
              >
                Exercises ({exercisesCount})
              </button>
            </div>

            <label className="mb-2.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0">
              {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileUp className="w-3.5 h-3.5" />}
              {uploading ? (
                'Checking…'
              ) : (
                <>
                  Upload<span className="hidden sm:inline"> to {activeSection === 'lessons' ? 'Lessons' : 'Exercises'}</span>
                </>
              )}
              <input
                type="file"
                multiple
                accept=".pdf,.docx,.pptx,.txt,.md,image/*"
                className="hidden"
                onChange={(e) => {
                  void handleUpload(e.target.files);
                  e.currentTarget.value = '';
                }}
              />
            </label>
          </div>

          {/* Feedback messages */}
          {outdatedInModuleCount > 0 && (
            <div className="mx-5 mt-4 p-3 rounded-lg bg-[#F8FAFC] dark:bg-[#0C1118] border border-[#E4E7EC] dark:border-[#222E3F] flex flex-wrap items-center justify-between gap-2 text-xs text-[#475569] dark:text-[#CBD5E1]">
              <span>
                {outdatedInModuleCount} {outdatedInModuleCount === 1 ? 'file uses' : 'files use'} an older placement check. You can re-check them without changing choices you already made.
              </span>
              <button
                type="button"
                disabled={recheckingOutdated}
                onClick={() => void handleRecheckOutdated()}
                className="px-2.5 py-1 rounded-md border border-[#CBD5E1] dark:border-[#334155] font-medium hover:bg-white dark:hover:bg-[#131B26] disabled:opacity-50 whitespace-nowrap"
              >
                {recheckingOutdated ? 'Re-checking…' : 'Re-check files'}
              </button>
            </div>
          )}
          {statusMsg && (
            <div className="mx-5 mt-4 p-3 rounded-lg bg-[#ECFDF5] dark:bg-[#064E3B]/30 border border-[#A7F3D0] dark:border-[#047857] text-xs text-[#065F46] dark:text-[#6EE7B7]">
              {statusMsg}
            </div>
          )}
          {errorMsg && (
            <div role="alert" className="mx-5 mt-4 p-3 rounded-lg bg-[#FEF2F2] dark:bg-[#450A0A]/40 border border-[#FCA5A5] dark:border-[#7F1D1D] text-xs text-[#991B1B] dark:text-[#FCA5A5]">
              {errorMsg}
            </div>
          )}

          {/* Documents List */}
          <div className="divide-y divide-[#E4E7EC] dark:divide-[#222E3F] flex-1">
            {visibleDocs.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                {activeSection === 'lessons' ? (
                  <BookOpen className="w-8 h-8 text-[#94A3B8] mx-auto" />
                ) : (
                  <FileText className="w-8 h-8 text-[#94A3B8] mx-auto" />
                )}
                <p className="text-sm font-medium text-[#0F172A] dark:text-white">
                  No {activeSection} yet
                </p>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                  Upload PDF, DOCX, PPTX, TXT, Markdown, or image files into {activeSection === 'lessons' ? 'Lessons' : 'Exercises'}.
                </p>
              </div>
            ) : (
              visibleDocs.map((doc) => {
                const ai = doc.aiClassification;
                const needsWarning = shouldShowDocumentWarning(doc);
                const targetSwitch: DocumentSection =
                  activeSection === 'lessons' ? 'exercises' : 'lessons';

                return (
                  <div key={doc.id} className="p-5 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => setViewerDocId(doc.id)}
                        className="text-left min-w-0 flex-1 group"
                      >
                        <p className="text-sm font-semibold text-[#0F172A] dark:text-white group-hover:text-[#1E3A8A] dark:group-hover:text-[#60A5FA] truncate">
                          {doc.displayTitle || doc.originalFilename}
                        </p>
                        <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5 truncate">
                          {doc.originalFilename} · {doc.pageCount} {doc.pageCount === 1 ? 'page' : 'pages'} · {Math.max(1, Math.round(doc.fileSizeBytes / 1024))} KB
                        </p>
                      </button>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setViewerDocId(doc.id)}
                          className="px-3 py-1.5 text-xs font-medium rounded-lg border border-[#CBD5E1] dark:border-[#334155] text-[#0F172A] dark:text-white hover:bg-[#F8FAFC] dark:hover:bg-[#1E293B]"
                        >
                          Open
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleUpdateDoc(doc.id, { section: targetSwitch })}
                          className="px-2.5 py-1.5 text-xs font-medium rounded-lg text-[#475569] dark:text-[#CBD5E1] hover:bg-[#F1F5F9] dark:hover:bg-[#1E293B] inline-flex items-center gap-1"
                        >
                          {targetSwitch === 'exercises' ? (
                            <>
                              To Exercises <ArrowRight className="w-3 h-3" />
                            </>
                          ) : (
                            <>
                              <ArrowLeft className="w-3 h-3" /> To Lessons
                            </>
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Honest Jev / local classification warning with direct student actions */}
                    {needsWarning && ai && (
                      <div className="p-3.5 rounded-lg bg-[#FFFBEB] dark:bg-[#451A03]/25 border border-[#FDE68A] dark:border-[#78350F] text-xs text-[#92400E] dark:text-[#FDE68A] space-y-2.5">
                        <div className="flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#B45309] dark:text-[#FBBF24]" />
                          <div>
                            <p className="font-semibold">
                              {ai.outcome === 'possible_mismatch'
                                ? 'Possible module mismatch'
                                : ai.outcome === 'insufficient_content'
                                  ? 'Limited readable content'
                                  : 'Please verify placement'}
                              {ai.source === 'local_heuristic' ? ' · local check' : ' · Jev 1.16'}
                            </p>
                            <p className="mt-0.5 opacity-90">{ai.explanation}</p>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 pl-6">
                          <button
                            type="button"
                            onClick={() =>
                              void handleUpdateDoc(doc.id, {
                                reviewState: 'accepted',
                                classificationNeedsReview: false,
                              })
                            }
                            className="px-2.5 py-1 rounded border border-[#D97706]/50 font-medium hover:bg-[#FEF3C7] dark:hover:bg-[#78350F]/40"
                          >
                            Keep
                          </button>
                          {ai.suggestedSection && ai.suggestedSection !== activeSection && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleUpdateDoc(doc.id, {
                                  section: ai.suggestedSection!,
                                  reviewState: 'moved',
                                  classificationNeedsReview: false,
                                })
                              }
                              className="px-2.5 py-1 rounded border border-[#D97706]/50 font-medium hover:bg-[#FEF3C7] dark:hover:bg-[#78350F]/40"
                            >
                              Move to {ai.suggestedSection === 'lessons' ? 'Lessons' : 'Exercises'}
                            </button>
                          )}
                          <label className="inline-flex items-center gap-1">
                            <FolderInput className="w-3 h-3" />
                            <select
                              aria-label="Move to another module"
                              value={doc.subjectId ?? ''}
                              onChange={(e) => {
                                const nextId = e.target.value ? Number(e.target.value) : null;
                                void handleUpdateDoc(doc.id, {
                                  subjectId: nextId,
                                  reviewState: 'moved',
                                  classificationNeedsReview: false,
                                });
                              }}
                              className="px-1.5 py-0.5 rounded border border-[#D97706]/50 bg-transparent text-xs"
                            >
                              <option value="">Move module…</option>
                              {subjects.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name}
                                </option>
                              ))}
                            </select>
                          </label>
                          <button
                            type="button"
                            onClick={() => setViewerDocId(doc.id)}
                            className="px-2.5 py-1 rounded border border-[#D97706]/50 font-medium"
                          >
                            Inspect
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteDoc(doc.id)}
                            className="px-2.5 py-1 rounded text-[#B91C1C] dark:text-[#FCA5A5] font-medium hover:underline"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>

      {/* Integrated PDF Viewer Modal */}
      {viewerDoc && (
        <PdfViewerModal
          doc={viewerDoc}
          isDemoPreview={isDemoPreview}
          subjects={subjects}
          onClose={() => setViewerDocId(null)}
          onUpdate={handleUpdateDoc}
          onDelete={handleDeleteDoc}
          onReclassify={handleReclassify}
        />
      )}
    </div>
  );
}
