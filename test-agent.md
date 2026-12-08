# 从 test-agent.ts 跟读一次 Agent 执行

从示例的 `await session.run(prompt)` 开始。第一轮要求 Agent 读取 `package.json`，再把项目名称写进记忆服务。跟代码时会遇到两次“发送”：SDK 通过 **stdin/stdout 上的 JSON-RPC** 把用户输入交给本机的 `dsh` 子进程；子进程准备好上下文后，DeepSeek 适配器才通过 **HTTP POST** 请求模型。[示例入口](./test-agent.ts#L16) · [子进程的通信管道](./packages/sdk/client/src/client.ts#L226) · [模型 HTTP 请求](./packages/llm/llm-deepseek/src/adapter.ts#L151)

## 从 run 到 Agent 开始执行

1. **在脚本进程提交输入。** `HarnessSession.run()` 先用 `harness.start()` 启动或复用运行时并完成握手，再订阅会话通知。`queryInput()` 把文本包装成内容块，通过 `client.request('session/query', params)` 发送会话 ID 和输入。跨进程跟读时，从这行跳到服务端的同名 RPC 分支。[run](./packages/sdk/client/src/api.ts#L264) · [发送 session/query](./packages/sdk/client/src/client.ts#L608) · [服务端接收](./packages/sdk/server/src/server.ts#L638)
2. **在子进程把消息交给 Agent。** 第一轮的 `/dsh-doc ...` 走普通 prompt 分支。`server.prompt()` 获取或创建会话，将用户消息交给 `rec.handle.agent.followup(message)`，随即返回 `messageId`。这时 SDK 已拿到受理回执，仍在等待最终回答。[prompt 分支](./packages/sdk/server/src/server.ts#L430) · [followup 调用点](./packages/sdk/server/src/server.ts#L379)
3. **唤醒 Agent。** `followup()` 调用 `send(input, 'next-turn', true)` 将消息放入队列。首次运行时 Agent 空闲，`wakeDriver()` 将状态切到 `running` 并启动 `kick()`。接着读 `turn()`，它在每一步先调用 `preStep()`，再调用 `step()`。[入队](./packages/core/agent-loop/src/agent.ts#L168) · [唤醒](./packages/core/agent-loop/src/agent.ts#L232) · [turn 循环](./packages/core/agent-loop/src/agent.ts#L273) · [执行 step](./packages/core/agent-loop/src/agent.ts#L357)

## 跟完一轮模型与工具调用

| 顺序 | 在源码里看什么 |
| --- | --- |
| 1. 准备 system prompt 和 skills | `preStep()` 取出待处理消息，确定模型和可用工具，调用 `systemPrompt.assemble()`。随后触发 `agent/pre-step`。技能插件在这里处理显式点名的 `/dsh-doc`，将技能说明作为 `skill-invocation` 消息加入上下文。示例也检查技能目录 `skill-catalog` 是否出现。[组装系统提示](./packages/core/agent-loop/src/agent.ts#L296) · [技能处理](./packages/skill/tool-skill/src/index.ts#L198) |
| 2. 从会话历史构造请求 | `step()` 将本步需要的系统消息更新和用户消息写入会话。`buildRequest()` 用 `session.deriveMessages()` 取出模型可见的消息，把它们和工具定义放进请求。下一步通过这条路径看到先前的工具结果。[记录消息](./packages/core/agent-loop/src/agent.ts#L442) · [读取历史](./packages/core/agent-loop/src/agent.ts#L710) |
| 3. 发 HTTP，接收 LLM 输出 | `step()` 调用 `stream(request)`。默认 DeepSeek 适配器中的 `fetch(messagesURL, ...)` 向模型发 POST，随后解析响应体里的 SSE 事件。要跟 HTTP 返回后的执行，就回到 `step()` 的 `for await (const chunk of stream)`。[调用 LLM](./packages/core/agent-loop/src/agent.ts#L472) · [发出 POST](./packages/llm/llm-deepseek/src/adapter.ts#L151) · [解析响应](./packages/llm/llm-deepseek/src/adapter.ts#L179) |
| 4. 执行工具并写入 memory | 一次模型输出结束后，`step()` 提取 `tool-call` 并交给 `tools.execute()`。示例期望先由 `read` 读取文件，再由 `mcp__reference_memory__create_entities` 保存项目名。后者经 `client.callTool()` 发给独立的 MCP 记忆服务，使用脚本配置的 `memory.jsonl`。工具结果进入本轮上下文，Agent 可以继续请求模型，直到得到回答。[工具分发](./packages/core/agent-loop/src/agent.ts#L568) · [read 实现](./packages/fs/tool-fs/src/read.ts#L72) · [MCP 调用](./packages/mcp/mcp-client/src/tools.ts#L236) · [记忆文件配置](./test-agent.ts#L40) |
| 5. 将消息和结束状态送回 SDK | 在接收模型输出期间，Agent 发出 `agent/assistant-stream`；完整回复写入会话的 `assistant/message`。SDK 服务端将会话事件和状态转发给客户端。普通 prompt 的 `run()` 从本条消息的回执开始收集通知，等当前会话回到 `idle` 后返回 `RunResult`。示例的 `show()` 检查结束原因和必需操作是否出现。[流式事件](./packages/core/agent-loop/src/agent.ts#L468) · [服务端转发](./packages/sdk/server/src/server.ts#L221) · [SDK 等待 idle](./packages/sdk/client/src/api.ts#L293) · [示例断言](./test-agent.ts#L46) |

## 再看后续三种上下文来源

- **原会话历史。** 第一个 Harness 关闭后，第二个 Harness 使用相同的临时目录，按原 ID 调用 `resumeSession(session.id)`。紧接着的追问沿普通 prompt 路径执行，模型请求可以带上上一轮对话。[恢复并追问](./test-agent.ts#L20) · [SDK 恢复入口](./packages/sdk/client/src/api.ts#L117)
- **压缩后的历史。** `resumed.run('/compact')` 是一次独立调用，服务端把它路由给原生命令处理器，后者调用 `compactNow()`。这次 SDK 等待匹配 `commandId` 的完成通知。示例检查 `compact-checkpoint`，然后另发一条普通 prompt，请模型根据压缩后的上下文总结。[示例调用](./test-agent.ts#L23) · [压缩入口](./packages/compaction/command-compact/src/index.ts#L68) · [SDK 命令分支](./packages/sdk/client/src/api.ts#L270)
- **跨会话记忆。** 最后的 `fresh` 有新的会话 ID。输入只给出实体名 `agent-sample-project`，要求调用 `mcp__reference_memory__search_nodes`。这次项目名称应来自记忆服务返回的工具结果。示例检查工具调用成功，回答中的具体项目名可对照仓库的 `package.json`。[新会话查询](./test-agent.ts#L27) · [项目名称](./package.json#L2)

在调试器中，给脚本进程的 `queryInput()` 设断点，再附加到本机 `dsh` 子进程。在子进程依次观察 `followup(message)` 的输入、`fetch(messagesURL, ...)` 的请求和 `tools.execute(...)` 的参数，就能对上用户写的 prompt、模型实际看到的消息和模型请求执行的工具。
