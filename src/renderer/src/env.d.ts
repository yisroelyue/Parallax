/// <reference types="vite/client" />

import type { ParallaxApi } from '@shared/types'

declare global {
  interface Window {
    parallax: ParallaxApi
  }
}

declare module '*.svg' {
  const source: string
  export default source
}

declare module '*.png' {
  const source: string
  export default source
}

declare module '*.jpg' {
  const source: string
  export default source
}

export {}
