import { ThreadPrimitive } from '@assistant-ui/react';
import { ChatSparkle24Regular } from '@fluentui/react-icons';

const EXAMPLE_QUESTIONS = [
  'How many sheep do we have?',
  'What are the total expenses for feed this month?',
  'Which animals need vaccinations soon?',
];

/** Shown before the first question. Tapping a question sends it straight away. */
export default function AgentEmpty() {
  return (
    <div className="a-empty">
      <ChatSparkle24Regular className="a-empty__icon" aria-hidden="true" />
      <h2>Ask about your farm</h2>
      <p>Ask about your animals, events, care, expenses and products.</p>
      <div className="a-suggestions">
        {EXAMPLE_QUESTIONS.map(question => (
          <ThreadPrimitive.Suggestion key={question} prompt={question} send className="a-suggestion">
            {question}
          </ThreadPrimitive.Suggestion>
        ))}
      </div>
    </div>
  );
}
