import { RecallMeetingBot } from '../src/integrations/recall/recall-meeting-bot';
import { fetchGoogleMeetTranscript } from '../src/integrations/google-meet/google-meet-transcripts';

async function main() {
  const [, , resource, projectId, noticeFlag] = process.argv;
  const recallKey = process.env.RECALL_API_KEY ?? '';
  const recallRegion = process.env.RECALL_REGION ?? 'us-east-1';
  if (resource === 'send-bot') {
    if (!projectId || noticeFlag !== '--participants-informed') {
      throw new Error(
        'Use send-bot <Google Meet URL> --participants-informed after notifying participants.',
      );
    }
    const botId = await new RecallMeetingBot(recallRegion, recallKey).join(
      projectId,
    );
    console.log(JSON.stringify({ botId }));
    return;
  }

  const botId = resource?.startsWith('recall:')
    ? resource.slice('recall:'.length)
    : undefined;
  const accessToken = process.env.GOOGLE_MEET_ACCESS_TOKEN;
  if (botId !== undefined ? !botId || !recallKey : !resource || !accessToken) {
    throw new Error(
      'Use a Google transcript resource with GOOGLE_MEET_ACCESS_TOKEN, or recall:<bot-id> with RECALL_API_KEY.',
    );
  }

  if (projectId) {
    const {
      TAILPOINT_API_URL,
      TAILPOINT_ACCESS_TOKEN,
      TAILPOINT_ORGANIZATION_ID,
    } = process.env;
    if (
      !/^[1-9]\d*$/.test(projectId) ||
      !TAILPOINT_API_URL ||
      !TAILPOINT_ACCESS_TOKEN ||
      !TAILPOINT_ORGANIZATION_ID
    ) {
      throw new Error(
        'Import requires a project ID, TAILPOINT_API_URL including /api, TAILPOINT_ACCESS_TOKEN and TAILPOINT_ORGANIZATION_ID.',
      );
    }

    const base = new URL(TAILPOINT_API_URL);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(
      base.hostname,
    );
    if (
      base.protocol !== 'https:' &&
      !(base.protocol === 'http:' && loopback)
    ) {
      throw new Error('TAILPOINT_API_URL must use HTTPS or local HTTP.');
    }
    const path = botId
      ? `recall-meetings/${encodeURIComponent(botId)}/task-drafts`
      : 'meeting-transcripts/task-drafts';
    const url = new URL(
      `${base.pathname.replace(/\/$/, '')}/ai/projects/${projectId}/${path}`,
      base.origin,
    );
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(200_000),
      headers: {
        Authorization: `Bearer ${TAILPOINT_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
        'x-organization-id': TAILPOINT_ORGANIZATION_ID,
        ...(botId
          ? { 'x-recall-api-key': recallKey }
          : { 'x-google-meet-access-token': accessToken }),
      },
      body: JSON.stringify(botId ? {} : { resource }),
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(
        result.message || `Tailpoint import failed (HTTP ${response.status})`,
      );
    }
    console.log(
      JSON.stringify({
        captureId: result.captureId,
        draftCount: result.drafts.length,
      }),
    );
    return;
  }

  if (botId) {
    const transcript = await new RecallMeetingBot(
      recallRegion,
      recallKey,
    ).transcript(botId);
    console.log(
      JSON.stringify({
        entryCount: transcript.entries.length,
        startTime: transcript.startTime,
      }),
    );
    return;
  }

  const transcript = await fetchGoogleMeetTranscript(resource, accessToken);
  console.log(
    JSON.stringify({
      state: 'FILE_GENERATED',
      entryCount: transcript.entries.length,
      startTime: transcript.startTime,
      endTime: transcript.endTime,
    }),
  );
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
