import { formatList } from '../texts/texts.ts';
import { CheckboxGroup } from '../ui/checkbox-group.tsx';
import { Picker } from '../ui/picker.tsx';

import { elementsOf, listAsText, unknownOf } from './enum-list-text.ts';
import { type ControlProps, type FormPart, sentencesOf } from './form-part.ts';
import { textAsTyped } from './text-as-typed.ts';

/** The rules of the server that read differently for a list of options. */
const LIST_RULES: Readonly<Record<string, string>> = {
  duplicate: 'listDuplicate',
  maxItems: 'listMaxItems',
};

type Field = ControlProps<'enum'>['field'];
const valuesOf = (field: Field): string[] => field.options.map((option) => option.value);

// One checkbox for each option, in the order of the definition (plan
// repository, ADR 0184). The form keeps the list as one text, written one
// way whatever the order of the checking (`listAsText`), so that a list
// that was not touched is not sent, also when the server holds it in
// another order.
//
// An element that is no option of the description is one more checkbox,
// checked, with the value as its label: the description is out of date,
// and the server knows the option. It is kept, after the options the page
// knows and in the order it was loaded, unless the editor unchecks it. It
// stays on the page then, so that it can be checked again.
function EnumListControl({ field, shared, privateNote, label }: ControlProps<'enum'>) {
  const options = valuesOf(field);
  const checked = elementsOf(shared.value);
  const unknown = unknownOf([...elementsOf(shared.saved), ...checked], options);
  // A problem at a position names the option at that position of what was
  // sent, which is the list the form holds until the editor changes it.
  const labelOf = (value: string): string => {
    const option = field.options.find((one) => one.value === value);
    return option === undefined ? value : label(option.label, option.value);
  };
  const problems = shared.placed.map(({ at, sentence }) => {
    const [position] = at;
    const element = typeof position === 'number' ? checked[position] : undefined;
    return element === undefined ? sentence : `${labelOf(element)}: ${sentence}`;
  });
  return (
    <CheckboxGroup
      label={shared.label}
      values={checked}
      options={[...options, ...unknown].map((value) => ({ value, label: labelOf(value) }))}
      onChange={(values) => {
        shared.onChange(listAsText(values, options, unknown));
      }}
      {...(shared.requiredMark === undefined ? {} : { requiredMark: shared.requiredMark })}
      {...(field.private ? { description: privateNote } : {})}
      problems={[...new Set(problems)]}
    />
  );
}

export const enumForm: FormPart<'enum'> = {
  control: (props) => {
    const { field, shared, privateNote, texts, label } = props;
    return field.multiple === true ? (
      <EnumListControl {...props} />
    ) : (
      <Picker
        {...shared}
        problems={sentencesOf(shared.placed)}
        {...(field.private ? { description: privateNote } : {})}
        options={[
          { value: '', label: texts.notChosen },
          ...field.options.map((option) => ({
            value: option.value,
            label: label(option.label, option.value),
          })),
        ]}
      />
    );
  },
  // The label of the option, and of a list the labels of its options,
  // joined as the language of the interface joins a list. A value that is
  // no option any more is shown as it is.
  shown: (field, value, label, _texts, _moment, language) => {
    const labelOf = (one: string): string => {
      const option = field.options.find((known) => known.value === one);
      return option === undefined ? one : label(option.label, option.value);
    };
    return field.multiple === true
      ? formatList(language, elementsOf(value).map(labelOf))
      : labelOf(value);
  },
  asTyped: (value, field) =>
    field.multiple === true && Array.isArray(value)
      ? listAsText(
          value.filter((element): element is string => typeof element === 'string'),
          valuesOf(field),
        )
      : textAsTyped(value),
  // A text that is no list is sent as it is, and the server says what is wrong with it.
  asSent: (typed, field) => {
    if (field.multiple !== true) return typed;
    const elements = elementsOf(typed);
    return elements.length === 0 ? typed : elements;
  },
  notSendable: () => undefined,
  ruleOf: (rule) => (Object.hasOwn(LIST_RULES, rule) ? (LIST_RULES[rule] ?? rule) : rule),
  isLanguage: false,
  madeFrom: () => undefined,
};
