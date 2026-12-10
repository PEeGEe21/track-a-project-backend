import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateTaskCapture1790300000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE task_captures (
        id varchar(36) NOT NULL PRIMARY KEY,
        organization_id varchar(36) NOT NULL,
        project_id int NOT NULL,
        source enum('comment','meeting_transcript') NOT NULL,
        source_record_id varchar(255) NOT NULL,
        idempotency_key varchar(255) NOT NULL,
        occurred_at datetime NOT NULL,
        created_at datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
        UNIQUE INDEX UQ_task_capture_delivery
          (organization_id, project_id, source, idempotency_key),
        INDEX IDX_task_capture_project_created (project_id, created_at),
        CONSTRAINT FK_task_capture_organization FOREIGN KEY (organization_id)
          REFERENCES organizations(id) ON DELETE CASCADE,
        CONSTRAINT FK_task_capture_project FOREIGN KEY (project_id)
          REFERENCES projects(id) ON DELETE CASCADE
      ) ENGINE=InnoDB
    `);

    await queryRunner.query(`
      CREATE TABLE task_capture_drafts (
        id varchar(36) NOT NULL PRIMARY KEY,
        capture_id varchar(36) NOT NULL,
        state enum('pending','created','linked','dismissed') NOT NULL DEFAULT 'pending',
        title varchar(255) NOT NULL,
        description text NULL,
        proposed_assignee_id bigint NULL,
        proposed_due_date date NULL,
        source_offset_seconds int UNSIGNED NULL,
        task_id int NULL,
        created_at datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
        updated_at datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
          ON UPDATE CURRENT_TIMESTAMP(6),
        INDEX IDX_task_capture_draft_state (capture_id, state),
        CONSTRAINT FK_task_capture_draft_capture FOREIGN KEY (capture_id)
          REFERENCES task_captures(id) ON DELETE CASCADE,
        CONSTRAINT FK_task_capture_draft_task FOREIGN KEY (task_id)
          REFERENCES tasks(id) ON DELETE SET NULL
      ) ENGINE=InnoDB
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE task_capture_drafts');
    await queryRunner.query('DROP TABLE task_captures');
  }
}
