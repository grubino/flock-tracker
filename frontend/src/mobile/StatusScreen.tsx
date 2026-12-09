import { useBackHandler } from './back';
import { useExit } from './helpers';
import { BigButton, Loading, Message } from './ui';

/** Full-screen "loading" / "could not load" state for a flow that needs data first. */
export default function StatusScreen({ error }: { error?: boolean }) {
  const exit = useExit();
  useBackHandler(exit);
  return (
    <div className="m-fullscreen">
      <div className="m-body">
        {error
          ? <Message kind="error">Could not load. Check your signal and try again.</Message>
          : <Loading />}
      </div>
      <div className="m-actions">
        <BigButton onClick={exit}>Back</BigButton>
      </div>
    </div>
  );
}
