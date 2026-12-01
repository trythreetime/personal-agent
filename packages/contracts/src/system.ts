import { z } from 'zod';
export const factoryResetModeSchema = z.enum(['backup', 'direct']);
export type FactoryResetMode = z.infer<typeof factoryResetModeSchema>;
export const configurationRevisionsSchema = z
  .object({
    workers: z.number().int().nonnegative(),
    skills: z.number().int().nonnegative(),
    mcp: z.number().int().nonnegative(),
  })
  .strict();
export const factoryResetSchema = z
  .object({
    confirmation: z.literal('恢复出厂设置'),
    mode: factoryResetModeSchema.default('backup'),
    expectedRevisions: configurationRevisionsSchema,
    expectedStatistics: z
      .object({
        sessions: z.number().int().nonnegative(),
        tasks: z.number().int().nonnegative(),
        uploads: z.number().int().nonnegative(),
      })
      .strict(),
  })
  .strict();
export type FactoryResetRequest = z.infer<typeof factoryResetSchema>;
export interface ResetStatistics {
  sessions: number;
  tasks: number;
  uploads: number;
  pendingRuns: number;
}
export interface FactoryResetPreview {
  revisions: z.infer<typeof configurationRevisionsSchema>;
  current: { workers: number; skills: number; mcp: number } & ResetStatistics;
  defaults: { workers: number; skills: number; mcp: number };
  canReset: boolean;
  unavailableReason: string | null;
}
export type FactoryResetResult =
  | { mode: 'backup'; backupId: string }
  | { mode: 'direct'; backupId: null };

export const backupIdSchema = z.string().regex(/^factory-reset-[0-9TZ-]+-[a-f0-9-]{36}$/);
export const backupRestoreSchema = z
  .object({
    backupId: backupIdSchema,
    backupVersion: z.string().regex(/^[a-f0-9]{64}$/),
    confirmation: z.literal('恢复备份'),
    expectedRevisions: configurationRevisionsSchema,
    expectedStatistics: factoryResetSchema.shape.expectedStatistics,
  })
  .strict();
export type BackupRestoreRequest = z.infer<typeof backupRestoreSchema>;
export type BackupCounts = FactoryResetPreview['current'];
export interface BackupSummary {
  id: string;
  createdAt: string;
  counts: BackupCounts | null;
  available: boolean;
  unavailableReason: string | null;
}
export interface BackupRestorePreview {
  backup: BackupSummary;
  backupVersion: string;
  revisions: FactoryResetPreview['revisions'];
  current: BackupCounts;
  canRestore: boolean;
  unavailableReason: string | null;
}
export interface BackupRestoreResult {
  restoredBackupId: string;
  safetyBackupId: string;
}
