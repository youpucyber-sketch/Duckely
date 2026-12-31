import { ArrowRight, BookOpen, MessageSquare, Layers, AlertCircle } from 'lucide-react';
import type { NavTab, WorkspacePayload } from '../shared/sampleWorkspace.ts';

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
  const lastSession = workspace.sessions[0] ?? null;
  const dueFlashcards = workspace.flashcards.filter(
    (f) => new Date(f.nextReviewAt).getTime() <= Date.now() || f.isDifficult,
  );
  const weakConcepts = workspace.concepts.filter(
    (c) => c.masteryStatus === 'emerging' || (c.masteryScore !== null && c.masteryScore < 60),
  );
  const docsToReview = workspace.documents.filter(
    (d) =>
      d.classificationNeedsReview ||
      Boolean(d.aiClassification && d.aiClassification.outcome !== 'relevant'),
  );

  // Pull real next actions recorded in Layer 3 persistent student learning profiles
  const profileNextActions = (workspace.learningProfiles || []).filter(
    (p) => p.nextAction && p.nextAction.trim().length > 0,
  );

  return (
    <div className="space-y-8 max-w-5xl">
      {/* Focused single-purpose header */}
      <div className="pb-6 border-b border-[#E4E7EC] dark:border-[#222E3F]">
        <p className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8] mb-1.5">
          {workspace.userProfile?.universityName
            ? workspace.userProfile.universityName
            : 'Duckely'}
        </p>
        <h1 className="font-serif text-3xl sm:text-4xl font-semibold text-[#0F172A] dark:text-white tracking-tight">
          {studentName && studentName !== 'Student'
            ? `What should I study next, ${studentName}?`
            : 'What should I study next?'}
        </h1>
      </div>

      {/* Primary Action: Resume last study session or start */}
      <section className="p-6 sm:p-7 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] flex flex-col sm:flex-row sm:items-center justify-between gap-5">
        <div className="space-y-1.5 min-w-0">
          <p className="text-xs font-medium text-[#1E3A8A] dark:text-[#60A5FA]">
            {lastSession ? 'Continue where you left off' : 'Start learning'}
          </p>
          <h2 className="font-serif text-xl sm:text-2xl font-semibold text-[#0F172A] dark:text-white leading-snug">
            {lastSession
              ? lastSession.title
              : workspace.subjects.length > 0
                ? `Start studying ${workspace.subjects[0].name}`
                : 'Add your first university module'}
          </h2>
          <p className="text-sm text-[#475569] dark:text-[#94A3B8]">
            {lastSession
              ? `${lastSession.mode === 'rag_chat' ? 'Course Q&A' : 'AI Tutor'} · ${lastSession.difficulty.replace('_', ' ')}`
              : workspace.subjects.length > 0
                ? 'Upload lessons or exercises, or ask the AI Tutor to walk you through a topic.'
                : 'Organize your lessons and exercises in My Courses to get started.'}
          </p>
        </div>

        <button
          type="button"
          onClick={() =>
            lastSession
              ? onOpenSubjectInTutor(lastSession.subjectId)
              : workspace.subjects.length > 0
                ? onOpenSubjectInTutor(workspace.subjects[0].id)
                : onNavigate('courses')
          }
          className="px-5 py-2.5 text-sm font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] inline-flex items-center gap-2 whitespace-nowrap shrink-0 self-start sm:self-center"
        >
          <MessageSquare className="w-4 h-4" />
          {lastSession ? 'Resume session' : workspace.subjects.length > 0 ? 'Open AI Tutor' : 'Go to My Courses'}
        </button>
      </section>

      {/* Two-Column Next Actions & Quick Access */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Focus Items */}
        <section className="lg:col-span-7 space-y-4">
          <h2 className="font-serif text-xl font-semibold text-[#0F172A] dark:text-white">
            Suggested next steps
          </h2>

          <div className="rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] divide-y divide-[#E4E7EC] dark:divide-[#222E3F]">
            {weakConcepts.slice(0, 3).map((concept) => (
              <button
                key={`weak-${concept.id}`}
                type="button"
                onClick={() => onOpenSubjectInTutor(concept.subjectId)}
                className="w-full p-4 text-left hover:bg-[#F8FAFC] dark:hover:bg-[#1A2433] transition-colors flex items-center justify-between gap-4"
              >
                <div className="min-w-0">
                  <p className="text-xs font-medium text-[#B91C1C] dark:text-[#F87171]">
                    Needs review{concept.masteryScore !== null ? ` · ${concept.masteryScore}%` : ''}
                  </p>
                  <p className="text-sm font-medium text-[#0F172A] dark:text-white truncate mt-0.5">
                    Review {concept.name}
                  </p>
                </div>
                <ArrowRight className="w-4 h-4 text-[#64748B] shrink-0" />
              </button>
            ))}

            {profileNextActions.slice(0, 2).map((prof) => {
              const subj = workspace.subjects.find((s) => s.id === prof.subjectId);
              return (
                <button
                  key={`prof-${prof.id}`}
                  type="button"
                  onClick={() => onOpenSubjectInTutor(prof.subjectId)}
                  className="w-full p-4 text-left hover:bg-[#F8FAFC] dark:hover:bg-[#1A2433] transition-colors flex items-center justify-between gap-4"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
                      From AI Tutor · {subj?.name || 'Module'}
                    </p>
                    <p className="text-sm font-medium text-[#0F172A] dark:text-white mt-0.5">
                      {prof.nextAction}
                    </p>
                  </div>
                  <ArrowRight className="w-4 h-4 text-[#64748B] shrink-0" />
                </button>
              );
            })}

            {dueFlashcards.length > 0 && (
              <button
                type="button"
                onClick={() => onNavigate('practice')}
                className="w-full p-4 text-left hover:bg-[#F8FAFC] dark:hover:bg-[#1A2433] transition-colors flex items-center justify-between gap-4"
              >
                <div>
                  <p className="text-xs font-medium text-[#1E3A8A] dark:text-[#60A5FA]">
                    Upcoming revision · {dueFlashcards.length} {dueFlashcards.length === 1 ? 'card' : 'cards'} due
                  </p>
                  <p className="text-sm font-medium text-[#0F172A] dark:text-white mt-0.5">
                    Practice scheduled flashcards
                  </p>
                </div>
                <Layers className="w-4 h-4 text-[#64748B] shrink-0" />
              </button>
            )}

            {docsToReview.length > 0 && (
              <button
                type="button"
                onClick={() => onNavigate('courses')}
                className="w-full p-4 text-left hover:bg-[#F8FAFC] dark:hover:bg-[#1A2433] transition-colors flex items-center justify-between gap-4"
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 text-[#B45309] dark:text-[#FBBF24] shrink-0 mt-0.5" />
                  <div>
                    <p className="text-xs font-medium text-[#92400E] dark:text-[#FDE68A]">
                      {docsToReview.length} {docsToReview.length === 1 ? 'file needs' : 'files need'} verification
                    </p>
                    <p className="text-sm font-medium text-[#0F172A] dark:text-white mt-0.5">
                      Confirm module and section in My Courses
                    </p>
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-[#64748B] shrink-0" />
              </button>
            )}

            {weakConcepts.length === 0 &&
              profileNextActions.length === 0 &&
              dueFlashcards.length === 0 &&
              docsToReview.length === 0 && (
                <div className="p-6 text-sm text-[#475569] dark:text-[#94A3B8]">
                  You are all caught up. Open a module in My Courses or start a tutoring session to build your study plan.
                </div>
              )}
          </div>
        </section>

        {/* Quick Access to Modules */}
        <section className="lg:col-span-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-serif text-xl font-semibold text-[#0F172A] dark:text-white">
              My modules
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('courses')}
              className="text-xs font-medium text-[#1E3A8A] dark:text-[#60A5FA] hover:underline"
            >
              View all
            </button>
          </div>

          {workspace.subjects.length === 0 ? (
            <div className="p-6 rounded-xl bg-white dark:bg-[#131B26] border border-dashed border-[#CBD5E1] dark:border-[#334155] text-center space-y-3">
              <BookOpen className="w-7 h-7 text-[#64748B] mx-auto" />
              <p className="text-sm text-[#64748B]">No modules added yet.</p>
              <button
                type="button"
                onClick={() => onNavigate('courses')}
                className="px-4 py-2 text-xs font-medium rounded-lg bg-[#1E3A8A] text-white"
              >
                Add modules
              </button>
            </div>
          ) : (
            <div className="rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] divide-y divide-[#E4E7EC] dark:divide-[#222E3F]">
              {workspace.subjects.slice(0, 5).map((subj) => {
                const docCount = workspace.documents.filter((d) => d.subjectId === subj.id).length;
                return (
                  <button
                    key={subj.id}
                    type="button"
                    onClick={() => onOpenSubjectInTutor(subj.id)}
                    className="w-full p-4 text-left hover:bg-[#F8FAFC] dark:hover:bg-[#1A2433] transition-colors flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[#0F172A] dark:text-white truncate">
                        {subj.name}
                      </p>
                      <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                        {subj.code ? `${subj.code} · ` : ''}
                        {docCount} {docCount === 1 ? 'file' : 'files'}
                      </p>
                    </div>
                    <ArrowRight className="w-4 h-4 text-[#64748B] shrink-0" />
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
