<script setup lang="ts">
import SettingsDialog from '../components/SettingsDialog.vue'

const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <SettingsDialog @close="emit('close')"/>
</template>
