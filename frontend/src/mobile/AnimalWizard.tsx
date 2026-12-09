import { useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { animalsApi, breedsApi, locationsApi } from '../services/api';
import { AnimalType, ChickenGender, SheepGender } from '../types';
import type { Animal, AnimalCreateRequest, BreedComponent } from '../types';
import AnimalPicker from './AnimalPicker';
import StatusScreen from './StatusScreen';
import Wizard, { type Step } from './Wizard';
import {
  animalName, errorText, friendlyDate, locationName, sendOrQueue, titleCase, useExit,
} from './helpers';
import { BigButton, Choice, Choices, DateChoice, DoneScreen, Field } from './ui';

// Mirrors the breed rules in components/animals/AnimalForm.tsx
interface BreedRow {
  breed_name: string;
  percentage: number | undefined;
  inherited: boolean;
  pct_locked: boolean;
}

const rowsFor = (animal?: Animal): BreedRow[] =>
  (animal?.effective_breed_components ?? []).map(c => ({
    breed_name: c.breed_name,
    percentage: c.percentage ?? undefined,
    inherited: c.source === 'inherited',
    pct_locked: c.source === 'inherited' && c.percentage != null,
  }));

export default function AnimalWizard({ isEdit = false }: { isEdit?: boolean }) {
  const { id } = useParams<{ id: string }>();
  const [run, setRun] = useState(0);
  const existing = useQuery({
    queryKey: ['animal', Number(id)],
    queryFn: () => animalsApi.getById(Number(id)).then(res => res.data),
    enabled: isEdit,
  });

  if (isEdit && !existing.data) return <StatusScreen error={existing.isError} />;
  return <AnimalSteps key={`${id}-${run}`} animal={existing.data} onAgain={() => setRun(n => n + 1)} />;
}

function AnimalSteps({ animal, onAgain }: { animal?: Animal; onAgain: () => void }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const exit = useExit('/animals');

  const [type, setType] = useState<AnimalType | ''>(animal?.animal_type ?? '');
  // null = not asked yet, '' = not sure
  const [sex, setSex] = useState<string | null>(
    animal ? animal.sheep_gender ?? animal.chicken_gender ?? '' : null,
  );
  const [tag, setTag] = useState(animal?.tag_number ?? '');
  const [name, setName] = useState(animal?.name ?? '');
  const [birthDate, setBirthDate] = useState(animal?.birth_date?.slice(0, 10) ?? '');
  const [locationId, setLocationId] = useState<number | null>(animal?.current_location_id ?? null);
  const [damId, setDamId] = useState<number | null>(animal?.dam_id ?? null);
  const [sireId, setSireId] = useState<number | null>(animal?.sire_id ?? null);
  const [breeds, setBreeds] = useState<BreedRow[]>(() => rowsFor(animal));
  const [newBreed, setNewBreed] = useState('');
  const [dirty, setDirty] = useState(false);

  const animalsQuery = useQuery({ queryKey: ['animals'], queryFn: () => animalsApi.getAll().then(r => r.data) });
  const locations = useQuery({ queryKey: ['locations'], queryFn: () => locationsApi.getAll().then(r => r.data) });
  const knownBreeds = useQuery({ queryKey: ['breeds'], queryFn: () => breedsApi.getAll().then(r => r.data) });
  const animals = animalsQuery.data ?? [];

  const change = <T,>(setter: (value: T) => void) => (value: T) => {
    setDirty(true);
    setter(value);
  };

  const chooseType = (next: AnimalType) => {
    if (next === type) return;
    // Sex and parents belong to the old kind of animal
    if (type) {
      setSex(null);
      setDamId(null);
      setSireId(null);
    }
    change(setType)(next);
  };

  const hasSex = type === AnimalType.SHEEP || type === AnimalType.CHICKEN;
  const sexes = type === AnimalType.SHEEP
    ? [SheepGender.EWE, SheepGender.RAM]
    : [ChickenGender.HEN, ChickenGender.ROOSTER];

  const parents = animals.filter(a => a.animal_type === type && a.id !== animal?.id);
  const dams = parents.filter(a =>
    type === AnimalType.SHEEP ? a.sheep_gender === SheepGender.EWE
      : type === AnimalType.CHICKEN ? a.chicken_gender === ChickenGender.HEN : true);
  const sires = parents.filter(a =>
    type === AnimalType.SHEEP ? a.sheep_gender === SheepGender.RAM
      : type === AnimalType.CHICKEN ? a.chicken_gender === ChickenGender.ROOSTER : true);

  const parentName = (parentId: number | null) => {
    if (!parentId) return 'Not known';
    const found = animals.find(a => a.id === parentId)
      ?? [animal?.dam, animal?.sire].find(a => a?.id === parentId);
    return found ? animalName(found) : `Animal #${parentId}`;
  };
  const location = locations.data?.find(l => l.id === locationId) ?? animal?.current_location;

  const tagOwner = animals.find(
    a => a.id !== animal?.id && a.tag_number.toLowerCase() === tag.trim().toLowerCase(),
  );

  const editable = breeds.filter(b => !b.pct_locked && b.breed_name.trim() !== '');
  const allHavePct = editable.length > 0 && editable.every(b => b.percentage != null);
  const pctSum = editable.reduce((sum, b) => sum + (b.percentage ?? 0), 0);
  const pctError = allHavePct && Math.abs(pctSum - 100) > 0.5;
  const breedsToSave: Omit<BreedComponent, 'id'>[] = editable
    .filter(b => !b.inherited || b.percentage != null)
    .map(({ breed_name, percentage }) => ({ breed_name, percentage }));

  const addBreed = (breedName: string) => {
    const clean = breedName.trim();
    if (!clean || breeds.some(b => b.breed_name.toLowerCase() === clean.toLowerCase())) return;
    change(setBreeds)([...breeds, { breed_name: clean, percentage: undefined, inherited: false, pct_locked: false }]);
    setNewBreed('');
  };

  const createdId = useRef<number | undefined>(undefined);

  const save = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      // Editing sends null so that a cleared answer is really cleared on the server
      const blank = animal ? null : undefined;
      const payload = {
        tag_number: tag.trim(),
        name: name.trim() || blank,
        animal_type: type,
        sheep_gender: type === AnimalType.SHEEP && sex ? sex : blank,
        chicken_gender: type === AnimalType.CHICKEN && sex ? sex : blank,
        birth_date: birthDate || blank,
        current_location_id: locationId ?? blank,
        dam_id: damId ?? blank,
        sire_id: sireId ?? blank,
      } as AnimalCreateRequest;

      let queued = false;
      let id = animal?.id ?? createdId.current;
      if (animal) {
        queued = (await sendOrQueue(animalsApi.update(animal.id, payload))).queued;
      } else if (id === undefined) {
        const sent = await sendOrQueue(animalsApi.create(payload));
        queued = sent.queued;
        if (!sent.queued) id = createdId.current = sent.data.id;
      }

      let breedFailed = false;
      if (animal || breedsToSave.length > 0) {
        try {
          if (id === undefined) throw new Error('no animal id yet');
          queued = (await sendOrQueue(animalsApi.updateBreeds(id, breedsToSave))).queued || queued;
        } catch {
          breedFailed = true;
        }
      }
      return { id, queued, breedFailed };
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['animals'] });
      queryClient.invalidateQueries({ queryKey: ['animal'] });
      queryClient.invalidateQueries({ queryKey: ['breeds'] });
    },
  });

  if (animalsQuery.isPending) return <StatusScreen />;

  if (save.isSuccess) {
    const { id, queued, breedFailed } = save.data;
    return (
      <DoneScreen
        title={animal ? 'Changes saved' : `${name.trim() || `Tag ${tag.trim()}`} added`}
        queued={queued}
        warning={breedFailed ? 'The breed was not saved. Edit the animal later to add it.' : undefined}
        onClose={exit}
      >
        {!animal && <BigButton onClick={onAgain}>Add another</BigButton>}
        {!animal && id !== undefined && (
          <BigButton onClick={() => navigate(`/animals/${id}`, { replace: true })}>See this animal</BigButton>
        )}
        <BigButton variant="primary" onClick={exit}>Done</BigButton>
      </DoneScreen>
    );
  }

  const parentStep = (
    id: string, title: string, label: string, list: Animal[],
    value: number | null, setValue: (v: number | null) => void,
  ): Step => ({
    id,
    title,
    blank: value === null,
    summary: { label, value: parentName(value) },
    content: nav => (
      <AnimalPicker
        animals={list}
        selected={value ? [value] : []}
        none={{ label: 'Not known', onClick: () => { change(setValue)(null); nav.advance(); } }}
        onToggle={picked => { change(setValue)(picked); nav.advance(); }}
      />
    ),
  });

  const steps: Step[] = [
    {
      id: 'type',
      title: 'What kind of animal?',
      complete: type !== '',
      autoAdvance: true,
      summary: { label: 'Kind', value: type ? titleCase(type) : '' },
      content: nav => (
        <Choices>
          {[AnimalType.SHEEP, AnimalType.CHICKEN, AnimalType.HIVE].map(option => (
            <Choice key={option} title={titleCase(option)} selected={type === option}
              onClick={() => { chooseType(option); nav.advance(); }} />
          ))}
        </Choices>
      ),
    },
  ];

  if (hasSex) {
    steps.push({
      id: 'sex',
      title: type === AnimalType.SHEEP ? 'Ewe or ram?' : 'Hen or rooster?',
      complete: sex !== null,
      autoAdvance: true,
      summary: { label: 'Sex', value: sex ? titleCase(sex) : 'Not sure' },
      content: nav => (
        <Choices>
          {sexes.map(option => (
            <Choice key={option} title={titleCase(option)} selected={sex === option}
              onClick={() => { change(setSex)(option); nav.advance(); }} />
          ))}
          <Choice title="Not sure" selected={sex === ''} onClick={() => { change(setSex)(''); nav.advance(); }} />
        </Choices>
      ),
    });
  }

  steps.push(
    {
      id: 'tag',
      title: 'Tag number?',
      complete: tag.trim() !== '' && !tagOwner,
      summary: { label: 'Tag number', value: tag },
      content: nav => (
        <Field label="Tag number" value={tag} onChange={change(setTag)} onEnter={nav.advance}
          error={tagOwner ? `${animalName(tagOwner)} already has this tag.` : undefined} />
      ),
    },
    {
      id: 'name',
      title: 'Name?',
      blank: !name.trim(),
      summary: { label: 'Name', value: name || 'None' },
      content: nav => <Field label="Name (optional)" value={name} onChange={change(setName)} onEnter={nav.advance} />,
    },
    {
      id: 'birth',
      title: 'Born when?',
      blank: !birthDate,
      summary: { label: 'Born', value: birthDate ? friendlyDate(birthDate) : "Don't know" },
      content: nav => <DateChoice allowUnknown value={birthDate} onChange={change(setBirthDate)} onPicked={nav.advance} />,
    },
    {
      id: 'location',
      title: 'Where is it?',
      blank: locationId === null,
      summary: { label: 'Location', value: location ? locationName(location) : 'None' },
      content: nav => (
        <Choices>
          <Choice title="No location" selected={locationId === null}
            onClick={() => { change(setLocationId)(null); nav.advance(); }} />
          {locations.data?.map(l => (
            <Choice key={l.id} title={locationName(l)} selected={locationId === l.id}
              onClick={() => { change(setLocationId)(l.id); nav.advance(); }} />
          ))}
        </Choices>
      ),
    },
    parentStep('dam', 'Who is the mother?', 'Mother (dam)', dams, damId, setDamId),
    parentStep('sire', 'Who is the father?', 'Father (sire)', sires, sireId, setSireId),
    {
      id: 'breed',
      title: 'Breed?',
      hint: breeds.some(b => b.inherited)
        ? 'Worked out from the parents. Adding a breed replaces that.'
        : 'If left empty it is worked out from the parents.',
      blank: breeds.length === 0,
      complete: !pctError,
      summary: {
        label: 'Breed',
        value: breeds.map(b => b.breed_name + (b.percentage != null ? ` ${Math.round(b.percentage * 10) / 10}%` : '')).join(', ') || 'None',
      },
      content: () => (
        <>
          {breeds.map((breed, i) => (
            <div key={breed.breed_name} className="m-card">
              <strong>{breed.breed_name}</strong>
              {breed.pct_locked ? (
                <span>{breed.percentage?.toFixed(1)}%</span>
              ) : (
                <Field
                  label="Percent (optional)"
                  inputMode="decimal"
                  value={breed.percentage?.toString() ?? ''}
                  onChange={value => change(setBreeds)(breeds.map((b, j) => j === i
                    ? { ...b, percentage: Number.isNaN(parseFloat(value)) ? undefined : parseFloat(value) }
                    : b))}
                />
              )}
              {!breed.inherited && (
                <BigButton onClick={() => change(setBreeds)(breeds.filter((_, j) => j !== i))}>
                  Remove {breed.breed_name}
                </BigButton>
              )}
            </div>
          ))}
          {pctError && <p className="m-field__error">Percentages must add up to 100 (now {pctSum.toFixed(1)}).</p>}
          <Choices columns={2}>
            {knownBreeds.data
              ?.filter(k => !breeds.some(b => b.breed_name.toLowerCase() === k.name.toLowerCase()))
              .map(k => <Choice key={k.id} title={k.name} onClick={() => addBreed(k.name)} />)}
          </Choices>
          <Field label="Another breed" value={newBreed} onChange={setNewBreed} onEnter={() => addBreed(newBreed)} />
          {newBreed.trim() && <BigButton onClick={() => addBreed(newBreed)}>Add {newBreed.trim()}</BigButton>}
        </>
      ),
    },
  );

  return (
    <Wizard
      name={animal ? `Edit ${animalName(animal)}` : 'Add animal'}
      steps={steps}
      startAtReview={!!animal}
      saveLabel={animal ? 'Save changes' : 'Add animal'}
      onSave={() => save.mutate()}
      saving={save.isPending}
      error={save.isError ? errorText(save.error) : null}
      dirty={dirty}
      onExit={exit}
    />
  );
}
