/** 使用真实 Python 和三种文档库检查读写；所有文件写入独立临时目录。 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { officeBotModule } from '../src/main/agent-runtime/bots/office/index'
import { officeEnvironmentTool } from '../src/main/agent-runtime/bots/office/tools'
import { wordProcessTool } from '../src/main/agent-runtime/bots/office/word-tools'
import { excelProcessTool } from '../src/main/agent-runtime/bots/office/excel-tools'
import { pptProcessTool } from '../src/main/agent-runtime/bots/office/ppt-tools'
import type { BotToolContext, BotToolDefinition } from '../src/main/agent-runtime/bot/types'

let directory: string
let ctx: BotToolContext
const python = process.env.PARALLAX_OFFICE_PYTHON
const created: string[] = []

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'parallax-office-中文-'))
  ctx = {
    sessionId: 'office-test', requestId: 'office-test', bot: { id: 'office', dataDir: directory },
    async callTool() { throw new Error('本测试不调用共享工具') },
    undo: { recordCreate(path) { created.push(path) }, recordEdit() {}, recordDelete() {} },
  }
})
after(async () => { await rm(directory, { recursive: true, force: true }) })

// 所有请求经过生产工具启动 Python，覆盖参数传递、UTF-8 解码和错误回传。
async function run(request: Record<string, unknown>, context = ctx): Promise<any> {
  const { format, ...args } = request
  const tools: Record<string, BotToolDefinition> = { docx: wordProcessTool, xlsx: excelProcessTool, pptx: pptProcessTool }
  const tool = tools[String(format)]
  if (!tool) throw new Error('仅支持 docx、xlsx、pptx')
  return tool.execute({ ...args, ...(python ? { python } : {}) }, context)
}

test('Office 身份、工具白名单及分发资产完整', async () => {
  assert.equal(officeBotModule.definition.interactionType, 'task')
  assert.equal(officeBotModule.definition.agentVisible, true)
  for (const tool of officeBotModule.tools) assert.ok(officeBotModule.definition.tools.includes(tool.name))
  assert.ok(officeBotModule.definition.tools.includes('deliver_artifact'))
  assert.ok(!officeBotModule.definition.tools.includes('office_process'))
  const environment = await officeEnvironmentTool.execute({}, ctx) as Record<string, string>
  for (const key of ['script', 'guide', 'requirements']) assert.ok((await readFile(environment[key])).length)
  const pkg = JSON.parse(await readFile('package.json', 'utf8'))
  const resources = pkg.build.extraResources.find((item: { to: string }) => item.to === 'bots')
  assert.ok(resources.filter.includes('**/*.py'))
  assert.ok(resources.filter.includes('**/requirements.txt'))
})

test('Word 中文标题、段落和表格创建、定位与另存修改，原件保留', async () => {
  const path = join(directory, '中文 周报.docx'), output = join(directory, '周报修订.docx')
  await run({ format: 'docx', action: 'create', output: path,
    paragraphs: [{ heading: 1, text: '中文周报' }, { text: '本周完成开发' }], tables: [[['事项', '状态'], ['Office', '待验收']]] })
  const original = await readFile(path)
  const result = await run({ format: 'docx', action: 'read', path })
  assert.equal(result.blocks[1].text, '本周完成开发')
  assert.equal(result.blocks[1].paragraphIndex, 1)
  assert.equal(result.blocks[2].tableIndex, 0)
  assert.equal(result.blocks[2].rows[1][1], '待验收')
  await run({ format: 'docx', action: 'edit', path, output,
    paragraphs: [{ index: 1, text: '开发和验证均完成' }], cells: [{ table: 0, row: 1, column: 1, text: '已验收' }] })
  const edited = await run({ format: 'docx', action: 'read', path: output, start: 1, limit: 1 })
  assert.equal(edited.blocks[0].text, '开发和验证均完成')
  assert.equal(edited.truncated, true)
  assert.equal((await run({ format: 'docx', action: 'read', path: output })).blocks[2].rows[1][1], '已验收')
  assert.deepEqual(await readFile(path), original)
  assert.ok(created.includes(output))
})

test('Excel 多表、数字、公式、范围读取及单元格修改', async () => {
  const path = join(directory, '预算.xlsx'), output = join(directory, '预算修订.xlsx')
  await run({ format: 'xlsx', action: 'create', output: path, sheets: [
    { name: '预算', rows: [['项目', '金额'], ['研发', 1200], ['设计', 800]], cells: { B4: '=SUM(B2:B3)' }, freeze: 'A2', widths: { A: 24 }, numberFormats: { B4: '0.00' } },
    { name: '说明', rows: [['中文说明']] },
  ] })
  const result = await run({ format: 'xlsx', action: 'read', path, sheet: '预算', range: 'A1:B4' })
  assert.equal(result.sheets[0].rows[1][1], 1200)
  assert.equal(result.sheets[0].rows[3][1], '=SUM(B2:B3)')
  assert.equal(result.formulasCalculated, false)
  await run({ format: 'xlsx', action: 'edit', path, output, sheets: [{ name: '预算', cells: { B2: 1500 } }] })
  const edited = await run({ format: 'xlsx', action: 'read', path: output, range: 'A1:B4' })
  assert.equal(edited.sheets[0].rows[1][1], 1500)
  assert.equal(edited.sheets[0].rows[3][1], '=SUM(B2:B3)')
  assert.equal(edited.sheets[1].rows[0][0], '中文说明')
  assert.equal((await run({ format: 'xlsx', action: 'read', path, range: 'A1:A1' })).sheets[0].truncated, true)
  await assert.rejects(run({ format: 'xlsx', action: 'read', path, range: 'A1:XFD200' }), /最多读取/)
})

test('PowerPoint 中文标题、要点读取、文本框修改及追加页面', async () => {
  const path = join(directory, '实施方案.pptx'), output = join(directory, '实施方案修订.pptx')
  await run({ format: 'pptx', action: 'create', output: path, slides: [{ title: '实施方案', bullets: ['完成开发', '执行测试'] }] })
  const result = await run({ format: 'pptx', action: 'read', path })
  const title = result.slides[0].shapes.find((shape: { text: string }) => shape.text === '实施方案')
  assert.ok(title)
  assert.ok(result.slides[0].shapes.some((shape: { text: string }) => shape.text.includes('执行测试')))
  await run({ format: 'pptx', action: 'edit', path, output, texts: [{ slide: 0, shape: title.index, text: '方案已验证' }], slides: [{ title: '总结', bullets: ['交付'] }] })
  const edited = await run({ format: 'pptx', action: 'read', path: output, limit: 1 })
  assert.equal(edited.total, 2)
  assert.equal(edited.truncated, true)
  assert.equal(edited.slides[0].shapes[title.index].text, '方案已验证')
})

test('拒绝覆盖、非法输入、损坏文件与取消，不损坏现有文件', async () => {
  const path = join(directory, '保护.docx')
  await writeFile(path, '原文件哨兵')
  await assert.rejects(run({ format: 'docx', action: 'create', output: path }), /输出文件已存在/)
  assert.equal(await readFile(path, 'utf8'), '原文件哨兵')
  await assert.rejects(run({ format: 'docx', action: 'read', path }))
  await assert.rejects(run({ format: 'docx', action: 'read', path: 'relative.docx' }), /绝对路径/)
  await assert.rejects(run({ format: 'xlsx', action: 'create', output: join(directory, '不匹配.docx') }), /扩展名/)
  await assert.rejects(run({ format: 'pdf', action: 'read' }), /仅支持/)
  const signal = AbortSignal.abort(new Error('取消测试'))
  await assert.rejects(run({ format: 'docx', action: 'create', output: join(directory, '已取消.docx') }, { ...ctx, signal }), /取消测试/)
  await assert.rejects(wordProcessTool.execute({ python: join(directory, 'missing-python.exe'), action: 'read', path }, ctx), /无法启动 Python/)
})

test('独立文件工具拒绝其他文件类型参数和格式覆盖', async () => {
  await assert.rejects(wordProcessTool.execute({ action: 'create', slides: [] }, ctx), /不支持参数：slides/)
  await assert.rejects(pptProcessTool.execute({ action: 'create', paragraphs: [] }, ctx), /不支持参数：paragraphs/)
  await assert.rejects(excelProcessTool.execute({ action: 'create', format: 'docx' }, ctx), /不支持参数：format/)
  await assert.rejects(pptProcessTool.execute({ action: 'create', request: {} }, ctx), /不支持参数：request/)
})

test('PPT 工具直接绘制宽屏、渐变背景、透明卡片、中文文本与图片，另存修改保留样式', async () => {
  const path = join(directory, '现代化.pptx'), output = join(directory, '现代化修订.pptx')
  const image = join(directory, '像素.png')
  await writeFile(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'))
  await run({ format: 'pptx', action: 'create', output: path, slides: [{
    background: { gradient: { from: '#0B1220', to: '16213A', angle: 45 } },
    elements: [
      { type: 'shape', shape: 'roundedRectangle', x: 1, y: 2, width: 4, height: 2, fill: { color: '22D3EE', opacity: 0.12 }, line: { color: '334155', width: 0.75, opacity: 0.8 } },
      { type: 'text', x: 1.2, y: 2.2, width: 3.6, height: 1, text: '现代化测试', fontSize: 32, bold: true, color: 'FFFFFF', align: 'center', verticalAlign: 'middle' },
      { type: 'image', x: 6, y: 2, width: 1, height: 1, path: image },
      { type: 'shape', x: 0, y: 0, width: 1, height: 0.1, fill: { gradient: { from: '22D3EE', to: '6366F1' }, opacity: 0 } },
    ],
  }] })
  const result = await run({ format: 'pptx', action: 'read', path })
  assert.ok(Math.abs(result.size.width / result.size.height - 16 / 9) < 0.00001)
  assert.equal(result.slides[0].shapes[1].text, '现代化测试')
  await run({ format: 'pptx', action: 'edit', path, output, texts: [{ slide: 0, shape: 1, text: '更新后的标题' }] })
  // 使用文档库独立读取实际成品，检查样式及元素；不只验证工具回执。
  const { stdout } = await promisify(execFile)(python || 'python', ['-B', '-X', 'utf8', '-c', `
import sys
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
p = Presentation(sys.argv[1])
s = p.slides[0]
assert len(s.shapes) == 4
assert str(s.background.fill.gradient_stops[0].color.rgb) == '0B1220'
assert s.background.fill.gradient_angle == 45
card = s.shapes[0]
assert card.left == Inches(1) and card.width == Inches(4)
assert str(card.fill.fore_color.rgb) == '22D3EE'
assert card.fill.fore_color._xFill.eg_colorChoice[0].get('val') == '12000'
assert card.line.width == Pt(0.75)
assert card.line.color._xFill.eg_colorChoice[0].get('val') == '80000'
text = s.shapes[1].text_frame
assert text.paragraphs[0].alignment == PP_ALIGN.CENTER
assert text.vertical_anchor == MSO_ANCHOR.MIDDLE
font = text.paragraphs[0].runs[0].font
assert font.name == 'Microsoft YaHei' and font.size == Pt(32) and font.bold
assert s.shapes[2].image.size == (1, 1)
assert s.shapes[3].fill.gradient_stops[0].color._xFill.eg_colorChoice[0].get('val') == '0'
q = Presentation(sys.argv[2])
assert q.slides[0].shapes[1].text == '更新后的标题'
assert q.slides[0].shapes[0].fill.fore_color._xFill.eg_colorChoice[0].get('val') == '12000'
print('ok')
`, path, output], { windowsHide: true })
  assert.equal(stdout.trim(), 'ok')
})

test('PPT 非法绘制参数失败时不发布半成品', async () => {
  const output = join(directory, '非法绘制.pptx')
  for (const element of [
    { type: 'text', width: -1 },
    { type: 'shape', fill: { color: '错误色值' } },
    { type: 'shape', fill: { color: 'FFFFFF', opacity: 2 } },
    { type: 'image', path: 'relative.png' },
  ]) {
    await assert.rejects(run({ format: 'pptx', action: 'create', output, slides: [{ elements: [
      { x: 0, y: 0, width: 1, height: 1, ...element },
    ] }] }))
    await assert.rejects(readFile(output), { code: 'ENOENT' })
  }
})
