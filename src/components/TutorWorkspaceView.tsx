import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Send,
  Plus,
  Lightbulb,
  BookOpen,
  Mic,
  Square,
  Volume2,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ArrowLeft,
  ArrowRight,
  Archive,
  X,
  ChevronDown,
  ChevronUp,
  Target,
  Circle,
  SkipForward,
  RotateCcw,
} from 'lucide-react';
import type { CitationRef } from '../db/schema.ts';
import type {
  LearningProfileRecord,
  RoadmapMilestoneRecord,
  RoadmapRecord,
  SubjectRecord,
  TutorMessageRecord,
  TutorSessionRecord,
} from '../shared/sampleWorkspace.ts';
import {
  DECLARED_LEVEL_OPTIONS,
  formatSessionLabel,
  getDeclaredLevelLabel,
} from '../utils/memoryLogic.ts';
import {
  MILESTONE_STATUS_META,
  computeRoadmapProgress,
  getSuggestedObjectivePrompts,
  inferObjectiveKind,
  type RoadmapMilestoneStatus,
} from '../utils/roadmap.ts';
import { authFetch } from '../lib/firebase.ts';

interface TutorWorkspaceViewProps {
  isDemoPreview: boolean;
  aiConfigured: boolean;
  subjects: SubjectRecord[];
  sessions: TutorSessionRecord[];
  learningProfiles?: LearningProfileRecord[];
  roadmaps?: RoadmapRecord[];
  initialSubjectId: number | null;
  onRefresh: () => Promise<void>;
}

const METHOD_LABELS: Record<string, string> = {
  diagnose: 'Diagnose',
  explain: 'Explain',
  demonstrate: 'Worked example',
  question: 'Check understanding',
  evaluate: 'Evaluate',
  adapt: 'Adapt',
  practice: 'Practice',
  validate: 'Validate',
};

export function TutorWorkspaceView({
  isDemoPreview,
  aiConfigured,
  subjects,
  sessions,
  learningProfiles = [],
  roadmaps = [],
  initialSubjectId,
  onRefresh,
}: TutorWorkspaceViewProps) {
  // Step 1: Module-first selection (never "All modules")
  const [selectedSubjectId, setSelectedSubjectId] = useState<number | null>(initialSubjectId);
  const [editingLevel, setEditingLevel] = useState(false);
  const [savingLevel, setSavingLevel] = useState(false);
  const [demoDeclaredLevels, setDemoDeclaredLevels] = useState<Record<number, number>>({});

  const selectedSubject = subjects.find((s) => s.id === selectedSubjectId) ?? null;
  const effectiveDeclaredLevel = selectedSubject
    ? isDemoPreview
      ? demoDeclaredLevels[selectedSubject.id] ?? selectedSubject.declaredLevel ?? null
      : selectedSubject.declaredLevel ?? null
    : null;

  const [optimisticSession, setOptimisticSession] = useState<TutorSessionRecord | null>(null);

  const mergedSessions = (() => {
    if (!optimisticSession) return sessions;
    if (sessions.some((s) => s.id === optimisticSession.id)) return sessions;
    return [optimisticSession, ...sessions];
  })();

  const moduleSessions = selectedSubjectId
    ? mergedSessions
        .filter((s) => s.subjectId === selectedSubjectId)
        .sort((a, b) => {
          const aArchived = a.status === 'archived' ? 1 : 0;
          const bArchived = b.status === 'archived' ? 1 : 0;
          if (aArchived !== bArchived) return aArchived - bArchived;
          return (b.sessionNumber || 1) - (a.sessionNumber || 1) || b.id - a.id;
        })
    : [];

  const activeModuleSession = moduleSessions.find((s) => s.status !== 'archived') ?? null;

  const [activeSessionId, setActiveSessionId] = useState<number | null>(null);
  const [activeSession, setActiveSession] = useState<TutorSessionRecord | null>(null);
  const [, setActiveProfile] = useState<LearningProfileRecord | null>(null);
  const [activeRoadmap, setActiveRoadmap] = useState<RoadmapRecord | null>(null);
  const [inspectorTab, setInspectorTab] = useState<'roadmap' | 'sources'>('roadmap');
  const [expandedMilestoneId, setExpandedMilestoneId] = useState<number | null>(null);
  const [editingGoal, setEditingGoal] = useState(false);
  const [goalDraft, setGoalDraft] = useState('');
  const [savingGoal, setSavingGoal] = useState(false);
  const [updatingMilestoneId, setUpdatingMilestoneId] = useState<number | null>(null);
  const [messages, setMessages] = useState<TutorMessageRecord[]>([]);
  const [loadingSession, setLoadingSession] = useState(false);
  const [creatingSession, setCreatingSession] = useState(false);
  const [initializingSession, setInitializingSession] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [advancingRoadmap, setAdvancingRoadmap] = useState(false);

  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [rolloverNotice, setRolloverNotice] = useState<{
    title: string;
    message: string;
    archivedSessionId?: number;
  } | null>(null);
  const [revealedHints, setRevealedHints] = useState<Record<number, boolean>>({});
  const [selectedCitation, setSelectedCitation] = useState<CitationRef | null>(null);

  // Voice tutor states
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [speakingMsgId, setSpeakingMsgId] = useState<number | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const justCreatedSessionIdRef = useRef<number | null>(null);
  const initializingSessionIdRef = useRef<number | null>(null);

  useEffect(() => {
    if (initialSubjectId !== null) {
      setSelectedSubjectId(initialSubjectId);
      setEditingLevel(false);
    }
  }, [initialSubjectId]);

  // Clear optimistic overlay once parent workspace refresh includes the newly created session
  useEffect(() => {
    if (optimisticSession && sessions.some((s) => s.id === optimisticSession.id)) {
      setOptimisticSession(null);
    }
  }, [optimisticSession, sessions]);

  // Auto-select latest active session (or most recent session) when switching module.
  // Guard against resetting a freshly created session before background onRefresh() lands.
  useEffect(() => {
    if (!selectedSubjectId) {
      setActiveSessionId(null);
      return;
    }
    if (
      activeSessionId !== null &&
      (justCreatedSessionIdRef.current === activeSessionId ||
        (activeSession?.id === activeSessionId && activeSession.subjectId === selectedSubjectId))
    ) {
      return;
    }
    const belongs = moduleSessions.some((s) => s.id === activeSessionId);
    if (!belongs) {
      setActiveSessionId(activeModuleSession?.id ?? moduleSessions[0]?.id ?? null);
    }
  }, [selectedSubjectId, moduleSessions, activeModuleSession, activeSessionId, activeSession?.id, activeSession?.subjectId]);

  // Load selected session messages & roadmap (without wiping freshly created opening message!)
  useEffect(() => {
    const subjectRoadmap = selectedSubjectId
      ? roadmaps.find((r) => r.subjectId === selectedSubjectId) ?? null
      : null;

    if (!activeSessionId) {
      setActiveSession(null);
      setMessages([]);
      setActiveRoadmap(subjectRoadmap);
      setActiveProfile(
        selectedSubjectId
          ? learningProfiles.find((p) => p.subjectId === selectedSubjectId) ?? null
          : null,
      );
      return;
    }

    if (isDemoPreview) {
      const found = sessions.find((s) => s.id === activeSessionId) ?? null;
      setActiveSession(found);
      setMessages(found?.messages ?? []);
      setActiveRoadmap(
        found?.roadmapId
          ? roadmaps.find((r) => r.id === found.roadmapId) ?? subjectRoadmap
          : subjectRoadmap,
      );
      setActiveProfile(
        found?.subjectId
          ? learningProfiles.find((p) => p.subjectId === found.subjectId) ?? null
          : null,
      );
      const lastCited =
        [...(found?.messages ?? [])].reverse().find((m) => m.citations.length > 0)?.citations[0] ??
        null;
      setSelectedCitation(lastCited);
      return;
    }

    // If this session was just created locally with its real persisted opening message, skip duplicate refetch flicker
    if (justCreatedSessionIdRef.current === activeSessionId) {
      justCreatedSessionIdRef.current = null;
      return;
    }

    let cancelled = false;
    setLoadingSession(true);
    authFetch(`/api/tutor/sessions/${activeSessionId}`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        if (data.session) {
          setActiveSession(data.session);
          setMessages(data.session.messages || []);
          setActiveProfile(data.learningProfile ?? null);
          setActiveRoadmap(data.roadmap ?? subjectRoadmap);
          const msgs: TutorMessageRecord[] = data.session.messages || [];
          const lastCited =
            [...msgs].reverse().find((m) => m.citations.length > 0)?.citations[0] ?? null;
          setSelectedCitation(lastCited);
        }
      })
      .catch((err) => {
        if (!cancelled) setErrorMsg(err instanceof Error ? err.message : 'Failed to load session.');
      })
      .finally(() => {
        if (!cancelled) setLoadingSession(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeSessionId, isDemoPreview, selectedSubjectId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, sending]);

  const handleSaveDeclaredLevel = async (level: number) => {
    if (!selectedSubject) return;
    setErrorMsg(null);
    if (isDemoPreview) {
      setDemoDeclaredLevels((prev) => ({ ...prev, [selectedSubject.id]: level }));
      setEditingLevel(false);
      return;
    }
    setSavingLevel(true);
    try {
      const res = await authFetch(`/api/subjects/${selectedSubject.id}/declared-level`, {
        method: 'POST',
        body: JSON.stringify({ declaredLevel: level }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save your starting level.');
      setEditingLevel(false);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save your starting level.');
    } finally {
      setSavingLevel(false);
    }
  };

  const resetTransientConversationState = () => {
    justCreatedSessionIdRef.current = null;
    initializingSessionIdRef.current = null;
    setInitializingSession(false);
    setMessages([]);
    setInput('');
    setRevealedHints({});
    setSelectedCitation(null);
    setSending(false);
    setErrorMsg(null);
    setInitError(null);
    setRolloverNotice(null);
    setExpandedMilestoneId(null);
    setEditingGoal(false);
    setGoalDraft('');
  };

  const initializeSession = async (sessionId: number, allowFallback = false) => {
    if (initializingSessionIdRef.current === sessionId) return;
    initializingSessionIdRef.current = sessionId;
    setInitializingSession(true);
    setInitError(null);
    try {
      const res = await authFetch(`/api/tutor/sessions/${sessionId}/init`, {
        method: 'POST',
        body: JSON.stringify({ allowFallback }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Could not prepare the opening tutor message.');
      }
      // Only update UI if this session is still the active one
      if (initializingSessionIdRef.current === sessionId) {
        if (data.session) {
          setActiveSession(data.session);
          setMessages(data.session.messages || []);
          const msgs: TutorMessageRecord[] = data.session.messages || [];
          const lastCited =
            [...msgs].reverse().find((m) => m.citations.length > 0)?.citations[0] ?? null;
          setSelectedCitation(lastCited);
        }
        if (data.roadmap) setActiveRoadmap(data.roadmap);
        if (data.learningProfile) setActiveProfile(data.learningProfile);
      }
      void onRefresh();
    } catch (err) {
      if (initializingSessionIdRef.current === sessionId) {
        setInitError(err instanceof Error ? err.message : 'Could not prepare your learning path.');
      }
    } finally {
      if (initializingSessionIdRef.current === sessionId) {
        initializingSessionIdRef.current = null;
        setInitializingSession(false);
      }
    }
  };

  const handleNewSession = async () => {
    if (!selectedSubject || creatingSession) return;
    setErrorMsg(null);
    if (isDemoPreview) {
      setErrorMsg('Sign in with Google to start live AI tutoring sessions grounded in your courses.');
      return;
    }
    setCreatingSession(true);
    try {
      const initIdempotencyKey = `sess-${selectedSubject.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const res = await authFetch('/api/tutor/sessions', {
        method: 'POST',
        body: JSON.stringify({
          subjectId: selectedSubject.id,
          initIdempotencyKey,
          deferInit: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not start a new session.');

      const newSession: TutorSessionRecord = data.session;
      // 1. Immediately clear all previous conversation state
      resetTransientConversationState();
      // 2. Guard auto-select effect & show new session immediately in sidebar
      justCreatedSessionIdRef.current = newSession.id;
      setOptimisticSession(newSession);
      setActiveSession(newSession);
      setActiveSessionId(newSession.id);
      setActiveRoadmap(data.roadmap ?? null);
      setInspectorTab('roadmap');

      // 3. Kick off background workspace refresh without blocking or unmounting
      void onRefresh();

      // 4. Generate & persist the opening tutor message & initial roadmap asynchronously
      if (data.needsInit || !newSession.messages?.length) {
        void initializeSession(newSession.id, false);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not start a new session.');
    } finally {
      setCreatingSession(false);
    }
  };

  const handleContinueRoadmap = async () => {
    if (!activeRoadmap || isArchived || advancingRoadmap) return;
    setErrorMsg(null);
    if (isDemoPreview) {
      const next = activeRoadmap.milestones.find((m) => m.status === 'upcoming' || m.status === 'needs_review');
      if (next) {
        await handleUpdateMilestoneStatus(next.id, 'in_progress');
      }
      return;
    }
    setAdvancingRoadmap(true);
    try {
      const res = await authFetch(`/api/roadmaps/${activeRoadmap.id}/continue`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not advance to next milestone.');
      if (data.roadmap) setActiveRoadmap(data.roadmap);
      const nextMilestone = data.roadmap?.milestones?.find(
        (m: RoadmapMilestoneRecord) => m.id === data.nextMilestoneId,
      );
      void onRefresh();
      if (nextMilestone && activeSession) {
        void sendMessage(`Let's continue with the next roadmap topic: "${nextMilestone.title}".`, false);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not advance to next milestone.');
    } finally {
      setAdvancingRoadmap(false);
    }
  };

  const handleSaveLearningGoal = async (objectiveText: string) => {
    const clean = objectiveText.trim();
    if (!clean || !selectedSubject) return;
    setErrorMsg(null);
    if (isDemoPreview) {
      setErrorMsg('Sample preview is read-only for generating new roadmaps. Sign in to customize your goal.');
      return;
    }
    setSavingGoal(true);
    try {
      const res = await authFetch(`/api/subjects/${selectedSubject.id}/roadmap`, {
        method: 'POST',
        body: JSON.stringify({
          objective: clean,
          objectiveKind: inferObjectiveKind(clean),
          language: activeSession?.language === 'fr' ? 'fr' : 'en',
          sessionId: activeSession?.id ?? null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not update your learning goal.');
      setActiveRoadmap(data.roadmap);
      if (activeSession) {
        setActiveSession({
          ...activeSession,
          roadmapId: data.roadmap.id,
          learningObjective: data.roadmap.objective,
          objectiveStatus: 'confirmed',
        });
      }
      setEditingGoal(false);
      setGoalDraft('');
      setInspectorTab('roadmap');
      void onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update your learning goal.');
    } finally {
      setSavingGoal(false);
    }
  };

  const handleUpdateMilestoneStatus = async (
    milestoneId: number,
    status: 'in_progress' | 'already_familiar' | 'skipped_by_student' | 'needs_review' | 'upcoming',
  ) => {
    if (!activeRoadmap) return;
    setErrorMsg(null);

    if (isDemoPreview) {
      const nextMilestones: RoadmapMilestoneRecord[] = activeRoadmap.milestones.map((m) =>
        m.id === milestoneId
          ? {
              ...m,
              status,
              isSelfReportedFamiliar: status === 'already_familiar' || status === 'skipped_by_student',
              masteryEvidenceNote:
                status === 'already_familiar'
                  ? 'You marked this as familiar (not yet tested)'
                  : status === 'skipped_by_student'
                    ? 'Skipped for now'
                    : status === 'needs_review'
                      ? 'Marked for review'
                      : m.masteryEvidenceNote,
            }
          : m,
      );
      setActiveRoadmap({
        ...activeRoadmap,
        currentMilestoneId: status === 'in_progress' ? milestoneId : activeRoadmap.currentMilestoneId,
        milestones: nextMilestones,
        progress: computeRoadmapProgress(nextMilestones),
      });
      return;
    }

    setUpdatingMilestoneId(milestoneId);
    try {
      const res = await authFetch(`/api/roadmaps/${activeRoadmap.id}/milestones/${milestoneId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not update milestone.');
      setActiveRoadmap(data.roadmap);
      void onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update milestone.');
    } finally {
      setUpdatingMilestoneId(null);
    }
  };

  const handleUpdateSessionOptions = async (patch: { mode?: 'tutor' | 'rag_chat'; language?: 'en' | 'fr' }) => {
    if (!activeSession || activeSession.status === 'archived') return;
    if (isDemoPreview) {
      setActiveSession({ ...activeSession, ...patch });
      return;
    }
    try {
      const res = await authFetch(`/api/tutor/sessions/${activeSession.id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not update session.');
      setActiveSession(data.session);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update session.');
    }
  };

  const handleDeleteSession = async (id: number) => {
    if (isDemoPreview) {
      setErrorMsg('Sign in with Google to manage private tutoring sessions.');
      return;
    }
    try {
      await authFetch(`/api/tutor/sessions/${id}`, { method: 'DELETE' });
      if (activeSessionId === id) setActiveSessionId(null);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not delete session.');
    }
  };

  const sendMessage = async (text: string, requestHint = false) => {
    const clean = text.trim();
    if (!clean || !activeSession || activeSession.status === 'archived') return;
    setErrorMsg(null);

    if (isDemoPreview) {
      setErrorMsg('Sample preview is read-only for AI generation. Sign in with Google to run live grounded tutoring turns.');
      return;
    }

    setSending(true);
    try {
      const res = await authFetch(`/api/tutor/sessions/${activeSession.id}/message`, {
        method: 'POST',
        body: JSON.stringify({
          message: clean,
          requestHint,
          language: activeSession.language === 'fr' ? 'fr' : 'en',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Tutor request failed.');

      if (data.tutorMessage?.citations?.length > 0) {
        setSelectedCitation(data.tutorMessage.citations[0]);
      }
      if (data.learningProfile) setActiveProfile(data.learningProfile);
      if (data.roadmap) setActiveRoadmap(data.roadmap);
      setInput('');

      if (data.rolledOver && data.nextSession) {
        setRolloverNotice({
          title: 'Session summarized',
          message:
            (typeof data.rolloverNotice === 'string'
              ? data.rolloverNotice
              : data.rolloverNotice?.message) ||
            'Your previous conversation has been saved. Your tutor has retained your learning progress and started a new session.',
          archivedSessionId: data.archivedSession?.id ?? activeSession.id,
        });
        justCreatedSessionIdRef.current = data.nextSession.id;
        setActiveSession(data.nextSession);
        setMessages([]);
        setActiveSessionId(data.nextSession.id);
        void onRefresh();
      } else {
        setMessages((prev) => [...prev, data.studentMessage, data.tutorMessage]);
        setActiveSession(data.session);
        if (data.rolloverError) {
          setErrorMsg(data.rolloverError);
        }
        void onRefresh();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Tutor response failed.');
    } finally {
      setSending(false);
    }
  };

  const toggleRecording = async () => {
    if (recording) {
      mediaRecorderRef.current?.stop();
      setRecording(false);
      return;
    }
    setErrorMsg(null);
    if (isDemoPreview) {
      setErrorMsg('Sign in with Google to use server-side speech transcription.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      audioChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        setTranscribing(true);
        try {
          const reader = new FileReader();
          const base64: string = await new Promise((resolve, reject) => {
            reader.onloadend = () => {
              const res = String(reader.result || '');
              resolve(res.split(',')[1] || '');
            };
            reader.onerror = () => reject(new Error('Failed to read audio buffer.'));
            reader.readAsDataURL(blob);
          });
          const res = await authFetch('/api/voice/transcribe', {
            method: 'POST',
            body: JSON.stringify({ audioBase64: base64, mimeType: blob.type || 'audio/webm' }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Transcription failed');
          if (data.transcript) {
            setInput((prev) => (prev ? `${prev} ${data.transcript}` : data.transcript));
          }
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Voice transcription failed.');
        } finally {
          setTranscribing(false);
        }
      };
      recorder.start();
      mediaRecorderRef.current = recorder;
      setRecording(true);
    } catch {
      setErrorMsg('Microphone permission was denied or unavailable in this browser.');
    }
  };

  const handleReadAloud = async (msg: TutorMessageRecord) => {
    if (speakingMsgId === msg.id) {
      audioElRef.current?.pause();
      setSpeakingMsgId(null);
      return;
    }
    if (isDemoPreview) {
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(msg.content.replace(/[#*_`[\]]/g, ''));
        utter.lang = activeSession?.language === 'fr' ? 'fr-FR' : 'en-US';
        utter.onend = () => setSpeakingMsgId(null);
        setSpeakingMsgId(msg.id);
        window.speechSynthesis.speak(utter);
      }
      return;
    }
    setSpeakingMsgId(msg.id);
    setErrorMsg(null);
    try {
      const res = await authFetch('/api/voice/tts', {
        method: 'POST',
        body: JSON.stringify({
          text: msg.content,
          language: activeSession?.language === 'fr' ? 'fr' : 'en',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Text-to-speech failed.');
      const audio = new Audio(`data:${data.mimeType || 'audio/wav'};base64,${data.data}`);
      audioElRef.current = audio;
      audio.onended = () => setSpeakingMsgId(null);
      await audio.play();
    } catch (err) {
      setSpeakingMsgId(null);
      setErrorMsg(err instanceof Error ? err.message : 'Audio playback failed.');
    }
  };

  // STEP 1: Module Picker (No "All modules" option)
  if (!selectedSubject) {
    return (
      <div className="space-y-8 max-w-4xl">
        <div className="pb-5 border-b border-[#E4E7EC] dark:border-[#222E3F]">
          <p className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8] mb-1.5">
            AI Tutor
          </p>
          <h1 className="font-serif text-3xl font-semibold text-[#0F172A] dark:text-white tracking-tight">
            Choose a module to study
          </h1>
          <p className="text-sm text-[#475569] dark:text-[#94A3B8] mt-1">
            Each module keeps its own starting level, course sources, and tutoring sessions.
          </p>
        </div>

        {subjects.length === 0 ? (
          <div className="p-8 rounded-xl bg-white dark:bg-[#131B26] border border-dashed border-[#CBD5E1] dark:border-[#334155] text-center space-y-2">
            <BookOpen className="w-8 h-8 text-[#94A3B8] mx-auto" />
            <p className="text-sm font-medium text-[#0F172A] dark:text-white">No modules yet</p>
            <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
              Add a module in My Courses first, then return here to start studying with your tutor.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {subjects.map((subj) => {
              const sList = sessions.filter((s) => s.subjectId === subj.id);
              const lvl = isDemoPreview
                ? demoDeclaredLevels[subj.id] ?? subj.declaredLevel
                : subj.declaredLevel;
              const lvlLabel = getDeclaredLevelLabel(lvl);
              return (
                <button
                  key={subj.id}
                  type="button"
                  onClick={() => {
                    resetTransientConversationState();
                    setSelectedSubjectId(subj.id);
                    setEditingLevel(false);
                  }}
                  className="p-5 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] hover:border-[#1E3A8A] dark:hover:border-[#60A5FA] text-left transition-colors flex flex-col justify-between gap-4"
                >
                  <div>
                    <p className="font-serif text-xl font-semibold text-[#0F172A] dark:text-white">
                      {subj.name}
                    </p>
                    <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1">
                      {subj.code ? `${subj.code} · ` : ''}
                      {sList.length} {sList.length === 1 ? 'session' : 'sessions'}
                    </p>
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[#475569] dark:text-[#CBD5E1]">
                      {lvl ? `Level ${lvl}/5 · ${lvlLabel}` : 'Choose starting level'}
                    </span>
                    <ArrowRight className="w-4 h-4 text-[#1E3A8A] dark:text-[#60A5FA]" />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // STEP 2: One-time self-declared starting level (1–5), editable later manually
  if (effectiveDeclaredLevel === null || editingLevel) {
    return (
      <div className="max-w-2xl space-y-6">
        <button
          type="button"
          onClick={() => {
            if (editingLevel && effectiveDeclaredLevel !== null) {
              setEditingLevel(false);
            } else {
              setSelectedSubjectId(null);
            }
          }}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#64748B] hover:text-[#0F172A] dark:hover:text-white"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          {editingLevel && effectiveDeclaredLevel !== null ? 'Back to sessions' : 'Back to modules'}
        </button>

        <div className="p-6 sm:p-8 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] space-y-6">
          <div>
            <p className="text-xs font-medium text-[#1E3A8A] dark:text-[#60A5FA] mb-1.5">
              {selectedSubject.name}
            </p>
            <h1 className="font-serif text-2xl sm:text-3xl font-semibold text-[#0F172A] dark:text-white leading-snug">
              How would you rate your current level in this module?
            </h1>
            <p className="text-sm text-[#475569] dark:text-[#94A3B8] mt-2">
              This helps your tutor pick the right starting pace. Your demonstrated mastery is tracked separately from your answers and is never overwritten automatically.
            </p>
          </div>

          <div className="space-y-2.5">
            {DECLARED_LEVEL_OPTIONS.map((opt) => {
              const isCurrent = effectiveDeclaredLevel === opt.level;
              return (
                <button
                  key={opt.level}
                  type="button"
                  disabled={savingLevel}
                  onClick={() => void handleSaveDeclaredLevel(opt.level)}
                  className={`w-full px-4 py-3.5 rounded-lg border text-left transition-colors flex items-center justify-between gap-3 disabled:opacity-60 ${
                    isCurrent
                      ? 'border-[#1E3A8A] bg-[#EFF6FF] dark:bg-[#1E3A8A]/25 text-[#1E3A8A] dark:text-[#93C5FD]'
                      : 'border-[#E4E7EC] dark:border-[#222E3F] hover:border-[#1E3A8A] dark:hover:border-[#60A5FA] text-[#0F172A] dark:text-white'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <span className="w-7 h-7 rounded-md bg-[#F1F5F9] dark:bg-[#0C1118] font-mono text-sm font-semibold flex items-center justify-center shrink-0 text-[#0F172A] dark:text-white">
                      {opt.level}
                    </span>
                    <span className="text-sm font-medium">{opt.label}</span>
                  </div>
                  <ArrowRight className="w-4 h-4 text-[#64748B] shrink-0" />
                </button>
              );
            })}
          </div>

          {errorMsg && (
            <p role="alert" className="text-xs text-[#B91C1C] dark:text-[#F87171]">
              {errorMsg}
            </p>
          )}
        </div>
      </div>
    );
  }

  // STEP 3: Module-specific Tutor Workspace
  const isArchived = activeSession?.status === 'archived';
  const currentMethodLabel = METHOD_LABELS[activeSession?.learningStage || 'explain'] || 'Adaptive';
  const currentMilestone =
    activeRoadmap?.milestones.find((m) => m.id === activeRoadmap.currentMilestoneId) ??
    activeRoadmap?.milestones.find((m) => m.status === 'in_progress') ??
    null;
  const objectiveSuggestions = getSuggestedObjectivePrompts(effectiveDeclaredLevel);
  const declaredLabel = getDeclaredLevelLabel(effectiveDeclaredLevel);

  return (
    <div className="lg:h-[calc(100vh-112px)] lg:min-h-[600px] grid grid-cols-1 lg:grid-cols-[235px_minmax(0,1fr)_310px] gap-4">
      {/* Left Pane: Module-only Sessions */}
      <aside className="flex flex-col rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] overflow-hidden">
        <div className="p-4 border-b border-[#E4E7EC] dark:border-[#222E3F] space-y-3">
          <button
            type="button"
            onClick={() => {
              setSelectedSubjectId(null);
              setRolloverNotice(null);
            }}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#64748B] hover:text-[#0F172A] dark:hover:text-white"
          >
            <ArrowLeft className="w-3 h-3" />
            All modules
          </button>

          <div>
            <h2 className="font-serif text-base font-semibold text-[#0F172A] dark:text-white truncate">
              {selectedSubject.name}
            </h2>
            <div className="flex items-center justify-between gap-2 mt-0.5 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
              <span>Level {effectiveDeclaredLevel}/5</span>
              <button
                type="button"
                onClick={() => setEditingLevel(true)}
                className="font-medium text-[#1E3A8A] dark:text-[#60A5FA] hover:underline"
              >
                Change level
              </button>
            </div>
          </div>

          <button
            type="button"
            disabled={creatingSession}
            onClick={() => void handleNewSession()}
            className="w-full px-3 py-2 text-xs font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
          >
            {creatingSession ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
            New session
          </button>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[#E4E7EC] dark:divide-[#222E3F]">
          {moduleSessions.length === 0 ? (
            <p className="p-4 text-xs text-[#64748B] dark:text-[#94A3B8]">
              No sessions for {selectedSubject.name} yet. Click New session to start.
            </p>
          ) : (
            moduleSessions.map((s) => {
              const active = s.id === activeSessionId;
              const archived = s.status === 'archived';
              const displayLabel = s.title?.trim() || formatSessionLabel(s.sessionNumber);
              return (
                <div
                  key={s.id}
                  className={`flex items-start justify-between gap-2 p-3.5 transition-colors ${
                    active ? 'bg-[#EFF6FF] dark:bg-[#1E3A8A]/20' : 'hover:bg-[#F8FAFC] dark:hover:bg-[#1A2433]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (s.id !== activeSessionId) {
                        resetTransientConversationState();
                        setActiveSessionId(s.id);
                      }
                    }}
                    className="flex-1 text-left min-w-0"
                  >
                    <p
                      className={`text-sm font-medium truncate flex items-center gap-1.5 ${
                        active ? 'text-[#1E3A8A] dark:text-[#93C5FD]' : 'text-[#0F172A] dark:text-white'
                      }`}
                    >
                      {archived && <Archive className="w-3 h-3 shrink-0 opacity-70" />}
                      <span className="truncate">{displayLabel}</span>
                    </p>
                    <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                      {archived ? 'Saved summary · Read-only' : 'Active'}
                    </p>
                  </button>
                  {!isDemoPreview && !archived && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteSession(s.id)}
                      aria-label={`Delete ${displayLabel}`}
                      className="p-1 text-[#94A3B8] hover:text-[#B91C1C]"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Center Pane: Conversation */}
      <section className="flex flex-col min-h-[440px] lg:min-h-0 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] overflow-hidden min-w-0">
        {/* Session Header */}
        <div className="px-5 py-3.5 border-b border-[#E4E7EC] dark:border-[#222E3F] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h1 className="font-serif text-lg font-semibold text-[#0F172A] dark:text-white truncate">
                {activeSession
                  ? activeSession.title || formatSessionLabel(activeSession.sessionNumber)
                  : selectedSubject.name}
              </h1>
              {activeSession && (
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                  {isArchived ? 'Archived session (read-only)' : activeSession.mode === 'rag_chat' ? 'Course Q&A' : 'Guided tutor'}
                  {' · '}
                  {activeSession.language === 'fr' ? 'Français' : 'English'}
                </p>
              )}
            </div>

            {activeSession && !isArchived && (
              <div className="flex items-center gap-1.5 shrink-0">
                <select
                  aria-label="Tutor mode"
                  value={activeSession.mode}
                  onChange={(e) =>
                    void handleUpdateSessionOptions({
                      mode: e.target.value as 'tutor' | 'rag_chat',
                    })
                  }
                  className="px-2 py-1 text-[11px] rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
                >
                  <option value="tutor">Guided Tutor</option>
                  <option value="rag_chat">Course Q&amp;A</option>
                </select>
                <select
                  aria-label="Session language"
                  value={activeSession.language === 'fr' ? 'fr' : 'en'}
                  onChange={(e) =>
                    void handleUpdateSessionOptions({
                      language: e.target.value as 'en' | 'fr',
                    })
                  }
                  className="px-2 py-1 text-[11px] rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
                >
                  <option value="en">EN</option>
                  <option value="fr">FR</option>
                </select>
              </div>
            )}

            {!aiConfigured && !isDemoPreview && (
              <span className="text-xs text-[#B45309] dark:text-[#FBBF24] shrink-0">
                AI key missing
              </span>
            )}
          </div>

          {activeSession?.mode === 'tutor' && !isArchived && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
              <span>
                Adaptive Tutor · Method:{' '}
                <strong className="font-semibold text-[#0F172A] dark:text-white">
                  {currentMethodLabel}
                </strong>
                {currentMilestone ? ` · Focus: ${currentMilestone.title}` : ''}
              </span>
              {activeRoadmap && (
                <span className="font-mono tabular-nums text-[#1E3A8A] dark:text-[#93C5FD]">
                  {activeRoadmap.progress.completedVerified}/{activeRoadmap.progress.total} verified
                </span>
              )}
            </div>
          )}
        </div>

        {/* Rollover Notification Banner */}
        {rolloverNotice && (
          <div
            role="status"
            className="mx-5 mt-3 p-3.5 rounded-lg bg-[#EFF6FF] dark:bg-[#172554]/40 border border-[#BFDBFE] dark:border-[#1E3A8A] flex items-start justify-between gap-3 text-xs text-[#1E3A8A] dark:text-[#BFDBFE]"
          >
            <div>
              <p className="font-semibold">{rolloverNotice.title}</p>
              <p className="mt-0.5">{rolloverNotice.message}</p>
              {rolloverNotice.archivedSessionId && (
                <button
                  type="button"
                  onClick={() => setActiveSessionId(rolloverNotice.archivedSessionId!)}
                  className="mt-1.5 font-semibold underline"
                >
                  View saved conversation
                </button>
              )}
            </div>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => setRolloverNotice(null)}
              className="p-0.5 hover:opacity-75"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Archived Read-only Banner */}
        {activeSession && isArchived && (
          <div className="mx-5 mt-3 p-3 rounded-lg bg-[#F8F9FB] dark:bg-[#0C1118] border border-[#E4E7EC] dark:border-[#222E3F] flex flex-wrap items-center justify-between gap-2 text-xs text-[#475569] dark:text-[#CBD5E1]">
            <span>
              This conversation has been summarized and saved as read-only history.
            </span>
            {activeModuleSession && (
              <button
                type="button"
                onClick={() => setActiveSessionId(activeModuleSession.id)}
                className="font-semibold text-[#1E3A8A] dark:text-[#60A5FA] hover:underline"
              >
                Continue active session
              </button>
            )}
          </div>
        )}

        {/* Messages Stream */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-5">
          {loadingSession ? (
            <div className="flex items-center justify-center h-full text-sm text-[#64748B]">
              <Loader2 className="w-4 h-4 animate-spin mr-2" />
              Loading session…
            </div>
          ) : !activeSession ? (
            <div className="flex flex-col items-center justify-center h-full text-center px-6 space-y-3">
              <BookOpen className="w-10 h-10 text-[#94A3B8]" />
              <p className="font-serif text-lg font-medium text-[#0F172A] dark:text-white">
                Ready to study {selectedSubject.name}
              </p>
              <p className="text-sm text-[#64748B] dark:text-[#94A3B8] max-w-sm">
                Start a session to ask questions, walk through your lessons step by step, or practice with guided hints.
              </p>
              <button
                type="button"
                disabled={creatingSession}
                onClick={() => void handleNewSession()}
                className="px-5 py-2.5 text-sm font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] inline-flex items-center gap-2 disabled:opacity-60"
              >
                <Plus className="w-4 h-4" />
                Start Session 1
              </button>
            </div>
          ) : messages.length === 0 ? (
            initError && activeSession ? (
              <div className="flex flex-col items-center justify-center h-full text-center px-6 space-y-3">
                <AlertCircle className="w-6 h-6 text-[#B91C1C] dark:text-[#F87171]" />
                <p className="font-serif text-base font-medium text-[#0F172A] dark:text-white">
                  Could not initialize this session
                </p>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8] max-w-sm">
                  {initError}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={initializingSession}
                    onClick={() => void initializeSession(activeSession.id, false)}
                    className="px-4 py-2 text-xs font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] inline-flex items-center gap-1.5 disabled:opacity-60"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Retry initialization
                  </button>
                  <button
                    type="button"
                    disabled={initializingSession}
                    onClick={() => void initializeSession(activeSession.id, true)}
                    className="px-4 py-2 text-xs font-medium rounded-lg border border-[#CBD5E1] dark:border-[#334155] text-[#0F172A] dark:text-white hover:bg-[#F8FAFC] dark:hover:bg-[#1A2433] disabled:opacity-60"
                  >
                    Continue with basic welcome
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center h-full text-center px-6 space-y-2">
                <Loader2 className="w-5 h-5 animate-spin text-[#1E3A8A] dark:text-[#60A5FA]" />
                <p className="font-serif text-base font-medium text-[#0F172A] dark:text-white">
                  {initializingSession ? 'Preparing your learning path…' : 'Preparing your tutor session…'}
                </p>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8] max-w-sm">
                  Tailoring your opening message for {selectedSubject.name} using your starting level and course files.
                </p>
              </div>
            )
          ) : (
            messages.map((msg) => (
              <div
                key={msg.id}
                className={msg.role === 'student' ? 'flex justify-end' : 'flex flex-col gap-2'}
              >
                {msg.role === 'student' ? (
                  <div className="max-w-[82%] px-4 py-2.5 rounded-xl bg-[#1E3A8A] text-white text-sm leading-relaxed">
                    {msg.content}
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-[#F8F9FB] dark:bg-[#0C1118] border border-[#E4E7EC] dark:border-[#222E3F] space-y-3">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                      <span>
                        {activeSession?.mode === 'rag_chat' ? (
                          <strong className="text-[#0F172A] dark:text-white">Course Q&amp;A</strong>
                        ) : (
                          <strong className="text-[#0F172A] dark:text-white">
                            {METHOD_LABELS[msg.stage] || 'Tutor'}
                          </strong>
                        )}
                        {' · '}
                        {msg.knowledgeOrigin === 'documents'
                          ? 'Grounded in your courses'
                          : msg.knowledgeOrigin === 'mixed'
                            ? 'Courses + general knowledge'
                            : 'General knowledge'}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleReadAloud(msg)}
                        aria-label={speakingMsgId === msg.id ? 'Stop reading' : 'Read tutor message aloud'}
                        className="inline-flex items-center gap-1 hover:text-[#1E3A8A] dark:hover:text-[#60A5FA]"
                      >
                        <Volume2 className="w-3.5 h-3.5" />
                        {speakingMsgId === msg.id ? 'Stop' : 'Listen'}
                      </button>
                    </div>

                    {msg.evaluation && (
                      <div className="p-3 rounded-lg bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] flex items-start gap-2.5 text-xs">
                        {msg.evaluation.verdict === 'correct' ? (
                          <CheckCircle2 className="w-4 h-4 text-[#047857] dark:text-[#34D399] shrink-0 mt-0.5" />
                        ) : (
                          <AlertCircle className="w-4 h-4 text-[#B45309] dark:text-[#FBBF24] shrink-0 mt-0.5" />
                        )}
                        <div>
                          <p className="font-semibold text-[#0F172A] dark:text-white capitalize">
                            Assessment: {msg.evaluation.verdict.replace('_', ' ')}
                          </p>
                          <p className="text-[#475569] dark:text-[#CBD5E1] mt-0.5">
                            {msg.evaluation.feedbackSummary}
                          </p>
                          {msg.evaluation.misconception && (
                            <p className="text-[#B91C1C] dark:text-[#F87171] mt-1">
                              Misconception noted: {msg.evaluation.misconception}
                            </p>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="academic-prose text-[#111827] dark:text-[#E2E8F0]">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
                    </div>

                    {msg.citations.length > 0 && (
                      <div className="pt-2 border-t border-[#E4E7EC] dark:border-[#222E3F] flex flex-wrap gap-2">
                        {msg.citations.map((cite, idx) => (
                          <button
                            key={`${msg.id}-cite-${idx}`}
                            type="button"
                            onClick={() => {
                              setSelectedCitation(cite);
                              setInspectorTab('sources');
                            }}
                            className={`text-xs font-mono px-2 py-1 rounded border transition-colors ${
                              selectedCitation?.chunkId === cite.chunkId
                                ? 'border-[#1E3A8A] bg-[#EFF6FF] text-[#1E3A8A] dark:border-[#60A5FA] dark:bg-[#1E3A8A]/25 dark:text-[#93C5FD]'
                                : 'border-[#CBD5E1] dark:border-[#334155] text-[#475569] dark:text-[#CBD5E1] hover:border-[#1E3A8A]'
                            }`}
                          >
                            [S{idx + 1}] {cite.documentName.slice(0, 22)}{cite.pageNumber ? ` · p.${cite.pageNumber}` : ''}
                          </button>
                        ))}
                      </div>
                    )}

                    {msg.hintText && (
                      <div>
                        <button
                          type="button"
                          onClick={() => setRevealedHints((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))}
                          className="text-xs font-medium text-[#B45309] dark:text-[#FBBF24] inline-flex items-center gap-1 hover:underline"
                        >
                          <Lightbulb className="w-3.5 h-3.5" />
                          {revealedHints[msg.id] ? 'Hide hint' : 'Show hint before solving'}
                        </button>
                        {revealedHints[msg.id] && (
                          <p className="mt-2 p-2.5 rounded-lg bg-[#FFFBEB] dark:bg-[#451A03]/25 border border-[#FDE68A] dark:border-[#78350F] text-xs text-[#92400E] dark:text-[#FDE68A]">
                            {msg.hintText}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))
          )}
          {/* Suggested objective quick-replies when a new tutor session asks for the student's goal */}
          {activeSession?.mode === 'tutor' &&
            !isArchived &&
            activeSession.objectiveStatus === 'pending' &&
            messages.length > 0 &&
            !sending && (
              <div className="pt-1 space-y-2">
                <p className="text-[11px] font-medium text-[#64748B] dark:text-[#94A3B8]">
                  Quick ways to set your goal:
                </p>
                <div className="flex flex-wrap gap-2">
                  {objectiveSuggestions.map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => void sendMessage(item.prompt, false)}
                      className="px-3 py-1.5 rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#131B26] text-xs font-medium text-[#0F172A] dark:text-[#E2E8F0] hover:border-[#1E3A8A] dark:hover:border-[#60A5FA] transition-colors"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          {sending && (
            <div className="flex items-center gap-2 text-xs text-[#64748B]">
              <Loader2 className="w-4 h-4 animate-spin" />
              Preparing next step from your course materials…
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* Error notice */}
        {errorMsg && (
          <div role="alert" className="mx-5 mb-2 p-2.5 rounded-lg bg-[#FEF2F2] dark:bg-[#450A0A]/40 border border-[#FCA5A5] dark:border-[#7F1D1D] text-xs text-[#991B1B] dark:text-[#FCA5A5]">
            {errorMsg}
          </div>
        )}

        {/* Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage(input, false);
          }}
          className="p-4 border-t border-[#E4E7EC] dark:border-[#222E3F] bg-[#F8F9FB] dark:bg-[#0C1118] space-y-2.5"
        >
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={!activeSession || isArchived || sending}
              placeholder={
                isArchived
                  ? 'Archived session is read-only'
                  : activeSession
                    ? 'Type your answer, reasoning, or question…'
                    : 'Start a session to begin…'
              }
              className="min-w-0 flex-1 px-3.5 py-2.5 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#131B26] text-[#0F172A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1E3A8A] disabled:opacity-60"
            />
            <button
              type="button"
              onClick={() => void toggleRecording()}
              disabled={!activeSession || isArchived || transcribing}
              aria-label={recording ? 'Stop voice recording' : 'Record voice question'}
              className={`p-2.5 rounded-lg border transition-colors shrink-0 disabled:opacity-50 ${
                recording
                  ? 'bg-[#DC2626] border-[#DC2626] text-white'
                  : 'border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#131B26] text-[#475569] dark:text-[#CBD5E1] hover:text-[#1E3A8A]'
              }`}
            >
              {transcribing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : recording ? (
                <Square className="w-4 h-4" />
              ) : (
                <Mic className="w-4 h-4" />
              )}
            </button>
            <button
              type="submit"
              disabled={!activeSession || isArchived || sending || !input.trim()}
              aria-label="Send message"
              className="px-4 py-2.5 text-sm font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Send className="w-4 h-4" />
              Send
            </button>
          </div>
          {activeSession?.mode === 'tutor' && !isArchived && (
            <div className="flex items-center justify-between text-xs text-[#64748B] dark:text-[#94A3B8]">
              <span>Active reasoning mode — hints precede full solutions</span>
              <button
                type="button"
                disabled={sending}
                onClick={() => void sendMessage(input.trim() || 'Can you give me a hint for this step?', true)}
                className="font-medium text-[#B45309] dark:text-[#FBBF24] hover:underline inline-flex items-center gap-1"
              >
                <Lightbulb className="w-3.5 h-3.5" />
                Request hint
              </button>
            </div>
          )}
        </form>
      </section>

      {/* Right Pane: Learning Roadmap & Sources Inspector */}
      <aside className="flex flex-col rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] overflow-hidden min-w-0">
        <div className="px-4 pt-3 border-b border-[#E4E7EC] dark:border-[#222E3F] flex items-center gap-5">
          <button
            type="button"
            onClick={() => setInspectorTab('roadmap')}
            className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
              inspectorTab === 'roadmap'
                ? 'border-[#1E3A8A] text-[#1E3A8A] dark:border-[#60A5FA] dark:text-[#60A5FA]'
                : 'border-transparent text-[#64748B] hover:text-[#0F172A] dark:hover:text-white'
            }`}
          >
            Learning Roadmap
          </button>
          <button
            type="button"
            onClick={() => setInspectorTab('sources')}
            className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
              inspectorTab === 'sources'
                ? 'border-[#1E3A8A] text-[#1E3A8A] dark:border-[#60A5FA] dark:text-[#60A5FA]'
                : 'border-transparent text-[#64748B] hover:text-[#0F172A] dark:hover:text-white'
            }`}
          >
            Sources
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {inspectorTab === 'sources' ? (
            selectedCitation ? (
              <div className="space-y-4">
                <div>
                  <p className="text-xs font-mono text-[#1E3A8A] dark:text-[#60A5FA] mb-1">
                    {selectedCitation.docType.toUpperCase()} · {selectedCitation.pageNumber ? `Page ${selectedCitation.pageNumber}` : 'Section'}
                  </p>
                  <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white [overflow-wrap:anywhere]">
                    {selectedCitation.documentName}
                  </h3>
                  {selectedCitation.sectionTitle && (
                    <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1">
                      {selectedCitation.sectionTitle}
                    </p>
                  )}
                </div>
                <div className="p-3.5 rounded-lg bg-[#F8F9FB] dark:bg-[#0C1118] border border-[#E4E7EC] dark:border-[#222E3F] text-sm text-[#1E293B] dark:text-[#E2E8F0] leading-relaxed">
                  “{selectedCitation.excerpt}”
                </div>
                <p className="text-xs font-mono tabular-nums text-[#64748B] dark:text-[#94A3B8]">
                  Retrieval relevance: {Math.round(selectedCitation.relevanceScore * 100)}%
                </p>
              </div>
            ) : (
              <p className="text-xs text-[#64748B] dark:text-[#94A3B8] leading-relaxed">
                Click any [S#] citation in the conversation to inspect the exact source passage, document name, and page number.
              </p>
            )
          ) : (
            <div className="space-y-4 text-xs">
              {/* Declared starting level (compact, user-controlled) */}
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#E4E7EC] dark:border-[#222E3F]">
                <span className="text-[#475569] dark:text-[#CBD5E1]">
                  Level <strong className="text-[#0F172A] dark:text-white">{effectiveDeclaredLevel}/5</strong>
                  {declaredLabel ? ` · ${declaredLabel}` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => setEditingLevel(true)}
                  className="text-[11px] font-medium text-[#1E3A8A] dark:text-[#60A5FA] hover:underline shrink-0"
                >
                  Change
                </button>
              </div>

              {activeRoadmap ? (
                <>
                  {/* Objective Header + Change Goal */}
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-[11px] font-medium text-[#64748B] dark:text-[#94A3B8] flex items-center gap-1">
                          <Target className="w-3 h-3" />
                          Your goal
                        </p>
                        <p className="font-semibold text-[#0F172A] dark:text-white mt-0.5 leading-snug">
                          {activeRoadmap.objective}
                        </p>
                      </div>
                      {!isArchived && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingGoal((prev) => !prev);
                            setGoalDraft(activeRoadmap.objective);
                          }}
                          className="text-[11px] font-medium text-[#1E3A8A] dark:text-[#60A5FA] hover:underline shrink-0"
                        >
                          {editingGoal ? 'Cancel' : 'Change'}
                        </button>
                      )}
                    </div>

                    {editingGoal && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleSaveLearningGoal(goalDraft);
                        }}
                        className="space-y-2 pt-1"
                      >
                        <input
                          value={goalDraft}
                          onChange={(e) => setGoalDraft(e.target.value)}
                          placeholder="e.g., Prepare for next week's exam"
                          className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
                        />
                        <button
                          type="submit"
                          disabled={savingGoal || !goalDraft.trim()}
                          className="w-full px-3 py-1.5 text-xs font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] disabled:opacity-50"
                        >
                          {savingGoal ? 'Updating roadmap…' : 'Update roadmap'}
                        </button>
                      </form>
                    )}

                    {/* Honest progress bar (verified separate from familiar/skipped) */}
                    <div className="pt-1 space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] text-[#475569] dark:text-[#CBD5E1]">
                        <span>
                          <strong className="font-mono tabular-nums text-[#047857] dark:text-[#34D399]">
                            {activeRoadmap.progress.completedVerified}/{activeRoadmap.progress.total}
                          </strong>{' '}
                          verified complete
                        </span>
                        <span className="font-mono tabular-nums">
                          {activeRoadmap.progress.verifiedPercent}%
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-[#E4E7EC] dark:bg-[#222E3F] overflow-hidden flex">
                        <div
                          className="h-full bg-[#047857] dark:bg-[#34D399] transition-all"
                          style={{ width: `${activeRoadmap.progress.verifiedPercent}%` }}
                        />
                        {(activeRoadmap.progress.alreadyFamiliar > 0 || activeRoadmap.progress.skippedByStudent > 0) && (
                          <div
                            className="h-full bg-[#94A3B8] dark:bg-[#475569] transition-all"
                            style={{
                              width: `${Math.max(0, activeRoadmap.progress.coveredPercent - activeRoadmap.progress.verifiedPercent)}%`,
                            }}
                          />
                        )}
                      </div>
                      {(activeRoadmap.progress.alreadyFamiliar > 0 ||
                        activeRoadmap.progress.skippedByStudent > 0 ||
                        activeRoadmap.progress.needsReview > 0) && (
                        <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                          {[
                            activeRoadmap.progress.alreadyFamiliar > 0
                              ? `${activeRoadmap.progress.alreadyFamiliar} familiar (untested)`
                              : '',
                            activeRoadmap.progress.skippedByStudent > 0
                              ? `${activeRoadmap.progress.skippedByStudent} skipped`
                              : '',
                            activeRoadmap.progress.needsReview > 0
                              ? `${activeRoadmap.progress.needsReview} to review`
                              : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Next Recommended Action + Continue */}
                  {activeRoadmap.nextRecommendedAction && (
                    <div className="p-3 rounded-lg bg-[#EFF6FF] dark:bg-[#172554]/35 border border-[#BFDBFE] dark:border-[#1E3A8A] space-y-2">
                      <div>
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-[#1E3A8A] dark:text-[#93C5FD]">
                          Next step
                        </p>
                        <p className="mt-1 text-[#0F172A] dark:text-[#E2E8F0] leading-relaxed">
                          {activeRoadmap.nextRecommendedAction}
                        </p>
                      </div>
                      {!isArchived && activeSession && (
                        <button
                          type="button"
                          disabled={advancingRoadmap || sending}
                          onClick={() => void handleContinueRoadmap()}
                          className="w-full px-3 py-1.5 rounded-lg bg-[#1E3A8A] text-white text-[11px] font-medium hover:bg-[#172E6E] inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                        >
                          {advancingRoadmap ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <ArrowRight className="w-3 h-3" />
                          )}
                          Continue
                        </button>
                      )}
                    </div>
                  )}

                  {activeRoadmap.sourceLimitationNote && (
                    <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] italic">
                      {activeRoadmap.sourceLimitationNote}
                    </p>
                  )}

                  {/* Milestones List */}
                  <div className="space-y-2">
                    {activeRoadmap.milestones.map((m) => {
                      const expanded = expandedMilestoneId === m.id;
                      const isCurrent = m.id === activeRoadmap.currentMilestoneId || m.status === 'in_progress';
                      const meta = MILESTONE_STATUS_META[m.status as RoadmapMilestoneStatus] || MILESTONE_STATUS_META.upcoming;
                      const busy = updatingMilestoneId === m.id;

                      return (
                        <div
                          key={m.id}
                          className={`rounded-lg border transition-colors ${
                            isCurrent
                              ? 'border-[#1E3A8A] dark:border-[#60A5FA] bg-[#F8FAFC] dark:bg-[#0C1118]'
                              : 'border-[#E4E7EC] dark:border-[#222E3F] bg-white dark:bg-[#131B26]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => setExpandedMilestoneId(expanded ? null : m.id)}
                            className="w-full p-2.5 text-left flex items-start justify-between gap-2"
                          >
                            <div className="flex items-start gap-2 min-w-0">
                              <span className="mt-0.5 shrink-0">
                                {m.status === 'completed' ? (
                                  <CheckCircle2 className="w-3.5 h-3.5 text-[#047857] dark:text-[#34D399]" />
                                ) : m.status === 'needs_review' ? (
                                  <AlertCircle className="w-3.5 h-3.5 text-[#B45309] dark:text-[#FBBF24]" />
                                ) : m.status === 'skipped_by_student' ? (
                                  <SkipForward className="w-3.5 h-3.5 text-[#64748B]" />
                                ) : (
                                  <Circle
                                    className={`w-3.5 h-3.5 ${
                                      isCurrent ? 'text-[#1E3A8A] dark:text-[#60A5FA] fill-[#1E3A8A]/15' : 'text-[#94A3B8]'
                                    }`}
                                  />
                                )}
                              </span>
                              <div className="min-w-0">
                                <p className="font-medium text-[#0F172A] dark:text-white leading-snug">
                                  {m.title}
                                </p>
                                <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                                  {meta.label}
                                </p>
                              </div>
                            </div>
                            {expanded ? (
                              <ChevronUp className="w-3.5 h-3.5 text-[#94A3B8] shrink-0 mt-0.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5 text-[#94A3B8] shrink-0 mt-0.5" />
                            )}
                          </button>

                          {expanded && (
                            <div className="px-3 pb-3 pt-1 border-t border-[#E4E7EC] dark:border-[#222E3F] space-y-2.5 text-[11px]">
                              <p className="text-[#475569] dark:text-[#CBD5E1] leading-relaxed">
                                {m.description}
                              </p>
                              {m.masteryEvidenceNote && (
                                <p className="text-[#64748B] dark:text-[#94A3B8]">
                                  {m.masteryEvidenceNote}
                                </p>
                              )}
                              {m.documentRefs.length > 0 && (
                                <p className="text-[#64748B] dark:text-[#94A3B8]">
                                  Sources: {m.documentRefs.map((d) => d.documentName).join(', ')}
                                </p>
                              )}
                              {typeof m.evidenceCount === 'number' && m.evidenceCount > 0 && (
                                <p className="text-[11px] font-mono tabular-nums text-[#475569] dark:text-[#CBD5E1]">
                                  Checks: {m.correctCount ?? 0}/{m.evidenceCount} verified correct
                                </p>
                              )}
                              {!isArchived && (
                                <div className="flex flex-wrap gap-1.5 pt-1">
                                  <button
                                    type="button"
                                    disabled={busy || sending}
                                    onClick={() => {
                                      void (async () => {
                                        if (m.status !== 'in_progress') {
                                          await handleUpdateMilestoneStatus(m.id, 'in_progress');
                                        }
                                        if (activeSession && !isDemoPreview) {
                                          void sendMessage(`Let's start working on "${m.title}".`, false);
                                        }
                                      })();
                                    }}
                                    className="px-2 py-1 rounded border border-[#1E3A8A] bg-[#EFF6FF] dark:bg-[#1E3A8A]/25 font-medium text-[#1E3A8A] dark:text-[#93C5FD] hover:opacity-90"
                                  >
                                    Start this topic
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy || sending}
                                    onClick={() => {
                                      void (async () => {
                                        if (m.status !== 'in_progress') {
                                          await handleUpdateMilestoneStatus(m.id, 'in_progress');
                                        }
                                        if (activeSession && !isDemoPreview) {
                                          void sendMessage(
                                            `Give me a quick diagnostic question to test my understanding of "${m.title}".`,
                                            false,
                                          );
                                        }
                                      })();
                                    }}
                                    className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] font-medium text-[#0F172A] dark:text-white hover:bg-[#F1F5F9] dark:hover:bg-[#1E293B]"
                                  >
                                    Test me quickly
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy || sending}
                                    onClick={() => {
                                      if (activeSession && !isDemoPreview) {
                                        void sendMessage(
                                          `Give me a practical exercise to practice "${m.title}" step by step.`,
                                          false,
                                        );
                                      }
                                    }}
                                    className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] text-[#0F172A] dark:text-white hover:bg-[#F1F5F9] dark:hover:bg-[#1E293B]"
                                  >
                                    Practice more
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy || sending}
                                    onClick={() => {
                                      if (activeSession && !isDemoPreview) {
                                        void sendMessage(
                                          `Let's go deeper on "${m.title}" with harder applications or edge cases.`,
                                          false,
                                        );
                                      }
                                    }}
                                    className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] text-[#0F172A] dark:text-white hover:bg-[#F1F5F9] dark:hover:bg-[#1E293B]"
                                  >
                                    Go deeper
                                  </button>
                                  {m.status !== 'completed' && m.status !== 'already_familiar' && (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleUpdateMilestoneStatus(m.id, 'already_familiar')}
                                      className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] text-[#475569] dark:text-[#CBD5E1] hover:bg-[#F1F5F9] dark:hover:bg-[#1E293B]"
                                    >
                                      I already know this
                                    </button>
                                  )}
                                  {m.status !== 'completed' && m.status !== 'skipped_by_student' && (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleUpdateMilestoneStatus(m.id, 'skipped_by_student')}
                                      className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] text-[#64748B] hover:bg-[#F1F5F9] dark:hover:bg-[#1E293B]"
                                    >
                                      Skip
                                    </button>
                                  )}
                                  {m.status !== 'needs_review' && (
                                    <button
                                      type="button"
                                      disabled={busy || sending}
                                      onClick={() => {
                                        void (async () => {
                                          await handleUpdateMilestoneStatus(m.id, 'needs_review');
                                          if (activeSession && !isDemoPreview) {
                                            void sendMessage(`Let's review "${m.title}" again.`, false);
                                          }
                                        })();
                                      }}
                                      className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] text-[#B45309] dark:text-[#FBBF24] hover:bg-[#FFFBEB] dark:hover:bg-[#451A03]/30 inline-flex items-center gap-1"
                                    >
                                      <RotateCcw className="w-3 h-3" />
                                      Review this
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              ) : (
                <div className="space-y-3">
                  <p className="font-medium text-[#0F172A] dark:text-white">
                    No roadmap yet for {selectedSubject.name}
                  </p>
                  <p className="text-[#64748B] dark:text-[#94A3B8] leading-relaxed">
                    Tell your tutor what you want to achieve in the chat, or set a goal here to build a personalized learning plan from your course files.
                  </p>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSaveLearningGoal(goalDraft);
                    }}
                    className="space-y-2"
                  >
                    <input
                      value={goalDraft}
                      onChange={(e) => setGoalDraft(e.target.value)}
                      placeholder="e.g., Review Chapter 2 and practice exercises"
                      className="w-full px-2.5 py-2 text-xs rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
                    />
                    <button
                      type="submit"
                      disabled={savingGoal || !goalDraft.trim()}
                      className="w-full px-3 py-2 text-xs font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] disabled:opacity-50"
                    >
                      {savingGoal ? 'Building roadmap…' : 'Create roadmap'}
                    </button>
                  </form>
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
