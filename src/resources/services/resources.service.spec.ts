import { HttpStatus, ServiceUnavailableException } from '@nestjs/common';
import { ResourcesService } from './resources.service';

describe('ResourcesService', () => {
  const storage = {
    generateFilePath: jest.fn().mockReturnValue('resource.txt'),
    uploadFile: jest.fn(),
  };
  const resources = { create: jest.fn(), save: jest.fn() };
  const service = new ResourcesService(
    resources as any,
    { findOneBy: jest.fn().mockResolvedValue({ id: 10 }) } as any,
    { findOneBy: jest.fn().mockResolvedValue({ id: 20 }) } as any,
    {} as any,
    { findOne: jest.fn().mockResolvedValue({ id: 'org-1' }) } as any,
    { findOneBy: jest.fn().mockResolvedValue({ id: 30 }) } as any,
    {} as any,
    storage as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );

  it('preserves storage connectivity errors and does not save an attachment record', async () => {
    storage.uploadFile.mockRejectedValue(
      new ServiceUnavailableException('File storage is temporarily unreachable'),
    );

    await expect(
      service.uploadFile(
        { originalname: 'resource.txt', size: 4 } as any,
        { title: 'resource.txt', projectId: '10', taskId: '20' },
        { userId: 30 },
        'org-1',
      ),
    ).rejects.toMatchObject({ status: HttpStatus.SERVICE_UNAVAILABLE });

    expect(resources.save).not.toHaveBeenCalled();
  });
});
