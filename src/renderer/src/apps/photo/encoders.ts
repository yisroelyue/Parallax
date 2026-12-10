/*
 * 扩展格式编码器：BMP（24 位无损位图）与 ICO（PNG 容器图标）。
 * Chromium 的 canvas.toBlob 只支持 png / jpeg / webp，这两种手写编码补齐；
 * 仅导出用，保存（写回原格式）仍走原生编码映射。
 */

/** 24 位 BMP：BGR、行序自底向上、每行 4 字节对齐；无 alpha，透明像素合成白底。 */
export async function canvasToBmpBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  const w = canvas.width
  const h = canvas.height
  const src = canvas.getContext('2d')!.getImageData(0, 0, w, h).data
  const rowSize = Math.floor((24 * w + 31) / 32) * 4 // 行字节数按位对齐到 4
  const pixelBytes = rowSize * h
  const size = 14 + 40 + pixelBytes
  const buf = new ArrayBuffer(size)
  const v = new DataView(buf)
  const u8 = new Uint8Array(buf)

  // BITMAPFILEHEADER（14B）
  v.setUint8(0, 0x42)
  v.setUint8(1, 0x4d) // 'BM'
  v.setUint32(2, size, true)
  v.setUint32(10, 54, true) // 像素数据偏移

  // BITMAPINFOHEADER（40B）
  v.setUint32(14, 40, true)
  v.setInt32(18, w, true)
  v.setInt32(22, h, true) // 正数 = 自底向上
  v.setUint16(26, 1, true) // 色彩平面
  v.setUint16(28, 24, true) // 位深
  v.setUint32(30, 0, true) // BI_RGB 无压缩
  v.setUint32(34, pixelBytes, true)
  v.setInt32(38, 2835, true) // 72 DPI
  v.setInt32(42, 2835, true)

  // 像素：自底向上逐行，BGR 顺序，透明合成白底
  let o = 54
  for (let y = h - 1; y >= 0; y--) {
    let p = y * w * 4
    for (let x = 0; x < w; x++) {
      const a = src[p + 3] / 255
      u8[o++] = Math.round(src[p + 2] * a + 255 * (1 - a)) // B
      u8[o++] = Math.round(src[p + 1] * a + 255 * (1 - a)) // G
      u8[o++] = Math.round(src[p + 0] * a + 255 * (1 - a)) // R
      p += 4
    }
    o += rowSize - w * 3 // 行尾补零对齐
  }
  return new Blob([buf], { type: 'image/bmp' })
}

/**
 * 单尺寸 ICO（Vista+ PNG 容器）：超边自动等比缩至 256 内。
 * 尺寸字节 0 表示 256；数据段直接嵌 PNG。
 */
export async function canvasToIcoBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  const max = 256
  let src = canvas
  if (canvas.width > max || canvas.height > max) {
    const k = Math.min(max / canvas.width, max / canvas.height)
    const scaled = document.createElement('canvas')
    scaled.width = Math.max(1, Math.round(canvas.width * k))
    scaled.height = Math.max(1, Math.round(canvas.height * k))
    const ctx = scaled.getContext('2d')!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(canvas, 0, 0, scaled.width, scaled.height)
    src = scaled
  }

  const png = await new Promise<Blob>((resolve, reject) =>
    src.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG 编码失败'))), 'image/png'),
  )
  const pngBytes = new Uint8Array(await png.arrayBuffer())

  const buf = new ArrayBuffer(6 + 16 + pngBytes.length)
  const v = new DataView(buf)
  // ICONDIR（6B）
  v.setUint16(0, 0, true) // 保留
  v.setUint16(2, 1, true) // 类型：图标
  v.setUint16(4, 1, true) // 图像数
  // ICONDIRENTRY（16B）
  v.setUint8(6, src.width >= 256 ? 0 : src.width) // 0 = 256
  v.setUint8(7, src.height >= 256 ? 0 : src.height)
  v.setUint8(8, 0) // 调色板数
  v.setUint8(9, 0) // 保留
  v.setUint16(10, 1, true) // 色彩平面
  v.setUint16(12, 32, true) // 位深
  v.setUint32(14, pngBytes.length, true)
  v.setUint32(18, 22, true) // 数据偏移
  new Uint8Array(buf, 22).set(pngBytes)
  return new Blob([buf], { type: 'image/x-icon' })
}
