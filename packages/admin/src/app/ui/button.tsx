import type { ReactNode } from 'react';
import { Button as AriaButton } from 'react-aria-components';

import styles from './button.module.css';

export interface ButtonProps {
  /** What the button says. A button has a text; an icon alone is not one. */
  readonly children: ReactNode;
  /** Called when the button is pressed: by pointer, by touch, by Enter or by Space. */
  readonly onPress?: () => void;
  /** The one action a screen is for is `primary`. */
  readonly variant?: 'primary' | 'secondary';
  readonly isDisabled?: boolean;
  /** `submit` inside a form that it sends. */
  readonly type?: 'button' | 'submit';
  /**
   * The id of an element that says what pressing the button means, where
   * its text alone does not: a screen reader reads it after the name.
   */
  readonly describedBy?: string;
}

/**
 * A button (plan repository, ADR 0131). The golden example of a component
 * of this layer: the behaviour is React Aria's, the properties and the
 * styles are ours, and nothing of the library is in its properties.
 */
export function Button({
  children,
  onPress,
  variant = 'secondary',
  isDisabled = false,
  type = 'button',
  describedBy,
}: ButtonProps) {
  return (
    <AriaButton
      className={styles['button'] ?? ''}
      data-variant={variant}
      isDisabled={isDisabled}
      type={type}
      {...(describedBy === undefined ? {} : { 'aria-describedby': describedBy })}
      {...(onPress === undefined ? {} : { onPress })}
    >
      {children}
    </AriaButton>
  );
}
