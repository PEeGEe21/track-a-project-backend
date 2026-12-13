import { MigrationInterface, QueryRunner } from 'typeorm';

export class StoreMeetingCaptureTranscripts1790400000000
  implements MigrationInterface
{
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE task_captures ADD COLUMN transcript_entries json NULL',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE task_captures DROP COLUMN transcript_entries',
    );
  }
}
