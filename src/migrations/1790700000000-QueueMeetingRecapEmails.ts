import { MigrationInterface, QueryRunner } from 'typeorm';

export class QueueMeetingRecapEmails1790700000000
  implements MigrationInterface
{
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE project_meeting_notetakers
        ADD COLUMN recap_email_next_at datetime(6) NULL,
        ADD COLUMN recap_email_sent_at datetime NULL,
        ADD INDEX IDX_meeting_recap_email_due (recap_email_sent_at, recap_email_next_at)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE project_meeting_notetakers
        DROP INDEX IDX_meeting_recap_email_due,
        DROP COLUMN recap_email_sent_at,
        DROP COLUMN recap_email_next_at
    `);
  }
}
