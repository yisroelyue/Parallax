import { createDocumentTool } from './tools.js'

export const excelProcessTool = createDocumentTool('excel_process', 'xlsx', '读取、创建或修改 Excel（.xlsx）的工作表、单元格、公式与基础格式；不计算公式。', {
  sheets: { type: 'array', items: { type: 'object', required: ['name'], additionalProperties: false, properties: {
    name: { type: 'string' },
    rows: { type: 'array', items: { type: 'array', items: { type: ['string', 'number', 'boolean', 'null'] } }, description: '向表尾追加行。' },
    cells: { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean', 'null'] }, description: '按地址写入，例如 {B2:1200,B3:"=SUM(B2:B2)"}。' },
    freeze: { type: 'string', description: '冻结位置，例如 A2。' },
    widths: { type: 'object', additionalProperties: { type: 'number' }, description: '列宽，例如 {A:24}。' },
    numberFormats: { type: 'object', additionalProperties: { type: 'string' }, description: '单元格数字格式，例如 {B2:"0.00"}。' },
  } } },
  sheet: { type: 'string', description: '读取的工作表名称，省略时读取全部。' },
  range: { type: 'string', description: '读取区域，例如 A1:D20；默认 A1:T200。' },
})
