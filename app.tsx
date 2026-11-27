import { definePluginApp } from '@get-bb/plugin-sdk/app';
import { ChatPanel, tab } from './ChatPanel';
import { SendReview } from './SendReview';

export default definePluginApp(app => {
  app.slots.pendingInteraction({ id: 'review-send', component: SendReview });
  app.slots.experimental_tab({ ...tab, title: 'Grok Bot', icon: 'grok-bot-panel/bot-mark', layout: 'flush', component: ChatPanel });
  app.slots.messageAction({
    id: 'share-to-grok', title: 'Send to Grok Bot…', icon: 'grok-bot-panel/bot-mark',
    run({ selectedText, message, experimental_panel }) {
      const text = selectedText ?? message.text;
      if (text.trim()) experimental_panel.openTab({ tab, target: text });
    },
  });
});
