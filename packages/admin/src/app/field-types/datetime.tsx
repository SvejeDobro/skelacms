import { OFFSET, SAVED, shownZone, TYPED, ZONE } from '../texts/texts.ts';
import { DateTimeField } from '../ui/date-time-field.tsx';

import { sentencesOf, type FormPart } from './form-part.ts';
import { textAsTyped } from './text-as-typed.ts';

// A moment (plan repository, ADR 0152, 0163). The form keeps the text of
// the API, an instant in UTC; the control shows and takes it as a local
// time of the project's zone and names the zone, never that of the browser.
export const datetimeForm: FormPart<'datetime'> = {
  control: ({ field, shared, privateNote, texts, timeZone }) => {
    // A browser that does not know the zone shows and takes UTC, and says so.
    const zone = shownZone(timeZone);
    const hints = [
      ...(field.private ? [privateNote] : []),
      ...(zone === timeZone ? [] : [texts.timeZoneUnknown.replace(ZONE, () => timeZone)]),
    ];
    return (
      <DateTimeField
        {...shared}
        problems={sentencesOf(shared.placed)}
        timeZone={zone}
        zoneHint={(offset) =>
          offset === undefined
            ? texts.timeZoneHint.replace(ZONE, () => zone)
            : texts.timeZoneWithOffset.replace(ZONE, () => zone).replace(OFFSET, () => offset)
        }
        missingHint={(typed, saved) =>
          texts.timeMissing.replace(TYPED, () => typed).replace(SAVED, () => saved)
        }
        {...(hints.length === 0 ? {} : { description: hints.join(' ') })}
      />
    );
  },
  shown: (_field, value, _label, _texts, moment) => moment(value),
  asTyped: textAsTyped,
  // The instant as the form holds it. What is typed in part is sent as it
  // stands, and the server says that it is no time.
  asSent: (typed) => typed,
  notSendable: () => undefined,
  ruleOf: (rule) => (rule === 'format' ? 'formatDatetime' : rule),
  isLanguage: false,
  madeFrom: () => undefined,
};
