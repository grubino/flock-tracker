import React, { useState, useRef, useEffect } from 'react';
import {
  Card,
  Text,
  Button,
  Input,
  makeStyles,
  tokens,
  Spinner,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
} from '@fluentui/react-components';
import { Send24Regular, ChatSparkle24Regular } from '@fluentui/react-icons';
import { agentApi } from '../../services/api';
import { failureMessage, waitForTask } from '../../services/tasks';

const useStyles = makeStyles({
  container: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalL,
    maxWidth: '1200px',
    margin: '0 auto',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spacingHorizontalM,
  },
  inputSection: {
    display: 'flex',
    gap: tokens.spacingHorizontalM,
    alignItems: 'flex-start',
  },
  input: {
    flexGrow: 1,
  },
  examplesSection: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalS,
  },
  exampleButton: {
    textAlign: 'left',
    justifyContent: 'flex-start',
  },
  resultsSection: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalM,
  },
  statusText: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spacingHorizontalS,
  },
  sqlSection: {
    backgroundColor: tokens.colorNeutralBackground2,
    padding: tokens.spacingVerticalM,
    borderRadius: tokens.borderRadiusMedium,
    fontFamily: 'monospace',
    fontSize: tokens.fontSizeBase200,
    whiteSpace: 'pre-wrap',
    overflowX: 'auto',
  },
  answerSection: {
    backgroundColor: tokens.colorNeutralBackground3,
    padding: tokens.spacingVerticalL,
    borderRadius: tokens.borderRadiusMedium,
    fontSize: tokens.fontSizeBase300,
    lineHeight: '1.6',
    whiteSpace: 'pre-wrap',
  },
});

const EXAMPLE_QUESTIONS = [
  "How many sheep do we have?",
  "What are the total expenses for feed this month?",
  "Show me all animals born this year",
  "What's the average expense per category?",
  "Which animals need vaccinations soon?",
  "What are the top 5 most expensive items we've purchased?",
];

const AgentQuery: React.FC = () => {
  const styles = useStyles();
  const [question, setQuestion] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [sql, setSql] = useState<string | null>(null);
  const [answer, setAnswer] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Bumped to stop waiting, when the screen is left
  const attempt = useRef(0);
  useEffect(() => () => { attempt.current += 1; }, []);

  const handleSubmit = async () => {
    if (!question.trim() || isLoading) return;
    const mine = ++attempt.current;
    const cancelled = () => attempt.current !== mine;

    setIsLoading(true);
    setSql(null);
    setAnswer(null);
    setError(null);

    try {
      const { task_id } = (await agentApi.ask(question.trim())).data;
      const result = await waitForTask(() => agentApi.getAnswer(task_id).then(r => r.data), cancelled);
      setAnswer(result.answer);
      setSql(result.sql);
    } catch (err) {
      if (!cancelled()) setError(failureMessage(err));
    }
    if (!cancelled()) setIsLoading(false);
  };

  const handleExampleClick = (exampleQuestion: string) => {
    setQuestion(exampleQuestion);
  };

  return (
    <div className={styles.container}>
      <Card>
        <div className={styles.header}>
          <ChatSparkle24Regular />
          <Text size={600} weight="semibold">
            Ask Questions About Your Data
          </Text>
        </div>

        <Text block style={{ marginTop: tokens.spacingVerticalS }}>
          Ask about your animals, events, care, expenses and products. An AI service looks up the answer,
          so check anything that matters.
        </Text>

        <div className={styles.inputSection} style={{ marginTop: tokens.spacingVerticalL }}>
          <Input
            className={styles.input}
            placeholder="Ask a question about your animals, expenses, or events..."
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyPress={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            disabled={isLoading}
            size="large"
          />
          <Button
            appearance="primary"
            icon={<Send24Regular />}
            onClick={handleSubmit}
            disabled={isLoading || !question.trim()}
            size="large"
          >
            Ask
          </Button>
        </div>

        <div className={styles.examplesSection} style={{ marginTop: tokens.spacingVerticalM }}>
          <Text size={300} weight="semibold">
            Example questions:
          </Text>
          {EXAMPLE_QUESTIONS.map((example, index) => (
            <Button
              key={index}
              appearance="subtle"
              className={styles.exampleButton}
              onClick={() => handleExampleClick(example)}
              disabled={isLoading}
              size="small"
            >
              {example}
            </Button>
          ))}
        </div>
      </Card>

      {(isLoading || answer || error) && (
        <Card>
          <div className={styles.resultsSection}>
            {isLoading && (
              <div className={styles.statusText}>
                <Spinner size="tiny" />
                <Text size={300}>Looking through your records…</Text>
              </div>
            )}

            {error && (
              <MessageBar intent="error">
                <MessageBarBody>
                  <MessageBarTitle>Error</MessageBarTitle>
                  {error}
                </MessageBarBody>
              </MessageBar>
            )}

            {answer && (
              <div>
                <Text weight="semibold" block style={{ marginBottom: tokens.spacingVerticalS }}>
                  Answer:
                </Text>
                <div className={styles.answerSection}>{answer}</div>
              </div>
            )}

            {sql && (
              <div>
                <Text weight="semibold" block style={{ marginBottom: tokens.spacingVerticalS }}>
                  How it was looked up:
                </Text>
                <div className={styles.sqlSection}>{sql}</div>
              </div>
            )}
          </div>
        </Card>
      )}
    </div>
  );
};

export default AgentQuery;
