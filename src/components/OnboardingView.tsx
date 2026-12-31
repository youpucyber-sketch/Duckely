import { useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Clock,
  FileUp,
  Loader2,
  Plus,
  Trash2,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';

interface OnboardingViewProps {
  isDemoPreview: boolean;
  initialUniversity?: string;
  initialLevel?: string;
  onComplete: () => Promise<void>;
  onSkipToHome?: () => void;
}

type Step = 'choice' | 'manual';

interface DraftModule {
  name: string;
  needsReview: boolean;
  alreadyExists: boolean;
  selected: boolean;
}

export function OnboardingView({
  isDemoPreview,
  initialUniversity = '',
  initialLevel = '',
  onComplete,
  onSkipToHome,
}: OnboardingViewProps) {
  const [step, setStep] = useState<Step>('choice');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  // Manual setup state
  const [universityName, setUniversityName] = useState(initialUniversity);
  const [academicLevel, setAcademicLevel] = useState(initialLevel);
  const [draftModules, setDraftModules] = useState<DraftModule[]>([]);
  const [modName, setModName] = useState('');
  const [parsingTimetable, setParsingTimetable] = useState(false);
  const [savingManual, setSavingManual] = useState(false);

  const handleAddDraftModule = () => {
    const clean = modName.trim();
    if (!clean) return;
    setDraftModules((prev) => [
      ...prev,
      {
        name: clean,
        needsReview: false,
        alreadyExists: false,
        selected: true,
      },
    ]);
    setModName('');
  };

  const handleTimetableUpload = async (file: File | null) => {
    if (!file) return;
    setErrorMsg(null);
    setInfoMsg(null);
    if (isDemoPreview) {
      setErrorMsg('Timetable AI extraction requires signing in with Google.');
      return;
    }
    setParsingTimetable(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await authFetch('/api/onboarding/timetable', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not extract modules from that timetable.');

      const found: DraftModule[] = (data.modules || []).map(
        (m: {
          name: string;
          needsReview?: boolean;
          alreadyExists?: boolean;
          preselected?: boolean;
        }) => ({
          name: m.name,
          needsReview: Boolean(m.needsReview),
          alreadyExists: Boolean(m.alreadyExists),
          selected: m.preselected !== undefined ? Boolean(m.preselected) : !m.alreadyExists && !m.needsReview,
        }),
      );

      if (found.length === 0) {
        setInfoMsg('No clear module names were found in that file. You can add them manually below.');
      } else {
        setDraftModules((prev) => {
          const existingKeys = new Set(prev.map((p) => p.name.trim().toLowerCase()));
          const additions = found.filter((f) => !existingKeys.has(f.name.trim().toLowerCase()));
          return [...prev, ...additions];
        });
        const reviewCount = found.filter((f) => f.needsReview).length;
        const dupCount = found.filter((f) => f.alreadyExists).length;
        const extras: string[] = [];
        if (reviewCount > 0) extras.push(`${reviewCount} marked for review`);
        if (dupCount > 0) extras.push(`${dupCount} already in My Courses`);
        setInfoMsg(
          `Found ${found.length} candidate module${found.length === 1 ? '' : 's'}${extras.length ? ` (${extras.join(', ')})` : ''}. Edit or confirm before saving.`,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Timetable parsing failed.');
    } finally {
      setParsingTimetable(false);
    }
  };

  const handleFinishManual = async () => {
    setErrorMsg(null);
    if (isDemoPreview) {
      await onComplete();
      return;
    }
    setSavingManual(true);
    try {
      const palette = ['#1E3A8A', '#0F766E', '#4338CA', '#B45309', '#334155', '#0E7490'];
      const chosen = draftModules.filter((m) => m.selected && m.name.trim());
      for (let i = 0; i < chosen.length; i++) {
        const res = await authFetch('/api/subjects', {
          method: 'POST',
          body: JSON.stringify({
            name: chosen[i].name.trim(),
            code: '',
            description: '',
            accentColor: palette[i % palette.length],
            selected: true,
          }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || `Could not save module "${chosen[i].name}".`);
        }
      }
      const res = await authFetch('/api/onboarding/complete', {
        method: 'POST',
        body: JSON.stringify({
          onboardingMode: 'manual',
          universityName: universityName.trim(),
          academicLevel: academicLevel.trim(),
        }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Could not save setup.');
      }
      await onComplete();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Setup failed.');
    } finally {
      setSavingManual(false);
    }
  };

  const selectedCount = draftModules.filter((m) => m.selected && m.name.trim()).length;

  return (
    <div className="min-h-screen bg-[#F8F9FB] dark:bg-[#0C1118] text-[#111827] dark:text-[#F1F5F9] flex flex-col justify-center px-5 py-12">
      <div className="max-w-2xl w-full mx-auto space-y-8">
        {/* Header */}
        <div className="flex items-center justify-between">
          <span className="font-serif text-xl font-semibold tracking-tight text-[#0F172A] dark:text-white">
            Duckely
          </span>
          {onSkipToHome && (
            <button
              type="button"
              onClick={onSkipToHome}
              className="text-xs font-medium text-[#64748B] hover:text-[#0F172A] dark:hover:text-white"
            >
              Back to Home
            </button>
          )}
        </div>

        {/* Step 1: Setup Options (Moodle temporarily Coming Soon) */}
        {step === 'choice' && (
          <div className="space-y-6">
            <div>
              <p className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8] mb-2">
                First-time setup
              </p>
              <h1 className="font-serif text-3xl sm:text-4xl font-semibold tracking-tight text-[#0F172A] dark:text-white">
                Add your university modules
              </h1>
              <p className="text-sm sm:text-base text-[#475569] dark:text-[#CBD5E1] mt-3 leading-relaxed">
                Start by adding your courses manually or uploading your timetable so Duckely can detect modules for you to review.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Primary available option: Manual setup */}
              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setInfoMsg(null);
                  setStep('manual');
                }}
                className="p-6 rounded-xl bg-white dark:bg-[#131B26] border border-[#1E3A8A] dark:border-[#60A5FA] hover:bg-[#F8FAFC] dark:hover:bg-[#1A2433] text-left transition-colors flex flex-col justify-between gap-6"
              >
                <div className="space-y-2">
                  <BookOpen className="w-6 h-6 text-[#1E3A8A] dark:text-[#60A5FA]" />
                  <h2 className="font-serif text-xl font-semibold text-[#0F172A] dark:text-white">
                    Set up my courses manually
                  </h2>
                  <p className="text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                    Add your modules directly or upload a timetable to review and confirm detected courses.
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 text-sm font-medium text-[#1E3A8A] dark:text-[#60A5FA]">
                  Continue with manual setup
                  <ArrowRight className="w-4 h-4" />
                </span>
              </button>

              {/* Temporarily disabled: Moodle Coming Soon */}
              <div className="p-6 rounded-xl bg-[#F8F9FB] dark:bg-[#131B26]/60 border border-[#E4E7EC] dark:border-[#222E3F] text-left flex flex-col justify-between gap-6 opacity-90">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <Clock className="w-5 h-5 text-[#64748B] dark:text-[#94A3B8]" />
                    <span className="text-[11px] font-medium text-[#64748B] dark:text-[#94A3B8]">
                      Coming soon
                    </span>
                  </div>
                  <h2 className="font-serif text-xl font-semibold text-[#0F172A] dark:text-white">
                    Moodle Integration — Coming Soon
                  </h2>
                  <p className="text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                    Direct connection to your university Moodle platform is temporarily unavailable. Please use manual setup or upload your timetable to continue.
                  </p>
                </div>
                <span className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
                  Unavailable for now
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Step 2: Manual Setup & Timetable Review */}
        {step === 'manual' && (
          <div className="p-6 sm:p-8 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] space-y-6">
            <button
              type="button"
              onClick={() => setStep('choice')}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#64748B] hover:text-[#0F172A] dark:hover:text-white"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back
            </button>

            <div>
              <h1 className="font-serif text-2xl sm:text-3xl font-semibold text-[#0F172A] dark:text-white">
                Set up your courses
              </h1>
              <p className="text-sm text-[#475569] dark:text-[#94A3B8] mt-1.5">
                Enter your university details and add your modules manually or by uploading a timetable. Nothing is saved until you confirm below.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="onb-uni" className="block text-xs font-medium text-[#475569] dark:text-[#CBD5E1] mb-1">
                  University or school
                </label>
                <input
                  id="onb-uni"
                  type="text"
                  value={universityName}
                  onChange={(e) => setUniversityName(e.target.value)}
                  placeholder="e.g., University of Manchester"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
                />
              </div>
              <div>
                <label htmlFor="onb-level" className="block text-xs font-medium text-[#475569] dark:text-[#CBD5E1] mb-1">
                  Academic level
                </label>
                <input
                  id="onb-level"
                  type="text"
                  value={academicLevel}
                  onChange={(e) => setAcademicLevel(e.target.value)}
                  placeholder="e.g., Year 2 Undergraduate"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
                />
              </div>
            </div>

            {/* Optional timetable upload */}
            <div className="p-4 rounded-lg bg-[#F8F9FB] dark:bg-[#0C1118] border border-dashed border-[#CBD5E1] dark:border-[#334155] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-[#0F172A] dark:text-white">
                  Upload timetable (optional)
                </p>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                  PDF, DOCX, TXT, or image. Review detected modules before saving.
                </p>
              </div>
              <label className="px-3.5 py-2 text-xs font-medium rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#131B26] text-[#0F172A] dark:text-white cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0">
                {parsingTimetable ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileUp className="w-3.5 h-3.5" />}
                {parsingTimetable ? 'Reading…' : 'Choose file'}
                <input
                  type="file"
                  accept=".pdf,.docx,.txt,.md,image/*"
                  className="hidden"
                  onChange={(e) => {
                    void handleTimetableUpload(e.target.files?.[0] ?? null);
                    e.currentTarget.value = '';
                  }}
                />
              </label>
            </div>

            {/* Add module row + Editable review list */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium text-[#475569] dark:text-[#CBD5E1]">
                  Your modules ({selectedCount} selected)
                </p>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={modName}
                  onChange={(e) => setModName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddDraftModule();
                    }
                  }}
                  placeholder="Add missing module (e.g., Data Structures)"
                  className="flex-1 px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
                />
                <button
                  type="button"
                  onClick={handleAddDraftModule}
                  className="px-4 py-2 text-sm font-medium rounded-lg border border-[#CBD5E1] dark:border-[#334155] text-[#0F172A] dark:text-white hover:bg-[#F8FAFC] dark:hover:bg-[#1E293B] inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  Add
                </button>
              </div>

              {draftModules.length > 0 && (
                <div className="divide-y divide-[#E4E7EC] dark:divide-[#222E3F] border border-[#E4E7EC] dark:border-[#222E3F] rounded-lg">
                  {draftModules.map((m, idx) => (
                    <div key={`draft-${idx}`} className="p-3.5 space-y-1.5">
                      <div className="flex items-center gap-3">
                        <input
                          type="checkbox"
                          checked={m.selected}
                          aria-label={`Select ${m.name}`}
                          onChange={() =>
                            setDraftModules((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, selected: !item.selected } : item)),
                            )
                          }
                          className="h-4 w-4 rounded border-[#CBD5E1] shrink-0"
                        />
                        <input
                          type="text"
                          aria-label="Edit module name"
                          value={m.name}
                          onChange={(e) =>
                            setDraftModules((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, name: e.target.value } : item)),
                            )
                          }
                          className="flex-1 min-w-0 px-2.5 py-1.5 text-sm font-medium rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
                        />
                        <button
                          type="button"
                          aria-label={`Remove ${m.name}`}
                          onClick={() => setDraftModules((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-1.5 text-[#94A3B8] hover:text-[#B91C1C] shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      {(m.needsReview || m.alreadyExists) && (
                        <div className="pl-7 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                          {m.alreadyExists && (
                            <span className="font-medium text-[#1E3A8A] dark:text-[#93C5FD]">
                              Already in My Courses
                            </span>
                          )}
                          {m.needsReview && (
                            <span className="inline-flex items-center gap-1 font-medium text-[#B45309] dark:text-[#FBBF24]">
                              <AlertCircle className="w-3 h-3" />
                              Needs review
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {errorMsg && (
              <p role="alert" className="text-xs text-[#B91C1C] dark:text-[#F87171]">
                {errorMsg}
              </p>
            )}
            {infoMsg && (
              <p className="text-xs text-[#1E3A8A] dark:text-[#93C5FD]">
                {infoMsg}
              </p>
            )}

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                disabled={savingManual}
                onClick={() => void handleFinishManual()}
                className="px-5 py-2.5 text-sm font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] inline-flex items-center gap-2 disabled:opacity-60"
              >
                {savingManual && <Loader2 className="w-4 h-4 animate-spin" />}
                {selectedCount > 0
                  ? `Confirm ${selectedCount} module${selectedCount === 1 ? '' : 's'} & continue`
                  : 'Continue to Duckely'}
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
