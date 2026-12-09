import { useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { animalsApi, eventsApi, necropsyReportsApi } from '../services/api';
import { AnimalType, EventType, SheepGender } from '../types';
import type { Animal, Event, EventCreateRequest, NecropsyReport } from '../types';
import AnimalPicker from './AnimalPicker';
import Wizard, { type Step } from './Wizard';
import {
  EVENT_TYPES, animalName, errorText, friendlyDate, localDate, sendOrQueue, titleCase, useExit,
} from './helpers';
import StatusScreen from './StatusScreen';
import { BigButton, Choice, Choices, ConfirmSheet, DateChoice, DoneScreen, Field, FileButton } from './ui';

interface Lamb {
  tag: string;
  name: string;
  sex: SheepGender | '';
}

type EventWithAnimal = Event & { animal?: Animal };

const EMPTY_LAMB: Lamb = { tag: '', name: '', sex: '' };
const MAX_LAMBS = 5;

export default function EventWizard({ isEdit = false }: { isEdit?: boolean }) {
  const { id } = useParams<{ id: string }>();
  const [run, setRun] = useState(0);
  const existing = useQuery({
    queryKey: ['event', Number(id)],
    queryFn: () => eventsApi.getById(Number(id)).then(res => res.data as EventWithAnimal),
    enabled: isEdit,
  });

  if (isEdit && !existing.data) return <StatusScreen error={existing.isError} />;
  return <EventSteps key={`${id}-${run}`} event={existing.data} onAgain={() => setRun(n => n + 1)} />;
}

function EventSteps({ event, onAgain }: { event?: EventWithAnimal; onAgain: () => void }) {
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const preselected = event ? undefined : Number(params.get('animal_id')) || undefined;
  const exit = useExit(event ? '/events' : '/');

  const [types, setTypes] = useState<EventType[]>(event ? [event.event_type] : []);
  const [ids, setIds] = useState<number[]>(event ? [event.animal_id] : preselected ? [preselected] : []);
  const [date, setDate] = useState(event?.event_date.slice(0, 10) ?? localDate());
  const [description, setDescription] = useState(event?.description ?? '');
  const [notes, setNotes] = useState(event?.notes ?? '');
  const [lambCount, setLambCount] = useState<number | null>(null);
  const [lambs, setLambs] = useState<Lamb[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [dirty, setDirty] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [reportToRemove, setReportToRemove] = useState<NecropsyReport | null>(null);

  const animalsQuery = useQuery({
    queryKey: ['animals'],
    queryFn: () => animalsApi.getAll().then(res => res.data),
  });
  const allAnimals = animalsQuery.data ?? [];
  const animals = allAnimals.filter(a => a.on_farm);
  const findAnimal = (animalId: number) =>
    allAnimals.find(a => a.id === animalId) ?? (event?.animal?.id === animalId ? event.animal : undefined);
  const nameOf = (animalId: number) => {
    const a = findAnimal(animalId);
    return a ? animalName(a) : `Animal #${animalId}`;
  };

  const single = ids.length === 1 && types.length === 1;
  const askLambs = !event && ids.length === 1 && types.includes(EventType.LAMBING);
  const askNecropsy = single && types[0] === EventType.DEATH;
  const eventCount = ids.length * types.length;
  const lambsToAdd = askLambs ? Array.from({ length: lambCount ?? 0 }, (_, i) => lambs[i] ?? EMPTY_LAMB) : [];

  const reports = useQuery({
    queryKey: ['necropsy-reports', event?.id],
    queryFn: () => necropsyReportsApi.getByEvent(event!.id).then(res => res.data),
    enabled: !!event && types.includes(EventType.DEATH),
  });

  const change = <T,>(setter: (value: T) => void) => (value: T) => {
    setDirty(true);
    setter(value);
  };

  const updateLamb = (i: number, patch: Partial<Lamb>) => {
    setDirty(true);
    setLambs(previous => {
      const next = [...previous];
      while (next.length <= i) next.push(EMPTY_LAMB);
      next[i] = { ...next[i], ...patch };
      return next;
    });
  };

  // What has already reached the server, so that pressing Save again never duplicates it
  const done = useRef({ lambs: new Set<string>(), queued: false });

  const save = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      const progress = done.current;
      const dam = findAnimal(ids[0]);

      for (const lamb of lambsToAdd) {
        const tag = lamb.tag.trim();
        if (progress.lambs.has(tag)) continue;
        const sent = await sendOrQueue(animalsApi.create({
          tag_number: tag,
          name: lamb.name.trim() || undefined,
          animal_type: AnimalType.SHEEP,
          sheep_gender: lamb.sex || undefined,
          birth_date: date,
          dam_id: ids[0],
          current_location_id: dam?.current_location_id,
        }));
        progress.queued ||= sent.queued;
        progress.lambs.add(tag);
      }

      const records: EventCreateRequest[] = ids.flatMap(animal_id =>
        types.map(event_type => ({
          animal_id,
          event_type,
          event_date: new Date(date).toISOString(),
          description,
          notes,
        })),
      );

      let eventId: number | undefined;
      if (event) {
        const sent = await sendOrQueue(eventsApi.update(event.id, records[0]));
        progress.queued ||= sent.queued;
        eventId = event.id;
      } else if (records.length > 1) {
        const sent = await sendOrQueue(eventsApi.createBulk(records));
        progress.queued ||= sent.queued;
      } else {
        const sent = await sendOrQueue(eventsApi.create(records[0]));
        progress.queued ||= sent.queued;
        if (!sent.queued) eventId = sent.data.id;
      }

      // The event is stored now, so a failed attachment is a warning, not a failed save
      let failedFiles = 0;
      for (const file of askNecropsy ? files : []) {
        try {
          if (eventId === undefined) throw new Error('no event id yet');
          await necropsyReportsApi.upload(eventId, file);
        } catch {
          failedFiles += 1;
        }
      }
      return { queued: progress.queued, failedFiles };
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['events'] });
      queryClient.invalidateQueries({ queryKey: ['event'] });
      queryClient.invalidateQueries({ queryKey: ['animals'] });
      queryClient.invalidateQueries({ queryKey: ['necropsy-reports'] });
    },
  });

  const remove = useMutation({
    networkMode: 'always',
    mutationFn: () => sendOrQueue(eventsApi.delete(event!.id)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['events'] });
      exit();
    },
  });

  const removeReport = useMutation({
    mutationFn: (reportId: number) => necropsyReportsApi.delete(reportId),
    onSuccess: () => {
      setReportToRemove(null);
      queryClient.invalidateQueries({ queryKey: ['necropsy-reports'] });
    },
  });

  if (animalsQuery.isPending) return <StatusScreen />;
  if (animalsQuery.isError && !animalsQuery.data) return <StatusScreen error />;

  if (save.isSuccess) {
    return (
      <DoneScreen
        title={event || eventCount === 1 ? 'Event saved' : `${eventCount} events saved`}
        queued={save.data.queued}
        warning={save.data.failedFiles > 0
          ? 'The PDF did not upload. Open the event later to add it again.'
          : undefined}
        onClose={exit}
      >
        {!event && <BigButton onClick={onAgain}>Record another</BigButton>}
        <BigButton variant="primary" onClick={exit}>Done</BigButton>
      </DoneScreen>
    );
  }

  const typeList = types.map(titleCase).join(', ');
  const animalList = ids.length > 3 ? `${ids.length} animals` : ids.map(nameOf).join(', ');

  const toggleType = (type: EventType) => {
    if (event) change(setTypes)([type]);
    else change(setTypes)(types.includes(type) ? types.filter(t => t !== type) : [...types, type]);
  };

  const tagProblem = (tag: string, i: number): string | undefined => {
    const value = tag.trim().toLowerCase();
    if (!value || done.current.lambs.has(tag.trim())) return undefined;
    if (lambsToAdd.some((l, j) => j !== i && l.tag.trim().toLowerCase() === value)) {
      return 'Two lambs have this tag.';
    }
    const owner = allAnimals.find(a => a.tag_number.toLowerCase() === value);
    return owner ? `${animalName(owner)} already has this tag.` : undefined;
  };

  const steps: Step[] = [
    {
      id: 'types',
      title: 'What happened?',
      hint: event ? undefined : 'You can pick more than one.',
      complete: types.length > 0,
      autoAdvance: !!event,
      summary: { label: 'What happened', value: typeList },
      content: nav => (
        <Choices columns={2}>
          {EVENT_TYPES.map(type => (
            <Choice
              key={type}
              title={titleCase(type)}
              selected={types.includes(type)}
              onClick={() => {
                toggleType(type);
                if (event) nav.advance();
              }}
            />
          ))}
        </Choices>
      ),
    },
    {
      id: 'animals',
      title: event ? 'Which animal?' : 'Which animals?',
      complete: ids.length > 0,
      autoAdvance: !!event,
      reviewOnly: !!preselected,
      summary: { label: ids.length > 1 ? 'Animals' : 'Animal', value: animalList },
      content: nav => (
        <AnimalPicker
          animals={animals}
          selected={ids}
          onSelectMany={event ? undefined : change(setIds)}
          onToggle={animalId => {
            if (event) {
              change(setIds)([animalId]);
              nav.advance();
            } else {
              change(setIds)(ids.includes(animalId) ? ids.filter(i => i !== animalId) : [...ids, animalId]);
            }
          }}
        />
      ),
    },
  ];

  if (askLambs) {
    steps.push({
      id: 'lambCount',
      title: 'How many lambs to add?',
      hint: 'Each lamb gets its own animal record.',
      complete: lambCount !== null,
      autoAdvance: true,
      summary: { label: 'New lambs', value: lambCount ? String(lambCount) : 'None' },
      content: nav => (
        <Choices columns={2}>
          {Array.from({ length: MAX_LAMBS + 1 }, (_, n) => (
            <Choice
              key={n}
              title={n === 0 ? 'None' : String(n)}
              selected={lambCount === n}
              onClick={() => {
                change(setLambCount)(n);
                nav.advance();
              }}
            />
          ))}
        </Choices>
      ),
    });

    lambsToAdd.forEach((lamb, i) => {
      const problem = tagProblem(lamb.tag, i);
      steps.push({
        id: `lamb-${i}`,
        title: `Lamb ${i + 1} of ${lambsToAdd.length}`,
        complete: lamb.tag.trim() !== '' && !problem && lamb.sex !== '',
        summary: {
          label: `Lamb ${i + 1}`,
          value: [`Tag ${lamb.tag}`, lamb.name, lamb.sex && titleCase(lamb.sex)].filter(Boolean).join(' · '),
        },
        content: () => (
          <>
            <Field label="Tag number" value={lamb.tag} error={problem} onChange={tag => updateLamb(i, { tag })} />
            <Choices columns={2}>
              <Choice title="Ewe" selected={lamb.sex === SheepGender.EWE} onClick={() => updateLamb(i, { sex: SheepGender.EWE })} />
              <Choice title="Ram" selected={lamb.sex === SheepGender.RAM} onClick={() => updateLamb(i, { sex: SheepGender.RAM })} />
            </Choices>
            <Field label="Name (optional)" value={lamb.name} onChange={name => updateLamb(i, { name })} />
          </>
        ),
      });
    });
  }

  steps.push(
    {
      id: 'date',
      title: 'When?',
      complete: date !== '',
      summary: { label: 'When', value: friendlyDate(date) },
      content: nav => <DateChoice value={date} onChange={change(setDate)} onPicked={nav.advance} />,
    },
    {
      id: 'description',
      title: 'Add a note?',
      hint: 'Tip: the microphone on your keyboard lets you speak it.',
      blank: !description,
      summary: { label: 'Note', value: description || 'None' },
      content: () => <Field label="Note" multiline value={description} onChange={change(setDescription)} />,
    },
    {
      id: 'notes',
      title: 'Extra notes',
      reviewOnly: true,
      summary: { label: 'Extra notes', value: notes || 'None' },
      content: () => <Field label="Extra notes" multiline value={notes} onChange={change(setNotes)} />,
    },
  );

  if (askNecropsy) {
    const existing = reports.data ?? [];
    steps.push({
      id: 'necropsy',
      title: 'Necropsy report?',
      blank: files.length === 0,
      summary: {
        label: 'Necropsy report',
        value: [...existing.map(r => r.original_filename), ...files.map(f => f.name)].join(', ') || 'None',
      },
      content: () => (
        <>
          {existing.map(report => (
            <div key={report.id} className="m-card">
              <strong>{report.original_filename}</strong>
              <BigButton variant="danger" onClick={() => setReportToRemove(report)}>Remove</BigButton>
            </div>
          ))}
          {files.map(file => (
            <div key={`${file.name}-${file.lastModified}`} className="m-card">
              <strong>{file.name}</strong>
              <BigButton onClick={() => setFiles(files.filter(f => f !== file))}>Don't attach</BigButton>
            </div>
          ))}
          <FileButton label="Add PDF" accept="application/pdf" onFile={file => change(setFiles)([...files, file])} />
          {reportToRemove && (
            <ConfirmSheet
              title="Remove this report?"
              message={reportToRemove.original_filename}
              confirmLabel="Remove"
              busy={removeReport.isPending}
              onConfirm={() => removeReport.mutate(reportToRemove.id)}
              onCancel={() => setReportToRemove(null)}
            />
          )}
        </>
      ),
    });
  }

  const saveError = save.isError
    ? [
        errorText(save.error),
        done.current.lambs.size > 0 ? `Lambs already saved: ${[...done.current.lambs].join(', ')}.` : '',
      ].join(' ')
    : remove.isError ? errorText(remove.error) : null;

  return (
    <Wizard
      name={event ? 'Edit event' : 'Record event'}
      steps={steps}
      startAtReview={!!event}
      saveLabel={event ? 'Save changes' : eventCount > 1 ? `Save ${eventCount} events` : 'Save event'}
      onSave={() => save.mutate()}
      saving={save.isPending}
      error={saveError}
      dirty={dirty}
      onExit={exit}
      reviewExtra={event && (
        <>
          <BigButton variant="danger" onClick={() => setConfirmDelete(true)}>Delete this event</BigButton>
          {confirmDelete && (
            <ConfirmSheet
              title="Delete this event?"
              message="This cannot be undone."
              confirmLabel="Delete"
              busy={remove.isPending}
              onConfirm={() => remove.mutate()}
              onCancel={() => setConfirmDelete(false)}
            />
          )}
        </>
      )}
    />
  );
}
