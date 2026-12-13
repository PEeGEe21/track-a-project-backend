import { MigrationInterface, QueryRunner } from 'typeorm';

export class TrackMeetingCaptureImporter1790800000000
  implements MigrationInterface
{
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE task_captures
        ADD COLUMN imported_by_id bigint NULL,
        ADD INDEX IDX_task_capture_meeting_history (organization_id, project_id, source, occurred_at, id)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE task_captures
        DROP INDEX IDX_task_capture_meeting_history,
        DROP COLUMN imported_by_id
    `);
  }
}
