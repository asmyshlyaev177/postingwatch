/**
 * Self-contained — injected into the page context, no closure captures.
 *
 * The one extractor behind the list-page and detail-fetch paths. `stripChrome`
 * also drops nav/footer/forms/img, keeping a detail fetch's tokens on content.
 *
 * Always returns the full PageContent shape; a detail fetch reads only `.text`.
 */
export function pageExtractor(
  selector: string,
  customExtractLinks: (() => string[]) | null,
  stripChrome: boolean,
  maxChars: number,
): {
  text: string;
  html: string;
  currentUrl: string;
  links: string[];
} {
  const el = document.querySelector(selector) ?? document.body;
  const clone = el.cloneNode(true) as Element;
  const stripList = stripChrome
    ? 'script,style,noscript,nav,footer,header,form,select,option,input,textarea,label,svg,img'
    : 'script,style,noscript';
  clone.querySelectorAll(stripList).forEach((n) => n.remove());

  const links = customExtractLinks
    ? customExtractLinks()
    : [...el.querySelectorAll('a[href]')]
        // An <a> inside an <svg> holds an SVGAnimatedString, and calling startsWith on one
        // threw the whole page away: Merck's posting read as empty (2026-10-01).
        .filter((a) => a instanceof HTMLAnchorElement)
        .map((a) => (a as HTMLAnchorElement).href)
        .filter((href) => href.startsWith('http'))
        .filter((href, i, arr) => arr.indexOf(href) === i)
        .slice(0, 500);

  // A line per block: textContent runs a heading into the paragraph under it. A loop over
  // a stack, not a nested function: tsx wraps those in __name(), which the page lacks.
  const BLOCK =
    /^(?:ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|DD|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|TBODY|TD|TFOOT|TH|THEAD|TR|UL)$/;
  const parts: string[] = [];
  // null closes a block, so whatever follows it starts a line of its own.
  const stack: Array<Node | null> = [clone];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node === null || node.nodeName === 'BR') {
      parts.push('\n');
    } else if (node.nodeType === Node.TEXT_NODE) {
      parts.push((node.nodeValue ?? '').replace(/\s+/g, ' '));
    } else {
      if (BLOCK.test(node.nodeName)) {
        parts.push('\n');
        stack.push(null);
      }
      stack.push(...Array.from(node.childNodes).reverse());
    }
  }
  const text = parts
    .join('')
    .replace(/ *\n\s*/g, '\n')
    .replace(/ {2,}/g, ' ')
    .trim();

  return {
    text: text.slice(0, maxChars),
    html: clone.innerHTML,
    currentUrl: window.location.href,
    links,
  };
}
