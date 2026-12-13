import { fetchGoogleMeetTranscript } from './google-meet-transcripts';

describe('fetchGoogleMeetTranscript', () => {
  const resource = 'conferenceRecords/record/transcripts/transcript';

  afterEach(() => jest.restoreAllMocks());

  it('loads ready transcript entries in order across pages', async () => {
    const first = {
      name: `${resource}/entries/first`,
      participant: 'conferenceRecords/record/participants/speaker',
      text: 'Review the design.',
      languageCode: 'en',
      startTime: '2026-12-10T09:00:00Z',
      endTime: '2026-12-10T09:00:02Z',
    };
    const second = { ...first, name: `${resource}/entries/second` };
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(Response.json({ state: 'FILE_GENERATED' }))
      .mockResolvedValueOnce(
        Response.json({ transcriptEntries: [first], nextPageToken: 'page+2' }),
      )
      .mockResolvedValueOnce(Response.json({ transcriptEntries: [second] }));

    const transcript = await fetchGoogleMeetTranscript(resource, 'test-token');

    expect(transcript).toMatchObject({
      source: 'meeting_transcript',
      sourceRecordId: resource,
      entries: [first, second],
    });
    const [finalUrl, request] = fetchMock.mock.calls[2];
    expect((finalUrl as URL).searchParams.get('pageToken')).toBe('page+2');
    expect(request).toMatchObject({
      headers: { Authorization: 'Bearer test-token' },
      redirect: 'error',
    });
  });

  it('waits for the transcript file to be generated before reading entries', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(Response.json({ state: 'ENDED' }));

    await expect(
      fetchGoogleMeetTranscript(resource, 'test-token'),
    ).rejects.toThrow('has not finished generating');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects external URLs before sending credentials', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');

    await expect(
      fetchGoogleMeetTranscript('https://example.com/transcript', 'test-token'),
    ).rejects.toThrow('Expected a Google Meet transcript resource name');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
