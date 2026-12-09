import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { animalsApi, careCompletionsApi, careSchedulesApi, locationsApi } from '../services/api';
import { TaskStatus } from '../types';
import type { UpcomingTask } from '../types';
import StatusScreen from './StatusScreen';
import { useUpcomingTasks } from './useUpcomingTasks';
import Wizard, { type Step } from './Wizard';
import {
  animalName, daysFromToday, errorText, friendlyDate, locationName, sendOrQueue, useExit,
} from './helpers';
import { BigButton, Choice, Choices, DoneScreen, Field, LinkButton, Loading, Message } from './ui';

function dueText(date: string): string {
  const days = daysFromToday(date);
  if (days < -1) return `${-days} days late`;
  if (days === -1) return '1 day late';
  return `Due ${friendlyDate(date).replace(/^(Today|Tomorrow)$/, w => w.toLowerCase())}`;
}

function useSubjects() {
  const animals = useQuery({ queryKey: ['animals'], queryFn: () => animalsApi.getAll().then(r => r.data) });
  const locations = useQuery({ queryKey: ['locations'], queryFn: () => locationsApi.getAll().then(r => r.data) });

  return (task: { animal_ids?: number[]; location_id?: number }): string => {
    const ids = task.animal_ids ?? [];
    const who = ids.length > 3
      ? `${ids.length} animals`
      : ids.map(id => {
          const a = animals.data?.find(x => x.id === id);
          return a ? animalName(a) : `#${id}`;
        }).join(', ');
    const place = locations.data?.find(l => l.id === task.location_id);
    return [who, place && locationName(place)].filter(Boolean).join(' · ');
  };
}

export function TasksScreen() {
  const tasks = useUpcomingTasks();
  const subjects = useSubjects();
  const navigate = useNavigate();

  const sorted = [...(tasks.data ?? [])].sort((a, b) => a.due_date.localeCompare(b.due_date));
  const groups: Array<[string, UpcomingTask[]]> = [
    ['Late', sorted.filter(t => daysFromToday(t.due_date) < 0)],
    ['Today', sorted.filter(t => daysFromToday(t.due_date) === 0)],
    ['Coming up', sorted.filter(t => daysFromToday(t.due_date) > 0)],
  ];

  return (
    <div className="m-screen">
      {tasks.isPending && <Loading />}
      {tasks.isError && <Message kind="error">Could not load tasks. Check your signal.</Message>}
      {tasks.data?.length === 0 && <Message>Nothing due in the next two weeks.</Message>}

      {groups.filter(([, list]) => list.length > 0).map(([heading, list]) => (
        <section key={heading} className="m-stack">
          <h2>{heading} ({list.length})</h2>
          <Choices>
            {list.map(task => (
              <Choice
                key={task.schedule_id}
                title={task.title}
                subtitle={[dueText(task.due_date), subjects(task)].filter(Boolean).join(' · ')}
                onClick={() => navigate(`/tasks/${task.schedule_id}`)}
              />
            ))}
          </Choices>
        </section>
      ))}

      <LinkButton to="/care-schedules">All care schedules</LinkButton>
      <LinkButton to="/care-schedules/new">New care schedule</LinkButton>
    </div>
  );
}

export function TaskWizard() {
  const { id } = useParams<{ id: string }>();
  const scheduleId = Number(id);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const exit = useExit('/tasks');
  const subjects = useSubjects();
  // Only the "upcoming" list says which animals a task is for; the single-schedule endpoint leaves them out
  const upcoming = useUpcomingTasks();
  const [status, setStatus] = useState<TaskStatus | null>(null);
  const [notes, setNotes] = useState('');

  const schedule = useQuery({
    queryKey: ['care-schedule', scheduleId],
    queryFn: () => careSchedulesApi.getById(scheduleId).then(res => res.data),
  });

  const save = useMutation({
    networkMode: 'always',
    mutationFn: () => sendOrQueue(careCompletionsApi.create({
      schedule_id: scheduleId,
      scheduled_date: schedule.data!.next_due_date,
      completed_date: new Date().toISOString(),
      status: status!,
      notes: notes || undefined,
    })),
    onSettled: () => {
      for (const key of ['upcoming-tasks', 'care-schedules', 'careSchedules', 'care-schedules-summary', 'care-schedule', 'care-completions']) {
        queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
  });

  if (save.isSuccess) {
    return (
      <DoneScreen
        title={status === TaskStatus.SKIPPED ? 'Marked as skipped' : 'Marked as done'}
        queued={save.data.queued}
        onClose={exit}
      >
        <BigButton variant="primary" onClick={exit}>Done</BigButton>
      </DoneScreen>
    );
  }

  if (!schedule.data) return <StatusScreen error={schedule.isError} />;
  const task = schedule.data;
  const listed = upcoming.data?.find(t => t.schedule_id === scheduleId);

  const steps: Step[] = [
    {
      id: 'status',
      title: task.title,
      hint: [dueText(task.next_due_date), subjects(listed ?? task)].filter(Boolean).join(' · '),
      complete: status !== null,
      autoAdvance: true,
      content: nav => (
        <>
          {(task.description || task.notes) && (
            <div className="m-card">
              {task.description && <span>{task.description}</span>}
              {task.notes && <span>{task.notes}</span>}
            </div>
          )}
          <Choices>
            <Choice title="It's done" selected={status === TaskStatus.COMPLETED}
              onClick={() => { setStatus(TaskStatus.COMPLETED); nav.advance(); }} />
            <Choice title="Skip this time" selected={status === TaskStatus.SKIPPED}
              onClick={() => { setStatus(TaskStatus.SKIPPED); nav.advance(); }} />
          </Choices>
          <BigButton onClick={() => navigate(`/care-schedules/${task.id}`)}>More about this task</BigButton>
        </>
      ),
    },
    {
      id: 'notes',
      title: 'Add a note?',
      hint: 'Optional.',
      content: () => <Field label="Note" multiline value={notes} onChange={setNotes} />,
    },
  ];

  return (
    <Wizard
      key={scheduleId}
      name="Care task"
      steps={steps}
      skipReview
      saveLabel="Save"
      onSave={() => save.mutate()}
      saving={save.isPending}
      error={save.isError ? errorText(save.error) : null}
      dirty={status !== null || notes !== ''}
      onExit={exit}
    />
  );
}
