<script setup lang="ts">
/** 输入框上的提问卡，与桌面通知共用回答控件。 */
import { chat } from '../chat'
import QuestionResponder from '@renderer/components/QuestionResponder.vue'
</script>

<template>
  <QuestionResponder v-if="chat.state.question" :key="chat.state.question.id"
                     :questions="chat.state.question.questions"
                     @answer="chat.answer" @cancel="chat.cancelQuestion"/>
</template>
