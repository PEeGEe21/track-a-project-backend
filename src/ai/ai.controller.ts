import {
  Body,
  Controller,
  Headers,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Get,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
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
import { ReviewCommentTaskDraftDto } from './dto/review-comment-task-draft.dto';
import { CommentTaskCaptureService } from './comment-task-capture.service';
@Controller('ai')
@UseGuards(JwtAuthGuard, OrganizationAccessGuard, CapabilityGuard)
@RequireCapability(CapabilityKey.AI_ASSISTANCE)
export class AiController {
  constructor(
    private ai: AiAssistanceService,
    private intakeSuggestions: IntakeAiSuggestionsService,
    private commentCapture: CommentTaskCaptureService,
  ) {}

  @Get('projects/:projectId/comment-task-drafts')
  listCommentTaskDrafts(
    @Req() req: any,
    @Headers('x-organization-id') organizationId: string,
    @Param('projectId', ParseIntPipe) projectId: number,
  ) {
    return this.commentCapture.list(req.user, organizationId, projectId);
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

  @Post('projects/:projectId/comment-task-drafts/:draftId/review')
  reviewCommentTaskDraft(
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
