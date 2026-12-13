const MEET_API = 'https://meet.googleapis.com/v2/';
const TRANSCRIPT_RESOURCE =
  /^conferenceRecords\/[A-Za-z0-9_-]+\/transcripts\/[A-Za-z0-9_-]+$/;

type TranscriptMetadata = {
  state: string;
  startTime?: string;
  endTime?: string;
};

type TranscriptEntry = {
  name: string;
  participant: string;
  text: string;
  languageCode: string;
  startTime: string;
  endTime: string;
};

type TranscriptPage = {
  transcriptEntries?: TranscriptEntry[];
  nextPageToken?: string;
};

export async function fetchGoogleMeetTranscript(
  resource: string,
  accessToken: string,
) {
  if (!TRANSCRIPT_RESOURCE.test(resource)) {
    throw new Error('Expected a Google Meet transcript resource name');
  }
  if (!accessToken.trim()) {
    throw new Error('A Google OAuth access token is required');
  }

  const signal = AbortSignal.timeout(30_000);
  async function request<T>(url: URL): Promise<T> {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: 'error',
      signal,
    });
    if (!response.ok) {
      throw new Error(
        `Google Meet transcript request failed (HTTP ${response.status})`,
      );
    }
    return (await response.json()) as T;
  }

  const metadata = await request<TranscriptMetadata>(
    new URL(resource, MEET_API),
  );
  if (metadata.state !== 'FILE_GENERATED') {
    throw new Error('Google Meet has not finished generating this transcript');
  }

  const entries: TranscriptEntry[] = [];
  const seenPageTokens = new Set<string>();
  let pageToken: string | undefined;
  do {
    const pageUrl = new URL(`${resource}/entries`, MEET_API);
    pageUrl.searchParams.set('pageSize', '100');
    if (pageToken) pageUrl.searchParams.set('pageToken', pageToken);
    const page = await request<TranscriptPage>(pageUrl);
    entries.push(...(page.transcriptEntries ?? []));
    pageToken = page.nextPageToken;
    if (pageToken) {
      if (seenPageTokens.has(pageToken)) {
        throw new Error(
          'Google Meet returned a repeated transcript page token',
        );
      }
      seenPageTokens.add(pageToken);
    }
  } while (pageToken);

  return {
    source: 'meeting_transcript' as const,
    sourceRecordId: resource,
    startTime: metadata.startTime,
    endTime: metadata.endTime,
    entries,
  };
}
