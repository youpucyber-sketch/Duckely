import { useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  FileUp,
  Loader2,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { MoodleCourseSummary } from '../db/schema.ts';
import { authFetch } from '../lib/firebase.ts';

interface OnboardingViewProps {
  isDemoPreview: boolean;
  initialUniversity?: string;
  initialLevel?: string;
  onComplete: () => Promise<void>;
  onSkipToHome?: () => void;
}

type Step = 'choice' | 'moodle' | 'moodle_select' | 'manual';

interface DraftModule {
  name: string;
  code: string;
  description: string;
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

  // Moodle state
  const [moodleUrl, setMoodleUrl] = useState('');
  const [serviceToken, setServiceToken] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [siteName, setSiteName] = useState('');
  const [detectedCourses, setDetectedCourses] = useState<MoodleCourseSummary[]>([]);
  const [selectedCourseIds, setSelectedCourseIds] = useState<number[]>([]);
  const [importing, setImporting] = useState(false);

  // Manual state
  const [universityName, setUniversityName] = useState(initialUniversity);
  const [academicLevel, setAcademicLevel] = useState(initialLevel);
  const [draftModules, setDraftModules] = useState<DraftModule[]>([]);
  const [modName, setModName] = useState('');
  const [modCode, setModCode] = useState('');
  const [parsingTimetable, setParsingTimetable] = useState(false);
  const [savingManual, setSavingManual] = useState(false);

  const handleMoodleConnect = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    if (isDemoPreview) {
      setErrorMsg('Sign in with Google to connect your real institutional Moodle account. In preview mode, use manual setup to explore.');
      return;
    }

    setConnecting(true);
    try {
      const res = await authFetch('/api/moodle/connect', {
        method: 'POST',
        body: JSON.stringify({
          instanceUrl: moodleUrl.trim(),
          serviceToken: serviceToken.trim(),
          authMethod: 'webservice_token',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not connect to Moodle.');

      setSiteName(data.siteName || 'Your university Moodle');
      const courses: MoodleCourseSummary[] = Array.isArray(data.courses) ? data.courses : [];
      setDetectedCourses(courses);
      setSelectedCourseIds(courses.map((c) => c.id));
      setServiceToken('');
      if (data.warning) setInfoMsg(data.warning);
      if (courses.length > 0) {
        setStep('moodle_select');
      } else {
        setInfoMsg(
          `Connected to ${data.siteName || 'Moodle'}, but no enrolled courses were returned by your permissions. You can still set up modules manually.`,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to reach Moodle Web Services.');
    } finally {
      setConnecting(false);
    }
  };

  const toggleCourse = (id: number) => {
    setSelectedCourseIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleImportMoodleModules = async () => {
    if (selectedCourseIds.length === 0) {
      setErrorMsg('Select at least one module to add to My Courses.');
      return;
    }
    setErrorMsg(null);
    setImporting(true);
    try {
      const importRes = await authFetch('/api/moodle/import-modules', {
        method: 'POST',
        body: JSON.stringify({ courseIds: selectedCourseIds }),
      });
      const importData = await importRes.json();
      if (!importRes.ok) throw new Error(importData.error || 'Failed to import selected modules.');

      await authFetch('/api/onboarding/complete', {
        method: 'POST',
        body: JSON.stringify({
          onboardingMode: 'moodle',
          universityName: siteName || moodleUrl,
          academicLevel,
        }),
      });
      await onComplete();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Module import failed.');
    } finally {
      setImporting(false);
    }
  };

  const handleAddDraftModule = () => {
    const clean = modName.trim();
    if (!clean) return;
    setDraftModules((prev) => [
      ...prev,
      { name: clean, code: modCode.trim(), description: '', selected: true },
    ]);
    setModName('');
    setModCode('');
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

      const found: DraftModule[] = (data.modules || []).map((m: { name: string; code: string; description: string }) => ({
        name: m.name,
        code: m.code || '',
        description: m.description || '',
        selected: true,
      }));
      if (found.length === 0) {
        setInfoMsg('No clear module names were found in that file. You can type them manually below.');
      } else {
        setDraftModules((prev) => [...prev, ...found]);
        setInfoMsg(`Found ${found.length} possible module${found.length === 1 ? '' : 's'}. Review and confirm before continuing.`);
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
        await authFetch('/api/subjects', {
          method: 'POST',
          body: JSON.stringify({
            name: chosen[i].name.trim(),
            code: chosen[i].code.trim(),
            description: chosen[i].description.trim(),
            accentColor: palette[i % palette.length],
            selected: true,
          }),
        });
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

        {/* Step 1: First Question */}
        {step === 'choice' && (
          <div className="space-y-6">
            <div>
              <p className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8] mb-2">
                First-time setup
              </p>
              <h1 className="font-serif text-3xl sm:text-4xl font-semibold tracking-tight text-[#0F172A] dark:text-white">
                Does your university use Moodle?
              </h1>
              <p className="text-sm sm:text-base text-[#475569] dark:text-[#CBD5E1] mt-3 leading-relaxed">
                Choose how you want to add your modules. You can always change this later in Settings.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setInfoMsg(null);
                  setStep('moodle');
                }}
                className="p-6 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] hover:border-[#1E3A8A] dark:hover:border-[#60A5FA] text-left transition-colors flex flex-col justify-between gap-6"
              >
                <div className="space-y-2">
                  <ShieldCheck className="w-6 h-6 text-[#1E3A8A] dark:text-[#60A5FA]" />
                  <h2 className="font-serif text-xl font-semibold text-[#0F172A] dark:text-white">
                    Yes, my university uses Moodle
                  </h2>
                  <p className="text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                    Securely connect via Moodle Web Services to detect and pick your enrolled modules.
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 text-sm font-medium text-[#1E3A8A] dark:text-[#60A5FA]">
                  Connect Moodle
                  <ArrowRight className="w-4 h-4" />
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setInfoMsg(null);
                  setStep('manual');
                }}
                className="p-6 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] hover:border-[#1E3A8A] dark:hover:border-[#60A5FA] text-left transition-colors flex flex-col justify-between gap-6"
              >
                <div className="space-y-2">
                  <BookOpen className="w-6 h-6 text-[#0F766E] dark:text-[#2DD4BF]" />
                  <h2 className="font-serif text-xl font-semibold text-[#0F172A] dark:text-white">
                    No, I want to set up my courses manually
                  </h2>
                  <p className="text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                    Add your modules directly or upload a timetable to detect your courses automatically.
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 text-sm font-medium text-[#0F766E] dark:text-[#2DD4BF]">
                  Set up manually
                  <ArrowRight className="w-4 h-4" />
                </span>
              </button>
            </div>
          </div>
        )}

        {/* Step 2A: Moodle Connection */}
        {step === 'moodle' && (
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
                Connect your university Moodle
              </h1>
              <p className="text-sm text-[#475569] dark:text-[#94A3B8] mt-2 leading-relaxed">
                Duckely uses official Moodle Web Services to fetch the modules available to your account.
                <strong> Your Moodle password is never requested or stored.</strong>
              </p>
            </div>

            <form onSubmit={handleMoodleConnect} className="space-y-4">
              <div>
                <label htmlFor="onb-moodle-url" className="block text-xs font-medium text-[#475569] dark:text-[#CBD5E1] mb-1.5">
                  University Moodle URL
                </label>
                <input
                  id="onb-moodle-url"
                  type="url"
                  required
                  value={moodleUrl}
                  onChange={(e) => setMoodleUrl(e.target.value)}
                  placeholder="https://moodle.university.edu"
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
                />
              </div>

              <div>
                <label htmlFor="onb-moodle-token" className="block text-xs font-medium text-[#475569] dark:text-[#CBD5E1] mb-1.5">
                  Authorized Moodle Web Service token
                </label>
                <input
                  id="onb-moodle-token"
                  type="password"
                  required
                  autoComplete="off"
                  value={serviceToken}
                  onChange={(e) => setServiceToken(e.target.value)}
                  placeholder="Issued under Moodle → Profile → Security keys"
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
                />
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1.5">
                  Only available if your university enabled Moodle Web Services. Tokens are encrypted server-side and can be disconnected anytime.
                </p>
              </div>

              {errorMsg && (
                <div role="alert" className="p-3 rounded-lg bg-[#FEF2F2] dark:bg-[#450A0A]/40 border border-[#FCA5A5] dark:border-[#7F1D1D] text-xs text-[#991B1B] dark:text-[#FCA5A5]">
                  {errorMsg}
                </div>
              )}
              {infoMsg && (
                <div className="p-3 rounded-lg bg-[#EFF6FF] dark:bg-[#172554]/40 border border-[#BFDBFE] dark:border-[#1E3A8A] text-xs text-[#1E3A8A] dark:text-[#BFDBFE]">
                  {infoMsg}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setStep('manual');
                  }}
                  className="text-xs font-medium text-[#475569] dark:text-[#CBD5E1] hover:underline"
                >
                  Skip Moodle and set up manually
                </button>
                <button
                  type="submit"
                  disabled={connecting}
                  className="px-5 py-2.5 text-sm font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] inline-flex items-center gap-2 disabled:opacity-60"
                >
                  {connecting && <Loader2 className="w-4 h-4 animate-spin" />}
                  {connecting ? 'Connecting…' : 'Connect and detect modules'}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Step 2B: Moodle Module Selection */}
        {step === 'moodle_select' && (
          <div className="p-6 sm:p-8 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] space-y-6">
            <div>
              <p className="text-xs font-medium text-[#047857] dark:text-[#34D399] mb-1">
                Connected to {siteName}
              </p>
              <h1 className="font-serif text-2xl sm:text-3xl font-semibold text-[#0F172A] dark:text-white">
                Select your modules
              </h1>
              <p className="text-sm text-[#475569] dark:text-[#94A3B8] mt-1.5">
                Pick the courses you want to study in Duckely. Only selected modules are added to My Courses.
              </p>
            </div>

            <div className="divide-y divide-[#E4E7EC] dark:divide-[#222E3F] border border-[#E4E7EC] dark:border-[#222E3F] rounded-lg max-h-80 overflow-y-auto">
              {detectedCourses.map((course) => {
                const checked = selectedCourseIds.includes(course.id);
                return (
                  <label
                    key={course.id}
                    className="flex items-start gap-3 p-4 cursor-pointer hover:bg-[#F8FAFC] dark:hover:bg-[#1A2433]"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleCourse(course.id)}
                      className="mt-1 h-4 w-4 rounded border-[#CBD5E1] text-[#1E3A8A]"
                    />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[#0F172A] dark:text-white">
                        {course.fullName}
                      </p>
                      <p className="text-xs font-mono text-[#64748B] dark:text-[#94A3B8]">
                        {course.shortName}
                      </p>
                    </div>
                  </label>
                );
              })}
            </div>

            {errorMsg && (
              <p role="alert" className="text-xs text-[#B91C1C] dark:text-[#F87171]">
                {errorMsg}
              </p>
            )}

            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setStep('manual')}
                className="text-xs font-medium text-[#64748B] hover:underline"
              >
                Add modules manually instead
              </button>
              <button
                type="button"
                disabled={importing}
                onClick={() => void handleImportMoodleModules()}
                className="px-5 py-2.5 text-sm font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] inline-flex items-center gap-2 disabled:opacity-60"
              >
                {importing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                Add {selectedCourseIds.length} module{selectedCourseIds.length === 1 ? '' : 's'}
              </button>
            </div>
          </div>
        )}

        {/* Step 3: Manual Setup */}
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
                Tell us your university and add your modules manually or by uploading your timetable.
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
                  PDF, DOCX, TXT, or image. We detect modules for you to confirm.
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

            {/* Add module row */}
            <div className="space-y-3">
              <p className="text-xs font-medium text-[#475569] dark:text-[#CBD5E1]">
                Your modules
              </p>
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
                  placeholder="Module name (e.g., Data Structures)"
                  className="flex-1 px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
                />
                <input
                  type="text"
                  value={modCode}
                  onChange={(e) => setModCode(e.target.value)}
                  placeholder="Code (optional)"
                  className="sm:w-32 px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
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
                    <div key={`${m.name}-${idx}`} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                      <label className="flex items-center gap-3 min-w-0 flex-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={m.selected}
                          onChange={() =>
                            setDraftModules((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, selected: !item.selected } : item)),
                            )
                          }
                          className="h-4 w-4 rounded border-[#CBD5E1]"
                        />
                        <span className="text-sm font-medium text-[#0F172A] dark:text-white truncate">
                          {m.name}
                        </span>
                        {m.code && (
                          <span className="text-xs font-mono text-[#64748B] shrink-0">
                            {m.code}
                          </span>
                        )}
                      </label>
                      <button
                        type="button"
                        aria-label={`Remove ${m.name}`}
                        onClick={() => setDraftModules((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-1 text-[#94A3B8] hover:text-[#B91C1C]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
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
                Continue to Duckely
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
