import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Organization } from './Organization';
import { Project } from './Project';

export const TASK_CAPTURE_SOURCES = ['comment', 'meeting_transcript'] as const;
export type TaskCaptureSource = (typeof TASK_CAPTURE_SOURCES)[number];

export type CapturedTranscriptEntry = {
  text: string;
  startTime?: string;
  speakerName?: string;
};

@Entity('task_captures')
@Index(
  'UQ_task_capture_delivery',
  ['organization_id', 'project_id', 'source', 'idempotency_key'],
  { unique: true },
)
@Index('IDX_task_capture_project_created', ['project_id', 'created_at'])
@Index('IDX_task_capture_meeting_history', [
  'organization_id',
  'project_id',
  'source',
  'occurred_at',
  'id',
])
export class TaskCapture {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  organization_id: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization: Organization;

  @Column({ type: 'int' })
  project_id: number;

  @ManyToOne(() => Project, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'project_id' })
  project: Project;

  @Column({ type: 'enum', enum: TASK_CAPTURE_SOURCES })
  source: TaskCaptureSource;

  @Column({ length: 255 })
  source_record_id: string;

  @Column({ length: 255 })
  idempotency_key: string;

  @Column({ type: 'datetime' })
  occurred_at: Date;

  @Column({ type: 'bigint', nullable: true, select: false })
  imported_by_id: number | null;

  @Column({ type: 'json', nullable: true, select: false })
  transcript_entries: CapturedTranscriptEntry[] | null;

  // NULL denotes a legacy capture whose drafts were generated during import.
  @Column({ type: 'json', nullable: true, select: false })
  completed_transcript_parts: number[] | null;

  @CreateDateColumn({ type: 'datetime', precision: 6 })
  created_at: Date;
}
