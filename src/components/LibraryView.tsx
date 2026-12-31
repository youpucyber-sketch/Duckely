import { useState, useRef, type ChangeEvent, type DragEvent, type FormEvent } from 'react';
import {
  FileUp,
  Search,
  Trash2,
  Eye,
  Edit3,
  Plus,
  X,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react';
import { DOCUMENT_TYPE_LABELS, type DocumentType } from '../utils/classify.ts';
import type { DocumentRecord, SubjectRecord } from '../shared/sampleWorkspace.ts';
import { authFetch } from '../lib/firebase.ts';

interface LibraryViewProps {
  isDemoPreview: boolean;
  subjects: SubjectRecord[];
  documents: DocumentRecord[];
  onRefresh: () => Promise<void>;
  onDemoAddSubject?: (s: SubjectRecord) => void;
  onDemoUpdateDoc?: (doc: DocumentRecord) => void;
  onDemoDeleteDoc?: (id: number) => void;
}

interface InspectState {
  doc: DocumentRecord;
  chunks: Array<{
    id: number;
    chunkIndex: number;
    pageNumber: number | null;
    sectionTitle: string | null;
    content: string;
    tokenEstimate: number;
  }>;
  extractedText: string;
}

export function LibraryView({
  isDemoPreview,
  subjects,
  documents,
  onRefresh,
  onDemoAddSubject,
  onDemoUpdateDoc,
  onDemoDeleteDoc,
}: LibraryViewProps) {
  const [selectedSubjectFilter, setSelectedSubjectFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [uploadSubjectId, setUploadSubjectId] = useState<string>(subjects[0]?.id ? String(subjects[0].id) : '');
  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [uploadMessages, setUploadMessages] = useState<Array<{ filename: string; ok: boolean; text: string }>>([]);
  const [showNewSubject, setShowNewSubject] = useState(false);
  const [newSubjectName, setNewSubjectName] = useState('');
  const [newSubjectCode, setNewSubjectCode] = useState('');
  const [newSubjectDesc, setNewSubjectDesc] = useState('');
  const [editingDoc, setEditingDoc] = useState<DocumentRecord | null>(null);
  const [inspectDoc, setInspectDoc] = useState<InspectState | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const filteredDocs = documents.filter((doc) => {
    if (selectedSubjectFilter !== 'all' && String(doc.subjectId ?? '') !== selectedSubjectFilter) {
      return false;
    }
    if (typeFilter !== 'all' && doc.docType !== typeFilter) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      return (
        doc.originalFilename.toLowerCase().includes(q) ||
        doc.chapter.toLowerCase().includes(q) ||
        doc.academicYear.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const subjectNameById = (id: number | null) =>
    subjects.find((s) => s.id === id)?.name || 'Unassigned';

  const handleCreateSubject = async (e: FormEvent) => {
    e.preventDefault();
    if (!newSubjectName.trim()) return;
    setErrorBanner(null);

    if (isDemoPreview) {
      onDemoAddSubject?.({
        id: Date.now(),
        name: newSubjectName.trim(),
        code: newSubjectCode.trim(),
        description: newSubjectDesc.trim(),
        accentColor: '#1E3A8A',
        createdAt: new Date().toISOString(),
      });
      setNewSubjectName('');
      setNewSubjectCode('');
      setNewSubjectDesc('');
      setShowNewSubject(false);
      return;
    }

    try {
      const res = await authFetch('/api/subjects', {
        method: 'POST',
        body: JSON.stringify({
          name: newSubjectName.trim(),
          code: newSubjectCode.trim(),
          description: newSubjectDesc.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create subject');
      setNewSubjectName('');
      setNewSubjectCode('');
      setNewSubjectDesc('');
      setShowNewSubject(false);
      setUploadSubjectId(String(data.subject.id));
      await onRefresh();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to create subject.');
    }
  };

  const processFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setErrorBanner(null);
    setUploadMessages([]);

    if (isDemoPreview) {
      setErrorBanner(
        'Sign in with Google to upload, extract, classify, and index real PDF, DOCX, PPTX, TXT, Markdown, or image files into your private database.',
      );
      return;
    }

    setUploading(true);
    try {
      const formData = new FormData();
      Array.from(fileList).forEach((f) => formData.append('files', f));
      if (uploadSubjectId) formData.append('subjectId', uploadSubjectId);

      const res = await authFetch('/api/documents/upload', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');

      const messages = (data.results || []).map((r: { filename: string; document?: unknown; error?: string; duplicateOf?: string }) => ({
        filename: r.filename,
        ok: Boolean(r.document),
        text: r.document
          ? 'Extracted, classified, and indexed for RAG search.'
          : r.error || 'Processing failed.',
      }));
      setUploadMessages(messages);
      await onRefresh();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    void processFiles(e.dataTransfer.files);
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingDoc) return;
    setErrorBanner(null);

    if (isDemoPreview) {
      onDemoUpdateDoc?.({ ...editingDoc, classificationNeedsReview: false });
      setEditingDoc(null);
      return;
    }

    try {
      const res = await authFetch(`/api/documents/${editingDoc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          subjectId: editingDoc.subjectId,
          docType: editingDoc.docType,
          chapter: editingDoc.chapter,
          academicYear: editingDoc.academicYear,
          classificationNeedsReview: false,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save changes');
      setEditingDoc(null);
      await onRefresh();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to update document.');
    }
  };

  const handleDeleteDoc = async (doc: DocumentRecord) => {
    if (isDemoPreview) {
      onDemoDeleteDoc?.(doc.id);
      return;
    }
    try {
      const res = await authFetch(`/api/documents/${doc.id}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Delete failed');
      }
      await onRefresh();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to delete document.');
    }
  };

  const handleInspect = async (doc: DocumentRecord) => {
    if (isDemoPreview) {
      setInspectDoc({
        doc,
        extractedText: doc.extractedText || 'Sample preview excerpt.',
        chunks: [
          {
            id: 1,
            chunkIndex: 0,
            pageNumber: 1,
            sectionTitle: doc.chapter || 'Excerpt',
            content: doc.extractedText || 'Sample preview excerpt.',
            tokenEstimate: Math.ceil((doc.extractedText?.length || 120) / 4),
          },
        ],
      });
      return;
    }
    try {
      const res = await authFetch(`/api/documents/${doc.id}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load document');
      setInspectDoc({
        doc: data.document,
        chunks: data.chunks || [],
        extractedText: data.document.extractedText || '',
      });
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to inspect document.');
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-[#E4E7EC] dark:border-[#222E3F]">
        <div>
          <h1 className="font-serif text-3xl font-semibold text-[#0F172A] dark:text-white tracking-tight">
            Course Library
          </h1>
          <p className="text-sm text-[#475569] dark:text-[#94A3B8] mt-1">
            Upload, classify, and organize courses, practical exercises (TP), exams, and notes.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowNewSubject((prev) => !prev)}
          className="px-4 py-2 text-sm font-medium rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#131B26] text-[#0F172A] dark:text-white hover:bg-[#F8FAFC] dark:hover:bg-[#1E293B] inline-flex items-center gap-2 whitespace-nowrap shrink-0 self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" />
          New subject
        </button>
      </div>

      {errorBanner && (
        <div role="alert" className="p-3.5 rounded-lg border border-[#FCA5A5] bg-[#FEF2F2] text-[#991B1B] dark:border-[#7F1D1D] dark:bg-[#450A0A]/40 dark:text-[#FCA5A5] text-sm">
          {errorBanner}
        </div>
      )}

      {/* New Subject Inline Form */}
      {showNewSubject && (
        <form
          onSubmit={handleCreateSubject}
          className="p-5 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] grid grid-cols-1 md:grid-cols-12 gap-4 items-end"
        >
          <div className="md:col-span-4">
            <label htmlFor="subject-name" className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
              Subject name *
            </label>
            <input
              id="subject-name"
              required
              value={newSubjectName}
              onChange={(e) => setNewSubjectName(e.target.value)}
              placeholder="e.g. Operating Systems"
              className="w-full px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]"
            />
          </div>
          <div className="md:col-span-2">
            <label htmlFor="subject-code" className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
              Course code
            </label>
            <input
              id="subject-code"
              value={newSubjectCode}
              onChange={(e) => setNewSubjectCode(e.target.value)}
              placeholder="CS-301"
              className="w-full px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]"
            />
          </div>
          <div className="md:col-span-4">
            <label htmlFor="subject-desc" className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
              Description (optional)
            </label>
            <input
              id="subject-desc"
              value={newSubjectDesc}
              onChange={(e) => setNewSubjectDesc(e.target.value)}
              placeholder="Processes, scheduling, memory management"
              className="w-full px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]"
            />
          </div>
          <div className="md:col-span-2 flex gap-2">
            <button
              type="submit"
              className="flex-1 px-4 py-2 text-sm font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] whitespace-nowrap"
            >
              Add
            </button>
            <button
              type="button"
              onClick={() => setShowNewSubject(false)}
              aria-label="Cancel new subject"
              className="p-2 rounded-lg border border-[#CBD5E1] dark:border-[#334155] text-[#64748B] hover:text-[#0F172A] dark:hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </form>
      )}

      {/* Upload Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={handleDrop}
        className={`p-6 rounded-xl border border-dashed transition-colors ${
          dragActive
            ? 'border-[#1E3A8A] bg-[#EFF6FF] dark:bg-[#1E3A8A]/15'
            : 'border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#131B26]'
        }`}
      >
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="p-2.5 rounded-lg bg-[#EFF6FF] dark:bg-[#1E3A8A]/25 text-[#1E3A8A] dark:text-[#60A5FA] shrink-0">
              <FileUp className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#0F172A] dark:text-white">
                {uploading ? 'Extracting & indexing documents…' : 'Drop academic files here or browse'}
              </h2>
              <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1">
                PDF, DOCX, PPTX, TXT, Markdown, and PNG/JPG/WEBP images (OCR when AI key is configured) · Max 15 MB per file
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <select
              aria-label="Target subject for upload"
              value={uploadSubjectId}
              onChange={(e) => setUploadSubjectId(e.target.value)}
              className="px-3 py-2 text-xs rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
            >
              <option value="">No subject yet</option>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".pdf,.docx,.pptx,.txt,.md,.markdown,.png,.jpg,.jpeg,.webp"
              className="hidden"
              onChange={(e: ChangeEvent<HTMLInputElement>) => void processFiles(e.target.files)}
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="px-4 py-2 text-xs font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] dark:bg-[#2563EB] dark:hover:bg-[#1D4ED8] disabled:opacity-60 whitespace-nowrap"
            >
              {uploading ? 'Processing…' : 'Select files'}
            </button>
          </div>
        </div>

        {uploadMessages.length > 0 && (
          <div className="mt-4 pt-4 border-t border-[#E4E7EC] dark:border-[#222E3F] space-y-2">
            {uploadMessages.map((msg, i) => (
              <div key={i} className="flex items-start gap-2 text-xs">
                {msg.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-[#047857] dark:text-[#34D399] shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-[#B45309] dark:text-[#FBBF24] shrink-0 mt-0.5" />
                )}
                <span className="text-[#0F172A] dark:text-[#E2E8F0]">
                  <strong>{msg.filename}:</strong> {msg.text}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Filters Bar */}
      <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
        <div className="relative flex-1 max-w-sm">
          <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            aria-label="Search documents"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search filename, chapter, or year…"
            className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#131B26] text-[#0F172A] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter by subject"
            value={selectedSubjectFilter}
            onChange={(e) => setSelectedSubjectFilter(e.target.value)}
            className="px-3 py-2 text-xs rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#131B26] text-[#0F172A] dark:text-white"
          >
            <option value="all">All subjects</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by document type"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="px-3 py-2 text-xs rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#131B26] text-[#0F172A] dark:text-white"
          >
            <option value="all">All types</option>
            {(Object.keys(DOCUMENT_TYPE_LABELS) as DocumentType[]).map((key) => (
              <option key={key} value={key}>
                {DOCUMENT_TYPE_LABELS[key]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Documents Table */}
      <div className="rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E4E7EC] dark:border-[#222E3F] text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
                <th className="py-3 px-4">Document</th>
                <th className="py-3 px-4">Subject</th>
                <th className="py-3 px-4">Classification</th>
                <th className="py-3 px-4">Chapter / Year</th>
                <th className="py-3 px-4 text-right">Indexed</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E4E7EC] dark:divide-[#222E3F] text-sm">
              {filteredDocs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 px-4 text-center text-[#64748B] dark:text-[#94A3B8]">
                    No documents match your current filters. Upload files above to build your knowledge base.
                  </td>
                </tr>
              ) : (
                filteredDocs.map((doc) => (
                  <tr key={doc.id} className="hover:bg-[#F8FAFC] dark:hover:bg-[#1A2433] transition-colors">
                    <td className="py-3.5 px-4 max-w-[280px]">
                      <p className="font-medium text-[#0F172A] dark:text-white truncate">
                        {doc.originalFilename}
                      </p>
                      <p className="text-xs text-[#64748B] dark:text-[#94A3B8] font-mono tabular-nums mt-0.5">
                        {doc.pageCount}p · {doc.wordCount} words · {doc.sourceProvenance === 'moodle' ? 'Moodle' : 'Manual upload'}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 text-[#334155] dark:text-[#CBD5E1] whitespace-nowrap">
                      {subjectNameById(doc.subjectId)}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <span className="text-[#0F172A] dark:text-[#E2E8F0]">
                        {DOCUMENT_TYPE_LABELS[doc.docType] || doc.docType}
                      </span>
                      {doc.classificationNeedsReview && (
                        <span className="block text-xs text-[#B45309] dark:text-[#FBBF24]">
                          Needs confirmation
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-[#475569] dark:text-[#94A3B8]">
                      <span>{doc.chapter || '—'}</span>
                      {doc.academicYear ? <span> · {doc.academicYear}</span> : null}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-[#475569] dark:text-[#94A3B8] whitespace-nowrap">
                      {doc.chunkCount ?? 0} chunks
                    </td>
                    <td className="py-3.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleInspect(doc)}
                          aria-label={`Inspect ${doc.originalFilename}`}
                          className="p-1.5 rounded-md text-[#475569] dark:text-[#94A3B8] hover:text-[#1E3A8A] dark:hover:text-[#60A5FA] hover:bg-[#F1F5F9] dark:hover:bg-[#1E293B]"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingDoc({ ...doc })}
                          aria-label={`Edit classification for ${doc.originalFilename}`}
                          className="p-1.5 rounded-md text-[#475569] dark:text-[#94A3B8] hover:text-[#1E3A8A] dark:hover:text-[#60A5FA] hover:bg-[#F1F5F9] dark:hover:bg-[#1E293B]"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteDoc(doc)}
                          aria-label={`Delete ${doc.originalFilename}`}
                          className="p-1.5 rounded-md text-[#475569] dark:text-[#94A3B8] hover:text-[#B91C1C] dark:hover:text-[#F87171] hover:bg-[#FEF2F2] dark:hover:bg-[#450A0A]/40"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Classification Edit Modal */}
      {editingDoc && (
        <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-doc-title"
            className="w-full max-w-md rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] p-6 space-y-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 id="edit-doc-title" className="font-serif text-lg font-semibold text-[#0F172A] dark:text-white">
                  Correct classification
                </h3>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5 truncate max-w-[300px]">
                  {editingDoc.originalFilename}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setEditingDoc(null)}
                className="p-1 text-[#64748B] hover:text-[#0F172A] dark:hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveEdit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                  Document type
                </label>
                <select
                  value={editingDoc.docType}
                  onChange={(e) => setEditingDoc({ ...editingDoc, docType: e.target.value as DocumentType })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
                >
                  {(Object.keys(DOCUMENT_TYPE_LABELS) as DocumentType[]).map((key) => (
                    <option key={key} value={key}>
                      {DOCUMENT_TYPE_LABELS[key]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                  Subject
                </label>
                <select
                  value={editingDoc.subjectId ?? ''}
                  onChange={(e) =>
                    setEditingDoc({
                      ...editingDoc,
                      subjectId: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                  className="w-full px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
                >
                  <option value="">Unassigned</option>
                  {subjects.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                    Chapter (leave blank if absent)
                  </label>
                  <input
                    value={editingDoc.chapter}
                    onChange={(e) => setEditingDoc({ ...editingDoc, chapter: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                    Academic year
                  </label>
                  <input
                    value={editingDoc.academicYear}
                    onChange={(e) => setEditingDoc({ ...editingDoc, academicYear: e.target.value })}
                    placeholder="e.g. 2026-2027"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingDoc(null)}
                  className="px-4 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] text-[#475569] dark:text-[#CBD5E1]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-sm font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E]"
                >
                  Confirm classification
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Document & RAG Chunks Inspector Modal */}
      {inspectDoc && (
        <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-2xl max-h-[82vh] flex flex-col rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F]"
          >
            <div className="p-5 border-b border-[#E4E7EC] dark:border-[#222E3F] flex items-start justify-between gap-4">
              <div>
                <h3 className="font-serif text-lg font-semibold text-[#0F172A] dark:text-white">
                  {inspectDoc.doc.originalFilename}
                </h3>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5 font-mono tabular-nums">
                  {DOCUMENT_TYPE_LABELS[inspectDoc.doc.docType]} · {inspectDoc.doc.pageCount} pages · {inspectDoc.chunks.length} indexed passages
                </p>
              </div>
              <button
                type="button"
                aria-label="Close document preview"
                onClick={() => setInspectDoc(null)}
                className="p-1 text-[#64748B] hover:text-[#0F172A] dark:hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-4">
              {inspectDoc.chunks.length === 0 ? (
                <p className="text-sm text-[#64748B] whitespace-pre-wrap">{inspectDoc.extractedText}</p>
              ) : (
                inspectDoc.chunks.map((c) => (
                  <div
                    key={c.id}
                    className="p-4 rounded-lg border border-[#E4E7EC] dark:border-[#222E3F] bg-[#F8F9FB] dark:bg-[#0C1118]"
                  >
                    <p className="text-xs font-mono text-[#64748B] dark:text-[#94A3B8] mb-2">
                      Passage #{c.chunkIndex + 1} · {c.pageNumber ? `p. ${c.pageNumber}` : 'section'}
                      {c.sectionTitle ? ` · ${c.sectionTitle}` : ''} · ~{c.tokenEstimate} tokens
                    </p>
                    <p className="text-sm text-[#1E293B] dark:text-[#E2E8F0] whitespace-pre-wrap leading-relaxed">
                      {c.content}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
