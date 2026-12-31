import {
  ArrowRight,
  BookOpen,
  FileUp,
  MessageSquare,
  Layers,
  AlertCircle,
} from 'lucide-react';
import type { WorkspacePayload } from '../shared/sampleWorkspace.ts';

export type NavTab =
  | 'dashboard'
  | 'library'
  | 'tutor'
  | 'tools'
  | 'progress'
  | 'integrations';

interface DashboardViewProps {
  workspace: WorkspacePayload;
  studentName: string;
  onNavigate: (tab: NavTab) => void;
  onOpenSubjectInTutor: (subjectId: number | null) => void;
}

export function DashboardView({
  workspace,
  studentName,
  onNavigate,
  onOpenSubjectInTutor,
}: DashboardViewProps) {
  const needsReviewDocs = workspace.documents.filter((d) => d.classificationNeedsReview);
  const dueFlashcards = workspace.flashcards.filter(
    (f) => new Date(f.nextReviewAt).getTime() <= Date.now() || f.isDifficult,
  );
  const weakConcepts = workspace.concepts.filter(
    (c) => c.masteryStatus === 'emerging' || (c.masteryScore !== null && c.masteryScore < 60),
  );
  const masteredCount = workspace.concepts.filter((c) => c.masteryStatus === 'mastered').length;
  const assessedCount = workspace.concepts.filter((c) => c.evidenceCount >= 2).length;

  return (
    <div className="space-y-8">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-6 border-b border-[#E4E7EC] dark:border-[#222E3F]">
        <div>
          <p className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8] mb-1.5">
            Personal Learning Workspace
          </p>
          <h1 className="font-serif text-3xl font-semibold text-[#0F172A] dark:text-white tracking-tight">
            Welcome back, {studentName}
          </h1>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => onNavigate('library')}
            className="px-4 py-2 text-sm font-medium rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#131B26] text-[#1E293B] dark:text-[#E2E8F0] hover:bg-[#F8FAFC] dark:hover:bg-[#1E293B] transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <FileUp className="w-4 h-4" />
            Upload materials
          </button>
          <button
            type="button"
            onClick={() => onNavigate('tutor')}
            className="px-4 py-2 text-sm font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] dark:bg-[#2563EB] dark:hover:bg-[#1D4ED8] transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <MessageSquare className="w-4 h-4" />
            Open AI Tutor
          </button>
        </div>
      </div>

      {/* Evidence Summary Strip (single flat elevation, tabular numerals) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-5 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F]">
          <p className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8] mb-2">
            Indexed documents
          </p>
          <p className="font-mono text-2xl font-medium tabular-nums text-[#0F172A] dark:text-white">
            {workspace.documents.length}
          </p>
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1">
            {workspace.subjects.length} {workspace.subjects.length === 1 ? 'subject' : 'subjects'}
            {needsReviewDocs.length > 0 ? ` · ${needsReviewDocs.length} to review` : ''}
          </p>
        </div>

        <div className="p-5 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F]">
          <p className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8] mb-2">
            Mastered concepts
          </p>
          <p className="font-mono text-2xl font-medium tabular-nums text-[#0F172A] dark:text-white">
            {assessedCount > 0 ? `${masteredCount}/${assessedCount}` : '—'}
          </p>
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1">
            {assessedCount > 0 ? 'With 2+ graded checks' : 'Insufficient evidence'}
          </p>
        </div>

        <div className="p-5 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F]">
          <p className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8] mb-2">
            Flashcards due
          </p>
          <p className="font-mono text-2xl font-medium tabular-nums text-[#0F172A] dark:text-white">
            {dueFlashcards.length}
          </p>
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1">
            {workspace.flashcards.length} total cards in deck
          </p>
        </div>

        <div className="p-5 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F]">
          <p className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8] mb-2">
            Quizzes &amp; exams
          </p>
          <p className="font-mono text-2xl font-medium tabular-nums text-[#0F172A] dark:text-white">
            {workspace.quizzes.length}
          </p>
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1">
            {workspace.notes.length} structured note {workspace.notes.length === 1 ? 'sheet' : 'sheets'}
          </p>
        </div>
      </div>

      {/* Classification Review Notice (only when real items need review) */}
      {needsReviewDocs.length > 0 && (
        <div className="p-4 rounded-xl bg-[#FFFBEB] dark:bg-[#451A03]/25 border border-[#FDE68A] dark:border-[#78350F] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-[#B45309] dark:text-[#FBBF24] shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-medium text-[#92400E] dark:text-[#FDE68A]">
                {needsReviewDocs.length}{' '}
                {needsReviewDocs.length === 1 ? 'document needs' : 'documents need'} classification review
              </p>
              <p className="text-xs text-[#92400E]/80 dark:text-[#FCD34D]/80 mt-0.5">
                Confirm document type, chapter, and academic year so citations stay accurate.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('library')}
            className="text-xs font-semibold text-[#92400E] dark:text-[#FDE68A] hover:underline whitespace-nowrap shrink-0 self-start sm:self-center"
          >
            Review in library
          </button>
        </div>
      )}

      {/* Main Two-Column Body */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Subjects Grid */}
        <section className="lg:col-span-7 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-serif text-xl font-semibold text-[#0F172A] dark:text-white">
              Your subjects
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('library')}
              className="text-xs font-medium text-[#1E3A8A] dark:text-[#60A5FA] hover:underline whitespace-nowrap"
            >
              Manage library
            </button>
          </div>

          {workspace.subjects.length === 0 ? (
            <div className="p-8 rounded-xl bg-white dark:bg-[#131B26] border border-dashed border-[#CBD5E1] dark:border-[#334155] text-center">
              <BookOpen className="w-8 h-8 text-[#64748B] mx-auto mb-3" />
              <p className="text-sm font-medium text-[#0F172A] dark:text-white mb-1">
                No subjects created yet
              </p>
              <p className="text-sm text-[#64748B] dark:text-[#94A3B8] mb-4">
                Create your first subject and upload lectures, TP sheets, or past exams.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('library')}
                className="px-4 py-2 text-sm font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] transition-colors"
              >
                Go to Library
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {workspace.subjects.map((subject) => {
                const docCount = workspace.documents.filter((d) => d.subjectId === subject.id).length;
                const subjConcepts = workspace.concepts.filter((c) => c.subjectId === subject.id);
                const subjMastered = subjConcepts.filter((c) => c.masteryStatus === 'mastered').length;
                return (
                  <div
                    key={subject.id}
                    className="p-5 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:border-[#CBD5E1] dark:hover:border-[#334155] transition-colors"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-mono text-[#64748B] dark:text-[#94A3B8] mb-1">
                        {subject.code ? `${subject.code} · ` : ''}
                        {docCount} {docCount === 1 ? 'document' : 'documents'} · {subjMastered}/{subjConcepts.length} mastered
                      </p>
                      <h3 className="font-serif text-lg font-semibold text-[#0F172A] dark:text-white truncate">
                        {subject.name}
                      </h3>
                      {subject.description && (
                        <p className="text-sm text-[#475569] dark:text-[#94A3B8] mt-1 line-clamp-1">
                          {subject.description}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenSubjectInTutor(subject.id)}
                      className="px-3.5 py-2 text-xs font-medium rounded-lg border border-[#CBD5E1] dark:border-[#334155] text-[#0F172A] dark:text-[#E2E8F0] hover:bg-[#F1F5F9] dark:hover:bg-[#1E293B] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 self-start sm:self-center"
                    >
                      Start tutoring
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Right Column: Recent Tutor Sessions & Next Recommended Steps */}
        <section className="lg:col-span-5 space-y-6">
          <div className="space-y-3">
            <h2 className="font-serif text-xl font-semibold text-[#0F172A] dark:text-white">
              Recommended next steps
            </h2>
            <div className="rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] divide-y divide-[#E4E7EC] dark:divide-[#222E3F]">
              {weakConcepts.slice(0, 2).map((concept) => (
                <button
                  key={concept.id}
                  type="button"
                  onClick={() => onOpenSubjectInTutor(concept.subjectId)}
                  className="w-full p-4 text-left hover:bg-[#F8FAFC] dark:hover:bg-[#1A2433] transition-colors flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[#B91C1C] dark:text-[#F87171]">
                      Needs review · {concept.masteryScore !== null ? `${concept.masteryScore}%` : 'low accuracy'}
                    </p>
                    <p className="text-sm font-medium text-[#0F172A] dark:text-white truncate mt-0.5">
                      Practice {concept.name}
                    </p>
                  </div>
                  <ArrowRight className="w-4 h-4 text-[#64748B] shrink-0" />
                </button>
              ))}
              {dueFlashcards.length > 0 && (
                <button
                  type="button"
                  onClick={() => onNavigate('tools')}
                  className="w-full p-4 text-left hover:bg-[#F8FAFC] dark:hover:bg-[#1A2433] transition-colors flex items-center justify-between gap-3"
                >
                  <div>
                    <p className="text-xs font-medium text-[#1E3A8A] dark:text-[#60A5FA]">
                      Spaced repetition · {dueFlashcards.length} due
                    </p>
                    <p className="text-sm font-medium text-[#0F172A] dark:text-white mt-0.5">
                      Review scheduled flashcards
                    </p>
                  </div>
                  <Layers className="w-4 h-4 text-[#64748B] shrink-0" />
                </button>
              )}
              {weakConcepts.length === 0 && dueFlashcards.length === 0 && (
                <div className="p-5 text-sm text-[#475569] dark:text-[#94A3B8]">
                  Upload a course or start a guided tutoring session to generate personalized review recommendations.
                </div>
              )}
            </div>
          </div>

          <div className="space-y-3">
            <h2 className="font-serif text-xl font-semibold text-[#0F172A] dark:text-white">
              Recent tutor sessions
            </h2>
            <div className="rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] divide-y divide-[#E4E7EC] dark:divide-[#222E3F]">
              {workspace.sessions.length === 0 ? (
                <div className="p-5 text-sm text-[#64748B] dark:text-[#94A3B8]">
                  No sessions yet. Open AI Tutor to begin a progressive lesson.
                </div>
              ) : (
                workspace.sessions.slice(0, 4).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => onNavigate('tutor')}
                    className="w-full p-4 text-left hover:bg-[#F8FAFC] dark:hover:bg-[#1A2433] transition-colors"
                  >
                    <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mb-0.5">
                      {s.mode === 'rag_chat' ? 'Course Q&A' : 'Guided Tutor'} · Stage: {s.learningStage} · {s.difficulty.replace('_', ' ')}
                    </p>
                    <p className="text-sm font-medium text-[#0F172A] dark:text-white truncate">
                      {s.title}
                    </p>
                  </button>
                ))
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
