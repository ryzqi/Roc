#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Audit Roc renderer design-system contracts and retained general UI rules."""

import os
import re
import sys
from pathlib import Path

MARKUP_EXTENSIONS = {".tsx", ".jsx", ".vue", ".html"}
SUPPORTED_EXTENSIONS = MARKUP_EXTENSIONS | {".css", ".ts"}

# DS-003 (maskClosable) and DS-005 (financial table alignment) were removed:
# neither describes Roc's current Dialog and table component contracts.
RULES = [
    {
        "id": "DS-001",
        "name": "粗黑边框与硬编码纯黑",
        "severity": "WARNING",
        "pattern": r"(border-(?:black|gray-800|gray-900)|1px\s+solid\s+#000000|1px\s+solid\s+black)",
        "message": "检测到粗黑或深黑硬编码边框。优先使用语义边框 Token 与微边框。",
    },
    {
        "id": "DS-002",
        "name": "危险操作样式违规",
        "severity": "ERROR",
        "pattern": r"""(?:variant=["']primary["'][^>]*?(?:bg-red|text-red|bg-rose)|btn-primary[^>]*?(?:danger|delete))""",
        "message": "危险操作必须使用标准 danger 语义，不得通过 primary 样式涂红。",
    },
    {
        "id": "DS-004",
        "name": "占位说明废话",
        "severity": "WARNING",
        "pattern": r"(?:这里展示了所有|请在这里输入该|用于展示.*?列表的信息)",
        "message": "检测到冗余占位说明；使用精准标签和排版表达信息。",
    },
    {
        "id": "DS-006",
        "name": "操作按钮写死固定宽度",
        "severity": "WARNING",
        "pattern": r'<(?:button|Button)[^>]*?\b(?:w-20|w-16|w-24|w-\[80px\]|w-\[72px\])\b',
        "message": "操作按钮不应依赖固定宽度；使用弹性布局和最小宽度。",
    },
    {
        "id": "DS-007",
        "name": "紧缩行高导致多语言变音符号削顶",
        "severity": "WARNING",
        "pattern": r'\b(?:leading-none|leading-tight|line-height:\s*1(?:px|rem|em|;)|\bleading-\[1\])\b',
        "message": "检查紧缩行高是否会裁切多语言变音符号。",
    },
    {
        "id": "DS-008",
        "name": "常规内容卡片滥用大阴影",
        "severity": "WARNING",
        "pattern": r'<(?:Card|\w+Card)[^>]*?\b(?:shadow-lg|shadow-xl|shadow-2xl)\b',
        "message": "常规卡片应优先使用微边框；大阴影仅用于真实浮层。",
    },
    {
        "id": "DS-009",
        "name": "裸写 outline-none 且缺失键盘聚焦外框",
        "severity": "WARNING",
        "pattern": r'<(?:button|Button|a|input|select)[^>]*?\b(?:outline-none|focus:outline-none)\b(?![^>]*?\b(?:focus-visible:ring|focus:ring)\b)',
        "message": "交互控件清除 outline 时必须补齐可见键盘焦点。",
    },
]

LEGACY_TOKEN_PATTERN = re.compile(
    r"(?<![\w-])(?:border-line-soft|border-line|text-muted|text-subtle|text-ink|text-text|"
    r"bg-surface-strong|bg-surface|bg-bg-soft|bg-bg|text-accent-deep|bg-accent-deep|border-accent-deep|"
    r"text-accent|bg-accent|border-accent|text-st-ok|text-st-warn|text-st-bad|text-st-info|"
    r"bg-st-ok|bg-st-warn|bg-st-bad|bg-st-info|border-st-ok|border-st-warn|border-st-bad|border-st-info)(?![\w-])"
    r"|var\(\s*--(?:line-strong|line-soft|surface-strong|surface-card|mac-hairline|"
    r"r-xs|r-sm|r-md|r-lg|ease-soft|line|muted|ink|surface|subtle|bg-soft|bg|text)\s*(?:,|\))"
    r"|(?:^|[;{]\s*)--(?:ink|text|muted|subtle|bg|bg-soft|surface|surface-strong|surface-card|"
    r"line-soft|line|line-strong|mac-hairline|r-xs|r-sm|r-md|r-lg|ease-soft)\s*:"
    r"|(?:^|[;{]\s*)--color-(?:ink|text|muted|subtle|bg|bg-soft|surface|surface-strong|line-soft|line|"
    r"accent|accent-deep|st-ok|st-warn|st-bad|st-info)\s*:"
)
HEX_COLOR_PATTERN = re.compile(r"(?<![\w-])#[0-9a-fA-F]{3,8}\b")
DETAILS_PATTERN = re.compile(r"<details\b")
RECT_PATTERN = re.compile(r"getBoundingClientRect\s*\(")
RECT_REASON_PATTERN = re.compile(r"^\s*//\s*ROC-005:\s*(\S.*?)?\s*$")


def violation(rule_id, name, severity, line, message, snippet=None):
    result = {
        "id": rule_id,
        "rule": name,
        "severity": severity,
        "line": line,
        "message": message,
    }
    if snippet:
        result["code_snippet"] = snippet.strip()[:100]
    return result


def line_for_offset(content, offset):
    return content.count("\n", 0, offset) + 1


def has_outer_components_layer(content):
    stripped = content.strip()
    marker = "@layer components {"
    if not stripped.startswith(marker) or stripped.count(marker) != 1:
        return False

    open_index = stripped.index("{")
    depth = 1
    quote = None
    comment = False
    index = open_index + 1
    while index < len(stripped):
        char = stripped[index]
        next_char = stripped[index + 1] if index + 1 < len(stripped) else ""
        if comment:
            if char == "*" and next_char == "/":
                comment = False
                index += 2
                continue
            index += 1
            continue
        if quote:
            if char == chr(92):
                index += 2
                continue
            if char == quote:
                quote = None
            index += 1
            continue
        if char == "/" and next_char == "*":
            comment = True
            index += 2
            continue
        if char in {"'", '"'}:
            quote = char
            index += 1
            continue
        if char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return index == len(stripped) - 1
        index += 1
    return False


def audit_file(file_path: Path):
    violations = []
    try:
        content = file_path.read_text(encoding="utf-8")
    except Exception as error:
        return [violation("IO-ERR", "读取失败", "ERROR", 0, str(error))]

    suffix = file_path.suffix.lower()
    lines = content.splitlines()

    if suffix in MARKUP_EXTENSIONS:
        for rule in RULES:
            pattern = re.compile(rule["pattern"], re.IGNORECASE)
            for index, line in enumerate(lines, start=1):
                if pattern.search(line):
                    violations.append(violation(
                        rule["id"], rule["name"], rule["severity"], index,
                        rule["message"], line
                    ))

    if suffix in {".tsx", ".css"}:
        # CSS permits whitespace, including newlines, before a declaration's
        # colon. Scan the source as a whole so split legacy aliases cannot evade
        # the check, then preserve one diagnostic per source line.
        legacy_lines = set()
        for match in LEGACY_TOKEN_PATTERN.finditer(content):
            leading = len(match.group()) - len(match.group().lstrip(";{ \t\r\n"))
            legacy_lines.add(content.count("\n", 0, match.start() + leading) + 1)
        for index in sorted(legacy_lines):
            violations.append(violation(
                "ROC-001", "废弃语义 Token", "ERROR", index,
                "发现旧 Tailwind Token 类或 CSS 变量；迁移到显式语义 Token。",
                lines[index - 1]
            ))

    is_global_style = any(
        file_path.parts[index:index + 2] == ("renderer", "styles")
        for index in range(len(file_path.parts) - 1)
    )
    if suffix == ".css" and not is_global_style:
        if not has_outer_components_layer(content):
            violations.append(violation(
                "ROC-002", "业务 CSS 未完整进入 components layer", "ERROR", 1,
                "整个业务 CSS 文件必须由单一 @layer components 包裹，不允许留下未分层规则。"
            ))

    if suffix == ".tsx":
        for match in HEX_COLOR_PATTERN.finditer(content):
            line = line_for_offset(content, match.start())
            violations.append(violation(
                "ROC-003", "TSX 中硬编码色值", "ERROR", line,
                "TSX 不得直接声明 HEX 颜色；使用语义 Token，外部库 fallback 放入独立 fallback 模块。",
                lines[line - 1] if line <= len(lines) else None
            ))

    if suffix == ".tsx":
        matches = list(DETAILS_PATTERN.finditer(content))
        if len(matches) > 3:
            violations.append(violation(
                "ROC-004", "单文件原生 details 数量过多", "WARNING", line_for_offset(content, matches[3].start()),
                "单文件超过 3 个原生 details；评估是否应统一为共享的结构化详情组件。"
            ))

    if suffix in {".tsx", ".ts"}:
        # Match the whole source so a newline before "(" does not hide a call.
        measurements_by_line = {}
        for match in RECT_PATTERN.finditer(content):
            line = line_for_offset(content, match.start())
            measurements_by_line[line] = measurements_by_line.get(line, 0) + 1
        # Reasons belong to the immediately following measurement line, never a
        # file or directory. Reviewers still check why an observer is insufficient.
        for index, source_line in enumerate(lines):
            reason = RECT_REASON_PATTERN.fullmatch(source_line)
            if reason:
                following = lines[index + 1] if index + 1 < len(lines) else ""
                if not reason.group(1) or following.lstrip().startswith("//") or index + 2 not in measurements_by_line:
                    violations.append(violation(
                        "ROC-005", "无效的同步测量理由", "WARNING", index + 1,
                        "ROC-005 注释须写明同步测量原因，且紧邻下一行的几何读取。",
                        source_line
                    ))
                continue
            if source_line.lstrip().startswith("//"):
                continue
            previous = RECT_REASON_PATTERN.fullmatch(lines[index - 1]) if index > 0 else None
            if previous and previous.group(1):
                continue
            for _ in range(measurements_by_line.get(index + 1, 0)):
                violations.append(violation(
                    "ROC-005", "手写 DOM 几何读取", "WARNING", index + 1,
                    "优先使用 ResizeObserver 或共享测量；确需同步测量时在上一行用 // ROC-005: 写明原因。",
                    source_line
                ))

    return violations


def main():
    target = sys.argv[1] if len(sys.argv) > 1 else "src/renderer"
    target_path = Path(target).resolve()

    if not target_path.exists():
        print("目标不存在： " + str(target_path), file=sys.stderr)
        return 2

    if target_path.is_file():
        if target_path.suffix.lower() not in SUPPORTED_EXTENSIONS:
            print("不支持的源码文件类型：" + str(target_path), file=sys.stderr)
            return 2
        files_to_check = [target_path]
    else:
        files_to_check = []
        scan_errors = []

        def onerror(error):
            scan_errors.append(error)

        for directory, _, filenames in os.walk(target_path, onerror=onerror):
            files_to_check.extend(
                Path(directory) / name for name in filenames
                if Path(name).suffix.lower() in SUPPORTED_EXTENSIONS
            )

        if scan_errors:
            for error in scan_errors:
                print("目录扫描失败：" + str(error), file=sys.stderr)
            return 2

    files_to_check.sort()
    if not files_to_check:
        print("未找到受支持的源码文件（.tsx、.jsx、.vue、.html、.css、.ts）。", file=sys.stderr)
        return 2

    print("[Roc Design Linter] 正在走查设计系统规则: " + str(target_path))
    print("发现目标待测代码文件: " + str(len(files_to_check)) + " 个\n")

    total_errors = 0
    total_warnings = 0
    for file_path in files_to_check:
        results = audit_file(file_path)
        if not results:
            continue
        try:
            display_path = str(file_path.relative_to(target_path)) if target_path.is_dir() else file_path.name
        except ValueError:
            display_path = str(file_path)
        print("文件: " + display_path)
        for result in results:
            if result["severity"] == "ERROR":
                total_errors += 1
                color_tag = "[ERROR]"
            else:
                total_warnings += 1
                color_tag = "[WARN]"
            print("  Line " + str(result["line"]) + " " + color_tag + " (" + result["id"] + " " + result["rule"] + "): " + result["message"])
            if "code_snippet" in result:
                print("    代码片段: " + result["code_snippet"])
        print()

    print("走查完成： " + str(total_errors) + " errors, " + str(total_warnings) + " warnings.")
    return 1 if total_errors else 0


if __name__ == "__main__":
    sys.exit(main())
