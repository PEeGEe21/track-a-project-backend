import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  Min,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
} from 'class-validator';

export class CreateStatusDto {
  @IsString()
  title: string;

  @IsString()
  description: string;

  @IsNotEmpty()
  projectId: number;

  @IsOptional()
  @IsString()
  color?: string;

  @IsOptional()
  @IsInt()
  tabId?: number;

  @IsOptional()
  @IsBoolean()
  isTerminal?: boolean;
}

export class UpdateStatusDto {
  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  color?: string;

  @IsOptional()
  @IsInt()
  tabId?: number;

  @IsOptional()
  @IsBoolean()
  isTerminal?: boolean;
}

export class ReorderStatusesDto {
  @ApiProperty({
    description: 'All project status IDs in their desired board order.',
    type: 'array',
    items: { type: 'integer', minimum: 1 },
    minItems: 1,
    uniqueItems: true,
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  statusIds: number[];
}
