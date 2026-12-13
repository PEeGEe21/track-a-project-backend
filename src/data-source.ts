import 'dotenv/config';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { Post } from './typeorm/entities/Post';
import { Profile } from './typeorm/entities/Profile';
import { User } from './typeorm/entities/User';
import { Project } from './typeorm/entities/Project';
import { Task } from './typeorm/entities/Task';
import { Tag } from './typeorm/entities/Tag';
import { ProjectPeer } from './typeorm/entities/ProjectPeer';
import { Status } from './typeorm/entities/Status';
import { UserPeer } from './typeorm/entities/UserPeer';
import { Category } from './typeorm/entities/Category';
import { Note } from './typeorm/entities/Note';
import { ProjectComment } from './typeorm/entities/ProjectComment';
import { UserOrganization } from './typeorm/entities/UserOrganization';
import { OrganizationMenu } from './typeorm/entities/OrganizationMenu';
import { GlobalMenu } from './typeorm/entities/GlobalMenu';
import { Organization } from './typeorm/entities/Organization';
import { Document } from './typeorm/entities/Document';
import { Folder } from './typeorm/entities/Folder';
import { Resource } from './typeorm/entities/Resource';
import { Whiteboard } from './typeorm/entities/Whiteboard';
import { WhiteboardSnapshot } from './typeorm/entities/WhiteboardSnapshot';
import { Conversation } from './typeorm/entities/Conversation';
import { ConversationParticipant } from './typeorm/entities/ConversationParticipant';
import { Message } from './typeorm/entities/Message';
import { MessageReaction } from './typeorm/entities/MessageReaction';
import { MessageReadReceipt } from './typeorm/entities/MessageReadReceipt';
import { DocumentFile } from './typeorm/entities/DocumentFile';
import { ProjectActivity } from './typeorm/entities/ProjectActivity';
import { OrganizationInvitation } from './typeorm/entities/OrganizationInvitation';
import { UserPeerInvite } from './typeorm/entities/UserPeerInvite';
import { UserNotificationPreference } from './typeorm/entities/UserNotificationPreference';
import { Notification } from './typeorm/entities/Notification';
import { ProjectPeerInvite } from './typeorm/entities/ProjectPeerInvite';
import { Plan } from './typeorm/entities/Plan';
import { Price } from './typeorm/entities/Price';
import { Subscription } from './typeorm/entities/Subscription';
import { Invoice } from './typeorm/entities/Invoice';
import { MessageStar } from './typeorm/entities/MessageStar';
import { UserPushSubscription } from './typeorm/entities/UserPushSubscription';
import { ProjectIngestionSettings } from './typeorm/entities/ProjectIngestionSettings';
import { IngestedEvent } from './typeorm/entities/IngestedEvent';
import { TaskDeadlineReminder } from './typeorm/entities/TaskDeadlineReminder';
import { OrganizationSettings } from './typeorm/entities/OrganizationSettings';
import { ProjectStatusTemplate } from './typeorm/entities/ProjectStatusTemplate';
import { SavedTaskView } from './typeorm/entities/SavedTaskView';
import { TaskRecurrence } from './typeorm/entities/TaskRecurrence';
import { TaskRecurrenceOccurrence } from './typeorm/entities/TaskRecurrenceOccurrence';
import { ProjectUpdate } from './typeorm/entities/ProjectUpdate';
import { ProjectUpdateReference } from './typeorm/entities/ProjectUpdateReference';
import { Decision } from './typeorm/entities/Decision';
import { DecisionLink } from './typeorm/entities/DecisionLink';
import { DecisionHistory } from './typeorm/entities/DecisionHistory';
import { TaskComment } from './typeorm/entities/TaskComment';
import { TaskCommentReaction } from './typeorm/entities/TaskCommentReaction';
import { TaskCommentEdit } from './typeorm/entities/TaskCommentEdit';
import { WorkConversion } from './typeorm/entities/WorkConversion';
import { WorkflowTemplate } from './typeorm/entities/WorkflowTemplate';
import { WorkflowStep } from './typeorm/entities/WorkflowStep';
import { AiRequestAudit } from './typeorm/entities/AiRequestAudit';
import { DataLifecycleEvent } from './typeorm/entities/DataLifecycleEvent';
import { AuditLog } from './typeorm/entities/AuditLog';
import { AuditExport } from './typeorm/entities/AuditExport';
import { AuditRetentionPolicy } from './typeorm/entities/AuditRetentionPolicy';
import { AuditPurgeRun } from './typeorm/entities/AuditPurgeRun';
import { CustomFieldDefinition } from './typeorm/entities/CustomFieldDefinition';
import { CustomFieldOption } from './typeorm/entities/CustomFieldOption';
import { TaskCustomFieldValue } from './typeorm/entities/TaskCustomFieldValue';
import { ProjectWorkflow } from './typeorm/entities/ProjectWorkflow';
import { ProjectWorkflowVersion } from './typeorm/entities/ProjectWorkflowVersion';
import { ProjectWorkflowStatus } from './typeorm/entities/ProjectWorkflowStatus';
import { ProjectWorkflowTransition } from './typeorm/entities/ProjectWorkflowTransition';
import { TaskTransitionHistory } from './typeorm/entities/TaskTransitionHistory';
import { Milestone } from './typeorm/entities/Milestone';
import { MilestoneTask } from './typeorm/entities/MilestoneTask';
import { RequestForm } from './typeorm/entities/RequestForm';
import { RequestFormVersion } from './typeorm/entities/RequestFormVersion';
import { RequestFormField } from './typeorm/entities/RequestFormField';
import { RequestFormSubmission } from './typeorm/entities/RequestFormSubmission';
import { RequestFormSubmissionAttachment } from './typeorm/entities/RequestFormSubmissionAttachment';
import { ApprovalRequest } from './typeorm/entities/ApprovalRequest';
import { ApprovalReviewer } from './typeorm/entities/ApprovalReviewer';
import { ApprovalResponse } from './typeorm/entities/ApprovalResponse';
import { ReusableTemplate } from './typeorm/entities/ReusableTemplate';
import { ReusableTemplateVersion } from './typeorm/entities/ReusableTemplateVersion';
import { IntakeEvent } from './typeorm/entities/IntakeEvent';
import { IntakeEventAttempt } from './typeorm/entities/IntakeEventAttempt';
import { IntakeImportBatch } from './typeorm/entities/IntakeImportBatch';
import { IntakeImportRow } from './typeorm/entities/IntakeImportRow';
import { IntakeWebhookSource } from './typeorm/entities/IntakeWebhookSource';
import { IntakeEmailAddress } from './typeorm/entities/IntakeEmailAddress';
import { IntakeEmailAttachment } from './typeorm/entities/IntakeEmailAttachment';
import { IntakeAiSuggestion } from './typeorm/entities/IntakeAiSuggestion';
import { TaskCapture } from './typeorm/entities/TaskCapture';
import { ProjectMeetingNotetaker } from './typeorm/entities/ProjectMeetingNotetaker';
import { TaskCaptureDraft } from './typeorm/entities/TaskCaptureDraft';
import { AutomationActor } from './typeorm/entities/AutomationActor';
import { AutomationRule } from './typeorm/entities/AutomationRule';
import { AutomationRuleVersion } from './typeorm/entities/AutomationRuleVersion';
import { AutomationEvent } from './typeorm/entities/AutomationEvent';
import { AutomationRun } from './typeorm/entities/AutomationRun';
import { AutomationActionAttempt } from './typeorm/entities/AutomationActionAttempt';
import { TaskWatcher } from './typeorm/entities/TaskWatcher';
import { IntegrationEndpoint } from './typeorm/entities/IntegrationEndpoint';
import { IntegrationPublisherCheckpoint } from './typeorm/entities/IntegrationPublisherCheckpoint';
import { IntegrationDelivery } from './typeorm/entities/IntegrationDelivery';
import { IntegrationDeliveryAttempt } from './typeorm/entities/IntegrationDeliveryAttempt';
import { GithubConnection } from './typeorm/entities/GithubConnection';
import { GithubDelivery } from './typeorm/entities/GithubDelivery';
import { GithubArtifact } from './typeorm/entities/GithubArtifact';
import { GithubTaskLink } from './typeorm/entities/GithubTaskLink';
import { GithubLinkDiagnostic } from './typeorm/entities/GithubLinkDiagnostic';

export const AppDataSource = new DataSource({
  type: 'mysql',
  host: process.env.DATABASE_HOST,
  port: Number(process.env.DATABASE_PORT),
  username: process.env.DATABASE_USERNAME,
  password: process.env.DATABASE_PASSWORD,
  database: process.env.DATABASE_NAME,
  ssl: { rejectUnauthorized: false },
  synchronize: false, // or true for local dev
  migrations: [
    join(__dirname, 'migrations', '*.js'),
    join(__dirname, 'migrations', '*.ts'),
  ],
  entities: [
    User,
    Profile,
    Post,
    Project,
    Task,
    Tag,
    ProjectPeer,
    Status,
    UserPeer,
    UserPeerInvite,
    Category,
    Note,
    ProjectComment,
    ProjectPeerInvite,
    ProjectActivity,
    Document,
    Resource,
    Whiteboard,
    WhiteboardSnapshot,
    Conversation,
    ConversationParticipant,
    Message,
    MessageReaction,
    MessageReadReceipt,
    DocumentFile,
    Folder,
    UserOrganization,
    OrganizationMenu,
    GlobalMenu,
    Organization,
    OrganizationInvitation,
    Notification,
    UserNotificationPreference,
    Plan,
    Price,
    Subscription,
    Invoice,
    MessageStar,
    UserPushSubscription,
    ProjectIngestionSettings,
    IngestedEvent,
    TaskDeadlineReminder,
    OrganizationSettings,
    ProjectStatusTemplate,
    SavedTaskView,
    TaskRecurrence,
    TaskRecurrenceOccurrence,
    ProjectUpdate,
    ProjectUpdateReference,
    Decision,
    DecisionLink,
    DecisionHistory,
    TaskComment,
    TaskCommentReaction,
    TaskCommentEdit,
    WorkConversion,
    WorkflowTemplate,
    WorkflowStep,
    AiRequestAudit,
    DataLifecycleEvent,
    AuditLog,
    AuditExport,
    AuditRetentionPolicy,
    AuditPurgeRun,
    CustomFieldDefinition,
    CustomFieldOption,
    TaskCustomFieldValue,
    ProjectWorkflow,
    ProjectWorkflowVersion,
    ProjectWorkflowStatus,
    ProjectWorkflowTransition,
    TaskTransitionHistory,
    Milestone,
    MilestoneTask,
    RequestForm,
    RequestFormVersion,
    RequestFormField,
    RequestFormSubmission,
    RequestFormSubmissionAttachment,
    ApprovalRequest,
    ApprovalReviewer,
    ApprovalResponse,
    ReusableTemplate,
    ReusableTemplateVersion,
    IntakeEvent,
    IntakeEventAttempt,
    IntakeImportBatch,
    IntakeImportRow,
    IntakeWebhookSource,
    IntakeEmailAddress,
    IntakeEmailAttachment,
    IntakeAiSuggestion,
    TaskCapture,
    TaskCaptureDraft,
    ProjectMeetingNotetaker,
    AutomationActor,
    AutomationRule,
    AutomationRuleVersion,
    AutomationEvent,
    AutomationRun,
    AutomationActionAttempt,
    TaskWatcher,
    IntegrationEndpoint,
    IntegrationPublisherCheckpoint,
    IntegrationDelivery,
    IntegrationDeliveryAttempt,
    GithubConnection,
    GithubDelivery,
    GithubArtifact,
    GithubTaskLink,
    GithubLinkDiagnostic,
  ],
  migrationsTransactionMode: 'each',
});
