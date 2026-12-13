import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

class TaskDraftDetailsDto {
  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  title?: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Matches(/^[1-9]\d{0,18}$/)
  assigneeId?: string | null;

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  dueDate?: string | null;
}

export class ReviewCommentTaskDraftDto extends TaskDraftDetailsDto {
  @ApiProperty({ enum: ['create', 'link', 'dismiss'] })
  @IsIn(['create', 'link', 'dismiss'])
  action: 'create' | 'link' | 'dismiss';

  @ApiPropertyOptional({
    minimum: 1,
    description: 'Required when linking an existing task.',
  })
  @ValidateIf((dto) => dto.action === 'link')
  @IsInt()
  @Min(1)
  taskId?: number;
}

class SelectedTaskDraftDto extends TaskDraftDetailsDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  draftId: string;
}

export class CreateSelectedTaskDraftsDto {
  @ApiProperty({ type: [SelectedTaskDraftDto], minItems: 1, maxItems: 100 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique((item: SelectedTaskDraftDto) => item?.draftId)
  @ValidateNested({ each: true })
  @Type(() => SelectedTaskDraftDto)
  drafts: SelectedTaskDraftDto[];
}
