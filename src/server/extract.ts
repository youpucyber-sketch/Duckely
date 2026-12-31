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

/**
 * Formats extracted pages with explicit page markers so downstream AI prompts
 * (timetable extraction, Jev document verification) preserve page boundaries.
 */
export function formatPagesWithBoundaries(pages: RawPageContent[], maxChars = 14000): string {
  const parts: string[] = [];
  let total = 0;
  for (const p of pages) {
    const clean = p.text.trim();
    if (!clean) continue;
    const block = `--- Page ${p.pageNumber} ---\n${clean}`;
    if (total + block.length > maxChars) {
      const remaining = maxChars - total;
      if (remaining > 80) {
        parts.push(block.slice(0, remaining));
      }
      break;
    }
    parts.push(block);
    total += block.length + 2;
  }
  return parts.join('\n\n').trim();
}

interface PdfTextItem {
  str?: string;
  transform?: number[];
  width?: number;
}

/**
 * Groups PDF text fragments into visual rows (by Y coordinate) and orders cells
 * left-to-right (by X coordinate), inserting ` | ` when horizontal spacing suggests
 * separate table columns. This preserves timetables and multi-column layouts.
 */
function reconstructPdfPageLines(items: PdfTextItem[]): string[] {
  interface Positioned {
    str: string;
    x: number;
    y: number;
    endX: number;
  }

  const tokens: Positioned[] = [];
  for (const item of items) {
    const raw = item.str ?? '';
    if (!raw.trim()) continue;
    const x = Array.isArray(item.transform) ? Number(item.transform[4]) || 0 : 0;
    const y = Array.isArray(item.transform) ? Number(item.transform[5]) || 0 : 0;
    const width = typeof item.width === 'number' && Number.isFinite(item.width) ? item.width : raw.length * 4.5;
    tokens.push({ str: raw.trim(), x, y, endX: x + Math.max(0, width) });
  }

  // Sort top-to-bottom (higher Y first in PDF space), then left-to-right
  tokens.sort((a, b) => {
    if (Math.abs(a.y - b.y) > 5) return b.y - a.y;
    return a.x - b.x;
  });

  const rows: Positioned[][] = [];
  for (const tok of tokens) {
    const lastRow = rows[rows.length - 1];
    if (lastRow && Math.abs(lastRow[0].y - tok.y) <= 5) {
      lastRow.push(tok);
    } else {
      rows.push([tok]);
    }
  }

  return rows
    .map((row) => {
      row.sort((a, b) => a.x - b.x);
      let line = '';
      let prevEndX: number | null = null;
      for (const tok of row) {
        if (!line) {
          line = tok.str;
        } else if (prevEndX !== null && tok.x - prevEndX >= 18) {
          // Clear horizontal gap indicates a separate table column or timetable cell
          line += ` | ${tok.str}`;
        } else {
          line += ` ${tok.str}`;
        }
        prevEndX = tok.endX;
      }
      return line.trim();
    })
    .filter(Boolean);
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
      const lines = reconstructPdfPageLines(textContent.items as PdfTextItem[]);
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
      const slideText = matches
        .map((m) => decodeXmlEntities(m[1]))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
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
