import { DeepSeekHarness } from './packages/sdk/client/src/api.ts'

await using harness = new DeepSeekHarness({
  dshBin: './apps/cli/src/bin.ts',
  patches: ['./apps/cli/src/sdk-source.cordis.patch.yml'],
  env: { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=tsx/esm`.trim() },
})
const session = harness.session()
const prompt = process.argv[2] ?? '请读取当前目录的 package.json，告诉我项目名称。'
const result = await session.run(prompt)
console.log(result.finalResponse)
