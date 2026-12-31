import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  LayoutDashboard,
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
import { auth, authFetch, logOut, signInWithGoogle } from './lib/firebase.ts';
import {
  buildSamplePreviewWorkspace,
  type WorkspacePayload,
} from './shared/sampleWorkspace.ts';
import { WelcomeView } from './components/WelcomeView.tsx';
import { DashboardView, type NavTab } from './components/DashboardView.tsx';
import { LibraryView } from './components/LibraryView.tsx';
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
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return localStorage.getItem('studley-theme') === 'dark';
  });

  const [workspace, setWorkspace] = useState<WorkspacePayload>(() =>
    buildSamplePreviewWorkspace(),
  );
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [tutorSubjectFocus, setTutorSubjectFocus] = useState<number | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
    localStorage.setItem('studley-theme', darkMode ? 'dark' : 'light');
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
    setLoadingWorkspace(true);
    try {
      const res = await authFetch('/api/workspace');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load workspace.');
      setWorkspace(data);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to load workspace.');
    } finally {
      setLoadingWorkspace(false);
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
      const msg = err instanceof Error ? err.message : 'Google sign-in failed.';
      setAuthError(msg);
    }
  };

  const handleSignOut = async () => {
    if (previewMode && !user) {
      setPreviewMode(false);
      setWorkspace(buildSamplePreviewWorkspace());
      return;
    }
    await logOut();
    setPreviewMode(false);
    setActiveTab('dashboard');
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
        Loading Studley AI Tutor…
      </div>
    );
  }

  if (!user && !previewMode) {
    return (
      <WelcomeView
        onSignIn={handleSignIn}
        onEnterPreview={() => {
          setWorkspace(buildSamplePreviewWorkspace());
          setPreviewMode(true);
          setActiveTab('dashboard');
        }}
        authError={authError}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
      />
    );
  }

  const navItems: Array<{ id: NavTab; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'library', label: 'Library', icon: BookOpen },
    { id: 'tutor', label: 'AI Tutor', icon: MessageSquare },
    { id: 'tools', label: 'Study Tools', icon: Layers },
    { id: 'progress', label: 'Progress', icon: TrendingUp },
    { id: 'integrations', label: 'Integrations', icon: Settings },
  ];

  const studentName = user?.displayName?.split(' ')[0] || user?.email?.split('@')[0] || 'Student';

  return (
    <div className="min-h-screen flex bg-[#F8F9FB] dark:bg-[#0C1118] text-[#111827] dark:text-[#F1F5F9]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex w-60 shrink-0 flex-col border-r border-[#E4E7EC] dark:border-[#222E3F] bg-white dark:bg-[#131B26] sticky top-0 h-screen">
        <div className="h-16 px-5 border-b border-[#E4E7EC] dark:border-[#222E3F] flex items-center">
          <span className="font-serif text-lg font-semibold tracking-tight text-[#0F172A] dark:text-white whitespace-nowrap">
            Studley AI Tutor
          </span>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1" aria-label="Main navigation">
          {navItems.map((item) => {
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

        <div className="p-4 border-t border-[#E4E7EC] dark:border-[#222E3F] space-y-3">
          <div className="text-xs">
            <p className="font-medium text-[#0F172A] dark:text-white truncate">
              {workspace.isDemoPreview ? 'Sample Preview' : user?.displayName || user?.email}
            </p>
            <p className="text-[#64748B] dark:text-[#94A3B8] truncate">
              {workspace.isDemoPreview ? 'Local demo data' : user?.email}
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
                Studley AI Tutor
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
              {navItems.map((item) => {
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
              {workspace.isDemoPreview && (
                <button
                  type="button"
                  onClick={() => void handleSignIn()}
                  className="w-full px-3 py-2 text-xs font-medium rounded-lg bg-[#1E3A8A] text-white"
                >
                  Sign in with Google
                </button>
              )}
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
        {/* Compact mobile bar (stays well below 15% mobile sticky cap) */}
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
            Studley AI Tutor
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

        {/* Explicit Sample Preview Notice */}
        {workspace.isDemoPreview && (
          <div className="px-4 sm:px-6 py-2 bg-[#EFF6FF] dark:bg-[#172554]/40 border-b border-[#BFDBFE] dark:border-[#1E3A8A] flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] sm:text-xs text-[#1E3A8A] dark:text-[#BFDBFE]">
            <span>
              Sample preview — example courses shown locally. Sign in to save private files and run live AI tutoring.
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
          {loadingWorkspace && !workspace.isDemoPreview ? (
            <div className="py-16 text-center text-sm text-[#64748B]">
              Loading your private workspace…
            </div>
          ) : activeTab === 'dashboard' ? (
            <DashboardView
              workspace={workspace}
              studentName={studentName}
              onNavigate={setActiveTab}
              onOpenSubjectInTutor={openSubjectInTutor}
            />
          ) : activeTab === 'library' ? (
            <LibraryView
              isDemoPreview={workspace.isDemoPreview}
              subjects={workspace.subjects}
              documents={workspace.documents}
              onRefresh={fetchWorkspace}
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
              initialSubjectId={tutorSubjectFocus}
              onRefresh={fetchWorkspace}
            />
          ) : activeTab === 'tools' ? (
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
            <ProgressView workspace={workspace} onPracticeSubject={(id) => openSubjectInTutor(id)} />
          ) : (
            <IntegrationsView
              isDemoPreview={workspace.isDemoPreview}
              aiConfigured={workspace.aiConfigured}
            />
          )}
        </main>
      </div>
    </div>
  );
}
