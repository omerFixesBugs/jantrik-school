import { updateWebsitePersonSchema, createWebsitePersonSchema } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { newPersonBody, personPatchBody, type PersonForm } from './people';

const PIC = '0194d1a8-0000-7000-8000-000000000002';
const person = { updatedAt: '2026-12-27T04:00:00.000Z' };
const form = (photo: string | undefined): PersonForm => ({
  group: 'TEACHER',
  name: { bn: ' রহিমা খাতুন ', en: '' },
  designation: { bn: 'প্রধান শিক্ষক', en: '' },
  photo,
});

describe('the person dialog’s bodies', () => {
  it('leaves the photo out of an edit that did not change it (the gallery may not have loaded)', () => {
    const body = personPatchBody(person, form(undefined));
    expect(body).not.toHaveProperty('photoItemId');
    expect(body).toMatchObject({
      name: { bn: 'রহিমা খাতুন', en: '' },
      updatedAt: person.updatedAt,
    });
    const parsed = updateWebsitePersonSchema.parse(body);
    expect(parsed.photoItemId).toBeUndefined();
  });

  it('sends a chosen photo, or null when "no photo" was chosen', () => {
    expect(personPatchBody(person, form(PIC)).photoItemId).toBe(PIC);
    expect(personPatchBody(person, form('')).photoItemId).toBeNull();
    expect(updateWebsitePersonSchema.parse(personPatchBody(person, form(''))).photoItemId).toBe(
      null,
    );
  });

  it('a new person has a photo only when one was chosen', () => {
    expect(newPersonBody(form(undefined)).photoItemId).toBeNull();
    expect(newPersonBody(form(PIC)).photoItemId).toBe(PIC);
    expect(createWebsitePersonSchema.safeParse(newPersonBody(form(PIC))).success).toBe(true);
  });
});
