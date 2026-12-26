import { onBeforeUnmount, ref, watch } from 'vue';
import type { SessionDto, SessionPage } from '@digital-worker/contracts';
import { api, describeError } from '../../lib/api';

export function useSessionDirectory(workerId: string) {
  const sessions = ref<SessionDto[]>([]);
  const sessionTotal = ref(0);
  const listLoading = ref(true);
  const listError = ref('');
  const search = ref('');
  let visibleCount = 20;
  let request: AbortController | undefined;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let polling: ReturnType<typeof setInterval> | undefined;

  async function refreshSessions(more = false, silent = false) {
    request?.abort();
    const controller = (request = new AbortController());
    const q = search.value.trim();
    const count = visibleCount + (more ? 20 : 0);
    if (!silent) listLoading.value = true;
    try {
      // Refresh the whole visible prefix so reordered and removed rows never linger.
      const next = new Map<string, SessionDto>();
      let total = 0;
      for (let offset = 0; offset < count; offset += 100) {
        const params = new URLSearchParams({
          workerId,
          q,
          offset: String(offset),
          limit: String(Math.min(100, count - offset)),
        });
        const result = await api<SessionPage>('/sessions?' + params, { signal: controller.signal });
        if (controller.signal.aborted) return;
        for (const session of result.items) next.set(session.id, session);
        total = result.total;
        if (offset + result.items.length >= total) break;
      }
      sessions.value = Array.from(next.values());
      sessionTotal.value = total;
      visibleCount = count;
      listError.value = '';
    } catch (e) {
      if (!controller.signal.aborted) listError.value = describeError(e);
    } finally {
      if (request === controller) {
        listLoading.value = false;
        request = undefined;
      }
    }
  }
  watch(search, () => {
    clearTimeout(debounce);
    request?.abort();
    request = undefined;
    visibleCount = 20;
    sessions.value = [];
    sessionTotal.value = 0;
    listLoading.value = true;
    debounce = setTimeout(() => void refreshSessions(), 200);
  });
  function startPolling() {
    polling = setInterval(() => {
      if (!listLoading.value && !request && !document.hidden) void refreshSessions(false, true);
    }, 3000);
  }
  onBeforeUnmount(() => {
    clearInterval(polling);
    clearTimeout(debounce);
    request?.abort();
  });
  return { sessions, sessionTotal, listLoading, listError, search, refreshSessions, startPolling };
}
