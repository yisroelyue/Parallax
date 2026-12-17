"""PowerPoint 文本读取、声明式页面绘制及指定文本框修改。"""

import math
from pathlib import Path
import re
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.oxml.xmlchemy import OxmlElement
from pptx.util import Inches, Pt


def number(value, name, minimum=None, maximum=None):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(name + " 必须为有限数值")
    if (minimum is not None and value < minimum) or (maximum is not None and value > maximum):
        raise ValueError(name + " 超出允许范围")
    return value


def positive(value, name):
    if number(value, name) <= 0:
        raise ValueError(name + " 必须大于 0")
    return value


def rgb(value):
    if not isinstance(value, str) or not re.fullmatch(r"#?[0-9a-fA-F]{6}", value):
        raise ValueError("颜色必须为六位 RGB 色值")
    return RGBColor.from_string(value.lstrip("#"))


def set_opacity(color, opacity):
    # python-pptx 暂无透明度属性，集中设置 DrawingML 的 alpha 节点。
    opacity = number(opacity, "opacity", 0, 1)
    node = color._xFill.eg_colorChoice
    for previous in list(node):
        if previous.tag.endswith("}alpha"):
            node.remove(previous)
    alpha = OxmlElement("a:alpha")
    alpha.set("val", str(round(opacity * 100000)))
    node.append(alpha)


def paint(target, spec):
    if "color" in spec and "gradient" in spec:
        raise ValueError("填充的 color 与 gradient 只能指定一个")
    opacity = number(spec.get("opacity", 1), "opacity", 0, 1)
    if "gradient" in spec:
        gradient = spec["gradient"]
        target.gradient()
        target.gradient_angle = number(gradient.get("angle", 0), "angle", 0, 360)
        for stop, value in zip(target.gradient_stops, [gradient["from"], gradient["to"]]):
            stop.color.rgb = rgb(value)
            set_opacity(stop.color, opacity)
    elif "color" in spec:
        target.solid()
        target.fore_color.rgb = rgb(spec["color"])
        set_opacity(target.fore_color, opacity)
    else:
        target.background()


def add_element(slide, spec):
    bounds = [Inches(number(spec[key], key) if key in ("x", "y") else positive(spec[key], key))
              for key in ("x", "y", "width", "height")]
    kind = spec["type"]
    if kind == "text":
        shape = slide.shapes.add_textbox(*bounds)
        frame = shape.text_frame
        frame.word_wrap = True
        frame.margin_left = frame.margin_right = frame.margin_top = frame.margin_bottom = 0
        frame.vertical_anchor = {"top": MSO_ANCHOR.TOP, "middle": MSO_ANCHOR.MIDDLE,
                                 "bottom": MSO_ANCHOR.BOTTOM}[spec.get("verticalAlign", "top")]
        frame.text = spec.get("text", "")
        for paragraph in frame.paragraphs:
            paragraph.alignment = {"left": PP_ALIGN.LEFT, "center": PP_ALIGN.CENTER,
                                   "right": PP_ALIGN.RIGHT}[spec.get("align", "left")]
            for run in paragraph.runs:
                font = spec.get("font", "Microsoft YaHei")
                run.font.name = font
                run.font.size = Pt(positive(spec.get("fontSize", 18), "fontSize"))
                run.font.bold = spec.get("bold", False)
                run.font.color.rgb = rgb(spec.get("color", "222222"))
                # 显式指定东亚字体，避免中文回落到模板字体。
                east_asian = OxmlElement("a:ea")
                east_asian.set("typeface", font)
                run._r.get_or_add_rPr().append(east_asian)
    elif kind == "shape":
        shape_type = {"rectangle": MSO_SHAPE.RECTANGLE, "roundedRectangle": MSO_SHAPE.ROUNDED_RECTANGLE,
                      "ellipse": MSO_SHAPE.OVAL}[spec.get("shape", "rectangle")]
        shape = slide.shapes.add_shape(shape_type, *bounds)
        shape.shadow.inherit = False
    elif kind == "image":
        path = spec.get("path")
        if not isinstance(path, str) or not Path(path).is_absolute() or not Path(path).is_file():
            raise ValueError("图片 path 必须为存在的本地文件绝对路径")
        shape = slide.shapes.add_picture(path, *bounds)
    else:
        raise ValueError("元素 type 仅支持 text、shape、image")
    if kind != "image":
        paint(shape.fill, spec.get("fill", {}))
        if "line" in spec:
            line = spec["line"]
            shape.line.color.rgb = rgb(line["color"])
            shape.line.width = Pt(number(line.get("width", 1), "line.width", 0))
            set_opacity(shape.line.color, line.get("opacity", 1))
        else:
            shape.line.fill.background()
    if "rotation" in spec:
        shape.rotation = number(spec["rotation"], "rotation")


def handle(request, source):
    document = Presentation(str(source)) if source else Presentation()
    if request["action"] != "read" and ("size" in request or not source):
        size = request.get("size", {"width": 13.333333, "height": 7.5})
        document.slide_width = Inches(positive(size["width"], "size.width"))
        document.slide_height = Inches(positive(size["height"], "size.height"))
    if request["action"] == "read":
        start, limit = int(request.get("start", 0)), int(request.get("limit", 100))
        if start < 0 or not 1 <= limit <= 1000:
            raise ValueError("start 必须非负，limit 必须在 1 到 1000 之间")
        slides = []
        for index in range(start, min(start + limit, len(document.slides))):
            slide = document.slides[index]
            shapes = []
            for shape_index, shape in enumerate(slide.shapes):
                if shape.has_text_frame:
                    shapes.append({"index": shape_index, "text": shape.text})
                elif shape.has_table:
                    shapes.append({"index": shape_index, "rows": [[cell.text for cell in row.cells] for row in shape.table.rows]})
            slides.append({"index": index, "shapes": shapes})
        return document, {"slides": slides, "total": len(document.slides), "truncated": start + limit < len(document.slides),
                          "size": {"width": document.slide_width / 914400, "height": document.slide_height / 914400}}
    for spec in request.get("slides", []):
        custom = "elements" in spec
        if custom and ("title" in spec or "bullets" in spec):
            raise ValueError("自由排版请把 title/bullets 改为 elements 中的文本元素")
        slide = document.slides.add_slide(document.slide_layouts[6 if custom else 1])
        if "background" in spec:
            paint(slide.background.fill, spec["background"])
        if custom:
            for element in spec["elements"]:
                add_element(slide, element)
        else:
            slide.shapes.title.text = spec.get("title", "")
            frame = slide.placeholders[1].text_frame
            for index, text in enumerate(spec.get("bullets", [])):
                paragraph = frame.paragraphs[0] if index == 0 else frame.add_paragraph()
                paragraph.text = text
    for update in request.get("texts", []):
        slide_index, shape_index = update["slide"], update["shape"]
        if any(not isinstance(index, int) or index < 0 for index in (slide_index, shape_index)):
            raise ValueError("slide 和 shape 必须为非负整数")
        shape = document.slides[slide_index].shapes[shape_index]
        if not shape.has_text_frame:
            raise ValueError("目标形状不是文本框")
        shape.text = update["text"]
    return document, {}
