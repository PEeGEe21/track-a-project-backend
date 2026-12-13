import { RecallMeetingBot } from './recall-meeting-bot';

describe('Recall Meeting Bot pilot', () => {
  const botId = '07d1432c-01cd-4f04-8905-e8634d082e2a';
  const bot = new RecallMeetingBot('us-east-1', 'test-key');

  afterEach(() => jest.restoreAllMocks());

  it('reports readiness only after the completed transcript has a download URL', async () => {
    const botWithTranscript = (downloadUrl?: string) => ({
      status_changes: [{ code: 'call_ended' }],
      recordings: [
        {
          media_shortcuts: {
            transcript: {
              status: { code: 'done' },
              data: { download_url: downloadUrl },
            },
          },
        },
      ],
    });
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(Response.json(botWithTranscript()))
      .mockResolvedValueOnce(
        Response.json(
          botWithTranscript('https://example.s3.amazonaws.com/transcript.json'),
        ),
      );

    await expect(bot.status(botId)).resolves.toBe('processing');
    await expect(bot.status(botId)).resolves.toBe('ready');
  });

  it('sends a visible notetaker with transcription enabled', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(Response.json({ id: botId }));
    await expect(
      bot.join('https://meet.google.com/abc-defg-hij'),
    ).resolves.toBe(botId);
    const [url, request] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('https://us-east-1.recall.ai/api/v1/bot/');
    expect(JSON.parse(String(request.body))).toMatchObject({
      meeting_url: 'https://meet.google.com/abc-defg-hij',
      bot_name: 'Tailpoint Notetaker',
      recording_config: {
        video_mixed_mp4: null,
        transcript: { provider: { recallai_streaming: {} } },
      },
    });
  });

  it('removes a bot using a POST without requiring a response body', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response(null, { status: 200 }));
    await expect(bot.leave(botId)).resolves.toBeUndefined();
    const [url, request] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(
      `https://us-east-1.recall.ai/api/v1/bot/${botId}/leave_call/`,
    );
    expect(request.method).toBe('POST');
  });

  it('downloads a completed transcript and maps its timestamps without forwarding credentials', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        Response.json({
          recordings: [
            {
              started_at: '2026-12-11T09:00:00Z',
              media_shortcuts: {
                transcript: {
                  status: { code: 'done' },
                  data: {
                    download_url:
                      'https://example.s3.amazonaws.com/transcript.json',
                  },
                },
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json([
          {
            participant: { name: 'Sam Doe' },
            words: [
              { text: 'Send', start_timestamp: { relative: 72 } },
              { text: 'designs' },
            ],
          },
        ]),
      );
    await expect(bot.transcript(botId)).resolves.toMatchObject({
      sourceRecordId: `recall:${botId}`,
      entries: [
        {
          text: 'Send designs',
          speakerName: 'Sam Doe',
          startTime: '2026-12-11T09:01:12.000Z',
        },
      ],
    });
    const [, downloadOptions] = fetchMock.mock.calls[1];
    expect(downloadOptions.headers).toBeUndefined();
    expect(downloadOptions.redirect).toBe('error');
  });
});
