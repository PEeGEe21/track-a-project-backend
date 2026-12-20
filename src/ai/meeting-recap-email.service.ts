import { MEETING_AI_INPUT_LIMIT } from './meeting-transcript-parts';
import { HttpException, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { escapeExpression } from 'handlebars';
import { DataSource, IsNull, LessThanOrEqual, Not } from 'typeorm';
import {
  AuthorizationService,
  ProjectPermission,
} from 'src/common/authorization/authorization.service';
import { config } from 'src/config';
import { Organization } from 'src/typeorm/entities/Organization';
import { ProjectMeetingNotetaker } from 'src/typeorm/entities/ProjectMeetingNotetaker';
import { TaskCapture } from 'src/typeorm/entities/TaskCapture';
import { TaskCaptureDraft } from 'src/typeorm/entities/TaskCaptureDraft';
import { User } from 'src/typeorm/entities/User';
import { MailingService } from 'src/utils/mailing/mailing.service';
import { AiAssistanceService } from './ai-assistance.service';

const DELIVERY_RETRY_MS = 30 * 60_000;

@Injectable()
export class MeetingRecapEmailService {
  private readonly logger = new Logger(MeetingRecapEmailService.name);
  private running = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly ai: AiAssistanceService,
    private readonly mailing: MailingService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async deliverMeetingRecaps() {
    if (!process.env.MAIL_HOST?.trim() || this.running) return;
    this.running = true;
    try {
      const sessions = this.dataSource.getRepository(ProjectMeetingNotetaker);
      const meetings = await sessions.find({
        where: {
          recap_email_sent_at: IsNull(),
          recap_email_next_at: LessThanOrEqual(new Date()),
          capture_id: Not(IsNull()),
        },
        order: { recap_email_next_at: 'ASC' },
        take: 10,
      });
      for (const meeting of meetings) {
        const scope = {
          bot_id: meeting.bot_id,
          recap_email_sent_at: IsNull(),
        };
        const retryAt = new Date(Date.now() + DELIVERY_RETRY_MS);
        const claim = await sessions.update(
          { ...scope, recap_email_next_at: meeting.recap_email_next_at },
          { recap_email_next_at: retryAt },
        );
        if (!claim.affected) continue;

        try {
          const delivered = await this.sendRecap(meeting);
          await sessions.update(
            { ...scope, recap_email_next_at: retryAt },
            {
              recap_email_next_at: null,
              recap_email_sent_at: delivered ? new Date() : null,
            },
          );
        } catch (error) {
          this.logger.warn(
            `Meeting recap delivery failed for bot ${meeting.bot_id} (${
              error?.name ?? 'error'
            })`,
          );
        }
      }
    } finally {
      this.running = false;
    }
  }

  private async sendRecap(meeting: ProjectMeetingNotetaker): Promise<boolean> {
    const user = await this.dataSource.getRepository(User).findOneBy({
      id: meeting.requested_by_id,
      is_active: true,
    });
    if (!user?.email) return false;
    const actor = { userId: user.id, email: user.email, role: user.role };
    const {
      organization_id: organizationId,
      project_id: projectId,
      capture_id: captureId,
    } = meeting;
    const permission = () =>
      this.authorization.assertProjectPermission(
        actor,
        organizationId,
        projectId,
        ProjectPermission.VIEW,
      );
    const access = await permission().catch((error) => {
      if (
        error instanceof HttpException &&
        [403, 404].includes(error.getStatus())
      )
        return null;
      throw error;
    });
    if (!access || !captureId) return false;

    const [organization, capture, drafts] = await Promise.all([
      this.dataSource
        .getRepository(Organization)
        .findOneBy({ id: organizationId, is_active: true }),
      this.dataSource.getRepository(TaskCapture).findOne({
        where: {
          id: captureId,
          organization_id: organizationId,
          project_id: projectId,
          source: 'meeting_transcript',
        },
        select: { id: true, transcript_entries: true },
      }),
      this.dataSource.getRepository(TaskCaptureDraft).find({
        where: { capture_id: captureId, state: Not('dismissed') },
        select: { id: true, title: true },
        order: { created_at: 'ASC', id: 'ASC' },
        take: 10,
      }),
    ]);
    if (!organization?.slug || !capture?.transcript_entries) return false;

    const input = capture.transcript_entries.map(({ text }) => text).join('\n');
    const needsParts = input.length > MEETING_AI_INPUT_LIMIT;
    const summary = needsParts
      ? 'The full meeting transcript is ready in Tailpoint. Open the meeting to generate task drafts one part at a time.'
      : input.trim()
        ? (
            await this.ai.assist(actor, organizationId, {
              featureId: 'summarize_meeting_recap',
              input,
            })
          ).draft
            .trim()
            .slice(0, 1500)
        : 'The notetaker did not capture any spoken text in this meeting.';
    if (!summary) throw new Error('Meeting recap generation returned no text');

    const base = config.isDevelopment
      ? config.feDevBaseUrl || config.frontendUrl
      : config.frontendUrl;
    const link = new URL(
      `/${encodeURIComponent(
        organization.slug,
      )}/projects/${projectId}/redesign`,
      base,
    );
    link.searchParams.set('tab', 'messages');
    link.searchParams.set('meetingCapture', captureId);
    const project = access.project.title;
    const tasks = drafts.map(({ title }) => title);
    const text = [
      `Meeting recap for ${project}`,
      summary,
      tasks.length
        ? `Action items\n${tasks.map((title) => `- ${title}`).join('\n')}`
        : needsParts
          ? 'Generate task drafts from the transcript parts.'
          : 'No action items to review.',
      `Review action items\n${link.href}`,
    ].join('\n\n');
    const html = [
      `<h1>Meeting recap for ${escapeExpression(project)}</h1>`,
      `<p>${escapeExpression(summary)}</p>`,
      tasks.length
        ? `<h2>Action items</h2><ul>${tasks
            .map((title) => `<li>${escapeExpression(title)}</li>`)
            .join('')}</ul>`
        : needsParts
          ? '<p>Generate task drafts from the transcript parts.</p>'
          : '<p>No action items to review.</p>',
      `<p><a href="${escapeExpression(link.href)}">Review action items</a></p>`,
    ].join('');

    await permission();
    await this.mailing.sendMeetingRecap({
      to: user.email,
      subject: 'Your Tailpoint meeting recap',
      messageId: `<meeting-recap-${captureId}@${link.hostname}>`,
      text,
      html,
    });
    return true;
  }
}
