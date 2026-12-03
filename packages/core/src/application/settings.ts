import type {
  ManagementState,
  ManagementStateStore,
  ManagementQueue,
  SkillSettingsStore,
  McpSettingsStore,
} from '../ports/index.js';
import type { ResetStatistics } from '@digital-worker/contracts';

// A worker edit changes identity and two binding indexes in one durable write.
// All three management services share this queue to prevent stale cross-page writes.
export class ManagementSettings implements ManagementQueue {
  private tail = Promise.resolve();
  constructor(
    private store: ManagementStateStore,
    private state: ManagementState,
  ) {}
  snapshot() {
    return structuredClone(this.state);
  }
  workerRevision() {
    return this.state.workers.revision;
  }
  publishWorkerRevision() {
    this.state.workers.revision++;
  }
  publishRestored(state: ManagementState) {
    this.state = structuredClone(state);
  }
  isIdRetired(kind: 'worker' | 'skill', id: string) {
    return this.store.isIdRetired(kind, id);
  }
  async commit(
    next: ManagementState,
    options?: {
      factoryResetId: string;
      expectedStatistics: Pick<ResetStatistics, 'sessions' | 'tasks' | 'uploads'>;
    },
  ) {
    await this.store.save(
      next,
      {
        workers: this.state.workers.revision,
        skills: this.state.skills.revision,
        mcp: this.state.mcp.revision,
      },
      options,
    );
    this.state = structuredClone(next);
  }
  run<T>(action: () => Promise<T>): Promise<T> {
    const pending = this.tail.then(action);
    this.tail = pending.then(
      () => {},
      () => {},
    );
    return pending;
  }
  skillStore(): SkillSettingsStore {
    return {
      isRetired: (id) => this.isIdRetired('skill', id),
      load: async () => this.snapshot().skills,
      save: async (skills) => {
        if (JSON.stringify(skills) === JSON.stringify(this.state.skills)) return;
        await this.commit({
          ...this.snapshot(),
          skills,
          workers: { ...this.state.workers, revision: this.state.workers.revision + 1 },
        });
      },
    };
  }
  mcpStore(): McpSettingsStore {
    return {
      load: async () => this.snapshot().mcp,
      save: async (mcp) => {
        if (JSON.stringify(mcp) === JSON.stringify(this.state.mcp)) return;
        await this.commit({
          ...this.snapshot(),
          mcp,
          workers: { ...this.state.workers, revision: this.state.workers.revision + 1 },
        });
      },
    };
  }
}
