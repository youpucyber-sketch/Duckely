import { ArrowRight, BookOpen, GraduationCap, ShieldCheck, Sun, Moon } from 'lucide-react';
import { useState } from 'react';

interface WelcomeViewProps {
  onSignIn: () => Promise<void>;
  onEnterPreview: () => void;
  authError: string | null;
  darkMode: boolean;
  onToggleDarkMode: () => void;
}

export function WelcomeView({
  onSignIn,
  onEnterPreview,
  authError,
  darkMode,
  onToggleDarkMode,
}: WelcomeViewProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const [signingIn, setSigningIn] = useState(false);

  const handleGoogleSignIn = async () => {
    setSigningIn(true);
    try {
      await onSignIn();
    } finally {
      setSigningIn(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8F9FB] text-[#111827] dark:bg-[#0C1118] dark:text-[#F1F5F9] flex flex-col">
      <header className="border-b border-[#E4E7EC] dark:border-[#222E3F] bg-white/90 dark:bg-[#131B26]/90 backdrop-blur-sm sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="font-serif text-xl font-semibold tracking-tight text-[#111827] dark:text-white whitespace-nowrap shrink-0"
          >
            Duckely
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[#475569] dark:text-[#94A3B8]">
            <a href="#how" className="hover:text-[#111827] dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              How it works
            </a>
            <a href="#privacy" className="hover:text-[#111827] dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              Privacy
            </a>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onToggleDarkMode}
              aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
              className="p-2 rounded-lg text-[#475569] dark:text-[#94A3B8] hover:bg-[#F1F5F9] dark:hover:bg-[#1E293B] transition-colors shrink-0"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={signingIn}
              className="px-4 py-2 text-sm font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] dark:bg-[#2563EB] dark:hover:bg-[#1D4ED8] transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              {signingIn ? 'Signing in…' : 'Sign in with Google'}
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="flex-1">
        <section className="max-w-7xl mx-auto px-6 py-12 lg:py-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center">
              <p className="text-xs font-medium tracking-wide text-[#1E3A8A] dark:text-[#60A5FA] mb-4">
                University learning workspace
              </p>
              <h1 className="font-serif text-4xl sm:text-5xl lg:text-[3.25rem] font-semibold leading-[1.12] tracking-tight text-[#0F172A] dark:text-white mb-6">
                Study clearly, from your own university courses.
              </h1>
              <p className="text-base sm:text-lg text-[#475569] dark:text-[#CBD5E1] leading-relaxed max-w-xl mb-8">
                Duckely organizes your modules into lessons and exercises, lets you read PDFs right inside the app, and gives you a focused AI Tutor that remembers where you need help.
              </p>

              {authError && (
                <div
                  role="alert"
                  className="mb-6 p-3.5 rounded-lg border border-[#FCA5A5] bg-[#FEF2F2] text-[#991B1B] dark:border-[#7F1D1D] dark:bg-[#450A0A]/40 dark:text-[#FCA5A5] text-sm"
                >
                  {authError}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3.5">
                <button
                  type="button"
                  onClick={handleGoogleSignIn}
                  disabled={signingIn}
                  className="px-6 py-3 text-sm font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] dark:bg-[#2563EB] dark:hover:bg-[#1D4ED8] transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-60"
                >
                  {signingIn ? 'Opening Google Sign-In…' : 'Get started'}
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={onEnterPreview}
                  className="px-5 py-3 text-sm font-medium rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#131B26] text-[#1E293B] dark:text-[#E2E8F0] hover:bg-[#F8FAFC] dark:hover:bg-[#1E293B] transition-colors whitespace-nowrap shrink-0"
                >
                  Preview workspace
                </button>
              </div>
              <p className="mt-4 text-xs text-[#64748B] dark:text-[#94A3B8]">
                Works with Moodle Web Services or manual course setup. No Moodle passwords stored.
              </p>
            </div>

            <div className="lg:col-span-6">
              <div className="h-full min-h-[300px] lg:min-h-[420px] rounded-xl overflow-hidden border border-[#E4E7EC] dark:border-[#222E3F] bg-[#E2E8F0] dark:bg-[#1E293B]">
                {!imgFailed ? (
                  <img
                    src="/src/assets/images/hero_study_atelier_1798733296937.jpg"
                    alt="Clean university study desk with textbooks and structured notes"
                    referrerPolicy="no-referrer"
                    onError={() => setImgFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center p-10 text-center bg-gradient-to-br from-[#EFF6FF] to-[#E2E8F0] dark:from-[#0F172A] dark:to-[#1E293B]">
                    <BookOpen className="w-12 h-12 text-[#1E3A8A] dark:text-[#60A5FA] mb-4" />
                    <p className="font-serif text-xl font-medium text-[#0F172A] dark:text-white">
                      Your modules, lessons, and exercises in one calm space
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div id="how" className="grid grid-cols-1 md:grid-cols-3 gap-8 mt-14 pt-12 border-t border-[#E4E7EC] dark:border-[#222E3F]">
            <div>
              <BookOpen className="w-5 h-5 text-[#1E3A8A] dark:text-[#60A5FA] mb-3" />
              <h2 className="font-sans text-sm font-semibold text-[#0F172A] dark:text-white mb-1.5">
                Lessons and exercises, side by side
              </h2>
              <p className="text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                Every module keeps two clear sections so you always know where to read theory and where to practice.
              </p>
            </div>
            <div>
              <GraduationCap className="w-5 h-5 text-[#1E3A8A] dark:text-[#60A5FA] mb-3" />
              <h2 className="font-sans text-sm font-semibold text-[#0F172A] dark:text-white mb-1.5">
                A tutor that remembers your progress
              </h2>
              <p className="text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                Duckely cites your actual course passages, gives hints before answers, and tracks recurring difficulties across sessions.
              </p>
            </div>
            <div id="privacy">
              <ShieldCheck className="w-5 h-5 text-[#1E3A8A] dark:text-[#60A5FA] mb-3" />
              <h2 className="font-sans text-sm font-semibold text-[#0F172A] dark:text-white mb-1.5">
                Private by design
              </h2>
              <p className="text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                Your documents, tutor sessions, and progress stay strictly scoped to your account.
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#E4E7EC] dark:border-[#222E3F] py-6">
        <div className="max-w-7xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-[#64748B] dark:text-[#94A3B8]">
          <span>Duckely</span>
          <span>Clear university learning with source-grounded AI tutoring</span>
        </div>
      </footer>
    </div>
  );
}
