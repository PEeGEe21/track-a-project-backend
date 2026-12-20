import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  ServiceUnavailableException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import {
  AuthorizationService,
  ProjectPermission,
} from 'src/common/authorization/authorization.service';
import { AuthUser } from 'src/types/users';
import { ProjectComment } from 'src/typeorm/entities/ProjectComment';
import {
  TaskCapture,
  TaskCaptureSource,
} from 'src/typeorm/entities/TaskCapture';
import { TaskCaptureDraft } from 'src/typeorm/entities/TaskCaptureDraft';
import { DataSource, EntityManager, IsNull, Not } from 'typeorm';
import { Task } from 'src/typeorm/entities/Task';
import { Status } from 'src/typeorm/entities/Status';
import { TasksService } from 'src/tasks/services/tasks.service';
import {
  CreateSelectedTaskDraftsDto,
  ReviewCommentTaskDraftDto,
} from './dto/review-comment-task-draft.dto';
import { AiAssistanceService } from './ai-assistance.service';

import { User } from 'src/typeorm/entities/User';
import { ProjectPeer } from 'src/typeorm/entities/ProjectPeer';
import { UserOrganization } from 'src/typeorm/entities/UserOrganization';
import { ProjectPeerStatus } from 'src/utils/constants/projectPeerEnums';
import { ProjectMeetingNotetaker } from 'src/typeorm/entities/ProjectMeetingNotetaker';
import { Project } from 'src/typeorm/entities/Project';
import { Note } from 'src/typeorm/entities/Note';
import {
  formatTranscriptNote,
  MEETING_AI_INPUT_LIMIT,
  MEETING_TRANSCRIPT_LIMIT,
  splitMeetingTranscript,
} from './meeting-transcript-parts';
import { fetchGoogleMeetTranscript } from 'src/integrations/google-meet/google-meet-transcripts';

import { RecallMeetingBot } from 'src/integrations/recall/recall-meeting-bot';

const IMPORT_LEASE_MS = 15 * 60_000;

@Injectable()
export class CommentTaskCaptureService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly ai: AiAssistanceService,
    private readonly tasks: TasksService,
  ) {}

  private projectDrafts(
    manager: EntityManager,
    organizationId: string,
    projectId: number,
    source?: TaskCaptureSource,
  ) {
    const query = manager
      .getRepository(TaskCaptureDraft)
      .createQueryBuilder('draft')
      .innerJoinAndSelect('draft.capture', 'capture')
      .where('capture.organization_id = :organizationId', { organizationId })
      .andWhere('capture.project_id = :projectId', { projectId });

    const visibleComment = query
      .subQuery()
      .select('1')
      .from(ProjectComment, 'comment')
      .where('comment.id = capture.source_record_id')
      .andWhere('comment.projectId = capture.project_id')
      .getQuery();

    query.andWhere(
      `(capture.source = :meetingSource OR (capture.source = :commentSource AND EXISTS ${visibleComment}))`,
      { meetingSource: 'meeting_transcript', commentSource: 'comment' },
    );

    if (source) query.andWhere('capture.source = :source', { source });
    return query;
  }

  async list(
    actor: AuthUser,
    organizationId: string,
    projectId: number,
    source?: TaskCaptureSource,
    captureId?: string,
  ) {
    await this.authorization.assertProjectPermission(
      actor,
      organizationId,
      projectId,
      ProjectPermission.VIEW,
    );
    const drafts = this.projectDrafts(
      this.dataSource.manager,
      organizationId,
      projectId,
      source,
    );
    if (captureId) drafts.andWhere('capture.id = :captureId', { captureId });
    return drafts
      .andWhere('draft.state = :state', { state: 'pending' })
      .orderBy('draft.created_at', 'DESC')
      .addOrderBy('draft.id', 'DESC')
      .take(100)
      .getMany();
  }

  async generate(
    actor: AuthUser,
    organizationId: string,
    projectId: number,
    commentId: string,
  ) {
    await this.authorization.assertProjectPermission(
      actor,
      organizationId,
      projectId,
      ProjectPermission.CONTRIBUTE,
    );

    const commentScope = { id: commentId, projectId };
    const comment = await this.dataSource
      .getRepository(ProjectComment)
      .findOneBy(commentScope);
    if (!comment) throw new NotFoundException('Project comment not found');

    const input = comment.content?.trim();
    if (!input || input.length > 20_000) {
      throw new BadRequestException(
        'The comment must contain 1 to 20,000 characters',
      );
    }

    const captureScope = {
      organization_id: organizationId,
      project_id: projectId,
      source: 'comment' as const,
      idempotency_key: createHash('sha256')
        .update(commentId)
        .update(input)
        .digest('hex'),
    };
    const existing = await this.dataSource
      .getRepository(TaskCapture)
      .findOneBy(captureScope);
    if (existing) {
      const drafts = await this.dataSource
        .getRepository(TaskCaptureDraft)
        .findBy({ capture_id: existing.id });
      return { captureId: existing.id, drafts };
    }

    const result = await this.ai.assist(actor, organizationId, {
      featureId: 'extract_comment_tasks',
      input,
    });
    const candidates = this.parseDrafts(result.draft);

    return this.dataSource.transaction(async (manager) => {
      const current = await manager.getRepository(ProjectComment).findOne({
        where: commentScope,
        lock: { mode: 'pessimistic_write' },
      });
      if (current?.content?.trim() !== input) {
        throw new ConflictException(
          'The comment changed during extraction. Try again.',
        );
      }

      const captures = manager.getRepository(TaskCapture);
      const drafts = manager.getRepository(TaskCaptureDraft);
      const saved = await captures.findOneBy(captureScope);
      if (saved) {
        return {
          captureId: saved.id,
          drafts: await drafts.findBy({ capture_id: saved.id }),
        };
      }

      const capture = await captures.save(
        captures.create({
          ...captureScope,
          source_record_id: commentId,
          occurred_at: comment.created_at,
        }),
      );
      const created = await drafts.save(
        drafts.create(
          candidates.map(({ title, description }) => ({
            title,
            description,
            capture_id: capture.id,
          })),
        ),
      );
      return { captureId: capture.id, drafts: created };
    });
  }

  async importMeetingTranscript(
    actor: AuthUser,
    organizationId: string,
    projectId: number,
    resource: string,
    accessToken: string,
  ) {
    await this.authorization.assertProjectPermission(
      actor,
      organizationId,
      projectId,
      ProjectPermission.CONTRIBUTE,
    );
    if (!accessToken?.trim()) {
      throw new BadRequestException(
        'A Google Meet OAuth access token is required',
      );
    }

    const transcript = await fetchGoogleMeetTranscript(
      resource,
      accessToken,
    ).catch(() => {
      throw new BadGatewayException(
        'Could not read the completed Google Meet transcript. Check transcript access and try again.',
      );
    });

    return this.saveMeetingDrafts(actor, organizationId, projectId, transcript);
  }

  private notetakerReceipt(
    apiKey: string,
    organizationId: string,
    projectId: number,
    botId: string,
  ) {
    return createHmac('sha256', apiKey)
      .update(
        JSON.stringify([
          'tailpoint-notetaker',
          organizationId,
          projectId,
          botId,
        ]),
      )
      .digest('hex');
  }

  async getPendingNotetaker(
    actor: AuthUser,
    organizationId: string,
    projectId: number,
  ) {
    await this.authorization.assertProjectPermission(
      actor,
      organizationId,
      projectId,
      ProjectPermission.CONTRIBUTE,
    );
    const pending = await this.dataSource
      .getRepository(ProjectMeetingNotetaker)
      .findOne({
        where: {
          organization_id: organizationId,
          project_id: projectId,
          imported_at: IsNull(),
        },
        order: { created_at: 'DESC' },
      });
    if (!pending) {
      const latest = await this.dataSource
        .getRepository(ProjectMeetingNotetaker)
        .findOne({
          where: {
            organization_id: organizationId,
            project_id: projectId,
            imported_at: Not(IsNull()),
            capture_id: Not(IsNull()),
          },
          order: { imported_at: 'DESC', bot_id: 'DESC' },
        });
      return latest
        ? {
            botId: latest.bot_id,
            status: 'imported' as const,
            canStop: false,
            captureId: latest.capture_id,
          }
        : null;
    }
    const canStop = String(pending.requested_by_id) === String(actor.userId);
    if (pending.import_started_at?.getTime() >= Date.now() - IMPORT_LEASE_MS) {
      return {
        botId: pending.bot_id,
        status: 'importing' as const,
        canStop: false,
      };
    }
    if (pending.auto_import_failed_at) {
      return {
        botId: pending.bot_id,
        status: 'import_failed' as const,
        canStop: false,
      };
    }
    const key = process.env.RECALL_API_KEY?.trim();
    const status = key
      ? await Promise.resolve()
          .then(() =>
            new RecallMeetingBot(
              process.env.RECALL_REGION ?? 'us-east-1',
              key,
            ).status(pending.bot_id),
          )
          .catch(() => 'unknown' as const)
      : 'unknown';

    return {
      botId: pending.bot_id,
      canStop,
      status,
    };
  }

  async sendMeetingNotetaker(
    actor: AuthUser,
    organizationId: string,
    projectId: number,
    meetingUrl: string,
  ) {
    await this.authorization.assertProjectPermission(
      actor,
      organizationId,
      projectId,
      ProjectPermission.CONTRIBUTE,
    );
    const apiKey = process.env.RECALL_API_KEY?.trim();
    if (!apiKey)
      throw new ServiceUnavailableException(
        'The meeting notetaker is not configured',
      );
    let botId: string;
    try {
      botId = await new RecallMeetingBot(
        process.env.RECALL_REGION ?? 'us-east-1',
        apiKey,
      ).join(meetingUrl);
    } catch {
      throw new BadGatewayException('Could not send the meeting notetaker');
    }
    await this.dataSource.getRepository(ProjectMeetingNotetaker).insert({
      bot_id: botId,
      organization_id: organizationId,
      project_id: projectId,
      requested_by_id: actor.userId,
    });
    return { botId, canStop: true };
  }

  async stopMeetingNotetaker(
    actor: AuthUser,
    organizationId: string,
    projectId: number,
    botId: string,
  ) {
    await this.authorization.assertProjectPermission(
      actor,
      organizationId,
      projectId,
      ProjectPermission.CONTRIBUTE,
    );
    const session = await this.dataSource
      .getRepository(ProjectMeetingNotetaker)
      .findOneBy({
        bot_id: botId,
        organization_id: organizationId,
        project_id: projectId,
      });
    if (!session) throw new NotFoundException('Project notetaker not found');
    if (String(session.requested_by_id) !== String(actor.userId)) {
      throw new ForbiddenException(
        'Only the person who sent the notetaker can stop it',
      );
    }
    if (session.imported_at) return { stopped: true };
    const apiKey = process.env.RECALL_API_KEY?.trim();
    if (!apiKey)
      throw new ServiceUnavailableException(
        'The meeting notetaker is not configured',
      );
    try {
      await new RecallMeetingBot(
        process.env.RECALL_REGION ?? 'us-east-1',
        apiKey,
      ).leave(botId);
    } catch {
      throw new BadGatewayException(
        'Could not stop the notetaker. Check the meeting and try again.',
      );
    }
    return { stopped: true };
  }

  async importNotetakerDrafts(
    actor: AuthUser,
    organizationId: string,
    projectId: number,
    botId: string,
    receipt?: string,
  ) {
    const apiKey = process.env.RECALL_API_KEY?.trim();
    if (!apiKey)
      throw new ServiceUnavailableException(
        'The meeting notetaker is not configured',
      );
    await this.authorization.assertProjectPermission(
      actor,
      organizationId,
      projectId,
      ProjectPermission.CONTRIBUTE,
    );
    const sessions = this.dataSource.getRepository(ProjectMeetingNotetaker);
    const scope = {
      bot_id: botId,
      organization_id: organizationId,
      project_id: projectId,
    };
    const session = await sessions.findOneBy(scope);
    const expected = this.notetakerReceipt(
      apiKey,
      organizationId,
      projectId,
      botId,
    );
    const legacyReceipt =
      receipt &&
      /^[a-f0-9]{64}$/.test(receipt) &&
      timingSafeEqual(
        Buffer.from(receipt, 'hex'),
        Buffer.from(expected, 'hex'),
      );
    if (!session && !legacyReceipt) {
      throw new ForbiddenException(
        'This notetaker does not belong to this project',
      );
    }

    if (session?.capture_id && session.imported_at) {
      return {
        captureId: session.capture_id,
        drafts: await this.dataSource
          .getRepository(TaskCaptureDraft)
          .findBy({ capture_id: session.capture_id }),
      };
    }
    if (!session || session.imported_at) {
      return this.importRecallTranscript(
        actor,
        organizationId,
        projectId,
        botId,
        apiKey,
      );
    }
    const result = await this.runNotetakerImport(actor, session, apiKey);
    if (!result)
      throw new ConflictException(
        'Draft generation is already underway for this meeting',
      );
    return result;
  }

  async autoImportNotetaker(session: ProjectMeetingNotetaker, apiKey: string) {
    return this.runNotetakerImport(
      async () => {
        const requester = await this.dataSource.getRepository(User).findOneBy({
          id: session.requested_by_id,
          is_active: true,
        });
        if (!requester)
          throw new ForbiddenException(
            'The notetaker requester is no longer active',
          );
        return {
          userId: requester.id,
          email: requester.email,
          role: requester.role,
        };
      },
      session,
      apiKey,
      true,
    );
  }

  private async runNotetakerImport(
    actor: AuthUser | (() => Promise<AuthUser>),
    session: ProjectMeetingNotetaker,
    apiKey: string,
    automatic = false,
  ) {
    const sessions = this.dataSource.getRepository(ProjectMeetingNotetaker);
    const scope = {
      bot_id: session.bot_id,
      organization_id: session.organization_id,
      project_id: session.project_id,
      imported_at: IsNull(),
      ...(automatic ? { auto_import_failed_at: IsNull() } : {}),
    };
    const started = new Date();
    const expired = new Date(started.getTime() - IMPORT_LEASE_MS);
    const claim = await sessions
      .createQueryBuilder()
      .update()
      .set({ import_started_at: started })
      .where(scope)
      .andWhere('(import_started_at IS NULL OR import_started_at < :expired)', {
        expired,
      })
      .execute();
    if (!claim.affected) return null;

    const owned = { ...scope, import_started_at: started };
    try {
      const requester = typeof actor === 'function' ? await actor() : actor;
      const result = await this.importRecallTranscript(
        requester,
        session.organization_id,
        session.project_id,
        session.bot_id,
        apiKey,
      );
      await sessions.update(owned, {
        imported_at: new Date(),
        capture_id: result.captureId,
        recap_email_next_at: new Date(),
        import_started_at: null,
        auto_import_failed_at: null,
      });
      return result;
    } catch (error) {
      await sessions.update(owned, {
        import_started_at: null,
        ...(automatic || session.auto_import_failed_at
          ? { auto_import_failed_at: new Date() }
          : {}),
      });
      throw error;
    }
  }

  async importRecallTranscript(
    actor: AuthUser,
    organizationId: string,
    projectId: number,
    botId: string,
    apiKey: string,
  ) {
    await this.authorization.assertProjectPermission(
      actor,
      organizationId,
      projectId,
      ProjectPermission.CONTRIBUTE,
    );
    if (!apiKey?.trim()) {
      throw new BadRequestException('A Recall API key is required');
    }
    let transcript: Awaited<ReturnType<RecallMeetingBot['transcript']>>;
    try {
      transcript = await new RecallMeetingBot(
        process.env.RECALL_REGION ?? 'us-east-1',
        apiKey,
      ).transcript(botId);
    } catch (error) {
      throw new BadGatewayException(
        error instanceof TypeError
          ? 'Could not read the Recall transcript'
          : error.message,
      );
    }
    return this.saveMeetingDrafts(actor, organizationId, projectId, transcript);
  }

  async listMeetingCaptures(
    actor: AuthUser,
    organizationId: string,
    projectId: number,
  ) {
    await this.authorization.assertProjectPermission(
      actor,
      organizationId,
      projectId,
      ProjectPermission.VIEW,
    );
    return this.dataSource.getRepository(TaskCapture).find({
      where: {
        organization_id: organizationId,
        project_id: projectId,
        source: 'meeting_transcript',
      },
      select: { id: true, source_record_id: true, occurred_at: true },
      order: { occurred_at: 'DESC', id: 'DESC' },
      take: 50,
    });
  }

  async listMeetingHistory(
    actor: AuthUser,
    organizationId: string,
    projectId: number,
    mine: boolean,
    before?: string,
  ) {
    await this.authorization.assertProjectPermission(
      actor,
      organizationId,
      projectId,
      ProjectPermission.VIEW,
    );
    const captures = this.dataSource.getRepository(TaskCapture);
    const scope = {
      organization_id: organizationId,
      project_id: projectId,
      source: 'meeting_transcript' as const,
    };
    const query = captures
      .createQueryBuilder('capture')
      .select(['capture.id', 'capture.occurred_at', 'capture.source_record_id'])
      .where('capture.organization_id = :organizationId', { organizationId })
      .andWhere('capture.project_id = :projectId', { projectId })
      .andWhere('capture.source = :source', { source: scope.source });

    if (mine) {
      const sentNotetaker = query
        .subQuery()
        .select('1')
        .from(ProjectMeetingNotetaker, 'notetaker')
        .where("capture.source_record_id LIKE 'recall:%'")
        .andWhere('notetaker.bot_id = SUBSTRING(capture.source_record_id, 8)')
        .andWhere('notetaker.organization_id = capture.organization_id')
        .andWhere('notetaker.project_id = capture.project_id')
        .andWhere('notetaker.requested_by_id = :actorId')
        .getQuery();
      query.andWhere(
        `(capture.imported_by_id = :actorId OR EXISTS ${sentNotetaker})`,
        { actorId: actor.userId },
      );
    }

    if (before) {
      const previous = await captures.findOneBy({ ...scope, id: before });
      if (!previous)
        throw new NotFoundException('Meeting history page not found');
      query.andWhere(
        '(capture.occurred_at < :beforeDate OR (capture.occurred_at = :beforeDate AND capture.id < :beforeId))',
        { beforeDate: previous.occurred_at, beforeId: previous.id },
      );
    }

    const limit = 20;
    const rows = await query
      .orderBy('capture.occurred_at', 'DESC')
      .addOrderBy('capture.id', 'DESC')
      .take(limit + 1)
      .getMany();
    const meetings = rows.slice(0, limit).map((capture) => ({
      id: capture.id,
      occurredAt: capture.occurred_at,
      source: capture.source_record_id.startsWith('recall:')
        ? 'notetaker'
        : 'google_meet',
    }));
    return {
      meetings,
      nextCursor: rows.length > limit ? meetings.at(-1)?.id : null,
    };
  }

  async getMeetingCaptureTranscript(
    actor: AuthUser,
    organizationId: string,
    projectId: number,
    captureId: string,
  ) {
    await this.authorization.assertProjectPermission(
      actor,
      organizationId,
      projectId,
      ProjectPermission.VIEW,
    );
    const capture = await this.findMeetingCapture(
      this.dataSource.manager,
      organizationId,
      projectId,
      captureId,
    );
    const entries = capture.transcript_entries;
    const parts = splitMeetingTranscript(entries);
    const savedNote = await this.dataSource.getRepository(Note).findOne({
      where: {
        meeting_capture_id: capture.id,
        organization_id: organizationId,
        user: { id: actor.userId },
      },
      select: { id: true },
    });
    return {
      occurredAt: capture.occurred_at,
      entries,
      savedNoteId: savedNote?.id ?? null,
      processingLimit: MEETING_AI_INPUT_LIMIT,
      transcriptLimit: MEETING_TRANSCRIPT_LIMIT,
      parts: parts.map((rows, index) => {
        const first = rows[0];
        const last = rows[rows.length - 1];
        return {
          number: index + 1,
          firstEntry: first.entryNumber,
          firstOffset: first.startOffset,
          lastEntry: last.entryNumber,
          lastOffset: last.startOffset + last.text.length,
          generated:
            capture.completed_transcript_parts === null ||
            capture.completed_transcript_parts.includes(index + 1),
        };
      }),
    };
  }

  private async findMeetingCapture(
    manager: EntityManager,
    organizationId: string,
    projectId: number,
    captureId: string,
    lock = false,
  ) {
    const capture = await manager.getRepository(TaskCapture).findOne({
      where: {
        id: captureId,
        organization_id: organizationId,
        project_id: projectId,
        source: 'meeting_transcript',
      },
      select: {
        id: true,
        occurred_at: true,
        transcript_entries: true,
        completed_transcript_parts: true,
      },
      ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });
    if (!capture) throw new NotFoundException('Meeting capture not found');
    if (!capture.transcript_entries) {
      throw new NotFoundException(
        'Reimport this meeting to save its transcript in Tailpoint',
      );
    }
    return capture;
  }

  async saveMeetingTranscriptNote(
    actor: AuthUser,
    organizationId: string,
    projectId: number,
    captureId: string,
  ) {
    await this.authorization.assertProjectPermission(
      actor,
      organizationId,
      projectId,
      ProjectPermission.VIEW,
    );
    return this.dataSource.transaction(async (manager) => {
      const capture = await this.findMeetingCapture(
        manager,
        organizationId,
        projectId,
        captureId,
        true,
      );
      if (!capture.transcript_entries.length) {
        throw new BadRequestException(
          'This meeting has no transcript text to save',
        );
      }
      const notes = manager.getRepository(Note);
      const owner = { id: actor.userId };
      const existing = await notes.findOneBy({
        meeting_capture_id: capture.id,
        organization_id: organizationId,
        user: owner,
      });
      if (existing) return { noteId: existing.id, alreadySaved: true };

      const order = await notes.maximum('order', {
        organization_id: organizationId,
        user: owner,
      });
      const note = await notes.save(
        notes.create({
          note: formatTranscriptNote(
            capture.occurred_at,
            capture.transcript_entries,
          ),
          color: '#FFD700',
          position: { x: 0, y: 0 },
          order: (order ?? 0) + 1,
          user: owner,
          organization_id: organizationId,
          meeting_capture_id: capture.id,
        }),
      );
      return { noteId: note.id, alreadySaved: false };
    });
  }

  async generateMeetingDraftPart(
    actor: AuthUser,
    organizationId: string,
    projectId: number,
    captureId: string,
    part: number,
  ) {
    await this.authorization.assertProjectPermission(
      actor,
      organizationId,
      projectId,
      ProjectPermission.CONTRIBUTE,
    );
    const capture = await this.findMeetingCapture(
      this.dataSource.manager,
      organizationId,
      projectId,
      captureId,
    );
    return this.generateStoredMeetingPart(
      actor,
      organizationId,
      projectId,
      capture,
      part,
    );
  }

  private async saveMeetingDrafts(
    actor: AuthUser,
    organizationId: string,
    projectId: number,
    transcript: {
      source: 'meeting_transcript';
      sourceRecordId: string;
      startTime?: string;
      entries: NonNullable<TaskCapture['transcript_entries']>;
    },
  ) {
    const entries = transcript.entries.filter((entry) => entry.text?.trim());
    if (JSON.stringify(entries).length > MEETING_TRANSCRIPT_LIMIT) {
      throw new BadRequestException(
        'This transcript exceeds the 500,000 character import limit. Capture longer meetings in shorter sessions.',
      );
    }
    const startedAt = new Date(transcript.startTime ?? '');
    if (!Number.isFinite(startedAt.getTime())) {
      throw new BadGatewayException(
        'The meeting transcript has no valid start time',
      );
    }

    const scope = {
      organization_id: organizationId,
      project_id: projectId,
      source: transcript.source,
      idempotency_key: createHash('sha256')
        .update(transcript.sourceRecordId)
        .digest('hex'),
    };
    const capture = await this.dataSource.transaction(async (manager) => {
      const project = await manager.getRepository(Project).findOne({
        where: { id: projectId, organization_id: organizationId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!project) throw new NotFoundException('Project not found');

      const captures = manager.getRepository(TaskCapture);
      const existing = await captures.findOneBy(scope);
      if (existing) {
        await captures.update(
          { id: existing.id, transcript_entries: IsNull() },
          { transcript_entries: entries },
        );
        await captures.update(
          { id: existing.id, imported_by_id: IsNull() },
          { imported_by_id: actor.userId },
        );
        return this.findMeetingCapture(
          manager,
          organizationId,
          projectId,
          existing.id,
        );
      }

      return captures.save(
        captures.create({
          ...scope,
          source_record_id: transcript.sourceRecordId,
          occurred_at: startedAt,
          imported_by_id: actor.userId,
          transcript_entries: entries,
          completed_transcript_parts: [],
        }),
      );
    });

    const parts = splitMeetingTranscript(capture.transcript_entries);
    if (
      parts.length === 1 &&
      capture.completed_transcript_parts?.length === 0
    ) {
      await this.generateStoredMeetingPart(
        actor,
        organizationId,
        projectId,
        capture,
        1,
      );
    }
    const drafts = await this.dataSource
      .getRepository(TaskCaptureDraft)
      .findBy({ capture_id: capture.id });
    return { captureId: capture.id, drafts };
  }

  private async generateStoredMeetingPart(
    actor: AuthUser,
    organizationId: string,
    projectId: number,
    capture: TaskCapture,
    part: number,
  ) {
    const entries = capture.transcript_entries;
    const rows = splitMeetingTranscript(entries)[part - 1];
    if (!Number.isInteger(part) || !rows) {
      throw new BadRequestException('Choose a valid transcript part');
    }
    if (
      capture.completed_transcript_parts === null ||
      capture.completed_transcript_parts.includes(part)
    ) {
      return { generated: true };
    }

    const members = await this.eligibleAssignees(
      this.dataSource.manager,
      organizationId,
      projectId,
    )
      .take(50)
      .getMany();
    const assigneeCandidates: Array<{ id: string; name: string }> = [];
    for (const member of members) {
      const candidate = {
        id: String(member.id),
        name: this.assigneeLabel(member).slice(0, 120),
      };
      if (JSON.stringify([...assigneeCandidates, candidate]).length > 4_000)
        break;
      assigneeCandidates.push(candidate);
    }
    const candidateIds = new Set(assigneeCandidates.map(({ id }) => id));
    const input = JSON.stringify({
      meetingDate: capture.occurred_at.toISOString().slice(0, 10),
      assigneeCandidates,
      transcript: rows.map(({ entryNumber, text }) => {
        const row = { entryNumber, text };
        const speaker = entries[entryNumber - 1].speakerName
          ?.trim()
          .toLowerCase();
        const matches = speaker
          ? assigneeCandidates.filter(
              ({ name }) => name.toLowerCase() === speaker,
            )
          : [];
        return matches.length === 1
          ? { ...row, speakerId: matches[0].id }
          : row;
      }),
    });
    if (input.length > MEETING_AI_INPUT_LIMIT) {
      throw new BadRequestException(
        'This part exceeds the 20,000 character AI request limit',
      );
    }
    const sources = new Set(rows.map(({ entryNumber }) => entryNumber));
    const candidates = this.parseDrafts(
      (
        await this.ai.assist(actor, organizationId, {
          featureId: 'extract_meeting_tasks',
          input,
        })
      ).draft,
    ).map(({ entryNumber, assigneeId, dueDate, ...candidate }) => {
      const entry = sources.has(entryNumber)
        ? entries[entryNumber - 1]
        : undefined;
      const offset = Math.floor(
        (Date.parse(entry?.startTime ?? '') - capture.occurred_at.getTime()) /
          1000,
      );
      return {
        ...candidate,
        proposed_assignee_id:
          assigneeId && candidateIds.has(assigneeId) ? assigneeId : null,
        proposed_due_date: this.validDueDate(dueDate) ? dueDate : null,
        source_offset_seconds:
          Number.isSafeInteger(offset) && offset >= 0 ? offset : null,
      };
    });

    return this.dataSource.transaction(async (manager) => {
      const stored = await this.findMeetingCapture(
        manager,
        organizationId,
        projectId,
        capture.id,
        true,
      );
      const completed = stored.completed_transcript_parts;
      if (completed === null || completed.includes(part))
        return { generated: true };

      const drafts = manager.getRepository(TaskCaptureDraft);
      const existing = await drafts.findBy({ capture_id: capture.id });
      const fingerprint = (
        draft: Pick<
          TaskCaptureDraft,
          'title' | 'description' | 'proposed_assignee_id' | 'proposed_due_date'
        >,
      ) =>
        JSON.stringify([
          ...[draft.title, draft.description ?? ''].map((value) =>
            value.trim().toLowerCase().replace(/\s+/g, ' '),
          ),
          draft.proposed_assignee_id ?? null,
          draft.proposed_due_date ?? null,
        ]);
      const seen = new Set(existing.map(fingerprint));
      const additions = candidates.filter((draft) => {
        const key = fingerprint(draft);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      await drafts.save(
        drafts.create(
          additions.map((draft) => ({ ...draft, capture_id: capture.id })),
        ),
      );
      await manager
        .getRepository(TaskCapture)
        .update(
          { id: capture.id },
          { completed_transcript_parts: [...completed, part] },
        );
      return { generated: true };
    });
  }

  private eligibleAssignees(
    manager: EntityManager,
    organizationId: string,
    projectId: number,
  ) {
    return manager
      .getRepository(User)
      .createQueryBuilder('member')
      .select([
        'member.id',
        'member.first_name',
        'member.last_name',
        'member.username',
        'member.email',
      ])
      .innerJoin(
        UserOrganization,
        'membership',
        'membership.user_id = member.id AND membership.organization_id = :organizationId AND membership.is_active = true',
      )
      .innerJoin(
        Project,
        'project',
        'project.id = :projectId AND project.organization_id = :organizationId',
      )
      .leftJoin(
        ProjectPeer,
        'peer',
        'peer.project_id = project.id AND peer.organization_id = :organizationId AND peer.user_id = member.id AND peer.status = :connected AND peer.is_confirmed = true',
      )
      .where('member.is_active = true')
      .andWhere('(project.user_id = member.id OR peer.id IS NOT NULL)')
      .setParameters({
        organizationId,
        projectId,
        connected: ProjectPeerStatus.CONNECTED,
      })
      .orderBy('member.first_name', 'ASC')
      .addOrderBy('member.last_name', 'ASC')
      .addOrderBy('member.id', 'ASC');
  }

  private assigneeLabel(member: User) {
    return (
      [member.first_name, member.last_name].filter(Boolean).join(' ').trim() ||
      member.username ||
      `User ${member.id}`
    );
  }

  async listDraftAssignees(
    actor: AuthUser,
    organizationId: string,
    projectId: number,
  ) {
    await this.authorization.assertProjectPermission(
      actor,
      organizationId,
      projectId,
      ProjectPermission.VIEW,
    );
    const members = await this.eligibleAssignees(
      this.dataSource.manager,
      organizationId,
      projectId,
    ).getMany();
    return members.map((member) => ({
      id: String(member.id),
      name: this.assigneeLabel(member),
    }));
  }

  async createSelectedDrafts(
    actor: AuthUser,
    organizationId: string,
    projectId: number,
    dto: CreateSelectedTaskDraftsDto,
  ) {
    await this.authorization.assertProjectPermission(
      actor,
      organizationId,
      projectId,
      ProjectPermission.CONTRIBUTE,
    );
    const results: Array<{ draftId: string; taskId?: number; error?: string }> =
      [];
    for (const { draftId, ...details } of dto.drafts) {
      try {
        const draft = await this.review(
          actor,
          organizationId,
          projectId,
          draftId,
          { ...details, action: 'create' },
        );
        if (!draft?.task_id)
          throw new ConflictException('Task creation could not be confirmed');
        results.push({ draftId, taskId: draft.task_id });
      } catch (error) {
        results.push({
          draftId,
          error:
            error instanceof HttpException && error.getStatus() < 500
              ? error.message
              : 'Task creation failed. Try again.',
        });
      }
    }
    return { results };
  }

  private validDueDate(value: unknown): value is string {
    if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value))
      return false;
    const date = new Date(`${value}T00:00:00Z`);
    return (
      Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === value
    );
  }

  async review(
    actor: AuthUser,
    organizationId: string,
    projectId: number,
    draftId: string,
    dto: ReviewCommentTaskDraftDto,
    source?: TaskCaptureSource,
  ) {
    await this.authorization.assertProjectPermission(
      actor,
      organizationId,
      projectId,
      ProjectPermission.CONTRIBUTE,
    );

    const load = (manager: EntityManager, lock = false) => {
      const query = this.projectDrafts(
        manager,
        organizationId,
        projectId,
        source,
      ).andWhere('draft.id = :draftId', { draftId });
      return (lock ? query.setLock('pessimistic_write') : query).getOne();
    };

    if (dto.action === 'create') {
      const draft = await load(this.dataSource.manager);
      if (!draft) throw new NotFoundException('Task draft not found');
      const title = (dto.title ?? draft.title).trim();
      if (!title) throw new BadRequestException('A task title is required');
      const description = dto.description?.trim() ?? draft.description;
      const assigneeId =
        dto.assigneeId === undefined
          ? draft.proposed_assignee_id
          : dto.assigneeId;
      const dueDate =
        dto.dueDate === undefined ? draft.proposed_due_date : dto.dueDate;
      const status = await this.dataSource.getRepository(Status).findOne({
        where: { project: { id: projectId }, isActive: true },
        order: { isDefault: 'DESC', tabId: 'ASC', id: 'ASC' },
      });
      try {
        await this.tasks.createTask(
          projectId,
          { title, description, status: status?.id, due_date: dueDate },
          actor,
          organizationId,
          async (manager, create) => {
            const current = await load(manager, true);
            if (!current) throw new NotFoundException('Task draft not found');
            if (current.state === 'created' && current.task_id) {
              const task = await manager
                .getRepository(Task)
                .findOneBy({ id: current.task_id });
              if (task) return { task, created: false };
            }
            if (current.state !== 'pending') {
              throw new ConflictException(
                'This draft has already been reviewed',
              );
            }

            if (dueDate != null && !this.validDueDate(dueDate)) {
              throw new BadRequestException('Choose a valid due date');
            }
            const member =
              assigneeId == null
                ? null
                : await this.eligibleAssignees(
                    manager,
                    organizationId,
                    projectId,
                  )
                    .andWhere('member.id = :assigneeId', { assigneeId })
                    .getOne();
            if (assigneeId != null && !member) {
              throw new BadRequestException(
                'The selected assignee is no longer an active project member',
              );
            }

            const task = await create(member ? [member] : []);
            await manager.getRepository(TaskCaptureDraft).save({
              ...current,
              title,
              description,
              proposed_assignee_id: assigneeId ?? null,
              proposed_due_date: dueDate ?? null,
              state: 'created',
              task_id: task.id,
            });
            return { task, created: true };
          },
        );
      } catch (error) {
        const committed = await load(this.dataSource.manager);
        if (committed?.state === 'created' && committed.task_id)
          return committed;
        throw error;
      }
      return load(this.dataSource.manager);
    }

    return this.dataSource.transaction(async (manager) => {
      const draft = await load(manager, true);
      if (!draft) throw new NotFoundException('Task draft not found');
      const state = dto.action === 'link' ? 'linked' : 'dismissed';
      const taskId = dto.action === 'link' ? dto.taskId! : null;
      if (draft.state === state && draft.task_id === taskId) return draft;
      if (draft.state !== 'pending') {
        throw new ConflictException('This draft has already been reviewed');
      }
      if (taskId !== null) {
        const task = await manager.getRepository(Task).findOneBy({
          id: taskId,
          organization_id: organizationId,
          project: { id: projectId },
        });
        if (!task) throw new NotFoundException('Project task not found');
      }
      return manager.getRepository(TaskCaptureDraft).save({
        ...draft,
        state,
        task_id: taskId,
      });
    });
  }

  private parseDrafts(output: string): {
    title: string;
    description: string | null;
    entryNumber?: number;
    assigneeId?: string;
    dueDate?: string;
  }[] {
    let value: unknown;
    try {
      value = JSON.parse(
        output
          .trim()
          .replace(/^\x60\x60\x60(?:json)?\s*/i, '')
          .replace(/\s*\x60\x60\x60$/, ''),
      );
    } catch {
      throw new BadGatewayException('AI returned invalid task drafts');
    }
    if (!Array.isArray(value) || value.length > 10) {
      throw new BadGatewayException('AI returned invalid task drafts');
    }

    return value.map((item) => {
      if (
        typeof item?.title !== 'string' ||
        !item.title.trim() ||
        item.title.trim().length > 255 ||
        typeof item.description !== 'string' ||
        item.description.length > 2000
      ) {
        throw new BadGatewayException('AI returned an invalid task draft');
      }
      return {
        title: item.title.trim(),
        description: item.description.trim() || null,
        ...(typeof item.assigneeId === 'string' ||
        Number.isSafeInteger(item.assigneeId)
          ? { assigneeId: String(item.assigneeId) }
          : {}),
        ...(typeof item.dueDate === 'string' ? { dueDate: item.dueDate } : {}),
        ...(Number.isSafeInteger(item.entryNumber) && item.entryNumber > 0
          ? { entryNumber: item.entryNumber }
          : {}),
      };
    });
  }
}
