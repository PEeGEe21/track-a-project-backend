const REGIONS = ['us-east-1', 'us-west-2', 'eu-central-1', 'ap-northeast-1'];
const BOT_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

type RecallBot = {
  id: string;
  status_changes?: Array<{ code: string; created_at?: string }>;
  recordings?: Array<{
    started_at?: string;
    media_shortcuts?: {
      transcript?: {
        status?: { code?: string };
        data?: { download_url?: string };
      };
    };
  }>;
};

type TranscriptSegment = {
  participant?: { name?: string | null };
  words: Array<{
    text: string;
    start_timestamp?: { absolute?: string; relative?: number };
  }>;
};

export class RecallMeetingBot {
  private readonly api: string;

  constructor(
    region: string,
    private readonly apiKey: string,
  ) {
    if (!REGIONS.includes(region) || !apiKey.trim()) {
      throw new Error('A supported Recall region and API key are required');
    }
    this.api = `https://${region}.recall.ai/api/v1/`;
  }

  private async request(path: string, body?: object): Promise<RecallBot> {
    const response = await fetch(new URL(path, this.api), {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: this.apiKey,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new Error(`Recall bot request failed (HTTP ${response.status})`);
    }
    return response.json();
  }

  async join(meetingLink: string) {
    const meeting = new URL(meetingLink);
    if (
      meeting.origin !== 'https://meet.google.com' ||
      meeting.username ||
      meeting.password ||
      !/^\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(meeting.pathname)
    ) {
      throw new Error('Use a standard https://meet.google.com meeting link');
    }
    const bot = await this.request('bot/', {
      meeting_url: meeting.origin + meeting.pathname,
      bot_name: 'Tailpoint Notetaker',
      recording_config: {
        video_mixed_mp4: null,
        transcript: {
          provider: {
            recallai_streaming: {
              mode: 'prioritize_accuracy',
              language_code: 'auto',
            },
          },
        },
      },
    });
    return bot.id;
  }

  async status(botId: string) {
    if (!BOT_ID.test(botId))
      throw new Error('A valid Recall bot ID is required');
    const bot = await this.request(`bot/${botId}/`);
    const state = bot.status_changes?.at(-1)?.code;
    if (state === 'in_call_recording') return 'recording';
    if (state === 'in_call_not_recording') return 'paused';
    if (state === 'joining_call' || state === 'in_waiting_room')
      return 'joining';
    if (state === 'fatal' || (bot.recordings?.length ?? 0) > 1) return 'failed';
    if (
      bot.recordings?.some(
        ({ media_shortcuts }) =>
          media_shortcuts?.transcript?.status?.code === 'done' &&
          media_shortcuts.transcript.data?.download_url,
      )
    )
      return 'ready';
    if (state === 'call_ended' || state === 'done') return 'processing';
    return 'unknown';
  }

  async leave(botId: string): Promise<void> {
    if (!BOT_ID.test(botId))
      throw new Error('A valid Recall bot ID is required');
    const response = await fetch(
      new URL(`bot/${botId}/leave_call/`, this.api),
      {
        method: 'POST',
        headers: { Authorization: this.apiKey },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (response.ok) return;
    if (response.status === 400) {
      const bot = await this.request(`bot/${botId}/`);
      const state = bot.status_changes?.at(-1)?.code;
      if (state && ['call_ended', 'done'].includes(state)) return;
    }
    throw new Error(
      `Recall could not remove the notetaker (HTTP ${response.status})`,
    );
  }

  async transcript(botId: string) {
    if (!BOT_ID.test(botId))
      throw new Error('A valid Recall bot ID is required');
    const bot = await this.request(`bot/${botId}/`);
    const recordings = bot.recordings ?? [];
    const completed = recordings.filter(
      ({ media_shortcuts }) =>
        media_shortcuts?.transcript?.status?.code === 'done' &&
        media_shortcuts.transcript.data?.download_url,
    );
    if (recordings.length !== 1 || completed.length !== 1) {
      const status = bot.status_changes?.at(-1)?.code ?? 'unknown';
      if (
        status.startsWith('in_call') ||
        status === 'joining_call' ||
        status === 'in_waiting_room'
      ) {
        throw new Error(
          'The notetaker is still in the call or waiting to join. End the meeting, then try importing again.',
        );
      }
      if (recordings.length <= 1 && status !== 'fatal') {
        throw new Error(
          'The transcript is still processing or unavailable. Try again after Recall finishes.',
        );
      }
      throw new Error(
        `Expected one completed Recall transcript (bot status: ${status})`,
      );
    }

    const recording = completed[0];
    const startTime =
      recording.started_at ??
      bot.status_changes
        ?.filter(({ code }) => code === 'in_call_recording')
        .at(-1)?.created_at;
    const url = new URL(recording.media_shortcuts.transcript.data.download_url);
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      !/(?:^|\.)s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/i.test(url.hostname)
    ) {
      throw new Error('Recall provided an unsupported transcript download URL');
    }
    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new Error(
        `Recall transcript download failed (HTTP ${response.status})`,
      );
    }

    const segments: TranscriptSegment[] = await response.json();
    const startedAt = Date.parse(startTime ?? '');
    const entries = segments.map(({ words, participant }) => {
      const timestamp = words[0]?.start_timestamp;
      const relative = timestamp?.relative;
      const relativeStart =
        typeof relative === 'number'
          ? new Date(startedAt + relative * 1000)
          : null;
      return {
        ...(typeof participant?.name === 'string'
          ? { speakerName: participant.name }
          : {}),
        text: words.map(({ text }) => text).join(' '),
        startTime:
          timestamp?.absolute ??
          (relativeStart && Number.isFinite(relativeStart.getTime())
            ? relativeStart.toISOString()
            : undefined),
      };
    });
    return {
      source: 'meeting_transcript' as const,
      sourceRecordId: `recall:${botId.toLowerCase()}`,
      startTime,
      entries,
    };
  }
}
