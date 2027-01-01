import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Home,
  BookOpen,
  MessageSquare,
  Layers,
  TrendingUp,
  Settings,
  LogOut,
  Sun,
  Moon,
  Menu,
  X,
} from 'lucide-react';
import {
  auth,
  authFetch,
  formatFirebaseAuthError,
  logOut,
  resetPasswordByEmail,
  signInWithEmail,
  signInWithGoogle,
  signUpWithEmail,
} from './lib/firebase.ts';
import {
  buildSamplePreviewWorkspace,
  type NavTab,
  type WorkspacePayload,
} from './shared/sampleWorkspace.ts';
import type { DocumentSection } from './db/schema.ts';
import { WelcomeView } from './components/WelcomeView.tsx';
import { OnboardingView } from './components/OnboardingView.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { MyCoursesView } from './components/MyCoursesView.tsx';
import { TutorWorkspaceView } from './components/TutorWorkspaceView.tsx';
import { StudyToolsView } from './components/StudyToolsView.tsx';
import { ProgressView } from './components/ProgressView.tsx';
import { IntegrationsView } from './components/IntegrationsView.tsx';

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState<boolean>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('autostart') === '1';
  });
  const [showOnboarding, setShowOnboarding] = useState<boolean>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('onboarding') === '1';
  });
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return localStorage.getItem('duckely-theme') === 'dark';
  });

  const [workspace, setWorkspace] = useState<WorkspacePayload>(() =>
    buildSamplePreviewWorkspace(),
  );
  const [workspaceInitialized, setWorkspaceInitialized] = useState(false);
  const [refreshingWorkspace, setRefreshingWorkspace] = useState(false);
  const [activeTab, setActiveTab] = useState<NavTab>('home');
  const [tutorSubjectFocus, setTutorSubjectFocus] = useState<number | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // User-UID-namespaced My Courses navigation persistence (survives refreshes, actions, tab switches, reloads)
  const navStorageKey = user ? `duckely-courses-nav:${user.uid}` : 'duckely-courses-nav:demo';
  const [coursesNav, setCoursesNav] = useState<{
    subjectId: number | null;
    unassigned: boolean;
    section: DocumentSection;
  }>({ subjectId: null, unassigned: false, section: 'lessons' });

  useEffect(() => {
    if (!authReady) return;
    try {
      const raw = localStorage.getItem(navStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        setCoursesNav({
          subjectId: typeof parsed.subjectId === 'number' ? parsed.subjectId : null,
          unassigned: Boolean(parsed.unassigned),
          section: parsed.section === 'exercises' ? 'exercises' : 'lessons',
        });
        return;
      }
    } catch {
      // Ignore corrupt storage values
    }
    setCoursesNav({ subjectId: null, unassigned: false, section: 'lessons' });
  }, [authReady, navStorageKey]);

  const updateCoursesNav = useCallback(
    (next: { subjectId: number | null; unassigned: boolean; section: DocumentSection }) => {
      setCoursesNav(next);
      try {
        localStorage.setItem(navStorageKey, JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
    },
    [navStorageKey],
  );

  // Reconcile persisted coursesNav only when a referenced module was deleted (never reset valid selections!)
  useEffect(() => {
    if (workspace.subjects.length === 0) return;
    if (coursesNav.unassigned) return;
    const stillExists =
      coursesNav.subjectId !== null &&
      workspace.subjects.some((s) => s.id === coursesNav.subjectId);
    if (!stillExists && (workspaceInitialized || workspace.isDemoPreview)) {
      const fallback = {
        subjectId: workspace.subjects[0].id,
        unassigned: false,
        section: coursesNav.section,
      };
      setCoursesNav(fallback);
    }
  }, [coursesNav.section, coursesNav.subjectId, coursesNav.unassigned, workspace.isDemoPreview, workspace.subjects, workspaceInitialized]);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
    localStorage.setItem('duckely-theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthReady(true);
      if (u) setPreviewMode(false);
    });
    return () => unsub();
  }, []);

  const fetchWorkspace = useCallback(async () => {
    if (!auth.currentUser) return;
    setRefreshingWorkspace(true);
    try {
      const res = await authFetch('/api/workspace');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load workspace.');
      setWorkspace(data);
      setWorkspaceInitialized(true);
      // Automatically show first-time onboarding if user hasn't completed it
      if (data.userProfile && data.userProfile.onboardingCompleted === false) {
        setShowOnboarding(true);
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to load workspace.');
    } finally {
      setRefreshingWorkspace(false);
    }
  }, []);

  useEffect(() => {
    if (authReady && user) {
      void fetchWorkspace();
    }
  }, [authReady, user, fetchWorkspace]);

  const handleSignIn = async () => {
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError(formatFirebaseAuthError(err));
    }
  };

  const handleEmailSignIn = async (email: string, password: string) => {
    setAuthError(null);
    try {
      await signInWithEmail(email, password);
    } catch (err) {
      setAuthError(formatFirebaseAuthError(err));
      throw err;
    }
  };

  const handleEmailSignUp = async (
    email: string,
    password: string,
    displayName: string,
  ) => {
    setAuthError(null);
    try {
      await signUpWithEmail(email, password, displayName);
    } catch (err) {
      setAuthError(formatFirebaseAuthError(err));
      throw err;
    }
  };

  const handleResetPassword = async (email: string) => {
    setAuthError(null);
    try {
      await resetPasswordByEmail(email);
    } catch (err) {
      setAuthError(formatFirebaseAuthError(err));
      throw err;
    }
  };

  const handleSignOut = async () => {
    if (previewMode && !user) {
      setPreviewMode(false);
      setShowOnboarding(false);
      setWorkspace(buildSamplePreviewWorkspace());
      return;
    }
    await logOut();
    setPreviewMode(false);
    setShowOnboarding(false);
    setActiveTab('home');
    setWorkspaceInitialized(false);
    setCoursesNav({ subjectId: null, unassigned: false, section: 'lessons' });
    setWorkspace(buildSamplePreviewWorkspace());
  };

  const openSubjectInTutor = (subjectId: number | null) => {
    setTutorSubjectFocus(subjectId);
    setActiveTab('tutor');
    setMobileNavOpen(false);
  };

  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8F9FB] dark:bg-[#0C1118] text-sm text-[#64748B]">
        Loading Duckely…
      </div>
    );
  }

  if (!user && !previewMode) {
    return (
      <WelcomeView
        onSignIn={handleSignIn}
        onEmailSignIn={handleEmailSignIn}
        onEmailSignUp={handleEmailSignUp}
        onResetPassword={handleResetPassword}
        onEnterPreview={() => {
          setWorkspace(buildSamplePreviewWorkspace());
          setPreviewMode(true);
          setActiveTab('home');
        }}
        authError={authError}
        onClearAuthError={() => setAuthError(null)}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
      />
    );
  }

  if (showOnboarding) {
    return (
      <OnboardingView
        isDemoPreview={workspace.isDemoPreview}
        initialUniversity={workspace.userProfile?.universityName}
        initialLevel={workspace.userProfile?.academicLevel}
        onComplete={async () => {
          setShowOnboarding(false);
          if (!workspace.isDemoPreview) {
            await fetchWorkspace();
          }
          setActiveTab('home');
        }}
        onSkipToHome={
          workspace.userProfile?.onboardingCompleted || workspace.isDemoPreview
            ? () => setShowOnboarding(false)
            : undefined
        }
      />
    );
  }

  // Strictly 5 primary navigation sections per Duckely product spec
  const primaryNav: Array<{ id: NavTab; label: string; icon: typeof Home }> = [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'courses', label: 'My Courses', icon: BookOpen },
    { id: 'tutor', label: 'AI Tutor', icon: MessageSquare },
    { id: 'practice', label: 'Practice', icon: Layers },
    { id: 'progress', label: 'My Progress', icon: TrendingUp },
  ];

  const studentName = user?.displayName?.split(' ')[0] || user?.email?.split('@')[0] || 'Student';

  return (
    <div className="min-h-screen flex bg-[#F8F9FB] dark:bg-[#0C1118] text-[#111827] dark:text-[#F1F5F9]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex w-60 shrink-0 flex-col border-r border-[#E4E7EC] dark:border-[#222E3F] bg-white dark:bg-[#131B26] sticky top-0 h-screen">
        <div className="h-16 px-5 border-b border-[#E4E7EC] dark:border-[#222E3F] flex items-center">
          <span className="font-serif text-xl font-semibold tracking-tight text-[#0F172A] dark:text-white whitespace-nowrap">
            Duckely
          </span>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1" aria-label="Main navigation">
          {primaryNav.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full px-3 py-2.5 rounded-lg text-sm font-medium flex items-center gap-3 transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#EFF6FF] text-[#1E3A8A] dark:bg-[#1E3A8A]/25 dark:text-[#93C5FD]'
                    : 'text-[#475569] dark:text-[#94A3B8] hover:bg-[#F8FAFC] dark:hover:bg-[#1A2433] hover:text-[#0F172A] dark:hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Secondary Settings & Profile Footer */}
        <div className="p-4 border-t border-[#E4E7EC] dark:border-[#222E3F] space-y-3">
          <button
            type="button"
            onClick={() => setActiveTab('settings')}
            className={`w-full px-3 py-2 rounded-lg text-sm font-medium flex items-center gap-3 transition-colors ${
              activeTab === 'settings'
                ? 'bg-[#EFF6FF] text-[#1E3A8A] dark:bg-[#1E3A8A]/25 dark:text-[#93C5FD]'
                : 'text-[#475569] dark:text-[#94A3B8] hover:bg-[#F8FAFC] dark:hover:bg-[#1A2433]'
            }`}
          >
            <Settings className="w-4 h-4 shrink-0" />
            Settings
          </button>

          <div className="text-xs px-1">
            <p className="font-medium text-[#0F172A] dark:text-white truncate">
              {workspace.isDemoPreview ? 'Preview Student' : user?.displayName || user?.email}
            </p>
            <p className="text-[#64748B] dark:text-[#94A3B8] truncate">
              {workspace.isDemoPreview ? 'Sample workspace' : user?.email}
            </p>
          </div>
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
              className="p-2 rounded-lg text-[#475569] dark:text-[#94A3B8] hover:bg-[#F1F5F9] dark:hover:bg-[#1E293B]"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="flex-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-[#CBD5E1] dark:border-[#334155] text-[#475569] dark:text-[#CBD5E1] hover:text-[#0F172A] dark:hover:text-white inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              {workspace.isDemoPreview ? 'Exit preview' : 'Sign out'}
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/40" onClick={() => setMobileNavOpen(false)} />
          <aside className="relative w-64 max-w-[80vw] bg-white dark:bg-[#131B26] border-r border-[#E4E7EC] dark:border-[#222E3F] flex flex-col h-full">
            <div className="h-14 px-4 border-b border-[#E4E7EC] dark:border-[#222E3F] flex items-center justify-between">
              <span className="font-serif text-base font-semibold text-[#0F172A] dark:text-white">
                Duckely
              </span>
              <button
                type="button"
                aria-label="Close navigation menu"
                onClick={() => setMobileNavOpen(false)}
                className="p-1 text-[#64748B]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {primaryNav.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full px-3 py-2.5 rounded-lg text-sm font-medium flex items-center gap-3 ${
                      active
                        ? 'bg-[#EFF6FF] text-[#1E3A8A] dark:bg-[#1E3A8A]/25 dark:text-[#93C5FD]'
                        : 'text-[#475569] dark:text-[#94A3B8]'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    {item.label}
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-[#E4E7EC] dark:border-[#222E3F] space-y-2">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('settings');
                  setMobileNavOpen(false);
                }}
                className="w-full px-3 py-2 text-xs font-medium rounded-lg text-[#475569] dark:text-[#CBD5E1] flex items-center gap-2"
              >
                <Settings className="w-4 h-4" />
                Settings
              </button>
              <button
                type="button"
                onClick={() => void handleSignOut()}
                className="w-full px-3 py-2 text-xs font-medium rounded-lg border border-[#CBD5E1] dark:border-[#334155]"
              >
                {workspace.isDemoPreview ? 'Exit preview' : 'Sign out'}
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="lg:hidden sticky top-0 z-30 h-14 px-4 border-b border-[#E4E7EC] dark:border-[#222E3F] bg-white/95 dark:bg-[#131B26]/95 backdrop-blur-sm flex items-center justify-between gap-3">
          <button
            type="button"
            aria-label="Open navigation menu"
            onClick={() => setMobileNavOpen(true)}
            className="p-1.5 rounded-lg text-[#475569] dark:text-[#CBD5E1]"
          >
            <Menu className="w-5 h-5" />
          </button>
          <span className="font-serif text-base font-semibold text-[#0F172A] dark:text-white whitespace-nowrap truncate">
            Duckely
          </span>
          <button
            type="button"
            onClick={() => setDarkMode((d) => !d)}
            aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
            className="p-1.5 rounded-lg text-[#475569] dark:text-[#CBD5E1]"
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </header>

        {workspace.isDemoPreview && (
          <div className="px-4 sm:px-6 py-2 bg-[#EFF6FF] dark:bg-[#172554]/40 border-b border-[#BFDBFE] dark:border-[#1E3A8A] flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] sm:text-xs text-[#1E3A8A] dark:text-[#BFDBFE]">
            <span>
              Sample preview — example courses shown locally. Sign in with Google for your private workspace.
            </span>
            <button
              type="button"
              onClick={() => void handleSignIn()}
              className="font-semibold underline whitespace-nowrap shrink-0"
            >
              Sign in with Google
            </button>
          </div>
        )}

        <main className="flex-1 p-5 sm:p-8 max-w-[1440px] w-full mx-auto">
          {!workspaceInitialized && !workspace.isDemoPreview ? (
            <div className="py-16 text-center text-sm text-[#64748B]">
              Loading your Duckely workspace…
            </div>
          ) : activeTab === 'home' ? (
            <DashboardView
              workspace={workspace}
              studentName={studentName}
              onNavigate={setActiveTab}
              onOpenSubjectInTutor={openSubjectInTutor}
            />
          ) : activeTab === 'courses' ? (
            <MyCoursesView
              isDemoPreview={workspace.isDemoPreview}
              isRefreshing={refreshingWorkspace}
              subjects={workspace.subjects}
              documents={workspace.documents}
              selectedSubjectId={coursesNav.subjectId}
              selectedUnassigned={coursesNav.unassigned}
              selectedSection={coursesNav.section}
              onSelectModule={(subjectId, unassigned, section) =>
                updateCoursesNav({ subjectId, unassigned, section })
              }
              onRefresh={fetchWorkspace}
              onOpenModuleInTutor={(id) => openSubjectInTutor(id)}
              onDemoAddSubject={(s) =>
                setWorkspace((prev) => ({ ...prev, subjects: [...prev.subjects, s] }))
              }
              onDemoUpdateDoc={(updated) =>
                setWorkspace((prev) => ({
                  ...prev,
                  documents: prev.documents.map((d) => (d.id === updated.id ? updated : d)),
                }))
              }
              onDemoDeleteDoc={(id) =>
                setWorkspace((prev) => ({
                  ...prev,
                  documents: prev.documents.filter((d) => d.id !== id),
                }))
              }
            />
          ) : activeTab === 'tutor' ? (
            <TutorWorkspaceView
              isDemoPreview={workspace.isDemoPreview}
              aiConfigured={workspace.aiConfigured}
              subjects={workspace.subjects}
              sessions={workspace.sessions}
              learningProfiles={workspace.learningProfiles}
              roadmaps={workspace.roadmaps}
              initialSubjectId={tutorSubjectFocus}
              onRefresh={fetchWorkspace}
            />
          ) : activeTab === 'practice' ? (
            <StudyToolsView
              isDemoPreview={workspace.isDemoPreview}
              subjects={workspace.subjects}
              flashcards={workspace.flashcards}
              quizzes={workspace.quizzes}
              notes={workspace.notes}
              onRefresh={fetchWorkspace}
              onDemoUpdateCard={(updated) =>
                setWorkspace((prev) => ({
                  ...prev,
                  flashcards: prev.flashcards.map((c) => (c.id === updated.id ? updated : c)),
                }))
              }
              onDemoAddCard={(card) =>
                setWorkspace((prev) => ({ ...prev, flashcards: [card, ...prev.flashcards] }))
              }
              onDemoDeleteCard={(id) =>
                setWorkspace((prev) => ({
                  ...prev,
                  flashcards: prev.flashcards.filter((c) => c.id !== id),
                }))
              }
              onDemoSubmitQuiz={(quizId, score) =>
                setWorkspace((prev) => ({
                  ...prev,
                  quizzes: prev.quizzes.map((q) =>
                    q.id === quizId ? { ...q, score, completedAt: new Date().toISOString() } : q,
                  ),
                }))
              }
            />
          ) : activeTab === 'progress' ? (
            <ProgressView
              workspace={workspace}
              onPracticeSubject={(id) => openSubjectInTutor(id)}
            />
          ) : (
            <IntegrationsView
              isDemoPreview={workspace.isDemoPreview}
              aiConfigured={workspace.aiConfigured}
              aiStatus={workspace.aiStatus}
              userProfile={workspace.userProfile}
              onOpenOnboarding={() => setShowOnboarding(true)}
              onRefresh={fetchWorkspace}
            />
          )}
        </main>
      </div>
    </div>
  );
}
