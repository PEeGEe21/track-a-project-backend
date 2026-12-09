import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Post } from '../../typeorm/entities/Post';
import { Profile } from '../../typeorm/entities/Profile';
import { User } from '../../typeorm/entities/User';
import {
  CreateStatusParams,
  CreateTaskParams,
  CreateUserParams,
  CreateUserPostParams,
  CreateUserProfileParams,
  UpdateUserParams,
} from '../../utils/types';
import { Task } from 'src/typeorm/entities/Task';
import { Project } from 'src/typeorm/entities/Project';
import { Status } from 'src/typeorm/entities/Status';
import {
  AuthorizationService,
  ProjectPermission,
} from 'src/common/authorization/authorization.service';
import { EntitlementsService } from 'src/entitlements/entitlements.service';
import { CapabilityKey } from 'src/entitlements/capability-catalog';

@Injectable()
export class StatusService {
  constructor(
    @InjectRepository(User) private userRepository: Repository<User>,
    @InjectRepository(Profile) private profileRepository: Repository<Profile>,
    // @InjectRepository(Post) private postRepository: Repository<Post>,
    @InjectRepository(Project) private projectRepository: Repository<Project>,
    @InjectRepository(Task) private taskRepository: Repository<Task>,
    @InjectRepository(Status) private statusRepository: Repository<Status>,
    private readonly authorizationService: AuthorizationService,
    private readonly entitlementsService: EntitlementsService,
  ) {}

  async getTaskById(id: number): Promise<Status | undefined> {
    const task = await this.statusRepository.findOneBy({ id });
    if (!task)
      throw new HttpException('Task not found', HttpStatus.BAD_REQUEST);
    return task;
  }

  async getTasksAndColumns(
    projectId: Project,
  ): Promise<{ tasks: Task[]; columns: Status[] }> {
    const tasks = await this.taskRepository.find({
      relations: ['column'],
      where: { project: projectId },
    });
    const columns = await this.statusRepository.find({ relations: ['tasks'] });

    return { tasks, columns };
  }

  async findStatuses(
    projectId: number,
    user: any,
    organizationId: string,
  ): Promise<any> {
    await this.authorizationService.assertProjectPermission(
      user,
      organizationId,
      projectId,
      ProjectPermission.VIEW,
    );
    const userFound = await this.userRepository.findOne({
      where: { id: user.userId },
    });
    if (!userFound)
      throw new HttpException('User not found', HttpStatus.BAD_REQUEST);

    const project = await this.projectRepository.findOne({
      where: { id: projectId, organization_id: organizationId },
    });
    if (!project)
      throw new HttpException('Project not found', HttpStatus.BAD_REQUEST);

    const statuses = await this.statusRepository.find({
      where: {
        project: { id: project.id },
      },
      relations: ['tasks', 'tasks.project', 'tasks.status', 'tasks.assignees'],
      order: {
        tabId: 'ASC',
        id: 'ASC',
      },
    });

    const statusData = statuses.map((status) => ({
      id: status.id,
      title: status.title,
      color: status.color,
      description: status.description,
      tabId: status.tabId,
      isTerminal: status.isTerminal,
      // other status properties
      // taskhhs: status.tasks,
      // taskIds: status.tasks.map((task) => task.id),
      // tasks: status.tasks.filter((task) => task.project?.id === project.id),
      taskIds: status.tasks
        .filter((task) => task.project?.id === project.id)
        .map((task) => task.id),
    }));

    const res = {
      success: 'success',
      message: 'successful',
      data: statusData,
    };

    return res;
  }

  async findStatuses2(userId: string, projectId: number): Promise<any> {
    const user = await this.userRepository.findOneById(userId);
    if (!user)
      throw new HttpException('User not found', HttpStatus.BAD_REQUEST);

    const project = await this.projectRepository.findOneById(projectId);
    console.log(project);
    if (!project)
      throw new HttpException('Project not found', HttpStatus.BAD_REQUEST);

    const statuses = await this.statusRepository.find({
      where: {
        user: user,
      },
      relations: ['tasks', 'tasks.project', 'tasks.status', 'tasks.assignees'],
    });

    // const statuses = await this.statusRepository.createQueryBuilder('status')
    // .leftJoinAndSelect('status.tasks', 'task')
    // .where('status.user = :user', { user })
    // .andWhere('task.project_id = :projectId', { projectId: 2 })
    // .getMany();

    const statusData = statuses.map((status) => ({
      id: status.id,
      title: status.title,
      description: status.description,
      isTerminal: status.isTerminal,
      // other status properties
      // taskhhs: status.tasks,
      // taskIds: status.tasks.map((task) => task.id),
      tasks: status.tasks.filter((task) => task.project?.id === project.id),
      taskIds: status.tasks
        .filter((task) => task.project?.id === project.id)
        .map((task) => task.id),
    }));

    const res = {
      success: 'success',
      message: 'successful',
      data: statusData,
    };

    return res;
  }

  async reorderStatuses(
    projectId: number,
    statusIds: number[],
    user: any,
    organizationId: string,
  ) {
    await this.authorizationService.assertProjectPermission(
      user,
      organizationId,
      projectId,
      ProjectPermission.EDIT,
    );

    return this.statusRepository.manager.transaction(async (manager) => {
      const project = await manager.findOne(Project, {
        where: { id: projectId, organization_id: organizationId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!project) {
        throw new HttpException('Project not found', HttpStatus.NOT_FOUND);
      }

      const statuses = await manager.find(Status, {
        where: { project: { id: project.id } },
      });
      const positions = new Map(statusIds.map((id, index) => [id, index]));
      if (
        positions.size !== statuses.length ||
        statuses.some((status) => !positions.has(status.id))
      ) {
        throw new HttpException(
          'The board statuses changed. Refresh and try again.',
          HttpStatus.CONFLICT,
        );
      }

      for (const status of statuses) {
        const position = positions.get(status.id)!;
        if (status.tabId !== position) {
          await manager.update(Status, status.id, { tabId: position });
        }
      }
      return { success: true, message: 'Status order updated' };
    });
  }

  async updateStatus(
    id: number,
    updateStatusDetails: CreateStatusParams,
    user: any,
    organizationId: string,
  ): Promise<any> {
    try {
      const status = await this.statusRepository.findOne({
        where: { id, organization_id: organizationId },
        relations: ['project'],
      });
      if (!status)
        throw new HttpException('Status not found', HttpStatus.BAD_REQUEST);
      await this.authorizationService.assertProjectPermission(
        user,
        organizationId,
        status.project.id,
        ProjectPermission.EDIT,
      );

      const sanitizedUpdate = Object.fromEntries(
        Object.entries(updateStatusDetails || {}).filter(
          ([, value]) => value !== undefined,
        ),
      );

      if (Object.keys(sanitizedUpdate).length === 0) {
        throw new HttpException(
          'No update values provided',
          HttpStatus.BAD_REQUEST,
        );
      }

      const updatedResult = await this.statusRepository.update(
        { id },
        sanitizedUpdate,
      );

      if (updatedResult.affected > 0) {
        // Status likely updated (check documentation for confirmation)
        const updatedStatus = await this.statusRepository.findOneBy({ id }); // Fetch updated status
        return {
          success: 'success',
          message: 'Status updated successfully',
          data: {
            id: updatedStatus.id,
            title: updatedStatus.title,
            description: updatedStatus.description,
            tabId: updatedStatus.tabId,
            isTerminal: updatedStatus.isTerminal,
            tasks: updatedStatus.tasks,
          },
        };
        // ... (use updatedStatus or handle error if not found)
      } else {
        return {
          error: 'error',
          message: 'An Error Occured',
        };
      }
    } catch (err) {
      console.error('Error deleting status:', err);
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        'Error deleting status',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async deleteStatus(
    id: number,
    payload: any,
    user: any,
    organizationId: string,
  ): Promise<any> {
    try {
      const existingStatus = await this.statusRepository.findOne({
        where: { id: id, organization_id: organizationId },
        relations: ['user', 'tasks', 'project'],
      });

      if (!existingStatus) {
        console.log(existingStatus, 'woejowe');
        // throw new HttpException('Status doesnt exist', HttpStatus.INTERNAL_SERVER_ERROR);
        return { error: 'error', message: 'Status not found' }; // Or throw a NotFoundException
      }
      await this.authorizationService.assertProjectPermission(
        user,
        organizationId,
        existingStatus.project.id,
        ProjectPermission.EDIT,
      );
      const workflowEnabled = (
        await this.entitlementsService.resolveForActor(user, organizationId)
      ).find((item) => item.key === CapabilityKey.CUSTOM_WORKFLOWS)?.enabled;
      if (workflowEnabled) {
        throw new HttpException(
          'Publish a workflow draft with status migration instructions before removing this status',
          HttpStatus.BAD_REQUEST,
        );
      }

      const existingTasks = await this.taskRepository.find({
        where: { status: existingStatus },
      });

      console.log(existingTasks, payload.type, existingStatus);
      // return
      if (payload.type === 0) {
        await this.statusRepository.delete(id);
        if (existingTasks.length > 0) {
          await Promise.all(
            existingTasks.map(async (task) => {
              // if (task.type === 0) {
              // await this.taskRepository.delete(task);
              // }
            }),
          );
        }
      } else {
        const existingStatus2 = await this.statusRepository.find({
          where: { user: existingStatus.user },
        });

        if (existingStatus2.length > 0 && existingTasks.length > 0) {
          await Promise.all(
            existingTasks.map(async (task) => {
              // if (task.type === 0) {
              task.status = existingStatus2[0];
              await this.taskRepository.save(task);

              // }
            }),
          );
        }

        await this.statusRepository.delete(id);
      }

      return { success: 'success', message: 'Status deleted successfully' };
    } catch (err) {
      console.error('Error deleting status:', err);
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        'Error deleting status',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async createStatus(
    user: any,
    CreateStatusDetails: CreateStatusParams,
    organizationId: string,
  ): Promise<any> {
    try {
      const foundUser = await this.userRepository.findOneBy({
        id: user.userId,
      });
      if (!foundUser)
        throw new HttpException(
          'User not found. Cannot create Project',
          HttpStatus.BAD_REQUEST,
        );

      const projectId = CreateStatusDetails.projectId;
      await this.authorizationService.assertProjectPermission(
        user,
        organizationId,
        projectId,
        ProjectPermission.EDIT,
      );

      return await this.statusRepository.manager.transaction(async (manager) => {
        const project = await manager.findOne(Project, {
          where: { id: projectId, organization_id: organizationId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!project) {
          throw new HttpException('Project not found', HttpStatus.NOT_FOUND);
        }

        const statuses = manager.getRepository(Status);
        const existingStatus = await statuses.findOne({
          where: {
            title: CreateStatusDetails.title,
            user: { id: foundUser.id },
            project: { id: project.id },
          },
        });
        if (existingStatus) {
          return { error: 'error', message: 'Status already exists' };
        }

        const lastStatus = await statuses.findOne({
          where: { project: { id: project.id } },
          order: { tabId: 'DESC' },
        });
        const savedStatus = await statuses.save(statuses.create({
          ...CreateStatusDetails,
          color: '#008080',
          user: foundUser,
          project,
          organization_id: organizationId,
          tabId: (lastStatus?.tabId ?? -1) + 1,
          isTerminal: CreateStatusDetails.isTerminal ?? false,
        }));

        return {
          success: true,
          message: 'Status created successfully',
          data: {
            id: savedStatus.id,
            title: savedStatus.title,
            description: savedStatus.description,
            tabId: savedStatus.tabId,
            isTerminal: savedStatus.isTerminal,
            tasks: [],
          },
        };
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      // Handle database or other errors during save
      throw new HttpException(
        'Error creating status',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
}
