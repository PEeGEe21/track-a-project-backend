import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

export class ReviewCommentTaskDraftDto {
  @IsIn(['create', 'link', 'dismiss'])
  action: 'create' | 'link' | 'dismiss';

  @ValidateIf((dto) => dto.action === 'link')
  @IsInt()
  @Min(1)
  taskId?: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;
}
