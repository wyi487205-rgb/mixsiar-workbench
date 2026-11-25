import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
export const MCP_PROTOCOL_VERSION = '2025-11-25';
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export const mcpError = (code, message, id = null) => ({ jsonrpc: '2.0', id, error: { code, message } });

export function invalidMcpFrame(frame) {
  if (!isObject(frame)) return mcpError(-32600, 'Invalid Request');
  const { id, method, params } = frame;
  const validId = typeof id === 'string' || Number.isSafeInteger(id);
  if (frame.jsonrpc !== '2.0' || typeof method !== 'string' || !method ||
      (id !== undefined && (!validId || method.startsWith('notifications/')))) {
    return mcpError(-32600, 'Invalid Request', validId ? id : null);
  }
  if ((params !== undefined && !isObject(params)) ||
      (method === 'tools/call' && (typeof params?.name !== 'string' || !params.name ||
        (params.arguments !== undefined && !isObject(params.arguments))))) {
    return mcpError(-32602, 'Invalid params', id);
  }
  return null;
}

function defaultBridgeFile(env) {
  if (env.MIXSIAR_BRIDGE_FILE) return env.MIXSIAR_BRIDGE_FILE;
  if (env.MIXSIAR_USER_DATA) return join(env.MIXSIAR_USER_DATA, 'ai-bridge.json');
  if (process.platform === 'win32' && env.APPDATA) return join(env.APPDATA, 'MixSIAR Workbench', 'ai-bridge.json');
  return join(homedir(), '.config', 'MixSIAR Workbench', 'ai-bridge.json');
}

async function resolveApiOrigin(env) {
  const bridgePath = defaultBridgeFile(env);
  const explicit = env.MIXSIAR_API_URL;
  const origin = explicit || await readFile(bridgePath, 'utf8').then(raw => JSON.parse(raw)?.origin).catch(() => null);
  const trimmed = typeof origin === 'string' ? origin.replace(/\/+$/, '') : '';
  if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(trimmed)) return trimmed;
  throw new Error(explicit ? 'MIXSIAR_API_URL 必须是本机服务地址。' : `无法从 ${bridgePath} 读取运行中的 MixSIAR 服务地址。`);
}

export async function handleJsonRpcMessage(frame, { env, fetchImpl }) {
  const invalid = invalidMcpFrame(frame);
  if (invalid) return invalid;
  try {
    const token = env.MIXSIAR_AI_TOKEN;
    if (!token) throw new Error('未设置 MIXSIAR_AI_TOKEN 环境变量。');
    const origin = await resolveApiOrigin(env);
    const response = await fetchImpl(`${origin}/api/ai/v1/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        ...(frame.method === 'initialize' ? {} : { 'MCP-Protocol-Version': MCP_PROTOCOL_VERSION }),
      },
      body: JSON.stringify(frame),
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    });
    if (frame.id === undefined) return null;
    const data = await response.json();
    if (data?.jsonrpc === '2.0' && data.id === frame.id && ('result' in data || 'error' in data)) return data;
    throw new Error(typeof data?.error === 'string' ? data.error : `HTTP ${response.status}`);
  } catch (error) {
    return frame.id === undefined ? null : mcpError(-32603, error.message, frame.id);
  }
}

export async function runMcpBridge({
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  env = process.env,
  fetchImpl = globalThis.fetch,
} = {}) {
  const deps = { env, fetchImpl };
  let buffer = '';
  let pending = Promise.resolve();

  const writeLine = (obj) => {
    if (!obj) return;
    stdout.write(`${JSON.stringify(obj)}\n`);
  };

  const processLine = async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      writeLine({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    writeLine(await handleJsonRpcMessage(parsed, deps));
  };

  await new Promise((resolveDone) => {
    stdin.setEncoding('utf8');
    stdin.on('data', (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        pending = pending.then(() => processLine(line)).catch((err) => {
          stderr.write(`[mixsiar-mcp] ${err.stack || err.message}\n`);
        });
      }
    });
    stdin.on('end', () => {
      if (buffer.trim()) {
        const tail = buffer;
        buffer = '';
        pending = pending.then(() => processLine(tail)).catch((err) => {
          stderr.write(`[mixsiar-mcp] ${err.stack || err.message}\n`);
        });
      }
      void pending.finally(resolveDone);
    });
    stdin.on('error', (err) => {
      stderr.write(`[mixsiar-mcp] stdin error: ${err.message}\n`);
      void pending.finally(resolveDone);
    });
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  void runMcpBridge().catch((err) => {
    process.stderr.write(`[mixsiar-mcp] fatal: ${err.stack || err.message}\n`);
    process.exit(1);
  });
}
