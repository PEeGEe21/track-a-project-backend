import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { Project } from './Project';

@Entity('project_meeting_notetakers')
@Index('IDX_meeting_notetaker_pending', [
  'organization_id',
  'project_id',
  'imported_at',
  'created_at',
])
@Index('IDX_meeting_notetaker_auto_import', [
  'imported_at',
  'auto_import_failed_at',
  'auto_import_checked_at',
])
@Index('IDX_meeting_recap_email_due', [
  'recap_email_sent_at',
  'recap_email_next_at',
])
export class ProjectMeetingNotetaker {
  @PrimaryColumn({ type: 'uuid' })
  bot_id: string;

  @Column({ type: 'uuid' })
  organization_id: string;

  @Column()
  project_id: number;

  @ManyToOne(() => Project, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'project_id' })
  project: Project;

  @Column({ type: 'bigint' })
  requested_by_id: number;

  @Column({ type: 'datetime', nullable: true })
  imported_at: Date | null;

  @Column({ type: 'uuid', nullable: true })
  capture_id: string | null;

  @Column({ type: 'datetime', precision: 6, nullable: true })
  import_started_at: Date | null;

  @Column({ type: 'datetime', precision: 6, nullable: true })
  auto_import_checked_at: Date | null;

  @Column({ type: 'datetime', nullable: true })
  auto_import_failed_at: Date | null;

  @Column({ type: 'datetime', precision: 6, nullable: true })
  recap_email_next_at: Date | null;

  @Column({ type: 'datetime', nullable: true })
  recap_email_sent_at: Date | null;

  @CreateDateColumn({ type: 'datetime', precision: 6 })
  created_at: Date;
}
