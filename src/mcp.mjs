import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const base = process.env.CONTROL_ROOM_AGENT_URL;
const token = process.env.CONTROL_ROOM_AGENT_TOKEN;
if (!base || !token) throw new Error('Control Room starts this bridge for a specific PM session.');
const server = new Server({ name: 'control-room', version: '0.1.0' }, { capabilities: { tools: {} } });
const taskSchema = { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'], additionalProperties: false };
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [
  { name: 'list_team', description: 'Read this repository’s configured specialists and selected accounts. Does not expose credentials.', annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }, inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'assign_task', description: 'Assign and start a task using a specialist’s configured account/model. Creates an isolated Git worktree from committed HEAD. Cannot see uncommitted changes. Never changes accounts automatically.', inputSchema: { type: 'object', properties: { roleId: { type: 'string', description: 'Configured specialist role ID, not pm' }, title: { type: 'string' }, brief: { type: 'string', description: 'Goal, scope, done when, evidence needed and constraints' } }, required: ['roleId', 'title', 'brief'], additionalProperties: false } },
  { name: 'task_status', description: 'Read a child task’s status and latest result. A ready response is not proof the task passed acceptance.', annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }, inputSchema: taskSchema },
  { name: 'wait_for_task', description: 'Wait up to 45 seconds for a child task’s response or approval request. Returns current status if still working.', annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }, inputSchema: taskSchema }
] }));
server.setRequestHandler(CallToolRequestSchema, async request => {
  try {
    const response = await fetch(`${base}/${request.params.name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Room-Agent': token }, body: JSON.stringify(request.params.arguments || {}), signal: AbortSignal.timeout(55000) });
    const result = await response.json();
    return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: !response.ok };
  } catch (error) { return { content: [{ type: 'text', text: error.message }], isError: true }; }
});
await server.connect(new StdioServerTransport());
