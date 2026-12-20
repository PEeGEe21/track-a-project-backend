import {
  forwardRef,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectEntityManager, InjectRepository } from '@nestjs/typeorm';
import { Brackets, EntityManager, In, Repository, Between } from 'typeorm';
import { Post } from '../../typeorm/entities/Post';
import { Profile } from '../../typeorm/entities/Profile';
import { User } from '../../typeorm/entities/User';
import { randomBytes } from 'crypto';
import * as moment from 'moment';
import {
  CreateProjectParams,
  CreateUserParams,
  CreateUserPostParams,
  CreateUserProfileParams,
  UpdateUserParams,
} from '../../utils/types';
import { Project } from 'src/typeorm/entities/Project';
import { ProjectPeer } from 'src/typeorm/entities/ProjectPeer';
import { Task } from 'src/typeorm/entities/Task';
import { UsersService } from 'src/users/services/users.service';
import { MailingService } from 'src/utils/mailing/mailing.service';
import { json } from 'body-parser';
import { Category } from 'src/typeorm/entities/Category';
import { UserPeer } from 'src/typeorm/entities/UserPeer';
import { addDays, addHours } from 'date-fns';
import { UserPeerInvite } from 'src/typeorm/entities/UserPeerInvite';
import { ProjectPeerInvite } from 'src/typeorm/entities/ProjectPeerInvite';
import { NOTIFICATION_TYPES } from 'src/utils/constants/notifications';
import { NotificationsService } from 'src/notifications/services/notifications.service';
import { ProjectComment } from 'src/typeorm/entities/ProjectComment';
import { ProjectsGateway } from '../projects.gateway';
import { UserPeerStatus } from 'src/utils/constants/userPeerEnums';
import { ProjectPeerStatus } from 'src/utils/constants/projectPeerEnums';
import { Status } from 'src/typeorm/entities/Status';
import { Resource } from 'src/typeorm/entities/Resource';
import { ActivityType } from 'src/utils/constants/activity';
import { ProjectActivitiesService } from 'src/project-activities/services/project-activities.service';
import { ProjectActivity } from 'src/typeorm/entities/ProjectActivity';
import { Organization } from 'src/typeorm/entities/Organization';
import { TenantQueryHelper } from 'src/common/helpers/tenant-query.helper';
import { normalizeRichTextDescription } from 'src/common/helpers/rich-text.helper';
import { AppLogger } from 'src/common/logging/app-logger';
import { InviteLinks } from 'src/common/services/invite-links';
import * as ExcelJS from 'exceljs';
import { UpdateProjectDto } from '../dtos/update-project.dto';
import { StorageService } from 'src/types/storage.interface';
import { IngestApiKey } from 'src/typeorm/entities/IngestApiKey';
import { IngestionKeyService } from 'src/ingestion/services/ingestion-key.service';
import { CreateIngestKeyDto } from '../dtos/create-ingest-key.dto';
import { ProjectIngestionSettings } from 'src/typeorm/entities/ProjectIngestionSettings';
import { ProjectStatusTemplate } from 'src/typeorm/entities/ProjectStatusTemplate';
import { ProjectRole } from 'src/utils/constants/projectRole';
import { ProjectRolePolicy } from 'src/common/authorization/project-role.policy';
import { CustomFieldsService } from 'src/custom-fields/custom-fields.service';
import { EntitlementsService } from 'src/entitlements/entitlements.service';
import { CapabilityKey } from 'src/entitlements/capability-catalog';
import {
  AuthorizationService,
  ProjectPermission,
} from 'src/common/authorization/authorization.service';
import { AuditWriterService } from 'src/audit/audit-writer.service';
import {
  AuditAction,
  AuditActorType,
  AuditSource,
  AuditSubjectType,
} from 'src/audit/audit-contract';

const TAG_REGEX = /@(\w+)/g;

function extractMentions(message: string): string[] {
  const mentions = [];
  let match;
  while ((match = TAG_REGEX.exec(message)) !== null) {
    mentions.push(match[1]); // username without @
  }
  return mentions;
}

function toPlainText(value?: string | null): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

@Injectable()
export class ProjectsService {
  constructor(
    private usersService: UsersService,
    private MailingService: MailingService,
    private notificationService: NotificationsService,
    private projectActivitiesService: ProjectActivitiesService,
    private projectGateway: ProjectsGateway,
    @Inject('STORAGE_SERVICE')
    private storageService: StorageService,
    private ingestionKeyService: IngestionKeyService,
    // @Inject(forwardRef(() => ProjectsGateway)) private projectGateway: ProjectsGateway, // Use forwardRef here
    @InjectEntityManager() private entityManager: EntityManager,

    @InjectRepository(User) private userRepository: Repository<User>,
    @InjectRepository(Profile) private profileRepository: Repository<Profile>,
    @InjectRepository(Project) private projectRepository: Repository<Project>,
    @InjectRepository(Task) private taskRepository: Repository<Task>,
    @InjectRepository(ProjectPeer)
    private projectPeerRepository: Repository<ProjectPeer>,
    @InjectRepository(Category)
    private categoryRepository: Repository<Category>,
    @InjectRepository(UserPeer)
    private userPeerRepository: Repository<UserPeer>,
    @InjectRepository(UserPeerInvite)
    private userPeerInviteRepository: Repository<UserPeerInvite>,
    @InjectRepository(ProjectPeerInvite)
    private projectPeerInviteRepository: Repository<ProjectPeerInvite>,
    @InjectRepository(ProjectComment)
    private projectCommentRepository: Repository<ProjectComment>,
    @InjectRepository(Status)
    private statusRepository: Repository<Status>,
    @InjectRepository(Resource)
    private resourceRepository: Repository<Resource>,
    @InjectRepository(ProjectActivity)
    private projectActivityRepository: Repository<ProjectActivity>,
    @InjectRepository(Organization)
    private orgRepository: Repository<Organization>,
    @InjectRepository(IngestApiKey)
    private ingestApiKeyRepository: Repository<IngestApiKey>,
    @InjectRepository(ProjectIngestionSettings)
    private projectIngestionSettingsRepository: Repository<ProjectIngestionSettings>,
    @InjectRepository(ProjectStatusTemplate)
    private projectStatusTemplateRepository: Repository<ProjectStatusTemplate>,
    private readonly authorizationService: AuthorizationService,
    private readonly customFieldsService: CustomFieldsService,
    private readonly entitlementsService: EntitlementsService,
    private readonly auditWriter: AuditWriterService,

    // @InjectRepository(Post) private postRepository: Repository<Post>,
  ) {}

  async notifyIncomingProjectCall(input: {
    callerId: number;
    recipientIds: number[];
    organizationId: string;
    projectId: number;
    projectName: string;
    callType: 'voice' | 'video';
  }) {
    const caller = await this.usersService.getUserAccountById(input.callerId);
    if (!caller) return;

    await Promise.all(
      input.recipientIds.map(async (recipientId) => {
        const recipient =
          await this.usersService.getUserAccountById(recipientId);
        if (!recipient) return;
        await this.notificationService.createNotification(
          caller,
          {
            recipient,
            sender: caller,
            title: `Incoming ${input.callType} call`,
            message: `${caller.fullName || 'A teammate'} started a call in ${
              input.projectName
            }`,
            type: NOTIFICATION_TYPES.INCOMING_CALL,
            metadata: {
              projectId: input.projectId,
              callType: input.callType,
            },
          },
          input.organizationId,
        );
      }),
    );
  }

  async recordProjectNavigation(
    actor: any,
    organizationId: string,
    projectId: number,
    navigationSource: string,
  ) {
    const { role } = await this.authorizationService.assertProjectPermission(
      actor,
      organizationId,
      projectId,
      ProjectPermission.VIEW,
    );
    AppLogger.log('ProjectsService', 'project_navigation', {
      organizationId,
      projectId,
      userId: actor.userId,
      role,
      navigation_source: navigationSource,
    });
    return { success: true };
  }

  private getFallbackProjectStatuses() {
    return [
      { title: 'To Do', color: '#94A3B8', tabId: 0, isDefault: true },
      { title: 'In Progress', color: '#3B82F6', tabId: 1, isDefault: true },
      { title: 'Review', color: '#8B5CF6', tabId: 2, isDefault: true },
      {
        title: 'Done',
        color: '#10B981',
        tabId: 3,
        isDefault: true,
        isTerminal: true,
      },
    ];
  }

  private normalizeProjectStatuses(
    statuses?: Array<Partial<ProjectStatusTemplate>>,
  ) {
    const source =
      Array.isArray(statuses) && statuses.length > 0
        ? statuses
        : this.getFallbackProjectStatuses();

    const cleaned = source
      .map((status, index) => ({
        title: String(status?.title ?? '').trim(),
        color:
          status?.color?.trim() ||
          this.getFallbackProjectStatuses()[index]?.color ||
          '#94A3B8',
        tabId: index,
        isDefault: status?.isDefault ?? true,
        isTerminal: Boolean(status?.isTerminal),
      }))
      .filter((status) => status.title.length > 0);

    const normalized =
      cleaned.length > 0 ? cleaned : this.getFallbackProjectStatuses();

    const firstTerminalIndex = normalized.findIndex(
      (status) => status.isTerminal,
    );
    const doneIndex = normalized.findIndex(
      (status) => status.title.trim().toLowerCase() === 'done',
    );
    const terminalIndex =
      firstTerminalIndex >= 0
        ? firstTerminalIndex
        : doneIndex >= 0
          ? doneIndex
          : normalized.length - 1;

    return normalized.map((status, index) => ({
      ...status,
      tabId: index,
      isDefault: status.isDefault ?? true,
      isTerminal: index === terminalIndex,
    }));
  }

  private async resolveProjectCommentFileUrl(
    comment: any,
  ): Promise<string | null> {
    if (!comment?.fileUrl) {
      return null;
    }

    try {
      return await this.storageService.getSignedUrl(comment.fileUrl, 3600);
    } catch {
      return comment.fileUrl;
    }
  }

  private async mapProjectCommentForClient(
    comment: any,
    currentUserId: number,
  ) {
    return {
      id: comment.id,
      projectId: comment.projectId,
      authorId: comment.authorId,
      author: comment.author
        ? {
            id: comment.author.id,
            first_name: comment.author.first_name,
            last_name: comment.author.last_name,
            email: comment.author.email,
            avatar: comment.author.avatar,
            username: comment.author.username,
          }
        : null,
      content: comment.content,
      fileUrl: await this.resolveProjectCommentFileUrl(comment),
      reactions: comment.reactions || [],
      seenBy: comment.seenBy || [],
      mentions: comment.mentions || [],
      created_at: comment.created_at,
      updated_at: comment.updated_at,
      is_me: comment.authorId == currentUserId,
    };
  }

  private async getProjectForIngestionSettings(
    user: any,
    projectId: number,
    organizationId: string,
  ): Promise<{ project: Project; foundUser: User }> {
    const foundUser = await this.usersService.getUserAccountById(user.userId);
    if (!foundUser) {
      throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
    }

    const { project } = await this.authorizationService.assertProjectPermission(
      user,
      organizationId,
      projectId,
      ProjectPermission.MANAGE_SETTINGS,
    );

    return { project, foundUser };
  }

  private mapIngestKeyForClient(key: IngestApiKey) {
    return {
      id: key.id,
      label: key.label,
      keyPrefix: key.keyPrefix,
      mode: this.ingestionKeyService.isTestKey(key.keyPrefix) ? 'test' : 'live',
      revokedAt: key.revoked_at,
      lastUsedAt: key.last_used_at,
      createdAt: key.created_at,
      updatedAt: key.updated_at,
    };
  }

  async getProjectById(
    id: number,
    user: any,
    organizationId?: string,
    summary = false,
  ): Promise<any | undefined> {
    try {
      const access = organizationId
        ? await this.authorizationService.assertProjectPermission(
            user,
            organizationId,
            id,
            ProjectPermission.VIEW,
          )
        : null;
      const scope = organizationId ? { id, organization_id: organizationId } : { id };
      const [project, taskOptions] = await Promise.all([
        this.projectRepository.findOne({
          where: scope,
          relations: summary
            ? ['user', 'ingestionSettings']
            : [
                'tasks',
                'tasks.ingestedEvents',
                'tasks.tags',
                'tasks.status',
                'tasks.assignees',
                'user',
                'ingestionSettings',
              ],
        }),
        summary
          ? this.taskRepository.find({
              where: {
                project: { id },
                ...(organizationId && { organization_id: organizationId }),
              },
              select: { id: true, title: true },
              order: { id: 'ASC' },
            })
          : undefined,
      ]);

      if (!project)
        throw new HttpException('Project not found', HttpStatus.BAD_REQUEST);

      return {
        project: {
          ...project,
          ...(summary && { tasks: taskOptions }),
          ...(access ? { current_role: access.role } : {}),
        },
        ...(summary ? {} : { tasks: project.tasks }),
        success: 'success',
      };
    } catch (err) {
      throw err;
    }
  }

  async findProjects() {
    const projects = await this.projectRepository.find({
      relations: ['user', 'tasks'],
    });

    const res = {
      success: 'success',
      message: 'successful',
      data: projects,
    };
    return res;
  }

  async findUserProjects(
    user: any,
    organizationId: string,
    page: number = 1,
    limit: number = 10,
    search?: string,
    status?: string,
    due_date?: string,
    group: string = 'all',
    cards = false,
  ): Promise<any> {
    try {
      // 1. Await the user search result
      const userFound = await this.usersService.getUserAccountById(user.userId);
      if (!userFound) {
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      }
      // 2. Use the query builder
      // const queryBuilder = this.projectRepository.createQueryBuilder('project');
      // Use TenantQueryHelper for organization filtering
      const queryBuilder = TenantQueryHelper.createOrganizationQuery(
        this.projectRepository,
        organizationId,
        'project',
      );

      // 1. Select project fields (all fields by default)
      queryBuilder.select('project');

      // 2. Join owner (exclude sensitive fields)
      queryBuilder.leftJoin('project.user', 'owner').addSelect([
        'owner.id',
        'owner.first_name',
        'owner.last_name',
        'owner.email',
        'owner.avatar',
        'owner.username',
        // add any other owner fields you DO want
      ]);

      if (cards) {
        queryBuilder
          .loadRelationCountAndMap('project.taskCount', 'project.tasks')
          .loadRelationCountAndMap('project.resourceCount', 'project.resources');
      } else {
        queryBuilder
          .leftJoinAndSelect('project.tasks', 'tasks')
          .leftJoinAndSelect('tasks.status', 'status')
          .leftJoin('tasks.assignees', 'assignees')
          .addSelect([
            'assignees.id',
            'assignees.first_name',
            'assignees.last_name',
            'assignees.email',
            'assignees.avatar',
          ])
          .leftJoinAndSelect('project.resources', 'resources');
      }

      queryBuilder
        .leftJoinAndSelect('project.tags', 'tags')
        .leftJoinAndSelect('project.categories', 'categories');

      // 4. Join project peers + peer users (exclude sensitive peer fields)
      queryBuilder
        .leftJoinAndSelect('project.projectPeers', 'projectPeers')
        .leftJoin('projectPeers.user', 'peerUsers')
        .addSelect([
          'peerUsers.id',
          'peerUsers.first_name',
          'peerUsers.last_name',
          'peerUsers.email',
          'peerUsers.avatar',
          'peerUsers.username',
          // add other peer fields you DO want
        ]);

      // 3. Apply joins and relations cleanly
      // queryBuilder
      //   .leftJoinAndSelect('project.user', 'owner') // project owner
      //   .leftJoinAndSelect('project.tasks', 'tasks')
      //   .leftJoinAndSelect('project.tags', 'tags')
      //   .leftJoinAndSelect('project.categories', 'categories')
      //   .leftJoinAndSelect('project.projectPeers', 'projectPeers')
      //   .leftJoinAndSelect('projectPeers.user', 'peerUsers'); // <-- select peer users properly

      // 4. Apply group conditions cleanly
      switch (group) {
        case 'my':
          queryBuilder
            .where('owner.id = :userId', { userId: userFound.id })
            .andWhere('project.organization_id = :organizationId', {
              organizationId,
            });
          break;

        case 'peer':
          queryBuilder.where((qb) => {
            const subQuery = qb
              .subQuery()
              .select('pp.project_id')
              .from('project_peers', 'pp')
              .where('pp.user_id = :userId', { userId: userFound.id })
              .andWhere('pp.organization_id = :organizationId', {
                organizationId,
              })
              .getQuery();
            return 'project.id IN ' + subQuery;
          });
          // queryBuilder.where('peerUsers.id = :userId', {
          //   userId: userFound.id,
          // });
          break;

        case 'all':
        default:
          queryBuilder.where(
            new Brackets((qb) => {
              qb.where('owner.id = :userId', { userId: userFound.id })
                .andWhere('project.organization_id = :organizationId', {
                  organizationId,
                })
                .orWhere((subQb) => {
                  const subQuery = subQb
                    .subQuery()
                    .select('pp.project_id')
                    .from('project_peers', 'pp')
                    .where('pp.user_id = :userId', { userId: userFound.id })
                    .andWhere('pp.organization_id = :organizationId', {
                      organizationId,
                    })
                    .getQuery();
                  return 'project.id IN ' + subQuery;
                });
            }),
          );
          // queryBuilder.where(
          //   new Brackets((qb) => {
          //     qb.where('owner.id = :userId', { userId: userFound.id }).orWhere(
          //       'peerUsers.id = :userId',
          //       { userId: userFound.id },
          //     );
          //   }),
          // );
          break;
      }

      // 5. Search filter
      if (search) {
        const lowered = `%${search.toLowerCase()}%`;
        queryBuilder.andWhere(
          `(LOWER(project.title) LIKE :search OR LOWER(project.description) LIKE :search)`,
          { search: lowered },
        );
      }

      // 6. Status filter
      if (status && status !== 'all') {
        const loweredStatus = status.toLowerCase();
        queryBuilder.andWhere(`LOWER(project.status) = :status`, {
          status: loweredStatus,
        });
      }

      // 7. Due date filter
      if (due_date) {
        queryBuilder.andWhere(`DATE(project.due_date) = DATE(:due_date)`, {
          due_date: due_date,
        });
      }

      // 8. Pagination and ordering
      queryBuilder.skip((page - 1) * limit);
      queryBuilder.take(limit);
      queryBuilder.orderBy('project.created_at', 'DESC');

      // 9. Execute query
      const [result, total] = await queryBuilder.getManyAndCount();
      const lastPage = Math.ceil(total / limit);

      return {
        data: result,
        meta: {
          current_page: Number(page),
          from: (page - 1) * limit + 1,
          last_page: lastPage,
          per_page: Number(limit),
          to: (page - 1) * limit + result.length,
          total: total,
        },
        success: 'success',
      };
    } catch (error) {
      AppLogger.error('ProjectsService', 'Error fetching user projects');
      throw new HttpException(
        'Error fetching user projects',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async getQuickTaskOptions(user: any, organizationId: string) {
    const scope = await this.authorizationService.getProjectAccessScope(
      user,
      organizationId,
    );
    const query = this.projectRepository
      .createQueryBuilder('project')
      .leftJoin('project.user', 'owner')
      .leftJoin(
        'project.projectPeers',
        'peer',
        'peer.user_id = :userId AND peer.organization_id = :organizationId AND peer.status = :connected AND peer.is_confirmed = 1',
      )
      .where('project.organization_id = :organizationId', { organizationId })
      .setParameters({ userId: scope.userId, connected: 'connected' });
    if (!scope.canAccessAllProjects)
      query.andWhere('(owner.id = :userId OR peer.id IS NOT NULL)');
    const projects = await query
      .select([
        'project.id AS id',
        'project.title AS title',
        'project.default_ingestion_status_id AS default_ingestion_status_id',
      ])
      .distinct(true)
      .orderBy('project.title', 'ASC')
      .getRawMany();
    return { success: true, data: projects };
  }

  async updateProject(
    id: number,
    updateProjectDetails: UpdateProjectDto,
    user: any,
    organizationId: string,
  ) {
    try {
      await this.authorizationService.assertProjectPermission(
        user,
        organizationId,
        id,
        ProjectPermission.EDIT,
      );
      const project = await this.projectRepository.findOneBy({
        id,
        organization_id: organizationId,
      });
      if (!project) {
        throw new HttpException('Project not found', HttpStatus.BAD_REQUEST);
      }

      const richDescription = normalizeRichTextDescription({
        description: updateProjectDetails.description,
        description_html: updateProjectDetails.description_html,
      });
      const data: Partial<Project> = {};

      if (typeof updateProjectDetails.title !== 'undefined') {
        data.title = updateProjectDetails.title;
      }

      if (richDescription) {
        data.description = richDescription.description;
        data.description_html = richDescription.description_html;
      }

      if (typeof updateProjectDetails.color !== 'undefined') {
        data.color = updateProjectDetails.color;
      }

      if (typeof updateProjectDetails.icon !== 'undefined') {
        data.icon = updateProjectDetails.icon;
      }

      if (typeof updateProjectDetails.status !== 'undefined') {
        data.status = updateProjectDetails.status;
      }

      if (typeof updateProjectDetails.due_date !== 'undefined') {
        data.due_date = updateProjectDetails.due_date
          ? new Date(updateProjectDetails.due_date)
          : null;
      }

      if (Object.keys(data).length === 0) {
        return {
          error: 'error',
          message: 'No valid project fields were provided',
        };
      }
      const auditEnabled = Boolean(
        (
          await this.entitlementsService.resolveForActor(user, organizationId)
        ).find((item) => item.key === CapabilityKey.ADVANCED_AUDIT_TRAIL)
          ?.enabled,
      );
      const updatedProject = await this.entityManager.transaction(
        async (manager) => {
          const repository = manager.getRepository(Project);
          const updatedResult = await repository.update(
            { id, organization_id: organizationId },
            { ...data },
          );
          if (!updatedResult.affected) {
            throw new NotFoundException('Project not found');
          }
          const updated = await repository.findOne({
            where: { id, organization_id: organizationId },
            relations: ['user'],
          });
          if (!updated) throw new NotFoundException('Project not found');
          if (auditEnabled) {
            await this.auditWriter.append(manager, {
              organizationId,
              projectId: updated.id,
              action: AuditAction.PROJECT_UPDATED,
              actor: {
                type: AuditActorType.HUMAN,
                id: user.userId,
                label: `User ${user.userId}`,
              },
              subject: {
                type: AuditSubjectType.PROJECT,
                id: updated.id,
                label: updated.title,
              },
              source: AuditSource.API,
              correlationId: this.auditWriter.correlationId(),
              before: {
                name: project.title,
                status: project.status,
                owner_id: project.user?.id ?? null,
              },
              after: {
                name: updated.title,
                status: updated.status,
                owner_id: updated.user?.id ?? null,
              },
            });
          }
          return updated;
        },
      );

      return {
        success: 'success',
        message: 'Project updated successfully',
        data: {
          id: updatedProject.id,
          title: updatedProject.title,
          description: updatedProject.description,
          description_html: updatedProject.description_html,
          color: updatedProject.color,
          icon: updatedProject.icon,
          status: updatedProject.status,
          due_date: updatedProject.due_date,
        },
      };
    } catch (error) {
      throw error instanceof HttpException
        ? error
        : new HttpException(
            'Error updating project',
            HttpStatus.INTERNAL_SERVER_ERROR,
          );
    }

    // return this.taskRepository.update({ id }, { ...updateTaskDetails });
  }

  async listIngestKeysForProject(
    user: any,
    projectId: number,
    organizationId: string,
  ) {
    await this.getProjectForIngestionSettings(user, projectId, organizationId);

    const keys = await this.ingestApiKeyRepository.find({
      where: {
        projectId,
        organization_id: organizationId,
      },
      order: {
        created_at: 'DESC',
      },
    });

    return {
      success: true,
      data: keys.map((key) => this.mapIngestKeyForClient(key)),
    };
  }

  async createIngestKeyForProject(
    user: any,
    projectId: number,
    organizationId: string,
    mode: 'live' | 'test',
    dto: CreateIngestKeyDto,
  ) {
    const { project } = await this.getProjectForIngestionSettings(
      user,
      projectId,
      organizationId,
    );

    if (!project.default_ingestion_status_id) {
      throw new HttpException(
        'Set a default ingestion status before generating an API key',
        HttpStatus.BAD_REQUEST,
      );
    }

    const rawKey = this.ingestionKeyService.generateRawKey(mode);
    const entity = this.ingestApiKeyRepository.create({
      projectId: project.id,
      project,
      organization_id: organizationId,
      keyHash: this.ingestionKeyService.hashKey(rawKey),
      keyPrefix: this.ingestionKeyService.getKeyPrefix(rawKey),
      label: this.ingestionKeyService.buildLabel(dto?.label, mode),
      revoked_at: null,
      last_used_at: null,
    });

    const savedKey = await this.ingestApiKeyRepository.save(entity);

    return {
      success: true,
      message: `${
        mode === 'test' ? 'Test' : 'Live'
      } ingestion key created successfully`,
      data: {
        ...this.mapIngestKeyForClient(savedKey),
        apiKey: rawKey,
      },
    };
  }

  async revokeIngestKeyForProject(
    user: any,
    projectId: number,
    keyId: number,
    organizationId: string,
  ) {
    await this.getProjectForIngestionSettings(user, projectId, organizationId);

    const key = await this.ingestApiKeyRepository.findOne({
      where: {
        id: keyId,
        projectId,
        organization_id: organizationId,
      },
    });

    if (!key) {
      throw new HttpException('Ingestion key not found', HttpStatus.NOT_FOUND);
    }

    if (!key.revoked_at) {
      key.revoked_at = new Date();
      await this.ingestApiKeyRepository.save(key);
    }

    return {
      success: true,
      message: 'Ingestion key revoked successfully',
      data: this.mapIngestKeyForClient(key),
    };
  }

  async updateDefaultIngestionStatus(
    user: any,
    projectId: number,
    organizationId: string,
    defaultIngestionStatusId: number,
    ingestionClosedTaskDedupeBehavior?:
      | 'reopen'
      | 'create_new'
      | 'reopen_if_recent',
    closedTaskReopenWindowDays?: number,
  ) {
    const { project } = await this.getProjectForIngestionSettings(
      user,
      projectId,
      organizationId,
    );

    const status = await this.statusRepository.findOne({
      where: {
        id: defaultIngestionStatusId,
        project: { id: projectId },
        organization_id: organizationId,
      },
      relations: ['project'],
    });

    if (!status) {
      throw new HttpException(
        'Selected ingestion status does not belong to this project',
        HttpStatus.BAD_REQUEST,
      );
    }

    project.default_ingestion_status_id = status.id;
    project.defaultIngestionStatus = status;
    await this.projectRepository.save(project);

    let ingestionSettings =
      await this.projectIngestionSettingsRepository.findOne({
        where: { projectId: project.id },
      });

    if (!ingestionSettings) {
      ingestionSettings = this.projectIngestionSettingsRepository.create({
        projectId: project.id,
        closedTaskDedupeBehavior: 'reopen',
        reopenIfRecentWindowDays: 7,
      });
    }

    if (ingestionClosedTaskDedupeBehavior) {
      ingestionSettings.closedTaskDedupeBehavior =
        ingestionClosedTaskDedupeBehavior;
    }

    if (closedTaskReopenWindowDays) {
      ingestionSettings.reopenIfRecentWindowDays = closedTaskReopenWindowDays;
    }

    ingestionSettings =
      await this.projectIngestionSettingsRepository.save(ingestionSettings);

    return {
      success: true,
      message: 'Default ingestion status updated successfully',
      data: {
        projectId: project.id,
        default_ingestion_status_id: status.id,
        default_ingestion_status: {
          id: status.id,
          title: status.title,
          color: status.color,
          isTerminal: status.isTerminal,
        },
        ingestion_closed_task_dedupe_behavior:
          ingestionSettings.closedTaskDedupeBehavior,
        closed_task_reopen_window_days:
          ingestionSettings.reopenIfRecentWindowDays,
      },
    };
  }

  async deleteProject(
    user: any,
    id: number,
    organizationId: string,
  ): Promise<any> {
    try {
      await this.authorizationService.assertProjectPermission(
        user,
        organizationId,
        id,
        ProjectPermission.MANAGE_SETTINGS,
      );
      const userFound = await this.usersService.getUserAccountById(user.userId);
      if (!userFound) {
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      }
      const project = await this.projectRepository.findOne({
        where: { id, organization_id: organizationId },
        relations: ['user'],
      });
      if (!project) throw new NotFoundException('Project not found');
      const auditEnabled = Boolean(
        (
          await this.entitlementsService.resolveForActor(user, organizationId)
        ).find((item) => item.key === CapabilityKey.ADVANCED_AUDIT_TRAIL)
          ?.enabled,
      );

      // console.log(project);

      // return;
      await this.entityManager.transaction(async (manager) => {
        if (auditEnabled)
          await this.auditWriter.append(manager, {
            organizationId,
            projectId: project.id,
            action: AuditAction.PROJECT_DELETED,
            actor: {
              type: AuditActorType.HUMAN,
              id: userFound.id,
              label:
                userFound.fullName || userFound.email || `User ${userFound.id}`,
            },
            subject: {
              type: AuditSubjectType.PROJECT,
              id: project.id,
              label: project.title,
            },
            source: AuditSource.API,
            correlationId: this.auditWriter.correlationId(),
            before: {
              name: project.title,
              status: project.status,
              owner_id: project.user?.id ?? null,
            },
          });
        // These project-owned graphs reference project statuses with RESTRICT
        // constraints. Remove them first so MySQL does not attempt to delete a
        // status while it is still referenced through a parallel cascade path.
        await manager.query(
          'DELETE FROM `task_transition_history` WHERE `project_id` = ? AND `organization_id` = ?',
          [id, organizationId],
        );
        await manager.query(
          'DELETE FROM `project_workflows` WHERE `project_id` = ? AND `organization_id` = ?',
          [id, organizationId],
        );
        await manager.query(
          'DELETE FROM `request_form_submissions` WHERE `project_id` = ? AND `organization_id` = ?',
          [id, organizationId],
        );
        await manager.query(
          'DELETE FROM `request_forms` WHERE `project_id` = ? AND `organization_id` = ?',
          [id, organizationId],
        );
        const result = await manager.getRepository(Project).delete({
          id,
          organization_id: organizationId,
        });
        if (!result.affected) {
          throw new NotFoundException('Project not found');
        }
      });

      return { success: 'success', message: 'Project deleted successfully' };
    } catch (err) {
      AppLogger.error('ProjectsService', 'Error deleting project', {
        projectId: id,
        organizationId,
        message: err instanceof Error ? err.message : String(err),
      });
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        'Error deleting project',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async exportProjectWorkbook(
    id: number,
    user: any,
    organizationId: string,
  ): Promise<{ filename: string; content: Buffer; mimeType: string }> {
    await this.authorizationService.assertProjectPermission(
      user,
      organizationId,
      id,
      ProjectPermission.VIEW,
    );
    const userFound = await this.usersService.getUserAccountById(user.userId);
    if (!userFound) {
      throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
    }

    const project = await this.projectRepository.findOne({
      where: { id, organization_id: organizationId },
      relations: [
        'user',
        'tasks',
        'tasks.status',
        'tasks.assignees',
        'tasks.resources',
        'projectPeers',
        'projectPeers.user',
        'resources',
        'resources.task',
      ],
    });

    if (!project) {
      throw new HttpException('Project not found', HttpStatus.NOT_FOUND);
    }

    const participants = [
      {
        id: project.user?.id,
        first_name: project.user?.first_name,
        last_name: project.user?.last_name,
        email: project.user?.email,
        roleLabel: 'Owner',
        joinedAt: project.created_at,
      },
      ...(project.projectPeers ?? []).map((peer) => ({
        id: peer.user?.id,
        first_name: peer.user?.first_name,
        last_name: peer.user?.last_name,
        email: peer.user?.email,
        roleLabel: 'Collaborator',
        joinedAt: peer.created_at,
      })),
    ].filter((participant) => participant.id);

    const uniqueParticipants = Array.from(
      new Map(
        participants.map((participant) => [participant.id, participant]),
      ).values(),
    );

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Tailpoint';
    workbook.created = new Date();
    workbook.modified = new Date();
    workbook.company = 'Tailpoint';

    const addSheet = (
      name: string,
      rows: Array<Array<string | number | Date>>,
    ) => {
      const worksheet = workbook.addWorksheet(name);
      rows.forEach((row) => worksheet.addRow(row));
      const headerRow = worksheet.getRow(1);
      headerRow.font = { bold: true };
      headerRow.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFEAF2F8' },
      };
      headerRow.alignment = { vertical: 'middle' };

      worksheet.columns.forEach((column) => {
        let maxLength = 12;
        column.eachCell?.({ includeEmpty: true }, (cell) => {
          const cellValue = cell.value == null ? '' : String(cell.value);
          maxLength = Math.max(maxLength, Math.min(cellValue.length + 2, 48));
        });
        column.width = maxLength;
      });

      return worksheet;
    };

    addSheet('Project Overview', [
      ['Field', 'Value'],
      ['Title', project.title],
      ['Description', toPlainText(project.description)],
      ['Status', project.status],
      ['Due Date', project.due_date ?? ''],
      [
        'Owner',
        `${project.user?.first_name ?? ''} ${
          project.user?.last_name ?? ''
        }`.trim(),
      ],
      ['Owner Email', project.user?.email ?? ''],
      ['Tasks Count', project.tasks?.length ?? 0],
      [
        'Resources Count',
        (project.resources ?? []).filter((resource) => !resource.task).length,
      ],
      ['Team Count', uniqueParticipants.length],
      ['Created At', project.created_at ?? ''],
      ['Updated At', project.updated_at ?? ''],
    ]);

    addSheet('Tasks', [
      [
        'Title',
        'Description',
        'Status',
        'Priority',
        'Due Date',
        'Assignees',
        'Created At',
        'Updated At',
        'Attachment Count',
      ],
      ...(project.tasks ?? []).map((task) => [
        task.title ?? '',
        toPlainText(task.description),
        task.status?.title ?? '',
        Number(task.priority) === 1 ? 'High' : 'Normal',
        task.due_date ?? '',
        (task.assignees ?? [])
          .map(
            (assignee) =>
              `${assignee.first_name ?? ''} ${
                assignee.last_name ?? ''
              }`.trim() || assignee.email,
          )
          .join(', '),
        task.created_at ?? '',
        task.updated_at ?? '',
        task.resources?.length ?? 0,
      ]),
    ]);

    const customFieldsEnabled = Boolean(
      (
        await this.entitlementsService.resolveForActor(user, organizationId)
      ).find((item) => item.key === CapabilityKey.CUSTOM_FIELDS)?.enabled,
    );
    if (customFieldsEnabled && project.tasks?.length) {
      const serialized = await this.customFieldsService.serializeTasks(
        organizationId,
        project.tasks.map((task) => ({
          id: task.id,
          projectId: project.id,
        })),
      );
      addSheet('Custom Fields', [
        [
          'Task ID',
          'Task Title',
          'Field Key',
          'Field Name',
          'Field Type',
          'Archived',
          'Normalized Value',
        ],
        ...project.tasks.flatMap((task) =>
          (serialized.get(task.id) ?? []).map((field) => [
            task.id,
            task.title ?? '',
            field.key,
            field.name,
            field.type,
            field.archived ? 'Yes' : 'No',
            Array.isArray(field.value)
              ? JSON.stringify(field.value)
              : field.value === null
                ? ''
                : String(field.value),
          ]),
        ),
      ]);
    }

    addSheet('Resources', [
      [
        'Title',
        'Type',
        'Description',
        'URL',
        'Task',
        'File Size',
        'Created At',
      ],
      ...((project.resources ?? []).map((resource) => [
        resource.title ?? '',
        resource.type ?? '',
        toPlainText(resource.description),
        resource.url ?? '',
        resource.task?.title ?? '',
        resource.file_size ?? '',
        resource.createdAt ?? '',
      ]) ?? []),
    ]);

    addSheet('Team', [
      ['Name', 'Email', 'Role', 'Joined At'],
      ...uniqueParticipants.map((participant) => [
        `${participant.first_name ?? ''} ${participant.last_name ?? ''}`.trim(),
        participant.email ?? '',
        participant.roleLabel,
        participant.joinedAt ?? '',
      ]),
    ]);

    const safeTitle = (project.title || `project-${project.id}`)
      .replace(/[^a-z0-9_-]+/gi, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .toLowerCase();

    return {
      filename: `${safeTitle || `project-${project.id}`}-export.xlsx`,
      content: Buffer.from(await workbook.xlsx.writeBuffer()),
      mimeType:
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
  }

  async getProjectsPeer(
    user: any,
    id: number,
    organizationId: string,
    query?: string,
  ) {
    try {
      const userFound = await this.usersService.getUserAccountById(user.userId);
      if (!userFound) {
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      }

      // Verify project exists and belongs to organization
      const project = await this.projectRepository.findOne({
        where: { id, organization_id: organizationId },
        relations: ['user'],
      });

      if (!project) {
        throw new HttpException(
          'Project not found in this organization',
          HttpStatus.NOT_FOUND,
        );
      }

      // Build query with organization filtering
      const queryBuilder = this.projectPeerRepository
        .createQueryBuilder('project_peer')
        .innerJoin(
          'project_peer.project',
          'project',
          'project.organization_id = :organizationId',
          { organizationId },
        )
        .innerJoinAndSelect('project_peer.user', 'user')
        .where('project_peer.project.id = :projectId', {
          projectId: project.id,
        })
        .andWhere('project_peer.organization_id = :organizationId', {
          organizationId,
        })
        .select([
          'project_peer.id',
          'user.id',
          'user.first_name',
          'user.last_name',
          'user.email',
          'user.avatar',
        ]);

      if (query) {
        const lowerQuery = query.toLowerCase();
        queryBuilder.andWhere(
          `(LOWER(user.first_name) LIKE LOWER(:query) OR LOWER(user.last_name) LIKE LOWER(:query) OR LOWER(user.email) LIKE LOWER(:query))`,
          { query: `%${lowerQuery}%` },
        );
      }

      const projectPeers = await queryBuilder.getMany();

      const ownerParticipant = project.user
        ? {
            id: `owner-${project.user.id}`,
            user: {
              id: project.user.id,
              first_name: project.user.first_name,
              last_name: project.user.last_name,
              email: project.user.email,
              avatar: project.user.avatar,
            },
            isOwner: true,
            roleLabel: 'Owner',
          }
        : null;

      const collaborators = projectPeers.map((peer) => ({
        ...peer,
        isOwner: false,
        roleLabel: 'Collaborator',
      }));

      const participants = [ownerParticipant, ...collaborators].filter(
        Boolean,
      ) as Array<{
        id: string | number;
        user: {
          id: number;
          first_name?: string;
          last_name?: string;
          email?: string;
          avatar?: string;
        };
        isOwner: boolean;
        roleLabel: string;
      }>;

      const dedupedParticipants = participants.filter(
        (participant, index, list) =>
          list.findIndex(
            (candidate) =>
              String(candidate.user?.id) === String(participant.user?.id),
          ) === index,
      );

      return {
        success: true,
        data: dedupedParticipants,
      };
    } catch (err) {
      AppLogger.error('ProjectsService', 'Error fetching project peers');
      throw new HttpException(
        err?.message || 'Failed to fetch project peers',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async getProjectsPeer2(user: any, id: number, query?: string) {
    try {
      const userFound = await this.usersService.getUserAccountById(user.userId);
      if (!userFound) {
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      }

      const project = await this.projectRepository.findOneBy({ id });
      if (!project)
        throw new HttpException('Project not found', HttpStatus.BAD_REQUEST);

      const queryBuilder = this.projectPeerRepository
        .createQueryBuilder('project_peer')
        .innerJoinAndSelect('project_peer.project', 'project')
        .innerJoinAndSelect('project_peer.user', 'user')
        .where('project_peer.project.id = :projectId', {
          projectId: project.id,
        })
        .select([
          'project_peer.id',
          'user.id',
          'user.first_name',
          'user.last_name',
          'user.email',
          'user.avatar',
        ]);

      if (query) {
        const lowerQuery = query.toLowerCase();
        queryBuilder.andWhere(
          `(LOWER(user.first_name) LIKE LOWER(:query) OR LOWER(user.last_name) LIKE LOWER(:query) OR LOWER(user.email) LIKE LOWER(:query))`,
          { query: `%${lowerQuery}%` },
        );
      }

      const project_peers = await queryBuilder.getMany();

      return {
        success: true,
        data: project_peers,
      };
    } catch (err) {
      throw new HttpException(
        err?.message || 'Failed to fetch project peers',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async getUserAccountById(userId: any) {
    const userFound = await this.usersService.getUserAccountById(userId);
    if (!userFound) {
      throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
    }

    delete userFound.password;
    delete userFound.logged_in;
    return userFound;
  }

  // async getProjectsPeer(user: any, projectId: number, query?: string) {
  //   try {
  //     const userFound = await this.usersService.getUserAccountById(user.userId);
  //     if (!userFound) {
  //       throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
  //     }

  //     const project = await this.projectRepository.findOneBy({ id: projectId });
  //     if (!project)
  //       throw new HttpException('Project not found', HttpStatus.BAD_REQUEST);

  //     const qb = this.projectPeerRepository
  //       .createQueryBuilder('project_peer')
  //       .innerJoinAndSelect('project_peer.project', 'project')
  //       .innerJoinAndSelect('project_peer.user', 'user')
  //       .where('project_peer.project.id = :projectId', {
  //         projectId: project.id,
  //       });

  //     // Optional filtering
  //     if (query && query.trim() !== '') {
  //       qb.andWhere(
  //         new Brackets((qb) => {
  //           qb.where('LOWER(user.first_name) LIKE :q', { q: `%${query.toLowerCase()}%` })
  //             .orWhere('LOWER(user.last_name) LIKE :q', { q: `%${query.toLowerCase()}%` })
  //             .orWhere('LOWER(user.email) LIKE :q', { q: `%${query.toLowerCase()}%` });
  //         })
  //       );
  //     }

  //     const project_peers = await qb
  //       .select([
  //         'project_peer.id',
  //         'user.id',
  //         'user.first_name',
  //         'user.last_name',
  //         'user.email',
  //         'user.avatar',
  //       ])
  //       .orderBy('user.first_name', 'ASC')
  //       .getMany();

  //     return {
  //       success: true,
  //       data: project_peers,
  //     };
  //   } catch (err) {
  //     throw new HttpException('Failed to fetch project peers', HttpStatus.INTERNAL_SERVER_ERROR);
  //   }
  // }

  async getProjectTasks(
    id: number,
    user: any,
    organizationId: string,
  ): Promise<any> {
    try {
      const userFound = await this.usersService.getUserAccountById(user.userId);
      if (!userFound) {
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      }

      // Verify project exists and belongs to organization
      const project = await this.projectRepository.findOne({
        where: { id, organization_id: organizationId },
      });

      if (!project) {
        throw new HttpException(
          'Project not found in this organization',
          HttpStatus.NOT_FOUND,
        );
      }

      // Get tasks with organization filtering
      // const tasks = await this.taskRepository.find({
      //   where: {
      //     project: { id: project.id },
      //     organization_id: organizationId,
      //   },
      //   relations: ['tags', 'project', 'status', 'assignees', 'resources'],
      //   order: { created_at: 'DESC' },
      // });

      const tasks = await this.taskRepository
        .createQueryBuilder('task')
        .leftJoinAndSelect('task.tags', 'tags')
        .leftJoinAndSelect('task.project', 'project')
        .leftJoinAndSelect('task.status', 'status')
        .leftJoinAndSelect('task.assignees', 'assignees')
        .leftJoinAndSelect('task.ingestedEvents', 'ingestedEvents')
        .leftJoinAndSelect(
          'task.resources',
          'resources',
          'resources.task IS NOT NULL', // ← explicitly exclude project-level resources
        )
        .where('task.project_id = :projectId', { projectId: project.id })
        .andWhere('task.organization_id = :organizationId', { organizationId })
        .orderBy('task.created_at', 'DESC')
        .getMany();

      return {
        success: 'success',
        data: tasks,
      };
    } catch (err) {
      AppLogger.error('ProjectsService', 'Error fetching project tasks');
      throw new HttpException(
        err?.message || 'Failed to fetch project tasks',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async createProject(
    user: any,
    organizationId: string,
    createProjectDetails: any,
  ) {
    try {
      // Validate user exists
      const userFound = await this.usersService.getUserAccountById(user.userId);
      if (!userFound) {
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      }

      const organization = await this.orgRepository.findOne({
        where: { id: organizationId },
      });

      // Parse category IDs
      const categoryIds = this.formatParseCategoryIds(
        createProjectDetails.category,
      );

      // Get categories from database
      const categories = await this.getCategoriesByIds(categoryIds);

      // Build project payload
      const richDescription = normalizeRichTextDescription({
        description: createProjectDetails.description,
        description_html: createProjectDetails.description_html,
      });
      const payload = {
        title: createProjectDetails.title,
        description: richDescription?.description ?? '',
        description_html: richDescription?.description_html ?? null,
        due_date: moment.utc(createProjectDetails.deadline).toDate(),
        color: createProjectDetails.color,
        icon: createProjectDetails.icon,
        status: createProjectDetails.status,
        user: userFound,
        categories: categories ?? [],
        organization_id: organizationId, // Add organization_id
        organization, // Add organization_id
      };

      // const savedProject = null;

      // console.log(createProjectDetails.peers, 'createProjectDetails.peers');
      // return;
      const savedTemplates = await this.projectStatusTemplateRepository.find({
        order: { tabId: 'ASC', id: 'ASC' },
      });
      const defaultStatuses = this.normalizeProjectStatuses(savedTemplates);
      const auditEnabled = Boolean(
        (
          await this.entitlementsService.resolveForActor(user, organizationId)
        ).find((item) => item.key === CapabilityKey.ADVANCED_AUDIT_TRAIL)
          ?.enabled,
      );
      const savedProject = await this.entityManager.transaction(
        async (manager) => {
          const newProject = manager.getRepository(Project).create(payload);
          const saved = await manager.getRepository(Project).save(newProject);
          const statuses = defaultStatuses.map((status) => ({
            ...status,
            project: saved,
            organization_id: organizationId,
            isActive: true,
          }));
          await manager.getRepository(Status).save(statuses);
          if (auditEnabled) {
            await this.auditWriter.append(manager, {
              organizationId,
              projectId: saved.id,
              action: AuditAction.PROJECT_CREATED,
              actor: {
                type: AuditActorType.HUMAN,
                id: userFound.id,
                label:
                  userFound.fullName ||
                  userFound.email ||
                  `User ${userFound.id}`,
              },
              subject: {
                type: AuditSubjectType.PROJECT,
                id: saved.id,
                label: saved.title,
              },
              source: AuditSource.API,
              correlationId: this.auditWriter.correlationId(),
              after: {
                name: saved.title,
                status: saved.status,
                owner_id: userFound.id,
              },
            });
          }
          return saved;
        },
      );

      // Invitations send external mail and intentionally occur after commit.
      if (createProjectDetails.peers && createProjectDetails.peers.length > 0) {
        await this.sendProjectPeerInvite(
          userFound,
          createProjectDetails.peers,
          savedProject,
          organizationId,
        );
      }

      return {
        success: 'success',
        message: 'Project created successfully',
        data: savedProject,
      };
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      } else {
        AppLogger.error('ProjectsService', 'Error creating project');
        throw new HttpException(
          'Internal Server Error',
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }
    }
  }

  async getCategoriesByIds(categoryIds: string[]) {
    if (!categoryIds.length) return [];

    const categories = await this.categoryRepository.find({
      where: categoryIds.map((id) => ({ id: Number.parseInt(id) })),
    });

    if (categories.length !== categoryIds.length) {
      throw new HttpException(
        'Some categories not found',
        HttpStatus.BAD_REQUEST,
      );
    }

    return categories;
  }

  formatParseCategoryIds(category: string): string[] {
    if (!category) return [];

    try {
      return JSON.parse(category);
    } catch (err) {
      throw new HttpException(
        'Invalid categories format',
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  async sendProjectPeerInvite(
    user: any,
    emails: string,
    project: Project,
    organizationId: string,
  ): Promise<any> {
    try {
      const organization = await this.orgRepository.findOne({
        where: { id: organizationId },
      });
      // Validate and clean email addresses
      const peerEmailsArray = JSON.parse(emails);
      // const peerEmailsArray =
      //   await this.usersService.validatePeerInviteEmails(emails);

      // Email validation regex
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

      // Check for invalid emails
      const invalidEmails = peerEmailsArray.filter(
        (email: string) => !emailRegex.test(email),
      );

      if (invalidEmails.length > 0) {
        throw new HttpException(
          `Invalid email address(es) provided: ${invalidEmails.join(', ')}`,
          HttpStatus.BAD_REQUEST,
        );
      }
      // console.log(peerEmailsArray, 'peerEmailsArray')
      // return

      // Process each peer email
      // console.log(peerEmailsArray)
      // return
      for (const email of peerEmailsArray) {
        // Skip if it's the current user's email
        if (user?.email === email) continue;

        // Find if the peer already exists as a user
        const foundPeer = await this.usersService.getUserAccountByEmail(email);
        const inviteCode = this.usersService.generateInviteCode();
        const inviteExpiry = addDays(new Date(), 7);

        // return
        // If peer exists as a user
        if (foundPeer && foundPeer.is_active) {
          // Check if user peer relationship already exists
          // const existingPeer = await this.userPeerRepository.findOne({
          //   where: { user: { id: user?.id }, peer: { id: foundPeer?.id } },
          // });

          // Check if project peer relationship already exists
          const existingProjectPeer = await this.projectPeerRepository.findOne({
            where: {
              user: { id: foundPeer?.id },
              addedBy: { id: user?.id },
              project: { id: project?.id }, // Important: Link to the specific project
            },
          });

          // If no existing project peer relationship, create project peer invite
          if (!existingProjectPeer) {
            // Create project peer invite
            await this.projectPeerInviteRepository.save({
              inviter_user_id: user,
              email,
              project: project, // Important: Link to the specific project
              invite_code: inviteCode,
              status: 'pending',
              due_date: inviteExpiry,
              organization,
              organization_id: organization.id,
            });

            try {
              const payload = {
                recipient: foundPeer,
                sender: user,
                title: 'You received an invite',
                message: `${user?.fullName} sent you an invite to be a Peer on his Project ${project?.title}`,
                type: NOTIFICATION_TYPES.PROJECT_PEER_REQUEST,
              };

              // build payload
              await this.notificationService.createNotification(
                foundPeer,
                payload,
                organizationId,
              );
              // return;

              // Send project peer invite email
              await this.sendProjectPeerInviteMail(
                email,
                foundPeer,
                user,
                inviteCode,
                foundPeer,
                project, // Pass the project to the email function
              );
            } catch (err) {}
          }
        } else {
          // Handle invites for non-existing users
          continue;
        }
      }

      return {
        success: true,
        message: 'Peer invites sent successfully',
      };
    } catch (err) {
      AppLogger.error('ProjectsService', 'Error in sending peer invite');
      throw new UnauthorizedException('Could not send peer invites');
    }
  }

  async sendProjectPeerInvite2(
    user: any,
    emails: string,
    project: Project,
    organizationId: string,
  ): Promise<any> {
    try {
      // Validate and clean email addresses
      const peerEmailsArray = JSON.parse(emails);
      // const peerEmailsArray =
      //   await this.usersService.validatePeerInviteEmails(emails);

      // Email validation regex
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

      // Check for invalid emails
      const invalidEmails = peerEmailsArray.filter(
        (email: string) => !emailRegex.test(email),
      );

      if (invalidEmails.length > 0) {
        throw new HttpException(
          `Invalid email address(es) provided: ${invalidEmails.join(', ')}`,
          HttpStatus.BAD_REQUEST,
        );
      }
      // console.log(peerEmailsArray, 'peerEmailsArray')
      // return

      // Process each peer email
      // console.log(peerEmailsArray)
      // return
      for (const email of peerEmailsArray) {
        // Skip if it's the current user's email
        if (user?.email === email) continue;

        // Find if the peer already exists as a user
        const foundPeer = await this.usersService.getUserAccountByEmail(email);
        const inviteCode = this.usersService.generateInviteCode();
        const inviteExpiry = addDays(new Date(), 7);

        // return
        // If peer exists as a user
        if (foundPeer) {
          // Check if user peer relationship already exists
          const existingPeer = await this.userPeerRepository.findOne({
            where: { user: { id: user?.id }, peer: { id: foundPeer?.id } },
          });

          // console.log(user, foundPeer, existingPeer, 'belbbkce');
          // return;

          // If no existing peer relationship, create user peer invite
          if (!existingPeer) {
            // Create user peer invite
            await this.userPeerInviteRepository.save({
              inviter_user_id: user,
              email,
              invite_code: inviteCode,
              invited_as: 'member',
              status: 'pending',
              due_date: inviteExpiry,
            });

            // Send user peer invite email
            await this.usersService.sendInviteMail(
              email,
              foundPeer,
              user,
              'member',
              inviteCode,
              foundPeer,
              project,
            );
            continue;
          }

          // console.log(existingPeer, 'existingPeerexistingPeer');
          // Check if project peer relationship already exists
          const existingProjectPeer = await this.projectPeerRepository.findOne({
            where: {
              user: { id: foundPeer?.id },
              addedBy: { id: user?.id },
              project: { id: project?.id }, // Important: Link to the specific project
            },
          });

          // If no existing project peer relationship, create project peer invite
          if (!existingProjectPeer) {
            // Create project peer invite
            await this.projectPeerInviteRepository.save({
              inviter_user_id: user,
              email,
              project: project, // Important: Link to the specific project
              invite_code: inviteCode,
              status: 'pending',
              due_date: inviteExpiry,
            });

            try {
              const payload = {
                recipient: foundPeer,
                sender: user,
                title: 'You received an invite',
                message: `${user?.fullName} sent you an invite to be a Peer on his Project ${project?.title}`,
                type: NOTIFICATION_TYPES.PROJECT_PEER_REQUEST,
              };

              // build payload
              await this.notificationService.createNotification(
                foundPeer,
                payload,
                organizationId,
              );
            } catch (err) {}

            // return;

            // Send project peer invite email
            await this.sendProjectPeerInviteMail(
              email,
              foundPeer,
              user,
              inviteCode,
              foundPeer,
              project, // Pass the project to the email function
            );
          }
        } else {
          // Handle invites for non-existing users
          // Create project peer invite for non-user
          await this.projectPeerInviteRepository.save({
            inviter_user_id: user,
            email,
            project: project, // Important: Link to the specific project
            invite_code: inviteCode,
            status: 'pending',
            due_date: inviteExpiry,
          });

          // Send project peer invite email to non-user
          await this.sendProjectPeerInviteMail(
            email,
            null, // No user found
            user,
            inviteCode,
            null,
            project, // Pass the project to the email function
          );
        }
      }

      return {
        success: true,
        message: 'Peer invites sent successfully',
      };
    } catch (err) {
      AppLogger.error('ProjectsService', 'Error in sending peer invite');
      throw new UnauthorizedException('Could not send peer invites');
    }
  }

  async sendProjectPeerInviteMail(
    email: string,
    foundPeer,
    user,
    inviteCode,
    existingPeer,
    project = null,
  ): Promise<any> {
    let peerEmail;
    let eventLink;

    if (foundPeer || existingPeer) {
      eventLink = InviteLinks.peerLogin(inviteCode);
    }

    await this.MailingService.sendProjectPeerInvite(
      email,
      user,
      eventLink,
      foundPeer,
      peerEmail,
      project,
    );
  }

  async sendProjectComment(
    user: any,
    projectId: number,
    commentData: any,
    organizationId: string,
  ) {
    try {
      await this.authorizationService.assertProjectPermission(
        user,
        organizationId,
        projectId,
        ProjectPermission.CONTRIBUTE,
      );
      const userFound = await this.usersService.getUserAccountById(user.userId);
      if (!userFound) {
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      }

      const organization = await this.orgRepository.findOne({
        where: { id: organizationId },
      });

      // const project = await this.projectRepository.findOneBy({ id: projectId });
      const project = await this.projectRepository.findOne({
        where: { id: projectId, organization_id: organizationId },
        relations: ['user'], // <-- Load the owner relationship
      });
      if (!project)
        throw new HttpException('Project not found', HttpStatus.BAD_REQUEST);

      const { content, mentions, fileUrl = null } = commentData;

      const taggedUserIds = mentions;

      const message = this.projectCommentRepository.create({
        projectId,
        project,
        author: userFound,
        authorId: userFound.id,
        content,
        fileUrl,
        mentions: taggedUserIds,
        organization_id: organizationId,
        organization,
        is_me: true,
      });
      const newSavedMessage = await this.projectCommentRepository.save(message);

      const savedComment = await this.projectCommentRepository.findOne({
        where: { id: newSavedMessage.id },
        relations: ['author'],
      });

      if (!savedComment) {
        throw new HttpException(
          'Saved comment could not be reloaded',
          HttpStatus.BAD_REQUEST,
        );
      }

      const clientComment = await this.mapProjectCommentForClient(
        savedComment,
        userFound.id,
      );

      delete message?.author?.password;
      delete message?.author?.logged_in;
      delete message?.project?.user?.password;
      delete message?.project?.user?.logged_in;

      this.projectGateway.server
        .to(`project_${projectId}`)
        .emit('new_comment', {
          projectId,
          comment: clientComment,
        });

      // console.log(
      //   {
      //     projectId,
      //     comment: message,
      //   },
      //   'payload',
      // );

      // console.log(taggedUserIds, 'taggedUserIds');

      void this.runCommentSideEffects({
        taggedUserIds,
        userFound,
        project,
        organizationId,
        message: clientComment,
        newSavedMessage,
      });

      return {
        success: true,
        comment: clientComment,
      };
    } catch (err) {
      throw new HttpException(err?.message, HttpStatus.BAD_REQUEST);
    }
  }

  async sendNewCommentPeerNotification(
    userFound: User,
    project: Project,
    organizationId: string,
  ) {
    try {
      // console.log(project, project?.user, 'here')
      const projectOwnerId = project?.user?.id;

      const projectPeers = await this.projectPeerRepository
        .createQueryBuilder('project_peer')
        .innerJoinAndSelect('project_peer.project', 'project')
        .innerJoinAndSelect('project_peer.user', 'user')
        .where('project_peer.project.id = :projectId', {
          projectId: project.id,
        })
        .getMany();

      const notifiedUserIds = new Set<number>();

      for (const peer of projectPeers) {
        const peerUserId = peer.user.id;
        if (peerUserId === userFound.id) continue;

        const recipient =
          await this.usersService.getUserAccountById(peerUserId);

        // build payload
        const notification = {
          title: 'New Comment',
          message: `${userFound?.fullName} commented on project ${(project?.title).toUpperCase()}`,
          sender: userFound,
          recipient,
          type: NOTIFICATION_TYPES.PROJECT_COMMENT,
        };

        // console.log('ewneej')
        await this.notificationService.createNotification(
          userFound,
          notification,
          organizationId,
        );
        // console.log('222')

        notifiedUserIds.add(peerUserId);
      }

      // console.log(project.user &&
      //   projectOwnerId !== userFound.id &&
      //   !notifiedUserIds.has(projectOwnerId), 'wwewewe')
      // Now notify project owner (if not the commenter + not already notified)
      if (
        project.user &&
        projectOwnerId !== userFound.id &&
        !notifiedUserIds.has(projectOwnerId)
      ) {
        const owner =
          await this.usersService.getUserAccountById(projectOwnerId);

        const ownerNotification = {
          title: 'New Comment',
          message: `${
            userFound.fullName
          } commented on project ${project.title.toUpperCase()}`,
          sender: userFound,
          recipient: owner,
          type: NOTIFICATION_TYPES.PROJECT_COMMENT,
        };

        await this.notificationService.createNotification(
          userFound,
          ownerNotification,
          organizationId,
        );
      }
    } catch (err) {}
  }

  private async runCommentSideEffects({
    taggedUserIds,
    userFound,
    project,
    organizationId,
    message,
    newSavedMessage,
  }: {
    taggedUserIds: any[];
    userFound: User;
    project: Project;
    organizationId: string;
    message: any;
    newSavedMessage: any;
  }) {
    try {
      await Promise.allSettled([
        this.notifyTaggedUsers(
          taggedUserIds,
          userFound,
          project,
          organizationId,
          message,
        ),
        this.projectActivitiesService.createActivity({
          organization_id: organizationId,
          projectId: project.id,
          userId: userFound.id,
          activityType: ActivityType.PROJECT_COMMENT,
          description: `${userFound.fullName} sent a comment`,
          entityType: 'comment',
          entityId: Number(userFound.id),
          metadata: {
            projectCommentAuthor: newSavedMessage.author.id ?? '',
            content_id: newSavedMessage.id ?? '',
            content: newSavedMessage.content ?? '',
          },
        }),
        this.sendNewCommentPeerNotification(userFound, project, organizationId),
      ]);
    } catch (err) {
      console.error('Comment side effects failed', err);
    }
  }

  private async notifyTaggedUsers(
    taggedUserIds: any[],
    userFound: User,
    project: Project,
    organizationId: string,
    message: any,
  ) {
    await Promise.all(
      taggedUserIds.map(async (userId) => {
        if (userId === userFound.id) return;

        const recipient = await this.usersService.getUserAccountById(userId);

        const notification = {
          title: 'You were mentioned',
          message: `You were mentioned the project ${(project?.title).toUpperCase()}'s comment`,
          sender: userFound,
          recipient,
          type: NOTIFICATION_TYPES.PROJECT_COMMENT,
        };

        const savedNotification =
          await this.notificationService.createNotification(
            userFound,
            notification,
            organizationId,
          );

        this.projectGateway.server
          .to(`user_${userId}`)
          .emit('mention_notification', {
            notification: savedNotification,
            comment: message,
          });
      }),
    );
  }

  async getProjectComments(
    user: any,
    projectId: number,
    organizationId?: string,
  ) {
    try {
      const project = await this.projectRepository.findOneBy(
        organizationId
          ? { id: projectId, organization_id: organizationId }
          : { id: projectId },
      );
      if (!project?.organization_id) {
        throw new HttpException('Project not found', HttpStatus.BAD_REQUEST);
      }
      await this.authorizationService.assertProjectPermission(
        user,
        project.organization_id,
        projectId,
        ProjectPermission.VIEW,
      );
      const userFound = await this.usersService.getUserAccountById(user.userId);
      if (!userFound) {
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      }

      // console.log(userFound);

      const comments = await this.projectCommentRepository.find({
        where: { projectId },
        relations: ['author'],
        order: { created_at: 'ASC' },
      });

      // console.log(comments, 'commentsss');

      return {
        success: true,
        comments: await Promise.all(
          comments.map((comment) =>
            this.mapProjectCommentForClient(comment, userFound.id),
          ),
        ),
      };
    } catch (err) {
      throw new HttpException(err?.message, HttpStatus.BAD_REQUEST);
    }
  }

  async getProjectCallContext(user: any, projectId: number) {
    const userFound = await this.usersService.getUserAccountById(user.userId);
    if (!userFound) {
      throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
    }

    const project = await this.projectRepository.findOne({
      where: { id: projectId },
      relations: ['user', 'projectPeers', 'projectPeers.user'],
    });

    if (!project) {
      throw new HttpException('Project not found', HttpStatus.BAD_REQUEST);
    }

    const participants = [
      project.user
        ? {
            userId: Number(project.user.id),
            name:
              toPlainText(
                `${project.user.first_name || ''} ${
                  project.user.last_name || ''
                }`,
              ) ||
              toPlainText(project.user.email) ||
              'Project owner',
            avatar: project.user.avatar ?? null,
          }
        : null,
      ...(project.projectPeers || [])
        .filter(
          (peer) =>
            peer?.user &&
            peer.status === ProjectPeerStatus.CONNECTED &&
            peer.is_confirmed !== false,
        )
        .map((peer) => ({
          userId: Number(peer.user.id),
          name:
            toPlainText(
              `${peer.user.first_name || ''} ${peer.user.last_name || ''}`,
            ) ||
            toPlainText(peer.user.email) ||
            'Project collaborator',
          avatar: peer.user.avatar ?? null,
        })),
    ]
      .filter(Boolean)
      .filter(
        (participant, index, list) =>
          list.findIndex(
            (candidate) => candidate.userId === participant.userId,
          ) === index,
      );

    const caller = participants.find(
      (participant) => participant.userId === Number(userFound.id),
    );

    if (!caller) {
      throw new HttpException(
        'Only project collaborators can start or join project calls.',
        HttpStatus.FORBIDDEN,
      );
    }

    const recipients = participants.filter(
      (participant) => participant.userId !== caller.userId,
    );

    if (recipients.length === 0) {
      throw new HttpException(
        'Project call requires at least one other collaborator.',
        HttpStatus.BAD_REQUEST,
      );
    }

    return {
      projectId: Number(project.id),
      projectName: project.title || 'Project room',
      organizationId: project.organization_id,
      caller,
      recipients,
      participants,
    };
  }

  async isProjectCollaborator(userId: number | string, projectId: number) {
    const normalizedUserId = Number(userId);
    if (!normalizedUserId) {
      return false;
    }

    const project = await this.projectRepository.findOne({
      where: { id: projectId },
      relations: ['user', 'projectPeers', 'projectPeers.user'],
    });

    if (!project) {
      return false;
    }

    if (Number(project.user?.id) === normalizedUserId) {
      return true;
    }

    return (project.projectPeers || []).some(
      (peer) =>
        Number(peer.user?.id) === normalizedUserId &&
        peer.status === ProjectPeerStatus.CONNECTED &&
        peer.is_confirmed !== false,
    );
  }

  async createSystemProjectComment({
    projectId,
    actorUserId,
    content,
    organizationId,
  }: {
    projectId: number;
    actorUserId: number;
    content: string;
    organizationId: string | null;
  }) {
    const actor = await this.usersService.getUserAccountById(actorUserId);
    if (!actor) {
      throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
    }

    const project = await this.projectRepository.findOne({
      where: { id: projectId },
      relations: ['user'],
    });
    if (!project) {
      throw new HttpException('Project not found', HttpStatus.BAD_REQUEST);
    }

    const organization = organizationId
      ? await this.orgRepository.findOne({ where: { id: organizationId } })
      : null;

    const message = this.projectCommentRepository.create({
      projectId,
      project,
      author: actor,
      authorId: actor.id,
      content,
      fileUrl: null,
      mentions: [],
      organization_id: organizationId,
      organization,
      is_me: false,
    });

    const savedMessage = await this.projectCommentRepository.save(message);
    const savedComment = await this.projectCommentRepository.findOne({
      where: { id: savedMessage.id },
      relations: ['author'],
    });

    if (!savedComment) {
      throw new HttpException(
        'Saved project comment could not be reloaded',
        HttpStatus.BAD_REQUEST,
      );
    }

    const clientComment = await this.mapProjectCommentForClient(
      savedComment,
      actor.id,
    );

    this.projectGateway.server.to(`project_${projectId}`).emit('new_comment', {
      projectId,
      comment: clientComment,
    });

    return clientComment;
  }

  async addReaction(user: any, messageId: string, emoji: string) {
    try {
      const userFound = await this.usersService.getUserAccountById(user.userId);
      if (!userFound) {
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      }
      const userId = userFound?.id;
      const message = await this.projectCommentRepository.findOne({
        where: { id: messageId },
      });
      if (!message) return;

      const reactions = message.reactions || [];
      reactions.push({ userId, emoji });
      message.reactions = reactions;
      await this.projectCommentRepository.save(message);
    } catch (err) {}
  }

  async markMessagesSeen(user: any, messageIds: string[]) {
    try {
      const userFound = await this.usersService.getUserAccountById(user.userId);
      if (!userFound) {
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      }

      // Find all the messages
      const messages = await this.projectCommentRepository.findBy({
        id: In(messageIds),
      });

      // Update each message's seen status
      // This implementation depends on your database structure
      // Assuming each message has a seenBy array of user IDs
      for (const message of messages) {
        // Initialize seenBy if it doesn't exist
        if (!message.seenBy) {
          message.seenBy = [];
        }

        // Add user to seenBy if not already there
        if (!message.seenBy.includes(String(userFound.id))) {
          message.seenBy.push(String(userFound.id));
        }
      }

      // Save all updated messages
      await this.projectCommentRepository.save(messages);

      return true;
    } catch (err) {
      return false;
    }
  }

  public async getProjectsForUser({ userId }): Promise<string[]> {
    try {
      const queryBuilder = this.projectRepository
        .createQueryBuilder('project')
        .select('project.id', 'id')
        .leftJoin('project.user', 'owner')
        .where(
          new Brackets((qb) => {
            qb.where('owner.id = :userId', { userId }).orWhere((subQb) => {
              const subQuery = subQb
                .subQuery()
                .select('pp.project_id')
                .from('project_peers', 'pp')
                .where('pp.user_id = :userId', { userId })
                .getQuery();
              return 'project.id IN ' + subQuery;
            });
          }),
        );

      const projects = await queryBuilder.getRawMany();

      return projects.map((p) => p.id);
    } catch (error) {
      return [];
    }
  }

  async findProjectPeersInvite(
    user: any,
    organizationId: string,
    page = 1,
    limit = 10,
    search?: string,
    status?: string,
    type: string = 'to_me',
    orderBy: any = 'DESC',
  ): Promise<any> {
    try {
      const foundUser = await this.usersService.getUserAccountById(user.userId);
      if (!foundUser) {
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      }

      // Use TenantQueryHelper for organization filtering
      const queryBuilder = TenantQueryHelper.createOrganizationQuery(
        this.projectPeerInviteRepository,
        organizationId,
        'project_peer_invites',
      );

      queryBuilder
        .leftJoin('project_peer_invites.inviter_user_id', 'inviter')
        .leftJoin(
          'project_peer_invites.project',
          'project',
          'project.organization_id = :organizationId',
          { organizationId },
        )
        .addSelect([
          'inviter.id',
          'inviter.first_name',
          'inviter.last_name',
          'inviter.email',
          'project.id',
          'project.title',
          'project.description',
          'project.status',
          'project.due_date',
        ]);

      switch (type) {
        case 'by_me':
          queryBuilder.andWhere('project_peer_invites.inviter_user_id = :id', {
            id: foundUser.id,
          });
          break;
        case 'to_me':
        default:
          queryBuilder.andWhere('project_peer_invites.email = :email', {
            email: foundUser.email,
          });
          break;
      }

      // Ordering
      queryBuilder.orderBy('project_peer_invites.created_at', orderBy);
      queryBuilder.addOrderBy('project_peer_invites.id', orderBy);

      // Search filter
      if (search) {
        const lowered = `%${search.toLowerCase()}%`;
        queryBuilder.andWhere(
          `(LOWER(project.title) LIKE :search OR LOWER(project.description) LIKE :search OR LOWER(inviter.first_name) LIKE :search OR LOWER(inviter.last_name) LIKE :search OR LOWER(inviter.email) LIKE :search)`,
          { search: lowered },
        );
      }

      // Status filter
      if (status && status !== 'all') {
        const loweredStatus = status.toLowerCase();
        queryBuilder.andWhere(`LOWER(project_peer_invites.status) = :status`, {
          status: loweredStatus,
        });
      }

      // Pagination
      queryBuilder.skip((page - 1) * limit).take(limit);

      const [result, total] = await queryBuilder.getManyAndCount();
      const lastPage = Math.ceil(total / limit);

      const pendingInvites = await this.countProjectPendingPeerInvites(
        foundUser,
        organizationId,
      );

      return {
        data: result,
        meta: {
          current_page: Number(page),
          from: total > 0 ? (page - 1) * limit + 1 : 0,
          last_page: lastPage,
          per_page: Number(limit),
          to: (page - 1) * limit + result.length,
          total: total,
        },
        pending_invites: pendingInvites,
        success: true,
      };
    } catch (error) {
      AppLogger.error(
        'ProjectsService',
        'Error fetching project peers invites',
      );
      throw new HttpException(
        'An Error Occurred While Fetching Project Peer Invites',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async countPendingPeerInvites(
    user: any,
    organizationId: string,
  ): Promise<any> {
    const foundUser = await this.usersService.getUserAccountById(user.userId);
    if (!foundUser) {
      throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
    }

    const receivedPending = await this.countProjectPendingPeerInvites(
      foundUser,
      organizationId,
    );
    const sentPending = await this.countSentProjectPendingPeerInvites(
      foundUser,
      organizationId,
    );

    return {
      data: { receivedPending, sentPending },
      success: true,
    };
  }

  async countProjectPendingPeerInvites(
    user: User,
    organizationId: string,
  ): Promise<number> {
    return await this.projectPeerInviteRepository.count({
      where: {
        email: user?.email,
        status: 'pending',
        organization_id: organizationId,
      },
    });
  }

  async countSentProjectPendingPeerInvites(
    user: User,
    organizationId: string,
  ): Promise<number> {
    return await this.projectPeerInviteRepository.count({
      where: {
        inviter_user_id: { id: user.id },
        status: 'pending',
        organization_id: organizationId,
      },
    });
  }

  async acceptPeerInvite(user: any, id: number, organizationId: string) {
    try {
      const foundUser = await this.usersService.getUserAccountById(user.userId);
      if (!foundUser) {
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      }

      const invite = await this.projectPeerInviteRepository.findOne({
        where: {
          id: id,
          organization_id: organizationId, // Verify organization
        },
        relations: ['project', 'project.organization'],
      });

      if (!invite) {
        throw new HttpException(
          'Invite not found in this organization',
          HttpStatus.NOT_FOUND,
        );
      }

      const response = await this.getPeerInviteCodeStatus(
        invite?.invite_code,
        true,
        organizationId,
      );

      if (response.success) {
        invite.status = 'accepted';
        invite.accepted_at = new Date();
        invite.accepted_by = foundUser;
        await this.projectPeerInviteRepository.save(invite);

        const createSuccess = await this.createProjectPeer(
          invite?.invite_code,
          foundUser,
          invite?.project,
          organizationId,
        );

        if (createSuccess?.success) {
          await this.projectActivitiesService.createActivity({
            organization_id: organizationId,
            projectId: invite?.project.id,
            userId: foundUser.id,
            activityType: ActivityType.PEER_ADDED,
            description: `${foundUser.fullName} peer added to project: ${
              invite?.project.title ?? ''
            }`,
            entityType: 'project_invite',
            entityId: invite?.project.id,
            metadata: { projectTitle: invite?.project.title ?? '' },
          });

          return {
            success: true,
            invite_status: invite.status,
            message: 'Invite has been Accepted',
            organization_slug: invite.project.organization?.slug ?? null,
            project_id: invite.project.id,
          };
        }
      }

      return {
        success: false,
        message: response?.message,
      };
    } catch (err) {
      AppLogger.error('ProjectsService', 'Error accepting peer invite');
      throw new HttpException(
        err?.message || 'Error accepting peer invite',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async rejectPeerInvite(user: any, id: number, organizationId: string) {
    try {
      const foundUser = await this.usersService.getUserAccountById(user.userId);
      if (!foundUser) {
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      }

      const invite = await this.projectPeerInviteRepository.findOne({
        where: {
          id: id,
          organization_id: organizationId, // Verify organization
        },
        relations: ['project'],
      });

      if (!invite) {
        throw new HttpException(
          'Invite not found in this organization',
          HttpStatus.NOT_FOUND,
        );
      }

      const response = await this.getPeerInviteCodeStatus(
        invite?.invite_code,
        true,
        organizationId,
      );

      if (response?.success) {
        invite.status = 'declined';
        await this.projectPeerInviteRepository.save(invite);

        const createSuccess = await this.rejectUserPeer(
          invite?.invite_code,
          foundUser,
          invite?.project,
          organizationId,
        );

        if (createSuccess?.success) {
          return {
            success: true,
            invite_status: invite.status,
            message: 'Invite has been Rejected',
          };
        }
      }

      return {
        success: false,
        message: response?.message,
      };
    } catch (err) {
      AppLogger.error('ProjectsService', 'Error rejecting peer invite');
      throw new HttpException(
        err?.message || 'Error rejecting peer invite',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async getPeerInviteCodeStatus(
    inviteCode: string,
    markExpire = true,
    organizationId?: string,
  ): Promise<{
    success: boolean;
    status: string;
    isActive: boolean;
    message: string;
  }> {
    const whereCondition: any = { invite_code: inviteCode };

    // Add organization filter if provided
    if (organizationId) {
      whereCondition.organization_id = organizationId;
    }

    const invite = await this.projectPeerInviteRepository.findOne({
      where: whereCondition,
    });

    if (!invite) {
      return {
        success: false,
        status: 'invalid',
        isActive: false,
        message: 'Invite not found.',
      };
    }

    if (markExpire) {
      const now = addHours(new Date(), 1);
      const isExpired = invite.due_date ? invite.due_date <= now : true;

      if (isExpired && invite.status === 'pending') {
        invite.status = 'expired';
        await this.projectPeerInviteRepository.save(invite);
      }
    }

    if (invite.status === 'expired') {
      return {
        success: false,
        status: 'expired',
        isActive: false,
        message: 'Invite has expired.',
      };
    }

    if (invite.status !== 'pending') {
      return {
        success: false,
        status: invite.status,
        isActive: false,
        message: 'Invite is no longer valid.',
      };
    }

    return {
      success: true,
      status: 'pending',
      isActive: true,
      message: 'Invite is valid and pending.',
    };
  }

  async getPublicProjectInviteCodeStatus(
    inviteCode: string,
    projectId: number,
    markExpire = true,
  ): Promise<{
    success: boolean;
    status: string;
    isActive: boolean;
    message: string;
    email?: string;
    inviteSource?: 'email' | 'link';
    projectId?: number;
  }> {
    const invite = await this.projectPeerInviteRepository.findOne({
      where: {
        invite_code: inviteCode,
        project: { id: projectId },
      },
      relations: ['project'],
    });

    if (!invite) {
      return {
        success: false,
        status: 'invalid',
        isActive: false,
        message: 'Invite not found.',
      };
    }

    const response = await this.getPeerInviteCodeStatus(inviteCode, markExpire);

    return {
      ...response,
      email: invite.email || '',
      inviteSource: invite.invite_source,
      projectId: invite.project?.id,
    };
  }

  async submitProjectInviteCodeStatus(inviteData) {
    const { inviteCode, type, projectId } = inviteData;
    let message = '';
    const invite = await this.projectPeerInviteRepository.findOne({
      where: {
        invite_code: inviteCode,
        project: projectId ? { id: Number(projectId) } : undefined,
      },
      relations: ['project'],
    });

    if (!invite) {
      return {
        success: false,
        message: 'Invite not found.',
      };
    }

    const response = await this.getPublicProjectInviteCodeStatus(
      inviteCode,
      invite.project.id,
      false,
    );

    if (!response.success) {
      return {
        success: false,
        message: response.message,
      };
    }

    if (type === 'accept') {
      const existingUser = invite.email
        ? await this.usersService.getUserAccountByEmail(invite.email)
        : null;

      invite.status = 'accepted';
      invite.accepted_at = new Date();
      if (existingUser) {
        invite.accepted_by = existingUser;
      }
      message = 'Invite has been Accepted';

      await this.projectPeerInviteRepository.save(invite);

      if (existingUser) {
        const createSuccess = await this.createProjectPeer(
          invite.invite_code,
          existingUser,
          invite.project,
          invite.organization_id ?? invite.project.organization_id ?? null,
        );

        if (createSuccess?.success && invite.organization_id) {
          await this.projectActivitiesService.createActivity({
            organization_id: invite.organization_id,
            projectId: invite.project.id,
            userId: existingUser.id,
            activityType: ActivityType.PEER_ADDED,
            description: `${existingUser.fullName} peer added to project: ${
              invite.project.title ?? ''
            }`,
            entityType: 'project_invite',
            entityId: invite.project.id,
            metadata: { projectTitle: invite.project.title ?? '' },
          });
        }
      }
    } else {
      invite.status = 'declined';
      message = 'Invite has been Rejected';
      await this.projectPeerInviteRepository.save(invite);

      return {
        success: true,
        invite_status: invite.status,
        email: invite.email || '',
        inviteSource: invite.invite_source,
        projectId: invite.project.id,
        message,
      };
    }

    return {
      success: true,
      invite_status: invite.status,
      email: invite.email || '',
      inviteSource: invite.invite_source,
      projectId: invite.project.id,
      message,
    };
  }

  async acceptProjectInviteByCode(
    user: any,
    inviteCode: string,
    projectId?: number | string,
  ) {
    try {
      const foundUser = await this.usersService.getUserAccountById(user.userId);
      if (!foundUser) {
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      }

      const invite = await this.projectPeerInviteRepository.findOne({
        where: {
          invite_code: inviteCode,
          project: projectId ? { id: Number(projectId) } : undefined,
        },
        relations: ['project'],
      });

      if (!invite) {
        throw new HttpException('Invite not found', HttpStatus.NOT_FOUND);
      }

      const organizationId =
        invite.organization_id ?? invite.project?.organization_id ?? null;
      const response = await this.getPeerInviteCodeStatus(
        invite.invite_code,
        true,
        organizationId ?? undefined,
      );

      if (response.success) {
        invite.status = 'accepted';
        invite.accepted_at = new Date();
        invite.accepted_by = foundUser;
        await this.projectPeerInviteRepository.save(invite);

        const createSuccess = await this.createProjectPeer(
          invite.invite_code,
          foundUser,
          invite.project,
          organizationId,
        );

        if (createSuccess?.success) {
          if (organizationId) {
            await this.projectActivitiesService.createActivity({
              organization_id: organizationId,
              projectId: invite.project.id,
              userId: foundUser.id,
              activityType: ActivityType.PEER_ADDED,
              description: `${foundUser.fullName} peer added to project: ${
                invite.project.title ?? ''
              }`,
              entityType: 'project_invite',
              entityId: invite.project.id,
              metadata: { projectTitle: invite.project.title ?? '' },
            });
          }

          return {
            success: true,
            invite_status: invite.status,
            message: 'Invite has been Accepted',
          };
        }
      }

      return {
        success: false,
        message: response?.message,
      };
    } catch (err) {
      AppLogger.error(
        'ProjectsService',
        'Error accepting project invite by code',
      );
      throw new HttpException(
        err?.message || 'Error accepting project invite',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async generateProjectInviteLink(
    user: any,
    projectId: number,
    organizationId: string,
    role: ProjectRole = ProjectRole.EDITOR,
  ) {
    const foundUser = await this.usersService.getUserAccountById(user.userId);
    if (!foundUser) {
      throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
    }

    const project = await this.projectRepository.findOne({
      where: { id: projectId, organization_id: organizationId },
      relations: ['user'],
    });

    if (!project) {
      throw new HttpException(
        'Project not found in this organization',
        HttpStatus.NOT_FOUND,
      );
    }

    const isOwner = project.user.id === foundUser.id;
    const invitingMembership = await this.projectPeerRepository.findOne({
      where: {
        project: { id: projectId },
        user: { id: foundUser.id },
        organization_id: organizationId,
      },
    });

    if (
      !isOwner &&
      !(
        invitingMembership &&
        ProjectRolePolicy.canInvite(invitingMembership.role)
      )
    ) {
      throw new HttpException(
        'You do not have permission to invite users to this project',
        HttpStatus.FORBIDDEN,
      );
    }

    const inviteCode = this.usersService.generateInviteCode();
    const inviteExpiry = addDays(new Date(), 7);

    await this.projectPeerInviteRepository.save({
      inviter_user_id: user,
      email: null,
      invite_source: 'link',
      project,
      invite_code: inviteCode,
      status: 'pending',
      due_date: inviteExpiry,
      organization_id: organizationId,
      role: role === ProjectRole.OWNER ? ProjectRole.EDITOR : role,
    });

    return {
      success: true,
      inviteCode,
      inviteLink: InviteLinks.projectInvite(inviteCode, project.id),
      expiresAt: inviteExpiry,
    };
  }

  async getPeerInviteCodeStatus2(
    inviteCode: string,
    markExpire = true,
  ): Promise<{
    success: boolean;
    status: string;
    isActive: boolean;
    message: string;
  }> {
    const invite = await this.projectPeerInviteRepository.findOne({
      where: { invite_code: inviteCode },
    });

    if (!invite) {
      return {
        success: false,
        status: 'invalid',
        isActive: false,
        message: 'Invite not found.',
      };
    }

    if (markExpire) {
      // Adjust now by +1 hour to account for timezone difference
      const now = addHours(new Date(), 1);
      const isExpired = invite.due_date ? invite.due_date <= now : true;

      // Auto-mark as expired if due date passed and status is still pending
      if (isExpired && invite.status === 'pending') {
        invite.status = 'expired';
        await this.projectPeerInviteRepository.save(invite);
      }
    }

    if (invite.status === 'expired') {
      return {
        success: false,
        status: 'expired',
        isActive: false,
        message: 'Invite has expired.',
      };
    }

    if (invite.status !== 'pending') {
      return {
        success: false,
        status: invite.status,
        isActive: false,
        message: 'Invite is no longer valid.',
      };
    }

    // If still pending and valid
    return {
      success: true,
      status: 'pending',
      isActive: true,
      message: 'Invite is valid and pending.',
    };
  }

  async createProjectPeer(
    inviteCode: string,
    newUser: User,
    project: Project,
    organizationId: string | null,
  ) {
    try {
      const invite = await this.projectPeerInviteRepository.findOne({
        where: {
          invite_code: inviteCode,
          organization_id: organizationId,
        },
        relations: ['inviter_user_id'],
      });

      if (!invite) {
        return null;
      }

      const invitedBy = await this.getUserAccountById(
        invite.inviter_user_id.id,
      );

      if (invite.status !== 'accepted') {
        return null;
      }

      // Check for existing connection in the same organization
      const existingConnection = await this.projectPeerRepository
        .createQueryBuilder('project_peer')
        .leftJoin('project_peer.project', 'project')
        .where('project.id = :projectId', { projectId: project.id })
        .andWhere('project.organization_id = :organizationId', {
          organizationId,
        })
        .andWhere(
          '((project_peer.user_id = :user1 AND project_peer.added_by = :user2) OR (project_peer.user_id = :user2 AND project_peer.added_by = :user1))',
          {
            user1: invitedBy.id,
            user2: newUser.id,
          },
        )
        .getOne();

      if (existingConnection) {
        return null;
      }

      // Create the project peer with organization_id
      const peerToUser = this.projectPeerRepository.create({
        status: ProjectPeerStatus.CONNECTED,
        is_confirmed: true,
        project: project,
        addedBy: { id: invitedBy.id },
        user: { id: newUser.id },
        organization_id: organizationId,
        role: invite.role ?? ProjectRole.EDITOR,
      });

      await this.projectPeerRepository.save(peerToUser);

      // Send notifications
      const payload = {
        recipient: newUser,
        sender: invitedBy,
        title: 'Project Peer Invite Acceptance',
        message: `You accepted the invitation to be a Peer on the project: ${project?.title}`,
        type: 'project_peer_request',
      };
      await this.notificationService.createNotification(
        newUser,
        payload,
        organizationId ?? undefined,
      );

      const payload2 = {
        recipient: invitedBy,
        sender: newUser,
        title: 'Project Peer Invite Acceptance',
        message: `${newUser?.fullName} has accepted your invitation to be a Project Peer on ${project?.title}`,
        type: 'project_peer_request',
      };
      await this.notificationService.createNotification(
        invitedBy,
        payload2,
        organizationId ?? undefined,
      );

      return {
        success: true,
      };
    } catch (err) {
      console.log(err);
      AppLogger.error('ProjectsService', 'Error creating project peer');
      return {
        success: false,
      };
    }
  }

  async createProjectPeerFromInviteCode(inviteCode: string, newUser: User) {
    const invite = await this.projectPeerInviteRepository.findOne({
      where: { invite_code: inviteCode },
      relations: ['project'],
    });

    if (!invite || !invite.project) {
      return {
        success: false,
        message: 'Invalid project invite code',
      };
    }

    return this.createProjectPeer(
      inviteCode,
      newUser,
      invite.project,
      invite.organization_id ?? invite.project.organization_id ?? null,
    );
  }

  async createProjectPeer2(
    inviteCode: string,
    newUser: User,
    project: Project,
    organizationId: string,
  ) {
    try {
      const invite = await this.projectPeerInviteRepository.findOne({
        where: { invite_code: inviteCode },
        relations: ['inviter_user_id'],
      });

      if (!invite) {
        // Invalid invite code — silently skip peer creation (optional: log if needed)
        return null;
      }

      const invitedBy = await this.getUserAccountById(
        invite.inviter_user_id.id,
      );

      if (invite.status !== 'accepted') {
        // Invite not accepted — skip peer creation
        return null;
      }

      // const existingConnection = await this.projectPeerRepository
      //   .createQueryBuilder('project_peer')
      //   .leftJoin('project_peer.project', 'project') // join the project relation
      //   .where(
      //     'project.id = :projectId AND ((project_peer.user_id = :user1 AND project_peer.added_by = :user2) OR (project_peer.user_id = :user2 AND project_peer.added_by = :user1))',
      //     {
      //       projectId: project.id,
      //       user1: invitedBy.id,
      //       user2: newUser.id,
      //     },
      //   )
      //   .getOne();

      const existingConnection = await this.projectPeerRepository
        .createQueryBuilder('project_peer')
        .leftJoin('project_peer.project', 'project') // join the project relation
        .where(
          'project.id = :projectId AND ((project_peer.user_id = :user1 AND project_peer.added_by = :user2) OR (project_peer.user_id = :user2 AND project_peer.added_by = :user1))',
          {
            projectId: project.id,
            user1: invitedBy.id,
            user2: newUser.id,
          },
        )
        .getOne();

      if (existingConnection) {
        return null;
      }

      // console.log(existingConnection, 'existingConnection');
      if (existingConnection) {
        // Already connected — skip peer creation silently
        return null;
      }

      const peerToUser = this.projectPeerRepository.create({
        status: ProjectPeerStatus.CONNECTED,
        is_confirmed: true,
        project: project,
        addedBy: { id: invitedBy.id },
        user: { id: newUser.id },
        role: invite.role ?? ProjectRole.EDITOR,
      });

      await this.projectPeerRepository.save(peerToUser);

      const payload = {
        recipient: newUser,
        sender: invitedBy,
        title: 'Project Peer Invite Acceptance',
        message: `You accepted the invitation to be a Peer on the project: ${project?.title}`,
        type: 'project_peer_request',
      };
      // build payload
      await this.notificationService.createNotification(
        newUser,
        payload,
        organizationId,
      );

      const payload2 = {
        recipient: invitedBy,
        sender: newUser,
        title: 'Project Peer Invite Acceptance',
        message: `${newUser?.fullName} has accepted your invitation to be a Project Peer on ${project?.title}`,
        type: 'project_peer_request',
      };
      // build payload
      await this.notificationService.createNotification(
        invitedBy,
        payload2,
        organizationId,
      );

      return {
        success: true,
      };
    } catch (err) {
      return {
        success: false,
      };
    }
  }

  async rejectUserPeer(
    inviteCode: string,
    newUser: User,
    project: Project,
    organizationId: string,
  ) {
    try {
      const invite = await this.projectPeerInviteRepository.findOne({
        where: {
          invite_code: inviteCode,
          organization_id: organizationId,
        },
        relations: ['inviter_user_id'],
      });

      if (!invite) {
        return null;
      }

      const invitedBy = await this.getUserAccountById(
        invite.inviter_user_id.id,
      );

      if (invite.status !== 'declined') {
        return null;
      }

      await this.notifyReceiver(invitedBy, newUser, project, organizationId);
      await this.notifyInviter(invitedBy, newUser, project, organizationId);

      return { success: true };
    } catch (err) {
      AppLogger.error('ProjectsService', 'Error rejecting peer invite');
      return { success: false, message: 'Failed to reject peer invite.' };
    }
  }

  async rejectUserPeer2(
    inviteCode: string,
    newUser: User,
    project,
    organizationId,
  ) {
    try {
      const invite = await this.projectPeerInviteRepository.findOne({
        where: { invite_code: inviteCode },
        relations: ['inviter_user_id'], // Use the actual relation property name
      });

      if (!invite) {
        return null;
      }

      const invitedBy = await this.getUserAccountById(
        invite.inviter_user_id.id,
      );

      if (invite.status !== 'declined') {
        return null;
      }

      const existingConnection = await this.projectPeerRepository
        .createQueryBuilder('project_peer')
        .leftJoin('project_peer.project', 'project') // join the project relation
        .where(
          'project.id = :projectId AND ((project_peer.user_id = :user1 AND project_peer.added_by = :user2) OR (project_peer.user_id = :user2 AND project_peer.added_by = :user1))',
          {
            projectId: project.id,
            user1: invitedBy.id,
            user2: newUser.id,
          },
        )
        .getOne();

      await this.notifyReceiver(invitedBy, newUser, project, organizationId);

      await this.notifyInviter(invitedBy, newUser, project, organizationId);

      return { success: true };
    } catch (err) {
      AppLogger.error('ProjectsService', 'Error rejecting peer invite');
      return { success: false, message: 'Failed to reject peer invite.' };
    }
  }

  async notifyInviter(invitedBy, newUser, project, organizationId) {
    const payloadForInviter = {
      recipient: invitedBy,
      sender: newUser,
      title: 'Project Peer Invite Rejection',
      message: `${newUser?.email} has rejected your invitation to be a Project Peer to ${project?.title}`,
      type: 'project_peer_request',
    };

    await this.notificationService.createNotification(
      invitedBy,
      payloadForInviter,
      organizationId,
    );
  }

  async notifyReceiver(invitedBy, newUser, project, organizationId) {
    const payloadForRejecter = {
      recipient: newUser,
      sender: invitedBy,
      title: 'Project Peer Invite Rejection',
      message: `You rejected an invite to be a Peer in ${project?.title}`,
      type: 'project_peer_request',
    };

    await this.notificationService.createNotification(
      newUser,
      payloadForRejecter,
      organizationId,
    );
  }

  async checkSessionTimezone(user: any) {
    const result = await this.entityManager.query('SELECT @@session.time_zone');
  }

  // todo: outdated, remove
  async findUserProjects2(
    user: any,
    page: number = 1,
    limit: number = 10,
    search?: string,
    status?: string,
    due_date?: string,
    group: string = 'all',
  ): Promise<any> {
    try {
      // 1. Await the user search result
      const userFound = await this.usersService.getUserAccountById(user.userId);
      if (!userFound) {
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      }

      // 2. Use the query builder
      const queryBuilder = this.projectRepository.createQueryBuilder('project');

      // 3. Apply where condition and relations using the query builder
      const projects = await queryBuilder
        .where('project.user.id = :id', { id: userFound.id })
        .leftJoinAndSelect('project.user', 'owner') // Include user relationship
        .leftJoinAndSelect('project.tasks', 'tasks') // Include tasks relationship
        .leftJoinAndSelect('project.tags', 'tags') // Include tags relationship
        .leftJoinAndSelect('project.categories', 'categories') // Include categories relationship
        // .leftJoin('projectPeers.user', 'peerUser'); // The peer's user
        .leftJoinAndSelect('project.projectPeers', 'projectPeers')
        .leftJoin('projectPeers.user', 'peerUser', 'peerUser.id = :userId', {
          userId: userFound.id,
        });

      switch (group) {
        case 'my':
          projects.where('owner.id = :userId', { userId: userFound.id });
          break;

        case 'peer':
          projects.where('peerUser.id = :userId', {
            userId: userFound.id,
          });
          break;
        case 'all':
        default:
          projects.where(
            new Brackets((qb) => {
              qb.where('owner.id = :userId', { userId: userFound.id }).orWhere(
                'projectPeers.user.id = :userId',
                { userId: userFound.id },
              );
            }),
          );
          break;
      }

      if (search) {
        const lowered = `%${search.toLowerCase()}%`;
        projects.andWhere(
          `(LOWER(project.title) LIKE :search OR LOWER(project.description) LIKE :search)`,
          { search: lowered },
        );
      }

      // Handle status
      if (status && status !== 'all') {
        const loweredStatus = status.toLowerCase();
        projects.andWhere(
          `LOWER(project.status) = :status`, // assuming you have a `status` column
          { status: loweredStatus },
        );
      }

      // Handle due_date
      if (due_date) {
        // const formattedDueDate = moment(due_date).utc().format('YYYY-MM-DD'); // Make sure it's UTC date
        projects.andWhere(`DATE(project.due_date) = DATE(:due_date)`, {
          due_date: due_date,
        });
      }

      projects.skip((page - 1) * limit); // Apply pagination based on page and limit
      projects.take(limit); // Set the limit for results per page
      projects.orderBy('project.created_at', 'DESC');

      const [result, total] = await projects.getManyAndCount();

      const lastPage = Math.ceil(total / limit);

      return {
        data: result,
        meta: {
          current_page: Number(page),
          from: (page - 1) * limit + 1,
          last_page: lastPage,
          per_page: Number(limit),
          to: (page - 1) * limit + result.length,
          total: total,
        },
        success: 'success',
      };
    } catch (error) {
      AppLogger.error('ProjectsService', 'Error fetching user projects');
      throw new HttpException(
        'Error fetching user projects',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async getUserProjects(id: number, organizationId: string) {
    const user = await this.userRepository.findOneBy({ id });
    if (!user)
      throw new HttpException('User not found', HttpStatus.BAD_REQUEST);

    delete user.password;

    const projects = await this.projectRepository.find({
      where: {
        user: user,
        organization_id: organizationId,
      },
      relations: ['user', 'tasks'],
    });

    let data = {
      success: 'success',
      data: projects,
    };
    return data;
  }

  async listProjectMembers(
    user: any,
    projectId: number,
    organizationId: string,
  ) {
    const actor = await this.usersService.getUserAccountById(user.userId);
    const project = await this.projectRepository.findOne({
      where: { id: projectId, organization_id: organizationId },
      relations: ['user'],
    });
    if (!actor || !project)
      throw new HttpException('Project not found', HttpStatus.NOT_FOUND);
    const actorPeer = await this.projectPeerRepository.findOne({
      where: {
        project: { id: projectId },
        user: { id: actor.id },
        organization_id: organizationId,
        status: ProjectPeerStatus.CONNECTED,
        is_confirmed: true,
      },
    });
    if (
      Number(project.user.id) !== Number(actor.id) &&
      !actorPeer &&
      user.role !== 'super_admin'
    )
      throw new HttpException(
        'You do not have access to this project',
        HttpStatus.FORBIDDEN,
      );
    const peers = await this.projectPeerRepository.find({
      where: {
        project: { id: projectId },
        organization_id: organizationId,
        status: ProjectPeerStatus.CONNECTED,
        is_confirmed: true,
      },
      relations: ['user'],
      order: { created_at: 'ASC' },
    });
    const canManage =
      Number(project.user.id) === Number(actor.id) ||
      Boolean(actorPeer && ProjectRolePolicy.canManageRoles(actorPeer.role)) ||
      user.role === 'super_admin';
    return {
      data: [
        {
          id: Number(project.user.id),
          role: ProjectRole.OWNER,
          is_creator: true,
          user: project.user,
        },
        ...peers.map((peer) => ({
          id: Number(peer.user.id),
          membership_id: peer.id,
          role: peer.role,
          is_creator: false,
          user: peer.user,
        })),
      ],
      can_manage_roles: canManage,
    };
  }

  async updateProjectMemberRole(
    user: any,
    projectId: number,
    targetUserId: number,
    role: ProjectRole,
    organizationId: string,
  ) {
    const actor = await this.usersService.getUserAccountById(user.userId);
    const project = await this.projectRepository.findOne({
      where: { id: projectId, organization_id: organizationId },
      relations: ['user'],
    });
    if (!actor || !project)
      throw new HttpException('Project not found', HttpStatus.NOT_FOUND);
    const actorPeer = await this.projectPeerRepository.findOne({
      where: {
        project: { id: projectId },
        user: { id: actor.id },
        organization_id: organizationId,
      },
    });
    const canManage =
      Number(project.user.id) === Number(actor.id) ||
      Boolean(actorPeer && ProjectRolePolicy.canManageRoles(actorPeer.role)) ||
      user.role === 'super_admin';
    if (!canManage)
      throw new HttpException(
        'Only project owners can manage member roles',
        HttpStatus.FORBIDDEN,
      );
    if (Number(project.user.id) === Number(targetUserId))
      throw new HttpException(
        'The project creator remains an owner',
        HttpStatus.BAD_REQUEST,
      );
    if (Number(actor.id) === Number(targetUserId) && role !== ProjectRole.OWNER)
      throw new HttpException(
        'Project owners cannot demote themselves',
        HttpStatus.BAD_REQUEST,
      );
    const membership = await this.projectPeerRepository.findOne({
      where: {
        project: { id: projectId },
        user: { id: targetUserId },
        organization_id: organizationId,
        status: ProjectPeerStatus.CONNECTED,
        is_confirmed: true,
      },
      relations: ['user'],
    });
    if (!membership)
      throw new HttpException('Project member not found', HttpStatus.NOT_FOUND);
    const previousRole = membership.role;
    const auditEnabled = Boolean(
      (
        await this.entitlementsService.resolveForActor(user, organizationId)
      ).find((item) => item.key === CapabilityKey.ADVANCED_AUDIT_TRAIL)
        ?.enabled,
    );
    await this.entityManager.transaction(async (manager) => {
      membership.role = role;
      await manager.getRepository(ProjectPeer).save(membership);
      if (auditEnabled)
        await this.auditWriter.append(manager, {
          organizationId,
          projectId,
          action: AuditAction.PROJECT_MEMBER_ROLE_CHANGED,
          actor: {
            type: AuditActorType.HUMAN,
            id: actor.id,
            label: actor.fullName || `User ${actor.id}`,
          },
          subject: {
            type: AuditSubjectType.USER,
            id: targetUserId,
            label: membership.user?.fullName || `User ${targetUserId}`,
          },
          source: AuditSource.API,
          correlationId: this.auditWriter.correlationId(),
          before: { role: previousRole },
          after: { role },
        });
    });
    return {
      success: true,
      message: 'Project member role updated',
      data: { user_id: targetUserId, role },
    };
  }

  async listProjectInviteCandidates(
    user: any,
    projectId: number,
    organizationId: string,
    search = '',
    page = 1,
    limit = 20,
  ) {
    const actor = await this.usersService.getUserAccountById(user.userId);
    const project = await this.projectRepository.findOne({
      where: { id: projectId, organization_id: organizationId },
      relations: ['user'],
    });
    if (!actor || !project)
      throw new HttpException('Project not found', HttpStatus.NOT_FOUND);
    const actorPeer = await this.projectPeerRepository.findOne({
      where: {
        project: { id: projectId },
        user: { id: actor.id },
        organization_id: organizationId,
      },
    });
    const canInvite =
      Number(project.user.id) === Number(actor.id) ||
      Boolean(actorPeer && ProjectRolePolicy.canInvite(actorPeer.role)) ||
      user.role === 'super_admin';
    if (!canInvite)
      throw new HttpException(
        'Editor access is required to invite project members',
        HttpStatus.FORBIDDEN,
      );
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(50, Math.max(1, Number(limit) || 20));
    const query = this.userRepository
      .createQueryBuilder('candidate')
      .innerJoin(
        'candidate.user_organizations',
        'membership',
        'membership.organization_id = :organizationId',
        { organizationId },
      )
      .where('candidate.is_active = :active', { active: true })
      .andWhere('candidate.id != :ownerId', { ownerId: project.user.id })
      .andWhere(
        `NOT EXISTS (SELECT 1 FROM project_peers peer WHERE peer.user_id = candidate.id AND peer.project_id = :projectId AND peer.organization_id = :organizationId)`,
        { projectId, organizationId },
      )
      .andWhere(
        `NOT EXISTS (SELECT 1 FROM project_peer_invites invite WHERE LOWER(invite.email) = LOWER(candidate.email) AND invite.project_id = :projectId AND invite.organization_id = :organizationId AND invite.status = 'pending')`,
        { projectId, organizationId },
      );
    const term = search.trim().toLowerCase();
    if (term)
      query.andWhere(
        '(LOWER(candidate.first_name) LIKE :term OR LOWER(candidate.last_name) LIKE :term OR LOWER(candidate.email) LIKE :term)',
        { term: `%${term}%` },
      );
    query
      .orderBy('candidate.first_name', 'ASC')
      .addOrderBy('candidate.last_name', 'ASC')
      .skip((safePage - 1) * safeLimit)
      .take(safeLimit);
    const [candidates, total] = await query.getManyAndCount();
    return {
      data: candidates.map((candidate) => ({
        id: Number(candidate.id),
        first_name: candidate.first_name,
        last_name: candidate.last_name,
        full_name: candidate.fullName,
        email: candidate.email,
        avatar: candidate.avatar,
      })),
      meta: {
        current_page: safePage,
        per_page: safeLimit,
        last_page: Math.max(1, Math.ceil(total / safeLimit)),
        total,
      },
    };
  }

  async sendProjectInvite(
    user: any,
    projectId: number,
    emails: any[],
    organizationId: string,
    role: ProjectRole = ProjectRole.EDITOR,
  ) {
    try {
      // Verify the inviting user exists and has access to the organization
      const foundUser = await this.usersService.getUserAccountById(user.userId);
      if (!foundUser) {
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      }

      if (!Array.isArray(emails) || emails.length === 0) {
        throw new HttpException(
          'At least one email is required',
          HttpStatus.BAD_REQUEST,
        );
      }
      // const userProfile = await this.profileRepository.findOne({
      //   where: { user: foundUser },
      // });

      // if (!userProfile) {
      //   return {
      //     error: 'error',
      //     message: 'Your user profile not found, please update your profile',
      //   };
      // }

      const userId = foundUser.id;
      if (role === ProjectRole.OWNER) {
        throw new HttpException(
          'Owner access must be granted after a member joins the project',
          HttpStatus.BAD_REQUEST,
        );
      }

      // Verify project exists and belongs to the organization
      const project = await this.projectRepository.findOne({
        where: { id: projectId, organization_id: organizationId },
        relations: ['user'],
      });

      if (!project) {
        throw new HttpException(
          'Project not found in this organization',
          HttpStatus.NOT_FOUND,
        );
      }

      // Verify the user is authorized to send invites for this project
      // (either owner or existing peer with appropriate permissions)
      const isOwner = project.user.id === userId;
      const invitingMembership = await this.projectPeerRepository.findOne({
        where: {
          project: { id: projectId },
          user: { id: userId },
          organization_id: organizationId,
        },
      });

      const canInvite =
        isOwner ||
        Boolean(
          invitingMembership &&
            ProjectRolePolicy.canInvite(invitingMembership.role),
        );
      if (!canInvite) {
        throw new HttpException(
          'You do not have permission to invite users to this project',
          HttpStatus.FORBIDDEN,
        );
      }

      const results = [];
      const errors = [];

      for (const userEmail of emails) {
        try {
          // Skip if trying to invite self
          if (userEmail === user.email) {
            errors.push({
              email: userEmail,
              reason: 'Cannot invite yourself',
            });
            continue;
          }

          const checkUserAccount =
            await this.usersService.getUserAccountByEmail(userEmail);

          // If user exists, verify they're in the organization
          if (checkUserAccount) {
            // Check if user is already a member of the organization
            const isInOrganization = await this.userRepository
              .createQueryBuilder('user')
              .innerJoin('user.user_organizations', 'uo')
              .where('user.id = :userId', { userId: checkUserAccount.id })
              .andWhere('uo.organization_id = :organizationId', {
                organizationId,
              })
              .getExists();

            if (!isInOrganization) {
              errors.push({
                email: userEmail,
                reason: 'User is not a member of this organization',
              });
              continue;
            }

            // Check if user is already a project peer
            const existingProjectPeer =
              await this.projectPeerRepository.findOne({
                where: {
                  project: { id: projectId },
                  user: { id: checkUserAccount.id },
                  organization_id: organizationId,
                },
              });

            if (existingProjectPeer) {
              errors.push({
                email: userEmail,
                reason: 'User is already a member of this project',
              });
              continue;
            }

            // Check if there's already a pending invite
            const existingInvite =
              await this.projectPeerInviteRepository.findOne({
                where: {
                  email: userEmail,
                  project: { id: projectId },
                  organization_id: organizationId,
                  status: 'pending',
                },
              });

            if (existingInvite) {
              errors.push({
                email: userEmail,
                reason: 'An invite is already pending for this user',
              });
              continue;
            }
          }

          // Generate invite code and create invite
          const inviteCode = this.usersService.generateInviteCode();
          const inviteExpiry = addDays(new Date(), 7);

          let peerEmail;
          let eventLink;
          let peerAccount = false;

          if (checkUserAccount) {
            // User exists and is in organization
            peerEmail = `You just received a project invitation from ${user.first_name} ${user.last_name} via the TailPoint platform. Sign in to your account to view the project invitation.`;
            eventLink = InviteLinks.projectLogin();
            peerAccount = true;

            // Create project peer invite for existing user
            await this.projectPeerInviteRepository.save({
              inviter_user_id: foundUser,
              email: userEmail,
              invite_source: 'email',
              project: project,
              invite_code: inviteCode,
              status: 'pending',
              role,
              due_date: inviteExpiry,
              organization_id: organizationId,
            });

            // Create notification
            const notification = {
              title: 'Project Invitation',
              message: `${foundUser.first_name} ${foundUser.last_name} invited you to join the project "${project.title}"`,
              sender: user,
              recipient: checkUserAccount,
              type: NOTIFICATION_TYPES.PROJECT_PEER_REQUEST,
            };

            await this.notificationService.createNotification(
              user,
              notification,
              organizationId,
            );
          } else {
            // User doesn't exist - invite them to both platform and project
            peerEmail = `You just received a project invitation and an invite to join the TailPoint platform from ${foundUser.first_name} ${foundUser.last_name}. Accept the invite to onboard and view the project.`;
            eventLink = InviteLinks.projectInvite(inviteCode, project.id);
            peerAccount = false;

            // Create project peer invite for non-existing user
            await this.projectPeerInviteRepository.save({
              inviter_user_id: foundUser,
              email: userEmail,
              invite_source: 'email',
              project: project,
              invite_code: inviteCode,
              status: 'pending',
              role,
              due_date: inviteExpiry,
              organization_id: organizationId,
            });
          }

          let emailDelivered = true;

          try {
            await this.MailingService.sendPeerProject(
              userEmail,
              foundUser,
              eventLink,
              peerAccount,
              peerEmail,
            );
          } catch (mailError) {
            emailDelivered = false;
            AppLogger.warn(
              'ProjectsService',
              'Project invite created but email delivery failed',
              {
                email: userEmail,
                projectId,
                organizationId,
                error:
                  mailError instanceof Error
                    ? mailError.message
                    : 'Unknown mail error',
              },
            );
          }

          results.push({
            email: userEmail,
            status: 'sent',
            emailDelivered,
          });
        } catch (emailError) {
          AppLogger.error('ProjectsService', 'Error processing invite', {
            email: userEmail,
          });
          errors.push({
            email: userEmail,
            reason: emailError.message || 'Failed to send invite',
          });
        }
      }

      // Return detailed results
      return {
        success: true,
        message: `Processed ${emails.length} invite(s)`,
        results: {
          sent: results.length,
          failed: errors.length,
          details: {
            successful: results,
            failed: errors,
          },
        },
      };
    } catch (err) {
      console.log(err);
      AppLogger.error('ProjectsService', 'Error in sendProjectInvite');
      throw new HttpException(
        err?.message || 'An error occurred while sending project invites',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async sendProjectInvite2(userId: number, projectId: number, emails: any[]) {
    // const {emails } = peeremails

    // const peeremails = json.parse(emails);
    try {
      const user = await this.userRepository.findOne({
        where: { id: userId },
        relations: ['profile'],
      });
      const userProfile = await this.profileRepository.findOne({
        where: { user: user },
      });

      if (!userProfile) {
        return {
          error: 'error',
          message: 'Your user Profile not found, please update your profile',
        };
      }

      const project = await this.projectRepository.findOne({
        where: { id: projectId },
      });

      for (const userEmail of emails) {
        const checkUserAccount =
          await this.usersService.getUserAccountByEmail(userEmail);

        const inviteCode = this.usersService.generateInviteCode();

        let peerEmail;
        let eventLink;
        let peerAccount = false;

        if (checkUserAccount) {
          const loginLink = InviteLinks.projectLogin();
          peerEmail = `You just received a project from a peer.${user.first_name} ${user.last_name} via the TailPoint platform. Sign in to your account to view received project. ${loginLink})`;
          eventLink = loginLink;
          peerAccount = true;
        } else {
          const inviteLink = InviteLinks.projectInvite(inviteCode, project.id);
          peerEmail = `You just received a project and an invite to join the TailPoint platform from user.${user.first_name} ${user.last_name}. Accept invite and onboard to the project tracking platform to view the project. ${inviteLink}`;
          eventLink = inviteLink;
        }

        const sentEmail = await this.MailingService.sendPeerProject(
          userEmail,
          user,
          eventLink,
          peerAccount,
          peerEmail,
        );
      }
      return {
        success: 'success',
        message: 'Project invites sent successfully',
      };
    } catch (err) {
      return {
        error: 'error',
        message: 'An error occurred while sending project invites',
      };
    }
  }

  async projectOverviewData(
    projectId: number,
    user: any,
    organizationId: string,
    summary = false,
  ) {
    try {
      const userFound = await this.usersService.getUserAccountById(user.userId);
      if (!userFound) {
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      }

      // Get project with peers using QueryBuilder with organization filtering
      const project = await this.projectRepository
        .createQueryBuilder('project')
        .leftJoin(
          'project.projectPeers',
          'projectPeers',
          'projectPeers.organization_id = :organizationId',
          { organizationId },
        )
        .leftJoinAndSelect('projectPeers.user', 'user')
        .select([
          'project.id',
          'project.title',
          'project.description',
          'projectPeers.id',
          'user.id',
          'user.first_name',
          'user.last_name',
          'user.avatar',
          'user.email',
        ])
        .where('project.id = :projectId', { projectId })
        .andWhere('project.organization_id = :organizationId', {
          organizationId,
        })
        .getOne();

      if (!project) {
        throw new HttpException(
          'Project not found in this organization',
          HttpStatus.NOT_FOUND,
        );
      }

      // Get statuses using QueryBuilder with organization filtering
      const statuses = await this.statusRepository
        .createQueryBuilder('status')
        .innerJoin(
          'status.project',
          'project',
          'project.organization_id = :organizationId',
          { organizationId },
        )
        .select([
          'status.id',
          'status.title',
          'status.color',
          'status.isTerminal',
        ])
        .where('status.project.id = :projectId', { projectId: project.id })
        .getMany();

      // Get tasks with counts grouped by status (optimized single query)
      const countQuery = this.taskRepository
        .createQueryBuilder('task')
        .innerJoin(
          'task.project',
          'project',
          'project.organization_id = :organizationId',
          { organizationId },
        )
        .select('task.status.id', 'statusId')
        .addSelect('COUNT(task.id)', 'count')
        .where('task.project.id = :projectId', { projectId })
        .andWhere('task.organization_id = :organizationId', { organizationId })
        .groupBy('task.status.id');
      if (summary) {
        countQuery.addSelect('task.priority', 'priority').addGroupBy('task.priority');
      }
      const taskCounts = await countQuery.getRawMany<{
        statusId: number | null;
        priority?: number;
        count: string;
      }>();

      // Get tasks with assignees
      const taskQuery = this.taskRepository
        .createQueryBuilder('task')
        .innerJoin(
          'task.project',
          'project',
          'project.organization_id = :organizationId',
          { organizationId },
        )
        .leftJoinAndSelect('task.status', 'status')
        .leftJoinAndSelect('task.assignees', 'assignees')
        .select([
          'task.id',
          'task.title',
          ...(summary ? ['task.created_at'] : ['task.description']),
          'task.due_date',
          'task.priority',
          'status.id',
          'status.title',
          'status.color',
          'status.isTerminal',
          'assignees.id',
          'assignees.first_name',
          'assignees.last_name',
          'assignees.avatar',
          'assignees.email',
        ])
        .where('task.project.id = :projectId', { projectId: project.id })
        .andWhere('task.organization_id = :organizationId', { organizationId });
      if (summary) {
        taskQuery
          .orderBy('task.created_at', 'DESC')
          .addOrderBy('task.id', 'DESC')
          .take(6);
      }
      const tasks = await taskQuery.getMany();

      const prioritySeries = [0, 0, 0, 0];
      const priorityRows = summary
        ? taskCounts
        : tasks.map(({ priority }) => ({ priority, count: 1 }));
      for (const { priority, count } of priorityRows) {
        if (priority != null && priority >= 0 && priority < 4) {
          prioritySeries[priority] += Number(count);
        }
      }

      const priorityChartData = {
        labels: ['Low', 'Medium', 'High', 'Urgent'],
        series: prioritySeries,
      };

      const statusCounts: Record<number, number> = {};
      statuses.forEach((status) => {
        statusCounts[status.id] = 0;
      });

      taskCounts.forEach((row) => {
        if (row.statusId && statusCounts.hasOwnProperty(row.statusId)) {
          statusCounts[row.statusId] += Number(row.count);
        }
      });

      const statusArray = statuses.map(
        (status) => statusCounts[status.id] || 0,
      );

      return {
        project: {
          id: project.id,
          title: project.title,
          description: project.description,
          status: project.status,
          due_date: project.due_date,
        },
        projectPeers:
          project.projectPeers?.map((peer) => ({
            id: peer.user.id,
            first_name: peer.user.first_name,
            last_name: peer.user.last_name,
            avatar: peer.user.avatar,
            email: peer.user.email,
          })) || [],
        tasks: tasks,
        totalTasks: summary
          ? taskCounts.reduce((total, row) => total + Number(row.count), 0)
          : tasks.length,
        statusBreakdown: statusArray,
        statuses: statuses.map((s) => ({
          id: s.id,
          title: s.title,
          color: s.color,
          isTerminal: s.isTerminal,
        })),
        priorityChartData,
      };
    } catch (err) {
      AppLogger.error('ProjectsService', 'Error in ProjectOverviewData');
      throw new HttpException(
        err?.message || 'Failed to get project overview',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async projectOverviewData2(projectId: number, user: any) {
    try {
      const userFound = await this.usersService.getUserAccountById(user.userId);
      if (!userFound) {
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      }

      // Get project with peers using QueryBuilder
      const project = await this.projectRepository
        .createQueryBuilder('project')
        .leftJoinAndSelect('project.projectPeers', 'projectPeers')
        .leftJoinAndSelect('projectPeers.user', 'user')
        .select([
          'project.id',
          'project.title',
          'project.description',
          'projectPeers.id',
          'user.id',
          'user.first_name',
          'user.last_name',
          'user.avatar',
          'user.email',
        ])
        .where('project.id = :projectId', { projectId })
        .getOne();

      if (!project) {
        throw new HttpException('Project not found', HttpStatus.BAD_REQUEST);
      }

      // Get statuses using QueryBuilder
      const statuses = await this.statusRepository
        .createQueryBuilder('status')
        .select(['status.id', 'status.title', 'status.color'])
        .where('status.project.id = :projectId', { projectId: project.id })
        .getMany();

      // Get tasks with counts grouped by status (optimized single query)
      const taskCounts = await this.taskRepository
        .createQueryBuilder('task')
        .select('task.status.id', 'statusId')
        .addSelect('COUNT(task.id)', 'count')
        .where('task.project.id = :projectId', { projectId })
        .groupBy('task.status.id')
        .getRawMany();

      // Get tasks with assignees
      const tasks = await this.taskRepository
        .createQueryBuilder('task')
        .leftJoinAndSelect('task.status', 'status')
        .leftJoinAndSelect('task.assignees', 'assignees') // Changed from leftJoin to leftJoinAndSelect
        .select([
          'task.id',
          'task.title',
          'task.description',
          'task.due_date', // This will now work
          'task.priority', // This will now work
          'status.id',
          'status.title',
          'status.color',
          'assignees.id',
          'assignees.first_name',
          'assignees.last_name',
          'assignees.avatar',
          'assignees.email',
        ])
        .where('task.project.id = :projectId', { projectId })
        .getMany();

      // Compute task counts by priority
      const priorityCounts = {
        urgent: tasks.filter((t) => t.priority === 3).length,
        high: tasks.filter((t) => t.priority === 2).length,
        medium: tasks.filter((t) => t.priority === 1).length,
        low: tasks.filter((t) => t.priority === 0).length,
      };

      // Format chart data (suitable for ApexCharts, Chart.js, etc.)
      const priorityChartData = {
        labels: ['Low', 'Medium', 'High', 'Urgent'],
        series: [
          priorityCounts.low,
          priorityCounts.medium,
          priorityCounts.high,
          priorityCounts.urgent,
        ],
      };

      const statusCounts: Record<number, number> = {};
      statuses.forEach((status) => {
        statusCounts[status.id] = 0;
      });

      taskCounts.forEach((row) => {
        if (row.statusId && statusCounts.hasOwnProperty(row.statusId)) {
          statusCounts[row.statusId] = parseInt(row.count);
        }
      });

      const statusArray = statuses.map(
        (status) => statusCounts[status.id] || 0,
      );

      return {
        projectPeers: project.projectPeers.map((peer) => ({
          id: peer.user.id,
          first_name: peer.user.first_name,
          last_name: peer.user.last_name,
          avatar: peer.user.avatar,
          email: peer.user.email,
        })),
        tasks: tasks,
        totalTasks: tasks.length,
        statusBreakdown: statusArray,
        statuses: statuses.map((s) => ({
          id: s.id,
          title: s.title,
          color: s.color,
        })),
        priorityChartData,
      };
    } catch (err) {
      AppLogger.error('ProjectsService', 'Error in ProjectOverviewData');
      throw new HttpException(
        'Failed to get project overview',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async projectOverviewData3(projectId: number, user: any) {
    try {
      const userFound = await this.usersService.getUserAccountById(user.userId);
      if (!userFound) {
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      }

      const project = await this.projectRepository.findOne({
        where: { id: projectId },
        relations: ['projectPeers', 'projectPeers.user'],
      });
      if (!project) {
        throw new HttpException('Project not found', HttpStatus.BAD_REQUEST);
      }

      const statuses = await this.statusRepository.find({
        where: { user: { id: userFound.id } },
      });

      const tasks = await this.taskRepository.find({
        where: { project: { id: project.id } },
        relations: ['status', 'assignees'],
      });

      const statusCounts: Record<string, number> = {};
      statuses.forEach((status) => {
        statusCounts[status.id] = 0;
      });

      tasks.forEach((task) => {
        const statusId = task.status?.id;
        if (statusId && statusCounts.hasOwnProperty(statusId)) {
          statusCounts[statusId]++;
        }
      });

      const statusArray = statuses.map((status) => statusCounts[status.id]);

      return {
        projectPeers: project.projectPeers.map((peer) => ({
          id: peer.user.id,
          first_name: peer.user.first_name,
          last_name: peer.user.last_name,
          avatar: peer.user.avatar,
          email: peer.user.email,
        })),
        tasks: tasks.map((task) => ({
          ...task,
          assignees: task.assignees?.map((a) => ({
            id: a.id,
            first_name: a.first_name,
            last_name: a.last_name,
            avatar: a.avatar,
            email: a.email,
          })),
        })),
        totalTasks: tasks.length,
        statusBreakdown: statusArray,
        statuses: statuses.map((s) => ({
          id: s.id,
          title: s.title,
          color: s.color,
        })),
      };
    } catch (err) {
      AppLogger.error('ProjectsService', 'Error in ProjectOverviewData');
      throw new HttpException(
        'Failed to get project overview',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * --------------------------------------------------------------
   *  Project Peer Analytics
   * --------------------------------------------------------------
   * Returns a rich analytics payload for a specific peer inside a project.
   *
   * @param projectId   – the project we are analysing
   * @param peerUserId  – the user whose contribution we want to measure
   * @param user        – the authenticated caller (owner / admin)
   */
  async projectPeerAnalytics(
    projectId: number,
    peerUserId: number,
    user: any,
    organizationId: string,
  ): Promise<any> {
    try {
      // Verify caller
      const caller = await this.usersService.getUserAccountById(user.userId);
      if (!caller)
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);

      // Verify project exists and belongs to organization
      const project = await this.projectRepository.findOne({
        where: { id: projectId, organization_id: organizationId },
        relations: ['user'],
      });

      if (!project) {
        throw new HttpException(
          'Project not found in this organization',
          HttpStatus.NOT_FOUND,
        );
      }

      // Check if user is owner
      const isOwner = Number(project.user.id) === peerUserId;

      // If not owner, verify they are a peer in this organization
      if (!isOwner) {
        const isPeer = await this.projectPeerRepository.exists({
          where: {
            project: { id: projectId },
            user: { id: peerUserId },
            organization_id: organizationId,
          },
        });

        if (!isPeer) {
          throw new HttpException(
            'User not found in project',
            HttpStatus.NOT_FOUND,
          );
        }
      }

      // Helper dates (UTC)
      const now = new Date();
      const sevenDaysAgo = addDays(now, -7);
      const thirtyDaysAgo = addDays(now, -30);
      const sixtyDaysAgo = addDays(now, -60);

      // TASK METRICS (assigned to the peer) with organization filter
      const taskQb = this.taskRepository
        .createQueryBuilder('task')
        .leftJoinAndSelect('task.status', 'status')
        .leftJoinAndSelect('task.assignees', 'assignee')
        .where('task.project_id = :projectId', { projectId })
        .andWhere('task.organization_id = :organizationId', { organizationId })
        .andWhere('assignee.id = :peerUserId', { peerUserId });

      const tasks = await taskQb.getMany();

      const totalTasks = tasks.length;
      const completedTasks = tasks.filter(
        (t) => t.status?.title?.toLowerCase() === 'done',
      ).length;
      const todoTasks = tasks.filter(
        (t) => t.status?.title?.toLowerCase() === 'todo',
      ).length;
      const inProgressTasks = tasks.filter(
        (t) => t.status?.title?.toLowerCase() === 'in progress',
      ).length;
      const inReviewTasks = tasks.filter(
        (t) => t.status?.title?.toLowerCase() === 'in review',
      ).length;

      const overdueTasks = tasks.filter(
        (t) =>
          t.due_date &&
          new Date(t.due_date) < now &&
          t.status?.title?.toLowerCase() !== 'done',
      ).length;
      const onTimeTasks = tasks.filter(
        (t) => t.due_date && new Date(t.due_date) >= now,
      ).length;

      const urgentPriorityTasks = tasks.filter((t) => t.priority === 3).length;
      const highPriorityTasks = tasks.filter((t) => t.priority === 2).length;
      const mediumPriorityTasks = tasks.filter((t) => t.priority === 1).length;
      const lowPriorityTasks = tasks.filter((t) => t.priority === 0).length;

      // COMMENT METRICS with organization filter
      const totalComments = await this.projectCommentRepository.count({
        where: {
          projectId,
          authorId: peerUserId,
          organization_id: organizationId,
        },
      });

      // Mentions of the peer in any comment
      const mentions = await this.projectCommentRepository
        .createQueryBuilder('c')
        .where('c.projectId = :projectId', { projectId })
        .andWhere('c.organization_id = :organizationId', { organizationId })
        .andWhere('FIND_IN_SET(:peerUserId, c.mentions)', { peerUserId })
        .getCount();

      // ACTIVITY & STREAK with organization filter
      const weeklyActivitiesRaw = await this.projectActivityRepository
        .createQueryBuilder('pa')
        .select('DATE(pa.createdAt)', 'date')
        .addSelect('COUNT(*)', 'count')
        .where('pa.projectId = :projectId', { projectId })
        .andWhere('pa.userId = :peerUserId', { peerUserId })
        .andWhere('pa.organization_id = :organizationId', { organizationId })
        .andWhere('pa.createdAt >= :sevenDaysAgo', { sevenDaysAgo })
        .groupBy('DATE(pa.createdAt)')
        .getRawMany();

      const weeklyActivityChart = [];
      for (let i = 6; i >= 0; i--) {
        const date = addDays(now, -i);
        const dateStr = moment(date).format('YYYY-MM-DD');
        const dayName = moment(date).format('ddd');

        const activity = weeklyActivitiesRaw.find((a) => {
          const activityDate = moment(a.date).format('YYYY-MM-DD');
          return activityDate === dateStr;
        });

        weeklyActivityChart.push({
          day: dayName,
          date: dateStr,
          count: activity ? parseInt(activity.count) : 0,
        });
      }

      // Calculate active streak
      const allActivityDates = await this.projectActivityRepository
        .createQueryBuilder('pa')
        .select('DISTINCT DATE(pa.created_at)', 'date')
        .where('pa.projectId = :projectId', { projectId })
        .andWhere('pa.userId = :peerUserId', { peerUserId })
        .andWhere('pa.organization_id = :organizationId', { organizationId })
        .orderBy('DATE(pa.created_at)', 'DESC')
        .getRawMany();

      let activeStreak = 0;
      let checkDate = moment().startOf('day');

      for (const row of allActivityDates) {
        const activityDate = moment(row.date).startOf('day');

        if (activityDate.isSame(checkDate, 'day')) {
          activeStreak++;
          checkDate = checkDate.subtract(1, 'day');
        } else if (activityDate.isBefore(checkDate)) {
          break;
        }
      }

      // Last active timestamp
      const lastActivityRaw = await this.projectActivityRepository
        .createQueryBuilder('pa')
        .select('MAX(pa.created_at)', 'last')
        .where('pa.projectId = :projectId', { projectId })
        .andWhere('pa.userId = :peerUserId', { peerUserId })
        .andWhere('pa.organization_id = :organizationId', { organizationId })
        .getRawOne();

      const lastActive = lastActivityRaw?.last
        ? moment(lastActivityRaw.last).fromNow()
        : 'Never';

      // TRENDS (last 30 days vs previous 30 days)
      const currentPeriodComments = await this.projectActivityRepository.count({
        where: {
          projectId,
          userId: peerUserId,
          activityType: ActivityType.PROJECT_COMMENT,
          organization_id: organizationId,
          createdAt: Between(thirtyDaysAgo, now),
        },
      });

      const previousPeriodComments = await this.projectActivityRepository.count(
        {
          where: {
            projectId,
            userId: peerUserId,
            activityType: ActivityType.PROJECT_COMMENT,
            organization_id: organizationId,
            createdAt: Between(sixtyDaysAgo, thirtyDaysAgo),
          },
        },
      );

      const commentsTrend = this.calculateTrend(
        currentPeriodComments,
        previousPeriodComments,
      );

      // Tasks trend
      const currentPeriodTaskActivities =
        await this.projectActivityRepository.count({
          where: {
            projectId,
            userId: peerUserId,
            activityType: In([
              ActivityType.TASK_CREATED,
              ActivityType.TASK_COMPLETED,
            ]),
            organization_id: organizationId,
            createdAt: Between(thirtyDaysAgo, now),
          },
        });

      const previousPeriodTaskActivities =
        await this.projectActivityRepository.count({
          where: {
            projectId,
            userId: peerUserId,
            activityType: In([
              ActivityType.TASK_CREATED,
              ActivityType.TASK_COMPLETED,
            ]),
            organization_id: organizationId,
            createdAt: Between(sixtyDaysAgo, thirtyDaysAgo),
          },
        });

      const tasksTrend = this.calculateTrend(
        currentPeriodTaskActivities,
        previousPeriodTaskActivities,
      );

      // AVERAGE RESPONSE TIME
      const commentsWithReplies = await this.projectCommentRepository
        .createQueryBuilder('c')
        .leftJoin(
          'project_comments',
          'reply',
          'reply.author.id = c.id AND reply.projectId = c.projectId AND reply.organization_id = :organizationId',
          { organizationId },
        )
        .where('c.projectId = :projectId', { projectId })
        .andWhere('c.authorId = :peerUserId', { peerUserId })
        .andWhere('c.organization_id = :organizationId', { organizationId })
        .andWhere('reply.id IS NOT NULL')
        .select([
          'c.created_at as commentTime',
          'MIN(reply.created_at) as firstReplyTime',
        ])
        .groupBy('c.id')
        .getRawMany();

      let avgResponseTime = 'N/A';
      if (commentsWithReplies.length > 0) {
        const totalResponseTime = commentsWithReplies.reduce((sum, item) => {
          const diff =
            new Date(item.firstReplyTime).getTime() -
            new Date(item.commentTime).getTime();
          return sum + diff;
        }, 0);

        const avgMs = totalResponseTime / commentsWithReplies.length;
        const avgHours = avgMs / (1000 * 60 * 60);

        if (avgHours < 1) {
          avgResponseTime = `${Math.round(avgHours * 60)} min`;
        } else if (avgHours < 24) {
          avgResponseTime = `${avgHours.toFixed(1)} hrs`;
        } else {
          avgResponseTime = `${(avgHours / 24).toFixed(1)} days`;
        }
      }

      // COLLABORATION SCORE
      const taskCompletionRate =
        totalTasks > 0 ? completedTasks / totalTasks : 0;
      const activityScore = Math.min(totalComments / 20, 1);
      const engagementScore = Math.min(mentions / 10, 1);
      const reliabilityScore =
        overdueTasks === 0 ? 1 : Math.max(0, 1 - overdueTasks / totalTasks);

      const collaborationScore = Math.min(
        100,
        Math.round(
          taskCompletionRate * 35 +
            activityScore * 25 +
            engagementScore * 20 +
            reliabilityScore * 20,
        ),
      );

      // RECENT TASKS
      const recentTasks = tasks
        .sort((a, b) => +new Date(b.updated_at) - +new Date(a.updated_at))
        .slice(0, 5)
        .map((t) => ({
          id: t.id,
          title: t.title,
          status: t.status?.title,
          priority: t.priority,
          due_date: t.due_date,
        }));

      // RECENT ACTIVITIES
      const recentActivities = await this.projectActivityRepository.find({
        where: {
          projectId,
          userId: peerUserId,
          organization_id: organizationId,
        },
        order: { createdAt: 'DESC' },
        take: 10,
      });

      const formattedActivities = recentActivities.map((activity) => ({
        type: activity.activityType,
        description: activity.description,
        entityType: activity.entityType,
        entityId: activity.entityId,
        created_at: activity.createdAt,
        timeAgo: moment(activity.createdAt).fromNow(),
      }));

      // ADDITIONAL METRICS
      const isPeerAdmin = isOwner;
      let memberSince = moment(project.created_at).fromNow();

      if (!isOwner) {
        const project_peer = await this.projectPeerRepository.findOne({
          where: {
            project: { id: projectId },
            user: { id: peerUserId },
            organization_id: organizationId,
          },
        });
        if (project_peer) {
          memberSince = moment(project_peer.created_at).fromNow();
        }
      }

      const resourcesAdded = await this.projectActivityRepository.count({
        where: {
          projectId,
          userId: peerUserId,
          activityType: ActivityType.RESOURCE_ADDED,
          organization_id: organizationId,
        },
      });

      const resourcesCreated = await this.resourceRepository.count({
        where: {
          project: { id: projectId },
          createdBy: { id: peerUserId },
          organization_id: organizationId,
        },
      });

      const data = {
        totalTasks,
        completedTasks,
        todoTasks,
        inProgressTasks,
        inReviewTasks,
        overdueTasks,
        onTimeTasks,
        urgentPriorityTasks,
        highPriorityTasks,
        mediumPriorityTasks,
        lowPriorityTasks,
        totalComments,
        mentions,
        resourcesAdded,
        documentsCreated: 0,
        resourcesCreated,
        codeReviews: 0,
        meetingsAttended: 0,
        activeStreak,
        lastActive,
        avgResponseTime,
        collaborationScore,
        tasksTrend,
        commentsTrend,
        weeklyActivityChart,
        recentTasks,
        recentActivity: formattedActivities,
        isOnline: false,
        isPeerAdmin,
        memberSince,
        badges: this.calculateBadges({
          completedTasks,
          totalComments,
          activeStreak,
          collaborationScore,
        }),
      };

      return {
        success: true,
        message: 'Analytics Processed',
        data,
      };
    } catch (err) {
      AppLogger.error('ProjectsService', 'Project peer analytics error');
      throw new HttpException(
        err?.message || 'Failed to fetch peer analytics',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async projectPeerAnalytics2(
    projectId: number,
    peerUserId: number,
    user: any,
  ): Promise<any> {
    try {
      // -----------------------------------------------------------------
      // 1. Verify caller & peer existence
      // -----------------------------------------------------------------
      const caller = await this.usersService.getUserAccountById(user.userId);
      if (!caller)
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);
      // First verify project exists and get owner info
      const project = await this.projectRepository.findOne({
        where: { id: projectId },
        relations: ['user'],
      });

      if (!project) {
        throw new HttpException('Project not found', HttpStatus.NOT_FOUND);
      }

      // Check if user is owner
      const isOwner = Number(project.user.id) === peerUserId;

      // If not owner, verify they are a peer
      if (!isOwner) {
        const isPeer = await this.projectPeerRepository.exists({
          where: {
            project: { id: projectId },
            user: { id: peerUserId },
          },
        });

        if (!isPeer) {
          throw new HttpException(
            'User not found in project',
            HttpStatus.NOT_FOUND,
          );
        }
      }
      // -----------------------------------------------------------------
      // 2. Helper dates (UTC)
      // -----------------------------------------------------------------
      const now = new Date();
      const sevenDaysAgo = addDays(now, -7);
      const thirtyDaysAgo = addDays(now, -30);
      const sixtyDaysAgo = addDays(now, -60);

      // -----------------------------------------------------------------
      // 3. TASK METRICS (assigned to the peer)
      // -----------------------------------------------------------------
      const taskQb = this.taskRepository
        .createQueryBuilder('task')
        .leftJoinAndSelect('task.status', 'status')
        .leftJoinAndSelect('task.assignees', 'assignee')
        .where('task.project_id = :projectId', { projectId })
        .andWhere('assignee.id = :peerUserId', { peerUserId });

      const tasks = await taskQb.getMany();

      const totalTasks = tasks.length;
      const completedTasks = tasks.filter(
        (t) => t.status?.title?.toLowerCase() === 'done',
      ).length;
      const todoTasks = tasks.filter(
        (t) => t.status?.title?.toLowerCase() === 'todo',
      ).length;
      const inProgressTasks = tasks.filter(
        (t) => t.status?.title?.toLowerCase() === 'in progress',
      ).length;
      const inReviewTasks = tasks.filter(
        (t) => t.status?.title?.toLowerCase() === 'in review',
      ).length;

      const overdueTasks = tasks.filter(
        (t) =>
          t.due_date &&
          new Date(t.due_date) < now &&
          t.status?.title?.toLowerCase() !== 'done',
      ).length;
      const onTimeTasks = tasks.filter(
        (t) => t.due_date && new Date(t.due_date) >= now,
      ).length;

      const urgentPriorityTasks = tasks.filter((t) => t.priority === 3).length;
      const highPriorityTasks = tasks.filter((t) => t.priority === 2).length;
      const mediumPriorityTasks = tasks.filter((t) => t.priority === 1).length;
      const lowPriorityTasks = tasks.filter((t) => t.priority === 0).length;

      // -----------------------------------------------------------------
      // 4. COMMENT METRICS
      // -----------------------------------------------------------------
      const totalComments = await this.projectCommentRepository.count({
        where: { projectId, authorId: peerUserId },
      });

      // Mentions of the peer in any comment
      const mentions = await this.projectCommentRepository
        .createQueryBuilder('c')
        .where('c.projectId = :projectId', { projectId })
        .andWhere('FIND_IN_SET(:peerUserId, c.mentions)', { peerUserId })
        .getCount();

      // -----------------------------------------------------------------
      // 5. ACTIVITY & STREAK (from project_activities table)
      // -----------------------------------------------------------------

      // Get all activities for the last 7 days with counts per day
      const weeklyActivitiesRaw = await this.projectActivityRepository
        .createQueryBuilder('pa')
        .select('DATE(pa.createdAt)', 'date') // Use camelCase field name
        .addSelect('COUNT(*)', 'count')
        .where('pa.projectId = :projectId', { projectId })
        .andWhere('pa.userId = :peerUserId', { peerUserId })
        .andWhere('pa.createdAt >= :sevenDaysAgo', { sevenDaysAgo }) // Compare datetime directly
        .groupBy('DATE(pa.createdAt)')
        .getRawMany();

      const weeklyActivityChart = [];
      for (let i = 6; i >= 0; i--) {
        const date = addDays(now, -i);
        const dateStr = moment(date).format('YYYY-MM-DD');
        const dayName = moment(date).format('ddd');

        const activity = weeklyActivitiesRaw.find((a) => {
          // Handle different date formats that might be returned
          const activityDate = moment(a.date).format('YYYY-MM-DD');
          return activityDate === dateStr;
        });

        weeklyActivityChart.push({
          day: dayName,
          date: dateStr,
          count: activity ? parseInt(activity.count) : 0,
        });
      }

      // Calculate active streak (consecutive days with activity)
      const allActivityDates = await this.projectActivityRepository
        .createQueryBuilder('pa')
        .select('DISTINCT DATE(pa.created_at)', 'date')
        .where('pa.projectId = :projectId', { projectId })
        .andWhere('pa.userId = :peerUserId', { peerUserId })
        .orderBy('DATE(pa.created_at)', 'DESC')
        .getRawMany();

      let activeStreak = 0;
      let checkDate = moment().startOf('day');

      for (const row of allActivityDates) {
        const activityDate = moment(row.date).startOf('day');

        if (activityDate.isSame(checkDate, 'day')) {
          activeStreak++;
          checkDate = checkDate.subtract(1, 'day');
        } else if (activityDate.isBefore(checkDate)) {
          break; // Streak broken
        }
      }

      // Last active timestamp (from any activity)
      const lastActivityRaw = await this.projectActivityRepository
        .createQueryBuilder('pa')
        .select('MAX(pa.created_at)', 'last')
        .where('pa.projectId = :projectId', { projectId })
        .andWhere('pa.userId = :peerUserId', { peerUserId })
        .getRawOne();

      const lastActive = lastActivityRaw?.last
        ? moment(lastActivityRaw.last).fromNow()
        : 'Never';

      // -----------------------------------------------------------------
      // 6. TRENDS (last 30 days vs previous 30 days)
      // -----------------------------------------------------------------

      // Comments trend
      const currentPeriodComments = await this.projectActivityRepository.count({
        where: {
          projectId,
          userId: peerUserId,
          activityType: ActivityType.PROJECT_COMMENT,
          createdAt: Between(thirtyDaysAgo, now),
        },
      });

      const previousPeriodComments = await this.projectActivityRepository.count(
        {
          where: {
            projectId,
            userId: peerUserId,
            activityType: ActivityType.PROJECT_COMMENT,
            createdAt: Between(sixtyDaysAgo, thirtyDaysAgo),
          },
        },
      );

      const commentsTrend = this.calculateTrend(
        currentPeriodComments,
        previousPeriodComments,
      );

      // Tasks trend (created/completed)
      const currentPeriodTaskActivities =
        await this.projectActivityRepository.count({
          where: {
            projectId,
            userId: peerUserId,
            activityType: In([
              ActivityType.TASK_CREATED,
              ActivityType.TASK_COMPLETED,
            ]),
            createdAt: Between(thirtyDaysAgo, now),
          },
        });

      const previousPeriodTaskActivities =
        await this.projectActivityRepository.count({
          where: {
            projectId,
            userId: peerUserId,
            activityType: In([
              ActivityType.TASK_CREATED,
              ActivityType.TASK_COMPLETED,
            ]),
            createdAt: Between(sixtyDaysAgo, thirtyDaysAgo),
          },
        });

      const tasksTrend = this.calculateTrend(
        currentPeriodTaskActivities,
        previousPeriodTaskActivities,
      );

      // -----------------------------------------------------------------
      // 7. AVERAGE RESPONSE TIME (from comments with parent_id)
      // -----------------------------------------------------------------
      // Get comments made by the peer that have replies
      const commentsWithReplies = await this.projectCommentRepository
        .createQueryBuilder('c')
        .leftJoin(
          'project_comments',
          'reply',
          'reply.author.id = c.id AND reply.projectId = c.projectId',
        )
        .where('c.projectId = :projectId', { projectId })
        .andWhere('c.authorId = :peerUserId', { peerUserId })
        .andWhere('reply.id IS NOT NULL') // Has at least one reply
        .select([
          'c.created_at as commentTime',
          'MIN(reply.created_at) as firstReplyTime',
        ])
        .groupBy('c.id')
        .getRawMany();

      let avgResponseTime = 'N/A';
      if (commentsWithReplies.length > 0) {
        const totalResponseTime = commentsWithReplies.reduce((sum, item) => {
          const diff =
            new Date(item.firstReplyTime).getTime() -
            new Date(item.commentTime).getTime();
          return sum + diff;
        }, 0);

        const avgMs = totalResponseTime / commentsWithReplies.length;
        const avgHours = avgMs / (1000 * 60 * 60);

        if (avgHours < 1) {
          avgResponseTime = `${Math.round(avgHours * 60)} min`;
        } else if (avgHours < 24) {
          avgResponseTime = `${avgHours.toFixed(1)} hrs`;
        } else {
          avgResponseTime = `${(avgHours / 24).toFixed(1)} days`;
        }
      }

      // -----------------------------------------------------------------
      // 8. COLLABORATION SCORE (enhanced)
      // -----------------------------------------------------------------
      const taskCompletionRate =
        totalTasks > 0 ? completedTasks / totalTasks : 0;
      const activityScore = Math.min(totalComments / 20, 1); // Cap at 20 comments
      const engagementScore = Math.min(mentions / 10, 1); // Cap at 10 mentions
      const reliabilityScore =
        overdueTasks === 0 ? 1 : Math.max(0, 1 - overdueTasks / totalTasks);

      const collaborationScore = Math.min(
        100,
        Math.round(
          taskCompletionRate * 35 +
            activityScore * 25 +
            engagementScore * 20 +
            reliabilityScore * 20,
        ),
      );

      // -----------------------------------------------------------------
      // 9. RECENT TASKS (last 5)
      // -----------------------------------------------------------------
      const recentTasks = tasks
        .sort((a, b) => +new Date(b.updated_at) - +new Date(a.updated_at))
        .slice(0, 5)
        .map((t) => ({
          id: t.id,
          title: t.title,
          status: t.status?.title,
          priority: t.priority,
          due_date: t.due_date,
        }));

      // -----------------------------------------------------------------
      // 10. RECENT ACTIVITIES (last 10 from project_activities)
      // -----------------------------------------------------------------
      const recentActivities = await this.projectActivityRepository.find({
        where: { projectId, userId: peerUserId },
        order: { createdAt: 'DESC' },
        take: 10,
      });

      const formattedActivities = recentActivities.map((activity) => ({
        type: activity.activityType,
        description: activity.description,
        entityType: activity.entityType,
        entityId: activity.entityId,
        created_at: activity.createdAt,
        timeAgo: moment(activity.createdAt).fromNow(),
      }));

      // -----------------------------------------------------------------
      // 11. ADDITIONAL METRICS
      // -----------------------------------------------------------------
      const isPeerAdmin = isOwner;

      let memberSince = moment(project.created_at).fromNow();

      if (!isOwner) {
        const project_peer = await this.projectPeerRepository.findOne({
          where: {
            project: { id: projectId },
            user: { id: peerUserId },
          },
        });
        memberSince = moment(project_peer.created_at).fromNow();
      }

      const resourcesAdded = await this.projectActivityRepository.count({
        where: {
          projectId,
          userId: peerUserId,
          activityType: ActivityType.RESOURCE_ADDED,
        },
      });

      // Code reviews (if you implement this activity type)
      const codeReviews = 0; // Implement based on your code review system

      // Documents created (count from resources with document type)
      const documentsCreated = 0;

      const resourcesCreated = await this.resourceRepository.count({
        where: {
          project: { id: projectId },
          createdBy: { id: peerUserId },
          // type: 'document', // Add this if you have type field
        },
      });

      // Meetings attended (if you have meetings feature)
      const meetingsAttended = 0; // Implement based on your meetings system

      // -----------------------------------------------------------------
      // 12. FINAL PAYLOAD
      // -----------------------------------------------------------------
      const data = {
        // Task metrics
        totalTasks,
        completedTasks,
        todoTasks,
        inProgressTasks,
        inReviewTasks,
        overdueTasks,
        onTimeTasks,
        urgentPriorityTasks,
        highPriorityTasks,
        mediumPriorityTasks,
        lowPriorityTasks,

        // Activity metrics
        totalComments,
        mentions,
        resourcesAdded,
        documentsCreated,
        resourcesCreated,
        codeReviews,
        meetingsAttended,

        // Engagement metrics
        activeStreak,
        lastActive,
        avgResponseTime,
        collaborationScore,

        // Trends
        tasksTrend,
        commentsTrend,

        // Charts & Lists
        weeklyActivityChart, // Array of {day, date, count} for chart
        recentTasks,
        recentActivity: formattedActivities,

        // Status
        isOnline: false, // Implement with socket service
        isPeerAdmin,
        memberSince,

        // Badges (implement later)
        badges: this.calculateBadges({
          completedTasks,
          totalComments,
          activeStreak,
          collaborationScore,
        }),
      };

      return {
        success: true,
        message: 'Analytics Processed',
        data,
      };
    } catch (err) {
      AppLogger.error('ProjectsService', 'Project peer analytics error');
      throw new HttpException(
        err?.message || 'Failed to fetch peer analytics',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  // Helper method for trend calculation
  private calculateTrend(current: number, previous: number): number {
    if (previous === 0) {
      return current > 0 ? 100 : 0;
    }
    return Math.round(((current - previous) / previous) * 100);
  }

  // Helper method for badges (implement as you wish)
  private calculateBadges(metrics: {
    completedTasks: number;
    totalComments: number;
    activeStreak: number;
    collaborationScore: number;
  }): string[] {
    const badges = [];

    if (metrics.completedTasks >= 50) badges.push('Task Master');
    if (metrics.totalComments >= 100) badges.push('Active Contributor');
    if (metrics.activeStreak >= 7) badges.push('Consistent Performer');
    if (metrics.activeStreak >= 30) badges.push('Dedication Award');
    if (metrics.collaborationScore >= 90) badges.push('Team Player');

    return badges;
  }

  async findProjectActivities(
    user: any,
    organizationId: string,
    page = 1,
    limit = 10,
    search?: string,
    projectId?: any,
    type?: string,
  ): Promise<any> {
    const caller = await this.usersService.getUserAccountById(user.userId);
    if (!caller)
      throw new HttpException('User not found', HttpStatus.BAD_REQUEST);

    // const queryBuilder = this.projectActivityRepository
    //   .createQueryBuilder('activity')
    //   .leftJoinAndSelect('activity.user', 'user');

    const queryBuilder = TenantQueryHelper.createOrganizationQuery(
      this.projectActivityRepository,
      organizationId,
      'activity',
    );

    queryBuilder.leftJoinAndSelect('activity.user', 'user');

    if (search) {
      const lowered = `%${search.toLowerCase()}%`;
      queryBuilder.andWhere(`(LOWER(activity.description) LIKE :search)`, {
        search: lowered,
      });
    }

    if (projectId) {
      queryBuilder
        .leftJoin('activity.project', 'project')
        .andWhere('activity.projectId = :projectId', { projectId })
        .andWhere('project.organization_id = :organizationId', {
          organizationId,
        });
      // queryBuilder.andWhere('activity.project.id = :projectId', { projectId });
    }

    if (type) {
      queryBuilder.andWhere('activity.activityType = :type', { type });
    }

    queryBuilder.orderBy('activity.createdAt', 'DESC');

    queryBuilder.skip((page - 1) * limit).take(limit);

    const [result, total] = await queryBuilder.getManyAndCount();
    const lastPage = Math.ceil(total / limit);

    return {
      data: result,
      meta: {
        current_page: Number(page),
        from: (page - 1) * limit + 1,
        last_page: lastPage,
        per_page: Number(limit),
        to: (page - 1) * limit + result.length,
        total: total,
      },
      success: true,
    };
  }

  async findProjectActivitiesChart(
    user: any,
    organizationId: string,
    period: '7days' | '30days' | '60days' = '7days',
    projectId?: number,
    userId?: string,
  ): Promise<any> {
    try {
      const caller = await this.usersService.getUserAccountById(user.userId);
      if (!caller)
        throw new HttpException('User not found', HttpStatus.BAD_REQUEST);

      const now = moment().endOf('day').toDate();
      const periodMap = {
        '7days': 7,
        '30days': 30,
        '60days': 60,
      };

      const days = periodMap[period];
      const startDate = moment().subtract(days, 'days').startOf('day').toDate();

      // Build and execute query
      const queryBuilder = this.projectActivityRepository
        .createQueryBuilder('activity')
        .select('DATE(activity.createdAt)', 'date')
        .addSelect('COUNT(*)', 'count')
        .where('activity.createdAt BETWEEN :startDate AND :now', {
          startDate,
          now,
        })
        .andWhere('activity.organization_id = :organizationId', {
          organizationId,
        });

      // .groupBy('DATE(activity.createdAt)')
      // .orderBy('date', 'ASC');

      if (projectId) {
        // Use the projectId column that exists in your entity
        // queryBuilder.andWhere('activity.projectId = :projectId', { projectId });
        queryBuilder
          .leftJoin('activity.project', 'project')
          .andWhere('activity.projectId = :projectId', { projectId })
          .andWhere('project.organization_id = :organizationId', {
            organizationId,
          });
      }

      if (userId) {
        // Use the userId column that exists in your entity
        queryBuilder.andWhere('activity.userId = :userId', { userId });
      }

      queryBuilder.groupBy('DATE(activity.createdAt)').orderBy('date', 'ASC');

      const rawResults = await queryBuilder.getRawMany();

      // Create a map for quick lookup
      const activityMap = new Map(
        rawResults.map((r) => [
          moment(r.date).format('YYYY-MM-DD'),
          parseInt(r.count),
        ]),
      );

      // Build chart data
      const activityChart = [];
      for (let i = days - 1; i >= 0; i--) {
        const date = moment().subtract(i, 'days');
        const dateStr = date.format('YYYY-MM-DD');

        activityChart.push({
          day: date.format('ddd'),
          date: dateStr,
          count: activityMap.get(dateStr) || 0,
        });
      }

      return {
        success: true,
        data: activityChart,
        period,
        meta: {
          totalActivities: activityChart.reduce(
            (sum, day) => sum + day.count,
            0,
          ),
          startDate: moment(startDate).format('YYYY-MM-DD'),
          endDate: moment(now).format('YYYY-MM-DD'),
        },
      };
    } catch (err) {}
  }
}
