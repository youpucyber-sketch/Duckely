import crypto from 'crypto';
import mammoth from 'mammoth';
import JSZip from 'jszip';
import type { RawPageContent } from '../utils/rag.ts';
import { hasGeminiKey, ocrImageWithAI } from './gemini.ts';

export interface ExtractionResult {
  pages: RawPageContent[];
  fullText: string;
  pageCount: number;
  wordCount: number;
  contentHash: string;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function countWords(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).length;
}

export async function extractDocumentContent(
  buffer: Buffer,
  originalFilename: string,
  mimeType: string,
): Promise<ExtractionResult> {
  const contentHash = crypto.createHash('sha256').update(buffer).digest('hex');
  const ext = originalFilename.toLowerCase().split('.').pop() || '';
  let pages: RawPageContent[] = [];

  if (ext === 'txt' || ext === 'md' || ext === 'markdown' || mimeType.startsWith('text/')) {
    const raw = buffer.toString('utf8').replace(/\r\n/g, '\n');
    const splitPages = raw.split(/\f+/);
    pages = splitPages.map((text, idx) => ({
      pageNumber: splitPages.length > 1 ? idx + 1 : 1,
      text: text.trim(),
    }));
  } else if (ext === 'pdf' || mimeType === 'application/pdf') {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
      disableFontFace: true,
    });
    const pdfDoc = await loadingTask.promise;
    for (let i = 1; i <= pdfDoc.numPages; i++) {
      const page = await pdfDoc.getPage(i);
      const textContent = await page.getTextContent();
      const lines: string[] = [];
      let lastY: number | null = null;
      let lineBuf = '';
      for (const item of textContent.items as Array<{ str?: string; transform?: number[] }>) {
        const str = item.str ?? '';
        const y = Array.isArray(item.transform) ? Math.round(item.transform[5]) : null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 6) {
          if (lineBuf.trim()) lines.push(lineBuf.trim());
          lineBuf = str;
        } else {
          lineBuf += (lineBuf && !lineBuf.endsWith(' ') && !str.startsWith(' ') ? ' ' : '') + str;
        }
        if (y !== null) lastY = y;
      }
      if (lineBuf.trim()) lines.push(lineBuf.trim());
      pages.push({ pageNumber: i, text: lines.join('\n') });
    }
    if (pages.every((p) => !p.text.trim())) {
      throw new Error(
        'This PDF appears to contain scanned images without selectable text. Upload page images (PNG/JPG) to extract text with OCR.',
      );
    }
  } else if (
    ext === 'docx' ||
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    const result = await mammoth.extractRawText({ buffer });
    const raw = (result.value || '').trim();
    if (!raw) {
      throw new Error('Could not extract readable text from this DOCX file.');
    }
    pages = [{ pageNumber: 1, text: raw }];
  } else if (
    ext === 'pptx' ||
    mimeType === 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ) {
    const zip = await JSZip.loadAsync(buffer);
    const slideFiles = Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
      .sort((a, b) => {
        const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
        const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
        return na - nb;
      });
    if (slideFiles.length === 0) {
      throw new Error('No readable slides found inside this PPTX presentation.');
    }
    for (let i = 0; i < slideFiles.length; i++) {
      const xml = await zip.files[slideFiles[i]].async('string');
      const matches = Array.from(xml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g));
      const slideText = matches.map((m) => decodeXmlEntities(m[1])).join(' ').replace(/\s+/g, ' ').trim();
      if (slideText) {
        pages.push({ pageNumber: i + 1, text: slideText });
      }
    }
  } else if (mimeType.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
    if (!hasGeminiKey()) {
      throw new Error('OCR for images requires GEMINI_API_KEY to be configured on the server.');
    }
    const ocrMime = mimeType.startsWith('image/') ? mimeType : `image/${ext === 'jpg' ? 'jpeg' : ext}`;
    const text = await ocrImageWithAI(buffer.toString('base64'), ocrMime);
    if (!text) {
      throw new Error('No legible text was detected in the uploaded image.');
    }
    pages = [{ pageNumber: 1, text }];
  } else {
    throw new Error(
      `Unsupported file format (.${ext || 'unknown'}). Supported formats: PDF, DOCX, PPTX, TXT, Markdown, and PNG/JPG/WEBP images.`,
    );
  }

  const fullText = pages.map((p) => p.text).filter(Boolean).join('\n\n').trim();
  if (!fullText) {
    throw new Error('The uploaded file appears to be empty.');
  }

  return {
    pages,
    fullText,
    pageCount: Math.max(1, pages.length),
    wordCount: countWords(fullText),
    contentHash,
  };
}
