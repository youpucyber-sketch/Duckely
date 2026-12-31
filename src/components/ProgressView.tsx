import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowRight } from 'lucide-react';
import type { WorkspacePayload } from '../shared/sampleWorkspace.ts';

interface ProgressViewProps {
  workspace: WorkspacePayload;
  onPracticeSubject: (subjectId: number) => void;
}

const MASTERY_LABELS: Record<string, string> = {
  not_assessed: 'Not assessed',
  insufficient_evidence: 'Insufficient evidence',
  emerging: 'Needs review',
  developing: 'Developing',
  mastered: 'Mastered',
};

export function ProgressView({ workspace, onPracticeSubject }: ProgressViewProps) {
  const quizData = workspace.quizzes
    .filter((q) => q.score !== null && q.totalQuestions > 0)
    .map((q) => ({
      name: q.title.length > 22 ? `${q.title.slice(0, 22)}…` : q.title,
      accuracy: Math.round(((q.score ?? 0) / q.totalQuestions) * 100),
    }));

  const reviewedCards = workspace.flashcards.reduce((sum, c) => sum + c.reviewCount, 0);
  const weakConcepts = workspace.concepts.filter(
    (c) => c.masteryStatus === 'emerging' || (c.masteryScore !== null && c.masteryScore < 60),
  );
  const learningProfiles = workspace.learningProfiles || [];

  return (
    <div className="space-y-8">
      <div className="pb-5 border-b border-[#E4E7EC] dark:border-[#222E3F]">
        <h1 className="font-serif text-3xl font-semibold text-[#0F172A] dark:text-white tracking-tight">
          My Progress
        </h1>
        <p className="text-sm text-[#475569] dark:text-[#94A3B8] mt-1">
          Based on your demonstrated answers, quizzes, and reviews — never merely on topics explained by the AI.
        </p>
      </div>

      {/* Overview Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-5 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F]">
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">Modules</p>
          <p className="font-mono text-2xl font-medium tabular-nums text-[#0F172A] dark:text-white mt-1.5">
            {workspace.subjects.length}
          </p>
        </div>
        <div className="p-5 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F]">
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">Topics tracked</p>
          <p className="font-mono text-2xl font-medium tabular-nums text-[#0F172A] dark:text-white mt-1.5">
            {workspace.concepts.length}
          </p>
        </div>
        <div className="p-5 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F]">
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">Flashcard reviews</p>
          <p className="font-mono text-2xl font-medium tabular-nums text-[#0F172A] dark:text-white mt-1.5">
            {reviewedCards}
          </p>
        </div>
        <div className="p-5 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F]">
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">Needs review</p>
          <p className="font-mono text-2xl font-medium tabular-nums text-[#0F172A] dark:text-white mt-1.5">
            {weakConcepts.length}
          </p>
        </div>
      </div>

      {/* Connected AI Tutor Learning Profiles (Layer 3 Memory) */}
      {learningProfiles.length > 0 && (
        <section className="space-y-4">
          <h2 className="font-serif text-xl font-semibold text-[#0F172A] dark:text-white">
            What the AI Tutor has observed
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {learningProfiles.map((prof) => {
              const subj = workspace.subjects.find((s) => s.id === prof.subjectId);
              return (
                <div
                  key={prof.id}
                  className="p-5 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] space-y-3 text-sm"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-serif text-lg font-semibold text-[#0F172A] dark:text-white">
                      {subj?.name || 'Module'}
                    </h3>
                    <button
                      type="button"
                      onClick={() => onPracticeSubject(prof.subjectId)}
                      className="text-xs font-medium text-[#1E3A8A] dark:text-[#60A5FA] hover:underline inline-flex items-center gap-1"
                    >
                      Practice
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  </div>
                  <div className="space-y-2 text-xs text-[#475569] dark:text-[#CBD5E1]">
                    <p>
                      <strong className="text-[#0F172A] dark:text-white">Confirmed understood:</strong>{' '}
                      {prof.understoodTopics.join(', ') || 'None confirmed yet'}
                    </p>
                    <p>
                      <strong className="text-[#0F172A] dark:text-white">Difficulties to revisit:</strong>{' '}
                      {prof.difficulties.join(', ') || 'None recorded'}
                    </p>
                    {prof.nextAction && (
                      <p>
                        <strong className="text-[#0F172A] dark:text-white">Next step:</strong>{' '}
                        {prof.nextAction}
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Mastery Table + Quiz Performance Chart */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] overflow-hidden">
          <div className="p-5 border-b border-[#E4E7EC] dark:border-[#222E3F]">
            <h2 className="font-serif text-lg font-semibold text-[#0F172A] dark:text-white">
              Topic mastery evidence
            </h2>
          </div>
          {workspace.concepts.length === 0 ? (
            <p className="p-6 text-sm text-[#64748B]">
              Complete tutoring checks or quizzes to build honest mastery evidence.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-[#E4E7EC] dark:border-[#222E3F] text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
                    <th className="py-3 px-5">Topic</th>
                    <th className="py-3 px-4">Checks</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Estimate</th>
                    <th className="py-3 px-5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E4E7EC] dark:divide-[#222E3F]">
                  {workspace.concepts.map((c) => (
                    <tr key={c.id}>
                      <td className="py-3.5 px-5">
                        <p className="font-medium text-[#0F172A] dark:text-white">{c.name}</p>
                        {c.chapter && (
                          <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">{c.chapter}</p>
                        )}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs tabular-nums text-[#475569] dark:text-[#CBD5E1] whitespace-nowrap">
                        {c.correctCount}/{c.evidenceCount}
                      </td>
                      <td className="py-3.5 px-4 text-xs whitespace-nowrap">
                        <span
                          className={
                            c.masteryStatus === 'mastered'
                              ? 'text-[#047857] dark:text-[#34D399] font-medium'
                              : c.masteryStatus === 'emerging'
                                ? 'text-[#B91C1C] dark:text-[#F87171] font-medium'
                                : 'text-[#475569] dark:text-[#94A3B8]'
                          }
                        >
                          {MASTERY_LABELS[c.masteryStatus] || c.masteryStatus}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-[#0F172A] dark:text-white whitespace-nowrap">
                        {c.masteryScore !== null ? `${c.masteryScore}%` : '—'}
                      </td>
                      <td className="py-3.5 px-5 text-right">
                        <button
                          type="button"
                          onClick={() => onPracticeSubject(c.subjectId)}
                          className="text-xs font-medium text-[#1E3A8A] dark:text-[#60A5FA] hover:underline inline-flex items-center gap-1 whitespace-nowrap"
                        >
                          Practice
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="lg:col-span-5 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] p-5 flex flex-col">
          <h2 className="font-serif text-lg font-semibold text-[#0F172A] dark:text-white mb-1">
            Quiz performance
          </h2>
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mb-5">
            Accuracy across completed quizzes and practice exams
          </p>
          {quizData.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-sm text-[#64748B] py-12 text-center">
              Complete a quiz or practice exam to chart your accuracy trend.
            </div>
          ) : (
            <div className="h-60 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={quizData} margin={{ top: 8, right: 12, left: -16, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.25)" />
                  <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#64748B' }} />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#64748B' }} unit="%" />
                  <Tooltip />
                  <Bar dataKey="accuracy" fill="#1E3A8A" radius={[4, 4, 0, 0]} maxBarSize={56} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
