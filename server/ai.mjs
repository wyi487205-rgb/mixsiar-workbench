import { randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { projectRoot } from './runtime.mjs';
import { MCP_PROTOCOL_VERSION, mcpError } from './mcp-bridge.mjs';

export class AiController {
  #enabled = false;
  #token = null;
  #enabledAt = null;
  #onStateChange;

  constructor({ onStateChange, env = process.env } = {}) {
    this.#onStateChange = onStateChange;
    const autoEnable = env.MIXSIAR_AI_ENABLED === '1' || env.MIXSIAR_AI_ENABLED === 'true';
    if (autoEnable) {
      this.#enabled = true;
      this.#token = env.MIXSIAR_AI_TOKEN && env.MIXSIAR_AI_TOKEN.trim().length >= 8
        ? env.MIXSIAR_AI_TOKEN.trim()
        : randomBytes(24).toString('hex');
      this.#enabledAt = new Date().toISOString();
    }
  }

  get enabled() { return this.#enabled; }
  get enabledAt() { return this.#enabledAt; }

  verifyBearer(authHeader) {
    if (!this.#enabled || !this.#token) return { ok: false, status: 403, error: 'AI 接管未开启，请在工作台顶部点击「AI 接管」开启。' };
    if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      return { ok: false, status: 401, error: '缺少 Bearer 授权令牌。' };
    }
    const provided = Buffer.from(authHeader.slice(7).trim(), 'utf8');
    const expected = Buffer.from(this.#token, 'utf8');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      return { ok: false, status: 401, error: 'AI 访问令牌无效或已撤销。' };
    }
    return { ok: true };
  }

  async enable() {
    if (!this.#enabled || !this.#token) {
      this.#enabled = true;
      this.#token = randomBytes(24).toString('hex');
      this.#enabledAt = new Date().toISOString();
    }
    await this.#onStateChange?.({ enabled: true, enabledAt: this.#enabledAt });
    return this.status({ includeToken: true });
  }

  async rotate() {
    this.#enabled = true;
    this.#token = randomBytes(24).toString('hex');
    this.#enabledAt = new Date().toISOString();
    await this.#onStateChange?.({ enabled: true, enabledAt: this.#enabledAt });
    return this.status({ includeToken: true });
  }

  async disable() {
    this.#enabled = false;
    this.#token = null;
    this.#enabledAt = null;
    await this.#onStateChange?.({ enabled: false, enabledAt: null });
    return this.status({ includeToken: false });
  }

  status({ includeToken = false } = {}) {
    return {
      enabled: this.#enabled,
      enabledAt: this.#enabledAt,
      token: includeToken && this.#enabled ? this.#token : null,
      mcpBridgePath: join(projectRoot, 'server', 'mcp-bridge.mjs'),
    };
  }
}

async function dispatchAiTool(name, args, req) {
  switch (name) {
    case 'list_datasets':
      return req('GET', '/api/ai/v1/datasets');
    case 'get_dataset':
      return req('GET', `/api/ai/v1/datasets/${encodeURIComponent(String(args.id ?? ''))}`);
    case 'create_dataset':
      return req('POST', '/api/ai/v1/datasets', args);
    case 'update_dataset': {
      const { id, ...patch } = args ?? {};
      return req('PUT', `/api/ai/v1/datasets/${encodeURIComponent(String(id ?? ''))}`, patch);
    }
    case 'select_dataset':
      return req('POST', `/api/ai/v1/datasets/${encodeURIComponent(String(args.id ?? ''))}/select`, {});
    case 'validate_dataset':
      return req('POST', `/api/ai/v1/datasets/${encodeURIComponent(String(args.id ?? ''))}/validate`, {});
    case 'run_model':
      return req('POST', '/api/ai/v1/jobs', args);
    case 'list_jobs':
      return req('GET', '/api/ai/v1/jobs');
    case 'get_job':
      return req('GET', `/api/ai/v1/jobs/${encodeURIComponent(String(args.id ?? ''))}`);
    case 'get_job_result':
      return req('GET', `/api/ai/v1/jobs/${encodeURIComponent(String(args.id ?? ''))}/result`);
    default:
      throw Object.assign(new Error(`未知工具：${name}`), { rpcCode: -32602 });
  }
}

export async function handleMcpMessage(frame, request) {
  if (frame.id === undefined) return null;
  const { id, method, params } = frame;
  const reply = result => ({ jsonrpc: '2.0', id, result });
  switch (method) {
    case 'initialize':
      return reply({
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'mixsiar-workbench', version: '0.2.1' },
      });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: aiToolDefinitions });
    case 'tools/call':
      try {
        const data = await dispatchAiTool(params.name, params.arguments ?? {}, request);
        return reply({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], isError: false });
      } catch (error) {
        if (error.rpcCode) return mcpError(error.rpcCode, error.message, id);
        const detail = error.errors ? `：${JSON.stringify(error.errors)}` : '';
        return reply({ content: [{ type: 'text', text: error.message + detail }], isError: true });
      }
    default:
      return mcpError(-32601, 'Method not found', id);
  }
}


export const aiToolDefinitions = [
  {
    name: 'list_datasets',
    description: '列出 MixSIAR 工作台中的所有数据集及其元数据（含 id、name、sourceType、isotopes、revision、hasNotes）和当前 selectedId。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_dataset',
    description: '按数据集 ID 读取完整数据集（含 isotopes、tables 三表、config、notes 说明资料和 revision 版本号）。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '数据集 UUID' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_dataset',
    description: '创建一个新数据集，支持一次性传入 name、isotopes、tables（mixture/sources/discrimination）、config 与 Markdown 格式 notes。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '数据集名称（1–200字符）' },
        isotopes: { type: 'array', items: { type: 'string' }, description: '同位素字段列表，例如 ["d13C", "d15N"]' },
        tables: { type: 'object', description: '含 mixture、sources、discrimination 三个二维数组（第1行为表头）' },
        config: { type: 'object', description: '可选 MCMC 配置：{ iterations, burn, thin, chains, seed }' },
        notes: { type: 'string', description: '可选 Markdown 格式数据说明资料' },
        select: { type: 'boolean', description: '是否同时设为当前界面选中数据集' },
      },
      required: ['name', 'isotopes', 'tables'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_dataset',
    description: '基于 expectedRevision 乐观锁更新指定数据集的 name、isotopes、tables、config 或 notes；版本冲突时返回 409。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '数据集 UUID' },
        expectedRevision: { type: 'integer', description: '当前已知的数据集 revision 整数' },
        name: { type: 'string' },
        isotopes: { type: 'array', items: { type: 'string' } },
        tables: { type: 'object' },
        config: { type: 'object' },
        notes: { type: 'string' },
      },
      required: ['id', 'expectedRevision'],
      additionalProperties: false,
    },
  },
  {
    name: 'select_dataset',
    description: '将工作台当前活动数据集切换为指定 ID。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '数据集 UUID' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'validate_dataset',
    description: '校验指定数据集的三表格式、同位素字段与 MCMC 参数是否满足 MixSIAR 运行要求。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '数据集 UUID' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'run_model',
    description: '以指定 datasetId 的当前内容提交真实 MixSIAR MCMC 运行任务（先自动校验）。',
    inputSchema: {
      type: 'object',
      properties: {
        datasetId: { type: 'string', description: '要运行的数据集 UUID' },
        idempotencyKey: { type: 'string', description: '可选幂等键（16–128位字母/数字/短横线）' },
      },
      required: ['datasetId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_jobs',
    description: '列出模型运行历史记录（状态、数据集名称、创建与完成时间）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_job',
    description: '读取指定任务的运行状态、产物列表与尾部运行日志。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '任务 UUID' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_job_result',
    description: '读取已完成（succeeded）任务的完整后验贡献汇总与收敛诊断结果 JSON。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '任务 UUID' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
];
