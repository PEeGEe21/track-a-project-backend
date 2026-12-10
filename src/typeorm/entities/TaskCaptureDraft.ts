import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Task } from './Task';
import { TaskCapture } from './TaskCapture';

export const TASK_CAPTURE_DRAFT_STATES = [
  'pending',
  'created',
  'linked',
  'dismissed',
] as const;
export type TaskCaptureDraftState = (typeof TASK_CAPTURE_DRAFT_STATES)[number];

@Entity('task_capture_drafts')
@Index('IDX_task_capture_draft_state', ['capture_id', 'state'])
export class TaskCaptureDraft {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  capture_id: string;

  @ManyToOne(() => TaskCapture, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'capture_id' })
  capture: TaskCapture;

  @Column({ type: 'enum', enum: TASK_CAPTURE_DRAFT_STATES, default: 'pending' })
  state: TaskCaptureDraftState;

  @Column({ length: 255 })
  title: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ type: 'bigint', nullable: true })
  proposed_assignee_id: string | null;

  @Column({ type: 'date', nullable: true })
  proposed_due_date: string | null;

  @Column({ type: 'int', unsigned: true, nullable: true })
  source_offset_seconds: number | null;

  @Column({ type: 'int', nullable: true })
  task_id: number | null;

  @ManyToOne(() => Task, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'task_id' })
  task: Task | null;

  @CreateDateColumn({ type: 'datetime', precision: 6 })
  created_at: Date;

  @UpdateDateColumn({ type: 'datetime', precision: 6 })
  updated_at: Date;
}
