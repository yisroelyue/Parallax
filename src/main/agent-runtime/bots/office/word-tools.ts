import { createDocumentTool } from './tools.js'

export const wordProcessTool = createDocumentTool('word_process', 'docx', '读取、创建或修改 Word（.docx）的标题、段落与表格。', {
  paragraphs: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, heading: { type: 'integer' }, index: { type: 'integer' } }, required: ['text'], additionalProperties: false }, description: '{text} 追加段落；{heading:1,text} 追加标题；{index:0,text} 修改已有段落。' },
  tables: { type: 'array', items: { type: 'array', items: { type: 'array', items: { type: 'string' } } }, description: '追加表格，每项为非空矩形二维文本数组。' },
  cells: { type: 'array', items: { type: 'object', properties: { table: { type: 'integer', minimum: 0 }, row: { type: 'integer', minimum: 0 }, column: { type: 'integer', minimum: 0 }, text: { type: 'string' } }, required: ['table', 'row', 'column', 'text'], additionalProperties: false }, description: '按表格、行、列编号修改单元格。' },
  start: { type: 'integer', minimum: 0, description: '正文块读取起点，默认 0。' },
  limit: { type: 'integer', minimum: 1, maximum: 1000, description: '读取块数，默认 200。' },
})
