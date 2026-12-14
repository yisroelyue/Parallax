// 从主题变量读取配色，生成十款独立矢量稿与离线预览页。
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const folder = dirname(fileURLToPath(import.meta.url))
const tokens = readFileSync(join(folder, '../../src/renderer/src/styles/tokens.css'), 'utf8')
const color = (name) => {
  const value = tokens.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]+)`))?.[1]
  if (!value) throw new Error(`未找到主题颜色：${name}`)
  return value
}
const blue = color('palette-blue-6')
const deep = color('palette-blue-8')
const cyan = color('palette-cyan-5')
const teal = color('palette-cyan-7')
const green = color('palette-green-5')
const purple = color('palette-purple-6')
const orange = color('palette-orange-5')
const pink = color('app-card-pink')
const gradient = (id, a, b, x2 = '100%', y2 = '100%') => `<linearGradient id="${id}" x1="0%" y1="0%" x2="${x2}" y2="${y2}"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`
const rect = (x, y, w, h, r, fill, extra = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" ${extra}/>`
const path = (d, fill, extra = '') => `<path d="${d}" fill="${fill}" ${extra}/>`
const stroke = (d, paint, width = 9) => `<path d="${d}" fill="none" stroke="${paint}" stroke-width="${width}" stroke-linejoin="round"/>`
// 留白均为真实透明镂空，保证标志在深浅背景上可独立使用。
const variants = [
  {
    id: '01', slug: 'spectrum', name: '光谱视窗', tag: '蓝青渐变 · 精密轮廓',
    text: '从原始卡片提炼外框与横向分隔。用连续蓝青光谱和一处断开的横栏，建立克制的科技识别。',
    defs: gradient('spectrum', deep, cyan),
    shape: path('M38 39H122Q136 39 136 53V107Q136 121 122 121H38Q24 121 24 107V53Q24 39 38 39ZM39 49Q34 49 34 54V64H126V54Q126 49 121 49ZM34 74V106Q34 111 39 111H121Q126 111 126 106V74H104V82H94V74Z', 'url(#spectrum)', 'fill-rule="evenodd"'),
  },
  {
    id: '02', slug: 'offset', name: '双层视差', tag: '钴蓝 × 青绿 · 错位结构',
    text: '两张等比例卡片沿对角线错开，以不同色相区分前后景。把 Parallax 的视差含义直接转化为形态。',
    defs: gradient('back', cyan, green) + gradient('front', blue, deep),
    shape: path('M57 27H127Q139 27 139 39V89Q139 101 127 101H119V53Q119 42 108 42H45V39Q45 27 57 27Z','url(#back)') + path('M30 54H100Q112 54 112 66V116Q112 128 100 128H30Q18 128 18 116V66Q18 54 30 54ZM31 67V77H99V67ZM31 86V115H99V86Z','url(#front)','fill-rule="evenodd"'),
  },
  {
    id: '03', slug: 'ribbon-p', name: '折带 P', tag: '蓝紫 × 青蓝 · 字母标记',
    text: '将卡片横带折成一个 P：上半部围合为视窗，下半部留出延展。用切面色差表现空间转折。',
    defs: gradient('ribbon', blue, purple) + gradient('fold', cyan, teal),
    shape: path('M38 27H99Q127 27 127 55V70Q127 98 99 98H66V131H38ZM66 51V74H96Q104 74 104 66V59Q104 51 96 51Z','url(#ribbon)','fill-rule="evenodd"') + path('M38 98L66 74V131H38Z','url(#fold)'),
  },
  {
    id: '04', slug: 'prism', name: '棱镜切面', tag: '蓝 × 青 × 紫 · 几何切割',
    text: '把横向卡片重构为三块有方向的色面。对角切口形成透明通道，表达信息从输入到执行的流转。',
    defs: gradient('prism-blue', deep, blue) + gradient('prism-cyan', cyan, teal),
    shape: path('M38 37H119Q134 37 134 52V59H26V49Q26 37 38 37Z','url(#prism-blue)') + path('M26 67H93L54 122H38Q26 122 26 110Z','url(#prism-cyan)') + path('M103 67H134V110Q134 122 122 122H66Z',purple),
  },
  {
    id: '05', slug: 'planes', name: '平行工作面', tag: '青绿 × 蓝 · 空间秩序',
    text: '三张平行卡片组成同一工作空间。去除装饰细节，借平行边与统一间距呈现多任务协同。',
    defs: gradient('plane', cyan, blue),
    shape: path('M23 52L78 25Q83 23 88 25L139 50L119 60L83 42L43 62Z',cyan) + path('M23 73L78 46Q83 44 88 46L139 71L83 99Z','url(#plane)') + path('M23 94L43 84L83 104L119 86L139 96L88 122Q83 125 78 122Z',deep),
  },
  {
    id: '06', slug: 'refraction', name: '色散视差', tag: '青 × 蓝 × 玫红 · 光学偏移',
    text: '借用光学色散的三色偏移，在同一轮廓中制造视差。色彩集中于边缘，主体保持清晰的开放视窗。',
    shape: stroke('M117 45H40Q30 45 30 55V105Q30 115 40 115H113',cyan,10) + stroke('M47 34H123Q134 34 134 45V96Q134 107 123 107H47',pink,10) + stroke('M43 41H119Q127 41 127 49V101Q127 109 119 109H43Q35 109 35 101V49Q35 41 43 41Z',blue,10) + path('M35 60H127V69H35Z',blue),
  },
  {
    id: '07', slug: 'negative-p', name: '负形门户', tag: '青绿渐变 · 一体化实体',
    text: '用完整卡片作为色块，把 P 以透明负形嵌入其中。适合在应用图标、托盘与启动界面中统一使用。',
    defs: gradient('portal', green, teal),
    shape: path('M39 32H121Q137 32 137 48V112Q137 128 121 128H39Q23 128 23 112V48Q23 32 39 32ZM54 52V111H67V91H91Q109 91 109 73Q109 52 89 52ZM67 65H88Q96 65 96 73Q96 79 88 79H67Z','url(#portal)','fill-rule="evenodd"'),
  },
  {
    id: '08', slug: 'flow', name: '流线卡片', tag: '橙红 × 蓝 · 动态对比',
    text: '保留上下分区，把水平磁条改写为一道上升切口。用冷暖色面的交接体现执行速度与方向感。',
    defs: gradient('warm', orange, pink) + gradient('cool', blue, deep),
    shape: path('M37 37H124Q137 37 137 50V58L23 85V51Q23 37 37 37Z','url(#warm)') + path('M23 96L137 69V109Q137 123 123 123H37Q23 123 23 109Z','url(#cool)'),
  },
  {
    id: '09', slug: 'focus', name: '聚焦视域', tag: '蓝紫 × 青 · 开放边界',
    text: '把卡片边界拆为两组相向的转角，并通过内部的短横连接。用开放的框架表达可扩展的桌面工作入口。',
    defs: gradient('focus-left', blue, purple) + gradient('focus-right', cyan, teal),
    shape: path('M40 35H92V48H42Q35 48 35 55V105Q35 112 42 112H57V125H40Q22 125 22 107V53Q22 35 40 35Z','url(#focus-left)') + path('M103 35H120Q138 35 138 53V107Q138 125 120 125H68V112H118Q125 112 125 105V55Q125 48 118 48H103Z','url(#focus-right)') + rect(48,62,65,10,2,blue) + rect(48,83,36,10,2,teal),
  },
  {
    id: '10', slug: 'interlock', name: '交叠矩阵', tag: '蓝紫 × 青绿 · 模块协作',
    text: '两个斜向卡片框形成互锁，中央交汇处强调协作关系。偏几何的构成，适合建立独立的品牌符号。',
    defs: gradient('link-a', purple, blue) + gradient('link-b', cyan, teal),
    shape: `<g transform="translate(80 80) rotate(-28) translate(-80 -80)">${path('M38 29H84Q96 29 96 41V88Q96 100 84 100H38Q26 100 26 88V41Q26 29 38 29ZM40 43V86H82V43Z','url(#link-a)','fill-rule="evenodd"')}${path('M76 61H122Q134 61 134 73V120Q134 132 122 132H76Q64 132 64 120V73Q64 61 76 61ZM78 75V118H120V75Z','url(#link-b)','fill-rule="evenodd"')}${path('M64 77H78V100H64Z',deep)}</g>`,
  },
]

for (const item of variants) {
  item.file = `logo-${item.id}-${item.slug}.svg`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 160 160" fill="none" role="img" aria-labelledby="title desc"><title id="title">Parallax · ${item.name}</title><desc id="desc">${item.text}</desc><defs>${item.defs || ''}</defs>${item.shape}</svg>\n`
  writeFileSync(join(folder, item.file), svg, 'utf8')
}

const cards = variants.map((item) => `<article class="concept">
  <button class="art" data-file="${item.file}" data-name="${item.name}" aria-label="放大查看：${item.name}"><img src="${item.file}" alt="${item.name}标志" width="240" height="240"><span class="wordmark" aria-hidden="true">Parallax</span></button>
  <div class="information"><div class="title-row"><h2>${item.id} / ${item.name}</h2><a href="${item.file}" download aria-label="下载${item.name}的 SVG">下载 SVG ↗</a></div><p class="tag">${item.tag}</p><p>${item.text}</p>
  <div class="samples" aria-label="小尺寸预览">${[16,24,32,48].map(size => `<span><img src="${item.file}" alt="" width="${size}" height="${size}"><small>${size}px</small></span>`).join('')}<span class="dark-sample"><img src="${item.file}" alt="深底效果" width="48" height="48"></span></div></div>
</article>`).join('\n')

writeFileSync(join(folder, 'index.html'), `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Parallax · 十款卡片 Logo 提案</title>
<link rel="stylesheet" href="../../../src/renderer/src/styles/tokens.css">
<style>
*{box-sizing:border-box}body{margin:0;background:var(--agent-bg);color:var(--agent-ink);font-family:var(--font-ui);font-size:16px;line-height:1.65}button,a{-webkit-tap-highlight-color:transparent}button{font:inherit;color:inherit;cursor:pointer}a{color:inherit;text-underline-offset:5px}button:focus-visible,a:focus-visible{outline:3px solid var(--contact-selected-bg);outline-offset:5px}main{max-width:1440px;margin:auto;padding:40px 40px 60px}header{display:flex;align-items:flex-start;justify-content:space-between;gap:32px}h1{font-size:clamp(30px,4vw,56px);letter-spacing:-.04em;line-height:1.12;margin:0 0 18px}header p{max-width:680px;margin:0}.tools{display:flex;gap:10px;flex-shrink:0}.tools button,dialog button{border:0;border-radius:var(--radius-control);padding:10px 16px;background:var(--agent-raised)}.tools button[aria-pressed=true]{background:var(--agent-signal);color:var(--accent-ink)}.source{margin:32px 0;display:flex;align-items:center;gap:20px;background:var(--agent-raised);padding:18px 24px;border-radius:var(--radius-card)}.source img{width:48px;height:48px}.source p{margin:0}.source small{display:block;color:var(--agent-muted);font-size:14px}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:24px}.concept{overflow:hidden;background:var(--agent-chat-bg);border-radius:var(--radius-card)}.art{display:flex;width:100%;height:240px;align-items:center;justify-content:center;background:var(--agent-raised);border:0;padding:0}.art img{width:224px;height:224px;transition:transform var(--duration-fast) var(--ease-standard)}.art:hover img{transform:translateY(-5px) rotate(-3deg)}.information{padding:22px 26px 24px}.title-row{display:flex;justify-content:space-between;align-items:center;gap:12px}h2{font-size:23px;margin:0;line-height:1.3}.title-row a{font-size:14px;white-space:nowrap}.tag{color:var(--agent-muted);font-size:14px;margin:8px 0}.information p:not(.tag){margin:10px 0 20px;min-height:54px}.samples{display:flex;align-items:center;gap:22px;min-height:72px}.samples>span{display:flex;align-items:center;flex-direction:column;justify-content:space-between;gap:5px}.samples small{font-size:12px;color:var(--agent-muted)}.samples .dark-sample{margin-left:auto;background:var(--terminal-bg);width:64px;height:64px;justify-content:center;border-radius:var(--radius-card)}footer{display:flex;justify-content:space-between;gap:24px;padding-top:36px;color:var(--agent-muted);font-size:14px}dialog{padding:24px;background:var(--agent-bg);color:var(--agent-ink);border:0;border-radius:var(--radius-window);max-width:90vw;width:600px;box-shadow:var(--shadow-pop)}dialog::backdrop{background:var(--dialog-overlay)}.dialog-top{display:flex;justify-content:space-between;align-items:center;gap:16px}.dialog-top h2{font-size:22px}dialog .large{display:block;width:min(100%,480px);height:auto;margin:12px auto}dialog .actions{display:flex;align-items:center;justify-content:space-between}.mono .concept img,.mono dialog .large{filter:grayscale(1)}[data-theme=dark] .source img{filter:invert(1)}
.art{flex-direction:column;height:280px}.art img{width:208px;height:208px}.art:hover img{transform:scale(1.025)}.wordmark{font-size:25px;font-weight:600;letter-spacing:-.045em;line-height:1.1;margin-top:-16px;margin-bottom:16px}
@media(max-width:900px){main{padding:28px 24px}header{flex-direction:column}.tools{flex-wrap:wrap}.information{padding:20px}.title-row{align-items:flex-start;flex-direction:column}.samples{gap:16px}}
@media(max-width:600px){main{padding:24px 16px}.grid{grid-template-columns:1fr;gap:20px}.art{height:220px}.source{padding:16px;gap:16px}.source img{width:40px;height:40px}footer{flex-direction:column;gap:8px}h2{font-size:22px}.title-row{flex-direction:row;align-items:center}.information p:not(.tag){min-height:0}}
@media(prefers-reduced-motion:reduce){*{transition:none!important}.art:hover img{transform:none}}
</style></head>
<body><main><header><div><h1>Parallax 品牌标志探索</h1><p>以卡片为起点，用几何、色彩与空间关系构建专业桌面工具的品牌识别。十款方案分别探索视差、折叠、负形与模块协作。</p></div><div class="tools"><button id="theme" aria-pressed="false">深色背景</button><button id="mono" aria-pressed="false">灰度检验</button></div></header>
<aside class="source" aria-label="原始图形"><img src="credit-card.svg" alt="原始信用卡线性图标"><p>设计母题：卡片轮廓、横向分区、视窗结构<small>点击放大查看；下方提供 16 / 24 / 32 / 48px 尺寸与深底效果。</small></p></aside>
<section class="grid" aria-label="十款 Logo 设计方案">${cards}</section>
<footer><span>Parallax · 彩色几何标志 / 10 款方向</span><span>全部为透明背景 SVG，可独立编辑与缩放。</span></footer></main>
<dialog id="detail" aria-labelledby="detail-title"><div class="dialog-top"><h2 id="detail-title"></h2><button id="close" aria-label="关闭放大预览">关闭 ×</button></div><img class="large" id="detail-image" alt="" width="480" height="480"><div class="actions"><span>透明背景 · 矢量源文件</span><a id="detail-download" download>下载 SVG ↗</a></div></dialog>
<script>
// 仅操作预览状态，不依赖网络或应用运行环境。
const root=document.documentElement;
document.querySelector('#theme').addEventListener('click',function(){const dark=root.dataset.theme!=='dark';root.dataset.theme=dark?'dark':'light';this.setAttribute('aria-pressed',String(dark));this.textContent=dark?'浅色背景':'深色背景'});
document.querySelector('#mono').addEventListener('click',function(){this.setAttribute('aria-pressed',String(root.classList.toggle('mono')))});
const detail=document.querySelector('#detail');
document.querySelectorAll('.art').forEach(button=>button.addEventListener('click',()=>{document.querySelector('#detail-title').textContent=button.dataset.name;const image=document.querySelector('#detail-image');image.src=button.dataset.file;image.alt=button.dataset.name+'放大预览';document.querySelector('#detail-download').href=button.dataset.file;detail.showModal()}));
document.querySelector('#close').addEventListener('click',()=>detail.close());
detail.addEventListener('click',event=>{if(event.target===detail){const rect=detail.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)detail.close()}});
</script></body></html>`, 'utf8')
console.log(`已生成 ${variants.length} 款 SVG 和 index.html`)
