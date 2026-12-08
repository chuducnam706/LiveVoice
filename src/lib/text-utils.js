// Common Whisper/Moonshine hallucinations on silence, music, or background noise
const HALLUCINATION_PATTERNS = [
  /^[\s\p{P}\p{S}♪♫★☆•…-]+$/u,
  /^\[[^\]]+\]$/u,
  /^\([^)]+\)$/u,
  /^(subtitles by|translated by|amara\.org|captions by|copyright|all rights reserved)/i,
  /^字幕由/u,
];
const SENTENCE_END = /[.!?。！？]["'”’」』）)\]]*$/u;
const ENGLISH_ABBREVIATION = /\b(?:(?:mr|mrs|ms|dr|prof|sen|rep|gov|gen|st|jr|sr)\.|(?:[a-z]\.){2,})$/i;

/**
 * Fix spurious Title Case emitted occasionally by small ASR models (e.g. Moonshine Tiny),
 * which tricks translators into treating ordinary verbs/nouns as proper nouns ("NVIDIA Designs" -> untranslated).
 * Preserves ALL-CAPS acronyms (NVIDIA, AI, GPU, USA) and pronoun "I".
 */
export function normalizeCaseForTranslation(text) {
  if (!text || typeof text !== 'string') return '';
  const words = text.split(/\s+/);
  if (words.length < 4) return text;

  const eligible = words.filter((w) => /^[A-Za-z][A-Za-z'-]{2,}[.,!?;:]?$/.test(w));
  if (eligible.length < 4) return text;

  const titleCased = eligible.filter((w) => /^[A-Z][a-z]/.test(w));
  if (titleCased.length / eligible.length < 0.65) {
    return text;
  }

  let afterSentenceEnd = true;
  return words
    .map((word) => {
      const stripped = word.replace(/[.,!?;:"'()]+$/g, '');
      const isAllCaps = stripped.length >= 2 && /^[A-Z0-9-]+$/.test(stripped);
      const isPronounI = /^I('|’|$)/.test(stripped);

      let out = word;
      if (!afterSentenceEnd && !isAllCaps && !isPronounI && /^[A-Z][a-z]/.test(word)) {
        out = word[0].toLowerCase() + word.slice(1);
      }

      afterSentenceEnd = /[.!?]["')\]]*$/.test(word);
      return out;
    })
    .join(' ');
}

/**
 * Clean raw STT transcript and reject obvious silence hallucinations.
 */
export function cleanTranscript(raw) {
  if (!raw || typeof raw !== 'string') return '';

  const text = raw
    .replace(
      /\[(?:music|applause|laughter|silence|blank_audio|inaudible|background noise|clears throat|coughs?|nhạc|âm nhạc)[^\]]*\]/gi,
      ' '
    )
    .replace(/\((?:music|applause|laughter|silence|inaudible|nhạc)[^)]*\)/gi, ' ')
    .replace(/[♪♫]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return '';

  for (const pattern of HALLUCINATION_PATTERNS) {
    if (pattern.test(text)) return '';
  }

  const words = text.toLowerCase().split(/\s+/);
  if (words.length >= 6) {
    const uniqueRatio = new Set(words).size / words.length;
    if (uniqueRatio < 0.25) return '';
  }

  if (/^(.)\1{4,}$/u.test(text.replace(/\s+/g, ''))) {
    return '';
  }

  return normalizeCaseForTranslation(text);
}

/**
 * Trim duplicate leading words caused by audio overlap between consecutive chunks.
 */
export function deduplicateOverlap(prevText, nextText) {
  return matchTranscriptOverlap(prevText, nextText).text;
}

export function matchTranscriptOverlap(prevText, nextText) {
  const unchanged = { text: nextText?.trim() || '', joinsPrevious: false };
  if (!prevText || !unchanged.text) return unchanged;

  const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const prevWords = prevText.trim().split(/\s+/);
  const nextWords = unchanged.text.split(/\s+/);

  const prevJoined = prevWords.map(norm).filter(Boolean).join(' ');
  const nextJoined = nextWords.map(norm).filter(Boolean).join(' ');
  if (!nextJoined || prevJoined === nextJoined || prevJoined.endsWith(` ${nextJoined}`)) {
    return { text: '', joinsPrevious: false };
  }

  // Chinese and Japanese speech often has no spaces between words.
  // Compare the boundary only when the worker reports overlapping audio.
  const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
  if (cjk.test(prevText) && cjk.test(unchanged.text)) {
    const split = (value) => [...value.matchAll(/[\p{L}\p{M}\p{N}]/gu)];
    const prev = split(prevText);
    const next = split(unchanged.text);
    for (let n = Math.min(40, prev.length, next.length); n >= 3; n--) {
      const prefix = next.slice(0, n);
      if (!prefix.every((m, i) => m[0] === prev[prev.length - n + i][0])) continue;
      if (!prefix.every((m) => cjk.test(m[0]))) continue;
      return { text: next[n] ? unchanged.text.slice(prefix.at(-1).index + prefix.at(-1)[0].length)
        .replace(/^[\s，、。！？,.!?]+/u, '') : '', joinsPrevious: false };
    }
  }

  const maxOverlap = Math.min(prevWords.length, nextWords.length);
  for (let overlap = maxOverlap; overlap >= 1; overlap--) {
    const shared = nextWords.slice(0, overlap).map(norm);
    if (overlap === 1 && (shared[0].length < 4 || nextWords.length === 1)) continue;
    const matches = prevWords.slice(-overlap).every((word, index) => shared[index] && norm(word) === shared[index]);
    if (!matches) continue;

    const previousEnd = prevWords.at(-1);
    const repeatedEnd = nextWords[overlap - 1];
    const nextWord = nextWords[overlap];
    const overlapsWithinSentence = !SENTENCE_END.test(repeatedEnd);
    const duplicatedAtJoin = overlapsWithinSentence && nextWords.length > overlap + 1 &&
      shared.at(-1).length >= 6 && /^[a-z]+$/i.test(nextWord) && norm(nextWord) === shared.at(-1);
    const text = nextWords.slice(overlap + Number(duplicatedAtJoin)).join(' ');
    const joinsPrevious = Boolean(text) && previousEnd.endsWith('.') &&
      !ENGLISH_ABBREVIATION.test(previousEnd) && overlapsWithinSentence;
    return { text, joinsPrevious };
  }

  return unchanged;
}

/**
 * Sends complete sentences together and holds an unfinished tail for the next transcript.
 */
export class SentenceAccumulator {
  constructor(options = {}) {
    this.maxBufferedChunks = options.maxBufferedChunks ?? 3;
    this.maxBufferedChars = options.maxBufferedChars ?? 280;
    this.reset(options.language);
  }

  reset(language = this.language ?? 'en') {
    if (language !== this.language) {
      this.segmenter = new Intl.Segmenter(language, { granularity: 'sentence' });
      this.language = language;
    }
    this.buffer = '';
    this.chunkCount = 0;
  }

  hasPending() {
    return this.buffer.length > 0;
  }

  /**
   * Push a newly transcribed chunk. Returns text ready to translate, or '' if waiting for next clause.
   */
  push(chunkText, { holdLastSentence = false, joinsPrevious = false } = {}) {
    const clean = (chunkText || '').trim();
    if (!clean) return '';

    if (joinsPrevious && this.buffer.endsWith('.') && !ENGLISH_ABBREVIATION.test(this.buffer)) {
      this.buffer = this.buffer.slice(0, -1);
    }
    this.buffer = this.buffer ? `${this.buffer} ${clean}` : clean;
    this.chunkCount++;

    let readyEnd = 0;
    for (const { index, segment } of this.segmenter.segment(this.buffer)) {
      const text = segment.trimEnd();
      if (!SENTENCE_END.test(text)) continue;
      if (this.language === 'en' && ENGLISH_ABBREVIATION.test(text)) continue;
      const end = index + segment.length;
      if (holdLastSentence && end === this.buffer.length && text.endsWith('.')) continue;
      readyEnd = end;
    }

    if (readyEnd === this.buffer.length) return this.flush();
    if (readyEnd > 0) {
      const ready = this.buffer.slice(0, readyEnd).trim();
      this.buffer = this.buffer.slice(readyEnd).trim();
      this.chunkCount = 1;
      return ready;
    }

    if (this.chunkCount >= this.maxBufferedChunks || this.buffer.length >= this.maxBufferedChars) {
      return this.flush();
    }

    return '';
  }

  flush() {
    const out = this.buffer.trim();
    this.buffer = '';
    this.chunkCount = 0;
    return out;
  }
}

/**
 * Split translated text into clean TTS chunks, preferring sentence and clause boundaries.
 */
export function splitTextForTts(text, maxLen = 170) {
  if (!text || typeof text !== 'string') return [];

  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];
  if (normalized.length <= maxLen) return [normalized];

  const sentences = normalized
    .split(/(?<=[.!?。！？;；])\s+/u)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks = [];
  let current = '';

  const pushOversized = (segment) => {
    const clauses = segment.split(/(?<=[,，:：—–])\s+/u).filter(Boolean);
    for (const clause of clauses) {
      if (clause.length <= maxLen) {
        if (!current) {
          current = clause;
        } else if (current.length + 1 + clause.length <= maxLen) {
          current += ' ' + clause;
        } else {
          chunks.push(current);
          current = clause;
        }
      } else {
        if (current) {
          chunks.push(current);
          current = '';
        }
        const words = clause.split(/\s+/);
        for (const word of words) {
          if (word.length > maxLen) {
            if (current) chunks.push(current);
            current = '';
            for (const character of word) {
              if (current && current.length + character.length > maxLen) {
                chunks.push(current);
                current = '';
              }
              current += character;
            }
          } else if (!current) {
            current = word;
          } else if (current.length + 1 + word.length <= maxLen) {
            current += ' ' + word;
          } else {
            chunks.push(current);
            current = word;
          }
        }
      }
    }
  };

  for (const sentence of sentences) {
    if (sentence.length > maxLen) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      pushOversized(sentence);
    } else if (!current) {
      current = sentence;
    } else if (current.length + 1 + sentence.length <= maxLen) {
      current += ' ' + sentence;
    } else {
      chunks.push(current);
      current = sentence;
    }
  }

  if (current) chunks.push(current);
  return chunks;
}
