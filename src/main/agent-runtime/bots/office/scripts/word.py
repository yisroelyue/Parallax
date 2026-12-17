"""Word 正文段落、标题及表格的读取和编辑。"""

from docx import Document


def handle(request, source):
    document = Document(str(source)) if source else Document()
    if request["action"] == "read":
        start = int(request.get("start", 0))
        limit = int(request.get("limit", 200))
        if start < 0 or not 1 <= limit <= 1000:
            raise ValueError("start 必须非负，limit 必须在 1 到 1000 之间")
        blocks = list(document.iter_inner_content())
        paragraph_index = 0
        table_index = 0
        items = []
        for index, block in enumerate(blocks):
            if hasattr(block, "rows"):
                if start <= index < start + limit:
                    items.append({"index": index, "tableIndex": table_index, "type": "table", "rows": [[cell.text for cell in row.cells] for row in block.rows]})
                table_index += 1
            else:
                if start <= index < start + limit:
                    items.append({"index": index, "paragraphIndex": paragraph_index, "type": "paragraph", "text": block.text})
                paragraph_index += 1
        return document, {"blocks": items, "total": len(blocks), "truncated": start + limit < len(blocks)}
    for update in request.get("paragraphs", []):
        if "index" in update:
            index = update["index"]
            if not isinstance(index, int) or not 0 <= index < len(document.paragraphs):
                raise ValueError("段落 index 超出范围")
            document.paragraphs[index].text = update["text"]
        elif "heading" in update:
            document.add_heading(update["text"], level=int(update["heading"]))
        else:
            document.add_paragraph(update["text"])
    for rows in request.get("tables", []):
        if not rows or not rows[0] or any(len(row) != len(rows[0]) for row in rows):
            raise ValueError("表格必须为非空矩形数组")
        table = document.add_table(rows=0, cols=len(rows[0]))
        table.style = "Table Grid"
        for row in rows:
            for cell, value in zip(table.add_row().cells, row):
                cell.text = str(value)
    for update in request.get("cells", []):
        indices = [update[key] for key in ("table", "row", "column")]
        if any(not isinstance(index, int) or index < 0 for index in indices):
            raise ValueError("表格索引必须为非负整数")
        table, row, column = indices
        document.tables[table].rows[row].cells[column].text = str(update["text"])
    return document, {}
