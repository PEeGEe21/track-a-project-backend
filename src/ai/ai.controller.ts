import {
  Body,
  Controller,
  Headers,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Get,
  Post,
  DefaultValuePipe,
  ParseBoolPipe,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiQuery } from '@nestjs/swagger';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { OrganizationAccessGuard } from 'src/common/guards/organization_access.guard';
import { RequireCapability } from 'src/entitlements/decorators/require-capability.decorator';
import { CapabilityGuard } from 'src/entitlements/guards/capability.guard';
import { CapabilityKey } from 'src/entitlements/capability-catalog';
import { AiAssistanceService } from './ai-assistance.service';
import { CreateAiAssistanceDto } from './dto/create-ai-assistance.dto';
import { ReviewIntakeSuggestionDto } from './dto/review-intake-suggestion.dto';
import { IntakeAiSuggestionsService } from './intake-ai-suggestions.service';
import { ApplyIntakeSuggestionDto } from './dto/apply-intake-suggestion.dto';
import {
  CreateSelectedTaskDraftsDto,
  ReviewCommentTaskDraftDto,
} from './dto/review-comment-task-draft.dto';
import { CommentTaskCaptureService } from './comment-task-capture.service';
import { ImportMeetingTranscriptDto } from './dto/import-meeting-transcript.dto';
import {
  ImportNotetakerDraftsDto,
  SendMeetingNotetakerDto,
} from './dto/send-meeting-notetaker.dto';
@Controller('ai')
@UseGuards(JwtAuthGuard, OrganizationAccessGuard, CapabilityGuard)
@RequireCapability(CapabilityKey.AI_ASSISTANCE)
export class AiController {
  constructor(
    private ai: AiAssistanceService,
    private intakeSuggestions: IntakeAiSuggestionsService,
    private commentCapture: CommentTaskCaptureService,
  ) {}

  @ApiQuery({
    name: 'captureId',
    required: false,
    schema: { type: 'string', format: 'uuid' },
  })
  @Get([
    'projects/:projectId/task-drafts',
    'projects/:projectId/comment-task-drafts',
  ])
  listTaskDrafts(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Query('captureId', new ParseUUIDPipe({ optional: true }))
    captureId?: string,
  ) {
    return this.commentCapture.list(
      req.user,
      organizationId,
      projectId,
      req.route.path.endsWith('/comment-task-drafts') ? 'comment' : undefined,
      captureId,
    );
  }

  @Post('projects/:projectId/comments/:commentId/task-drafts')
  generateCommentTaskDrafts(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('commentId', ParseUUIDPipe) commentId: string,
  ) {
    return this.commentCapture.generate(
      req.user,
      organizationId,
      projectId,
      commentId,
    );
  }

  @Get('projects/:projectId/meeting-transcripts')
  listMeetingCaptures(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
  ) {
    return this.commentCapture.listMeetingCaptures(
      req.user,
      organizationId,
      projectId,
    );
  }

  @ApiQuery({
    name: 'mine',
    required: false,
    schema: { type: 'boolean', default: false },
  })
  @ApiQuery({
    name: 'before',
    required: false,
    schema: { type: 'string', format: 'uuid' },
  })
  @Get('projects/:projectId/meeting-history')
  listMeetingHistory(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Query('mine', new DefaultValuePipe(false), ParseBoolPipe) mine: boolean,
    @Query('before', new ParseUUIDPipe({ optional: true })) before?: string,
  ) {
    return this.commentCapture.listMeetingHistory(
      req.user,
      organizationId,
      projectId,
      mine,
      before,
    );
  }

  @Get('projects/:projectId/meeting-transcripts/:captureId')
  getMeetingCaptureTranscript(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('captureId', ParseUUIDPipe) captureId: string,
  ) {
    return this.commentCapture.getMeetingCaptureTranscript(
      req.user,
      organizationId,
      projectId,
      captureId,
    );
  }

  @Post('projects/:projectId/meeting-transcripts/:captureId/note')
  saveMeetingTranscriptNote(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('captureId', ParseUUIDPipe) captureId: string,
  ) {
    return this.commentCapture.saveMeetingTranscriptNote(
      req.user,
      organizationId,
      projectId,
      captureId,
    );
  }

  @Post(
    'projects/:projectId/meeting-transcripts/:captureId/parts/:part/task-drafts',
  )
  generateMeetingDraftPart(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('captureId', ParseUUIDPipe) captureId: string,
    @Param('part', ParseIntPipe) part: number,
  ) {
    return this.commentCapture.generateMeetingDraftPart(
      req.user,
      organizationId,
      projectId,
      captureId,
      part,
    );
  }

  @Post('projects/:projectId/meeting-transcripts/task-drafts')
  importMeetingTranscript(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Headers('x-google-meet-access-token') accessToken: string,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Body() dto: ImportMeetingTranscriptDto,
  ) {
    return this.commentCapture.importMeetingTranscript(
      req.user,
      organizationId,
      projectId,
      dto.resource,
      accessToken,
    );
  }

  @Get('projects/:projectId/meeting-notetaker')
  getPendingNotetaker(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
  ) {
    return this.commentCapture.getPendingNotetaker(
      req.user,
      organizationId,
      projectId,
    );
  }

  @Post('projects/:projectId/meeting-notetaker')
  sendMeetingNotetaker(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Body() dto: SendMeetingNotetakerDto,
  ) {
    return this.commentCapture.sendMeetingNotetaker(
      req.user,
      organizationId,
      projectId,
      dto.meetingUrl,
    );
  }

  @Post('projects/:projectId/meeting-notetaker/:botId/stop')
  stopMeetingNotetaker(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('botId', ParseUUIDPipe) botId: string,
  ) {
    return this.commentCapture.stopMeetingNotetaker(
      req.user,
      organizationId,
      projectId,
      botId,
    );
  }

  @Post('projects/:projectId/meeting-notetaker/:botId/task-drafts')
  importNotetakerDrafts(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('botId', ParseUUIDPipe) botId: string,
    @Body() dto: ImportNotetakerDraftsDto,
  ) {
    return this.commentCapture.importNotetakerDrafts(
      req.user,
      organizationId,
      projectId,
      botId,
      dto.receipt,
    );
  }

  @Post('projects/:projectId/recall-meetings/:botId/task-drafts')
  importRecallTranscript(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Headers('x-recall-api-key') apiKey: string,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('botId', ParseUUIDPipe) botId: string,
  ) {
    return this.commentCapture.importRecallTranscript(
      req.user,
      organizationId,
      projectId,
      botId,
      apiKey,
    );
  }

  @Get('projects/:projectId/task-drafts/assignees')
  listDraftAssignees(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
  ) {
    return this.commentCapture.listDraftAssignees(
      req.user,
      organizationId,
      projectId,
    );
  }

  @Post('projects/:projectId/task-drafts/create-selected')
  createSelectedDrafts(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Body() dto: CreateSelectedTaskDraftsDto,
  ) {
    return this.commentCapture.createSelectedDrafts(
      req.user,
      organizationId,
      projectId,
      dto,
    );
  }

  @Post([
    'projects/:projectId/task-drafts/:draftId/review',
    'projects/:projectId/comment-task-drafts/:draftId/review',
  ])
  reviewTaskDraft(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('draftId', ParseUUIDPipe) draftId: string,
    @Body() dto: ReviewCommentTaskDraftDto,
  ) {
    return this.commentCapture.review(
      req.user,
      organizationId,
      projectId,
      draftId,
      dto,
      req.route.path.endsWith('/comment-task-drafts/:draftId/review')
        ? 'comment'
        : undefined,
    );
  }

  @Get('projects/:projectId/intake/events/:eventId/suggestions')
  listIntakeSuggestions(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('eventId', ParseUUIDPipe) eventId: string,
  ) {
    return this.intakeSuggestions.listForEvent(
      req.user,
      organizationId,
      projectId,
      eventId,
    );
  }

  @Post('projects/:projectId/intake/events/:eventId/suggestions/generate')
  generateIntakeSuggestion(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('eventId', ParseUUIDPipe) eventId: string,
  ) {
    return this.intakeSuggestions.generate(
      req.user,
      organizationId,
      projectId,
      eventId,
    );
  }

  @Post('projects/:projectId/intake/suggestions/:suggestionId/dismiss')
  dismissIntakeSuggestion(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('suggestionId', ParseUUIDPipe) suggestionId: string,
    @Body() dto: ReviewIntakeSuggestionDto,
  ) {
    return this.intakeSuggestions.dismiss(
      req.user,
      organizationId,
      projectId,
      suggestionId,
      dto.note,
    );
  }

  @Post('projects/:projectId/intake/suggestions/:suggestionId/apply')
  applyIntakeSuggestion(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('suggestionId', ParseUUIDPipe) suggestionId: string,
    @Body() dto: ApplyIntakeSuggestionDto,
  ) {
    return this.intakeSuggestions.apply(
      req.user,
      organizationId,
      projectId,
      suggestionId,
      dto,
    );
  }

  @Post('projects/:projectId/draft-update') draftProjectUpdate(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
  ) {
    return this.ai.draftProjectUpdate(req.user, organizationId, projectId);
  }

  @Post('tasks/:taskId/summarize-thread') summarizeTaskThread(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('taskId', ParseIntPipe) taskId: number,
  ) {
    return this.ai.summarizeTaskThread(req.user, organizationId, taskId);
  }

  @Post('assist') assist(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Body() dto: CreateAiAssistanceDto,
  ) {
    return this.ai.assist(req.user, organizationId, dto);
  }
}
