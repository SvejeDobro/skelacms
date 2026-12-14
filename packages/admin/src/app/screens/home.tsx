import { useProject } from '../data/queries.ts';
import { useSpeech } from '../texts/texts-context.tsx';
import { Button } from '../ui/button.tsx';

/** The first page: says what to do next, or that the project could not be read. */
export function Home() {
  const { texts } = useSpeech();
  const project = useProject();
  if (project.isPending) return <p role="status">{texts.loading}</p>;
  if (project.isError) {
    return (
      <div role="alert">
        <p>{texts.loadFailed}</p>
        <Button onPress={() => void project.refetch()}>{texts.tryAgain}</Button>
      </div>
    );
  }
  return (
    <>
      <h1>{texts.collections}</h1>
      <p>{project.data.collections.length === 0 ? texts.noCollections : texts.chooseCollection}</p>
    </>
  );
}

/** A path that is no page of the admin. */
export function UnknownPage() {
  const { texts } = useSpeech();
  return <h1>{texts.unknownPage}</h1>;
}
