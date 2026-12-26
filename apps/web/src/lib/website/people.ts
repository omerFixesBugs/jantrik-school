import type {
  BiText,
  CreateWebsitePersonBody,
  UpdateWebsitePersonBody,
  WebsitePersonGroup,
  WebsitePersonView,
} from '@jantrik/shared';

/** What the person dialog holds. `photo` is undefined until the photo is changed there. */
export interface PersonForm {
  group: WebsitePersonGroup;
  name: BiText;
  designation: BiText;
  /** A gallery picture's id, '' for "no photo", or undefined: not changed in the dialog. */
  photo: string | undefined;
}

const trimmed = (v: BiText): BiText => ({ bn: v.bn.trim(), en: v.en.trim() });

/** POST /website/people: a photo only when one was chosen. */
export function newPersonBody(form: PersonForm): CreateWebsitePersonBody {
  return {
    group: form.group,
    name: trimmed(form.name),
    designation: trimmed(form.designation),
    photoItemId: form.photo || null,
  };
}

/**
 * PATCH /website/people/:id. The photo is sent only when it was changed in the dialog: an edit
 * of the name made before the gallery loaded (or when it failed to load) never clears the photo.
 */
export function personPatchBody(
  person: Pick<WebsitePersonView, 'updatedAt'>,
  form: PersonForm,
): UpdateWebsitePersonBody {
  return {
    group: form.group,
    name: trimmed(form.name),
    designation: trimmed(form.designation),
    ...(form.photo === undefined ? {} : { photoItemId: form.photo || null }),
    updatedAt: person.updatedAt,
  };
}
