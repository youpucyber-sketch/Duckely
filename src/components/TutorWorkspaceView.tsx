import { useEffect, useRef, useState, type FormEvent } from 'react';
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
} from 'lucide-react';
import type { CitationRef } from '../db/schema.ts';
import type {
  LearningProfileRecord,
  SubjectRecord,
  TutorMessageRecord,
  TutorSessionRecord,
} from '../shared/sampleWorkspace.ts';
import { LEARNING_STAGES } from '../utils/mastery.ts';
import { authFetch } from '../lib/firebase.ts';

interface TutorWorkspaceViewProps {
  isDemoPreview: boolean;
  aiConfigured: boolean;
  subjects: SubjectRecord[];
  sessions: TutorSessionRecord[];
  learningProfiles?: LearningProfileRecord[];
  initialSubjectId: number | null;
  onRefresh: () => Promise<void>;
}

export function TutorWorkspaceView({
  isDemoPreview,
  aiConfigured,
  subjects,
  sessions,
  learningProfiles = [],
  initialSubjectId,
  onRefresh,
}: TutorWorkspaceViewProps) {
  const [selectedModuleFilter, setSelectedModuleFilter] = useState<string>(
    initialSubjectId ? String(initialSubjectId) : subjects[0]?.id ? String(subjects[0].id) : '',
  );
  const filteredSessions = selectedModuleFilter
    ? sessions.filter((s) => String(s.subjectId ?? '') === selectedModuleFilter)
    : sessions;

  const [activeSessionId, setActiveSessionId] = useState<number | null>(
    filteredSessions[0]?.id ?? sessions[0]?.id ?? null,
  );
  const [activeSession, setActiveSession] = useState<TutorSessionRecord | null>(
    filteredSessions[0] ?? sessions[0] ?? null,
  );
  const [activeProfile, setActiveProfile] = useState<LearningProfileRecord | null>(null);
  const [inspectorTab, setInspectorTab] = useState<'sources' | 'memory'>('sources');
  const [messages, setMessages] = useState<TutorMessageRecord[]>(
    filteredSessions[0]?.messages ?? sessions[0]?.messages ?? [],
  );
  const [loadingSession, setLoadingSession] = useState(false);

  const [newTitle, setNewTitle] = useState('');
  const [newMode, setNewMode] = useState<'tutor' | 'rag_chat'>('tutor');
  const [newSubjectId, setNewSubjectId] = useState<string>(
    initialSubjectId ? String(initialSubjectId) : subjects[0]?.id ? String(subjects[0].id) : '',
  );
  const [newDifficulty, setNewDifficulty] = useState<'beginner' | 'intermediate' | 'exam_ready'>('beginner');
  const [newLang, setNewLang] = useState<'en' | 'fr'>('en');
  const [showComposer, setShowComposer] = useState(false);

  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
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

  useEffect(() => {
    if (initialSubjectId) {
      setNewSubjectId(String(initialSubjectId));
      setSelectedModuleFilter(String(initialSubjectId));
    }
  }, [initialSubjectId]);

  useEffect(() => {
    if (!activeSessionId && sessions.length > 0) {
      setActiveSessionId(sessions[0].id);
    }
  }, [sessions, activeSessionId]);

  useEffect(() => {
    if (!activeSessionId) {
      setActiveSession(null);
      setMessages([]);
      setActiveProfile(null);
      return;
    }
    if (isDemoPreview) {
      const found = sessions.find((s) => s.id === activeSessionId) ?? sessions[0] ?? null;
      setActiveSession(found);
      setMessages(found?.messages ?? []);
      setActiveProfile(
        found?.subjectId
          ? learningProfiles.find((p) => p.subjectId === found.subjectId) ?? null
          : null,
      );
      const lastCited = [...(found?.messages ?? [])].reverse().find((m) => m.citations.length > 0)?.citations[0] ?? null;
      setSelectedCitation(lastCited);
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
          const msgs: TutorMessageRecord[] = data.session.messages || [];
          const lastCited = [...msgs].reverse().find((m) => m.citations.length > 0)?.citations[0] ?? null;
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
  }, [activeSessionId, isDemoPreview, sessions, learningProfiles]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, sending]);

  const handleCreateSession = async (e: FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    setErrorMsg(null);

    if (isDemoPreview) {
      setErrorMsg('Sign in with Google to start live AI tutoring sessions grounded in your uploaded courses.');
      return;
    }

    try {
      const res = await authFetch('/api/tutor/sessions', {
        method: 'POST',
        body: JSON.stringify({
          title: newTitle.trim(),
          mode: newMode,
          subjectId: newSubjectId ? Number(newSubjectId) : null,
          difficulty: newDifficulty,
          language: newLang,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not create session.');
      setNewTitle('');
      setShowComposer(false);
      await onRefresh();
      setActiveSessionId(data.session.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not create session.');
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
    if (!clean || !activeSession) return;
    setErrorMsg(null);

    if (isDemoPreview) {
      setErrorMsg('Sample preview is read-only for AI generation. Sign in with Google to run live grounded tutoring turns.');
      return;
    }

    setSending(true);
    try {
      const res = await authFetch(`/api/tutor/sessions/${activeSession.id}/message`, {
        method: 'POST',
        body: JSON.stringify({ message: clean, requestHint, language: newLang }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Tutor request failed.');
      setMessages((prev) => [...prev, data.studentMessage, data.tutorMessage]);
      setActiveSession(data.session);
      if (data.learningProfile) setActiveProfile(data.learningProfile);
      if (data.tutorMessage?.citations?.length > 0) {
        setSelectedCitation(data.tutorMessage.citations[0]);
      }
      setInput('');
      await onRefresh();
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

  const currentStageIndex = LEARNING_STAGES.findIndex((s) => s.key === (activeSession?.learningStage || 'diagnose'));

  return (
    <div className="h-[calc(100vh-112px)] min-h-[600px] grid grid-cols-1 lg:grid-cols-[230px_minmax(0,1fr)_275px] gap-4">
      {/* Left Pane: Sessions List */}
      <aside className="flex flex-col rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] overflow-hidden">
        <div className="p-4 border-b border-[#E4E7EC] dark:border-[#222E3F] space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-serif text-base font-semibold text-[#0F172A] dark:text-white">
              Sessions
            </h2>
            <button
              type="button"
              onClick={() => setShowComposer((p) => !p)}
              aria-label="New tutoring session"
              className="px-2.5 py-1.5 text-xs font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] inline-flex items-center gap-1 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              New
            </button>
          </div>
          <div>
            <label htmlFor="tutor-module-filter" className="block text-[11px] font-medium text-[#64748B] dark:text-[#94A3B8] mb-1">
              Module
            </label>
            <select
              id="tutor-module-filter"
              value={selectedModuleFilter}
              onChange={(e) => {
                setSelectedModuleFilter(e.target.value);
                setNewSubjectId(e.target.value);
              }}
              className="w-full px-2.5 py-1.5 text-xs rounded-md border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
            >
              <option value="">All modules</option>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {showComposer && (
          <form onSubmit={handleCreateSession} className="p-3.5 border-b border-[#E4E7EC] dark:border-[#222E3F] bg-[#F8F9FB] dark:bg-[#0C1118] space-y-2.5">
            <input
              required
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Topic or concept to master…"
              className="w-full px-2.5 py-1.5 text-xs rounded-md border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#131B26] text-[#0F172A] dark:text-white"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                aria-label="Session mode"
                value={newMode}
                onChange={(e) => setNewMode(e.target.value as 'tutor' | 'rag_chat')}
                className="px-2 py-1.5 text-xs rounded-md border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#131B26] text-[#0F172A] dark:text-white"
              >
                <option value="tutor">Guided Tutor</option>
                <option value="rag_chat">Course Q&amp;A</option>
              </select>
              <select
                aria-label="Difficulty level"
                value={newDifficulty}
                onChange={(e) => setNewDifficulty(e.target.value as 'beginner' | 'intermediate' | 'exam_ready')}
                className="px-2 py-1.5 text-xs rounded-md border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#131B26] text-[#0F172A] dark:text-white"
              >
                <option value="beginner">Beginner</option>
                <option value="intermediate">Intermediate</option>
                <option value="exam_ready">Exam ready</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <select
                aria-label="Subject"
                value={newSubjectId}
                onChange={(e) => setNewSubjectId(e.target.value)}
                className="px-2 py-1.5 text-xs rounded-md border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#131B26] text-[#0F172A] dark:text-white"
              >
                <option value="">All docs</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <select
                aria-label="Language"
                value={newLang}
                onChange={(e) => setNewLang(e.target.value as 'en' | 'fr')}
                className="px-2 py-1.5 text-xs rounded-md border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#131B26] text-[#0F172A] dark:text-white"
              >
                <option value="en">English</option>
                <option value="fr">Français</option>
              </select>
            </div>
            <button
              type="submit"
              className="w-full py-1.5 text-xs font-medium rounded-md bg-[#1E3A8A] text-white hover:bg-[#172E6E]"
            >
              Start session
            </button>
          </form>
        )}

        <div className="flex-1 overflow-y-auto divide-y divide-[#E4E7EC] dark:divide-[#222E3F]">
          {filteredSessions.length === 0 ? (
            <p className="p-4 text-xs text-[#64748B] dark:text-[#94A3B8]">
              {selectedModuleFilter
                ? 'No sessions for this module yet. Click New to start studying it.'
                : 'Create a session to learn a concept step by step or ask cited questions about your courses.'}
            </p>
          ) : (
            filteredSessions.map((s) => {
              const active = s.id === activeSessionId;
              return (
                <div
                  key={s.id}
                  className={`flex items-start justify-between gap-2 p-3.5 transition-colors ${
                    active ? 'bg-[#EFF6FF] dark:bg-[#1E3A8A]/20' : 'hover:bg-[#F8FAFC] dark:hover:bg-[#1A2433]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setActiveSessionId(s.id)}
                    className="flex-1 text-left min-w-0"
                  >
                    <p className={`text-sm font-medium truncate ${active ? 'text-[#1E3A8A] dark:text-[#93C5FD]' : 'text-[#0F172A] dark:text-white'}`}>
                      {s.title}
                    </p>
                    <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                      {s.mode === 'rag_chat' ? 'Q&A' : 'Tutor'} · {s.learningStage} · {s.difficulty.replace('_', ' ')}
                    </p>
                  </button>
                  {!isDemoPreview && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteSession(s.id)}
                      aria-label={`Delete session ${s.title}`}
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

      {/* Center Pane: Structured Learning Loop & Chat */}
      <section className="flex flex-col rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] overflow-hidden min-w-0">
        {/* Session Header + Pedagogical Loop Bar */}
        <div className="px-5 py-3.5 border-b border-[#E4E7EC] dark:border-[#222E3F] space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h1 className="font-serif text-lg font-semibold text-[#0F172A] dark:text-white truncate">
                {activeSession ? activeSession.title : 'AI Personal Tutor'}
              </h1>
              {activeSession && (
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                  {activeSession.mode === 'rag_chat' ? 'Source-grounded Q&A' : 'Guided pedagogical loop'} · {activeSession.difficulty.replace('_', ' ')} · {activeSession.language === 'fr' ? 'Français' : 'English'}
                </p>
              )}
            </div>
            {!aiConfigured && !isDemoPreview && (
              <span className="text-xs text-[#B45309] dark:text-[#FBBF24] shrink-0">
                AI key missing
              </span>
            )}
          </div>

          {activeSession?.mode === 'tutor' && (
            <div className="flex flex-wrap items-center gap-1" aria-label="Learning loop progress">
              {LEARNING_STAGES.map((stage, idx) => {
                const isCurrent = idx === currentStageIndex;
                const isDone = idx < currentStageIndex;
                return (
                  <span
                    key={stage.key}
                    className={`text-[11px] whitespace-nowrap shrink-0 px-1.5 py-0.5 rounded ${
                      isCurrent
                        ? 'font-semibold bg-[#1E3A8A] text-white dark:bg-[#2563EB]'
                        : isDone
                          ? 'text-[#047857] dark:text-[#34D399] font-medium'
                          : 'text-[#64748B] dark:text-[#94A3B8]'
                    }`}
                  >
                    {stage.shortLabel}
                  </span>
                );
              })}
            </div>
          )}
        </div>

        {/* Messages Stream */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-5">
          {loadingSession ? (
            <div className="flex items-center justify-center h-full text-sm text-[#64748B]">
              <Loader2 className="w-4 h-4 animate-spin mr-2" />
              Loading session…
            </div>
          ) : !activeSession ? (
            <div className="flex flex-col items-center justify-center h-full text-center px-6">
              <BookOpen className="w-10 h-10 text-[#94A3B8] mb-3" />
              <p className="font-serif text-lg font-medium text-[#0F172A] dark:text-white mb-1">
                Start a progressive tutoring session
              </p>
              <p className="text-sm text-[#64748B] dark:text-[#94A3B8] max-w-sm">
                Pick a concept from your uploaded courses. Your tutor will check prerequisites, explain one idea at a time, give hints before solutions, and verify mastery.
              </p>
            </div>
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
                        Stage: <strong className="text-[#0F172A] dark:text-white">{msg.stage}</strong>
                        {' · '}
                        {msg.knowledgeOrigin === 'documents'
                          ? 'Grounded in your courses'
                          : msg.knowledgeOrigin === 'mixed'
                            ? 'Courses + supplementary general knowledge'
                            : 'General knowledge (limited course match)'}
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

                    {/* Citations row */}
                    {msg.citations.length > 0 && (
                      <div className="pt-2 border-t border-[#E4E7EC] dark:border-[#222E3F] flex flex-wrap gap-2">
                        {msg.citations.map((cite, idx) => (
                          <button
                            key={`${msg.id}-cite-${idx}`}
                            type="button"
                            onClick={() => setSelectedCitation(cite)}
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

                    {/* Hint before solution disclosure */}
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
          {sending && (
            <div className="flex items-center gap-2 text-xs text-[#64748B]">
              <Loader2 className="w-4 h-4 animate-spin" />
              Retrieving course passages and preparing next tutoring step…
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
              disabled={!activeSession || sending}
              placeholder={
                activeSession
                  ? 'Type your answer, reasoning, or question…'
                  : 'Select or create a session to begin…'
              }
              className="flex-1 px-3.5 py-2.5 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#131B26] text-[#0F172A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1E3A8A] disabled:opacity-60"
            />
            <button
              type="button"
              onClick={() => void toggleRecording()}
              disabled={!activeSession || transcribing}
              aria-label={recording ? 'Stop voice recording' : 'Record voice question'}
              className={`p-2.5 rounded-lg border transition-colors shrink-0 ${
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
              disabled={!activeSession || sending || !input.trim()}
              aria-label="Send message"
              className="px-4 py-2.5 text-sm font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Send className="w-4 h-4" />
              Send
            </button>
          </div>
          {activeSession?.mode === 'tutor' && (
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

      {/* Right Pane: Sources & 3-Layer Memory Inspector */}
      <aside className="flex flex-col rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] overflow-hidden min-w-0">
        <div className="px-4 pt-3 border-b border-[#E4E7EC] dark:border-[#222E3F] flex items-center gap-5">
          <button
            type="button"
            onClick={() => setInspectorTab('sources')}
            className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors ${
              inspectorTab === 'sources'
                ? 'border-[#1E3A8A] text-[#1E3A8A] dark:border-[#60A5FA] dark:text-[#60A5FA]'
                : 'border-transparent text-[#64748B] hover:text-[#0F172A] dark:hover:text-white'
            }`}
          >
            Sources
          </button>
          <button
            type="button"
            onClick={() => setInspectorTab('memory')}
            className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors ${
              inspectorTab === 'memory'
                ? 'border-[#1E3A8A] text-[#1E3A8A] dark:border-[#60A5FA] dark:text-[#60A5FA]'
                : 'border-transparent text-[#64748B] hover:text-[#0F172A] dark:hover:text-white'
            }`}
          >
            Memory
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
            <div className="space-y-5 text-xs">
              <div>
                <h3 className="font-semibold text-[#0F172A] dark:text-white mb-2">
                  Session memory (Layer 2)
                </h3>
                {activeSession?.sessionMemory ? (
                  <div className="space-y-3 text-[#475569] dark:text-[#CBD5E1]">
                    <div>
                      <p className="font-medium text-[#0F172A] dark:text-white">Demonstrated understood</p>
                      <p className="mt-0.5">{activeSession.sessionMemory.understoodConcepts.join(', ') || 'None confirmed yet'}</p>
                    </div>
                    <div>
                      <p className="font-medium text-[#0F172A] dark:text-white">Needs attention</p>
                      <p className="mt-0.5">{activeSession.sessionMemory.difficulties.join(', ') || 'None noted yet'}</p>
                    </div>
                    {activeSession.sessionMemory.nextAction && (
                      <div>
                        <p className="font-medium text-[#0F172A] dark:text-white">Next step</p>
                        <p className="mt-0.5">{activeSession.sessionMemory.nextAction}</p>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-[#64748B] dark:text-[#94A3B8]">
                    Structured summary updates automatically after longer exchanges while keeping full chat history intact.
                  </p>
                )}
              </div>

              <div className="pt-4 border-t border-[#E4E7EC] dark:border-[#222E3F]">
                <h3 className="font-semibold text-[#0F172A] dark:text-white mb-2">
                  Module learning profile (Layer 3)
                </h3>
                {activeProfile ? (
                  <div className="space-y-3 text-[#475569] dark:text-[#CBD5E1]">
                    <div>
                      <p className="font-medium text-[#0F172A] dark:text-white">Confirmed strengths</p>
                      <p className="mt-0.5">{activeProfile.understoodTopics.join(', ') || 'None confirmed yet'}</p>
                    </div>
                    <div>
                      <p className="font-medium text-[#0F172A] dark:text-white">Recurring difficulties</p>
                      <p className="mt-0.5">{activeProfile.difficulties.join(', ') || 'None recorded'}</p>
                    </div>
                    {activeProfile.nextAction && (
                      <div>
                        <p className="font-medium text-[#0F172A] dark:text-white">Recommended focus</p>
                        <p className="mt-0.5">{activeProfile.nextAction}</p>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-[#64748B] dark:text-[#94A3B8]">
                    Built from your actual answers and quizzes inside this module.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
