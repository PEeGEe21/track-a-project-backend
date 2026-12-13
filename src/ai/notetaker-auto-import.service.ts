import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource, IsNull, LessThanOrEqual } from 'typeorm';
import { RecallMeetingBot } from 'src/integrations/recall/recall-meeting-bot';
import { ProjectMeetingNotetaker } from 'src/typeorm/entities/ProjectMeetingNotetaker';
import { CommentTaskCaptureService } from './comment-task-capture.service';

@Injectable()
export class NotetakerAutoImportService {
  private readonly logger = new Logger(NotetakerAutoImportService.name);
  private running = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly captures: CommentTaskCaptureService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async importReadyMeetings() {
    const apiKey = process.env.RECALL_API_KEY?.trim();
    if (!apiKey || this.running) return;
    this.running = true;
    try {
      const recall = new RecallMeetingBot(
        process.env.RECALL_REGION ?? 'us-east-1',
        apiKey,
      );
      const sessions = this.dataSource.getRepository(ProjectMeetingNotetaker);
      const pending = {
        imported_at: IsNull(),
        auto_import_failed_at: IsNull(),
      };
      const due = new Date(Date.now() - 60_000);
      const meetings = await sessions.find({
        where: [
          { ...pending, auto_import_checked_at: IsNull() },
          { ...pending, auto_import_checked_at: LessThanOrEqual(due) },
        ],
        order: { auto_import_checked_at: 'ASC', created_at: 'ASC' },
        take: 10,
      });
      for (const meeting of meetings) {
        const check = await sessions.update(
          {
            ...pending,
            bot_id: meeting.bot_id,
            auto_import_checked_at: meeting.auto_import_checked_at ?? IsNull(),
          },
          { auto_import_checked_at: new Date() },
        );
        if (!check.affected) continue;
        try {
          if ((await recall.status(meeting.bot_id)) === 'ready') {
            await this.captures.autoImportNotetaker(meeting, apiKey);
          }
        } catch (error) {
          this.logger.warn(
            `Could not automatically import notetaker ${meeting.bot_id} (${
              error?.name ?? 'error'
            })`,
          );
        }
      }
    } finally {
      this.running = false;
    }
  }
}
