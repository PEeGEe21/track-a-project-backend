import { ForbiddenException } from '@nestjs/common';
import { MeetingRecapEmailService } from './meeting-recap-email.service';

describe('Meeting recap emails', () => {
  const captureId = '07d1432c-01cd-4f04-8905-e8634d082e2a';
  let sessions: { find: jest.Mock; update: jest.Mock };
  let authorization: { assertProjectPermission: jest.Mock };
  let mailing: { sendMeetingRecap: jest.Mock };
  let ai: { assist: jest.Mock };
  let service: MeetingRecapEmailService;
  let transcriptText: string;

  beforeEach(() => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      MAIL_HOST: 'smtp.example.com',
    });
    sessions = {
      find: jest.fn().mockResolvedValue([
        {
          bot_id: 'bot',
          requested_by_id: 9,
          organization_id: 'org',
          project_id: 4,
          capture_id: captureId,
          recap_email_next_at: new Date(),
        },
      ]),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    authorization = {
      assertProjectPermission: jest
        .fn()
        .mockResolvedValue({ project: { title: 'Design <team>' } }),
    };
    ai = {
      assist: jest
        .fn()
        .mockResolvedValue({ draft: 'The team approved <designs>.' }),
    };
    mailing = { sendMeetingRecap: jest.fn().mockResolvedValue(undefined) };
    transcriptText = 'Designs approved.';
    const repos = {
      ProjectMeetingNotetaker: sessions,
      User: {
        findOneBy: jest.fn().mockResolvedValue({
          id: 9,
          email: 'requester@example.com',
          role: 'user',
        }),
      },
      Organization: {
        findOneBy: jest.fn().mockResolvedValue({ slug: 'design' }),
      },
      TaskCapture: {
        findOne: jest.fn().mockImplementation(async () => ({
          transcript_entries: [{ text: transcriptText }],
        })),
      },
      TaskCaptureDraft: {
        find: jest.fn().mockResolvedValue([{ title: 'Send <designs>' }]),
      },
    };
    service = new MeetingRecapEmailService(
      { getRepository: (entity) => repos[entity.name] } as any,
      authorization as any,
      ai as any,
      mailing as any,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it('sends a recap to the requester with a link scoped to the capture', async () => {
    await service.deliverMeetingRecaps();

    const message = mailing.sendMeetingRecap.mock.calls[0][0];
    expect(message.to).toBe('requester@example.com');
    expect(message.text).toContain(
      `/design/projects/4/redesign?tab=messages&meetingCapture=${captureId}`,
    );
    expect(message.html).toContain('Send &lt;designs&gt;');
    expect(message.html).toContain('approved &lt;designs&gt;');
    expect(sessions.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ bot_id: 'bot' }),
      { recap_email_next_at: null, recap_email_sent_at: expect.any(Date) },
    );
  });

  it('links a long transcript without sending it in one AI request', async () => {
    transcriptText = 'x'.repeat(20_001);
    await service.deliverMeetingRecaps();

    expect(ai.assist).not.toHaveBeenCalled();
    expect(mailing.sendMeetingRecap.mock.calls[0][0].text).toContain(
      'generate task drafts one part at a time',
    );
  });

  it('skips requests the worker did not acquire and avoids generating a recap', async () => {
    sessions.update.mockResolvedValueOnce({ affected: 0 });
    await service.deliverMeetingRecaps();

    expect(ai.assist).not.toHaveBeenCalled();
    expect(mailing.sendMeetingRecap).not.toHaveBeenCalled();
  });

  it('keeps the delivery scheduled when SMTP rejects the message', async () => {
    mailing.sendMeetingRecap.mockRejectedValue(new Error('SMTP unavailable'));
    await service.deliverMeetingRecaps();

    expect(sessions.update).toHaveBeenCalledTimes(1);
    expect(sessions.update).toHaveBeenCalledWith(
      expect.objectContaining({ bot_id: 'bot' }),
      { recap_email_next_at: expect.any(Date) },
    );
  });

  it('does not disclose meeting details when the requester loses access', async () => {
    authorization.assertProjectPermission.mockRejectedValue(
      new ForbiddenException(),
    );
    await service.deliverMeetingRecaps();

    expect(ai.assist).not.toHaveBeenCalled();
    expect(mailing.sendMeetingRecap).not.toHaveBeenCalled();
  });
});
