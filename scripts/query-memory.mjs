#!/usr/bin/env node
/**
 * 手动查询 Parallax 记忆库（只读，应用运行中也能查）。
 *
 *   scripts\query-memory.cmd                     全部有效记忆
 *   scripts\query-memory.cmd 蓝鲸                 内容包含「蓝鲸」
 *   scripts\query-memory.cmd --kind reference     只看某一类
 *   scripts\query-memory.cmd --all                含 superseded / stale
 *   scripts\query-memory.cmd --sql "select ..."   自定义只读 SQL
 *   scripts\query-memory.cmd --db D:\x.sqlite     指定库文件
 *   scripts\query-memory.cmd --json               机器可读输出
 *
 * 默认库：%USERPROFILE%\.parallax\memory\memory.sqlite
 * 表：memory(id, kind, content, sourceSegment, createdAt, updatedAt,
 *           supersedes, status)
 */
import {existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'

const KIND_LABELS = {preference: '偏好', reference: '长期资料'}
const STATUS_LABELS = {active: '有效', superseded: '已被取代', stale: '已失效'}
const READ_ONLY_PREFIXES = ['select', 'with', 'pragma', 'explain']

const HELP = `查询 Parallax 记忆库（只读）

用法: query-memory.cmd [关键词] [选项]

选项:
  --kind <preference|reference>            按类型过滤
  --all                包含 superseded / stale（默认只看 active）
  --sql "<语句>"       执行自定义只读 SQL（select/with/pragma/explain）
  --db <路径>          指定记忆库文件（默认 %USERPROFILE%\\.parallax\\memory\\memory.sqlite）
  --json               输出 JSON
  --limit <n>          最多显示 n 条
  -h, --help           显示本帮助

示例:
  query-memory.cmd
  query-memory.cmd 暗号
  query-memory.cmd --kind preference --all
  query-memory.cmd --sql "select kind, count(*) n from memory group by kind"
`

function fail(message) {
  console.error(message)
  console.error('')
  console.error(HELP)
  process.exit(2)
}

function parseArgs(argv) {
  const options = {
    db: process.env.PARALLAX_MEMORY_DB || join(homedir(), '.parallax', 'memory', 'memory.sqlite'),
    kind: null,
    all: false,
    sql: null,
    json: false,
    limit: 0,
    keywords: [],
  }
  const next = (index, label) => {
    const value = argv[index]
    if (value === undefined) fail(`${label} 缺少参数值`)
    return value
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    switch (arg) {
      case '-h':
      case '--help':
        console.log(HELP)
        process.exit(0)
      case '--db':
        options.db = next(++index, arg)
        break
      case '--kind': {
        const kind = next(++index, arg)
        if (!(kind in KIND_LABELS)) fail(`未知类型: ${kind}（可选 ${Object.keys(KIND_LABELS).join(' / ')}）`)
        options.kind = kind
        break
      }
      case '--all':
        options.all = true
        break
      case '--sql':
        options.sql = next(++index, arg)
        break
      case '--json':
        options.json = true
        break
      case '--limit': {
        const value = Number(next(++index, arg))
        if (!Number.isInteger(value) || value <= 0) fail('--limit 需要正整数')
        options.limit = value
        break
      }
      default:
        if (arg.startsWith('-')) fail(`未知参数: ${arg}`)
        options.keywords.push(arg)
    }
  }
  return options
}

function timeLabel(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value ?? '')
  return date.toLocaleString('zh-CN', {hour12: false})
}

/** 只读打开；库文件不存在时给出提示而不是创建空库。 */
function openDatabase(file) {
  if (!existsSync(file)) {
    console.log(`记忆库还不存在：${file}`)
    console.log('应用第一次写入记忆后会自动创建；也可以先跑一次 /archive。')
    process.exit(0)
  }
  try {
    return new DatabaseSync(file, {readOnly: true})
  } catch (error) {
    console.error(`打开记忆库失败：${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
}

function assertReadOnly(sql) {
  const head = sql.trim().replace(/^\(+/, '').toLowerCase()
  if (!READ_ONLY_PREFIXES.some((prefix) => head.startsWith(prefix))) {
    fail('只允许只读查询（select / with / pragma / explain）')
  }
  const body = sql.trim().replace(/;\s*$/, '')
  if (body.includes(';')) fail('一次只能执行一条语句')
}

function runCustomSql(db, sql, json) {
  assertReadOnly(sql)
  let rows
  try {
    rows = db.prepare(sql).all()
  } catch (error) {
    console.error(`SQL 执行失败：${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
  if (json) {
    console.log(JSON.stringify(rows, null, 2))
    return
  }
  if (!rows.length) {
    console.log('（没有结果）')
    return
  }
  rows.forEach((row, index) => {
    console.log(`[${index + 1}]`)
    for (const [key, value] of Object.entries(row)) {
      const text = value === null || value === undefined ? '' : String(value)
      console.log(`  ${key.padEnd(14)} ${text.length > 200 ? `${text.slice(0, 200)}…` : text}`)
    }
    console.log('')
  })
}

function runMemoryQuery(db, options, json) {
  const keyword = options.keywords.join(' ').trim()
  const clauses = []
  const params = []
  if (!options.all) clauses.push("status = 'active'")
  if (options.kind) {
    clauses.push('kind = ?')
    params.push(options.kind)
  }
  if (keyword) {
    clauses.push('instr(content, ?) > 0')
    params.push(keyword)
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const limit = options.limit ? `LIMIT ${options.limit}` : ''
  const rows = db
    .prepare(
      `SELECT id, kind, content, sourceSegment, createdAt, updatedAt, supersedes, status
       FROM memory ${where}
       ORDER BY updatedAt DESC ${limit}`,
    )
    .all(...params)

  if (json) {
    console.log(JSON.stringify(rows, null, 2))
    return
  }

  const counts = {active: 0, superseded: 0, stale: 0}
  for (const row of rows) {
    if (row.status in counts) counts[row.status] += 1
  }
  const filters = [
    options.all ? '全部状态' : '仅 active',
    options.kind ? KIND_LABELS[options.kind] : '全部类型',
    keyword ? `内容含「${keyword}」` : null,
  ].filter(Boolean)

  console.log(`记忆库：${options.db}`)
  console.log(`筛选：${filters.join(' · ')}`)
  console.log(
    `共 ${rows.length} 条（有效 ${counts.active}，已被取代 ${counts.superseded}，已失效 ${counts.stale}）`,
  )
  console.log('')

  if (!rows.length) {
    console.log('（没有匹配的记忆）')
    return
  }

  rows.forEach((row, index) => {
    const kind = KIND_LABELS[row.kind] ?? row.kind
    const status = STATUS_LABELS[row.status] ?? row.status
    const stale = row.status === 'active' ? '' : ` · ${status}`
    console.log(`[${index + 1}] ${kind} · ${timeLabel(row.updatedAt)}${stale} · ${row.id}`)
    console.log(String(row.content ?? '').replace(/\r?\n/g, '\n    '))
    console.log('')
  })
}

const options = parseArgs(process.argv.slice(2))
const db = openDatabase(options.db)
try {
  if (options.sql) runCustomSql(db, options.sql, options.json)
  else runMemoryQuery(db, options, options.json)
} finally {
  db.close()
}
