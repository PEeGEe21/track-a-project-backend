import { MigrationInterface, QueryRunner } from 'typeorm';

export class StoreProjectMeetingNotetakers1790500000000
  implements MigrationInterface
{
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE project_meeting_notetakers (
        bot_id varchar(36) NOT NULL PRIMARY KEY,
        organization_id varchar(36) NOT NULL,
        project_id int NOT NULL,
        requested_by_id bigint NOT NULL,
        imported_at datetime NULL,
        created_at datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
        INDEX IDX_meeting_notetaker_pending (organization_id, project_id, imported_at, created_at),
        CONSTRAINT FK_meeting_notetaker_project FOREIGN KEY (project_id)
          REFERENCES projects(id) ON DELETE CASCADE
      ) ENGINE=InnoDB
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE project_meeting_notetakers');
  }
}
