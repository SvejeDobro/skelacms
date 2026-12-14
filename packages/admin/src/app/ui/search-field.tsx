import {
  Button as AriaButton,
  Input,
  Label,
  SearchField as AriaSearchField,
} from 'react-aria-components';

import styles from './search-field.module.css';

export interface SearchFieldProps {
  /** What is searched, said to everyone: a visible label, never a placeholder alone. */
  readonly label: string;
  readonly value: string;
  /** Called with the whole text at every change, and with `''` when the field is cleared. */
  readonly onChange: (value: string) => void;
}

/**
 * A field to search with, and a button that empties it. Escape empties it
 * too. The name of the button comes from the component library, in the
 * language of the interface (`UiProvider`).
 */
export function SearchField({ label, value, onChange }: SearchFieldProps) {
  return (
    <AriaSearchField className={styles['field'] ?? ''} value={value} onChange={onChange}>
      <Label className={styles['label'] ?? ''}>{label}</Label>
      <div className={styles['group']}>
        <Input className={styles['input'] ?? ''} />
        <AriaButton className={styles['clear'] ?? ''}>
          <span aria-hidden="true">×</span>
        </AriaButton>
      </div>
    </AriaSearchField>
  );
}
