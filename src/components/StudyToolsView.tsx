import { useState, type FormEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  RotateCw,
  Plus,
  Trash2,
  Download,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertTriangle,
} from 'lucide-react';
import type {
  FlashcardRecord,
  QuizRecord,
  StudyNoteRecord,
  SubjectRecord,
} from '../shared/sampleWorkspace.ts';
import { reviewFlashcardSM2, type SM2Quality } from '../utils/sm2.ts';
import { authFetch } from '../lib/firebase.ts';

type ToolsTab = 'flashcards' | 'quizzes' | 'notes' | 'exams';

interface StudyToolsViewProps {
  isDemoPreview: boolean;
  subjects: SubjectRecord[];
  flashcards: FlashcardRecord[];
  quizzes: QuizRecord[];
  notes: StudyNoteRecord[];
  onRefresh: () => Promise<void>;
  onDemoUpdateCard?: (card: FlashcardRecord) => void;
  onDemoAddCard?: (card: FlashcardRecord) => void;
  onDemoDeleteCard?: (id: number) => void;
  onDemoSubmitQuiz?: (quizId: number, score: number) => void;
}

export function StudyToolsView({
  isDemoPreview,
  subjects,
  flashcards,
  quizzes,
  notes,
  onRefresh,
  onDemoUpdateCard,
  onDemoAddCard,
  onDemoDeleteCard,
  onDemoSubmitQuiz,
}: StudyToolsViewProps) {
  const [tab, setTab] = useState<ToolsTab>('flashcards');
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>(
    subjects[0]?.id ? String(subjects[0].id) : '',
  );
  const [difficulty, setDifficulty] = useState<'beginner' | 'intermediate' | 'exam_ready'>('intermediate');
  const [lang, setLang] = useState<'en' | 'fr'>('en');
  const [chapterInput, setChapterInput] = useState('');
  const [generating, setGenerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Flashcards state
  const [cardIndex, setCardIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [difficultOnly, setDifficultOnly] = useState(false);
  const [showAddCard, setShowAddCard] = useState(false);
  const [newQ, setNewQ] = useState('');
  const [newA, setNewA] = useState('');

  // Quizzes / Exams runner state
  const [activeQuizId, setActiveQuizId] = useState<number | null>(quizzes[0]?.id ?? null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [quizFeedback, setQuizFeedback] = useState<Record<string, { correct: boolean; explanation: string }> | null>(null);
  const [lastScore, setLastScore] = useState<{ score: number; total: number } | null>(null);

  const visibleCards = flashcards.filter((c) => {
    if (difficultOnly && !c.isDifficult) return false;
    return true;
  });
  const currentCard = visibleCards[Math.min(cardIndex, Math.max(0, visibleCards.length - 1))] ?? null;

  const filteredQuizzes = quizzes.filter((q) =>
    tab === 'exams' ? q.quizType === 'practice_exam' : q.quizType === 'quiz',
  );
  const activeQuiz = filteredQuizzes.find((q) => q.id === activeQuizId) ?? filteredQuizzes[0] ?? null;

  const handleGenerateFlashcards = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    if (isDemoPreview) {
      setErrorMsg('Sign in with Google to generate flashcards directly from your uploaded course documents.');
      return;
    }
    if (!selectedSubjectId) {
      setErrorMsg('Select a subject first.');
      return;
    }
    setGenerating(true);
    try {
      const res = await authFetch('/api/flashcards/generate', {
        method: 'POST',
        body: JSON.stringify({ subjectId: Number(selectedSubjectId), count: 5, language: lang }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Flashcard generation failed.');
      setStatusMsg(`Generated ${data.flashcards.length} cited flashcards.`);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Generation failed.');
    } finally {
      setGenerating(false);
    }
  };

  const handleAddCard = async (e: FormEvent) => {
    e.preventDefault();
    if (!newQ.trim() || !newA.trim()) return;
    setErrorMsg(null);
    if (isDemoPreview) {
      onDemoAddCard?.({
        id: Date.now(),
        subjectId: selectedSubjectId ? Number(selectedSubjectId) : null,
        documentId: null,
        conceptId: null,
        question: newQ.trim(),
        answer: newA.trim(),
        sourceCitation: null,
        easeFactor: 2.5,
        intervalDays: 0,
        repetitions: 0,
        isDifficult: false,
        reviewCount: 0,
        lastReviewedAt: null,
        nextReviewAt: new Date().toISOString(),
      });
      setNewQ('');
      setNewA('');
      setShowAddCard(false);
      return;
    }
    try {
      const res = await authFetch('/api/flashcards', {
        method: 'POST',
        body: JSON.stringify({
          subjectId: selectedSubjectId ? Number(selectedSubjectId) : null,
          question: newQ.trim(),
          answer: newA.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save flashcard.');
      setNewQ('');
      setNewA('');
      setShowAddCard(false);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save flashcard.');
    }
  };

  const handleRateCard = async (quality: SM2Quality) => {
    if (!currentCard) return;
    if (isDemoPreview) {
      const next = reviewFlashcardSM2(currentCard, quality);
      onDemoUpdateCard?.({
        ...currentCard,
        easeFactor: next.easeFactor,
        intervalDays: next.intervalDays,
        repetitions: next.repetitions,
        isDifficult: next.isDifficult,
        reviewCount: currentCard.reviewCount + 1,
        lastReviewedAt: new Date().toISOString(),
        nextReviewAt: next.nextReviewAt.toISOString(),
      });
      setFlipped(false);
      setCardIndex((prev) => (prev + 1) % Math.max(1, visibleCards.length));
      return;
    }
    try {
      await authFetch(`/api/flashcards/${currentCard.id}/review`, {
        method: 'POST',
        body: JSON.stringify({ quality }),
      });
      setFlipped(false);
      setCardIndex((prev) => (prev + 1) % Math.max(1, visibleCards.length));
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Review update failed.');
    }
  };

  const handleDeleteCard = async (id: number) => {
    if (isDemoPreview) {
      onDemoDeleteCard?.(id);
      return;
    }
    try {
      await authFetch(`/api/flashcards/${id}`, { method: 'DELETE' });
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete flashcard.');
    }
  };

  const handleGenerateQuiz = async (quizType: 'quiz' | 'practice_exam') => {
    setErrorMsg(null);
    setStatusMsg(null);
    if (isDemoPreview) {
      setErrorMsg('Sign in with Google to generate custom quizzes and practice exams from your courses.');
      return;
    }
    if (!selectedSubjectId) {
      setErrorMsg('Select a subject first.');
      return;
    }
    setGenerating(true);
    try {
      const res = await authFetch('/api/quizzes/generate', {
        method: 'POST',
        body: JSON.stringify({
          subjectId: Number(selectedSubjectId),
          quizType,
          difficulty,
          questionCount: quizType === 'practice_exam' ? 8 : 5,
          language: lang,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Quiz generation failed.');
      setActiveQuizId(data.quiz.id);
      setAnswers({});
      setQuizFeedback(null);
      setLastScore(null);
      setStatusMsg(`Generated ${data.quiz.totalQuestions} questions from your course library.`);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Generation failed.');
    } finally {
      setGenerating(false);
    }
  };

  const handleSubmitQuiz = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeQuiz) return;
    setErrorMsg(null);

    if (isDemoPreview) {
      let score = 0;
      const fb: Record<string, { correct: boolean; explanation: string }> = {};
      for (const q of activeQuiz.questions) {
        const studentAns = (answers[q.id] || '').trim().toLowerCase();
        const target = q.correctAnswer.trim().toLowerCase();
        const correct =
          q.type === 'mcq'
            ? studentAns === target
            : studentAns.length >= 6 && target.split(/\W+/).filter((w) => w.length >= 4 && studentAns.includes(w)).length >= 2;
        if (correct) score += 1;
        fb[q.id] = { correct, explanation: q.explanation };
      }
      setQuizFeedback(fb);
      setLastScore({ score, total: activeQuiz.questions.length });
      onDemoSubmitQuiz?.(activeQuiz.id, score);
      return;
    }

    try {
      const res = await authFetch(`/api/quizzes/${activeQuiz.id}/submit`, {
        method: 'POST',
        body: JSON.stringify({ answers }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Submission failed.');
      setQuizFeedback(data.feedback);
      setLastScore({ score: data.attempt.score, total: data.attempt.totalQuestions });
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Grading failed.');
    }
  };

  const handleGenerateNotes = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    if (isDemoPreview) {
      setErrorMsg('Sign in with Google to generate chapter study notes from your documents.');
      return;
    }
    if (!selectedSubjectId) {
      setErrorMsg('Select a subject first.');
      return;
    }
    setGenerating(true);
    try {
      const res = await authFetch('/api/notes/generate', {
        method: 'POST',
        body: JSON.stringify({
          subjectId: Number(selectedSubjectId),
          chapter: chapterInput.trim(),
          language: lang,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Note generation failed.');
      setChapterInput('');
      setStatusMsg('Structured study notes created.');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to generate notes.');
    } finally {
      setGenerating(false);
    }
  };

  const downloadNoteMarkdown = (note: StudyNoteRecord) => {
    const defs = note.definitions.map((d) => `- **${d.term}**: ${d.definition}`).join('\n');
    const conceptsList = note.keyConcepts.map((c) => `- **${c.name}**: ${c.explanation}`).join('\n');
    const md = `# ${note.title}\n\n${note.summaryMarkdown}\n\n## Key Concepts\n${conceptsList}\n\n## Definitions\n${defs}\n`;
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${note.title.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-[#E4E7EC] dark:border-[#222E3F]">
        <div>
          <h1 className="font-serif text-3xl font-semibold text-[#0F172A] dark:text-white tracking-tight">
            Study Tools
          </h1>
          <p className="text-sm text-[#475569] dark:text-[#94A3B8] mt-1">
            Reinforce retention with spaced-repetition flashcards, quizzes, structured notes, and practice exams.
          </p>
        </div>

        {/* Segmented Control Tabs */}
        <div role="tablist" className="inline-flex items-center p-1 rounded-lg bg-[#E2E8F0]/70 dark:bg-[#1E293B]">
          {(
            [
              { id: 'flashcards', label: 'Flashcards' },
              { id: 'quizzes', label: 'Quizzes' },
              { id: 'notes', label: 'Study Notes' },
              { id: 'exams', label: 'Practice Exams' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => {
                setTab(item.id);
                setErrorMsg(null);
                setStatusMsg(null);
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                tab === item.id
                  ? 'bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white shadow-sm'
                  : 'text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-white'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* Generator Toolbar */}
      <div className="p-4 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] flex flex-wrap items-center gap-3">
        <select
          aria-label="Select subject for generation"
          value={selectedSubjectId}
          onChange={(e) => setSelectedSubjectId(e.target.value)}
          className="px-3 py-2 text-xs rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
        >
          {subjects.length === 0 ? <option value="">No subjects</option> : null}
          {subjects.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>

        {(tab === 'quizzes' || tab === 'exams') && (
          <select
            aria-label="Difficulty"
            value={difficulty}
            onChange={(e) => setDifficulty(e.target.value as 'beginner' | 'intermediate' | 'exam_ready')}
            className="px-3 py-2 text-xs rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
          >
            <option value="beginner">Beginner</option>
            <option value="intermediate">Intermediate</option>
            <option value="exam_ready">Exam ready</option>
          </select>
        )}

        {tab === 'notes' && (
          <input
            value={chapterInput}
            onChange={(e) => setChapterInput(e.target.value)}
            placeholder="Chapter or topic focus (optional)"
            className="px-3 py-2 text-xs rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white min-w-[200px]"
          />
        )}

        <select
          aria-label="Generation language"
          value={lang}
          onChange={(e) => setLang(e.target.value as 'en' | 'fr')}
          className="px-3 py-2 text-xs rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
        >
          <option value="en">English</option>
          <option value="fr">Français</option>
        </select>

        <button
          type="button"
          disabled={generating}
          onClick={() => {
            if (tab === 'flashcards') void handleGenerateFlashcards();
            else if (tab === 'quizzes') void handleGenerateQuiz('quiz');
            else if (tab === 'exams') void handleGenerateQuiz('practice_exam');
            else void handleGenerateNotes();
          }}
          className="px-4 py-2 text-xs font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] disabled:opacity-60 inline-flex items-center gap-1.5 whitespace-nowrap ml-auto"
        >
          {generating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          {tab === 'flashcards'
            ? 'Generate flashcards'
            : tab === 'quizzes'
              ? 'Generate quiz'
              : tab === 'exams'
                ? 'Generate practice exam'
                : 'Generate notes'}
        </button>
      </div>

      {errorMsg && (
        <div role="alert" className="p-3 rounded-lg bg-[#FEF2F2] dark:bg-[#450A0A]/40 border border-[#FCA5A5] dark:border-[#7F1D1D] text-xs text-[#991B1B] dark:text-[#FCA5A5]">
          {errorMsg}
        </div>
      )}
      {statusMsg && (
        <div className="p-3 rounded-lg bg-[#ECFDF5] dark:bg-[#064E3B]/30 border border-[#A7F3D0] dark:border-[#065F46] text-xs text-[#065F46] dark:text-[#6EE7B7]">
          {statusMsg}
        </div>
      )}

      {/* FLASHCARDS TAB */}
      {tab === 'flashcards' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-4 text-xs text-[#475569] dark:text-[#94A3B8]">
              <span className="font-mono tabular-nums">{visibleCards.length} cards</span>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={difficultOnly}
                  onChange={(e) => {
                    setDifficultOnly(e.target.checked);
                    setCardIndex(0);
                    setFlipped(false);
                  }}
                />
                Difficult only
              </label>
            </div>
            <button
              type="button"
              onClick={() => setShowAddCard((p) => !p)}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-[#CBD5E1] dark:border-[#334155] text-[#0F172A] dark:text-white inline-flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              Add card manually
            </button>
          </div>

          {showAddCard && (
            <form onSubmit={handleAddCard} className="p-5 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] space-y-3">
              <input
                required
                value={newQ}
                onChange={(e) => setNewQ(e.target.value)}
                placeholder="Question or prompt"
                className="w-full px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
              />
              <textarea
                required
                rows={3}
                value={newA}
                onChange={(e) => setNewA(e.target.value)}
                placeholder="Answer"
                className="w-full px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
              />
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowAddCard(false)} className="px-3 py-1.5 text-xs rounded-lg border border-[#CBD5E1] dark:border-[#334155]">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-1.5 text-xs font-medium rounded-lg bg-[#1E3A8A] text-white">
                  Save flashcard
                </button>
              </div>
            </form>
          )}

          {currentCard ? (
            <div className="max-w-2xl mx-auto space-y-4">
              <div className="flashcard-perspective h-64">
                <button
                  type="button"
                  onClick={() => setFlipped((f) => !f)}
                  aria-label="Flip flashcard"
                  className={`flashcard-inner w-full h-full text-left ${flipped ? 'is-flipped' : ''}`}
                >
                  <div className="flashcard-face absolute inset-0 p-8 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] flex flex-col justify-between">
                    <p className="text-xs font-mono text-[#64748B] dark:text-[#94A3B8]">
                      Card {Math.min(cardIndex + 1, visibleCards.length)} / {visibleCards.length} · Question
                      {currentCard.isDifficult ? ' · Marked difficult' : ''}
                    </p>
                    <p className="font-serif text-xl text-[#0F172A] dark:text-white leading-snug">
                      {currentCard.question}
                    </p>
                    <p className="text-xs text-[#64748B] inline-flex items-center gap-1">
                      <RotateCw className="w-3.5 h-3.5" />
                      Click to reveal answer
                    </p>
                  </div>

                  <div className="flashcard-face flashcard-back absolute inset-0 p-8 rounded-xl bg-[#EFF6FF] dark:bg-[#172554]/50 border border-[#BFDBFE] dark:border-[#1E3A8A] flex flex-col justify-between">
                    <p className="text-xs font-mono text-[#1E3A8A] dark:text-[#93C5FD]">
                      Answer · Interval {currentCard.intervalDays}d
                    </p>
                    <p className="text-base text-[#0F172A] dark:text-white leading-relaxed">
                      {currentCard.answer}
                    </p>
                    <p className="text-xs font-mono text-[#475569] dark:text-[#CBD5E1] truncate">
                      {currentCard.sourceCitation
                        ? `Source: ${currentCard.sourceCitation.documentName}${currentCard.sourceCitation.pageNumber ? ` · p.${currentCard.sourceCitation.pageNumber}` : ''}`
                        : 'Manual card'}
                    </p>
                  </div>
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleRateCard(0)}
                  className="px-4 py-2 text-xs font-medium rounded-lg border border-[#FCA5A5] text-[#991B1B] bg-white dark:bg-[#131B26] dark:text-[#FCA5A5] hover:bg-[#FEF2F2]"
                >
                  Again (1d)
                </button>
                <button
                  type="button"
                  onClick={() => void handleRateCard(3)}
                  className="px-4 py-2 text-xs font-medium rounded-lg border border-[#FCD34D] text-[#92400E] bg-white dark:bg-[#131B26] dark:text-[#FDE68A] hover:bg-[#FFFBEB]"
                >
                  Hard
                </button>
                <button
                  type="button"
                  onClick={() => void handleRateCard(4)}
                  className="px-4 py-2 text-xs font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E]"
                >
                  Good
                </button>
                <button
                  type="button"
                  onClick={() => void handleRateCard(5)}
                  className="px-4 py-2 text-xs font-medium rounded-lg border border-[#6EE7B7] text-[#065F46] bg-white dark:bg-[#131B26] dark:text-[#6EE7B7] hover:bg-[#ECFDF5]"
                >
                  Easy
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteCard(currentCard.id)}
                  aria-label="Delete current flashcard"
                  className="p-2 rounded-lg text-[#64748B] hover:text-[#B91C1C]"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ) : (
            <div className="p-10 rounded-xl bg-white dark:bg-[#131B26] border border-dashed border-[#CBD5E1] dark:border-[#334155] text-center text-sm text-[#64748B]">
              No flashcards found for this view. Generate cards from a course or add one manually.
            </div>
          )}
        </div>
      )}

      {/* QUIZZES & PRACTICE EXAMS TAB */}
      {(tab === 'quizzes' || tab === 'exams') && (
        <div className="space-y-5">
          {tab === 'exams' && (
            <div className="p-3.5 rounded-lg bg-[#FFFBEB] dark:bg-[#451A03]/25 border border-[#FDE68A] dark:border-[#78350F] flex items-center gap-2.5 text-xs text-[#92400E] dark:text-[#FDE68A]">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              Practice exams are generated strictly from your uploaded course materials for self-testing and are never predictions of the official examination.
            </div>
          )}

          {filteredQuizzes.length === 0 ? (
            <div className="p-10 rounded-xl bg-white dark:bg-[#131B26] border border-dashed border-[#CBD5E1] dark:border-[#334155] text-center text-sm text-[#64748B]">
              No {tab === 'exams' ? 'practice exams' : 'quizzes'} generated yet. Use the toolbar above to create one from your uploaded materials.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-4 space-y-2">
                {filteredQuizzes.map((q) => (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => {
                      setActiveQuizId(q.id);
                      setAnswers({});
                      setQuizFeedback(null);
                      setLastScore(null);
                    }}
                    className={`w-full p-4 rounded-xl border text-left transition-colors ${
                      activeQuiz?.id === q.id
                        ? 'border-[#1E3A8A] bg-[#EFF6FF] dark:bg-[#1E3A8A]/20 dark:border-[#60A5FA]'
                        : 'border-[#E4E7EC] dark:border-[#222E3F] bg-white dark:bg-[#131B26]'
                    }`}
                  >
                    <p className="text-sm font-medium text-[#0F172A] dark:text-white">{q.title}</p>
                    <p className="text-xs font-mono tabular-nums text-[#64748B] dark:text-[#94A3B8] mt-1">
                      {q.difficulty.replace('_', ' ')} · {q.totalQuestions} questions
                      {q.score !== null ? ` · Last: ${q.score}/${q.totalQuestions}` : ''}
                    </p>
                  </button>
                ))}
              </div>

              {activeQuiz && (
                <form onSubmit={handleSubmitQuiz} className="lg:col-span-8 space-y-4">
                  {lastScore && (
                    <div className="p-4 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] flex items-center justify-between">
                      <span className="text-sm font-semibold text-[#0F172A] dark:text-white">
                        Attempt graded
                      </span>
                      <span className="font-mono text-lg font-medium tabular-nums text-[#1E3A8A] dark:text-[#60A5FA]">
                        {lastScore.score} / {lastScore.total}
                      </span>
                    </div>
                  )}
                  {activeQuiz.questions.map((q, idx) => {
                    const fb = quizFeedback?.[q.id];
                    return (
                      <div key={q.id} className="p-5 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] space-y-3">
                        <p className="text-xs font-mono text-[#64748B] dark:text-[#94A3B8]">
                          Question {idx + 1} · {q.type === 'mcq' ? 'Multiple choice' : 'Short answer'} · {q.conceptName}
                        </p>
                        <p className="text-sm font-medium text-[#0F172A] dark:text-white leading-relaxed">
                          {q.prompt}
                        </p>
                        {q.type === 'mcq' && q.options ? (
                          <div className="space-y-2">
                            {q.options.map((opt) => (
                              <label
                                key={opt}
                                className="flex items-start gap-2.5 p-2.5 rounded-lg border border-[#E4E7EC] dark:border-[#222E3F] hover:bg-[#F8FAFC] dark:hover:bg-[#1A2433] cursor-pointer text-sm text-[#1E293B] dark:text-[#E2E8F0]"
                              >
                                <input
                                  type="radio"
                                  name={q.id}
                                  value={opt}
                                  checked={answers[q.id] === opt}
                                  onChange={() => setAnswers((prev) => ({ ...prev, [q.id]: opt }))}
                                  className="mt-1"
                                />
                                <span>{opt}</span>
                              </label>
                            ))}
                          </div>
                        ) : (
                          <textarea
                            rows={2}
                            value={answers[q.id] || ''}
                            onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
                            placeholder="Write your answer in your own words…"
                            className="w-full px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
                          />
                        )}
                        {fb && (
                          <div className="pt-3 border-t border-[#E4E7EC] dark:border-[#222E3F] flex items-start gap-2 text-xs">
                            {fb.correct ? (
                              <CheckCircle2 className="w-4 h-4 text-[#047857] dark:text-[#34D399] shrink-0 mt-0.5" />
                            ) : (
                              <XCircle className="w-4 h-4 text-[#B91C1C] dark:text-[#F87171] shrink-0 mt-0.5" />
                            )}
                            <div className="space-y-1">
                              <p className="font-semibold text-[#0F172A] dark:text-white">
                                {fb.correct ? 'Correct' : `Review needed — expected: ${q.correctAnswer}`}
                              </p>
                              <p className="text-[#475569] dark:text-[#CBD5E1]">{fb.explanation}</p>
                              {q.sourceCitation && (
                                <p className="font-mono text-[#64748B]">
                                  Ref: {q.sourceCitation.documentName}
                                  {q.sourceCitation.pageNumber ? ` · p.${q.sourceCitation.pageNumber}` : ''}
                                </p>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  <button
                    type="submit"
                    className="px-5 py-2.5 text-sm font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E]"
                  >
                    Grade answers
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      )}

      {/* STUDY NOTES TAB */}
      {tab === 'notes' && (
        <div className="space-y-5">
          {notes.length === 0 ? (
            <div className="p-10 rounded-xl bg-white dark:bg-[#131B26] border border-dashed border-[#CBD5E1] dark:border-[#334155] text-center text-sm text-[#64748B]">
              No study notes yet. Select a subject above and generate chapter-based summaries.
            </div>
          ) : (
            notes.map((note) => (
              <article
                key={note.id}
                className="p-6 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] space-y-5"
              >
                <div className="flex items-start justify-between gap-4 border-b border-[#E4E7EC] dark:border-[#222E3F] pb-4">
                  <div>
                    <p className="text-xs font-mono text-[#64748B] dark:text-[#94A3B8]">
                      {note.chapter || 'Course summary'}
                    </p>
                    <h2 className="font-serif text-xl font-semibold text-[#0F172A] dark:text-white mt-0.5">
                      {note.title}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => downloadNoteMarkdown(note)}
                    className="px-3 py-1.5 text-xs font-medium rounded-lg border border-[#CBD5E1] dark:border-[#334155] text-[#0F172A] dark:text-white inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export .md
                  </button>
                </div>

                <div className="academic-prose text-[#111827] dark:text-[#E2E8F0]">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{note.summaryMarkdown}</ReactMarkdown>
                </div>

                {(note.keyConcepts.length > 0 || note.definitions.length > 0) && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-4 border-t border-[#E4E7EC] dark:border-[#222E3F]">
                    {note.keyConcepts.length > 0 && (
                      <div className="space-y-2">
                        <h3 className="text-xs font-semibold text-[#475569] dark:text-[#94A3B8]">
                          Key concepts
                        </h3>
                        <ul className="space-y-2 text-sm">
                          {note.keyConcepts.map((kc, i) => (
                            <li key={i}>
                              <strong className="text-[#0F172A] dark:text-white">{kc.name}:</strong>{' '}
                              <span className="text-[#475569] dark:text-[#CBD5E1]">{kc.explanation}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {note.definitions.length > 0 && (
                      <div className="space-y-2">
                        <h3 className="text-xs font-semibold text-[#475569] dark:text-[#94A3B8]">
                          Definitions
                        </h3>
                        <ul className="space-y-2 text-sm">
                          {note.definitions.map((d, i) => (
                            <li key={i}>
                              <strong className="text-[#0F172A] dark:text-white">{d.term}:</strong>{' '}
                              <span className="text-[#475569] dark:text-[#CBD5E1]">{d.definition}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
              </article>
            ))
          )}
        </div>
      )}
    </div>
  );
}
