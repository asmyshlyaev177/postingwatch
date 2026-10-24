/** The receiving side of the PostingFit hand-off, written apart from the encoder so a test checks one against the other. */
export async function decodeHandoff(payload: string): Promise<Record<string, unknown>> {
  const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return JSON.parse(await new Response(stream).text()) as Record<string, unknown>;
}

/** The payload a tailor link carries in its `#p=` fragment. */
export const handoffOfLink = (href: string): Promise<Record<string, unknown>> =>
  decodeHandoff(new URL(href).hash.replace(/^#p=/, ''));
