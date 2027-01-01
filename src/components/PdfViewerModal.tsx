import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  FolderInput,
  Loader2,
  Pencil,
  RefreshCw,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
  Check,
} from 'lucide-react';
import type { DocumentReviewState, DocumentSection } from '../db/schema.ts';
import type { DocumentRecord, SubjectRecord } from '../shared/sampleWorkspace.ts';
import { authFetch } from '../lib/firebase.ts';
import {
  formatDocCategoryLabel,
  isClientClassificationOutdated,
  shouldShowDocumentWarning,
} from '../utils/documentReview.ts';

interface PdfViewerModalProps {
  doc: DocumentRecord;
  isDemoPreview: boolean;
  subjects: SubjectRecord[];
  onClose: () => void;
  onUpdate: (docId: number, patch: {
    displayTitle?: string;
    subjectId?: number | null;
    section?: DocumentSection;
    classificationNeedsReview?: boolean;
    reviewState?: DocumentReviewState;
  }) => Promise<void>;
  onDelete: (docId: number) => Promise<void>;
  onReclassify: (docId: number) => Promise<void>;
}

const OUTCOME_LABELS: Record<string, string> = {
  relevant: 'Relevant',
  uncertain: 'Uncertain',
  possible_mismatch: 'Possible mismatch',
  insufficient_content: 'Insufficient readable content',
};

export function PdfViewerModal({
  doc,
  isDemoPreview,
  subjects,
  onClose,
  onUpdate,
  onDelete,
  onReclassify,
}: PdfViewerModalProps) {
  const isPdf = doc.mimeType === 'application/pdf' || doc.originalFilename.toLowerCase().endsWith('.pdf');
  const [viewMode, setViewMode] = useState<'pdf' | 'text'>(
    isPdf && doc.hasOriginalFile && !isDemoPreview ? 'pdf' : 'text',
  );

  // PDF rendering state (pdfjs-dist)
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [pdfDoc, setPdfDoc] = useState<{
    numPages: number;
    getPage: (n: number) => Promise<{
      getViewport: (opts: { scale: number }) => { width: number; height: number };
      render: (opts: { canvasContext: CanvasRenderingContext2D; viewport: unknown }) => { promise: Promise<void>; cancel: () => void };
    }>;
  } | null>(null);
  const [pageNum, setPageNum] = useState(1);
  const [numPages, setNumPages] = useState(doc.pageCount || 1);
  const [scale, setScale] = useState(1.15);
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  // Text view state
  const [extractedText, setExtractedText] = useState(doc.extractedText || '');
  const [loadingText, setLoadingText] = useState(false);

  // Action states
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(doc.displayTitle || doc.originalFilename);
  const [busy, setBusy] = useState(false);

  // Fetch extracted text when viewing text mode
  useEffect(() => {
    if (viewMode !== 'text' || extractedText || isDemoPreview) return;
    setLoadingText(true);
    authFetch(`/api/documents/${doc.id}`)
      .then((res) => res.json())
      .then((data) => {
        if (data.document?.extractedText) {
          setExtractedText(data.document.extractedText);
        }
      })
      .catch(() => {})
      .finally(() => setLoadingText(false));
  }, [doc.id, extractedText, isDemoPreview, viewMode]);

  // Load real PDF binary via authenticated endpoint
  useEffect(() => {
    if (viewMode !== 'pdf' || !isPdf || !doc.hasOriginalFile || isDemoPreview) return;
    let cancelled = false;
    setLoadingPdf(true);
    setPdfError(null);

    (async () => {
      try {
        const res = await authFetch(`/api/documents/${doc.id}/file`);
        if (!res.ok) {
          throw new Error('Could not load original PDF binary.');
        }
        const buffer = await res.arrayBuffer();
        const pdfjs = await import('pdfjs-dist');
        // Use official matching CDN worker URL or fallback cleanly inside Vite
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          'pdfjs-dist/build/pdf.worker.min.mjs',
          import.meta.url,
        ).toString();
        const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buffer) });
        const loaded = await loadingTask.promise;
        if (cancelled) return;
        setPdfDoc(loaded as never);
        setNumPages(loaded.numPages);
        setPageNum(1);
      } catch (err) {
        if (cancelled) return;
        setPdfError(err instanceof Error ? err.message : 'Unable to render PDF.');
        setViewMode('text');
      } finally {
        if (!cancelled) setLoadingPdf(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [doc.hasOriginalFile, doc.id, isDemoPreview, isPdf, viewMode]);

  // Render active PDF page onto canvas
  useEffect(() => {
    if (!pdfDoc || viewMode !== 'pdf' || !canvasRef.current) return;
    let activeTask: { cancel: () => void } | null = null;
    let cancelled = false;

    pdfDoc.getPage(pageNum).then((page) => {
      if (cancelled || !canvasRef.current) return;
      const canvas = canvasRef.current;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale });
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const task = page.render({ canvasContext: ctx, viewport });
      activeTask = task;
      task.promise.catch(() => {});
    });

    return () => {
      cancelled = true;
      activeTask?.cancel();
    };
  }, [pdfDoc, pageNum, scale, viewMode]);

  const handleSaveTitle = async () => {
    const clean = titleDraft.trim();
    if (!clean) return;
    setBusy(true);
    try {
      await onUpdate(doc.id, { displayTitle: clean });
      setEditingTitle(false);
    } finally {
      setBusy(false);
    }
  };

  const classification = doc.aiClassification;
  const showWarning = shouldShowDocumentWarning(doc);
  const isOutdated = !isDemoPreview && isClientClassificationOutdated(classification);
  const humanDecisionNote =
    !showWarning && classification && classification.outcome !== 'relevant'
      ? doc.reviewState === 'moved'
        ? 'Moved by you'
        : 'Verified by you'
      : null;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-2 sm:p-6">
      <div className="w-full max-w-5xl h-[92vh] rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] flex flex-col overflow-hidden">
        {/* Top Bar */}
        <header className="px-4 sm:px-6 py-3.5 border-b border-[#E4E7EC] dark:border-[#222E3F] flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            {editingTitle ? (
              <div className="flex items-center gap-2 max-w-md">
                <input
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleSaveTitle();
                    if (e.key === 'Escape') setEditingTitle(false);
                  }}
                  className="flex-1 px-2.5 py-1 text-sm rounded-md border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
                  autoFocus
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveTitle()}
                  className="px-2.5 py-1 text-xs font-medium rounded-md bg-[#1E3A8A] text-white"
                >
                  Save
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 min-w-0">
                <h2 className="font-serif text-lg font-semibold text-[#0F172A] dark:text-white truncate">
                  {doc.displayTitle || doc.originalFilename}
                </h2>
                <button
                  type="button"
                  onClick={() => setEditingTitle(true)}
                  aria-label="Rename document"
                  className="p-1 text-[#64748B] hover:text-[#0F172A] dark:hover:text-white shrink-0"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            <p className="text-xs text-[#64748B] dark:text-[#94A3B8] truncate">
              {doc.originalFilename} · {doc.section === 'exercises' ? 'Exercises' : 'Lessons'} · {doc.pageCount} {doc.pageCount === 1 ? 'page' : 'pages'}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isPdf && doc.hasOriginalFile && !isDemoPreview && (
              <div className="inline-flex rounded-lg border border-[#CBD5E1] dark:border-[#334155] overflow-hidden text-xs">
                <button
                  type="button"
                  onClick={() => setViewMode('pdf')}
                  className={`px-2.5 py-1.5 font-medium ${viewMode === 'pdf' ? 'bg-[#1E3A8A] text-white' : 'text-[#475569] dark:text-[#CBD5E1]'}`}
                >
                  PDF
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('text')}
                  className={`px-2.5 py-1.5 font-medium ${viewMode === 'text' ? 'bg-[#1E3A8A] text-white' : 'text-[#475569] dark:text-[#CBD5E1]'}`}
                >
                  Text
                </button>
              </div>
            )}
            <button
              type="button"
              aria-label="Close viewer"
              onClick={onClose}
              className="p-2 rounded-lg text-[#475569] dark:text-[#CBD5E1] hover:bg-[#F1F5F9] dark:hover:bg-[#1E293B]"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </header>

        {/* AI Verification / Mismatch Notice */}
        {classification && (
          <div
            className={`px-4 sm:px-6 py-3 border-b border-[#E4E7EC] dark:border-[#222E3F] text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
              showWarning
                ? 'bg-[#FFFBEB] dark:bg-[#451A03]/25 text-[#92400E] dark:text-[#FDE68A]'
                : 'bg-[#F8F9FB] dark:bg-[#0C1118] text-[#475569] dark:text-[#CBD5E1]'
            }`}
          >
            <div className="flex items-start gap-2.5 min-w-0">
              {showWarning ? (
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#B45309] dark:text-[#FBBF24]" />
              ) : (
                <Check className="w-4 h-4 shrink-0 mt-0.5 text-[#047857] dark:text-[#34D399]" />
              )}
              <div>
                <p className="font-semibold">
                  Check: {OUTCOME_LABELS[classification.outcome] || classification.outcome}
                  {' · '}
                  Type: {formatDocCategoryLabel(classification.docCategory)}
                  {classification.source === 'jev' ? ' (Jev 1.16)' : ' (local check)'}
                  {humanDecisionNote ? ` · ${humanDecisionNote}` : ''}
                </p>
                <p className="mt-0.5 opacity-90">{classification.explanation}</p>
                {isOutdated && (
                  <p className="mt-1 text-[11px] opacity-80">
                    This file was checked with an earlier policy version. Click Re-check to refresh it.
                  </p>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {showWarning && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await onUpdate(doc.id, {
                        reviewState: 'accepted',
                        classificationNeedsReview: false,
                      });
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="px-2.5 py-1 rounded-md border border-current font-medium"
                >
                  Keep here
                </button>
              )}
              {!isDemoPreview && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await onReclassify(doc.id);
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="px-2.5 py-1 rounded-md border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#131B26] text-[#0F172A] dark:text-white inline-flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" />
                  Re-check
                </button>
              )}
            </div>
          </div>
        )}

        {/* Controls Bar: Module Move, Section Toggle, PDF Page/Zoom, Delete */}
        <div className="px-4 sm:px-6 py-2.5 border-b border-[#E4E7EC] dark:border-[#222E3F] bg-white dark:bg-[#131B26] flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-[#475569] dark:text-[#94A3B8]">
              <FolderInput className="w-3.5 h-3.5" />
              <select
                aria-label="Move document to module"
                value={doc.subjectId ?? ''}
                onChange={(e) => {
                  const nextId = e.target.value ? Number(e.target.value) : null;
                  void onUpdate(doc.id, {
                    subjectId: nextId,
                    reviewState: 'moved',
                    classificationNeedsReview: false,
                  });
                }}
                className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
              >
                <option value="">Unassigned</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>

            <select
              aria-label="Document section"
              value={doc.section}
              onChange={(e) =>
                void onUpdate(doc.id, {
                  section: e.target.value as DocumentSection,
                  reviewState: showWarning ? 'moved' : doc.reviewState,
                  classificationNeedsReview: false,
                })
              }
              className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
            >
              <option value="lessons">Lessons</option>
              <option value="exercises">Exercises</option>
            </select>
          </div>

          {viewMode === 'pdf' && pdfDoc && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Previous page"
                disabled={pageNum <= 1}
                onClick={() => setPageNum((p) => Math.max(1, p - 1))}
                className="p-1 rounded border border-[#CBD5E1] dark:border-[#334155] disabled:opacity-40"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="font-mono tabular-nums text-[#0F172A] dark:text-white">
                {pageNum} / {numPages}
              </span>
              <button
                type="button"
                aria-label="Next page"
                disabled={pageNum >= numPages}
                onClick={() => setPageNum((p) => Math.min(numPages, p + 1))}
                className="p-1 rounded border border-[#CBD5E1] dark:border-[#334155] disabled:opacity-40"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
              <span className="mx-1 text-[#CBD5E1]">|</span>
              <button
                type="button"
                aria-label="Zoom out"
                onClick={() => setScale((s) => Math.max(0.6, Number((s - 0.15).toFixed(2))))}
                className="p-1 rounded border border-[#CBD5E1] dark:border-[#334155]"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="font-mono tabular-nums w-11 text-center">
                {Math.round(scale * 100)}%
              </span>
              <button
                type="button"
                aria-label="Zoom in"
                onClick={() => setScale((s) => Math.min(2.4, Number((s + 0.15).toFixed(2))))}
                className="p-1 rounded border border-[#CBD5E1] dark:border-[#334155]"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={async () => {
              await onDelete(doc.id);
              onClose();
            }}
            className="inline-flex items-center gap-1 text-[#B91C1C] dark:text-[#F87171] hover:underline font-medium"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Delete
          </button>
        </div>

        {/* Viewer Surface */}
        <div className="flex-1 overflow-auto bg-[#F1F5F9] dark:bg-[#0C1118] p-4 sm:p-6 flex justify-center">
          {viewMode === 'pdf' ? (
            loadingPdf ? (
              <div className="flex items-center gap-2 text-sm text-[#64748B] self-center">
                <Loader2 className="w-4 h-4 animate-spin" />
                Loading PDF pages…
              </div>
            ) : pdfError ? (
              <div className="text-sm text-[#B91C1C] self-center">{pdfError}</div>
            ) : (
              <div className="bg-white shadow-sm rounded border border-[#E4E7EC] self-start overflow-auto max-w-full">
                <canvas ref={canvasRef} className="block" />
              </div>
            )
          ) : loadingText ? (
            <div className="flex items-center gap-2 text-sm text-[#64748B] self-center">
              <Loader2 className="w-4 h-4 animate-spin" />
              Loading document text…
            </div>
          ) : (
            <div className="w-full max-w-3xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] rounded-xl p-6 sm:p-8 self-start">
              {isPdf && !doc.hasOriginalFile && (
                <p className="mb-4 text-xs text-[#64748B] dark:text-[#94A3B8]">
                  Showing extracted study text{isDemoPreview ? ' (sample preview)' : ' — original PDF binary was not stored for this older file'}.
                </p>
              )}
              <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-[#1E293B] dark:text-[#E2E8F0]">
                {extractedText || 'No readable text could be extracted from this file.'}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
