import type { FC } from 'react';
import { AssistantRuntimeProvider, useLocalRuntime } from '@assistant-ui/react';
import AgentChat from './AgentChat';
import { agentAdapter } from './agentAdapter';
import './agent.css';

/** Conversation stays in memory: leaving the screen starts a fresh chat. */
const AgentQuery: FC = () => {
  const runtime = useLocalRuntime(agentAdapter);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <AgentChat />
    </AssistantRuntimeProvider>
  );
};

export default AgentQuery;
