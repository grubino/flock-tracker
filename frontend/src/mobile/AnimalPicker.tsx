import { useState } from 'react';
import { getServerUrl } from '../services/api';
import type { Animal } from '../types';
import { animalName, animalSubtitle, byAnimalName, matchesAnimal } from './helpers';
import { BigButton, Choice, Choices, Field } from './ui';

export function AnimalThumb({ animal }: { animal: Animal }) {
  const photo = animal.photographs?.find(p => p.is_primary) ?? animal.photographs?.[0];
  if (!photo) return null;
  return <img className="m-thumb" alt="" src={`${getServerUrl()}/api/photographs/${photo.id}/file`} />;
}

/** Searchable list of animals with big rows. */
export default function AnimalPicker({ animals, selected, onToggle, onSelectMany, none }: {
  animals: Animal[];
  selected: number[];
  onToggle: (id: number) => void;
  /** Offers "Select all shown" */
  onSelectMany?: (ids: number[]) => void;
  /** An extra first row, e.g. "Not known" */
  none?: { label: string; onClick: () => void };
}) {
  const [search, setSearch] = useState('');
  const shown = animals.filter(a => matchesAnimal(a, search)).sort(byAnimalName);
  const unselected = shown.filter(a => !selected.includes(a.id)).map(a => a.id);

  return (
    <>
      <Field label="Search name, tag or paddock" type="search" value={search} onChange={setSearch} />
      {onSelectMany && ((shown.length > 1 && unselected.length > 0) || selected.length > 0) && (
        <div className="m-grid m-grid--tight">
          {shown.length > 1 && unselected.length > 0 && (
            <BigButton onClick={() => onSelectMany([...selected, ...unselected])}>Select all {shown.length}</BigButton>
          )}
          {selected.length > 0 && (
            <BigButton onClick={() => onSelectMany([])}>Clear {selected.length}</BigButton>
          )}
        </div>
      )}
      <Choices>
        {none && <Choice title={none.label} selected={selected.length === 0} onClick={none.onClick} />}
        {shown.map(a => (
          <Choice
            key={a.id}
            image={<AnimalThumb animal={a} />}
            title={animalName(a)}
            subtitle={animalSubtitle(a)}
            selected={selected.includes(a.id)}
            onClick={() => onToggle(a.id)}
          />
        ))}
      </Choices>
      {shown.length === 0 && <p className="m-hint">No animals match.</p>}
    </>
  );
}
