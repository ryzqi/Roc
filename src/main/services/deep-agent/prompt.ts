export const BACKGROUND_TASK_CREATION_WORKFLOW_OVERVIEW = [
  '本轮工作流：创建后台任务。',
  '先调用 resolve_background_task_time，再把返回的 trigger 交给 propose_background_task，最后用它返回的 previewId 调用 schedule_background_task。',
  '只创建任务，不执行定时目标。时间不明确时先向用户确认，不猜测 cron 或下次运行时间。'
] as const;
