// 在仓库根目录设置 DEEPSEEK_API_KEY，然后运行 node --import tsx/esm test-agent.ts。
// 首次安装记忆服务：npm install --prefix .cache/agent-sample --no-save --no-package-lock @modelcontextprotocol/server-memory@2026.7.4
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { DeepSeekHarness } from './packages/sdk/client/src/api.ts'
import type { RunResult } from './packages/sdk/client/src/types.ts'

const home = await mkdtemp(join(tmpdir(), 'dsh-agent-sample-'))
console.log('本次会话和记忆的保存目录', home)

await using firstHost = openHarness()
const session = firstHost.session()
const prompt = '/dsh-doc 请用 read 读取当前目录的 package.json。再调用 mcp__reference_memory__create_entities，'
  + '创建名为 agent-sample-project 的 project 实体，把读到的项目名称写入 observations，然后告诉我项目名称。'
show(await session.run(prompt), 'user', 'skill-catalog', 'skill-invocation', 'read', 'mcp__reference_memory__create_entities')
await firstHost.close()

// 关闭前一个进程后，用同一 ID 从磁盘恢复历史。
await using nextHost = openHarness()
const resumed = await nextHost.resumeSession(session.id)
show(await resumed.run('只根据上轮对话，刚才读到的项目名称是什么？'))
show(await resumed.run('/compact'), 'compact-checkpoint')
show(await resumed.run(process.argv[2] ?? '根据压缩后的上下文，概括我们完成的操作。'))

// 新会话只收到查询条件。项目名称由独立的记忆服务返回。
const fresh = nextHost.session()
show(await fresh.run('调用 mcp__reference_memory__search_nodes 查找 agent-sample-project，读出其中保存的项目名称。'),
  'mcp__reference_memory__search_nodes')

function openHarness() {
  return new DeepSeekHarness({
    dshHome: home,
    dshBin: './apps/cli/src/bin.ts',
    patches: ['./apps/cli/src/sdk-source.cordis.patch.yml', './apps/cli/config/examples/mcp-memory/mcp-reference-memory.cordis.yml'],
    env: {
      ...process.env,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=tsx/esm`.trim(),
      PATH: [join(import.meta.dirname, '.cache/agent-sample/node_modules/.bin'), process.env.PATH].join(delimiter),
      MEMORY_FILE_PATH: join(home, 'memory.jsonl'),
    },
  })
}

/** 打印已写入的消息来源和执行成功的工具；缺少本轮关键操作时停在该轮。 */
function show(result: RunResult, ...required: string[]) {
  const successful = new Set(result.events.flatMap(e =>
    e.type === 'tool/result' && !e.data.message.isError ? [e.data.message.toolCallId] : []))
  const actions = result.events.flatMap(e => {
    if (e.type === 'user/message') return [String(e.data.source.kind)]
    if (e.type === 'tool/call' && successful.has(e.data.callId)) return [e.data.name]
    return []
  })
  console.log(result.sessionId, actions.join(' → '), result.finalResponse)
  if (result.finishReason !== 'completed') {
    const end = result.events.findLast(e => e.type === 'turn/end')
    throw new Error(result.finalResponse || JSON.stringify(end?.data.reason) || String(result.finishReason))
  }
  for (const name of required) {
    if (!actions.includes(name)) throw new Error(`本轮缺少操作 ${name}，请查看上方会话目录中的事件记录。`)
  }
}
