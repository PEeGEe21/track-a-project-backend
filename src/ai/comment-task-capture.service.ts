import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import {
  AuthorizationService,
  ProjectPermission,
} from 'src/common/authorization/authorization.service';
import { AuthUser } from 'src/types/users';
import { ProjectComment } from 'src/typeorm/entities/ProjectComment';
import { TaskCapture } from 'src/typeorm/entities/TaskCapture';
import { TaskCaptureDraft } from 'src/typeorm/entities/TaskCaptureDraft';
import { DataSource, EntityManager } from 'typeorm';
import { Task } from 'src/typeorm/entities/Task';
import { Status } from 'src/typeorm/entities/Status';
import { TasksService } from 'src/tasks/services/tasks.service';
import { ReviewCommentTaskDraftDto } from './dto/review-comment-task-draft.dto';
import { AiAssistanceService } from './ai-assistance.service';

@Injectable()
export class CommentTaskCaptureService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly ai: AiAssistanceService,
    private readonly tasks: TasksService,
  ) {}

  async list(actor: AuthUser, organizationId: string, projectId: number) {
    await this.authorization.assertProjectPermission(
      actor,
      organizationId,
      projectId,
      ProjectPermission.VIEW,
    );
    return this.dataSource
      .getRepository(TaskCaptureDraft)
      .createQueryBuilder('draft')
      .innerJoinAndSelect('draft.capture', 'capture')
      .innerJoin(
        ProjectComment,
        'comment',
        'comment.id = capture.source_record_id AND comment.projectId = capture.project_id',
      )
      .where('capture.organization_id = :organizationId', { organizationId })
      .andWhere('capture.project_id = :projectId', { projectId })
      .andWhere('capture.source = :source', { source: 'comment' })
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
          candidates.map((candidate) => ({
            ...candidate,
            capture_id: capture.id,
          })),
        ),
      );
      return { captureId: capture.id, drafts: created };
    });
  }

  async review(
    actor: AuthUser,
    organizationId: string,
    projectId: number,
    draftId: string,
    dto: ReviewCommentTaskDraftDto,
  ) {
    await this.authorization.assertProjectPermission(
      actor,
      organizationId,
      projectId,
      ProjectPermission.CONTRIBUTE,
    );

    const load = (manager: EntityManager, lock = false) => {
      const query = manager
        .getRepository(TaskCaptureDraft)
        .createQueryBuilder('draft')
        .innerJoin('draft.capture', 'capture')
        .innerJoin(
          ProjectComment,
          'comment',
          'comment.id = capture.source_record_id AND comment.projectId = capture.project_id',
        )
        .where('draft.id = :draftId', { draftId })
        .andWhere('capture.organization_id = :organizationId', {
          organizationId,
        })
        .andWhere('capture.project_id = :projectId', { projectId })
        .andWhere('capture.source = :source', { source: 'comment' });
      return (lock ? query.setLock('pessimistic_write') : query).getOne();
    };

    if (dto.action === 'create') {
      const draft = await load(this.dataSource.manager);
      if (!draft) throw new NotFoundException('Comment task draft not found');
      const title = (dto.title ?? draft.title).trim();
      if (!title) throw new BadRequestException('A task title is required');
      const description = dto.description?.trim() ?? draft.description;
      const status = await this.dataSource.getRepository(Status).findOne({
        where: { project: { id: projectId }, isActive: true },
        order: { isDefault: 'DESC', tabId: 'ASC', id: 'ASC' },
      });
      await this.tasks.createTask(
        projectId,
        { title, description, status: status?.id },
        actor,
        organizationId,
        async (manager, create) => {
          const current = await load(manager, true);
          if (!current)
            throw new NotFoundException('Comment task draft not found');
          if (current.state === 'created' && current.task_id) {
            const task = await manager
              .getRepository(Task)
              .findOneBy({ id: current.task_id });
            if (task) return { task, created: false };
          }
          if (current.state !== 'pending') {
            throw new ConflictException('This draft has already been reviewed');
          }

          const task = await create();
          await manager.getRepository(TaskCaptureDraft).save({
            ...current,
            title,
            description,
            state: 'created',
            task_id: task.id,
          });
          return { task, created: true };
        },
      );
      return load(this.dataSource.manager);
    }

    return this.dataSource.transaction(async (manager) => {
      const draft = await load(manager, true);
      if (!draft) throw new NotFoundException('Comment task draft not found');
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

  private parseDrafts(
    output: string,
  ): { title: string; description: string | null }[] {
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
      };
    });
  }
}
