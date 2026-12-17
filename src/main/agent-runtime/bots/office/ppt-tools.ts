import { createDocumentTool } from './tools.js'

const color = { type: 'string', pattern: '^#?[0-9a-fA-F]{6}$', description: '六位 RGB 色值，可带 #。' }
const fill = { type: 'object', additionalProperties: false, properties: {
  color,
  opacity: { type: 'number', minimum: 0, maximum: 1, description: '不透明度，默认 1。' },
  gradient: { type: 'object', required: ['from', 'to'], additionalProperties: false, properties: {
    from: color, to: color, angle: { type: 'number', minimum: 0, maximum: 360, description: '渐变角度，默认 0。' },
  } },
}, description: '纯色或双色线性渐变；color 与 gradient 二选一，均省略时无填充。' }

export const pptProcessTool = createDocumentTool('ppt_process', 'pptx', '读取、创建或修改 PowerPoint（.pptx）。支持宽屏画布、背景、渐变、透明形状、文本样式和图片；现代排版直接传 slides.elements，无需编写 Python。', {
  size: { type: 'object', required: ['width', 'height'], additionalProperties: false, properties: {
    width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 },
  }, description: '画布宽高，单位英寸；新建默认 13.333333 × 7.5（16:9）。' },
  slides: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
    title: { type: 'string' }, bullets: { type: 'array', items: { type: 'string' } },
    background: fill,
    elements: { type: 'array', description: '按数组顺序叠放。提供 elements 时使用空白版式，标题与正文请作为文本元素添加。位置和宽高单位为英寸，字号及线宽单位为磅。', items: {
      type: 'object', required: ['type', 'x', 'y', 'width', 'height'], additionalProperties: false, properties: {
        type: { type: 'string', enum: ['text', 'shape', 'image'] },
        x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 },
        rotation: { type: 'number' },
        shape: { type: 'string', enum: ['rectangle', 'roundedRectangle', 'ellipse'], description: 'shape 类型使用，默认 rectangle。' },
        fill,
        line: { type: 'object', required: ['color'], additionalProperties: false, properties: { color, width: { type: 'number', minimum: 0 }, opacity: { type: 'number', minimum: 0, maximum: 1 } }, description: '形状边框；省略时无边框。' },
        text: { type: 'string', description: 'text 类型使用，可含换行。' },
        font: { type: 'string', description: '字体名称，默认 Microsoft YaHei。' },
        fontSize: { type: 'number', exclusiveMinimum: 0, description: '默认 18 磅。' }, color,
        bold: { type: 'boolean' },
        align: { type: 'string', enum: ['left', 'center', 'right'] },
        verticalAlign: { type: 'string', enum: ['top', 'middle', 'bottom'] },
        path: { type: 'string', description: 'image 类型使用的本地图片绝对路径；按指定宽高缩放。' },
      },
    } },
  } }, description: '追加页面；title/bullets 使用标准版式，elements 使用自由排版。' },
  texts: { type: 'array', items: { type: 'object', properties: { slide: { type: 'integer', minimum: 0 }, shape: { type: 'integer', minimum: 0 }, text: { type: 'string' } }, required: ['slide', 'shape', 'text'], additionalProperties: false }, description: '按读取结果的页号和形状号修改文本。' },
  start: { type: 'integer', minimum: 0, description: '页面读取起点，默认 0。' },
  limit: { type: 'integer', minimum: 1, maximum: 1000, description: '读取页数，默认 100。' },
})
