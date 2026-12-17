"""Office 脚本统一入口：从标准输入读取 JSON，向标准输出返回 UTF-8 JSON。"""

import json
import os
from pathlib import Path
import sys
import tempfile


def process(request):
    if not isinstance(request, dict):
        raise ValueError("请求必须为 JSON 对象")
    kind, action = request.get("format"), request.get("action")
    if kind not in ("docx", "xlsx", "pptx") or action not in ("read", "create", "edit"):
        raise ValueError("仅支持 docx/xlsx/pptx 的 read/create/edit")
    source = None
    if action != "create":
        source = document_path(request.get("path"), kind)
        if not source.is_file():
            raise ValueError("源文件不存在")
    output = None
    if action != "read":
        output = document_path(request.get("output"), kind)
        if source and source.resolve() == output.resolve():
            raise ValueError("必须另存为新文件，不能覆盖源文件")
        if output.exists():
            raise ValueError("输出文件已存在，请使用新文件名")
    if kind == "docx":
        from word import handle
    elif kind == "xlsx":
        from excel import handle
    else:
        from slides import handle
    document, result = handle(request, source)
    if output:
        output.parent.mkdir(parents=True, exist_ok=True)
        # 完整保存后以独占方式发布，避免失败时留下损坏成品或覆盖并发创建的文件。
        descriptor, temporary = tempfile.mkstemp(suffix="." + kind, dir=output.parent)
        os.close(descriptor)
        try:
            document.save(temporary)
            os.link(temporary, output)
        finally:
            os.unlink(temporary)
        result = {"output": str(output), "bytes": output.stat().st_size}
    return {"ok": True, **result}


def document_path(value, kind):
    if not isinstance(value, str) or not Path(value).is_absolute():
        raise ValueError("文件路径必须为绝对路径")
    path = Path(value)
    if path.suffix.lower() != "." + kind:
        raise ValueError("文件扩展名必须与 format 一致")
    return path


if __name__ == "__main__":
    try:
        result = process(json.load(sys.stdin))
        print(json.dumps(result, ensure_ascii=False, default=str))
    except Exception as error:
        message = str(error)
        if isinstance(error, ModuleNotFoundError):
            message = "缺少 Python 依赖，请先询问用户是否安装；获得明确同意后才使用当前解释器执行 -m pip install -r requirements.txt：" + message
        print(json.dumps({"ok": False, "error": message}, ensure_ascii=False))
        sys.exit(1)
