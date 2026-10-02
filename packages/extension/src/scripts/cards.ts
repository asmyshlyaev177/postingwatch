// LinkedIn nests a second element under a card's own key; the outer one is the card.
const CARD = '[componentkey^="job-card-component-ref-"]';
const CARD_KEY = /^job-card-component-ref-(\d+)$/;

/** The job cards of a search list. */
export function findCards(doc: Document): Element[] {
  return [...doc.querySelectorAll(CARD)].filter((el) => !el.parentElement?.closest(CARD));
}

/** The posting a card shows: its key ends in the id that `currentJobId` names once it is open. */
export function jobIdOf(card: Element): string | null {
  return card.getAttribute('componentkey')?.match(CARD_KEY)?.[1] ?? null;
}
