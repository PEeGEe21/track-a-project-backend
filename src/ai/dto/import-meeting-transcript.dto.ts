import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength } from 'class-validator';

export class ImportMeetingTranscriptDto {
  @ApiProperty({
    maxLength: 255,
    example: 'conferenceRecords/RECORD_ID/transcripts/TRANSCRIPT_ID',
  })
  @IsString()
  @MaxLength(255)
  @Matches(/^conferenceRecords\/[A-Za-z0-9_-]+\/transcripts\/[A-Za-z0-9_-]+$/)
  resource: string;
}
