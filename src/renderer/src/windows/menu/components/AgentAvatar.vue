<script setup lang="ts">
import logo from '@assets/logo.svg'
</script>

<template>
  <!-- 与应用标志共用主题资源，不在头像组件中重复维护图形。 -->
  <img class="agent-mark parallax-logo" :src="logo" alt="Parallax"/>
</template>

<style scoped>
.agent-mark {
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
  object-fit: contain;
}
</style>
