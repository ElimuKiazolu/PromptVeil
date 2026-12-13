import { describe, expect, it } from 'vitest';
import {
  decodeFormBody,
  fieldPathKey,
  formFields,
  isSamePath,
  isUnderPath,
  percentDecoded,
} from '@/src/core/net/form-body.ts';

describe('form fields', () => {
  it('reads pairs, with empty pairs anywhere (Google ends forms with "&")', () => {
    expect(formFields('a=1&b=2')).toEqual([
      ['a', '1'],
      ['b', '2'],
    ]);
    expect(formFields('a=1&b=2&')).toEqual([
      ['a', '1'],
      ['b', '2'],
    ]);
    expect(formFields('&a=1&&b=%40&')).toEqual([
      ['a', '1'],
      ['b', '@'],
    ]);
  });

  it('is not a form without a pair, with spaces, or as JSON', () => {
    expect(formFields('&')).toBeNull();
    expect(formFields('')).toBeNull();
    expect(formFields('a=1 2')).toBeNull();
    expect(formFields('{"a":"b=c"}')).toBeNull();
    expect(formFields('plain text')).toBeNull();
  });

  it('follows JSON in a field of a form ending with "&"', () => {
    const freq = JSON.stringify([[['MUAZcd', '["x","Notes"]', null]]]);
    const form = decodeFormBody(`f.req=${encodeURIComponent(freq)}&at=t&`, {
      protobuf: false,
    });
    expect(form?.fields.map((field) => field.text)).toContain('Notes');
  });

  it('gives JSON strings their path, following JSON held in strings', () => {
    const data = JSON.stringify([
      ['Hello there', { lang: 'en', 'x-y': 'v' }],
      '[["inner text"]]',
    ]);
    const form = decodeFormBody(
      `count=1&ofs=0&req0___data__=${encodeURIComponent(data)}`,
      {
        protobuf: false,
      },
    );
    const strings = (form?.fields ?? [])
      .filter((field) => field.kind === 'json')
      .map((field) => [field.path, field.text]);
    expect(strings).toEqual([
      ['req0___data__:j.0.0', 'Hello there'],
      ['req0___data__:j.0.1.lang', 'en'],
      ['req0___data__:j.0.1.?', 'v'],
      ['req0___data__:j.1', '[["inner text"]]'],
      ['req0___data__:j.1.0.0', 'inner text'],
    ]);
    // Object keys are kept for tier 2, never as message text.
    const keys = (form?.fields ?? [])
      .filter((field) => field.kind === 'json-key')
      .map((field) => field.text);
    expect(keys).toEqual(['lang', 'x-y']);
    expect(
      form?.fields
        .filter((field) => field.kind === 'value')
        .map((field) => field.path),
    ).toEqual(['count', 'ofs', 'req0___data__']);
  });
});

describe('WebChannel request indices', () => {
  it('are ignored when paths are compared', () => {
    expect(fieldPathKey('req3___data__:1.1')).toBe('req___data__:1.1');
    expect(isSamePath('req0___data__:1.1', 'req2___data__:1.1')).toBe(true);
    expect(isSamePath('req0___data__:1.1', 'req0___data__:1.2')).toBe(false);
    expect(isUnderPath('req5___data__:1.1', 'req0___data__:1')).toBe(true);
    expect(isSamePath('f.req:1.1', 'f.req:1.1')).toBe(true);
    // Only a leading request key; other names are left alone.
    expect(fieldPathKey('freq0_x')).toBe('freq0_x');
  });
});

describe('percent-decoded text', () => {
  it('undoes escapes and "+" of text that starts like a form', () => {
    expect(percentDecoded('title=Notes+for+sam%40example.com x')).toEqual({
      kind: 'text',
      text: 'title=Notes for sam@example.com x',
    });
    expect(percentDecoded('q=caf%C3%A9 au lait')).toEqual({
      kind: 'text',
      text: 'q=café au lait',
    });
  });

  it('keeps characters outside escapes, including non-ASCII ones', () => {
    expect(percentDecoded('q=日本 %E8%AA%9E')).toEqual({
      kind: 'text',
      text: 'q=日本 語',
    });
  });

  it('is null when there is nothing to undo or no form start', () => {
    expect(percentDecoded('title=plain words')).toBeNull();
    expect(percentDecoded('50%25 off')).toBeNull();
  });

  it('is unreadable when the escapes are not UTF-8', () => {
    expect(percentDecoded('title=%FF%FE x')).toEqual({ kind: 'unreadable' });
    expect(percentDecoded('title=%C3 x')).toEqual({ kind: 'unreadable' });
  });
});
