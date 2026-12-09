import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Add24Regular, ArrowMove24Regular, Camera24Regular, Edit24Regular, NoteAdd24Regular,
} from '@fluentui/react-icons';
import { animalsApi, careSchedulesApi, eventsApi, getServerUrl } from '../services/api';
import {
  useDeletePhotographApiPhotographsPhotographIdDelete as useDeletePhoto,
  useSetPrimaryPhotographApiPhotographsPhotographIdSetPrimaryPost as useSetPrimaryPhoto,
} from '../generated/api';
import { FamilyTree } from '../components/animals/FamilyTree';
import { useRoleAccess } from '../hooks/useRoleAccess';
import { AnimalType, EventType } from '../types';
import type { Photograph } from '../types';
import { AnimalThumb } from './AnimalPicker';
import { useBackHandler } from './back';
import {
  animalKind, animalName, animalSubtitle, byAnimalName, friendlyDate, locationName, matchesAnimal, titleCase,
} from './helpers';
import { BigButton, ConfirmSheet, Field, LinkButton, Loading, Message } from './ui';

const FILTERS = [
  { value: '', label: 'All' },
  { value: AnimalType.SHEEP, label: 'Sheep' },
  { value: AnimalType.CHICKEN, label: 'Chickens' },
  { value: AnimalType.HIVE, label: 'Hives' },
];

/** Find an animal. Search and filters sit at the bottom, under the thumb. */
export function AnimalsScreen() {
  const { canWrite } = useRoleAccess();
  const [search, setSearch] = useState('');
  const [type, setType] = useState('');
  const [showDead, setShowDead] = useState(false);

  const animals = useQuery({ queryKey: ['animals'], queryFn: () => animalsApi.getAll().then(r => r.data) });
  const events = useQuery({ queryKey: ['events'], queryFn: () => eventsApi.getAll().then(r => r.data) });
  const dead = new Set(events.data?.filter(e => e.event_type === EventType.DEATH).map(e => e.animal_id));

  const shown = (animals.data ?? [])
    .filter(a => (!type || a.animal_type === type) && (showDead || !dead.has(a.id)) && matchesAnimal(a, search))
    .sort(byAnimalName);

  return (
    <div className="m-screen">
      {animals.isPending && <Loading label="Loading animals…" />}
      {animals.isError && <Message kind="error">Could not load animals. Check your signal.</Message>}
      {animals.data && shown.length === 0 && <Message>No animals match.</Message>}

      <div className="m-choices">
        {shown.map(a => (
          <Link key={a.id} to={`/animals/${a.id}`} className="m-choice">
            <AnimalThumb animal={a} />
            <span className="m-choice__text">
              <span className="m-choice__title">{animalName(a)}</span>
              <span className="m-choice__sub">{animalSubtitle(a)}</span>
            </span>
          </Link>
        ))}
      </div>

      {dead.size > 0 && (
        <BigButton onClick={() => setShowDead(!showDead)}>{showDead ? 'Hide' : 'Show'} deceased</BigButton>
      )}
      {canWrite && <LinkButton to="/animals/new" icon={<Add24Regular />}>Add animal</LinkButton>}

      <div className="m-sticky">
        <div className="m-chips" role="group" aria-label="Kind of animal">
          {FILTERS.map(f => (
            <button key={f.label} type="button" aria-pressed={type === f.value} onClick={() => setType(f.value)}>
              {f.label}
            </button>
          ))}
        </div>
        <Field label={`Search ${shown.length} animals`} type="search" placeholder="Name, tag or paddock"
          value={search} onChange={setSearch} />
      </div>
    </div>
  );
}

function PhotoViewer({ photo, canEdit, animalId, onClose }: {
  photo: Photograph;
  canEdit: boolean;
  animalId: number;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  useBackHandler(onClose);

  const done = () => {
    queryClient.invalidateQueries({ queryKey: ['animals'] });
    queryClient.invalidateQueries({ queryKey: ['animal', animalId] });
    onClose();
  };
  const setMain = useSetPrimaryPhoto({ mutation: { onSuccess: done } });
  const remove = useDeletePhoto({ mutation: { onSuccess: done } });

  return (
    <div className="m-fullscreen">
      <div className="m-body">
        <img className="m-photo" style={{ maxHeight: 'none' }} alt={photo.caption ?? 'Animal photo'}
          src={`${getServerUrl()}/api/photographs/${photo.id}/file`} />
        {photo.caption && <p className="m-hint">{photo.caption}</p>}
        {(setMain.isError || remove.isError) && <Message kind="error">That did not work. Check your signal.</Message>}
      </div>
      <div className="m-actions m-actions--stacked">
        {canEdit && !photo.is_primary && (
          <BigButton disabled={setMain.isPending} onClick={() => setMain.mutate({ photographId: photo.id })}>
            Make main photo
          </BigButton>
        )}
        {canEdit && <BigButton variant="danger" onClick={() => setConfirming(true)}>Delete photo</BigButton>}
        <BigButton variant="primary" onClick={onClose}>Close</BigButton>
      </div>
      {confirming && (
        <ConfirmSheet
          title="Delete this photo?"
          confirmLabel="Delete"
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ photographId: photo.id })}
          onCancel={() => setConfirming(false)}
        />
      )}
    </div>
  );
}

export function AnimalScreen() {
  const animalId = Number(useParams<{ id: string }>().id);
  const { canWrite, canDelete } = useRoleAccess();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [openPhoto, setOpenPhoto] = useState<number | null>(null);
  const [showTree, setShowTree] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const animalQuery = useQuery({
    queryKey: ['animal', animalId],
    queryFn: () => animalsApi.getById(animalId).then(res => res.data),
  });
  const events = useQuery({
    queryKey: ['events', animalId],
    queryFn: () => eventsApi.getByAnimal(animalId).then(res => res.data),
  });
  const schedules = useQuery({
    queryKey: ['careSchedules', animalId],
    queryFn: () => careSchedulesApi.getAll({ animal_id: animalId }).then(res => res.data),
  });
  const remove = useMutation({
    mutationFn: () => animalsApi.delete(animalId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['animals'] });
      navigate('/animals', { replace: true });
    },
  });

  const animal = animalQuery.data;
  if (!animal) {
    return (
      <div className="m-screen">
        {animalQuery.isPending
          ? <Loading />
          : <Message kind="error">Could not load this animal. Check your signal.</Message>}
      </div>
    );
  }

  const photos = animal.photographs ?? [];
  const mainPhoto = photos.find(p => p.is_primary) ?? photos[0];
  const viewing = photos.find(p => p.id === openPhoto);
  const history = [...(events.data ?? [])].sort((a, b) => b.event_date.localeCompare(a.event_date));
  const breed = animal.effective_breed_components ?? [];

  return (
    <div className="m-screen">
      <h1>{animalName(animal)}</h1>

      {mainPhoto && (
        <div className="m-photostrip">
          {[mainPhoto, ...photos.filter(p => p !== mainPhoto)].map(p => (
            <button key={p.id} type="button" onClick={() => setOpenPhoto(p.id)}>
              <img alt={p.caption ?? 'Open photo'} src={`${getServerUrl()}/api/photographs/${p.id}/file`} />
            </button>
          ))}
        </div>
      )}

      <dl className="m-card m-facts">
        <dt>Tag</dt><dd>{animal.tag_number}</dd>
        <dt>Kind</dt><dd>{animalKind(animal)}</dd>
        <dt>Where</dt><dd>{animal.current_location ? locationName(animal.current_location) : 'No location'}</dd>
        {animal.birth_date && <><dt>Born</dt><dd>{friendlyDate(animal.birth_date)}</dd></>}
        {breed.length > 0 && (
          <>
            <dt>Breed</dt>
            <dd>{breed.map(b => b.breed_name + (b.percentage != null ? ` ${Math.round(b.percentage * 10) / 10}%` : '')).join(', ')}</dd>
          </>
        )}
      </dl>

      {canWrite && (
        <div className="m-grid">
          <LinkButton to={`/animals/${animal.id}/move`} icon={<ArrowMove24Regular />}>Move</LinkButton>
          <LinkButton to={`/animals/${animal.id}/photo`} icon={<Camera24Regular />}>Add photo</LinkButton>
          <LinkButton to={`/animals/${animal.id}/edit`} icon={<Edit24Regular />}>Edit details</LinkButton>
          <LinkButton to={`/care-schedules/new?animal_id=${animal.id}`} icon={<Add24Regular />}>Schedule care</LinkButton>
        </div>
      )}

      <h2>History</h2>
      {events.isPending && <Loading />}
      {history.length === 0 && events.data && <p className="m-hint">Nothing recorded yet.</p>}
      <div className="m-choices">
        {history.map(event => {
          const text = (
            <span className="m-choice__text">
              <span className="m-choice__title">{titleCase(event.event_type)}</span>
              <span className="m-choice__sub">{friendlyDate(event.event_date)}</span>
              {event.description && <span className="m-choice__sub">{event.description}</span>}
              {event.notes && <span className="m-choice__sub">{event.notes}</span>}
            </span>
          );
          return canWrite
            ? <Link key={event.id} className="m-choice" to={`/events/${event.id}/edit`}>{text}</Link>
            : <div key={event.id} className="m-choice">{text}</div>;
        })}
      </div>

      {!!schedules.data?.length && (
        <>
          <h2>Care schedule</h2>
          <div className="m-choices">
            {schedules.data.map(s => (
              <Link key={s.id} className="m-choice" to={canWrite ? `/care-schedules/${s.id}` : '#'}>
                <span className="m-choice__text">
                  <span className="m-choice__title">{s.title}</span>
                  <span className="m-choice__sub">
                    {s.status === 'ACTIVE' ? `Next: ${friendlyDate(s.next_due_date)}` : titleCase(s.status)}
                  </span>
                </span>
              </Link>
            ))}
          </div>
        </>
      )}

      <h2>Family</h2>
      {[['Mother', animal.dam], ['Father', animal.sire]].map(([label, parent]) => {
        const p = parent as typeof animal.dam;
        return p ? (
          <LinkButton key={label as string} to={`/animals/${p.id}`}>{label as string}: {animalName(p)}</LinkButton>
        ) : (
          <p key={label as string} className="m-hint">{label as string}: not known</p>
        );
      })}
      <BigButton onClick={() => setShowTree(!showTree)}>{showTree ? 'Hide' : 'Show'} family tree</BigButton>
      {showTree && <FamilyTree animal={animal} />}

      {canDelete && (
        <BigButton variant="danger" onClick={() => setConfirmDelete(true)}>Delete animal</BigButton>
      )}
      {remove.isError && <Message kind="error">Could not delete. Check your signal.</Message>}

      {canWrite && (
        <div className="m-sticky">
          <LinkButton variant="primary" to={`/events/new?animal_id=${animal.id}`} icon={<NoteAdd24Regular />}>
            Record event
          </LinkButton>
        </div>
      )}

      {viewing && (
        <PhotoViewer photo={viewing} canEdit={canWrite} animalId={animal.id} onClose={() => setOpenPhoto(null)} />
      )}
      {confirmDelete && (
        <ConfirmSheet
          title={`Delete ${animalName(animal)}?`}
          message="This cannot be undone."
          confirmLabel="Delete"
          busy={remove.isPending}
          onConfirm={() => { setConfirmDelete(false); remove.mutate(); }}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
    </div>
  );
}
