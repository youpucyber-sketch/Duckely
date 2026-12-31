export interface RawPageContent {
  pageNumber: number | null;
  text: string;
}

export interface TextChunk {
  chunkIndex: number;
  pageNumber: number | null;
  sectionTitle: string | null;
  content: string;
  tokenEstimate: number;
}

export interface RetrievableChunk {
  id: number;
  documentId: number;
  documentName: string;
  docType: string;
  pageNumber: number | null;
  sectionTitle: string | null;
  content: string;
  embedding: number[] | null;
}

export interface RetrievedChunkResult extends RetrievableChunk {
  score: number;
  semanticScore: number;
  lexicalScore: number;
  excerpt: string;
}

const STOPWORDS = new Set([
  // English
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her',
  'was', 'one', 'our', 'out', 'has', 'his', 'how', 'its', 'may', 'new', 'now',
  'old', 'see', 'two', 'way', 'who', 'did', 'get', 'let', 'put', 'say', 'she',
  'too', 'use', 'that', 'with', 'have', 'this', 'will', 'your', 'from', 'they',
  'know', 'want', 'been', 'good', 'much', 'some', 'time', 'very', 'when', 'come',
  'here', 'just', 'like', 'long', 'make', 'many', 'over', 'such', 'take', 'than',
  'them', 'well', 'only', 'what', 'which', 'about', 'could', 'would', 'there',
  // French
  'les', 'des', 'une', 'est', 'sont', 'dans', 'pour', 'par', 'sur', 'pas', 'plus',
  'avec', 'tout', 'faire', 'comme', 'mais', 'nous', 'vous', 'leur', 'bien', 'peut',
  'elle', 'ont', 'ces', 'ses', 'cette', 'aussi', 'qui', 'que', 'quoi', 'dont',
  'chez', 'sans', 'sous', 'entre', 'aux', 'cet', 'cela', 'etre', 'avoir', 'vers',
]);

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.trim().length / 4));
}

export function normalizeTextForSearch(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s_+-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenizeQuery(text: string): string[] {
  const normalized = normalizeTextForSearch(text);
  if (!normalized) return [];
  return normalized
    .split(' ')
    .filter((token) => token.length >= 2 && !STOPWORDS.has(token));
}

export function detectSectionTitle(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 110) return null;
  // Markdown headings
  const mdMatch = trimmed.match(/^#{1,4}\s+(.+)$/);
  if (mdMatch) return mdMatch[1].trim();
  // Numbered academic headings like "1.2 Linear Regression" or "Chapitre 3 : ..."
  if (
    /^(chapter|chapitre|section|module|lecture|cours|part|partie|tp|td|exercice|exercise)\s+[\divx]+/i.test(
      trimmed,
    )
  ) {
    return trimmed;
  }
  if (/^\d+(\.\d+){0,3}\s+[A-ZÀ-Ÿ][^\n.!?]{2,80}$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export function chunkDocumentText(
  pages: RawPageContent[],
  maxChars = 1100,
  overlapChars = 160,
): TextChunk[] {
  const chunks: TextChunk[] = [];
  let currentSection: string | null = null;
  let chunkIndex = 0;

  for (const page of pages) {
    const cleaned = page.text.replace(/\r\n/g, '\n').trim();
    if (!cleaned) continue;

    const paragraphs = cleaned
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);

    let buffer = '';
    let bufferSection: string | null = currentSection;

    const flushBuffer = () => {
      const content = buffer.trim();
      if (content.length < 20) {
        buffer = '';
        return;
      }
      chunks.push({
        chunkIndex: chunkIndex++,
        pageNumber: page.pageNumber,
        sectionTitle: bufferSection,
        content,
        tokenEstimate: estimateTokens(content),
      });
      if (overlapChars > 0 && content.length > overlapChars) {
        const tail = content.slice(-overlapChars);
        const spaceIdx = tail.indexOf(' ');
        buffer = spaceIdx >= 0 ? tail.slice(spaceIdx + 1) : tail;
      } else {
        buffer = '';
      }
      bufferSection = currentSection;
    };

    for (const para of paragraphs) {
      const firstLine = para.split('\n')[0];
      const detectedHeading = detectSectionTitle(firstLine);
      if (detectedHeading) {
        if (buffer.trim().length > 200) {
          flushBuffer();
        }
        currentSection = detectedHeading;
        if (!buffer.trim()) {
          bufferSection = currentSection;
        }
      }

      if (para.length > maxChars) {
        // Split very long paragraphs by sentence boundaries
        const sentences = para.match(/[^.!?]+[.!?]*\s*/g) ?? [para];
        for (const sentence of sentences) {
          if (buffer.length + sentence.length > maxChars && buffer.trim().length > 0) {
            flushBuffer();
          }
          buffer += (buffer && !buffer.endsWith(' ') && !buffer.endsWith('\n') ? ' ' : '') + sentence;
        }
      } else if (buffer.length + para.length + 2 > maxChars && buffer.trim().length > 0) {
        flushBuffer();
        buffer += (buffer ? '\n\n' : '') + para;
      } else {
        buffer += (buffer ? '\n\n' : '') + para;
      }
    }

    if (buffer.trim().length >= 20) {
      chunks.push({
        chunkIndex: chunkIndex++,
        pageNumber: page.pageNumber,
        sectionTitle: bufferSection,
        content: buffer.trim(),
        tokenEstimate: estimateTokens(buffer.trim()),
      });
    }
  }

  return chunks;
}

export function cosineSimilarity(a: number[] | null | undefined, b: number[] | null | undefined): number {
  if (!a || !b || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return Math.max(0, Math.min(1, dot / denom));
}

export function bm25Score(
  queryTokens: string[],
  docText: string,
  avgDocLen = 140,
  k1 = 1.4,
  b = 0.75,
): number {
  if (queryTokens.length === 0) return 0;
  const docTokens = tokenizeQuery(docText);
  if (docTokens.length === 0) return 0;

  const freqMap = new Map<string, number>();
  for (const token of docTokens) {
    freqMap.set(token, (freqMap.get(token) ?? 0) + 1);
  }

  const docLen = docTokens.length;
  let score = 0;
  const uniqueQuery = Array.from(new Set(queryTokens));

  for (const term of uniqueQuery) {
    const tf = freqMap.get(term) ?? 0;
    if (tf > 0) {
      const denom = tf + k1 * (1 - b + b * (docLen / Math.max(1, avgDocLen)));
      score += (tf * (k1 + 1)) / denom;
    } else {
      // Partial prefix match for inflected FR/EN academic terms (min 5 chars)
      if (term.length >= 5) {
        const prefix = term.slice(0, 5);
        for (const [docTerm, docTf] of freqMap.entries()) {
          if (docTerm.startsWith(prefix)) {
            score += 0.45 * Math.min(1, docTf);
            break;
          }
        }
      }
    }
  }

  return score;
}

export function makeExcerpt(content: string, queryTokens: string[], maxLen = 280): string {
  const clean = content.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  if (queryTokens.length === 0) return `${clean.slice(0, maxLen).trim()}…`;

  const lower = normalizeTextForSearch(clean);
  let bestIdx = -1;
  for (const tok of queryTokens) {
    const idx = lower.indexOf(tok);
    if (idx >= 0) {
      bestIdx = idx;
      break;
    }
  }
  if (bestIdx < 0) return `${clean.slice(0, maxLen).trim()}…`;
  const start = Math.max(0, bestIdx - 70);
  const end = Math.min(clean.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
}

export function hybridRetrieve(
  query: string,
  queryEmbedding: number[] | null,
  chunks: RetrievableChunk[],
  topK = 5,
): RetrievedChunkResult[] {
  if (chunks.length === 0) return [];
  const queryTokens = tokenizeQuery(query);
  const avgDocLen =
    chunks.reduce((sum, c) => sum + Math.max(1, tokenizeQuery(c.content).length), 0) /
    chunks.length;

  const hasAnyEmbeddings = Boolean(
    queryEmbedding &&
      queryEmbedding.length > 0 &&
      chunks.some((c) => Array.isArray(c.embedding) && c.embedding.length === queryEmbedding.length),
  );

  const rawLexical = chunks.map((chunk) =>
    bm25Score(queryTokens, `${chunk.sectionTitle ?? ''} ${chunk.content}`, avgDocLen),
  );
  const maxLexical = Math.max(0.0001, ...rawLexical);

  const scored: RetrievedChunkResult[] = chunks.map((chunk, idx) => {
    const semanticScore =
      hasAnyEmbeddings && queryEmbedding
        ? cosineSimilarity(queryEmbedding, chunk.embedding)
        : 0;
    const lexicalScore = rawLexical[idx] / maxLexical;
    const combined =
      hasAnyEmbeddings && Array.isArray(chunk.embedding) && chunk.embedding.length > 0
        ? semanticScore * 0.65 + lexicalScore * 0.35
        : lexicalScore;

    return {
      ...chunk,
      score: Number(combined.toFixed(4)),
      semanticScore: Number(semanticScore.toFixed(4)),
      lexicalScore: Number(lexicalScore.toFixed(4)),
      excerpt: makeExcerpt(chunk.content, queryTokens),
    };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.filter((item) => item.score > 0.08).slice(0, topK);
}
