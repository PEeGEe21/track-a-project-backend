import { BadRequestException } from '@nestjs/common';
import { CommentTaskCaptureService } from './comment-task-capture.service';
import { Project } from 'src/typeorm/entities/Project';
import { Note } from 'src/typeorm/entities/Note';
import { splitMeetingTranscript } from './meeting-transcript-parts';
import { TaskCapture } from 'src/typeorm/entities/TaskCapture';
import { RecallMeetingBot } from 'src/integrations/recall/recall-meeting-bot';

describe('meeting transcript capture', () => {
  afterEach(() => jest.restoreAllMocks());

  it('filters pending drafts by capture within the authorized project', async () => {
    const query = {
      innerJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      subQuery: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnThis(),
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getQuery: jest.fn().mockReturnValue('(SELECT 1)'),
      }),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
    };
    const dataSource = {
      manager: { getRepository: () => ({ createQueryBuilder: () => query }) },
    };
    const authorization = { assertProjectPermission: jest.fn() };
    const service = new CommentTaskCaptureService(
      dataSource as any,
      authorization as any,
      {} as any,
      {} as any,
    );
    const actor = { userId: 1, role: 'user', email: 'user@example.com' };
    await service.list(actor, 'org', 4, undefined, 'meeting-capture');

    expect(query.where).toHaveBeenCalledWith(
      'capture.organization_id = :organizationId',
      { organizationId: 'org' },
    );
    expect(query.andWhere).toHaveBeenCalledWith(
      'capture.project_id = :projectId',
      { projectId: 4 },
    );
    expect(query.andWhere).toHaveBeenCalledWith('capture.id = :captureId', {
      captureId: 'meeting-capture',
    });
  });

  it('restores a pending notetaker and limits import to its project', async () => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      RECALL_API_KEY: 'test-key',
      RECALL_REGION: 'us-east-1',
    });
    const botId = '07d1432c-01cd-4f04-8905-e8634d082e2a';
    jest.spyOn(RecallMeetingBot.prototype, 'join').mockResolvedValue(botId);
    jest
      .spyOn(RecallMeetingBot.prototype, 'status')
      .mockResolvedValue('recording');
    const leave = jest
      .spyOn(RecallMeetingBot.prototype, 'leave')
      .mockResolvedValue(undefined);
    const session = {
      bot_id: botId,
      organization_id: 'org',
      project_id: 4,
      requested_by_id: 1,
      imported_at: null,
    };
    const claim = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const sessions = {
      insert: jest.fn(),
      createQueryBuilder: () => claim,
      findOne: jest.fn().mockResolvedValue(session),
      findOneBy: jest.fn(async ({ project_id }) =>
        project_id === 4 ? session : null,
      ),
      update: jest.fn(),
    };
    const service = new CommentTaskCaptureService(
      { getRepository: () => sessions } as any,
      { assertProjectPermission: jest.fn() } as any,
      {} as any,
      {} as any,
    );
    const importTranscript = jest
      .spyOn(service, 'importRecallTranscript')
      .mockResolvedValue({ captureId: 'capture', drafts: [] });
    const actor = { userId: 1, role: 'user', email: 'user@example.com' };
    await service.sendMeetingNotetaker(
      actor,
      'org',
      4,
      'https://meet.google.com/abc-defg-hij',
    );

    expect(sessions.insert).toHaveBeenCalledWith(
      expect.objectContaining({ bot_id: botId, project_id: 4 }),
    );
    await expect(service.getPendingNotetaker(actor, 'org', 4)).resolves.toEqual(
      { botId, canStop: true, status: 'recording' },
    );
    await expect(
      service.stopMeetingNotetaker({ ...actor, userId: 2 }, 'org', 4, botId),
    ).rejects.toThrow('Only the person who sent the notetaker can stop it');
    expect(leave).not.toHaveBeenCalled();
    await expect(
      service.stopMeetingNotetaker(actor, 'org', 4, botId),
    ).resolves.toEqual({ stopped: true });
    expect(leave).toHaveBeenCalledWith(botId);
    await expect(
      service.importNotetakerDrafts(actor, 'org', 5, botId),
    ).rejects.toThrow('does not belong to this project');
    expect(importTranscript).not.toHaveBeenCalled();
    await expect(
      service.importNotetakerDrafts(actor, 'org', 4, botId),
    ).resolves.toEqual({ captureId: 'capture', drafts: [] });
    expect(sessions.update).toHaveBeenCalledWith(
      expect.objectContaining({ project_id: 4 }),
      expect.objectContaining({
        imported_at: expect.any(Date),
        capture_id: 'capture',
      }),
    );
  });

  it('creates valid batch items and reports failures for individual drafts', async () => {
    const service = new CommentTaskCaptureService(
      {} as any,
      { assertProjectPermission: jest.fn() } as any,
      {} as any,
      {} as any,
    );
    const actor = { userId: 1, role: 'user', email: 'user@example.com' };
    const review = jest
      .spyOn(service, 'review')
      .mockResolvedValueOnce({ task_id: 7 } as any)
      .mockRejectedValueOnce(new BadRequestException('Choose a valid due date'))
      .mockResolvedValueOnce({ task_id: 8 } as any);

    await expect(
      service.createSelectedDrafts(actor, 'org', 4, {
        drafts: [
          { draftId: 'first', assigneeId: '42', dueDate: '2026-12-14' },
          { draftId: 'second', dueDate: '2026-02-30' },
          { draftId: 'third', assigneeId: null, dueDate: null },
        ],
      }),
    ).resolves.toEqual({
      results: [
        { draftId: 'first', taskId: 7 },
        { draftId: 'second', error: 'Choose a valid due date' },
        { draftId: 'third', taskId: 8 },
      ],
    });
    expect(review).toHaveBeenLastCalledWith(actor, 'org', 4, 'third', {
      action: 'create',
      assigneeId: null,
      dueDate: null,
    });
  });

  it('saves timestamped drafts and returns them on a repeat import', async () => {
    const startTime = '2026-12-11T09:00:00Z';
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async (url) =>
        String(url).includes('/entries')
          ? Response.json({
              transcriptEntries: [
                {
                  text: 'Send the designs.',
                  startTime: '2026-12-11T09:01:12Z',
                },
              ],
            })
          : Response.json({ state: 'FILE_GENERATED', startTime }),
      );
    let capture: Partial<TaskCapture> | undefined;
    const captures = {
      findOneBy: jest.fn(async () => capture),
      findOne: jest.fn(async () => capture),
      update: jest.fn(async (_criteria, changes) => {
        if (changes.completed_transcript_parts) Object.assign(capture, changes);
      }),
      create: jest.fn((value) => value),
      save: jest.fn(async (value) => (capture = { id: 'capture', ...value })),
    };
    let storedDrafts: unknown[] = [];
    const drafts = {
      findBy: jest.fn(async () => storedDrafts),
      create: jest.fn((value) => value),
      save: jest.fn(async (value) => (storedDrafts = value)),
    };
    const getRepository = (entity) =>
      entity === Project
        ? { findOne: async () => ({ id: 4 }) }
        : entity === TaskCapture
          ? captures
          : drafts;
    const dataSource = {
      manager: { getRepository },
      getRepository,
      transaction: jest.fn((work) => work({ getRepository })),
    };
    const memberQuery = {
      take: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([{ id: 42, first_name: 'Sam' }]),
    };
    const ai = {
      assist: jest.fn(async () => ({
        draft: JSON.stringify([
          {
            title: 'Send designs',
            description: '',
            entryNumber: 1,
            assigneeId: '42',
            dueDate: '2026-12-14',
          },
          {
            title: 'Confirm delivery',
            description: '',
            entryNumber: 1,
            assigneeId: '99',
            dueDate: '2026-02-30',
          },
        ]),
      })),
    };
    const service = new CommentTaskCaptureService(
      dataSource as any,
      { assertProjectPermission: jest.fn() } as any,
      ai as any,
      {} as any,
    );
    jest
      .spyOn(service as any, 'eligibleAssignees')
      .mockReturnValue(memberQuery);
    const actor = { userId: 1, role: 'user', email: 'user@example.com' };
    const resource = 'conferenceRecords/record/transcripts/transcript';
    const first = await service.importMeetingTranscript(
      actor,
      'org',
      4,
      resource,
      'test-token',
    );
    const repeat = await service.importMeetingTranscript(
      actor,
      'org',
      4,
      resource,
      'test-token',
    );

    expect(first.drafts).toEqual([
      {
        title: 'Send designs',
        description: null,
        proposed_assignee_id: '42',
        proposed_due_date: '2026-12-14',
        source_offset_seconds: 72,
        capture_id: 'capture',
      },
      {
        title: 'Confirm delivery',
        description: null,
        proposed_assignee_id: null,
        proposed_due_date: null,
        source_offset_seconds: 72,
        capture_id: 'capture',
      },
    ]);
    expect(repeat).toEqual(first);
    expect(ai.assist).toHaveBeenCalledTimes(1);
    expect(captures.save).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('stores a long transcript, processes one bounded part at a time, and saves one complete personal note', async () => {
    const occurredAt = new Date('2026-12-11T09:00:00Z');
    const entries = [
      {
        text: 'Quoted "discussion" 😀 '.repeat(1800),
        speakerName: 'Sam',
        startTime: occurredAt.toISOString(),
      },
      { text: 'Last follow-up.', startTime: '2026-12-11T11:00:00Z' },
    ];
    const parts = splitMeetingTranscript(entries);
    expect(parts.length).toBeGreaterThan(1);
    expect(
      parts
        .flat()
        .filter((row) => row.entryNumber === 1)
        .map((row) => row.text)
        .join(''),
    ).toBe(entries[0].text);

    let capture: Partial<TaskCapture>;
    const captures = {
      findOneBy: jest.fn(async () => capture),
      findOne: jest.fn(async () => capture),
      create: jest.fn((data) => data),
      save: jest.fn(async (data) => (capture = { id: 'capture', ...data })),
      update: jest.fn(async (_criteria, data) => Object.assign(capture, data)),
    };
    const savedDrafts = [];
    const drafts = {
      findBy: jest.fn(async () => [...savedDrafts]),
      create: jest.fn((data) => data),
      save: jest.fn(async (data) => savedDrafts.push(...data)),
    };
    let savedNote;
    const notes = {
      findOneBy: jest.fn(async () => savedNote),
      findOne: jest.fn(async ({ where }) =>
        savedNote?.user.id === where.user.id &&
        savedNote.organization_id === where.organization_id &&
        savedNote.meeting_capture_id === where.meeting_capture_id
          ? { id: savedNote.id }
          : null,
      ),
      maximum: jest.fn(async () => 3),
      create: jest.fn((data) => data),
      save: jest.fn(async (data) => (savedNote = { id: 9, ...data })),
    };
    const getRepository = (entity) =>
      entity === Project
        ? { findOne: async () => ({ id: 4 }) }
        : entity === TaskCapture
          ? captures
          : entity === Note
            ? notes
            : drafts;
    const manager = { getRepository };
    const authorization = { assertProjectPermission: jest.fn() };
    const ai = {
      assist: jest.fn(async (_actor, _org, { input }) => {
        expect(input.length).toBeLessThanOrEqual(20_000);
        const { transcript } = JSON.parse(input);
        return {
          draft: JSON.stringify([
            {
              title: 'Follow up',
              description: '',
              entryNumber: transcript.at(-1).entryNumber,
            },
          ]),
        };
      }),
    };
    const service = new CommentTaskCaptureService(
      { getRepository, manager, transaction: (work) => work(manager) } as any,
      authorization as any,
      ai as any,
      {} as any,
    );
    jest.spyOn(service as any, 'eligibleAssignees').mockReturnValue({
      take: () => ({ getMany: async () => [] }),
    });

    const actor = { userId: 1, role: 'user', email: 'user@example.com' };
    await expect(
      (service as any).saveMeetingDrafts(actor, 'org', 4, {
        source: 'meeting_transcript',
        sourceRecordId: 'recall:meeting',
        startTime: occurredAt.toISOString(),
        entries,
      }),
    ).resolves.toEqual({ captureId: 'capture', drafts: [] });
    expect(ai.assist).not.toHaveBeenCalled();
    const transcript = await service.getMeetingCaptureTranscript(
      actor,
      'org',
      4,
      'capture',
    );
    expect(transcript.entries).toEqual(entries);
    expect(transcript.savedNoteId).toBeNull();
    expect(transcript.parts).toHaveLength(parts.length);
    expect(transcript.parts[0].generated).toBe(false);

    await service.generateMeetingDraftPart(
      actor,
      'org',
      4,
      'capture',
      parts.length,
    );
    await service.generateMeetingDraftPart(
      actor,
      'org',
      4,
      'capture',
      parts.length,
    );
    await service.generateMeetingDraftPart(actor, 'org', 4, 'capture', 1);
    expect(ai.assist).toHaveBeenCalledTimes(2);
    expect(savedDrafts).toHaveLength(1);
    expect(savedDrafts[0]).toMatchObject({ source_offset_seconds: 7200 });

    await expect(
      service.saveMeetingTranscriptNote(actor, 'org', 4, 'capture'),
    ).resolves.toEqual({ noteId: 9, alreadySaved: false });
    await expect(
      service.saveMeetingTranscriptNote(actor, 'org', 4, 'capture'),
    ).resolves.toEqual({ noteId: 9, alreadySaved: true });
    expect(notes.save).toHaveBeenCalledTimes(1);
    expect(savedNote.note).toContain(entries[0].text);
    expect(savedNote.note).toContain('[120:00] Last follow-up.');
    expect(savedNote.user).toEqual({ id: actor.userId });
    await expect(
      service.getMeetingCaptureTranscript(actor, 'org', 4, 'capture'),
    ).resolves.toMatchObject({ savedNoteId: 9 });
    await expect(
      service.getMeetingCaptureTranscript(
        { ...actor, userId: 2 },
        'org',
        4,
        'capture',
      ),
    ).resolves.toMatchObject({ savedNoteId: null });
  });
});
