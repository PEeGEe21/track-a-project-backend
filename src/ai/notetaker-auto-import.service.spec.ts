import { NotetakerAutoImportService } from './notetaker-auto-import.service';
import { RecallMeetingBot } from 'src/integrations/recall/recall-meeting-bot';

describe('Notetaker automatic import', () => {
  afterEach(() => jest.restoreAllMocks());

  it('imports only ready sessions that this worker acquired', async () => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      RECALL_API_KEY: 'test-key',
      RECALL_REGION: 'us-east-1',
    });
    const ready = { bot_id: 'ready' };
    const recording = { bot_id: 'recording' };
    const busy = { bot_id: 'busy' };
    const status = jest
      .spyOn(RecallMeetingBot.prototype, 'status')
      .mockImplementation(async (id) =>
        id === 'ready' ? 'ready' : 'recording',
      );
    const sessions = {
      find: jest.fn().mockResolvedValue([ready, recording, busy]),
      update: jest
        .fn()
        .mockResolvedValueOnce({ affected: 1 })
        .mockResolvedValueOnce({ affected: 1 })
        .mockResolvedValueOnce({ affected: 0 }),
    };
    const captures = { autoImportNotetaker: jest.fn() };
    const service = new NotetakerAutoImportService(
      { getRepository: () => sessions } as any,
      captures as any,
    );

    await service.importReadyMeetings();

    expect(status.mock.calls).toEqual([['ready'], ['recording']]);
    expect(captures.autoImportNotetaker).toHaveBeenCalledTimes(1);
    expect(captures.autoImportNotetaker).toHaveBeenCalledWith(
      ready,
      'test-key',
    );
  });
});
