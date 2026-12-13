import { MigrationInterface, QueryRunner } from 'typeorm';

export class AutomaticallyImportMeetingNotetakers1790600000000
  implements MigrationInterface
{
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE project_meeting_notetakers
        ADD COLUMN capture_id varchar(36) NULL,
        ADD COLUMN import_started_at datetime(6) NULL,
        ADD COLUMN auto_import_checked_at datetime(6) NULL,
        ADD COLUMN auto_import_failed_at datetime NULL,
        ADD INDEX IDX_meeting_notetaker_auto_import (imported_at, auto_import_failed_at, auto_import_checked_at)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE project_meeting_notetakers
        DROP INDEX IDX_meeting_notetaker_auto_import,
        DROP COLUMN auto_import_failed_at,
        DROP COLUMN auto_import_checked_at,
        DROP COLUMN import_started_at,
        DROP COLUMN capture_id
    `);
  }
}
