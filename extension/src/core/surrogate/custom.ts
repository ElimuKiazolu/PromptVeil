/**
 * Stand-ins for the user's custom terms (F6): project code names, client
 * and product names, internal domains. Each word becomes a neutral code
 * word in the same case shape, digits stay digits, and a domain-like term
 * keeps its dots with the last label on ".example" (RFC 2606: never
 * delivered or resolved). "Project Falcon" → "Project Kestrel" only when
 * "Project" is itself a code word; otherwise every word is replaced.
 */
import { DIGITS } from './rng.ts';
import type { Generator } from './types.ts';

/** Neutral words (birds, trees, stones, colours): no person or company. */
export const CODE_WORDS = [
  'alder',
  'amber',
  'aspen',
  'basalt',
  'birch',
  'bracken',
  'briar',
  'cedar',
  'cinder',
  'cobalt',
  'coral',
  'cypress',
  'ember',
  'fennel',
  'flint',
  'garnet',
  'granite',
  'harbor',
  'hazel',
  'heather',
  'heron',
  'indigo',
  'jasper',
  'juniper',
  'kestrel',
  'lark',
  'linden',
  'maple',
  'marble',
  'meadow',
  'myrtle',
  'nettle',
  'onyx',
  'opal',
  'osprey',
  'pebble',
  'plover',
  'quartz',
  'raven',
  'rowan',
  'saffron',
  'slate',
  'sorrel',
  'spruce',
  'tamarack',
  'teal',
  'thistle',
  'umber',
  'willow',
  'wren',
  'yarrow',
] as const;

/** A code word shaped like `word`: all capitals, capitalised or lower case. */
function shaped(code: string, word: string): string {
  if (word.length > 1 && word === word.toUpperCase()) return code.toUpperCase();
  const first = word.charAt(0);
  return first === first.toUpperCase() && first !== first.toLowerCase()
    ? code.charAt(0).toUpperCase() + code.slice(1)
    : code;
}

export const customStandIn: Generator = ({ request, rng }) => {
  const value = request.value;
  const domain =
    !/\s/u.test(value) && /^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+$/u.test(value);
  let out = value.replace(/\p{N}/gu, () => rng.char(DIGITS));
  out = out.replace(/\p{L}(?:[\p{L}'’]|-(?=\p{L}))*/gu, (word) =>
    shaped(rng.pick(CODE_WORDS), word),
  );
  if (domain) out = out.replace(/\.[^.]+$/u, '.example');
  if (out.toLowerCase() === value.toLowerCase()) return null;
  return { value: out, reserved: true };
};

/** Any text that differs from the real term (it carries no meaning). */
export function isWellFormedCustomStandIn(
  standIn: string,
  real: string,
): boolean {
  return standIn.trim() !== '' && standIn.toLowerCase() !== real.toLowerCase();
}
