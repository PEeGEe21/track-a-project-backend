import { ValidationPipe } from '@nestjs/common';
import { UpdateTaskDto } from './create-task.dto';

describe('UpdateTaskDto due_date', () => {
  const pipe = new ValidationPipe({ transform: true });
  const parse = (body: object) =>
    pipe.transform(body, { type: 'body', metatype: UpdateTaskDto });

  it('accepts an empty multipart value as an explicit clear', async () => {
    const result = await parse({ due_date: '' });

    expect(result.due_date).toBeNull();
  });

  it('parses a supplied date', async () => {
    const result = await parse({ due_date: '2026-12-19T13:00:00Z' });

    expect(result.due_date.toISOString()).toBe('2026-12-19T13:00:00.000Z');
  });

  it('rejects a malformed date', async () => {
    await expect(parse({ due_date: 'invalid' })).rejects.toThrow();
  });
});
