/**
 * The onboarding's test prompt and what the AI sees instead. Fictional
 * values only: an invented name and company, an address on example.com
 * (RFC 2606) and Braintree's published test card 4111 1111 1111 1111,
 * which works only in test mode, so it can charge no one, and which the
 * detector masks like any card (it is left out of the reserved list on
 * purpose). No value comes from a fiction range (phones in Ofcom's drama
 * ranges, for example): the detector skips those, so the demo would send
 * them unchanged.
 */

/** Which part of PromptVeil finds a value of the demo. */
export type DemoFinder = 'rules' | 'model';

export interface DemoPiece {
  /** The text the AI sees. */
  readonly text: string;
  /** For a stand-in: the real value it replaces, and what finds it. */
  readonly real?: string;
  readonly by?: DemoFinder;
}

/** What the AI sees instead, piece by piece (stand-ins marked). */
export const DEMO_PIECES: readonly DemoPiece[] = [
  { text: 'Please draft a short note to ' },
  { text: 'Dana Whitfield', real: 'Priya Venkataraman', by: 'model' },
  { text: ' (' },
  { text: 'dana.w@example.net', real: 'priya.v@example.com', by: 'rules' },
  { text: ') confirming that card ' },
  {
    text: '4000 0566 5566 5556',
    real: '4111 1111 1111 1111',
    by: 'rules',
  },
  { text: ' paid for our meeting room on Friday at ' },
  { text: 'Harlow Freight', real: 'Corvane Logistics', by: 'model' },
  { text: '.' },
];

/** The prompt the user writes: the pieces with the real values. */
export const TEST_PROMPT = DEMO_PIECES.map(
  (piece) => piece.real ?? piece.text,
).join('');
