import { watch, type Ref } from 'vue'
import { toPlain } from '@shared/plain'
import { chat } from './chat'
import { showToast } from '../../services/toast'

const actions = ['send', 'switchEntity', 'answer', 'cancel', 'cancelQuestion', 'retryLast',
  'clearContext', 'refreshContacts', 'addLocalMessage', 'addLocalNotice'] as const
type Action = typeof actions[number]
type Command = { action: Action; args: unknown[]; key: string; epoch: number; question?: string }

// 只同步展示数据，不传输入草稿、附件原文或整个会话日志。
function liveState() {
  const state = chat.state
  const view = chat.conversation(state.activeEntityKey)
  return {
    key: state.activeEntityKey, transient: chat.transient, question: state.question,
    view: {
      sessionId: view.sessionId, epoch: view.epoch, revision: view.revision, status: view.status,
      streaming: view.streaming, failed: view.failed, draft: view.draft,
      queuedTexts: view.queuedTexts, scrollToUserRequest: view.scrollToUserRequest,
    },
  }
}

type Snapshot = ReturnType<typeof liveState> & {
  messages?: typeof chat.state.messages
  bots?: typeof chat.state.bots
}

/** 常驻窗口是唯一消费流和排队的视图。对话窗打开时补齐历史，流式更新只传变化部分。 */
export function serveConversation(visible: Ref<boolean>, clearCurrent: () => Promise<void>) {
  const api = window.parallax.summon
  let timer: ReturnType<typeof setTimeout> | undefined
  let history = true
  let contacts = true
  function publish() {
    if (!visible.value) return
    const snapshot: Snapshot = liveState()
    if (history) snapshot.messages = chat.state.messages
    if (contacts) snapshot.bots = chat.state.bots
    history = contacts = false
    void api.bridge(toPlain(snapshot))
  }
  function schedule() {
    if (!visible.value || timer) return
    timer = setTimeout(() => { timer = undefined; publish() }, 40)
  }
  const stops = [
    watch(() => visible.value && liveState(), schedule, { deep: true }),
    watch(() => visible.value && [chat.state.activeEntityKey, chat.state.messages], () => {
      history = true
      schedule()
    }, { deep: true }),
    watch(() => visible.value && chat.state.bots, () => { contacts = true; schedule() }, { deep: true }),
    api.onVisible(open => {
      visible.value = open
      if (open) { history = contacts = true; publish() }
    }),
    api.onBridge(value => {
      if (value === 'ready') {
        visible.value = true
        history = contacts = true
        publish()
        return
      }
      const cmd = value as Command
      if (!cmd || !actions.includes(cmd.action) || !Array.isArray(cmd.args)) return
      if (cmd.key !== chat.state.activeEntityKey || cmd.epoch !== chat.conversation(cmd.key).epoch ||
          (['answer', 'cancelQuestion'].includes(cmd.action) && cmd.question !== chat.state.question?.id)) {
        void api.bridge('stale')
        return
      }
      const execute = cmd.action === 'clearContext' ? clearCurrent : chat[cmd.action] as (...args: unknown[]) => unknown
      void Promise.resolve(execute(...cmd.args)).then(() => {
        if (cmd.action === 'clearContext') void api.bridge('cleared')
      }).catch(() => api.bridge('error'))
    }),
  ]
  return () => { clearTimeout(timer); stops.forEach(stop => stop()) }
}

/** 每个窗口有独立的模块实例。对话窗只代理操作，不再次订阅运行时或发送模型请求。 */
export function connectConversation() {
  const api = window.parallax.summon
  const state = chat.state
  const stop = api.onBridge(value => {
    if (value === 'cleared') {
      showToast('上下文已清空', 'success', 1500)
      return
    }
    if (value === 'stale' || value === 'error') {
      showToast(value === 'stale' ? '会话已变化，请重新提交' : '操作失败，请重试', 'error')
      return
    }
    const snapshot = value as Snapshot
    const view = chat.conversation(snapshot.key)
    if (view.epoch !== snapshot.view.epoch) view.composerText = ''
    Object.assign(view, snapshot.view)
    if (snapshot.messages) view.messages = snapshot.messages
    if (snapshot.bots) state.bots = snapshot.bots
    Object.assign(chat.transient, snapshot.transient)
    state.activeEntityKey = snapshot.key
    state.question = snapshot.question
  })
  for (const action of actions) {
    Object.assign(chat, { [action]: async (...args: unknown[]) => {
      const key = state.activeEntityKey
      const cmd: Command = { action, args, key, epoch: chat.conversation(key).epoch, question: state.question?.id }
      if (!await api.bridge(toPlain(cmd))) showToast('输入卡正在恢复，请稍后重试', 'error')
    } })
  }
  void api.bridge('ready')
  return stop
}
