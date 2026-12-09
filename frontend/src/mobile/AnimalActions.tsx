import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera24Regular, Image24Regular } from '@fluentui/react-icons';
import { animalsApi, locationsApi } from '../services/api';
import { uploadPhotographApiPhotographsUploadAnimalIdPost as uploadPhoto } from '../generated/api';
import type { AnimalCreateRequest } from '../types';
import StatusScreen from './StatusScreen';
import Wizard from './Wizard';
import { animalName, errorText, locationName, sendOrQueue, useExit } from './helpers';
import { BigButton, Choice, Choices, DoneScreen, FileButton } from './ui';

const useAnimal = (id: number) =>
  useQuery({ queryKey: ['animal', id], queryFn: () => animalsApi.getById(id).then(res => res.data) });

/** One screen: tap the new location, press Move. */
export function MoveAnimal() {
  const animalId = Number(useParams<{ id: string }>().id);
  const queryClient = useQueryClient();
  const exit = useExit(`/animals/${animalId}`);
  const animal = useAnimal(animalId);
  const locations = useQuery({ queryKey: ['locations'], queryFn: () => locationsApi.getAll().then(r => r.data) });
  // undefined = nothing picked yet, null = no location
  const [target, setTarget] = useState<number | null | undefined>(undefined);

  const save = useMutation({
    networkMode: 'always',
    mutationFn: () => sendOrQueue(
      animalsApi.update(animalId, { current_location_id: target } as Partial<AnimalCreateRequest>),
    ),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['animals'] });
      queryClient.invalidateQueries({ queryKey: ['animal', animalId] });
    },
  });

  if (!animal.data || !locations.data) return <StatusScreen error={animal.isError || locations.isError} />;
  const name = animalName(animal.data);

  if (save.isSuccess) {
    return (
      <DoneScreen title={`${name} moved`} queued={save.data.queued} onClose={exit}>
        <BigButton variant="primary" onClick={exit}>Done</BigButton>
      </DoneScreen>
    );
  }

  const current = animal.data.current_location_id ?? null;
  const options = [{ id: null, label: 'No location' }, ...locations.data.map(l => ({ id: l.id, label: locationName(l) }))];

  return (
    <Wizard
      name="Move"
      skipReview
      steps={[{
        id: 'location',
        title: `Move ${name} to?`,
        complete: target !== undefined && target !== current,
        content: () => (
          <Choices>
            {options.map(option => (
              <Choice
                key={option.id ?? 'none'}
                title={option.label}
                subtitle={option.id === current ? 'Here now' : undefined}
                selected={target === option.id}
                onClick={() => setTarget(option.id)}
              />
            ))}
          </Choices>
        ),
      }]}
      saveLabel="Move"
      onSave={() => save.mutate()}
      saving={save.isPending}
      error={save.isError ? errorText(save.error) : null}
      dirty={false}
      onExit={exit}
    />
  );
}

const MAX_UPLOAD = 9 * 1024 * 1024; // the server rejects photos over 10MB
const MAX_EDGE = 2560;

/** Modern phone cameras can exceed the server limit, so scale big photos down first. */
async function fitForUpload(file: File): Promise<File> {
  if (file.size <= MAX_UPLOAD) return file;
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('resize failed'))), 'image/jpeg', 0.85));
  return new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
}

export function AddPhoto() {
  const animalId = Number(useParams<{ id: string }>().id);
  const queryClient = useQueryClient();
  const exit = useExit(`/animals/${animalId}`);
  const animal = useAnimal(animalId);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [makeMain, setMakeMain] = useState<boolean | null>(null);

  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // The first photo becomes the main one unless told otherwise
  const isMain = makeMain ?? !animal.data?.photographs?.length;

  const save = useMutation({
    networkMode: 'always',
    mutationFn: async () => uploadPhoto(animalId, { file: await fitForUpload(file!), is_primary: isMain }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['api', 'photographs', 'animal', animalId] });
      queryClient.invalidateQueries({ queryKey: ['animals'] });
      queryClient.invalidateQueries({ queryKey: ['animal', animalId] });
    },
  });

  if (!animal.data) return <StatusScreen error={animal.isError} />;

  if (save.isSuccess) {
    return (
      <DoneScreen title="Photo saved" onClose={exit}>
        <BigButton variant="primary" onClick={exit}>Done</BigButton>
      </DoneScreen>
    );
  }

  return (
    <Wizard
      name="Add photo"
      skipReview
      steps={[{
        id: 'photo',
        title: `Photo of ${animalName(animal.data)}`,
        complete: file !== null,
        content: () => (
          <>
            {file && <img className="m-photo" src={preview} alt="New photo" />}
            <FileButton label={file ? 'Take it again' : 'Take a photo'} accept="image/*" capture
              icon={<Camera24Regular />} onFile={setFile} />
            <FileButton label="Choose from phone" accept="image/jpeg,image/png,image/webp,image/gif"
              icon={<Image24Regular />} onFile={setFile} />
            {file && (
              <Choice title="Use as the main photo" selected={isMain} onClick={() => setMakeMain(!isMain)} />
            )}
          </>
        ),
      }]}
      saveLabel="Save photo"
      onSave={() => save.mutate()}
      saving={save.isPending}
      error={save.isError ? errorText(save.error) : null}
      dirty={file !== null}
      onExit={exit}
    />
  );
}
