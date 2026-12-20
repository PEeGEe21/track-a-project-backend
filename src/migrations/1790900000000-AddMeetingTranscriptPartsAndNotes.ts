import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddMeetingTranscriptPartsAndNotes1790900000000
  implements MigrationInterface
{
  name = 'AddMeetingTranscriptPartsAndNotes1790900000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE `task_captures` ADD COLUMN `completed_transcript_parts` json NULL',
    );
    await queryRunner.query(
      'ALTER TABLE `notes` MODIFY COLUMN `note` mediumtext NOT NULL, ADD COLUMN `meeting_capture_id` varchar(36) NULL, ADD UNIQUE INDEX `UQ_note_meeting_owner` (`meeting_capture_id`, `user_id`), ADD CONSTRAINT `FK_note_meeting_capture` FOREIGN KEY (`meeting_capture_id`) REFERENCES `task_captures` (`id`) ON DELETE SET NULL',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const [longNote] = await queryRunner.query(
      'SELECT 1 FROM `notes` WHERE CHAR_LENGTH(`note`) > 255 LIMIT 1',
    );
    if (longNote) {
      throw new Error(
        'Export long notes before reverting meeting transcript storage',
      );
    }
    await queryRunner.query(
      'ALTER TABLE `notes` DROP FOREIGN KEY `FK_note_meeting_capture`, DROP INDEX `UQ_note_meeting_owner`, DROP COLUMN `meeting_capture_id`, MODIFY COLUMN `note` varchar(255) NOT NULL',
    );
    await queryRunner.query(
      'ALTER TABLE `task_captures` DROP COLUMN `completed_transcript_parts`',
    );
  }
}
