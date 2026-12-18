<script setup lang="ts">
import { computed, ref } from 'vue'
import type { BotCard } from '@shared/bot-protocol'
import logo from '@assets/logo.svg'
import { COMMANDS } from '../commands'

defineProps<{ bots: BotCard[] }>()
const emit = defineEmits<{ close: []; command: [name: string]; bot: [name: string] }>()
const titles = ['消息卡与对话卡', '命令', 'Bot', '资料窗口', '日志和轨迹']
const page = ref(0)
const order = ['status', 'compact', 'retry', 'clear', 'copy', 'copy-txt', 'file', 'todo', 'rollback', 'palette', 'test', 'test-ui', 'help']
const helpCommands = computed(() => [...COMMANDS].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name)))
/** 各模块用独立图形说明用途，不模拟可操作的资料窗口。 */
const panelModules = [
  { id: 'todos', title: '待办', hint: '重要 / 常规' },
  { id: 'tasks', title: '任务', hint: '继续 / 删除' },
  { id: 'memory', title: '记忆', hint: '长期保留' },
  { id: 'artifacts', title: '成品', hint: '查看 / 打开' },
  { id: 'vault', title: '密码本', hint: '本地加密' },
  { id: 'usage', title: '用量', hint: '统计 / 趋势' },
  { id: 'settings', title: '设置', hint: '模型 / 外观 / 快捷键' },
]
function go(delta: number): void {
  page.value = (page.value + delta + titles.length) % titles.length
}
/** 左右方向键只在帮助区域内翻页，输入框保留光标操作。 */
function handleKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  event.stopPropagation()
  go(event.key === 'ArrowLeft' ? -1 : 1)
}
</script>

<template>
  <section class="help" aria-label="Parallax 帮助" @keydown="handleKeydown">
    <header class="help-head">
      <img class="logo parallax-logo" :src="logo" alt=""/>
      <span class="help-title">Parallax 帮助</span>
      <button class="help-close" type="button" aria-label="关闭帮助" @click="emit('close')">
        <svg viewBox="0 0 24 24"><path d="m6.5 6.5 11 11m0-11-11 11"/></svg>
      </button>
    </header>
    <div class="help-viewport">
      <div class="slides" :style="{ transform: `translateX(${-page * 100}%)` }">
<article class="slide" :inert="page !== 0" :aria-hidden="page !== 0" :aria-label="titles[0]">
            <h2>消息卡与对话卡</h2>
            <div class="duo">
              <!-- 消息卡 -->
              <div class="duo-col">
                <div class="duo-head"><b>消息卡</b><span>显示最新消息</span></div>
                <div class="stack">
                  <div class="card-mock">
                    <div class="cm-top">
                      <span class="av"></span>
                      <span class="ln" style="flex:1"></span>
                    </div>
                    <div class="row">
                      <div class="lines">
                        <span class="ln" style="width:92%"></span>
                        <span class="ln s" style="width:64%"></span>
                      </div>
                    </div>
                  </div>
                  <div class="input-mock">
                    <span class="ln w1"></span>
                    <div class="bar"><span class="dot"></span><span class="dot"></span><span class="dot"></span><span class="send"></span></div>
                  </div>
                </div>
              </div>
              <!-- 对话卡 -->
              <div class="duo-col">
                <div class="duo-head"><b>对话卡</b><span>展开 · 完整记录</span></div>
                <div class="stack">
                  <div class="card-mock tall">
                    <div class="cv-hd"><span class="ln"></span><span class="x"></span></div>
                    <div class="cv-list">
                      <span class="bub"></span>
                      <div class="row"><span class="av"></span><div class="lines"><span class="ln" style="width:88%"></span><span class="ln s" style="width:62%"></span></div></div>
                      <span class="bub s"></span>
                      <div class="row"><span class="av"></span><div class="lines"><span class="ln" style="width:80%"></span><span class="ln s" style="width:52%"></span></div></div>
                      <span class="bub"></span>
                    </div>
                    <div class="cv-ft"><span class="pill"></span></div>
                  </div>
                  <div class="input-mock">
                    <span class="ln w1"></span>
                    <div class="bar"><span class="dot"></span><span class="dot"></span><span class="dot"></span><span class="send"></span></div>
                  </div>
                </div>
              </div>
            </div>
            <div class="shortcut">
              <span class="k"><kbd>Ctrl</kbd><i>+</i><kbd>`</kbd></span>
              <span>打开／收起对话卡，输入条常驻</span>
            </div>
          </article>
<article class="slide" :inert="page !== 1" :aria-hidden="page !== 1" :aria-label="titles[1]">
            <h2>命令</h2>
            <p>输入 <code>/</code> 显示命令提示，<span class="kbd"><kbd>↑</kbd><kbd>↓</kbd></span> 选择、<span class="kbd"><kbd>Enter</kbd></span> 确认。</p>
            <div class="cmds">
  <button v-for="command in helpCommands" :key="command.name" class="cmd" type="button"
          :title="command.description" @click="emit('command', command.name)">
    <code>/{{ command.name }}</code><span>{{ command.description }}</span>
  </button>
</div>
          </article>
<article class="slide" :inert="page !== 2" :aria-hidden="page !== 2" :aria-label="titles[2]">
  <h2>Bot</h2>
  <p>输入 <code>@</code>Bot 指定机器人完成任务，选中后填写需求并发送。</p>
  <div v-if="bots.length" class="bots">
    <button v-for="bot in bots" :key="bot.id" class="botcard" type="button"
            :aria-label="`使用 ${bot.name}`" @click="emit('bot', bot.name)">
      <span class="bav"><img v-if="bot.avatar" :src="bot.avatar" alt=""/><span v-else>{{ bot.name.slice(0, 1) }}</span></span>
      <span class="binfo">
        <span class="bline"><span class="bname">{{ bot.name }}</span><span v-if="bot.tag" class="btag">{{ bot.tag }}</span></span>
        <span class="bdesc">{{ bot.description }}</span>
      </span>
    </button>
  </div>
  <p v-else class="note">暂无可用 Bot，可在输入框中直接向 Parallax 提问。</p>
</article>
<article class="slide panel-slide" :inert="page !== 3" :aria-hidden="page !== 3" :aria-label="titles[3]">
            <h2>资料窗口</h2>
            <p>查看待办、任务、记忆、成品、密码本、用量和设置。</p>
            <div class="panel-modules">
              <section v-for="module in panelModules" :key="module.id" class="panel-module" :class="`module-${module.id}`">
                <div class="module-heading"><h3>{{ module.title }}</h3><span>{{ module.hint }}</span></div>
                <div class="module-sketch" aria-hidden="true">
                  <template v-if="module.id === 'todos'">
                    <div class="todo-sketch-tabs"><b>重要</b><span>常规</span><i>＋</i></div>
                    <div class="sketch-check-row"><i></i><span>确认今日交付</span><b>!</b></div>
                    <div class="sketch-check-row"><i></i><span>整理项目资料</span></div>
                    <div class="sketch-check-row completed"><i class="checked">✓</i><span>更新帮助说明</span></div>
                  </template>
                  <template v-else-if="module.id === 'tasks'">
                    <div class="sketch-task"><i></i><div><strong>帮助页面调整</strong><span>今天 · 对话已保存</span></div><b>继续 ›</b></div>
                    <div class="sketch-task"><i></i><div><strong>整理项目资料</strong><span>昨天 · 独立任务</span></div><b>继续 ›</b></div>
                  </template>
                  <template v-else-if="module.id === 'memory'">
                    <div class="memory-sketch-head"><span>已记住的信息</span><i></i></div>
                    <div class="memory-sketch-item"><b>偏好</b><span>回答简洁，优先给出结论</span></div>
                    <div class="memory-sketch-item"><b>项目</b><span>正在开发 Parallax 桌面助手</span></div>
                  </template>
                  <template v-else-if="module.id === 'artifacts'">
                    <div v-for="file in 3" :key="file" class="sketch-file"><i></i><span></span><span></span></div>
                  </template>
                  <template v-else-if="module.id === 'vault'">
                    <svg class="sketch-lock" viewBox="0 0 32 36"><rect x="5" y="15" width="22" height="17" rx="3"/><path d="M10 15V9a6 6 0 0 1 12 0v6M16 22v4"/></svg>
                    <div class="sketch-secrets"><span>••••••••</span><span>••••••</span></div>
                  </template>
                  <template v-else-if="module.id === 'usage'">
                    <div class="sketch-chart"><i v-for="bar in 8" :key="bar"></i></div>
                  </template>
                  <template v-else>
                    <div class="setting-sketch-field"><span>模型连接</span><div class="setting-sketch-select"><i></i><span>当前模型</span><b>⌄</b></div></div>
                    <div class="setting-sketch-field"><span>外观主题</span><div class="setting-sketch-theme"><b>浅色</b><span>深色</span></div></div>
                    <div class="setting-sketch-field"><span>资料窗口快捷键</span><div class="setting-sketch-keys"><kbd>Win</kbd><span>+</span><kbd>`</kbd></div></div>
                  </template>
                </div>
              </section>
            </div>
            <div class="dw-rows">
              <div class="dw-cell"><b>快捷键</b>：<span class="kbd-inline"><kbd>Win</kbd><kbd>`</kbd></span> 唤起 / 隐藏资料窗口。</div>
              <div class="dw-cell"><b>切页</b>：<span class="kbd-inline"><kbd>↑</kbd><kbd>↓</kbd></span> 按导航循环，<span class="kbd-inline"><kbd>Esc</kbd></span> 关闭。</div>
            </div>
          </article>
<article class="slide" :inert="page !== 4" :aria-hidden="page !== 4" :aria-label="titles[4]">
            <h2>日志和轨迹</h2>
            <p>按任务回看当次的上下文、轨迹和日志。</p>
            <div class="au-top">
              <div class="au-where">
                <div class="cvmock" aria-hidden="true">
                  <div class="hd"><span class="ln"></span><span class="x"></span></div>
                  <span class="bub"></span>
                  <div class="row"><span class="av"></span><div class="lines"><span class="ln" style="width:88%"></span><span class="ln s"></span></div></div>
                  <div class="ft">
                    <i></i><i></i>
                    <span class="open"><svg viewBox="0 0 24 24"><path d="M12 3.8 20 8.2v7.6L12 20.2 4 15.8V8.2zM4 8.2l8 4.4 8-4.4M12 12.6v7.6"/></svg>上下文</span>
                  </div>
                </div>
              </div>
              <div class="illus au-illus">
                <div class="au-win" aria-hidden="true">
                  <div class="au-bar"><span class="ln"></span><span class="x"></span></div>
                  <div class="au-tabs">
                    <span class="au-tab on">上下文</span>
                    <span class="au-tab">轨迹</span>
                    <span class="au-tab">日志</span>
                  </div>
                  <div class="au-body">
                    <div class="au-row"><span class="tag"></span><div class="lines"><span class="ln" style="width:86%"></span><span class="ln s" style="width:52%"></span></div><span class="v"></span></div>
                    <div class="au-row"><span class="tag"></span><div class="lines"><span class="ln" style="width:70%"></span><span class="ln s" style="width:58%"></span></div><span class="v"></span></div>
                    <div class="au-row"><span class="tag"></span><div class="lines"><span class="ln" style="width:90%"></span><span class="ln s" style="width:42%"></span></div><span class="v"></span></div>
                  </div>
                </div>
              </div>
            </div>
            <div class="dw-rows three">
              <div class="dw-cell ex">
                <b>上下文</b>
                <div class="ex-row"><span class="chip sys">系统</span><span class="txt">你是 Parallax 助手，按规范应答…</span><span class="more">展开全部</span></div>
                <div class="ex-row"><span class="chip usr">用户</span><span class="txt">命令页文案改为…</span><span class="more">展开全部</span></div>
                <div class="ex-row"><span class="chip">助手</span><span class="txt">先读取页面，确认当前布局</span><span class="more">展开全部</span></div>
                <div class="ex-row"><span class="chip">工具</span><span class="txt">read 返回帮助页源码</span><span class="more">展开全部</span></div>
                <div class="ex-row"><span class="chip">助手</span><span class="txt">更新文案并保留原有交互</span><span class="more">展开全部</span></div>
                <div class="ex-row"><span class="chip">工具</span><span class="txt">edit 已保存页面修改</span><span class="more">展开全部</span></div>
                <div class="ex-row"><span class="chip">助手</span><span class="txt">已改好并交付</span><span class="more">展开全部</span></div>
              </div>
              <div class="dw-cell ex">
                <b>轨迹</b>
                <div class="ex-row"><span class="chip sys">请求</span><span class="txt">gpt-5 · 31.5k 上下文</span><span class="t">1.4s</span></div>
                <div class="ex-row"><span class="chip">调用</span><span class="txt">read 帮助卡.html</span><span class="t">0.3s</span></div>
                <div class="ex-row"><span class="chip">结果</span><span class="txt">已读取页面内容</span><span class="ok">✓</span></div>
                <div class="ex-row"><span class="chip sys">请求</span><span class="txt">gpt-5 · 32.1k 上下文</span><span class="t">1.2s</span></div>
                <div class="ex-row"><span class="chip">调用</span><span class="txt">edit 更新帮助文案</span><span class="t">0.2s</span></div>
                <div class="ex-row"><span class="chip">结果</span><span class="txt">修改已写入文件</span><span class="ok">✓</span></div>
                <div class="ex-row"><span class="chip">回复</span><span class="txt">842 tokens</span><span class="ok">✓</span></div>
              </div>
              <div class="dw-cell ex">
                <b>日志</b>
                <div class="ex-row"><span class="t">17:07</span><span class="txt">read 完成 C:\…\帮助卡.html</span></div>
                <div class="ex-row"><span class="t">17:07</span><span class="txt">模型请求开始</span></div>
                <div class="ex-row"><span class="t">17:07</span><span class="txt">模型请求完成 · 1.2s</span></div>
                <div class="ex-row"><span class="t">17:07</span><span class="txt">edit 开始更新帮助文案</span></div>
                <div class="ex-row"><span class="t">17:07</span><span class="txt">edit 完成 帮助卡.html</span></div>
                <div class="ex-row"><span class="t">17:08</span><span class="txt">deliver 开始交付文件</span></div>
                <div class="ex-row"><span class="t">17:08</span><span class="txt">deliver 完成 帮助卡.html</span><span class="ok">✓</span></div>
              </div>
            </div>
          </article>
      </div>
    </div>
    <footer class="help-foot">
      <div class="dots" role="group" aria-label="帮助页码">
        <button v-for="(title, index) in titles" :key="title" type="button" class="dot"
                :aria-label="`第 ${index + 1} 页：${title}`" :aria-current="page === index ? 'page' : undefined"
                @click="page = index"/>
      </div>
      <span class="counter" aria-live="polite">{{ page + 1 }} / {{ titles.length }}</span>
    </footer>
    <button class="pnav prev" type="button" aria-label="上一页" @click="go(-1)"><svg viewBox="0 0 24 24"><path d="m14 6-6 6 6 6"/></svg></button>
    <button class="pnav next" type="button" aria-label="下一页" @click="go(1)"><svg viewBox="0 0 24 24"><path d="m10 6 6 6-6 6"/></svg></button>
  </section>
</template>

<style scoped>
.help{position:relative;display:flex;flex-direction:column;overflow:hidden;
  height:100%;min-height:0;border:1px solid var(--line-soft);border-radius:var(--radius-window);
  background:var(--summon-card-bg);box-shadow:var(--shadow-window)}
.help.enter{animation:helpIn .18s cubic-bezier(.2,0,0,1) both}
@keyframes helpIn{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
/* 卡片左右两侧、竖向居中的主题切换按钮 */
.top-tools{position:absolute;top:16px;left:50%;transform:translateX(-50%);z-index:6;display:flex;align-items:center;gap:8px}
.help-wrap{position:relative}
.help-head{flex:none;display:flex;align-items:center;gap:9px;padding:13px 12px 11px 18px;border-bottom:1px solid var(--line-soft)}
.help-head .logo{width:22px;height:22px;flex:none}
.help-title{font-size:13px;font-weight:500;color:var(--ink2)}
.help-close{margin-left:auto;width:28px;height:28px;display:grid;place-items:center;border:0;padding:0;border-radius:var(--radius-control);
  background:transparent;color:var(--ink2);cursor:pointer;transition:background .16s,color .16s}
.help-close:hover{background:var(--hover);color:var(--ink)}
.help-close:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.help-close svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round}

.help-viewport{flex:1;min-height:0;overflow:hidden}
.slides{display:flex;height:100%;align-items:stretch;transition:transform .34s cubic-bezier(.2,0,0,1)}
.slide{flex:0 0 100%;min-width:0;height:100%;padding:16px 48px 14px;display:flex;flex-direction:column;gap:9px;overflow:hidden}
.slide h2{font-size:17px;font-weight:600;line-height:1.35;color:var(--ink);letter-spacing:.01em}
.slide p{font-size:12.5px;line-height:1.75;color:var(--ink2)}
.slide code{font-family:var(--font-code);font-size:11.5px;background:var(--code-inline-bg);color:var(--composer-mention-fg);padding:0 4px;border-radius:var(--radius-tag)}
.slide .kbd{display:inline-block;transform:translateY(-1px);margin:0 1px}

/* 底部控制条 */
.help-foot{flex:none;display:flex;align-items:center;gap:8px;padding:10px 14px 11px 20px;border-top:1px solid var(--line-soft)}
.dots{display:flex;align-items:center;gap:6px}
.dot{border:0;padding:0;width:6px;height:6px;border-radius:var(--radius-pill);background:var(--line);cursor:pointer;transition:width .2s,background .2s}
.dot[aria-current='page']{width:18px;background:linear-gradient(90deg,var(--parallax-logo-back),var(--parallax-logo-front))}
.dot:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.counter{margin-left:auto;font:11px var(--font-code);color:var(--ink3)}
.pnav{position:absolute;top:50%;transform:translateY(-50%);z-index:5;
  width:28px;height:52px;padding:0;border:0;border-radius:var(--radius-control);
  background:transparent;color:var(--ink3);
  display:grid;place-items:center;cursor:pointer;
  transition:background .15s,color .15s}
.pnav:hover:not(:disabled){background:var(--hover);color:var(--ink)}
.pnav:disabled{opacity:.22;cursor:default}
.pnav:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.pnav svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.pnav.prev{left:8px}
.pnav.next{right:8px}
.foot-ver{font-family:var(--font-code);font-size:10.5px;color:var(--ink3);margin-left:4px}

/* ============ 页 1：消息卡与对话卡 ============ */
.illus{position:relative;flex:none;border-radius:var(--radius-card);border:1px solid var(--line-soft);background:var(--task-active-bg);
  padding:12px 14px;display:flex;flex-direction:column;justify-content:center;overflow:hidden}
.h-cmd{color:var(--ok);font-weight:700;margin:0 2px}
.h-bot{color:var(--info);font-weight:700;margin:0 2px}
.duo{display:flex;gap:14px;flex:1;min-height:0;padding:12px;border-radius:var(--radius-card);
  border:1px solid var(--help-mock-card-line);background:var(--help-mock-well)}
.duo-col{flex:1;min-width:0;display:flex;flex-direction:column;gap:8px}
.duo-head{flex:none;display:flex;align-items:baseline;gap:6px;font-size:11px;line-height:1.4;color:var(--ink2)}
.duo-head b{font-size:12px;font-weight:600;color:var(--ink)}
.stack{flex:1;min-height:0;display:flex;flex-direction:column;justify-content:flex-end;gap:8px}
/* 抽象消息卡 / 对话卡 */
.card-mock{display:flex;flex-direction:column;gap:6px;padding:9px 10px;border-radius:var(--radius-card);
  border:1px solid var(--help-mock-card-line);background:var(--help-mock-card);box-shadow:var(--shadow-card);overflow:hidden}
.card-mock.tall{flex:1;min-height:0}
.card-mock .cm-top{flex:none;display:flex;align-items:center;gap:6px}
.card-mock .av{flex:none;width:14px;height:14px;border-radius:var(--radius-pill);background:linear-gradient(135deg,var(--parallax-logo-back),var(--parallax-logo-front))}
.card-mock .av.plain{width:12px;height:12px;border-radius:var(--radius-tag);background:var(--help-mock-line)}
.card-mock .ln{height:6px;border-radius:var(--radius-tag);background:var(--help-mock-line)}
.card-mock .ln.s{height:4px;opacity:.7}
.card-mock .row{display:flex;align-items:flex-start;gap:6px}
.card-mock .row > .lines{flex:1;min-width:0;display:flex;flex-direction:column;gap:5px}
.card-mock .bub{align-self:flex-end;width:56%;height:15px;border-radius:var(--radius-card);background:var(--user-message-bg);opacity:1}
.card-mock .bub.s{width:40%}
.card-mock .cv-hd{flex:none;display:flex;align-items:center;justify-content:space-between;
  padding-bottom:6px;border-bottom:1px solid var(--help-mock-card-line)}
.cv-hd .ln{width:26%}
.cv-hd .x{width:12px;height:12px;border-radius:var(--radius-tag);background:var(--help-mock-line)}
.card-mock .cv-list{flex:1;min-height:0;display:flex;flex-direction:column;gap:8px;overflow:hidden}
.card-mock .cv-ft{flex:none;display:flex;justify-content:center;padding-top:6px;border-top:1px solid var(--help-mock-card-line)}
.cv-ft .pill{width:64px;height:12px;border-radius:var(--radius-pill);background:var(--help-mock-line);border:1px solid var(--help-mock-card-line)}
/* 抽象输入卡 */
.input-mock{flex:none;display:flex;flex-direction:column;gap:8px;padding:8px 10px 7px;border-radius:var(--radius-card);
  border:1px solid var(--help-mock-input-line);background:var(--help-mock-input-bg);
  box-shadow:var(--shadow-card)}
.input-mock .ln{height:6px;border-radius:var(--radius-tag);background:var(--help-mock-line)}
.input-mock .ln.w1{width:78%}
.input-mock .bar{display:flex;align-items:center;gap:4px}
.input-mock .dot{width:11px;height:11px;border-radius:var(--radius-tag);background:var(--help-mock-line)}
.input-mock .send{margin-left:auto;width:14px;height:14px;border-radius:var(--radius-pill);
  background:var(--accent);box-shadow:none}
.input-mock .send::after{content:none}

.shortcut{flex:none;display:flex;align-items:center;gap:10px;padding:10px 14px;border-radius:var(--radius-card);
  background:var(--hover);border:1px solid var(--line-soft);font-size:12.5px;color:var(--ink2)}
.shortcut .k{min-width:0}
.k{display:flex;align-items:center;gap:3px;flex:none}
.k i{font-style:normal;font-size:10px;color:var(--ink3)}
.shortcut .k kbd{font-size:11.5px;padding:4px 8px}
kbd{font-family:var(--font-code);font-size:10px;line-height:1;padding:3px 5px;border-radius:var(--radius-tag);
  background:var(--raised);border:1px solid var(--line);color:var(--ink);box-shadow:var(--shadow-card);white-space:nowrap}
.note{font-size:11px;line-height:1.65;color:var(--ink3)}

/* ============ 页 2：命令 ============ */
.slide > *{flex-shrink:0}

.cmds{display:grid;grid-template-columns:1fr 1fr;gap:8px;flex:1;min-height:0;align-content:start;
  padding:10px;border-radius:var(--radius-card);background:var(--help-list-bg);border:1px solid var(--help-list-line)}
.cmd{display:flex;align-items:center;gap:10px;width:100%;padding:8px;border:1px solid var(--help-command-line);border-radius:var(--radius-control);
  background:var(--help-command-bg);text-align:left;cursor:pointer;transition:background .15s}
.cmd:hover{background:var(--help-command-hover)}
.cmd:focus-visible{outline:2px solid var(--accent);outline-offset:0}
.cmd code{flex:none;font-family:var(--font-code);font-size:12px;font-weight:500;padding:2px 7px;border-radius:var(--radius-tag);background:var(--help-command-code-bg);color:var(--help-command-code-ink);white-space:nowrap}
.cmd span{font-size:12px;line-height:1.45;color:var(--ink2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cmd em{font-style:normal;font-size:9.5px;color:var(--ink3);flex:none;margin-left:auto}

/* ============ 页 3：Bot ============ */
.bots{display:grid;grid-template-columns:repeat(3,1fr);grid-auto-rows:1fr;gap:10px;flex:1;min-height:0}
.botcard{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:9px 11px;padding:12px 13px;border-radius:var(--radius-card);
  background:var(--help-bot-bg);border:1px solid var(--help-bot-line);min-width:0}
.bav{grid-column:1;grid-row:1;flex:none;width:34px;height:34px;border-radius:var(--radius-card);overflow:hidden;display:grid;place-items:center;background:var(--help-module-sketch-bg)}
.bav svg,.bav img{width:100%;height:100%;display:block;object-fit:cover}
.binfo{display:contents}
.bline{grid-column:2;grid-row:1;display:flex;align-items:center;gap:6px;min-width:0}
.bname{font-size:13px;font-weight:600;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.btag{flex:none;font-size:9.5px;line-height:1;padding:3px 5px;border-radius:var(--radius-tag);background:var(--info-soft);color:var(--info)}
.bdesc{grid-column:1/-1;grid-row:2;font-size:11px;line-height:1.55;color:var(--ink2);
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}

/* ============ 页 4：资料窗口 ============ */
.panel-modules { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
  grid-template-rows: repeat(3, minmax(0, 1fr)); flex: 1; min-height: 0; gap: 8px;
  container: panel-grid / size; }
.panel-module { display: grid; grid-template-rows: auto minmax(0, 1fr); min-width: 0; min-height: 0; gap: 9px; padding: 12px;
  border: 1px solid var(--help-module-line); border-radius: var(--radius-card); background: var(--help-module-bg); }
.module-heading { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 6px; }
.module-heading h3 { margin: 0; color: var(--ink); font-size: 13px; font-weight: 600; }
.module-heading > span { color: var(--ink2); font-size: 10px; }
.module-sketch { display: flex; flex: 1; min-width: 0; min-height: 0; gap: 8px; align-items: center;
  padding: 8px; border-radius: var(--radius-control); background: var(--help-module-sketch-bg); }
.module-sketch i, .module-sketch b, .module-sketch span { display: block; }
.module-todos .module-sketch, .module-tasks .module-sketch, .module-memory .module-sketch {
  flex-direction: column; justify-content: center; align-items: stretch; gap: 5px; font-size: 9px; line-height: 1.4; }
.todo-sketch-tabs { display: flex; align-items: center; gap: 12px; padding-bottom: 3px; border-bottom: 1px solid var(--line-soft); }
.todo-sketch-tabs b { color: var(--run); font-weight: 500; }
.todo-sketch-tabs span { color: var(--ink3); }
.todo-sketch-tabs i { margin-left: auto; color: var(--ink3); font-style: normal; }
.sketch-check-row { display: flex; align-items: center; gap: 7px; width: 100%; }
.sketch-check-row i { display: grid; place-items: center; flex: none; width: 10px; height: 10px; border: 1px solid var(--ink3); border-radius: var(--radius-tag); font-style: normal; font-size: 8px; line-height: 1; }
.sketch-check-row i.checked { color: var(--check-ink); background: var(--ok); border-color: var(--ok); }
.sketch-check-row span { color: var(--ink2); }
.sketch-check-row.completed span { color: var(--ink3); text-decoration: line-through; }
.sketch-check-row b { margin-left: auto; color: var(--run); font-size: 10px; }
.sketch-task { display: flex; align-items: center; width: 100%; gap: 7px; }
.sketch-task + .sketch-task { padding-top: 5px; border-top: 1px solid var(--line-soft); }
.sketch-task > i { flex: none; width: 12px; height: 15px; border: 1px solid var(--info); border-radius: var(--radius-tag); background: var(--info-soft); }
.sketch-task > div { display: flex; flex: 1; min-width: 0; flex-direction: column; gap: 2px; }
.sketch-task strong { color: var(--ink2); font-size: 9px; font-weight: 500; }
.sketch-task span { color: var(--ink3); font-size: 8px; }
.sketch-task b { flex: none; margin-left: auto; color: var(--info); font-size: 9px; font-weight: 400; }
.memory-sketch-head { display: flex; align-items: center; justify-content: space-between; color: var(--ink3); font-size: 8px; }
.memory-sketch-head i { width: 5px; height: 5px; border-radius: var(--radius-pill); background: var(--ok); }
.memory-sketch-item { display: flex; align-items: center; gap: 7px; }
.memory-sketch-item b { flex: none; padding: 2px 5px; border-radius: var(--radius-tag); background: var(--info-soft); color: var(--info); font-size: 8px; font-weight: 500; }
.memory-sketch-item:nth-child(3) b { color: var(--ok); background: var(--ok-soft); }
.memory-sketch-item span { color: var(--ink2); }
.sketch-file { display: flex; flex-direction: column; gap: 4px; width: 31px; height: 36px; padding: 6px;
  border: 1px solid var(--help-mock-card-line); border-radius: var(--radius-tag); background: var(--raised); }
.sketch-file i { width: 8px; height: 6px; margin-bottom: 2px; background: var(--info-soft); border-radius: var(--radius-tag); }
.sketch-file span { height: 3px; background: var(--help-mock-line); border-radius: var(--radius-pill); }
.sketch-file span:last-child { width: 65%; }
.sketch-lock { width: 30px; height: 34px; flex: none; fill: var(--ok-soft); stroke: var(--ok); stroke-width: 1.5; stroke-linecap: round; }
.sketch-secrets { display: flex; flex-direction: column; gap: 4px; color: var(--ink3); font-size: 12px; letter-spacing: 3px; line-height: 1; }
.sketch-chart { display: flex; align-items: flex-end; height: 36px; width: 100%; gap: 7px; }
.sketch-chart i { flex: 1; height: 45%; max-width: 18px; background: var(--help-mock-line); border-radius: var(--radius-tag) var(--radius-tag) 0 0; }
.sketch-chart i:nth-child(2n) { height: 70%; }
.sketch-chart i:nth-child(3n) { height: 55%; }
.sketch-chart i:nth-child(5) { height: 95%; background: var(--info); }
.module-settings .module-sketch { display: grid; grid-template-columns: 1fr; gap: 7px; }
.setting-sketch-field { display: flex; align-items: center; justify-content: space-between; gap: 5px; min-width: 0; }
.setting-sketch-field > span { color: var(--ink3); font-size: 9px; }
.setting-sketch-select, .setting-sketch-theme, .setting-sketch-keys { display: flex; align-items: center; gap: 5px; min-height: 24px; font-size: 9px; }
.setting-sketch-select { padding: 3px 7px; border: 1px solid var(--line); border-radius: var(--radius-tag); background: var(--raised); color: var(--ink2); }
.setting-sketch-select i { width: 5px; height: 5px; border-radius: var(--radius-pill); background: var(--ok); }
.setting-sketch-select b { margin-left: auto; font-weight: 400; }
.setting-sketch-theme { padding: 2px; border: 1px solid var(--line); border-radius: var(--radius-tag); background: var(--sunken); }
.setting-sketch-theme b, .setting-sketch-theme span { flex: 1; padding: 2px 4px; text-align: center; font-weight: 400; color: var(--ink3); }
.setting-sketch-theme b { background: var(--raised); color: var(--ink); border-radius: var(--radius-tag); box-shadow: var(--shadow-card); }
.setting-sketch-keys { color: var(--ink3); }
.setting-sketch-keys kbd { font-size: 9px; }
.setting-sketch-select, .setting-sketch-theme { width: 52%; }
.dw-rows{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.dw-rows.one{grid-template-columns:1fr}
.dw-rows.three{grid-template-columns:repeat(3,1fr);flex:none;align-items:start}
.dw-cell{padding:9px 11px;border-radius:var(--radius-card);background:var(--raised);border:1px solid var(--line-soft);font-size:11px;line-height:1.65;color:var(--ink2)}
.dw-cell b{font-size:11.5px;color:var(--ink);font-weight:600}
.kbd-inline{display:inline-flex;gap:2px;vertical-align:middle;transform:translateY(-1px);margin:0 1px}

/* ============ 页 5：日志和轨迹 ============ */
.au-top{flex:1;min-height:0;display:flex;gap:12px}
.au-illus{flex:1;min-width:0;min-height:0;padding:11px 12px}
.au-win{height:100%;display:flex;flex-direction:column;border-radius:var(--radius-card);overflow:hidden;
  border:1px solid var(--help-mock-card-line);background:var(--help-mock-well);box-shadow:var(--shadow-card)}
.au-bar{flex:none;display:flex;align-items:center;gap:6px;padding:8px 10px;border-bottom:1px solid var(--help-mock-card-line)}
.au-bar .ln{width:74px;height:6px;border-radius:var(--radius-tag);background:var(--help-mock-line)}
.au-bar .x{margin-left:auto;width:11px;height:11px;border-radius:var(--radius-tag);background:var(--help-mock-line)}
.au-tabs{flex:none;display:flex;align-items:flex-end;gap:3px;padding:6px 10px 0;border-bottom:1px solid var(--help-mock-card-line)}
/* 标签只保留顶部圆角，选中项底边与内容区相接。 */
.au-tab{display:inline-flex;flex:none;align-items:center;justify-content:center;min-height:28px;
  font-size:11px;line-height:1.4;white-space:nowrap;padding:5px 10px;
  border-radius:var(--radius-control) var(--radius-control) 0 0;color:var(--ink3);
  border:1px solid transparent;border-bottom:0}
.au-tab.on{position:relative;color:var(--ink);font-weight:600;background:var(--help-mock-card);
  border-color:var(--help-mock-card-line);margin-bottom:-1px;padding-bottom:6px}
.au-body{flex:1;min-height:0;display:flex;flex-direction:column;justify-content:space-between;gap:6px;
  padding:10px;background:var(--help-mock-card)}
.au-row{flex:1;min-height:0;display:flex;align-items:center;gap:7px;padding:5px 8px;border-radius:var(--radius-control);
  border:1px solid var(--help-mock-card-line);background:var(--help-mock-well)}
.au-row .tag{flex:none;width:26px;height:9px;border-radius:var(--radius-tag);background:var(--help-mock-line)}
.au-row .lines{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.au-row .ln{height:5px;border-radius:var(--radius-tag);background:var(--help-mock-line)}
.au-row .ln.s{height:4px;opacity:.65}
.au-row .v{margin-left:auto;flex:none;width:18px;height:5px;border-radius:var(--radius-tag);background:var(--help-mock-line);opacity:.65}
/* 对话卡里打开上下文的位置 */
.au-where{flex:none;width:238px;display:flex;flex-direction:column;min-height:0}
.cvmock{flex:1;min-height:0;display:flex;flex-direction:column;justify-content:space-between;gap:7px;padding:9px 10px;border-radius:var(--radius-card);overflow:hidden;
  border:1px solid var(--help-mock-card-line);background:var(--help-mock-card);
  box-shadow:var(--shadow-card)}
.cvmock .hd{display:flex;align-items:center;justify-content:space-between;padding-bottom:6px;border-bottom:1px solid var(--help-mock-card-line)}
.cvmock .hd .ln{width:34%;height:6px;border-radius:var(--radius-tag);background:var(--help-mock-line)}
.cvmock .hd .x{width:11px;height:11px;border-radius:var(--radius-tag);background:var(--help-mock-line)}
.cvmock .bub{align-self:flex-end;width:54%;height:13px;border-radius:var(--radius-card);background:var(--user-message-bg)}
.cvmock .row{display:flex;align-items:center;gap:6px}
.cvmock .row .av{flex:none;width:13px;height:13px;border-radius:var(--radius-pill);
  background:linear-gradient(135deg,var(--parallax-logo-back),var(--parallax-logo-front))}
.cvmock .row .lines{flex:1;display:flex;flex-direction:column;gap:4px}
.cvmock .row .ln{height:5px;border-radius:var(--radius-tag);background:var(--help-mock-line)}
.cvmock .row .ln.s{width:60%;height:4px;opacity:.65}
.cvmock .ft{display:flex;align-items:center;gap:6px;padding-top:7px;border-top:1px solid var(--help-mock-card-line)}
.cvmock .ft i{width:14px;height:14px;border-radius:var(--radius-control);background:var(--help-mock-line)}
.cvmock .ft .open{display:inline-flex;align-items:center;gap:5px;padding:4px 8px;border-radius:var(--radius-control);
  background:var(--info-soft);color:var(--info);font-size:10.5px;line-height:1;font-weight:600;
  box-shadow:var(--shadow-card)}
.cvmock .ft .open svg{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
/* 下方三栏示例 */
.ex{display:flex;flex-direction:column;gap:7px;justify-content:flex-start}
.ex b{font-size:12px;color:var(--ink);font-weight:600}
.ex-row{display:flex;align-items:center;gap:7px;font-size:11.5px;line-height:1.5;color:var(--ink2);min-width:0}
.ex-row .chip{flex:none;font-size:10px;line-height:1;padding:3px 6px;border-radius:var(--radius-tag);background:var(--tag-bg);color:var(--tag-fg)}
.ex-row .chip.sys{background:var(--info-soft);color:var(--info)}
.ex-row .chip.usr{background:var(--ok-soft);color:var(--ok)}
.ex-row .t{flex:none;font-family:var(--font-code);font-size:10.5px;color:var(--ink3)}
.ex-row .txt{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.ex-row .ok{margin-left:auto;flex:none;color:var(--ok);font-size:11px}
.ex-row .more{margin-left:auto;flex:none;color:var(--info);font-size:10.5px}


/* 保留原稿构图，窄卡和矮屏允许页内滚动。 */
.help { container-type: inline-size; color: var(--ink); animation: helpIn var(--duration-fast) ease-out both; }
.help h2, .help p { margin: 0; }
.help button { font-family: var(--font-ui); }
.help button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.slide { overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
.slide.panel-slide { display: grid; grid-template-rows: auto auto minmax(0, 1fr) auto; overflow: hidden; }
.slide > .duo, .slide > .bots, .slide > .cmds, .slide > .panel-modules, .slide > .au-top { flex-shrink: 1; }
.duo { min-height: 190px; }
.bots { grid-auto-rows: minmax(105px, 1fr); overflow-y: auto; align-content: start; }
.botcard { text-align: left; cursor: pointer; color: var(--ink); }
.botcard:hover { background: var(--help-bot-hover); }
.bots .bdesc { -webkit-line-clamp: 3; font-size: 11px; padding: 8px;
  border-radius: var(--radius-control); background: var(--help-module-sketch-bg); }
.cmds { min-height: min-content; }
.cmd span { white-space: normal; }
/* 日志和轨迹页的示意图与说明区等分剩余高度，矮屏在各区内部滚动。 */
.au-top, .dw-rows.three { flex: 1 1 0; min-height: 150px; }
.dw-rows.three { align-items: stretch; overflow-y: auto; }
.dw-rows.three .ex { justify-content: space-between; }
.help .input-mock .send { display: block; min-width: 14px; min-height: 14px; padding: 0; }
@container (max-width: 650px) {
  .slide { padding: 16px 38px 14px; }
  .bots { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .cmds { grid-template-columns: 1fr; }
  .au-where { width: 32%; }
  .dw-rows.three { grid-template-columns: 1fr; }
}
@container (max-width: 420px) {
  .panel-module { padding: 7px; gap: 4px; }
  .module-heading > span { display: none; }
  .setting-sketch-field { flex-direction: row; align-items: center; justify-content: space-between; }
  .setting-sketch-select, .setting-sketch-theme { width: 52%; }
  .slide { padding: 14px 34px; }
  .duo { gap: 8px; padding: 8px; }
  .duo-head { flex-direction: column; gap: 2px; }
  .bots, .dw-rows { grid-template-columns: 1fr; }
  .au-where { display: none; }
  .shortcut { padding: 8px; gap: 6px; }
}
/* 可用高度较小时精简辅助说明，保留全部模块与主要示意。 */
@container panel-grid (max-height: 400px) {
  .panel-module { grid-template-rows: auto minmax(0, 1fr); padding: 7px; gap: 4px; }
  .module-heading > span { display: none; }
  .module-sketch { padding: 5px; }
  .module-settings .module-sketch { gap: 3px; }
  .setting-sketch-select, .setting-sketch-theme, .setting-sketch-keys { min-height: 18px; }
}
@media (prefers-reduced-motion: reduce) {
  .help { animation: none; }
  .slides, .dot { transition: none; }
}

</style>
