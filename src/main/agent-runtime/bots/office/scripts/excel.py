"""Excel 多工作表、单元格和公式读写；不计算公式。"""

from openpyxl import Workbook, load_workbook
from openpyxl.utils.cell import range_boundaries


def handle(request, source):
    document = load_workbook(str(source), data_only=False) if source else Workbook()
    if request["action"] == "read":
        names = [request["sheet"]] if "sheet" in request else document.sheetnames
        area = request.get("range", "A1:T200")
        left, top, right, bottom = range_boundaries(area)
        if None in (left, top, right, bottom) or not (1 <= left <= right <= 16384 and 1 <= top <= bottom <= 1048576):
            raise ValueError("range 必须为有效的有限单元格区域，例如 A1:D20")
        if (right - left + 1) * (bottom - top + 1) * len(names) > 10000:
            raise ValueError("单次最多读取 10000 个单元格，请缩小范围或指定 sheet")
        sheets = []
        for name in names:
            sheet = document[name]
            rows = [[cell.value for cell in row] for row in sheet.iter_rows(min_row=top, max_row=min(bottom, sheet.max_row), min_col=left, max_col=min(right, sheet.max_column))]
            sheets.append({"name": name, "rows": rows, "maxRow": sheet.max_row, "maxColumn": sheet.max_column,
                           "truncated": top > 1 or left > 1 or sheet.max_row > bottom or sheet.max_column > right})
        return document, {"sheets": sheets, "range": area, "formulasCalculated": False}
    specs = request.get("sheets", [])
    if not source and specs:
        document.remove(document.active)
    for spec in specs:
        name = spec["name"]
        sheet = document[name] if name in document.sheetnames else document.create_sheet(name)
        # rows 在末尾追加；需要替换已有数据时使用 cells 精确定位。
        for row in spec.get("rows", []):
            sheet.append(row)
        for address, value in spec.get("cells", {}).items():
            sheet[address] = value
        if "freeze" in spec:
            sheet.freeze_panes = spec["freeze"]
        for column, width in spec.get("widths", {}).items():
            sheet.column_dimensions[column].width = float(width)
        for address, number_format in spec.get("numberFormats", {}).items():
            sheet[address].number_format = number_format
    return document, {}
