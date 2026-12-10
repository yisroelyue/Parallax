/**
 * 待办类型 → 展示映射（图标 + 文案）：待办列表与编辑表单共用。
 * 类型集合的唯一来源在 shared（TODO_TYPES），这里只放展示层映射。
 * 图标全部来自设计稿（services/todo-icons.ts），按语义近似挑选。
 */
import type { Component } from 'vue'
import type { TodoType } from '@shared/types'
import { TODO_TYPES } from '@shared/types'
import {
  IconDesignBook,
  IconDesignFolder,
  IconDesignLayout,
  IconDesignMenu,
  IconDesignSearch,
  IconDesignWindow,
} from './todo-icons'

export const TODO_TYPE_META: Record<TodoType, { label: string; icon: Component }> = {
  optimize: { label: '优化', icon: IconDesignLayout },
  fix: { label: '修复', icon: IconDesignWindow },
  test: { label: '测试', icon: IconDesignSearch },
  design: { label: '设计', icon: IconDesignBook },
  idea: { label: '想法', icon: IconDesignMenu },
  organize: { label: '整理', icon: IconDesignFolder },
}

/** 类型选择按钮组的选项（弹窗 type-picker 用），顺序随 shared 的 TODO_TYPES。 */
export const TODO_TYPE_OPTIONS = TODO_TYPES.map((key) => ({ key, ...TODO_TYPE_META[key] }))
