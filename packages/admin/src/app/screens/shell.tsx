import { Link, Outlet } from '@tanstack/react-router';

import { useProject } from '../data/queries.ts';
import { useSpeech } from '../texts/texts-context.tsx';
import { isLanguage } from '../texts/texts.ts';
import { Picker } from '../ui/picker.tsx';

import styles from './shell.module.css';

/**
 * What every page of the admin stands in: the name, the collections of
 * the project, the language of the interface, and the place of the page.
 */
export function Shell() {
  const { texts, language, setLanguage, label } = useSpeech();
  const project = useProject();
  return (
    <div className={styles['shell']}>
      <a className={styles['skip']} href="#content">
        {texts.skipToContent}
      </a>
      <header className={styles['header']}>
        <p className={styles['name']}>{texts.appName}</p>
        <nav className={styles['navigation']} aria-label={texts.collections}>
          <ul>
            {(project.data?.collections ?? []).map((collection) => (
              <li key={collection.name}>
                <Link to="/collections/$collection" params={{ collection: collection.name }}>
                  {label(collection.labels.plural, collection.name)}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <Picker
          label={texts.language}
          value={language}
          options={[
            { value: 'en', label: texts.languageNames.en },
            { value: 'hr', label: texts.languageNames.hr },
          ]}
          onChange={(value) => {
            if (isLanguage(value)) setLanguage(value);
          }}
        />
      </header>
      <main className={styles['main']} id="content" tabIndex={-1}>
        <Outlet />
      </main>
    </div>
  );
}
