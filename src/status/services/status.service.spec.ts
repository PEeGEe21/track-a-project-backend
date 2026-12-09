import { ProjectPermission } from 'src/common/authorization/authorization.service';
import { StatusService } from './status.service';

describe('StatusService', () => {
  const users = { findOne: jest.fn(), findOneBy: jest.fn() };
  const projects = { findOne: jest.fn() };
  const statuses = { find: jest.fn(), manager: { transaction: jest.fn() } };
  const authorization = { assertProjectPermission: jest.fn() };
  const entitlements = { resolveForActor: jest.fn().mockResolvedValue([]) };
  let service: StatusService;

  beforeEach(() => {
    jest.resetAllMocks();
    service = new StatusService(
      users as any,
      {} as any,
      projects as any,
      {} as any,
      statuses as any,
      authorization as any,
      entitlements as any,
    );
  });

  it('checks project view permission before listing statuses', async () => {
    users.findOne.mockResolvedValue({ id: 3 });
    projects.findOne.mockResolvedValue({ id: 8 });
    statuses.find.mockResolvedValue([]);

    await service.findStatuses(8, { userId: 3 } as any, 'org-1');

    expect(authorization.assertProjectPermission).toHaveBeenCalledWith(
      { userId: 3 },
      'org-1',
      8,
      ProjectPermission.VIEW,
    );
  });
  it('reorders project statuses even when legacy records have no organization ID', async () => {
    const manager = {
      findOne: jest.fn().mockResolvedValue({ id: 8 }),
      find: jest.fn().mockResolvedValue([
        { id: 12, tabId: 0, organization_id: null },
        { id: 15, tabId: 1, organization_id: 'org-1' },
      ]),
      update: jest.fn(),
    };
    statuses.manager.transaction.mockImplementation((run) => run(manager));

    await service.reorderStatuses(8, [15, 12], { userId: 3 }, 'org-1');

    expect(manager.update).toHaveBeenCalledWith(expect.anything(), 12, { tabId: 1 });
    expect(manager.update).toHaveBeenCalledWith(expect.anything(), 15, { tabId: 0 });
    manager.update.mockClear();

    await expect(
      service.reorderStatuses(8, [15, 99], { userId: 3 }, 'org-1'),
    ).rejects.toMatchObject({ status: 409 });
    expect(manager.update).not.toHaveBeenCalled();
  });

  it('appends a new status after the highest existing position', async () => {
    users.findOneBy.mockResolvedValue({ id: 3 });
    const projectStatuses = {
      findOne: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ tabId: 7 }),
      create: jest.fn((payload) => payload),
      save: jest.fn(async (payload) => ({ ...payload, id: 16 })),
    };
    statuses.manager.transaction.mockImplementation((run) => run({
      findOne: jest.fn().mockResolvedValue({ id: 8 }),
      getRepository: jest.fn().mockReturnValue(projectStatuses),
    }));

    const result = await service.createStatus(
      { userId: 3 },
      { projectId: 8, title: 'Queued', description: '' },
      'org-1',
    );

    expect(result.data.tabId).toBe(8);
    expect(projectStatuses.save).toHaveBeenCalledWith(
      expect.objectContaining({ tabId: 8, organization_id: 'org-1' }),
    );
  });

});
