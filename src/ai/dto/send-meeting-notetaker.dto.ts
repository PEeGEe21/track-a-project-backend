import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Equals, IsOptional, IsString, Matches } from 'class-validator';
import { Transform } from 'class-transformer';

export class SendMeetingNotetakerDto {
  @ApiProperty({
    format: 'uri',
    example: 'https://meet.google.com/abc-defg-hij',
  })
  @IsString()
  @Matches(/^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/)
  meetingUrl: string;

  @ApiProperty({
    type: Boolean,
    description: 'Must be true to confirm participants were informed.',
  })
  @Transform(({ obj }) => obj.participantsInformed === true)
  @Equals(true)
  participantsInformed: boolean;
}

export class ImportNotetakerDraftsDto {
  @ApiPropertyOptional({
    description:
      'Receipt for a notetaker sent before project sessions were saved.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  receipt?: string;
}
