import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { RocDomainError } from '../../services/errors';

import {
  activeTaskItemSchema,
  backgroundTaskSchema,
  scheduledTaskRunSchema,
  scheduledTaskRunsRequestSchema,
  schedulerStatusSchema,
  taskDeleteBackgroundResultSchema,
  taskDeleteThreadRequestSchema,
  taskDeleteThreadResultSchema,
  taskDetailSchema,
  taskIdRequestSchema,
  taskRunNowResultSchema,
  taskSnapshotSchema
} from '../../../shared/schemas/ipc-core';
import type {
  BackgroundTaskSummary,
  BackgroundTaskPreviewRequest,
  ChatStartRunRequest,
  ChatStartRunResult,
  TaskDeleteThreadRequest,
  TaskMessageHistoryRequest,
  TaskUpdateEvent
} from '../../../shared/types';
import type { CapabilityDescriptor, EventSubscription, RocPlugin, RocPluginContext } from '../../kernel/types';
import { createCapabilityDescriptor as descriptor } from '../../kernel/capability-descriptor';
import type { AgentTaskHistoryContract } from '../agent/agent-task-history-contract';
import {
  readAgentRunStartedPayload,
  readAgentTaskEventPayload,
  resolveAgentRunThreadKind
} from './agent-run-payloads';
import {
  backgroundTaskCommitRequestSchema,
  hostBackgroundTaskPreviewSchema,
  backgroundTaskPreviewRequestSchema,
  backgroundTaskPreviewSchema,
  taskMessageHistoryPageSchema,
  taskMessageHistoryRequestSchema,
  updateBackgroundTaskRequestSchema
} from './contracts';
import { AgentOutboxProjector } from './agent-outbox-projector';
import { TaskScheduler } from './scheduler';
import { TaskRepository } from './task-repository';
import { ThreadDeletionJournal } from './thread-deletion-journal';

const pluginId = '@roc/plugin-task';
const idInputSchema = z.object({
  id: z.string()
});

const taskCapabilityDescriptorByName = {
  'task.snapshot.get': descriptor('task.snapshot.get', z.object({}), taskSnapshotSchema),
  'task.background.previewCreation': descriptor('task.background.previewCreation', backgroundTaskPreviewRequestSchema, hostBackgroundTaskPreviewSchema),
  'task.background.commitCreation': descriptor('task.background.commitCreation', backgroundTaskCommitRequestSchema, backgroundTaskSchema),
  'task.background.preview': descriptor('task.background.preview', backgroundTaskPreviewRequestSchema, backgroundTaskPreviewSchema),
  'task.background.create': descriptor('task.background.create', backgroundTaskPreviewRequestSchema, backgroundTaskSchema),
  'task.background.update': descriptor('task.background.update', updateBackgroundTaskRequestSchema, backgroundTaskSchema),
  'task.background.runNow': descriptor('task.background.runNow', idInputSchema, taskRunNowResultSchema),
  'task.background.pause': descriptor('task.background.pause', idInputSchema, backgroundTaskSchema),
  'task.background.resume': descriptor('task.background.resume', idInputSchema, backgroundTaskSchema),
  'task.background.cancel': descriptor('task.background.cancel', idInputSchema, backgroundTaskSchema),
  'task.background.delete': descriptor('task.background.delete', idInputSchema, taskDeleteBackgroundResultSchema),
  'task.scheduler.status': descriptor('task.scheduler.status', z.object({}), schedulerStatusSchema),
  'task.scheduler.suspend': descriptor('task.scheduler.suspend', z.object({}), z.object({ suspended: z.literal(true) })),
  'task.scheduler.resume': descriptor('task.scheduler.resume', z.object({}), z.object({ resumed: z.literal(true) })),
  'task.scheduler.handlePowerResume': descriptor(
    'task.scheduler.handlePowerResume',
    z.object({}),
    z.object({ handled: z.literal(true) })
  ),
  'task.background.summary': descriptor('task.background.summary', z.object({}), z.custom<BackgroundTaskSummary>()),
  'task.thread.messages.list': descriptor(
    'task.thread.messages.list',
    taskMessageHistoryRequestSchema,
    taskMessageHistoryPageSchema
  ),
  'task.background.list': descriptor('task.background.list', z.object({}), backgroundTaskSchema.array()),
  'task.thread.delete': descriptor('task.thread.delete', taskDeleteThreadRequestSchema, taskDeleteThreadResultSchema),
  'task.active.list': descriptor('task.active.list', z.object({}), activeTaskItemSchema.array()),
  'task.detail.get': descriptor('task.detail.get', taskIdRequestSchema, taskDetailSchema),
  'task.scheduledRuns.list': descriptor(
    'task.scheduledRuns.list',
    scheduledTaskRunsRequestSchema,
    scheduledTaskRunSchema.array()
  ),
  'task.outbox.replay': descriptor(
    'task.outbox.replay',
    z.object({}),
    z.object({ appliedCount: z.number().int().nonnegative(), lastSequence: z.number().int().nonnegative() })
  )
} as const satisfies Record<string, CapabilityDescriptor>;

type TaskCapabilityName = keyof typeof taskCapabilityDescriptorByName;
type TaskCapabilityHandler = (input: unknown) => Promise<unknown>;

const taskCapabilityDescriptors = Object.values(taskCapabilityDescriptorByName);

export type TaskPluginOptions = {
  agentTaskHistory: AgentTaskHistoryContract;
};

export function createTaskPlugin(options: TaskPluginOptions): RocPlugin {
  let scheduler: TaskScheduler | null = null;
  let unsubscribeAgentRunStarted: EventSubscription | null = null;
  let unsubscribeAgentRunCompleted: EventSubscription | null = null;
  let unsubscribeAgentRunCancelled: EventSubscription | null = null;
  let unsubscribeAgentRunFailed: EventSubscription | null = null;
  let unsubscribeAgentRunTaskEvent: EventSubscription | null = null;
  return {
    manifest: {
      id: pluginId,
      version: '1.0.0',
      displayName: 'Task',
      description: 'Roc task plugin.',
      required: true,
      order: 30,
      dependencies: ['@roc/plugin-agent', '@roc/plugin-workspace'],
      capabilities: taskCapabilityDescriptors
    },
    initialize: async (context) => {
      const db = context.database.getConnection();
      const agentHistory = options.agentTaskHistory;
      const deletionJournal = new ThreadDeletionJournal({
        agentHistory,
        db,
        lifecycle: {
          onDeletionStarted: async ({ linkedTaskIds, threadId }) => {
            for (const taskId of linkedTaskIds) {
              scheduler?.unregisterTask(taskId);
            }
            await publishTaskUpdated(context, { kind: 'thread_deletion_started', threadId });
          },
          onDeletionCompleted: async ({ linkedTaskIds }) => {
            for (const taskId of linkedTaskIds) {
              scheduler?.unregisterTask(taskId);
              await publishTaskUpdated(context, { kind: 'task_status_changed', taskId, status: 'archived' });
            }
          },
          onRecoveryFailed: ({ error, record }) => {
            context.logger.warn('Task thread deletion recovery failed.', {
              component: 'task.initialize',
              threadId: record.threadId,
              state: record.state,
              error: error instanceof Error ? error.message : String(error)
            });
          }
        }
      });
      const repository = new TaskRepository(db, agentHistory, deletionJournal);
      const agentOutboxProjector = new AgentOutboxProjector(agentHistory, repository, (error) => {
          context.logger.warn('Agent outbox projection failed.', {
            component: 'task.outbox.projector',
            error: error instanceof Error ? error.message : String(error)
          });
      });
      await deletionJournal.recoverIncomplete();
      agentOutboxProjector.projectBestEffort();
      scheduler = new TaskScheduler(repository, {
        startRun: (request) => context.capabilities.invoke<ChatStartRunRequest, ChatStartRunResult>('agent.run.start', request)
      });
      scheduler.start();
      registerTaskCapabilities(
        context,
        repository,
        scheduler,
        deletionJournal,
        () => agentOutboxProjector.project()
      );
      unsubscribeAgentRunStarted = context.eventBus.subscribe('agent.run.started', async (event) => {
        const payload = readAgentRunStartedPayload(event.payload);
        if (payload === null) {
          return;
        }
        repository.recordAgentRunStarted({
          ...payload,
          threadKind: resolveAgentRunThreadKind(payload)
        });
      });
      unsubscribeAgentRunCompleted = context.eventBus.subscribe('agent.run.completed', () => {
        agentOutboxProjector.projectBestEffort();
        scheduler?.reconcile();
      });
      unsubscribeAgentRunCancelled = context.eventBus.subscribe('agent.run.cancelled', () => {
        agentOutboxProjector.projectBestEffort();
        scheduler?.reconcile();
      });
      unsubscribeAgentRunFailed = context.eventBus.subscribe('agent.run.failed', () => {
        agentOutboxProjector.projectBestEffort();
        scheduler?.reconcile();
      });
      unsubscribeAgentRunTaskEvent = context.eventBus.subscribe('agent.run.task-event', (event) => {
        const payload = readAgentTaskEventPayload(event.payload);
        if (payload === null) {
          return;
        }
        repository.recordAgentTaskEvent({
          ...payload,
          createdAt: event.createdAt
        });
      });
    },
    shutdown: async () => {
      if (unsubscribeAgentRunStarted !== null) {
        unsubscribeAgentRunStarted();
      }
      unsubscribeAgentRunStarted = null;
      if (unsubscribeAgentRunCompleted !== null) {
        unsubscribeAgentRunCompleted();
      }
      unsubscribeAgentRunCompleted = null;
      if (unsubscribeAgentRunCancelled !== null) {
        unsubscribeAgentRunCancelled();
      }
      unsubscribeAgentRunCancelled = null;
      if (unsubscribeAgentRunFailed !== null) {
        unsubscribeAgentRunFailed();
      }
      unsubscribeAgentRunFailed = null;
      if (unsubscribeAgentRunTaskEvent !== null) {
        unsubscribeAgentRunTaskEvent();
      }
      unsubscribeAgentRunTaskEvent = null;
      if (scheduler !== null) {
        scheduler.stop();
      }
      scheduler = null;
    },
    healthCheck: async () => ({ status: 'healthy' })
  };
}

function registerTaskCapabilities(
  context: RocPluginContext,
  repository: TaskRepository,
  scheduler: TaskScheduler,
  deletionJournal: ThreadDeletionJournal,
  replayAgentOutbox: () => { appliedCount: number; lastSequence: number }
): void {
  // 宿主预览只在当前进程保留：五分钟后需重新确认，消费后不可重放。
  const previews = new Map<string, {request: BackgroundTaskPreviewRequest; expiresAt: number}>();
  const handlers = {
    'task.snapshot.get': async () => repository.getSnapshot(),
    'task.background.previewCreation': async (input) => {
      const request = backgroundTaskPreviewRequestSchema.parse(input);
      const preview = repository.createBackgroundTaskPreview(request);
      const previewId = randomUUID();
      const expiresAt = Date.now() + 300_000;
      previews.set(previewId, {request, expiresAt});
      if (previews.size > 8) {
        const oldest = previews.keys().next().value;
        if (oldest !== undefined) previews.delete(oldest);
      }
      return {...preview, previewId, expiresAt: new Date(expiresAt).toISOString()};
    },
    'task.background.commitCreation': async (input) => {
      const {previewId} = backgroundTaskCommitRequestSchema.parse(input);
      const stored = previews.get(previewId);
      previews.delete(previewId);
      if (stored === undefined || stored.expiresAt <= Date.now()) {
        const code = stored === undefined ? 'background_task_preview_unavailable' : 'background_task_preview_expired';
        throw new RocDomainError({code, message: `${code}: 请重新预览并确认任务；不会自动重试创建。`, category: 'validation', retryable: false});
      }
      const task = repository.createBackgroundTask(stored.request);
      scheduler.registerTask(task);
      await publishTaskUpdated(context, {kind: 'task_created', taskId: task.id});
      return task;
    },
    'task.background.preview': async (input) =>
      repository.createBackgroundTaskPreview(backgroundTaskPreviewRequestSchema.parse(input)),
    'task.background.create': async (input) => {
      const task = repository.createBackgroundTask(backgroundTaskPreviewRequestSchema.parse(input));
      scheduler.registerTask(task);
      await publishTaskUpdated(context, { kind: 'task_created', taskId: task.id });
      return task;
    },
    'task.background.update': async (input) => {
      const task = repository.updateBackgroundTask(updateBackgroundTaskRequestSchema.parse(input));
      scheduler.registerTask(task);
      await publishTaskUpdated(context, { kind: 'task_status_changed', taskId: task.id, status: task.status });
      return task;
    },
    'task.background.runNow': async (input) => {
      const { id } = input as { id: string };
      const task = repository.findBackgroundTask(id);
      if (task === null) {
        throw new Error('background_task_not_found');
      }
      const startResult = await context.capabilities.invoke<ChatStartRunRequest, ChatStartRunResult>('agent.run.start', {
        input: task.goal,
        mode: 'task',
        taskSource: 'workbench',
        threadId: task.threadId,
        enabledCapabilities: task.enabledCapabilities === null ? { mcpServers: [], skills: [] } : task.enabledCapabilities,
        shellAllowedCommands: [...task.allowedActions],
        workspacePath: task.workspacePath
      });
      const result = scheduler.runNow(id, startResult.runId);
      await publishTaskUpdated(context, { kind: 'task_run_fired', taskId: result.taskId, runId: result.runId });
      return result;
    },
    'task.background.pause': async (input) => {
      const task = repository.pauseBackgroundTask((input as { id: string }).id);
      scheduler.registerTask(task);
      await publishTaskUpdated(context, { kind: 'task_status_changed', taskId: task.id, status: task.status });
      return task;
    },
    'task.background.resume': async (input) => {
      const task = repository.resumeBackgroundTask((input as { id: string }).id);
      scheduler.registerTask(task);
      await publishTaskUpdated(context, { kind: 'task_status_changed', taskId: task.id, status: task.status });
      return task;
    },
    'task.background.cancel': async (input) => {
      const task = repository.cancelBackgroundTask((input as { id: string }).id);
      scheduler.unregisterTask(task.id);
      await publishTaskUpdated(context, { kind: 'task_status_changed', taskId: task.id, status: task.status });
      return task;
    },
    'task.background.delete': async (input) => {
      const result = repository.deleteBackgroundTask((input as { id: string }).id);
      scheduler.unregisterTask(result.taskId);
      await publishTaskUpdated(context, { kind: 'task_status_changed', taskId: result.taskId, status: 'archived' });
      return result;
    },
    'task.scheduler.status': async () => scheduler.getStatus(),
    'task.scheduler.suspend': async () => {
      scheduler.suspendAll();
      return { suspended: true as const };
    },
    'task.scheduler.resume': async () => {
      scheduler.resumeAll();
      return { resumed: true as const };
    },
    'task.scheduler.handlePowerResume': async () => {
      scheduler.handlePowerResume();
      return { handled: true as const };
    },
    'task.background.summary': async () => repository.getBackgroundTaskSummary(),
    'task.thread.messages.list': async (input) => repository.listThreadMessages(input as TaskMessageHistoryRequest),
    'task.background.list': async () => repository.listBackgroundTasks(),
    'task.thread.delete': async (input) => {
      const { threadId } = input as TaskDeleteThreadRequest;
      return await deletionJournal.deleteThread(threadId);
    },
    'task.active.list': async () => repository.getActiveTasks(),
    'task.detail.get': async (input) =>
      repository.getTaskDetail({
        taskId: (input as { taskId: string }).taskId,
        schedulerRegistered: scheduler.getStatus().registeredTaskCount > 0
      }),
    'task.scheduledRuns.list': async (input) =>
      repository.listScheduledRuns(input as { taskId: string; limit?: number }),
    'task.outbox.replay': async () => replayAgentOutbox()
  } satisfies Record<TaskCapabilityName, TaskCapabilityHandler>;

  const registeredNames = new Set<TaskCapabilityName>();
  for (const descriptor of taskCapabilityDescriptors) {
    if (registeredNames.has(descriptor.name)) {
      throw new Error(`task_capability_descriptor_duplicate:${descriptor.name}`);
    }
    registeredNames.add(descriptor.name);
    context.capabilities.register<unknown, unknown>(pluginId, descriptor, handlers[descriptor.name]);
  }
}

async function publishTaskUpdated(context: RocPluginContext, payload: TaskUpdateEvent): Promise<void> {
  await context.eventBus.publish({
    type: 'task.updated',
    source: pluginId,
    payload,
    createdAt: new Date().toISOString()
  });
}
