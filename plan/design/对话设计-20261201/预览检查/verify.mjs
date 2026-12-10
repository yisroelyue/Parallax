import { Browser } from 'file:///C:/Users/yisro/.codex/skills/taste-skill/scripts/lib/cdp.mjs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const browser = await Browser.launch();
try {
  const page = await browser.newPage({ width: 1440, height: 974 });
  await page.goto(pathToFileURL(resolve('plan/design/对话设计-20261201/对话设计-20261201.html')).href);
  const result = await page.eval(async () => {
    const assert = (ok, label) => { if (!ok) throw new Error(label); };
    assert([...document.images].every(i => i.complete && i.naturalWidth), '图片资源加载');
    const details = document.getElementById('notice-details');
    details.querySelector('summary').click();
    assert(details.open, '详情展开');
    details.querySelector('summary').click();
    assert(!details.open, '详情收起');
    const select = document.getElementById('state-select');
    for (const state of ['running', 'failed', 'reminder', 'done']) {
      select.value = state;
      select.dispatchEvent(new Event('change'));
      assert(document.getElementById('notice').dataset.state === state, '状态切换');
      assert(document.getElementById('final-reply').hidden === (state !== 'done'), '状态对应答复');
    }
    document.getElementById('theme').click();
    assert(document.documentElement.dataset.theme === 'dark', '深色主题');
    document.getElementById('theme').click();
    const search = document.getElementById('contact-search');
    search.value = 'probe'; search.dispatchEvent(new Event('input'));
    assert([...document.querySelectorAll('.contact')].filter(x => !x.hidden).length === 1, '联系人搜索');
    search.value = ''; search.dispatchEvent(new Event('input'));
    const input = document.getElementById('message-input');
    input.value = '设计稿预览';
    document.getElementById('composer').requestSubmit();
    assert(document.getElementById('stream').lastElementChild.textContent === '设计稿预览', '预览消息发送');
    document.getElementById('stream').lastElementChild.remove();
    document.getElementById('stream').scrollTop = 0;
    document.getElementById('toast').hidden = true;
    return { passed: ['图片加载', '详情展开收起', '四种通知状态', '深浅主题', '联系人搜索', '预览消息发送'] };
  });
  console.log(JSON.stringify(result));
  await page.screenshot({ path: resolve('plan/design/对话设计-20261201/预览检查/desktop-final.jpg') });
} finally { await browser.close(); }
