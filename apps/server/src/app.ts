import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import staticFiles from '@fastify/static';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z, ZodError } from 'zod';
import { PlatformError } from '@digital-worker/core';
import {
  createTaskSchema,
  runDtoSchema,
  taskDtoSchema,
  taskListItemSchema,
  taskQuerySchema,
  sessionDtoSchema,
  sessionUpdateSchema,
  sessionDeleteSchema,
  mcpWriteSchema,
  mcpProbeSchema,
  mcpRevisionSchema,
  skillIdSchema,
  skillWriteSchema,
  workerWriteSchema,
  workerIdSchema,
  factoryResetSchema,
  deleteRequestSchema,
  backupIdSchema,
  backupRestoreSchema,
  modelIdSchema,
  modelWriteSchema,
  modelProbeSchema,
  modelDiscoverySchema,
  modelProviderWriteSchema,
  providerModelWriteSchema,
  providerModelImportSchema,
  modelDeletionRequestSchema,
  permissionPolicyDeleteSchema,
  permissionPolicyWriteSchema,
} from '@digital-worker/contracts';
import { bootstrap, type BootstrapOptions } from './bootstrap/index.js';
import { streamEvents } from './http/sse/index.js';

const idParams = z.object({ id: z.string().uuid() });
const providerParams = z.object({ id: modelIdSchema });
const providerModelParams = providerParams.extend({ modelId: modelIdSchema });
export async function createApp(options: BootstrapOptions) {
  const services = await bootstrap(options);
  const { platform, store, limits, logger } = services;
  const app = Fastify({ logger: false, bodyLimit: 65_536 });
  const connections = new Set<() => void>();
  app.addHook('onRequest', async (request) => {
    let host: string;
    try {
      host = new URL(`http://${request.headers.host}`).hostname;
    } catch {
      throw new PlatformError('HOST_FORBIDDEN', '访问地址不受信任', 403);
    }
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host))
      throw new PlatformError('HOST_FORBIDDEN', '仅允许本机访问', 403);
    const origin = request.headers.origin;
    if (origin) {
      let parsed: URL;
      try {
        parsed = new URL(origin);
      } catch {
        throw new PlatformError('ORIGIN_FORBIDDEN', '来源不受信任', 403);
      }
      const allowedPorts = [
        String(options.env?.WEB_PORT ?? process.env.WEB_PORT ?? 5173),
        String(options.env?.PORT ?? process.env.PORT ?? 3100),
      ];
      if (
        !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) ||
        parsed.protocol !== 'http:' ||
        !allowedPorts.includes(parsed.port)
      )
        throw new PlatformError('ORIGIN_FORBIDDEN', '来源不受信任', 403);
    }
  });
  await app.register(multipart, {
    limits: { fileSize: limits.maxUploadBytes, files: 1, fields: 0, parts: 1 },
  });
  app.setErrorHandler((error, request, reply) => {
    let status = 500;
    let code = 'INTERNAL_ERROR';
    let message = '服务内部错误，请稍后重试';
    if (error instanceof PlatformError) {
      status = error.status;
      code = error.code;
      message = error.message;
    } else if (error instanceof ZodError) {
      status = 400;
      code = 'INVALID_INPUT';
      message = '输入格式无效，请检查后重试';
    } else if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'FST_REQ_FILE_TOO_LARGE'
    ) {
      status = 413;
      code = 'UPLOAD_SIZE';
      message = '文件超过 2 MiB 限制';
    } else if (
      error &&
      typeof error === 'object' &&
      'statusCode' in error &&
      typeof error.statusCode === 'number' &&
      error.statusCode < 500
    ) {
      status = error.statusCode;
      code = 'INVALID_REQUEST';
      message = '请求格式或文件数量无效';
    }
    if (status >= 500) logger.error({ requestId: request.id, code }, 'HTTP 请求失败');
    reply.code(status).send({ code, message, requestId: request.id });
  });
  app.get('/api/skills', async () => services.skills.list());
  const policyParams = z.object({ id: workerIdSchema });
  app.get('/api/permission-policies', async () => services.permissions.list());
  app.get('/api/permission-policies/:id', async (request) =>
    services.permissions.detail(policyParams.parse(request.params).id),
  );
  app.post('/api/permission-policies', async (request, reply) =>
    reply
      .code(201)
      .send(await services.permissions.save(permissionPolicyWriteSchema.parse(request.body))),
  );
  app.put('/api/permission-policies/:id', async (request) =>
    services.permissions.save(
      permissionPolicyWriteSchema.parse(request.body),
      policyParams.parse(request.params).id,
    ),
  );
  app.delete('/api/permission-policies/:id', async (request) =>
    services.permissions.remove(
      policyParams.parse(request.params).id,
      permissionPolicyDeleteSchema.parse(request.body),
    ),
  );
  app.get('/api/model-providers', async () => services.models.providers());
  app.get('/api/model-providers/:id', async (request) =>
    services.models.providerDetail(providerParams.parse(request.params).id),
  );
  app.get('/api/model-providers/:id/deletion', async (request) =>
    services.models.deletionPreview({ providerId: providerParams.parse(request.params).id }),
  );
  app.delete('/api/model-providers/:id', async (request) =>
    services.models.removeProvider(
      providerParams.parse(request.params).id,
      modelDeletionRequestSchema.parse(request.body),
    ),
  );
  app.post('/api/model-providers/discover', async (request) =>
    services.models.discover(modelDiscoverySchema.parse(request.body), true),
  );
  app.post('/api/model-providers', async (request, reply) =>
    reply
      .code(201)
      .send(await services.models.saveProvider(modelProviderWriteSchema.parse(request.body))),
  );
  app.put('/api/model-providers/:id', async (request) =>
    services.models.saveProvider(
      modelProviderWriteSchema.parse(request.body),
      providerParams.parse(request.params).id,
    ),
  );
  app.post('/api/model-providers/:id/models/import', async (request) =>
    services.models.importProviderModels(
      providerParams.parse(request.params).id,
      providerModelImportSchema.parse(request.body),
    ),
  );
  app.post('/api/model-providers/:id/models', async (request, reply) =>
    reply
      .code(201)
      .send(
        await services.models.saveProviderModel(
          providerParams.parse(request.params).id,
          providerModelWriteSchema.parse(request.body),
        ),
      ),
  );
  app.put('/api/model-providers/:id/models/:modelId', async (request) => {
    const { id, modelId } = providerModelParams.parse(request.params);
    return services.models.saveProviderModel(
      id,
      providerModelWriteSchema.parse(request.body),
      modelId,
    );
  });
  app.post('/api/model-providers/:id/models/:modelId/probe', async (request) => {
    const { id, modelId } = providerModelParams.parse(request.params);
    return services.models.probeProviderModel(id, modelId);
  });
  app.get('/api/model-providers/:id/models/:modelId/deletion', async (request) => {
    const { id, modelId } = providerModelParams.parse(request.params);
    return services.models.deletionPreview({ providerId: id, modelId });
  });
  app.delete('/api/model-providers/:id/models/:modelId', async (request) => {
    const { id, modelId } = providerModelParams.parse(request.params);
    return services.models.removeProviderModel(
      id,
      modelId,
      modelDeletionRequestSchema.parse(request.body),
    );
  });
  app.get('/api/models', async () => services.models.list());
  app.get('/api/models/:id', async (request) =>
    services.models.detail(z.object({ id: modelIdSchema }).parse(request.params).id),
  );
  app.post('/api/models/discover', async (request) =>
    services.models.discover(modelDiscoverySchema.parse(request.body)),
  );
  app.post('/api/models/probe', async (request) =>
    services.models.probe(modelProbeSchema.parse(request.body)),
  );
  app.post('/api/models', async (request, reply) =>
    reply.code(201).send(await services.models.save(modelWriteSchema.parse(request.body))),
  );
  app.put('/api/models/:id', async (request) =>
    services.models.save(
      modelWriteSchema.parse(request.body),
      z.object({ id: modelIdSchema }).parse(request.params).id,
    ),
  );
  app.get('/api/system/reset-preview', async () => services.factoryReset.preview());
  app.get('/api/system/backups', async () => ({ items: await services.backupRestore.list() }));
  app.get('/api/system/backups/:id/preview', async (request) =>
    services.backupRestore.preview(z.object({ id: backupIdSchema }).parse(request.params).id),
  );
  app.post('/api/system/restore-backup', async (request) => {
    const result = await services.backupRestore.execute(backupRestoreSchema.parse(request.body));
    for (const close of connections) close();
    return result;
  });
  app.post('/api/system/factory-reset', async (request) => {
    const result = await services.factoryReset.execute(factoryResetSchema.parse(request.body));
    for (const close of connections) close();
    return result;
  });
  app.get('/api/skills/:id', async (request) => {
    const { id } = z.object({ id: skillIdSchema }).parse(request.params);
    return services.skills.detail(id);
  });
  app.get('/api/skills/:id/deletion', async (request) =>
    services.skills.deletionPreview(z.object({ id: skillIdSchema }).parse(request.params).id),
  );
  app.delete('/api/skills/:id', async (request) => {
    const { id } = z.object({ id: skillIdSchema }).parse(request.params);
    return services.skills.remove(id, deleteRequestSchema.parse(request.body).expectedRevision);
  });
  app.post('/api/skills', { bodyLimit: 50_331_648 }, async (request, reply) => {
    const result = await services.skills.save(skillWriteSchema.parse(request.body));
    return reply.code(201).send(result);
  });
  app.put('/api/skills/:id', { bodyLimit: 50_331_648 }, async (request) => {
    const { id } = z.object({ id: skillIdSchema }).parse(request.params);
    return services.skills.save(skillWriteSchema.parse(request.body), id);
  });
  app.get('/api/mcp', async () => services.mcp.list());
  app.post('/api/mcp/probe', async (request) =>
    services.mcp.probe(mcpProbeSchema.parse(request.body)),
  );
  app.post('/api/mcp', async (request, reply) => {
    const result = await services.mcp.save(mcpWriteSchema.parse(request.body));
    return reply.code(201).send(result);
  });
  app.put('/api/mcp/:id', async (request) => {
    const { id } = z
      .object({ id: z.string().regex(/^[a-z][a-z0-9-]{0,23}$/) })
      .parse(request.params);
    return services.mcp.save(mcpWriteSchema.parse(request.body), id);
  });
  app.delete('/api/mcp/:id', async (request) => {
    const { id } = z
      .object({ id: z.string().regex(/^[a-z][a-z0-9-]{0,23}$/) })
      .parse(request.params);
    const { expectedRevision } = mcpRevisionSchema.parse(request.body);
    return services.mcp.remove(id, expectedRevision);
  });
  app.get('/api/health', async () => ({
    status: 'ready',
    version: '0.1.0',
    mode: platform.listWorkers().some((w) => w.mode === 'demo') ? 'demo' : 'live',
  }));
  app.get('/api/workers', async () => services.workers.list());
  app.get('/api/worker-options', async () => services.workers.options());
  app.get('/api/workers/:id/config', async (request) => {
    const { id } = z.object({ id: workerIdSchema }).parse(request.params);
    return services.workers.detail(id);
  });
  app.get('/api/workers/:id/deletion', async (request) =>
    services.workers.deletionPreview(z.object({ id: workerIdSchema }).parse(request.params).id),
  );
  app.delete('/api/workers/:id', async (request) => {
    const { id } = z.object({ id: workerIdSchema }).parse(request.params);
    return services.workers.remove(id, deleteRequestSchema.parse(request.body).expectedRevision);
  });
  app.post('/api/workers', async (request, reply) =>
    reply.code(201).send(await services.workers.save(workerWriteSchema.parse(request.body))),
  );
  app.put('/api/workers/:id', async (request) => {
    const { id } = z.object({ id: workerIdSchema }).parse(request.params);
    return services.workers.save(workerWriteSchema.parse(request.body), id);
  });
  app.get('/api/workers/:id', async (request) => {
    return platform.worker(z.object({ id: workerIdSchema }).parse(request.params).id);
  });
  app.post('/api/uploads', async (request, reply) => {
    const file = await request.file();
    if (!file) throw new PlatformError('UPLOAD_REQUIRED', '请选择文件');
    const data = await file.toBuffer();
    if (file.file.truncated) throw new PlatformError('UPLOAD_SIZE', '文件超过限制', 413);
    return reply.code(201).send(await platform.upload(file.filename, data));
  });
  app.post('/api/tasks', async (request, reply) => {
    const input = createTaskSchema.parse(request.body);
    const key = z.string().parse(request.headers['idempotency-key']);
    return reply.code(202).send(taskDtoSchema.parse(await platform.createTask(input, key)));
  });
  app.post('/api/tasks/:id/retry', async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const key = z.string().parse(request.headers['idempotency-key']);
    z.object({}).strict().optional().parse(request.body);
    return reply.code(202).send(taskDtoSchema.parse(await platform.retryTask(id, key)));
  });
  app.get('/api/task-workers', async () => ({ items: await store.historyWorkers() }));
  app.get('/api/tasks', async (request) => {
    const { limit, offset, workerId, sessionId, ...filters } = taskQuerySchema.parse(request.query);
    const result = await store.listTasks(limit, offset, workerId, sessionId, filters);
    return { ...result, items: result.items.map((t) => taskListItemSchema.parse(t)) };
  });
  app.get('/api/tasks/:id', async (request) =>
    taskDtoSchema.parse(await platform.task(idParams.parse(request.params).id)),
  );
  app.get('/api/sessions', async (request) => {
    const query = z
      .object({
        workerId: z.string().min(1),
        q: z.string().trim().max(80).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(20),
        offset: z.coerce.number().int().min(0).default(0),
      })
      .parse(request.query);
    const result = await store.listSessions(query.workerId, query.limit, query.offset, query.q);
    return {
      items: result.items.map((session) => sessionDtoSchema.parse(session)),
      total: result.total,
    };
  });
  app.get('/api/sessions/:id', async (request) =>
    sessionDtoSchema.parse(await platform.session(idParams.parse(request.params).id)),
  );
  app.patch('/api/sessions/:id', async (request) =>
    sessionDtoSchema.parse(
      await platform.updateSession(
        idParams.parse(request.params).id,
        sessionUpdateSchema.parse(request.body),
      ),
    ),
  );
  app.delete('/api/sessions/:id', async (request) =>
    sessionDtoSchema.parse(
      await platform.deleteSession(
        idParams.parse(request.params).id,
        sessionDeleteSchema.parse(request.body),
      ),
    ),
  );
  app.get('/api/runs/:id', async (request) => {
    const id = idParams.parse(request.params).id;
    return { ...runDtoSchema.parse(await platform.run(id)), toolCalls: await store.toolCalls(id) };
  });
  app.post('/api/runs/:id/cancel', async (request) =>
    runDtoSchema.parse(await platform.cancel(idParams.parse(request.params).id)),
  );
  app.get('/api/runs/:id/events', async (request, reply) => {
    const id = idParams.parse(request.params).id;
    await platform.run(id);
    const query = z
      .object({ after: z.coerce.number().int().min(0).default(0) })
      .parse(request.query);
    const after =
      request.headers['last-event-id'] === undefined
        ? query.after
        : z.coerce.number().int().min(0).parse(request.headers['last-event-id']);
    if (after > (await store.lastSeq(id)))
      throw new PlatformError('INVALID_CURSOR', '事件游标超出范围');
    streamEvents(reply, store, id, after, connections);
  });
  const webRoot = resolve(options.root, 'apps/web/dist');
  if (existsSync(webRoot)) {
    await app.register(staticFiles, { root: webRoot, prefix: '/' });
    app.setNotFoundHandler((request, reply) =>
      request.url.startsWith('/api/')
        ? reply.code(404).send({ code: 'NOT_FOUND', message: '接口不存在', requestId: request.id })
        : reply.sendFile('index.html'),
    );
  }
  app.addHook('preClose', async () => {
    await services.factoryReset.close();
    await services.models.close();
    await services.backupRestore.close();
    await services.workers.close();
    await services.permissions.close();
    await services.skills.close();
    for (const close of connections) close();
    await platform.stop();
  });
  app.addHook('onClose', async () => {
    await services.mcp.close();
    store.close();
  });
  return { app, ...services };
}
