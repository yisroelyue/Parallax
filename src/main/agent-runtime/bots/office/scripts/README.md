# Office 内置脚本

按文件类型调用独立工具：`word_process({...})`、`excel_process({...})`、`ppt_process({...})`。操作字段直接作为工具参数，可选 `python` 指定解释器绝对路径；不需要 `format` 或 `request` 包装。成功 `ok: true`，失败抛出错误。全部使用 UTF-8。

执行层共用 `office.py` 与进程保护逻辑。仅手动执行此内部入口时，在标准输入 JSON 中额外指定 `format: "docx" | "xlsx" | "pptx"`；标准输出为单个 JSON，失败 `ok: false` 且进程退出码为 1。

## 环境

需要 Python 3.10 或更高版本及 requirements.txt 中的依赖。不预先检查环境，直接处理文件；仅在实际缺少程序或依赖失败后询问用户是否安装，明确同意后才在 `office_environment` 返回的 venv 中安装。工具本身不自动联网或安装依赖。

Windows PowerShell 示例（路径使用工具实际返回值替换）：

```powershell
python -m venv 'Bot 数据目录/venv'
& 'Bot 数据目录/venv/Scripts/python.exe' -m pip install -r '脚本目录/requirements.txt'
```

## 通用请求

- `action`：`read`、`create` 或 `edit`。
- `path`：读取和修改时必填的源文件绝对路径。
- `output`：创建和修改时必填的新文件绝对路径，扩展名必须匹配调用的工具；不允许覆盖已有文件或源文件。
- 写入成功返回 `output` 和 `bytes`；错误时不生成半成品。无需 Microsoft Office。
- 优先使用工具已有参数；仅超出能力范围时使用相应 Python 库编写专用脚本。

## Word

调用 `word_process`，创建示例（路径请替换为实际绝对路径）：

```json
{"action":"create","output":"C:/临时目录/周报.docx","paragraphs":[{"heading":1,"text":"项目周报"},{"text":"本周完成 Office Bot。"}],"tables":[[["事项","状态"],["开发","完成"]]]}
```

读取：`{"action":"read","path":"绝对路径.docx","start":0,"limit":200}`，按正文顺序返回 `blocks`、`total` 和 `truncated`。`start` 为正文块偏移，`limit` 为块数（1 到 1000）。正文块包含 `index`，段落另含 `paragraphIndex`，表格另含 `tableIndex`，后二者用于编辑。不提取页眉页脚、文本框及图片文字。

修改：`{"action":"edit","path":"源绝对路径.docx","output":"新绝对路径.docx","paragraphs":[{"index":1,"text":"更新后的正文"}],"cells":[{"table":0,"row":1,"column":1,"text":"已验收"}]}`。`paragraphs` 中无 index 的条目追加到末尾；`tables` 也在末尾追加。所有编辑索引均从 0 开始。整个段落或单元格赋值会重置内部 runs 格式。

## Excel

调用 `excel_process`：

```json
{"action":"create","output":"C:/临时目录/预算.xlsx","sheets":[{"name":"预算","rows":[["项目","金额"],["研发",1200],["设计",800]],"cells":{"B4":"=SUM(B2:B3)"},"freeze":"A2","widths":{"A":24},"numberFormats":{"B4":"0.00"}}]}
```

读取：`{"action":"read","path":"绝对路径.xlsx","sheet":"预算","range":"A1:D20"}`。省略 sheet 时读取全部工作表；默认 range 为 `A1:T200`，全部表合计最多 10000 个单元格。返回每表的 `rows`、`maxRow`、`maxColumn`、`truncated` 以及读取范围。日期输出为字符串，公式为原公式文本，不计算。

修改使用 `action: "edit"`、path、output 与 sheets。已有表保留，未知表名创建新表；rows 向表尾追加，cells 按地址修改。以 `=` 开头的字符串作为公式写入，普通文本可前置单引号。复杂绘图等对象可能在往返保存时丢失，原文件应保留。

## PowerPoint

调用 `ppt_process`：

```json
{"action":"create","output":"C:/临时目录/方案.pptx","slides":[{"title":"实施方案","bullets":["目标：完成首版","计划：开发、验证、交付"]}]}
```

读取：`{"action":"read","path":"绝对路径.pptx","start":0,"limit":100}`，返回 `slides`、`total`、`truncated` 和英寸单位的画布 `size`，每页列出顶层文本框的文本与表格数据。start 为幻灯片偏移，limit 为页数（1 到 1000）。不递归解析组合形状，不识别图片文字或提取备注。

修改：`{"action":"edit","path":"源绝对路径.pptx","output":"新绝对路径.pptx","texts":[{"slide":0,"shape":0,"text":"修改后的标题"}],"slides":[{"title":"追加页面","bullets":["结论"]}]}`。slide 和 shape 使用读取结果中的 0 起始编号；修改文本框会重置内部 runs 格式。已有文档默认保留画布尺寸。

### 自由排版

新建默认 16:9（13.333333 × 7.5 英寸），可通过 `size: {width, height}` 指定画布。每页提供 `elements` 时使用空白版式，标题正文也应作为文本元素添加，不与 `title/bullets` 混用。元素按数组顺序叠放，坐标和宽高单位为英寸，字号和线宽单位为磅。

```json
{"action":"create","output":"C:/临时目录/现代方案.pptx","slides":[{"background":{"gradient":{"from":"0B1220","to":"16213A","angle":45}},"elements":[{"type":"shape","shape":"roundedRectangle","x":1,"y":3,"width":4,"height":2,"fill":{"color":"22D3EE","opacity":0.12},"line":{"color":"334155","width":0.75}},{"type":"text","x":1,"y":1,"width":10,"height":1.2,"text":"现代化方案","fontSize":48,"bold":true,"color":"FFFFFF"}]}]}
```

- 通用字段：`type`、`x`、`y`、`width`、`height`，可选 `rotation`（度）。宽高必须大于 0。
- `text`：`text` 文本，可选 `font`（默认 Microsoft YaHei）、`fontSize`（默认 18）、`color`、`bold`、`align`（left/center/right）、`verticalAlign`（top/middle/bottom）。
- `shape`：`shape` 为 rectangle、roundedRectangle 或 ellipse，默认 rectangle；支持 `fill` 与 `line`。
- `image`：`path` 为本地图片绝对路径，按指定宽高缩放；不自动下载或裁切。
- `fill` 与页面 `background`：`{color, opacity?}` 纯色，或 `{gradient: {from, to, angle?}, opacity?}` 双色线性渐变。颜色为六位 RGB，可带 #；opacity 为 0 到 1，默认 1；渐变角度为 0 到 360，默认 0。不提供填充时元素无填充。
- `line`：`{color, width?, opacity?}`，默认线宽 1 磅、不透明；不提供时无边框。
- 目前不支持声明式图表、动画、任意组合形状或视觉渲染预览；超出能力时才考虑专用脚本。
