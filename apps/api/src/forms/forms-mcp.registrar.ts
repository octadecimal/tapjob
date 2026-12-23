import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  callerFormPauseReasonSchema,
  formAttemptIdSchema,
  formOrdinaryFieldNameSchema,
  openingsFilterValueSchema,
  operationKeySchema,
  recordIdSchema,
  snapshotIdSchema,
  type FormAttemptView,
  type McpScope,
} from '@tapjob/shared';
import { z } from 'zod';
import { AnswerMcpHandlers } from '../answers/index.js';
import {
  McpError,
  McpGuidanceService,
  McpToolRegistry,
  type McpToolExecutionContext,
} from '../mcp/index.js';
import { OpeningsService } from '../openings/index.js';
import { ProfileService } from '../profile/index.js';
import { FormAttemptService } from './form-attempt.service.js';
import { FormAttemptError } from './forms.types.js';

const safeIdentifierSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);

function mapServiceErrorToMcpError(error: unknown): never {
  if (error instanceof McpError) {
    throw error;
  }
  if (error instanceof FormAttemptError) {
    const code =
      error.code === 'FORBIDDEN' || error.code === 'WEB_APPROVAL_REQUIRED'
        ? 'FORBIDDEN'
        : error.code === 'NOT_FOUND'
          ? 'NOT_FOUND'
          : 'INVALID_REQUEST';
    throw new McpError(code, `[${error.code}] ${error.message}`, {
      httpStatus: error.httpStatus,
    });
  }
  if (error instanceof Error) {
    throw new McpError('INVALID_REQUEST', error.message);
  }
  throw new McpError('INVALID_REQUEST', 'Unexpected error executing Tapjob MCP tool.');
}

function summarizeAttemptForMcp(view: FormAttemptView): Record<string, unknown> {
  // Never emit raw one-off answer text or raw PDF byte payloads in MCP tool outputs.
  return {
    attemptId: view.attemptId,
    recordId: view.recordId,
    recordRevision: view.recordRevision,
    recordStatus: view.recordStatus,
    snapshotId: view.snapshotId,
    snapshotVersion: view.snapshotVersion,
    postingId: view.postingId,
    postingVersion: view.postingVersion,
    postingRevision: view.postingRevision,
    title: view.title,
    employer: view.employer,
    destinationUrl: view.destinationUrl,
    formUrl: view.formUrl,
    status: view.status,
    attemptRef: view.attemptRef,
    receiptId: view.receiptId,
    expiresAt: view.expiresAt,
    pauseReason: view.pauseReason,
    pauseMessage: view.pauseMessage,
    missingQuestionPrompt: view.missingQuestionPrompt,
    copyablePrompt: view.copyablePrompt,
    pdfPlan: view.pdfPlan,
    review:
      view.review !== null
        ? {
            verifiedAt: view.review.verifiedAt,
            contentHash: view.review.contentHash,
            postingStillCurrent: view.review.postingStillCurrent,
            fieldsMatched: view.review.fieldsMatched,
            mismatchedFields: view.review.mismatchedFields,
            exactPdfBytesMatched: view.review.exactPdfBytesMatched,
            filenameMatched: view.review.filenameMatched,
            oneOffFieldNames: view.review.oneOffFieldNames,
            fileSummary: view.review.fileSummary,
            pinnedProfileRevision: view.review.pinnedProfileRevision,
            pinnedResumeId: view.review.pinnedResumeId,
            pinnedResumeSha256: view.review.pinnedResumeSha256,
            pinnedAnswerRevisions: view.review.pinnedAnswerRevisions,
          }
        : null,
    supersedesAttemptId: view.supersedesAttemptId,
    canResume: view.canResume,
    canRestart: view.canRestart,
    canCancel: view.canCancel,
    webReviewPath: `/applications/${view.recordId}/review`,
    requiresWebApproval: true,
    simulatedOnly: true,
    authorizesCompletion: false,
    outboundDeliverySent: false,
  };
}

/**
 * Registers Slice 9's owner-scoped profile, openings, saved-answer, and controlled
 * form-handoff MCP tools onto Slice 6's authenticated McpToolRegistry.
 *
 * Security invariants:
 * - No MCP tool can supply consent or mark a simulation complete (web-only in Tapjob).
 * - Every mutating tool requires current centrally maintained guidance to have been read.
 * - Every async tool re-checks active grant, active account, required scopes, and live
 *   guidance version immediately after any await before committing or releasing data.
 * - Raw PDF bytes and raw one-off answer text are never returned in MCP logs/outputs.
 */
@Injectable()
export class FormsMcpRegistrar implements OnModuleInit {
  public constructor(
    @Inject(McpToolRegistry)
    private readonly registry: McpToolRegistry,
    @Inject(McpGuidanceService)
    private readonly guidance: McpGuidanceService,
    @Inject(ProfileService)
    private readonly profiles: ProfileService,
    @Inject(OpeningsService)
    private readonly openings: OpeningsService,
    @Inject(AnswerMcpHandlers)
    private readonly answerHandlers: AnswerMcpHandlers,
    @Inject(FormAttemptService)
    private readonly forms: FormAttemptService,
  ) {}

  public onModuleInit(): void {
    this.registerProfileTools();
    this.registerOpeningsTools();
    this.registerAnswerTools();
    this.registerFormAttemptTools();
  }

  private assertFreshExecution(
    context: McpToolExecutionContext,
    requiredScopes: readonly McpScope[],
    requireCurrentGuidance: boolean,
  ): void {
    context.assertFreshActiveGrant();
    const scopeSet = new Set<string>(context.scopes);
    const missing = requiredScopes.filter((scope) => !scopeSet.has(scope));
    if (missing.length > 0) {
      throw new McpError(
        'INSUFFICIENT_SCOPE',
        `Connection is missing required scope(s): ${missing.join(', ')}.`,
        { requiredScopes: missing },
      );
    }
    if (requireCurrentGuidance) {
      const liveGuidance = this.guidance.getCurrentGuidance();
      if (context.guidanceReadVersion !== liveGuidance.version) {
        throw new McpError(
          'PREREQUISITE_FAILED',
          `Current Tapjob guidance (v${String(liveGuidance.version)}) must be read via tapjob_get_guidance before mutating state.`,
        );
      }
    }
  }

  private registerProfileTools(): void {
    if (this.registry.getTool('tapjob_get_profile') !== undefined) {
      return;
    }

    this.registry.registerTool({
      name: 'tapjob_get_profile',
      title: 'Read Participant Profile Metadata',
      description:
        'Reads the authenticated participant’s saved profile preferences and résumé metadata (never raw PDF bytes).',
      requiredScopes: ['tapjob:account:read'],
      inputShape: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      handler: (_input, context) => {
        try {
          this.assertFreshExecution(context, ['tapjob:account:read'], false);
          const profile = this.profiles.readScopedProfile({
            actor: context.participant,
            targetParticipantId: context.participant.participantId,
            purpose: 'form_preparation',
          });
          context.recordAuthenticatedReadback();
          return {
            summaryText:
              profile === null
                ? 'Participant has not created a Tapjob profile yet.'
                : `Loaded Tapjob profile revision ${String(profile.revision)} for ${profile.firstName || context.participant.participantId}.`,
            data: {
              profile,
              hasRawPdfBytes: false,
            },
          };
        } catch (error) {
          mapServiceErrorToMcpError(error);
        }
      },
    });
  }

  private registerOpeningsTools(): void {
    if (this.registry.getTool('tapjob_search_openings') === undefined) {
      this.registry.registerTool({
        name: 'tapjob_search_openings',
        title: 'Search Controlled Openings',
        description:
          'Searches the controlled synthetic catalog against the participant’s saved profile and saves matching openings. Saving grants no permission to apply.',
        requiredScopes: ['tapjob:account:read', 'tapjob:records:write'],
        requireCurrentGuidanceRead: true,
        inputShape: {
          operationKey: operationKeySchema,
          candidatePostingIds: z.array(safeIdentifierSchema).max(20).optional(),
          candidateUrls: z.array(z.string().trim().min(1).max(2048)).max(20).optional(),
          allowStaleDiscovery: z.boolean().optional(),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
        },
        handler: (input, context) => {
          try {
            this.assertFreshExecution(
              context,
              ['tapjob:account:read', 'tapjob:records:write'],
              true,
            );
            const result = this.openings.searchAndSaveOpenings(context.participant, {
              operationKey: input.operationKey,
              ...(input.candidatePostingIds !== undefined
                ? { candidatePostingIds: input.candidatePostingIds }
                : {}),
              ...(input.candidateUrls !== undefined
                ? { candidateUrls: input.candidateUrls }
                : {}),
              ...(input.allowStaleDiscovery !== undefined
                ? { allowStaleDiscovery: input.allowStaleDiscovery }
                : {}),
            });
            context.recordAuthenticatedReadback();
            return {
              summaryText: `Saved ${String(result.saved.length)} controlled opening(s) (${String(result.counts.ready)} ready, ${String(result.counts.checkFirst)} check first). Saving grants no permission to apply.`,
              data: {
                ...result,
                authorizesApplication: false,
              },
            };
          } catch (error) {
            mapServiceErrorToMcpError(error);
          }
        },
      });
    }

    if (this.registry.getTool('tapjob_list_openings') === undefined) {
      this.registry.registerTool({
        name: 'tapjob_list_openings',
        title: 'List Saved Openings',
        description: 'Lists the authenticated participant’s saved controlled openings.',
        requiredScopes: ['tapjob:account:read'],
        inputShape: {
          filter: openingsFilterValueSchema.optional(),
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
        handler: (input, context) => {
          try {
            this.assertFreshExecution(context, ['tapjob:account:read'], false);
            const list = this.openings.listOpenings(context.participant, input.filter ?? 'all');
            context.recordAuthenticatedReadback();
            return {
              summaryText: `Found ${String(list.openings.length)} opening(s) (${String(list.readyCount)} ready, ${String(list.checkFirstCount)} check first).`,
              data: { ...list },
            };
          } catch (error) {
            mapServiceErrorToMcpError(error);
          }
        },
      });
    }

    if (this.registry.getTool('tapjob_get_reviewed_snapshot') === undefined) {
      this.registry.registerTool({
        name: 'tapjob_get_reviewed_snapshot',
        title: 'Read Verified Ready-Set Snapshot',
        description:
          'Loads and re-verifies a locked ready-set snapshot for handoff against current profile, postings, and hard rules. Does not authorize simulation completion.',
        requiredScopes: ['tapjob:account:read'],
        inputShape: {
          snapshotId: snapshotIdSchema,
          expectedVersion: z.number().int().positive(),
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
        handler: (input, context) => {
          try {
            this.assertFreshExecution(context, ['tapjob:account:read'], false);
            const snapshot = this.openings.getReviewedSnapshotForHandoff(
              context.participant,
              input.snapshotId,
              input.expectedVersion,
            );
            context.recordAuthenticatedReadback();
            return {
              summaryText: `Verified reviewed snapshot ${snapshot.id} v${String(snapshot.version)} with ${String(snapshot.includedCount)} included opening(s).`,
              data: {
                snapshot,
                authorizesCompletion: false,
                authorizesSimulation: false,
              },
            };
          } catch (error) {
            mapServiceErrorToMcpError(error);
          }
        },
      });
    }
  }

  private registerAnswerTools(): void {
    if (this.registry.getTool('tapjob_list_saved_answers') === undefined) {
      this.registry.registerTool({
        name: 'tapjob_list_saved_answers',
        title: 'List Saved Ordinary Answers',
        description:
          'Lists the participant’s saved ordinary application answers. Editing and deleting saved answers remain web-only in Tapjob.',
        requiredScopes: ['tapjob:account:read'],
        inputShape: {},
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
        handler: (_input, context) => {
          try {
            this.assertFreshExecution(context, ['tapjob:account:read'], false);
            const result = this.answerHandlers.listSavedAnswers(context.participant, ['answers:read']);
            context.recordAuthenticatedReadback();
            return {
              summaryText: `Loaded ${String(result.answers.length)} saved answer(s).`,
              data: { ...result },
            };
          } catch (error) {
            mapServiceErrorToMcpError(error);
          }
        },
      });
    }

    if (this.registry.getTool('tapjob_resolve_form_question') === undefined) {
      this.registry.registerTool({
        name: 'tapjob_resolve_form_question',
        title: 'Resolve Form Question Against Saved Answers',
        description:
          'Checks whether an ordinary application form question matches a saved answer, asks for clarification on ambiguity/change, or rejects sensitive questions.',
        requiredScopes: ['tapjob:account:read'],
        inputShape: {
          question: z.string().trim().min(1).max(300),
          meaningKey: z
            .enum([
              'saturday_availability',
              'start_date',
              'reliable_transportation',
              'referral_source',
              'lifting_50_lbs',
            ])
            .optional(),
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
        handler: (input, context) => {
          try {
            this.assertFreshExecution(context, ['tapjob:account:read'], false);
            const result = this.answerHandlers.resolveAnswer(
              context.participant,
              {
                question: input.question,
                ...(input.meaningKey !== undefined ? { meaningKey: input.meaningKey } : {}),
              },
              ['answers:read'],
            );
            context.recordAuthenticatedReadback();
            return {
              summaryText:
                result.outcome === 'reused'
                  ? `Reused saved answer for "${result.canonicalQuestion}".`
                  : `Question requires participant input (${result.outcome}).`,
              data: { ...result },
            };
          } catch (error) {
            mapServiceErrorToMcpError(error);
          }
        },
      });
    }

    if (this.registry.getTool('tapjob_submit_form_answer') === undefined) {
      this.registry.registerTool({
        name: 'tapjob_submit_form_answer',
        title: 'Submit Ordinary Form Answer',
        description:
          'Saves an ordinary answer or accepts a one-off opt-out answer strictly in memory for an active attempt without storing it in SQLite. Editing/deleting stays web-only.',
        requiredScopes: ['tapjob:records:write'],
        requireCurrentGuidanceRead: true,
        inputShape: {
          question: z.string().trim().min(1).max(300),
          value: z.string().trim().min(1).max(500),
          save: z.boolean().optional(),
          operationKey: operationKeySchema,
          expectedRevision: z.number().int().nonnegative().optional(),
          attemptId: formAttemptIdSchema.optional(),
          fieldName: formOrdinaryFieldNameSchema.optional(),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
        },
        handler: (input, context) => {
          try {
            this.assertFreshExecution(context, ['tapjob:records:write'], true);
            const save = input.save !== false;
            const result = this.answerHandlers.submitAnswer(
              context.participant,
              {
                question: input.question,
                value: input.value,
                save,
                operationKey: input.operationKey,
                ...(input.expectedRevision !== undefined
                  ? { expectedRevision: input.expectedRevision }
                  : {}),
              },
              ['answers:write'],
            );

            if (result.outcome === 'accepted_once') {
              let boundToAttempt = false;
              if (input.attemptId !== undefined && input.fieldName !== undefined) {
                this.forms.bindEphemeralOneOffAnswer(
                  context.participant,
                  input.attemptId,
                  input.fieldName,
                  result.value,
                );
                boundToAttempt = true;
              }
              context.recordAuthenticatedReadback();
              // Do not echo raw one-off value into audit/log output.
              return {
                summaryText:
                  'Accepted one-off answer in memory only (not saved to Tapjob Saved Answers or history).',
                data: {
                  outcome: 'accepted_once',
                  persisted: false,
                  meaningKey: result.meaningKey,
                  boundToAttempt,
                  replayed: false,
                },
              };
            }

            context.recordAuthenticatedReadback();
            return {
              summaryText: `Saved answer for "${result.answer.canonicalQuestion}" (rev ${String(result.answer.revision)}).`,
              data: {
                outcome: 'saved',
                persisted: true,
                answer: result.answer,
                replayed: result.replayed,
                invalidatedRecordIds: result.invalidatedRecordIds,
              },
            };
          } catch (error) {
            mapServiceErrorToMcpError(error);
          }
        },
      });
    }
  }

  private registerFormAttemptTools(): void {
    const formWriteScopes: readonly McpScope[] = ['tapjob:forms:prepare', 'tapjob:records:write'];

    if (this.registry.getTool('tapjob_start_form_attempt') === undefined) {
      this.registry.registerTool({
        name: 'tapjob_start_form_attempt',
        title: 'Start Controlled Form Attempt',
        description:
          'Rechecks the reviewed snapshot, live controlled receiver posting, hard rules, profile, saved answers, and PDF plan, then issues a single-use receiver attempt reference. Cannot approve or complete simulation.',
        requiredScopes: formWriteScopes,
        requireCurrentGuidanceRead: true,
        inputShape: {
          recordId: recordIdSchema,
          snapshotId: snapshotIdSchema,
          snapshotVersion: z.number().int().positive(),
          operationKey: operationKeySchema,
          expectedDestinationUrl: z.string().trim().min(1).max(2048).optional(),
          fullName: z.string().trim().min(1).max(120).optional(),
          phone: z
            .string()
            .trim()
            .min(7)
            .max(32)
            .regex(/^[0-9()+.\-\s]+$/)
            .optional(),
          workAuthorization: z.string().trim().min(1).max(120).optional(),
          saturdayAvailability: z.string().trim().min(1).max(120).optional(),
          saveSaturdayAvailability: z.boolean().optional(),
          allowManualPdfFallback: z.boolean().optional(),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
        },
        handler: async (input, context) => {
          try {
            const assertFreshGrant = () => {
              this.assertFreshExecution(context, formWriteScopes, true);
            };
            assertFreshGrant();
            const result = await this.forms.startAttempt(
              context.participant,
              input.recordId,
              {
                snapshotId: input.snapshotId,
                snapshotVersion: input.snapshotVersion,
                operationKey: input.operationKey,
                ...(input.expectedDestinationUrl !== undefined
                  ? { expectedDestinationUrl: input.expectedDestinationUrl }
                  : {}),
                ...(input.fullName !== undefined ? { fullName: input.fullName } : {}),
                ...(input.phone !== undefined ? { phone: input.phone } : {}),
                ...(input.workAuthorization !== undefined
                  ? { workAuthorization: input.workAuthorization }
                  : {}),
                ...(input.saturdayAvailability !== undefined
                  ? { saturdayAvailability: input.saturdayAvailability }
                  : {}),
                ...(input.saveSaturdayAvailability !== undefined
                  ? { saveSaturdayAvailability: input.saveSaturdayAvailability }
                  : {}),
                ...(input.allowManualPdfFallback !== undefined
                  ? { allowManualPdfFallback: input.allowManualPdfFallback }
                  : {}),
              },
              { assertFreshGrant },
            );
            context.recordAuthenticatedReadback();
            return {
              summaryText:
                result.attempt.status === 'paused'
                  ? `Paused form attempt ${result.attempt.attemptId}: ${result.attempt.pauseMessage ?? 'needs participant input'}.`
                  : `Started controlled form attempt ${result.attempt.attemptId} (ref ${result.attempt.attemptRef ?? 'pending'}). Explicit simulation approval remains web-only in Tapjob.`,
              data: {
                attempt: summarizeAttemptForMcp(result.attempt),
                replayed: result.replayed,
              },
            };
          } catch (error) {
            mapServiceErrorToMcpError(error);
          }
        },
      });
    }

    if (this.registry.getTool('tapjob_get_form_attempt') === undefined) {
      this.registry.registerTool({
        name: 'tapjob_get_form_attempt',
        title: 'Read Controlled Form Attempt Status',
        description:
          'Reads owner-scoped status, pause reason, PDF plan, and verification match status for an application form attempt.',
        requiredScopes: ['tapjob:account:read'],
        inputShape: {
          recordId: recordIdSchema,
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
        handler: async (input, context) => {
          try {
            this.assertFreshExecution(context, ['tapjob:account:read'], false);
            const status = await this.forms.getRecordFormStatus(
              context.participant,
              input.recordId,
            );
            this.assertFreshExecution(context, ['tapjob:account:read'], false);
            context.recordAuthenticatedReadback();
            return {
              summaryText:
                status.attempt === null
                  ? `No form attempt exists yet for ${status.title} at ${status.employer}.`
                  : `Form attempt ${status.attempt.attemptId} is ${status.attempt.status} (record rev ${String(status.recordRevision)}).`,
              data: {
                recordId: status.recordId,
                recordRevision: status.recordRevision,
                recordStatus: status.recordStatus,
                title: status.title,
                employer: status.employer,
                postingId: status.postingId,
                postingVersion: status.postingVersion,
                isSimulated: status.isSimulated,
                previousAttemptCount: status.previousAttemptCount,
                attempt:
                  status.attempt !== null ? summarizeAttemptForMcp(status.attempt) : null,
                fetchedAt: status.fetchedAt,
              },
            };
          } catch (error) {
            mapServiceErrorToMcpError(error);
          }
        },
      });
    }

    if (this.registry.getTool('tapjob_check_form_pdf_handoff') === undefined) {
      this.registry.registerTool({
        name: 'tapjob_check_form_pdf_handoff',
        title: 'Verify Restricted Original PDF Readiness',
        description:
          'Verifies that the owner’s pinned original PDF matches the active unexpired attempt and receiver 2 MiB limit without transforming or exposing raw PDF bytes.',
        requiredScopes: ['tapjob:forms:prepare'],
        requireCurrentGuidanceRead: true,
        inputShape: {
          attemptId: formAttemptIdSchema,
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
        handler: async (input, context) => {
          try {
            const assertFreshGrant = () => {
              this.assertFreshExecution(context, ['tapjob:forms:prepare'], true);
            };
            assertFreshGrant();
            const readiness = await this.forms.checkPdfHandoffReadiness(
              context.participant,
              input.attemptId,
              { assertFreshGrant },
            );
            context.recordAuthenticatedReadback();
            return {
              summaryText: readiness.verified
                ? `Verified pinned original PDF "${readiness.filename ?? 'resume.pdf'}" (${String(readiness.byteSize)} bytes) for attempt ${readiness.attemptId}.`
                : `No restricted original PDF is pinned for attempt ${readiness.attemptId}; use direct chat attachment.`,
              data: {
                ...readiness,
                rawBytesIncluded: false,
              },
            };
          } catch (error) {
            mapServiceErrorToMcpError(error);
          }
        },
      });
    }

    if (this.registry.getTool('tapjob_pause_form_attempt') === undefined) {
      this.registry.registerTool({
        name: 'tapjob_pause_form_attempt',
        title: 'Pause Controlled Form Attempt',
        description:
          'Pauses an active form attempt in Needs You when the browser, PDF attachment, or receiver is unavailable, an unexpected question appears, or pre-approval browser submission/receipt outcome is uncertain (unknown_outcome, which Tapjob inspects against the controlled receiver for safe recovery; system-only unresolved_unknown_outcome cannot be requested directly).',
        requiredScopes: formWriteScopes,
        requireCurrentGuidanceRead: true,
        inputShape: {
          attemptId: formAttemptIdSchema,
          reason: callerFormPauseReasonSchema,
          message: z.string().trim().min(1).max(500).optional(),
          operationKey: operationKeySchema,
          questionPrompt: z.string().trim().min(1).max(280).optional(),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
        },
        handler: (input, context) => {
          try {
            const assertFreshGrant = () => {
              this.assertFreshExecution(context, formWriteScopes, true);
            };
            assertFreshGrant();
            const result = this.forms.pauseAttempt(
              context.participant,
              input.attemptId,
              {
                reason: input.reason,
                ...(input.message !== undefined ? { message: input.message } : {}),
                operationKey: input.operationKey,
                ...(input.questionPrompt !== undefined
                  ? { questionPrompt: input.questionPrompt }
                  : {}),
              },
              { assertFreshGrant },
            );
            context.recordAuthenticatedReadback();
            return {
              summaryText: `Paused form attempt ${result.attempt.attemptId} (${input.reason}).`,
              data: {
                attempt: summarizeAttemptForMcp(result.attempt),
                replayed: result.replayed,
              },
            };
          } catch (error) {
            mapServiceErrorToMcpError(error);
          }
        },
      });
    }

    if (this.registry.getTool('tapjob_verify_form_receipt') === undefined) {
      this.registry.registerTool({
        name: 'tapjob_verify_form_receipt',
        title: 'Verify Controlled Form Receipt',
        description:
          'Independently checks the controlled receiver’s exact fields and PDF byte digest against expected inputs and moves the application to web review. Never approves or completes simulation. If Tapjob cannot be reached, tell the participant the verification is not yet saved in Tapjob and keep the receipt ID for explicit retry.',
        requiredScopes: formWriteScopes,
        requireCurrentGuidanceRead: true,
        inputShape: {
          attemptId: formAttemptIdSchema,
          attemptRef: safeIdentifierSchema,
          receiptId: safeIdentifierSchema,
          operationKey: operationKeySchema,
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
        },
        handler: async (input, context) => {
          try {
            const assertFreshGrant = () => {
              this.assertFreshExecution(context, formWriteScopes, true);
            };
            assertFreshGrant();
            const result = await this.forms.verifyReceipt(
              context.participant,
              input.attemptId,
              {
                attemptRef: input.attemptRef,
                receiptId: input.receiptId,
                operationKey: input.operationKey,
              },
              { assertFreshGrant },
            );
            context.recordAuthenticatedReadback();
            return {
              summaryText: `Verified receipt ${input.receiptId} against controlled receiver. Review and click "Complete simulation" in Tapjob web at /applications/${result.attempt.recordId}/review.`,
              data: {
                attempt: summarizeAttemptForMcp(result.attempt),
                replayed: result.replayed,
                verified: true,
                requiresWebApproval: true,
                authorizesCompletion: false,
              },
            };
          } catch (error) {
            mapServiceErrorToMcpError(error);
          }
        },
      });
    }

    if (this.registry.getTool('tapjob_restart_form_attempt') === undefined) {
      this.registry.registerTool({
        name: 'tapjob_restart_form_attempt',
        title: 'Restart Controlled Form Attempt',
        description:
          'Explicitly invalidates a prior expired/cancelled/failed attempt reference, rechecks the live controlled posting and hard rules, and issues a fresh attempt reference.',
        requiredScopes: formWriteScopes,
        requireCurrentGuidanceRead: true,
        inputShape: {
          previousAttemptId: formAttemptIdSchema,
          expectedRecordRevision: z.number().int().positive(),
          operationKey: operationKeySchema,
          snapshotId: snapshotIdSchema.optional(),
          snapshotVersion: z.number().int().positive().optional(),
          expectedDestinationUrl: z.string().trim().min(1).max(2048).optional(),
          fullName: z.string().trim().min(1).max(120).optional(),
          phone: z
            .string()
            .trim()
            .min(7)
            .max(32)
            .regex(/^[0-9()+.\-\s]+$/)
            .optional(),
          workAuthorization: z.string().trim().min(1).max(120).optional(),
          saturdayAvailability: z.string().trim().min(1).max(120).optional(),
          saveSaturdayAvailability: z.boolean().optional(),
          allowManualPdfFallback: z.boolean().optional(),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
        },
        handler: async (input, context) => {
          try {
            const assertFreshGrant = () => {
              this.assertFreshExecution(context, formWriteScopes, true);
            };
            assertFreshGrant();
            const result = await this.forms.restartAttempt(
              context.participant,
              input.previousAttemptId,
              {
                expectedRecordRevision: input.expectedRecordRevision,
                operationKey: input.operationKey,
                ...(input.snapshotId !== undefined ? { snapshotId: input.snapshotId } : {}),
                ...(input.snapshotVersion !== undefined
                  ? { snapshotVersion: input.snapshotVersion }
                  : {}),
                ...(input.expectedDestinationUrl !== undefined
                  ? { expectedDestinationUrl: input.expectedDestinationUrl }
                  : {}),
                ...(input.fullName !== undefined ? { fullName: input.fullName } : {}),
                ...(input.phone !== undefined ? { phone: input.phone } : {}),
                ...(input.workAuthorization !== undefined
                  ? { workAuthorization: input.workAuthorization }
                  : {}),
                ...(input.saturdayAvailability !== undefined
                  ? { saturdayAvailability: input.saturdayAvailability }
                  : {}),
                ...(input.saveSaturdayAvailability !== undefined
                  ? { saveSaturdayAvailability: input.saveSaturdayAvailability }
                  : {}),
                ...(input.allowManualPdfFallback !== undefined
                  ? { allowManualPdfFallback: input.allowManualPdfFallback }
                  : {}),
              },
              { assertFreshGrant },
            );
            context.recordAuthenticatedReadback();
            return {
              summaryText: `Restarted controlled form attempt as ${result.attempt.attemptId}; previous attempt ${input.previousAttemptId} is permanently invalidated.`,
              data: {
                attempt: summarizeAttemptForMcp(result.attempt),
                replayed: result.replayed,
              },
            };
          } catch (error) {
            mapServiceErrorToMcpError(error);
          }
        },
      });
    }

    if (this.registry.getTool('tapjob_cancel_form_attempt') === undefined) {
      this.registry.registerTool({
        name: 'tapjob_cancel_form_attempt',
        title: 'Cancel Controlled Form Attempt',
        description:
          'Cancels an active controlled form attempt, purges temporary receiver and server copies, and returns the opening to Ready.',
        requiredScopes: formWriteScopes,
        requireCurrentGuidanceRead: true,
        inputShape: {
          attemptId: formAttemptIdSchema,
          expectedRecordRevision: z.number().int().positive(),
          operationKey: operationKeySchema,
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
        },
        handler: async (input, context) => {
          try {
            const assertFreshGrant = () => {
              this.assertFreshExecution(context, formWriteScopes, true);
            };
            assertFreshGrant();
            const result = await this.forms.cancelAttempt(
              context.participant,
              input.attemptId,
              {
                expectedRecordRevision: input.expectedRecordRevision,
                operationKey: input.operationKey,
              },
              { assertFreshGrant },
            );
            context.recordAuthenticatedReadback();
            return {
              summaryText: `Cancelled form attempt ${result.attempt.attemptId} and cleared temporary copies.`,
              data: {
                attempt: summarizeAttemptForMcp(result.attempt),
                replayed: result.replayed,
              },
            };
          } catch (error) {
            mapServiceErrorToMcpError(error);
          }
        },
      });
    }
  }
}
