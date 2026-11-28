export const EXECUTION_STATUSES = ["dispatching", "dispatched", "completed", "errored", "failed", "uncertain"] as const;
export type ExecutionStatus = typeof EXECUTION_STATUSES[number];
