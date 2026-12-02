import { createServer } from 'node:http';
export async function modelServer(
  options: {
    status?: number;
    modelList?: unknown;
    redirectTo?: string;
    beforeReply?: (body: Record<string, any>, index: number) => Promise<void>;
  } = {},
) {
  const requests: Array<{ authorization: string; path: string; body: Record<string, any> }> = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    requests.push({ authorization: String(req.headers.authorization), path: req.url!, body });
    await options.beforeReply?.(body, requests.length);
    if (options.redirectTo) {
      res.writeHead(307, { Location: options.redirectTo });
      res.end();
      return;
    }
    if (options.status) {
      res.writeHead(options.status, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: { message: 'fixture rejected secret input', type: 'authentication_error' },
        }),
      );
      return;
    }
    if (req.method === 'GET' && req.url?.endsWith('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify(
          options.modelList ?? {
            object: 'list',
            data: [{ id: 'fixture-model' }, { id: 'fixture-reasoner' }],
          },
        ),
      );
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (req.url?.endsWith('/responses')) {
      const item = {
        id: 'msg_fixture',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: 'OK', annotations: [] }],
      };
      const response = {
        id: 'resp_fixture',
        object: 'response',
        created_at: 1,
        status: 'completed',
        model: body.model,
        output: [item],
        usage: {
          input_tokens: 3,
          output_tokens: 1,
          total_tokens: 4,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 0 },
        },
      };
      const events = [
        { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
        {
          type: 'response.output_item.added',
          output_index: 0,
          item: { ...item, status: 'in_progress', content: [] },
        },
        {
          type: 'response.output_text.delta',
          item_id: item.id,
          output_index: 0,
          content_index: 0,
          delta: 'OK',
        },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response },
      ];
      events.forEach((event, index) =>
        res.write(
          `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number: index })}\n\n`,
        ),
      );
      res.end();
    } else {
      const send = (delta: unknown, finish_reason: string | null = null) =>
        res.write(
          `data: ${JSON.stringify({ id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
        );
      send({ role: 'assistant', content: 'OK' });
      send({}, 'stop');
      res.end('data: [DONE]\n\n');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture address missing');
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
