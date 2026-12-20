import type { CapturedTranscriptEntry } from 'src/typeorm/entities/TaskCapture';

export const MEETING_TRANSCRIPT_LIMIT = 500_000;
export const MEETING_AI_INPUT_LIMIT = 20_000;
const TRANSCRIPT_PART_BUDGET = 15_000;
const MAX_FRAGMENT_LENGTH = 2_000;

type TranscriptRow = {
  entryNumber: number;
  text: string;
  startOffset: number;
};

export function splitMeetingTranscript(entries: CapturedTranscriptEntry[]) {
  const parts: TranscriptRow[][] = [];
  let part: TranscriptRow[] = [];
  let size = 2;

  entries.forEach(({ text }, index) => {
    let remaining = text;
    let startOffset = 0;
    while (remaining) {
      let end = Math.min(remaining.length, MAX_FRAGMENT_LENGTH);
      if (end < remaining.length) {
        const boundary = remaining.lastIndexOf(' ', end);
        if (boundary >= end / 2) end = boundary + 1;
        // Keep surrogate pairs together when a single word spans the limit.
        if (/[\uD800-\uDBFF]/.test(remaining[end - 1])) end--;
      }
      const fragment = {
        entryNumber: index + 1,
        text: remaining.slice(0, end),
      };
      // Reserve space for the optional numeric assignee ID sent with each row.
      const rowSize = JSON.stringify(fragment).length + 36;
      if (size + rowSize + 1 > TRANSCRIPT_PART_BUDGET && part.length) {
        parts.push(part);
        part = [];
        size = 2;
      }
      size += rowSize + (part.length ? 1 : 0);
      part.push({ ...fragment, startOffset });
      startOffset += end;
      remaining = remaining.slice(end);
    }
  });
  if (part.length) parts.push(part);
  return parts;
}

export function formatTranscriptNote(
  startedAt: Date,
  entries: CapturedTranscriptEntry[],
) {
  const lines = entries.map(({ text, startTime, speakerName }) => {
    const offset = Math.floor(
      (Date.parse(startTime ?? '') - startedAt.getTime()) / 1000,
    );
    const time =
      Number.isFinite(offset) && offset >= 0
        ? `[${Math.floor(offset / 60)}:${String(offset % 60).padStart(
            2,
            '0',
          )}] `
        : '';
    return `${time}${speakerName ? `${speakerName}: ` : ''}${text}`;
  });
  return [`Meeting transcript · ${startedAt.toISOString()}`, ...lines].join(
    '\n\n',
  );
}
